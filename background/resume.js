// Table Capture - Resume handler
// On SW startup, resets any rows left in_progress (their tab/extraction was lost)
// back to pending, and flags running jobs as needing re-drain.

(function () {
  'use strict';
  if (typeof globalThis.__tcResume !== 'undefined') return;

  let resumedInThisLifetime = false;

  async function resetInFlight() {
    if (resumedInThisLifetime) return;
    resumedInThisLifetime = true;

    const P = globalThis.__tcPersist;
    if (!P) return;

    const jobs = await P.listJobs();
    for (const job of jobs) {
      if (job.status !== 'running' && job.status !== 'paused') continue;

      const meta = await P.getMeta(job.id);
      if (!meta) continue;

      let mutatedChunks = new Set();
      for (let c = 0; c < meta.chunkCount; c++) {
        const rows = await P.getChunk(job.id, c);
        let dirty = false;
        for (const r of rows) {
          if (r.status === 'in_progress') {
            r.status = 'pending';
            r.lastError = 'Interrupted — reset on resume';
            dirty = true;
          }
        }
        if (dirty) mutatedChunks.add(c);
      }

      for (const c of mutatedChunks) {
        await P.flushChunk(job.id, c).catch(() => {});
        // Force immediate write since these may be dirty
        const rows = await P.getChunk(job.id, c);
        await chrome.storage.local.set({ [`crawl:rows:${job.id}:${c}`]: rows });
      }

      // Recompute progress counters
      const counts = await P.countByStatus(job.id);
      job.progress = {
        ...(job.progress || {}),
        done: counts.done,
        failed: counts.failed,
        pending: counts.pending,
        inProgress: 0,
        total: counts.pending + counts.done + counts.failed + counts.skipped,
      };
      await P.saveJob(job);
    }
  }

  // Fires when the extension is first installed/updated
  chrome.runtime.onInstalled.addListener(() => { resetInFlight().catch(() => {}); });
  // Fires when the browser starts (profile load)
  chrome.runtime.onStartup.addListener(() => { resetInFlight().catch(() => {}); });

  // Also run immediately on SW cold-start (covers alarm-driven wake-ups)
  resetInFlight().catch(() => {});

  globalThis.__tcResume = { resetInFlight };
})();
