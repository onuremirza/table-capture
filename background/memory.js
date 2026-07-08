// Table Capture - Extension-level memory (site prefs, field sets, manual tables, presets, history)
// All memory is keyed under well-known namespaces in chrome.storage.local.
//
//   prefs:site:<host>           -> { contentMode, excludedColumns, filenamePattern, paging, updatedAt }
//   fields:site:<host>          -> [{ id, name, headerSignature, linkColHint, fields, updatedAt, usageCount }]
//   manual:site:<host>:<path>   -> { parseConfig, sampleSelector, updatedAt }
//   preset:<name>               -> { name, sitePrefs, fields, createdAt }
//   history:list                -> [{ ts, url, host, rowCount, colCount, headerSig, tableType }] (capped to 50)
//   memory:index                -> { hosts: string[], presetNames: string[] } — LRU helper
//
// Quota: backed by __tcPersist.quotaBytes(). When near limit (>8MB),
// evictOldest() drops least-recently-updated host entries.

(function () {
  'use strict';
  if (typeof globalThis.__tcMemory !== 'undefined') return;

  const MAX_HOSTS = 500;
  const MAX_HISTORY = 50;
  const QUOTA_EVICT_BYTES = 8 * 1024 * 1024;

  const K_PREFS = (host) => `prefs:site:${host}`;
  const K_FIELDS = (host) => `fields:site:${host}`;
  const K_MANUAL = (host, path) => `manual:site:${host}:${path}`;
  const K_PRESET = (name) => `preset:${name}`;
  const K_HISTORY = 'history:list';
  const K_INDEX = 'memory:index';

  // ----- Index helpers -----
  async function getIndex() {
    const r = await chrome.storage.local.get(K_INDEX);
    return r[K_INDEX] || { hosts: [], presetNames: [] };
  }
  async function saveIndex(idx) {
    await chrome.storage.local.set({ [K_INDEX]: idx });
  }
  async function touchHost(host) {
    if (!host) return;
    const idx = await getIndex();
    const filtered = idx.hosts.filter(h => h !== host);
    filtered.unshift(host);
    idx.hosts = filtered.slice(0, MAX_HOSTS);
    await saveIndex(idx);
    if (filtered.length > MAX_HOSTS) {
      // Evict dropped hosts
      const evicted = filtered.slice(MAX_HOSTS);
      for (const h of evicted) {
        await chrome.storage.local.remove([K_PREFS(h), K_FIELDS(h)]);
      }
    }
  }

  // ----- Site prefs -----
  async function getSitePrefs(host) {
    if (!host) return null;
    const r = await chrome.storage.local.get(K_PREFS(host));
    return r[K_PREFS(host)] || null;
  }
  async function setSitePrefs(host, prefs) {
    if (!host) return;
    const clean = { ...prefs, updatedAt: Date.now() };
    await chrome.storage.local.set({ [K_PREFS(host)]: clean });
    await touchHost(host);
  }
  async function clearSitePrefs(host) {
    if (!host) return;
    await chrome.storage.local.remove(K_PREFS(host));
  }

  // ----- Field sets -----
  async function getFieldSets(host) {
    if (!host) return [];
    const r = await chrome.storage.local.get(K_FIELDS(host));
    return r[K_FIELDS(host)] || [];
  }
  async function saveFieldSet(host, set) {
    if (!host || !set || !Array.isArray(set.fields)) return null;
    const list = await getFieldSets(host);
    const id = set.id || ('fs_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
    const entry = {
      id,
      name: set.name || 'Untitled',
      headerSignature: set.headerSignature || '',
      linkColHint: set.linkColHint || '',
      fields: set.fields,
      updatedAt: Date.now(),
      usageCount: set.usageCount || 0,
    };
    const existing = list.findIndex(s => s.id === id);
    if (existing >= 0) list[existing] = entry;
    else list.unshift(entry);
    await chrome.storage.local.set({ [K_FIELDS(host)]: list.slice(0, 10) });
    await touchHost(host);
    return entry;
  }
  async function bumpFieldSetUsage(host, setId) {
    const list = await getFieldSets(host);
    const idx = list.findIndex(s => s.id === setId);
    if (idx < 0) return;
    list[idx].usageCount = (list[idx].usageCount || 0) + 1;
    list[idx].updatedAt = Date.now();
    await chrome.storage.local.set({ [K_FIELDS(host)]: list });
  }
  async function deleteFieldSet(host, setId) {
    const list = await getFieldSets(host);
    const next = list.filter(s => s.id !== setId);
    await chrome.storage.local.set({ [K_FIELDS(host)]: next });
  }
  // Match best field set for a current table: prefer identical headerSignature, fall back to linkColHint
  async function matchFieldSet(host, headerSignature, linkColHint) {
    const list = await getFieldSets(host);
    if (list.length === 0) return null;
    const exact = list.find(s => s.headerSignature && s.headerSignature === headerSignature);
    if (exact) return { set: exact, reason: 'headers' };
    const hint = list.find(s => s.linkColHint && s.linkColHint === linkColHint);
    if (hint) return { set: hint, reason: 'link-col' };
    return null;
  }

  // ----- Manual tables -----
  function pathPatternFor(url) {
    try {
      const u = new URL(url);
      // Strip trailing id-like segments so /product/123 and /product/456 collapse.
      const path = u.pathname.replace(/\/\d+(?=\/|$)/g, '/:id').replace(/\/+$/, '') || '/';
      return u.hostname + path;
    } catch { return 'unknown'; }
  }
  async function getManualTable(host, pathPattern) {
    const r = await chrome.storage.local.get(K_MANUAL(host, pathPattern));
    return r[K_MANUAL(host, pathPattern)] || null;
  }
  async function getManualTableForUrl(url) {
    try {
      const u = new URL(url);
      return getManualTable(u.hostname, pathPatternFor(url));
    } catch { return null; }
  }
  async function saveManualTable(url, parseConfig) {
    try {
      const u = new URL(url);
      const pattern = pathPatternFor(url);
      await chrome.storage.local.set({
        [K_MANUAL(u.hostname, pattern)]: {
          parseConfig,
          url,
          pattern,
          updatedAt: Date.now(),
        },
      });
      await touchHost(u.hostname);
    } catch {}
  }
  async function deleteManualTable(host, pathPattern) {
    await chrome.storage.local.remove(K_MANUAL(host, pathPattern));
  }
  async function listManualTables() {
    const all = await chrome.storage.local.get(null);
    return Object.entries(all)
      .filter(([k]) => k.startsWith('manual:site:'))
      .map(([k, v]) => ({ key: k, ...v }));
  }

  // ----- Presets -----
  async function listPresets() {
    const all = await chrome.storage.local.get(null);
    return Object.entries(all)
      .filter(([k]) => k.startsWith('preset:'))
      .map(([_, v]) => v);
  }
  async function savePreset(name, payload) {
    const clean = {
      name,
      sitePrefs: payload.sitePrefs || null,
      fields: payload.fields || [],
      linkColHint: payload.linkColHint || '',
      settings: payload.settings || null,
      createdAt: payload.createdAt || Date.now(),
      updatedAt: Date.now(),
    };
    await chrome.storage.local.set({ [K_PRESET(name)]: clean });
    const idx = await getIndex();
    if (!idx.presetNames.includes(name)) {
      idx.presetNames.push(name);
      await saveIndex(idx);
    }
  }
  async function getPreset(name) {
    const r = await chrome.storage.local.get(K_PRESET(name));
    return r[K_PRESET(name)] || null;
  }
  async function deletePreset(name) {
    await chrome.storage.local.remove(K_PRESET(name));
    const idx = await getIndex();
    idx.presetNames = idx.presetNames.filter(n => n !== name);
    await saveIndex(idx);
  }

  // ----- History -----
  async function listHistory() {
    const r = await chrome.storage.local.get(K_HISTORY);
    return r[K_HISTORY] || [];
  }
  async function addHistoryEntry(entry) {
    const list = await listHistory();
    list.unshift({ ts: Date.now(), ...entry });
    await chrome.storage.local.set({ [K_HISTORY]: list.slice(0, MAX_HISTORY) });
  }
  async function clearHistory() {
    await chrome.storage.local.remove(K_HISTORY);
  }

  // ----- Backup / Restore -----
  async function exportAll() {
    const all = await chrome.storage.local.get(null);
    const payload = {
      kind: 'table-capture-memory',
      version: 1,
      exportedAt: new Date().toISOString(),
      entries: {},
    };
    for (const [k, v] of Object.entries(all)) {
      if (
        k.startsWith('prefs:site:') ||
        k.startsWith('fields:site:') ||
        k.startsWith('manual:site:') ||
        k.startsWith('preset:') ||
        k === K_HISTORY ||
        k === K_INDEX
      ) {
        payload.entries[k] = v;
      }
    }
    return payload;
  }
  async function importAll(payload) {
    if (!payload || payload.kind !== 'table-capture-memory' || !payload.entries) {
      throw new Error('Invalid memory export file');
    }
    // SEC-M1: only restore keys in the memory namespaces (mirror exportAll's
    // filter). Silently drop anything else — a malicious backup must not be able
    // to write settings:telegram, crawl:* jobs, or arbitrary keys.
    const toSet = {};
    for (const [k, v] of Object.entries(payload.entries)) {
      if (
        k.startsWith('prefs:site:') ||
        k.startsWith('fields:site:') ||
        k.startsWith('manual:site:') ||
        k.startsWith('preset:') ||
        k === K_HISTORY ||
        k === K_INDEX
      ) {
        toSet[k] = v;
      }
    }
    await chrome.storage.local.set(toSet);
  }
  async function clearSite(host) {
    if (!host) return;
    const all = await chrome.storage.local.get(null);
    const keys = Object.keys(all).filter(k =>
      k === K_PREFS(host) ||
      k === K_FIELDS(host) ||
      k.startsWith(`manual:site:${host}:`)
    );
    if (keys.length) await chrome.storage.local.remove(keys);
    const idx = await getIndex();
    idx.hosts = idx.hosts.filter(h => h !== host);
    await saveIndex(idx);
  }
  async function clearAll() {
    const all = await chrome.storage.local.get(null);
    const keys = Object.keys(all).filter(k =>
      k.startsWith('prefs:site:') ||
      k.startsWith('fields:site:') ||
      k.startsWith('manual:site:') ||
      k.startsWith('preset:') ||
      k === K_HISTORY ||
      k === K_INDEX
    );
    if (keys.length) await chrome.storage.local.remove(keys);
  }

  // ----- Quota management -----
  async function quotaBytes() {
    if (!chrome.storage.local.getBytesInUse) return 0;
    return await chrome.storage.local.getBytesInUse(null);
  }
  async function evictIfNeeded() {
    const bytes = await quotaBytes();
    if (bytes < QUOTA_EVICT_BYTES) return 0;
    const idx = await getIndex();
    const evicted = idx.hosts.splice(Math.floor(MAX_HOSTS * 0.8));
    for (const h of evicted) {
      await clearSite(h);
    }
    return evicted.length;
  }

  // ----- Header signature helper -----
  function headerSignatureOf(headers) {
    if (!Array.isArray(headers)) return '';
    return headers.map(h => String(h || '').trim().toLowerCase()).join('|');
  }

  // ----- Host helper from a URL string -----
  function hostOf(url) {
    try { return new URL(url).hostname; } catch { return ''; }
  }

  globalThis.__tcMemory = {
    // core
    hostOf,
    headerSignatureOf,
    pathPatternFor,
    // site prefs
    getSitePrefs, setSitePrefs, clearSitePrefs,
    // fields
    getFieldSets, saveFieldSet, deleteFieldSet, bumpFieldSetUsage, matchFieldSet,
    // manual tables
    getManualTable, getManualTableForUrl, saveManualTable, deleteManualTable, listManualTables,
    // presets
    listPresets, savePreset, getPreset, deletePreset,
    // history
    listHistory, addHistoryEntry, clearHistory,
    // backup
    exportAll, importAll, clearSite, clearAll,
    // quota
    quotaBytes, evictIfNeeded,
  };
})();
