// Table Capture - Source Rescanner: re-opens the source page, finds the same
// table (by header signature), extracts rows. Used by scheduled re-runs and
// incremental updates.
(function () {
  'use strict';
  if (typeof globalThis.__tcRescanner !== 'undefined') return;

  async function waitTabComplete(tabId, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const deadline = Date.now() + timeoutMs;
      const poll = async () => {
        try {
          const t = await chrome.tabs.get(tabId);
          if (t.status === 'complete') { resolve(t); return; }
        } catch (e) { reject(new Error('tab closed')); return; }
        if (Date.now() > deadline) { reject(new Error('tab load timeout')); return; }
        setTimeout(poll, 250);
      };
      poll();
    });
  }

  function sameSignature(headers, sig) {
    return JSON.stringify((headers || []).map(h => (h || '').toString().trim().toLowerCase())) === sig;
  }

  // Fetch fresh table data via scripting.executeScript on a temporary tab.
  async function fetchSourceRows(job) {
    const tab = await chrome.tabs.create({ url: job.sourceUrl, active: false });
    try {
      await waitTabComplete(tab.id, 45000);

      // Extra settle for lazy-loaded pages
      await new Promise(r => setTimeout(r, 1500));

      // Trigger scan + find matching table + extract rows, all in-page
      const sig = job.sourceTable.headerSignature;
      const hint = job.sourceTable.tableIndexHint || 0;

      const injection = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: false },
        func: async (targetSig, indexHint) => {
          function sig(headers) {
            return JSON.stringify((headers || []).map(h => (h || '').toString().trim().toLowerCase()));
          }
          if (!window.__tcDetector || !window.__tcExtractor) return { __error: 'detector/extractor missing' };

          // Kick a scan
          const metadata = window.__tcDetector.scanForTables();
          // Match by signature
          const matches = metadata.filter(t => sig(t.headers) === targetSig);
          const target = matches[indexHint] || matches[0];
          if (!target) return { __error: 'no matching table' };

          const data = window.__tcExtractor.extractTable(target.id, { mode: 'rich' });
          if (!data) return { __error: 'extraction failed' };
          return { headers: data.headers, rows: data.rows };
        },
        args: [sig, hint],
      });

      const out = injection && injection[0] ? injection[0].result : null;
      if (!out || out.__error) throw new Error(out?.__error || 'rescan failed');
      return out;
    } finally {
      try { await chrome.tabs.remove(tab.id); } catch {}
    }
  }

  async function rescanAndQueueNew(jobId) {
    const P = globalThis.__tcPersist;
    const urlNorm = globalThis.__tcUrlNormalize.normalizeUrl;
    const job = await P.getJob(jobId);
    if (!job) return;

    const incremental = !!(job.schedule && job.schedule.incremental);
    const fresh = await fetchSourceRows(job);
    const linkCol = job.linkColumnIndex;

    const newRows = [];
    for (let i = 0; i < fresh.rows.length; i++) {
      const r = fresh.rows[i];
      const cell = r.cells[linkCol] || {};
      const link = (cell.links && cell.links[0]?.href) || (typeof cell.text === 'string' && /^https?:\/\//i.test(cell.text.trim()) ? cell.text.trim() : '');
      newRows.push({
        sourceRow: r,
        linkUrl: link,
        linkUrlNormalized: link ? urlNorm(link) : '',
      });
    }

    if (incremental) {
      const meta = (await P.getMeta(jobId)) || { chunkCount: 0, knownUrlSet: [] };
      const known = new Set(meta.knownUrlSet || []);
      const toAdd = newRows.filter(r => r.linkUrlNormalized && !known.has(r.linkUrlNormalized));
      if (toAdd.length === 0) return 0;

      // Determine starting idx
      const rowsToAppend = toAdd.map((r, i) => ({
        idx: -1,
        linkUrl: r.linkUrl,
        linkUrlNormalized: r.linkUrlNormalized,
        sourceRow: r.sourceRow,
        status: r.linkUrl ? 'pending' : 'skipped',
        attempts: 0,
        lastError: null,
        detail: null,
        startedAt: null,
        finishedAt: null,
      }));

      // Fill idx based on current total
      const counts = await P.countByStatus(jobId);
      const startIdx = counts.pending + counts.in_progress + counts.done + counts.failed + counts.skipped;
      rowsToAppend.forEach((r, i) => { r.idx = startIdx + i; });

      await P.appendRows(jobId, rowsToAppend);
      const updatedMeta = (await P.getMeta(jobId));
      updatedMeta.knownUrlSet = [...known, ...toAdd.map(r => r.linkUrlNormalized)];
      await P.saveMeta(jobId, updatedMeta);

      const Q = globalThis.__tcQueue;
      if (Q) await Q.recomputeJobProgress(jobId);
      return rowsToAppend.length;
    } else {
      // Non-incremental: reset all rows to pending (recrawl all)
      const meta = await P.getMeta(jobId);
      if (meta) {
        for (let c = 0; c < meta.chunkCount; c++) {
          const rows = await P.getChunk(jobId, c);
          for (const r of rows) {
            // CR-2: only reset terminal rows. Never touch 'in_progress' (a live
            // crawl tab is working it) or 'skipped'.
            if (r.status === 'pending' || r.status === 'failed' || r.status === 'done') {
              r.status = r.linkUrl ? 'pending' : 'skipped';
              r.attempts = 0;
              r.lastError = null;
              r.detail = null;
              r.startedAt = null;
              r.finishedAt = null;
            }
          }
          await chrome.storage.local.set({ [`crawl:rows:${jobId}:${c}`]: rows });
        }
      }
      const Q = globalThis.__tcQueue;
      if (Q) await Q.recomputeJobProgress(jobId);
      return fresh.rows.length;
    }
  }

  globalThis.__tcRescanner = { rescanAndQueueNew, fetchSourceRows };
})();
