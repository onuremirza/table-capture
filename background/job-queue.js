// Table Capture - Job queue: atomic row transitions against persistence layer
(function () {
  'use strict';
  if (typeof globalThis.__tcQueue !== 'undefined') return;

  async function claimNextPending(jobId) {
    const P = globalThis.__tcPersist;
    const next = await P.findNextPending(jobId);
    if (!next) return null;
    await P.updateRow(jobId, next.rowIdx, {
      status: 'in_progress',
      startedAt: new Date().toISOString(),
    }, { immediate: true });
    return next;
  }

  async function markDone(jobId, rowIdx, detail, extra = {}) {
    const P = globalThis.__tcPersist;
    await P.updateRow(jobId, rowIdx, {
      status: 'done',
      detail,
      lastError: null,
      finishedAt: new Date().toISOString(),
      ...extra,
    }, { immediate: true });
  }

  async function markFailed(jobId, rowIdx, error, extra = {}) {
    const P = globalThis.__tcPersist;
    await P.updateRow(jobId, rowIdx, {
      status: 'failed',
      lastError: String(error || 'unknown'),
      finishedAt: new Date().toISOString(),
      ...extra,
    }, { immediate: true });
  }

  async function releaseBackToPending(jobId, rowIdx, error) {
    const P = globalThis.__tcPersist;
    const { chunkIdx, indexInChunk } = { chunkIdx: Math.floor(rowIdx / P.ROWS_PER_CHUNK), indexInChunk: rowIdx % P.ROWS_PER_CHUNK };
    const rows = await P.getChunk(jobId, chunkIdx);
    const cur = rows[indexInChunk];
    if (!cur) return;
    await P.updateRow(jobId, rowIdx, {
      status: 'pending',
      attempts: (cur.attempts || 0) + 1,
      lastError: String(error || 'retry'),
    }, { immediate: true });
  }

  async function recomputeJobProgress(jobId) {
    const P = globalThis.__tcPersist;
    const job = await P.getJob(jobId);
    if (!job) return null;
    const counts = await P.countByStatus(jobId);
    job.progress = {
      ...(job.progress || {}),
      done: counts.done,
      failed: counts.failed,
      pending: counts.pending,
      inProgress: counts.in_progress,
      skipped: counts.skipped,
      total: counts.pending + counts.in_progress + counts.done + counts.failed + counts.skipped,
    };
    await P.saveJob(job);
    return job;
  }

  globalThis.__tcQueue = {
    claimNextPending, markDone, markFailed, releaseBackToPending, recomputeJobProgress,
  };
})();
