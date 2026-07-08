// Table Capture - Crawl Job lifecycle: create / start / pause / resume / delete / export
(function () {
  'use strict';
  if (typeof globalThis.__tcJob !== 'undefined') return;

  function genJobId() {
    return 'job_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function headerSignature(headers) {
    return JSON.stringify((headers || []).map(h => (h || '').toString().trim().toLowerCase()));
  }

  async function createJob(config) {
    const P = globalThis.__tcPersist;
    const urlNorm = globalThis.__tcUrlNormalize ? globalThis.__tcUrlNormalize.normalizeUrl : (x) => x || '';
    const id = genJobId();

    const st = config.sourceTable || {};
    const linkColIdx = config.linkColumnIndex;

    // Build initial rows
    const rows = (st.rows || []).map((r, idx) => {
      const cell = r.cells[linkColIdx] || {};
      let link = '';
      if (cell.links && cell.links.length > 0 && cell.links[0].href) {
        link = cell.links[0].href;
      } else if (typeof cell.text === 'string' && /^https?:\/\//i.test(cell.text.trim())) {
        link = cell.text.trim();
      }
      const linkNorm = link ? urlNorm(link) : '';
      return {
        idx,
        linkUrl: link,
        linkUrlNormalized: linkNorm,
        sourceRow: r,
        status: link ? 'pending' : 'skipped',
        attempts: 0,
        lastError: link ? null : 'no link in source cell',
        detail: null,
        startedAt: null,
        finishedAt: null,
      };
    });

    const total = rows.length;
    const skipped = rows.filter(r => r.status === 'skipped').length;
    const pending = total - skipped;

    const job = {
      id,
      name: config.name || ('Crawl ' + new Date().toLocaleString()),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: 'pending',
      sourceUrl: config.sourceUrl || '',
      sourceTable: {
        headers: st.headers || [],
        headerSignature: headerSignature(st.headers),
        tableType: st.tableType || 'standard',
        tableIndexHint: typeof config.tableIndexHint === 'number' ? config.tableIndexHint : 0,
        linkColumnIndex: linkColIdx,
      },
      linkColumnIndex: linkColIdx,
      fields: config.fields || [],
      settings: {
        concurrency: Math.max(1, Math.min(5, config.settings?.concurrency ?? 2)),
        politenessMs: Math.max(0, config.settings?.politenessMs ?? 1000),
        perTabTimeoutMs: config.settings?.perTabTimeoutMs ?? 45000,
        maxRetries: config.settings?.maxRetries ?? 3,
        preScroll: !!config.settings?.preScroll,
        waitForSelector: config.settings?.waitForSelector || null,
      },
      schedule: config.schedule || null,   // { intervalMinutes, incremental }
      notify: config.notify || { telegram: false },
      progress: { total, done: 0, failed: 0, pending, inProgress: 0, skipped, startedAt: null },
    };

    await P.saveJob(job);
    const chunkCount = await P.writeInitialRows(id, rows);
    await P.saveMeta(id, {
      chunkCount,
      knownUrlSet: rows.map(r => r.linkUrlNormalized).filter(Boolean),
    });

    return job;
  }

  async function startJob(id) {
    const P = globalThis.__tcPersist;
    const job = await P.getJob(id);
    if (!job) return { ok: false, error: 'not found' };
    if (job.status === 'running') return { ok: true, job };

    job.status = 'running';
    if (!job.progress.startedAt) job.progress.startedAt = new Date().toISOString();
    job.pausedReason = null;
    await P.saveJob(job);

    // Arm alarm + kick off drain
    if (globalThis.__tcScheduler) globalThis.__tcScheduler.ensureTickAlarm();
    if (globalThis.__tcRunner) globalThis.__tcRunner.drain().catch(() => {});
    return { ok: true, job };
  }

  async function pauseJob(id) {
    const P = globalThis.__tcPersist;
    const job = await P.getJob(id);
    if (!job) return { ok: false };
    if (job.status !== 'running') return { ok: true, job };
    job.status = 'paused';
    await P.saveJob(job);
    if (globalThis.__tcRunner) await globalThis.__tcRunner.killJob(id);
    return { ok: true, job };
  }

  async function resumeJob(id) {
    return startJob(id);
  }

  async function deleteJob(id) {
    const P = globalThis.__tcPersist;
    // Kill any in-flight tabs
    if (globalThis.__tcRunner) await globalThis.__tcRunner.killJob(id);
    // Clear scheduled alarms
    if (globalThis.__tcScheduler) await globalThis.__tcScheduler.clearJobAlarm(id);
    await P.deleteJob(id);
    return { ok: true };
  }

  async function listJobs() {
    const P = globalThis.__tcPersist;
    return await P.listJobs();
  }

  async function getJob(id) {
    const P = globalThis.__tcPersist;
    const job = await P.getJob(id);
    if (!job) return null;
    const meta = await P.getMeta(id);
    return { ...job, chunkCount: meta ? meta.chunkCount : 0 };
  }

  // Assemble job's merged rows for export: original sourceRow cells + detail fields as new columns.
  async function buildMergedTable(id) {
    const P = globalThis.__tcPersist;
    const job = await P.getJob(id);
    if (!job) return null;
    const baseHeaders = (job.sourceTable.headers || []).slice();
    const fieldHeaders = (job.fields || []).map(f => f.name);
    const headers = [...baseHeaders, ...fieldHeaders];
    const outRows = [];
    await P.forEachRow(id, (row) => {
      const baseCells = (row.sourceRow?.cells || []).map(c => ({ text: c.text || '' }));
      // Pad baseCells to baseHeaders length
      while (baseCells.length < baseHeaders.length) baseCells.push({ text: '' });
      const fieldCells = fieldHeaders.map(h => ({ text: (row.detail && row.detail[h]) || '' }));
      outRows.push({ cells: [...baseCells, ...fieldCells] });
    });
    return {
      headers,
      rows: outRows,
      metadata: {
        sourceUrl: job.sourceUrl,
        capturedAt: new Date().toISOString(),
        totalRows: outRows.length,
        crawlJobId: id,
        crawlJobName: job.name,
      },
    };
  }

  async function retryFailed(id) {
    const P = globalThis.__tcPersist;
    const meta = await P.getMeta(id);
    if (!meta) return { ok: false, error: 'no meta' };
    let reset = 0;
    for (let c = 0; c < meta.chunkCount; c++) {
      const rows = await P.getChunk(id, c);
      let dirty = false;
      for (const r of rows) {
        if (r.status === 'failed') {
          r.status = 'pending';
          r.attempts = 0;
          r.lastError = null;
          r.detail = null;
          r.startedAt = null;
          r.finishedAt = null;
          dirty = true;
          reset++;
        }
      }
      if (dirty) await chrome.storage.local.set({ [`crawl:rows:${id}:${c}`]: rows });
    }
    const Q = globalThis.__tcQueue;
    if (Q) await Q.recomputeJobProgress(id);
    await startJob(id);
    return { ok: true, reset };
  }

  async function cloneJob(id) {
    const P = globalThis.__tcPersist;
    const urlNorm = globalThis.__tcUrlNormalize ? globalThis.__tcUrlNormalize.normalizeUrl : (x) => x || '';
    const src = await P.getJob(id);
    if (!src) return { ok: false, error: 'source job not found' };

    const newId = genJobId();
    const now = new Date().toISOString();

    // Collect all source rows (sourceRow snapshots) from the source job
    const allRows = [];
    await P.forEachRow(id, (row) => {
      allRows.push(row.sourceRow);
    });

    // Rebuild fresh rows with pending status
    const rows = allRows.map((r, idx) => {
      const cell = r.cells ? r.cells[src.linkColumnIndex] : null;
      let link = '';
      if (cell && cell.links && cell.links[0]?.href) link = cell.links[0].href;
      else if (cell && typeof cell.text === 'string' && /^https?:\/\//i.test(cell.text.trim())) link = cell.text.trim();
      return {
        idx,
        linkUrl: link,
        linkUrlNormalized: link ? urlNorm(link) : '',
        sourceRow: r,
        status: link ? 'pending' : 'skipped',
        attempts: 0,
        lastError: link ? null : 'no link in source cell',
        detail: null,
        startedAt: null,
        finishedAt: null,
      };
    });

    const total = rows.length;
    const skipped = rows.filter(r => r.status === 'skipped').length;
    const pending = total - skipped;

    const clone = {
      ...src,
      id: newId,
      name: (src.name || 'Crawl') + ' (clone)',
      createdAt: now,
      updatedAt: now,
      status: 'pending',
      completedAt: null,
      pausedReason: null,
      progress: { total, done: 0, failed: 0, pending, inProgress: 0, skipped, startedAt: null },
    };

    await P.saveJob(clone);
    const chunkCount = await P.writeInitialRows(newId, rows);
    await P.saveMeta(newId, {
      chunkCount,
      knownUrlSet: rows.map(r => r.linkUrlNormalized).filter(Boolean),
    });
    return { ok: true, job: clone };
  }

  async function deleteCompleted() {
    const P = globalThis.__tcPersist;
    const jobs = await P.listJobs();
    const targets = jobs.filter(j => j.status === 'completed');
    for (const j of targets) await deleteJob(j.id);
    return { ok: true, deleted: targets.length };
  }

  // Live-update a running/paused job's settings — takes effect on next drain tick.
  // Accepts: concurrency (1-5), politenessMs, maxRetries, preScroll, waitForSelector
  async function updateJobSettings(id, patch) {
    const P = globalThis.__tcPersist;
    const job = await P.getJob(id);
    if (!job) return { ok: false, error: 'not found' };
    const s = job.settings || {};
    if (patch.concurrency != null) s.concurrency = Math.max(1, Math.min(5, patch.concurrency | 0));
    if (patch.politenessMs != null) s.politenessMs = Math.max(0, patch.politenessMs | 0);
    if (patch.maxRetries != null) s.maxRetries = Math.max(0, Math.min(10, patch.maxRetries | 0));
    if (typeof patch.preScroll === 'boolean') s.preScroll = patch.preScroll;
    if (patch.waitForSelector !== undefined) s.waitForSelector = patch.waitForSelector || null;
    job.settings = s;
    await P.saveJob(job);
    // Kick runner so new concurrency takes effect immediately (if job is running).
    // Two fire-offs: immediate (uses redrain-pending), plus a deferred one in case
    // an await chain is mid-flight and hasn't released yet.
    if (job.status === 'running' && globalThis.__tcRunner) {
      globalThis.__tcRunner.drain().catch(() => {});
      setTimeout(() => globalThis.__tcRunner.drain().catch(() => {}), 200);
    }
    return { ok: true, job };
  }

  globalThis.__tcJob = {
    createJob, startJob, pauseJob, resumeJob, deleteJob, listJobs, getJob, buildMergedTable,
    retryFailed, cloneJob, deleteCompleted, updateJobSettings,
  };
})();
