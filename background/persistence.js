// Table Capture - Chunked persistence layer for crawl jobs
// Stores jobs across multiple chrome.storage.local keys:
//   crawl:index                 -> string[] of jobIds
//   crawl:job:<id>              -> job metadata + config + progress counters
//   crawl:rows:<id>:<chunkIdx>  -> ROWS_PER_CHUNK rows
//   crawl:meta:<id>             -> { chunkCount, knownUrlSet[] }
//   settings:telegram           -> { botToken, chatId }

(function () {
  'use strict';
  if (typeof globalThis.__tcPersist !== 'undefined') return;

  const ROWS_PER_CHUNK = 200;
  const FLUSH_DEBOUNCE_MS = 500;
  const QUOTA_WARN_BYTES = 8 * 1024 * 1024; // 8MB of 10MB limit

  const K_INDEX = 'crawl:index';
  const K_JOB = (id) => `crawl:job:${id}`;
  const K_ROWS = (id, chunk) => `crawl:rows:${id}:${chunk}`;
  const K_META = (id) => `crawl:meta:${id}`;
  const K_TELEGRAM = 'settings:telegram';

  // In-memory chunk cache: "jobId:chunkIdx" -> { rows, dirty }
  const chunkCache = new Map();
  const flushTimers = new Map();

  // ------------------------ CR-3: quota-safe writes ------------------------
  function isQuotaError(e) {
    const m = (e && (e.message || e)) + '';
    return /quota|QUOTA_BYTES/i.test(m);
  }

  // When a write fails because storage is full, pause the job (not a silent
  // retry loop) and surface it via badge / console / Telegram. The failed data
  // stays dirty in the in-memory cache, so nothing is lost on the happy path.
  async function handleStorageFull(jobId, err) {
    console.error('[tc-persist] storage quota exceeded', jobId || '', err);
    try {
      if (globalThis.__tcMemory && globalThis.__tcMemory.evictIfNeeded) {
        await globalThis.__tcMemory.evictIfNeeded();
      }
    } catch {}
    if (!jobId) return;
    const job = await getJob(jobId);
    if (!job || job.status !== 'running') return;
    job.status = 'paused';
    job.pausedReason = 'storage_full';
    job.updatedAt = new Date().toISOString();
    try { await chrome.storage.local.set({ [K_JOB(job.id)]: job }); } catch {}
    if (globalThis.__tcBadge) globalThis.__tcBadge.updateBadge().catch(() => {});
    try {
      const N = globalThis.__tcNotifier;
      if (N && N.notifyBlocked && job.notify && job.notify.telegram) {
        await N.notifyBlocked(job, 'storage_full');
      }
    } catch {}
    chrome.runtime.sendMessage({ type: 'DRILL_JOB_ERROR', jobId: job.id, reason: 'storage_full' }).catch(() => {});
  }

  async function safeSet(obj, jobId) {
    try {
      await chrome.storage.local.set(obj);
    } catch (e) {
      if (isQuotaError(e)) await handleStorageFull(jobId, e);
      throw e;
    }
  }

  // Proactively free memory-namespace space before a large bulk write.
  async function maybeEvictBeforeLargeWrite() {
    try {
      if (await quotaNearLimit() && globalThis.__tcMemory && globalThis.__tcMemory.evictIfNeeded) {
        await globalThis.__tcMemory.evictIfNeeded();
      }
    } catch {}
  }

  // ------------------------ Index ------------------------
  async function listJobIds() {
    const res = await chrome.storage.local.get(K_INDEX);
    return res[K_INDEX] || [];
  }

  async function addJobToIndex(id) {
    const ids = await listJobIds();
    if (!ids.includes(id)) {
      ids.push(id);
      await chrome.storage.local.set({ [K_INDEX]: ids });
    }
  }

  async function removeJobFromIndex(id) {
    const ids = await listJobIds();
    const next = ids.filter(x => x !== id);
    await chrome.storage.local.set({ [K_INDEX]: next });
  }

  // ------------------------ Job meta ------------------------
  async function getJob(id) {
    const res = await chrome.storage.local.get(K_JOB(id));
    return res[K_JOB(id)] || null;
  }

  async function saveJob(job) {
    job.updatedAt = new Date().toISOString();
    await chrome.storage.local.set({ [K_JOB(job.id)]: job });
    await addJobToIndex(job.id);
  }

  async function deleteJob(id) {
    const meta = await getMeta(id);
    const chunkCount = meta ? meta.chunkCount : 0;
    const keys = [K_JOB(id), K_META(id)];
    for (let i = 0; i < chunkCount; i++) keys.push(K_ROWS(id, i));
    await chrome.storage.local.remove(keys);
    await removeJobFromIndex(id);
    // Drop cache
    for (const key of [...chunkCache.keys()]) {
      if (key.startsWith(id + ':')) chunkCache.delete(key);
    }
    for (const [key, timer] of [...flushTimers.entries()]) {
      if (key.startsWith(id + ':')) { clearTimeout(timer); flushTimers.delete(key); }
    }
  }

  async function listJobs() {
    const ids = await listJobIds();
    if (ids.length === 0) return [];
    const keys = ids.map(K_JOB);
    const res = await chrome.storage.local.get(keys);
    return ids.map(id => res[K_JOB(id)]).filter(Boolean);
  }

  // ------------------------ Meta (chunkCount + knownUrlSet) ------------------------
  async function getMeta(id) {
    const res = await chrome.storage.local.get(K_META(id));
    return res[K_META(id)] || null;
  }
  async function saveMeta(id, meta) {
    await chrome.storage.local.set({ [K_META(id)]: meta });
  }

  // ------------------------ Rows (chunked) ------------------------
  async function getChunk(jobId, chunkIdx) {
    const ck = `${jobId}:${chunkIdx}`;
    if (chunkCache.has(ck)) return chunkCache.get(ck).rows;
    const k = K_ROWS(jobId, chunkIdx);
    const res = await chrome.storage.local.get(k);
    const rows = res[k] || [];
    chunkCache.set(ck, { rows, dirty: false });
    return rows;
  }

  function markDirty(jobId, chunkIdx) {
    const ck = `${jobId}:${chunkIdx}`;
    const entry = chunkCache.get(ck);
    if (entry) entry.dirty = true;
  }

  async function scheduleFlush(jobId, chunkIdx, delayMs = FLUSH_DEBOUNCE_MS) {
    const ck = `${jobId}:${chunkIdx}`;
    markDirty(jobId, chunkIdx);
    if (flushTimers.has(ck)) clearTimeout(flushTimers.get(ck));
    flushTimers.set(ck, setTimeout(() => flushChunk(jobId, chunkIdx), delayMs));
  }

  async function flushChunk(jobId, chunkIdx) {
    const ck = `${jobId}:${chunkIdx}`;
    const entry = chunkCache.get(ck);
    if (!entry || !entry.dirty) return;
    // safeSet: on quota failure the job is paused and entry.dirty stays true
    // (data retained in cache), instead of a silent throw/retry loop.
    await safeSet({ [K_ROWS(jobId, chunkIdx)]: entry.rows }, jobId);
    entry.dirty = false;
    if (flushTimers.has(ck)) {
      clearTimeout(flushTimers.get(ck));
      flushTimers.delete(ck);
    }
  }

  async function flushAllForJob(jobId) {
    const pending = [];
    for (const ck of [...chunkCache.keys()]) {
      if (ck.startsWith(jobId + ':')) {
        const chunkIdx = parseInt(ck.slice(jobId.length + 1));
        pending.push(flushChunk(jobId, chunkIdx));
      }
    }
    await Promise.all(pending);
  }

  async function flushAll() {
    const pending = [];
    for (const ck of [...chunkCache.keys()]) {
      const [jobId, chunkIdxStr] = ck.split(':');
      pending.push(flushChunk(jobId, parseInt(chunkIdxStr)));
    }
    await Promise.all(pending);
  }

  // Write initial rows for a new job (bulk, no debounce)
  async function writeInitialRows(jobId, rows) {
    await maybeEvictBeforeLargeWrite();
    const chunkCount = Math.ceil(rows.length / ROWS_PER_CHUNK);
    const writes = {};
    for (let i = 0; i < chunkCount; i++) {
      writes[K_ROWS(jobId, i)] = rows.slice(i * ROWS_PER_CHUNK, (i + 1) * ROWS_PER_CHUNK);
    }
    await safeSet(writes, jobId);
    return chunkCount;
  }

  // findRow: locate { chunkIdx, indexInChunk } for a given row index
  function locateRow(rowIdx) {
    return { chunkIdx: Math.floor(rowIdx / ROWS_PER_CHUNK), indexInChunk: rowIdx % ROWS_PER_CHUNK };
  }

  async function updateRow(jobId, rowIdx, patch, { immediate = false } = {}) {
    const { chunkIdx, indexInChunk } = locateRow(rowIdx);
    const rows = await getChunk(jobId, chunkIdx);
    if (!rows[indexInChunk]) return null;
    Object.assign(rows[indexInChunk], patch);
    markDirty(jobId, chunkIdx);
    if (immediate) await flushChunk(jobId, chunkIdx);
    else await scheduleFlush(jobId, chunkIdx);
    return rows[indexInChunk];
  }

  async function appendRows(jobId, newRows) {
    await maybeEvictBeforeLargeWrite();
    const meta = (await getMeta(jobId)) || { chunkCount: 0, knownUrlSet: [] };
    let { chunkCount } = meta;
    // Fill the last partial chunk first
    if (chunkCount > 0) {
      const lastChunk = await getChunk(jobId, chunkCount - 1);
      while (lastChunk.length < ROWS_PER_CHUNK && newRows.length > 0) {
        lastChunk.push(newRows.shift());
      }
      await flushChunk(jobId, chunkCount - 1).catch(() => {});
      // Re-flush explicitly since we bypassed schedule
      await safeSet({ [K_ROWS(jobId, chunkCount - 1)]: lastChunk }, jobId);
    }
    while (newRows.length > 0) {
      const slice = newRows.splice(0, ROWS_PER_CHUNK);
      await safeSet({ [K_ROWS(jobId, chunkCount)]: slice }, jobId);
      chunkCount++;
    }
    meta.chunkCount = chunkCount;
    await saveMeta(jobId, meta);
    return chunkCount;
  }

  // Iterate all rows in order, invoking cb(row, rowIdx). Stop if cb returns false.
  async function forEachRow(jobId, cb) {
    const meta = await getMeta(jobId);
    if (!meta) return;
    for (let c = 0; c < meta.chunkCount; c++) {
      const rows = await getChunk(jobId, c);
      for (let i = 0; i < rows.length; i++) {
        const globalIdx = c * ROWS_PER_CHUNK + i;
        const cont = await cb(rows[i], globalIdx);
        if (cont === false) return;
      }
    }
  }

  async function findNextPending(jobId) {
    const meta = await getMeta(jobId);
    if (!meta) return null;
    for (let c = 0; c < meta.chunkCount; c++) {
      const rows = await getChunk(jobId, c);
      for (let i = 0; i < rows.length; i++) {
        if (rows[i].status === 'pending') {
          return { chunkIdx: c, indexInChunk: i, rowIdx: c * ROWS_PER_CHUNK + i, row: rows[i] };
        }
      }
    }
    return null;
  }

  async function countByStatus(jobId) {
    const counts = { pending: 0, in_progress: 0, done: 0, failed: 0, skipped: 0 };
    const meta = await getMeta(jobId);
    if (!meta) return counts;
    for (let c = 0; c < meta.chunkCount; c++) {
      const rows = await getChunk(jobId, c);
      for (const r of rows) {
        if (counts[r.status] !== undefined) counts[r.status]++;
      }
    }
    return counts;
  }

  // ------------------------ Telegram settings ------------------------
  async function getTelegram() {
    const res = await chrome.storage.local.get(K_TELEGRAM);
    return res[K_TELEGRAM] || null;
  }
  async function setTelegram(cfg) {
    if (cfg === null) await chrome.storage.local.remove(K_TELEGRAM);
    else await chrome.storage.local.set({ [K_TELEGRAM]: cfg });
  }

  // ------------------------ Quota ------------------------
  async function quotaBytes() {
    if (!chrome.storage.local.getBytesInUse) return 0;
    return await chrome.storage.local.getBytesInUse(null);
  }
  async function quotaNearLimit() {
    const used = await quotaBytes();
    return used > QUOTA_WARN_BYTES;
  }

  // ------------------------ Cache control ------------------------
  function clearCache() {
    for (const [key, timer] of flushTimers) clearTimeout(timer);
    flushTimers.clear();
    chunkCache.clear();
  }

  globalThis.__tcPersist = {
    ROWS_PER_CHUNK,
    listJobIds, getJob, saveJob, deleteJob, listJobs,
    getMeta, saveMeta,
    getChunk, scheduleFlush, flushChunk, flushAllForJob, flushAll,
    writeInitialRows, updateRow, appendRows,
    forEachRow, findNextPending, countByStatus,
    getTelegram, setTelegram,
    quotaBytes, quotaNearLimit,
    clearCache,
  };
})();
