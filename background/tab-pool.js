// Table Capture - Tab Pool: drives N parallel background tabs to extract detail pages.
// Not a singleton class — one shared runner, re-entrant drain().
(function () {
  'use strict';
  if (typeof globalThis.__tcRunner !== 'undefined') return;

  const MAX_TOTAL_CONCURRENT = 8;
  const DEBUG = false; // CQ-M2: gate hot-path logging

  // tabId -> { jobId, rowIdx, timeoutId, createdAt }
  const inFlight = new Map();
  // Tabs that runOne/killJob closed itself — onRemoved must ignore these so a
  // self-initiated close doesn't also releaseBackToPending (CR-1).
  const selfClosed = new Set();
  // per-job backoff gate (ONLY set on rate-limit / __blocked, see handleBlocked)
  const backoffUntil = new Map(); // jobId -> timestamp ms

  const SLOT_STAGGER_MS = 150; // tiny gap between concurrent dispatches to avoid thundering herd
  let draining = false;
  let redrainPending = false;

  async function drain() {
    if (draining) { redrainPending = true; return; }
    draining = true;
    try {
      do {
        redrainPending = false;
        await drainInner();
      } while (redrainPending);
    } catch (e) {
      console.error('[tc-runner] drain error', e);
    } finally {
      draining = false;
    }
  }

  async function drainInner() {
    const P = globalThis.__tcPersist;
    const Q = globalThis.__tcQueue;
    const jobs = await P.listJobs();
    const running = jobs.filter(j => j.status === 'running');
    if (running.length === 0) return;

    for (const job of running) {
      if (inFlight.size >= MAX_TOTAL_CONCURRENT) break;

      // Backoff gate blocks dispatches (rate-limit recovery), NOT politeness.
      // Politeness is applied after each tab closes (see runOne.finally).
      const backoff = backoffUntil.get(job.id) || 0;
      if (Date.now() < backoff) {
        if (DEBUG) console.log('[tc-runner] backoff active for', job.id, 'remaining ms:', backoff - Date.now());
        continue;
      }

      const jobInFlight = [...inFlight.values()].filter(x => x.jobId === job.id).length;
      const target = job.settings.concurrency || 2;
      const slots = Math.max(0, target - jobInFlight);
      if (DEBUG) console.log(`[tc-runner] drain job=${job.id} target=${target} inFlight=${jobInFlight} slotsToFire=${slots}`);

      for (let s = 0; s < slots; s++) {
        if (inFlight.size >= MAX_TOTAL_CONCURRENT) break;

        const claimed = await Q.claimNextPending(job.id);
        if (!claimed) {
          if (DEBUG) console.log('[tc-runner] no more pending rows, job queue drained');
          break;
        }

        // Fire-and-forget — runOne awaits internally, we don't block drain
        runOne(job, claimed).catch(err => {
          console.error('[tc-runner] runOne error', err);
        });

        // Stagger within a batch so all tabs don't load at the exact same instant
        if (s < slots - 1) await new Promise(r => setTimeout(r, SLOT_STAGGER_MS));
      }
    }

    // If there's still capacity and pending, re-tick quickly
    const anyPending = running.some(j => (j.progress?.pending || 0) > 0);
    const anyDone = running.every(j => (j.progress?.pending || 0) === 0 && (j.progress?.inProgress || 0) === 0);

    for (const job of running) {
      const fresh = await globalThis.__tcQueue.recomputeJobProgress(job.id);
      if (!fresh) continue;
      const { pending, inProgress, done, failed, total } = fresh.progress || {};
      if ((pending || 0) === 0 && (inProgress || 0) === 0) {
        // Completed (may include some failed)
        await finalizeJob(fresh);
      } else {
        // Broadcast progress
        chrome.runtime.sendMessage({
          type: 'DRILL_JOB_PROGRESS',
          jobId: fresh.id,
          progress: fresh.progress,
          status: fresh.status,
        }).catch(() => {});
      }
    }

    if (globalThis.__tcBadge) globalThis.__tcBadge.updateBadge().catch(() => {});
  }

  async function runOne(job, claimed) {
    const { rowIdx, row } = claimed;
    let tab = null;
    let timeoutId = null;
    const Q = globalThis.__tcQueue;

    try {
      if (!row.linkUrl) {
        await Q.markFailed(job.id, rowIdx, 'No URL');
        return;
      }

      // SEC-H2: never open a scraped URL that isn't plain http(s) to an
      // external host (blocks file:/data:/chrome:/javascript: and internal hosts).
      const UrlN = globalThis.__tcUrlNormalize;
      if (!UrlN || !UrlN.isSafeCrawlUrl || !UrlN.isSafeCrawlUrl(row.linkUrl)) {
        await Q.markFailed(job.id, rowIdx, 'Unsafe URL blocked (only http/https to external hosts)');
        return;
      }

      tab = await chrome.tabs.create({ url: row.linkUrl, active: false });
      timeoutId = setTimeout(() => {
        // Timeout — tear down the tab. Delete from inFlight and tag as
        // self-closed BEFORE tabs.remove so onRemoved does NOT also mutate the
        // row; the awaited call below will reject and handleFailure runs once
        // (CR-1: runOne is the sole row mutator).
        if (inFlight.has(tab.id)) {
          inFlight.delete(tab.id);
          selfClosed.add(tab.id);
          try { chrome.tabs.remove(tab.id); } catch {}
        }
      }, job.settings.perTabTimeoutMs || 45000);

      inFlight.set(tab.id, { jobId: job.id, rowIdx, timeoutId, createdAt: Date.now() });

      // Wait for tab to reach 'complete'
      await waitForTabComplete(tab.id, job.settings.perTabTimeoutMs || 45000);

      // Inject / invoke extractor
      const injection = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: false },
        func: async (fields, opts) => {
          if (window.__tcDrill && window.__tcDrill.extractFields) {
            return await window.__tcDrill.extractFields(fields, opts);
          }
          return { __error: 'drill extractor missing' };
        },
        args: [job.fields, {
          waitReady: true,
          preScroll: !!job.settings.preScroll,
          waitForSelector: job.settings.waitForSelector || null,
          waitForSelectorTimeout: 5000,
        }],
      });

      clearTimeout(timeoutId);
      const result = injection && injection[0] ? injection[0].result : null;

      if (!result || result.__error) {
        await handleFailure(job, rowIdx, row, (result && result.__error) || 'empty result');
      } else if (result.__blocked) {
        // Rate limit or captcha: back off and pause job
        await handleBlocked(job, rowIdx, row, result.__blocked);
      } else {
        await Q.markDone(job.id, rowIdx, result.fields || {}, { finalUrl: result.finalUrl });
      }
    } catch (err) {
      if (timeoutId) clearTimeout(timeoutId);
      await handleFailure(job, rowIdx, row, (err && err.message) || String(err));
    } finally {
      if (tab) {
        // Delete from inFlight BEFORE removing so the onRemoved handler sees no
        // record and won't releaseBackToPending — the row is already resolved
        // (done/failed) by this point (CR-1).
        inFlight.delete(tab.id);
        try { await chrome.tabs.remove(tab.id); } catch {}
      }
      // Tickle drain to pick next row
      setTimeout(() => drain().catch(() => {}), job.settings.politenessMs || 500);
    }
  }

  async function handleFailure(job, rowIdx, row, error) {
    const maxRetries = job.settings.maxRetries || 3;
    const attempts = (row.attempts || 0) + 1;
    const Q = globalThis.__tcQueue;
    if (attempts >= maxRetries) {
      await Q.markFailed(job.id, rowIdx, error, { attempts });
    } else {
      // HI-7: an ordinary transient failure must NOT gate the whole job. Just
      // release the row; the per-slot politeness delay in runOne.finally spaces
      // out the retry. Job-wide backoff is reserved for __blocked/rate-limit.
      await Q.releaseBackToPending(job.id, rowIdx, error);
    }
  }

  async function handleBlocked(job, rowIdx, row, reason) {
    const Q = globalThis.__tcQueue;
    const P = globalThis.__tcPersist;
    // HI-7: job-wide backoff is reserved for rate-limit / block signals.
    backoffUntil.set(job.id, Date.now() + 30000);
    await Q.markFailed(job.id, rowIdx, `Blocked: ${reason}`);
    const fresh = await P.getJob(job.id);
    if (fresh) {
      fresh.status = 'paused';
      fresh.pausedReason = reason;
      await P.saveJob(fresh);
    }
    chrome.runtime.sendMessage({
      type: 'DRILL_JOB_ERROR',
      jobId: job.id,
      reason,
    }).catch(() => {});
    if (globalThis.__tcBadge) globalThis.__tcBadge.updateBadge().catch(() => {});
    // Notify via Telegram if configured
    const Notifier = globalThis.__tcNotifier;
    if (Notifier && job.notify && job.notify.telegram) {
      Notifier.notifyBlocked(job, reason).catch(() => {});
    }
  }

  async function finalizeJob(job) {
    const P = globalThis.__tcPersist;
    const fresh = await P.getJob(job.id);
    if (!fresh || fresh.status !== 'running') return;
    fresh.status = 'completed';
    fresh.completedAt = new Date().toISOString();
    await P.saveJob(fresh);
    await P.flushAllForJob(fresh.id);

    chrome.runtime.sendMessage({
      type: 'DRILL_JOB_COMPLETE',
      jobId: fresh.id,
      progress: fresh.progress,
    }).catch(() => {});

    if (globalThis.__tcBadge) globalThis.__tcBadge.markJobCompleted();

    const Notifier = globalThis.__tcNotifier;
    if (Notifier && fresh.notify && fresh.notify.telegram) {
      Notifier.notifyComplete(fresh).catch(() => {});
    }

    // Clear tick alarm if no other jobs running
    const remaining = (await P.listJobs()).filter(j => j.status === 'running');
    if (remaining.length === 0 && globalThis.__tcScheduler) {
      globalThis.__tcScheduler.clearTickAlarm();
    }
  }

  function waitForTabComplete(tabId, timeoutMs) {
    return new Promise((resolve, reject) => {
      const deadline = Date.now() + timeoutMs;
      const poll = async () => {
        try {
          const t = await chrome.tabs.get(tabId);
          if (t.status === 'complete') { resolve(t); return; }
        } catch (e) { reject(new Error('tab closed unexpectedly')); return; }
        if (Date.now() > deadline) { reject(new Error('tab load timeout')); return; }
        setTimeout(poll, 250);
      };
      poll();
    });
  }

  async function killJob(jobId) {
    const victims = [];
    for (const [tabId, rec] of inFlight) {
      if (rec.jobId === jobId) victims.push(tabId);
    }
    for (const tabId of victims) {
      const rec = inFlight.get(tabId);
      if (rec && rec.timeoutId) clearTimeout(rec.timeoutId);
      inFlight.delete(tabId);
      selfClosed.add(tabId); // CR-1: our close, not the user's
      try { await chrome.tabs.remove(tabId); } catch {}
      // Reset the row back to pending so resume can re-try
      if (rec) {
        await globalThis.__tcQueue.releaseBackToPending(jobId, rec.rowIdx, 'paused by user').catch(() => {});
      }
    }
  }

  // If a tab we're watching gets closed by the user/browser, release the row
  chrome.tabs.onRemoved.addListener(async (tabId) => {
    // Skip tabs we closed ourselves (CR-1) — runOne/killJob already handled the row.
    if (selfClosed.has(tabId)) { selfClosed.delete(tabId); return; }
    const rec = inFlight.get(tabId);
    if (!rec) return;
    if (rec.timeoutId) clearTimeout(rec.timeoutId);
    inFlight.delete(tabId);
    try {
      await globalThis.__tcQueue.releaseBackToPending(rec.jobId, rec.rowIdx, 'tab removed');
    } catch {}
    setTimeout(() => drain().catch(() => {}), 500);
  });

  function inspect() {
    const jobs = {};
    for (const [tabId, rec] of inFlight) {
      if (!jobs[rec.jobId]) jobs[rec.jobId] = { tabs: [], backoffMs: Math.max(0, (backoffUntil.get(rec.jobId) || 0) - Date.now()) };
      jobs[rec.jobId].tabs.push({ tabId, rowIdx: rec.rowIdx, ageMs: Date.now() - rec.createdAt });
    }
    return { totalInFlight: inFlight.size, draining, redrainPending, jobs };
  }

  globalThis.__tcRunner = { drain, killJob, inspect, inFlightCount: () => inFlight.size };
})();
