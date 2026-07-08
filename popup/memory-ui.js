// Memory & Settings modal UI — lists site prefs, field sets, manual templates, presets, history
(function () {
  'use strict';

  const el = (id) => document.getElementById(id);
  const modal = () => el('memory-modal');

  function esc(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function fmtTime(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    return d.toLocaleString();
  }
  function toast(msg, type) {
    const t = el('toast');
    if (!t) return;
    t.className = 'toast ' + (type || '');
    t.textContent = msg;
    t.classList.remove('hidden');
    setTimeout(() => t.classList.add('hidden'), 2500);
  }

  async function open() {
    modal().classList.remove('hidden');
    renderActivePanel();
  }
  function close() { modal().classList.add('hidden'); }

  function renderActivePanel() {
    const activeTab = document.querySelector('.memory-tab.active');
    const tab = activeTab ? activeTab.dataset.tab : 'site-prefs';
    if (tab === 'site-prefs') renderSitePrefs();
    else if (tab === 'field-sets') renderFieldSets();
    else if (tab === 'manual-tables') renderManualTables();
    else if (tab === 'presets') renderPresets();
    else if (tab === 'history') renderHistory();
  }

  async function renderSitePrefs() {
    const host = el('memory-list-site-prefs');
    host.innerHTML = 'Loading…';
    const res = await chrome.runtime.sendMessage({ type: 'MEMORY_LIST_INDEX' });
    if (!res?.ok) { host.innerHTML = '<div class="text-muted">Failed to load</div>'; return; }
    const rows = res.rows.filter(r => r.hasPrefs);
    if (rows.length === 0) { host.innerHTML = '<div class="text-muted">No site preferences yet</div>'; return; }
    host.innerHTML = rows.map(r => `
      <div class="memory-item" data-host="${esc(r.host)}">
        <div class="memory-item-main">
          <div class="memory-item-title">${esc(r.host)}</div>
          <div class="memory-item-sub">${fmtTime(r.prefsUpdatedAt)} · ${r.fieldSetCount} field sets · ${r.manualCount} manual</div>
        </div>
        <div class="memory-item-actions">
          <button class="btn btn-outline btn-sm" data-act="clear-site">Clear all</button>
          <button class="btn btn-danger btn-sm" data-act="del-prefs">Delete prefs</button>
        </div>
      </div>
    `).join('');
    host.querySelectorAll('.memory-item').forEach(row => {
      const h = row.dataset.host;
      row.querySelector('[data-act="del-prefs"]').addEventListener('click', async () => {
        await chrome.runtime.sendMessage({ type: 'MEMORY_CLEAR_SITE_PREFS', host: h });
        renderSitePrefs();
      });
      row.querySelector('[data-act="clear-site"]').addEventListener('click', async () => {
        if (!confirm(`Clear ALL memory for ${h}? (prefs, fields, manual templates)`)) return;
        await chrome.runtime.sendMessage({ type: 'MEMORY_CLEAR_SITE', host: h });
        renderSitePrefs();
      });
    });
  }

  async function renderFieldSets() {
    const host = el('memory-list-field-sets');
    host.innerHTML = 'Loading…';
    const res = await chrome.runtime.sendMessage({ type: 'MEMORY_LIST_INDEX' });
    if (!res?.ok) { host.innerHTML = '<div class="text-muted">Failed</div>'; return; }
    const rows = res.rows.filter(r => r.fieldSetCount > 0);
    if (rows.length === 0) { host.innerHTML = '<div class="text-muted">No saved field sets yet</div>'; return; }
    const all = [];
    for (const r of rows) {
      const set = await chrome.runtime.sendMessage({ type: 'MEMORY_LIST_FIELD_SETS', host: r.host });
      (set?.sets || []).forEach(s => all.push({ host: r.host, ...s }));
    }
    host.innerHTML = all.map(s => `
      <div class="memory-item" data-host="${esc(s.host)}" data-id="${esc(s.id)}">
        <div class="memory-item-main">
          <div class="memory-item-title">${esc(s.name)} <span class="text-muted">· ${s.fields.length} fields · ${esc(s.host)}</span></div>
          <div class="memory-item-sub">used ${s.usageCount || 0}× · ${fmtTime(s.updatedAt)}</div>
        </div>
        <div class="memory-item-actions">
          <button class="btn btn-danger btn-sm" data-act="del">Delete</button>
        </div>
      </div>
    `).join('');
    host.querySelectorAll('.memory-item').forEach(row => {
      row.querySelector('[data-act="del"]').addEventListener('click', async () => {
        await chrome.runtime.sendMessage({
          type: 'MEMORY_DELETE_FIELD_SET',
          host: row.dataset.host, setId: row.dataset.id,
        });
        renderFieldSets();
      });
    });
  }

  async function renderManualTables() {
    const host = el('memory-list-manual-tables');
    host.innerHTML = 'Loading…';
    // Fetch via storage.local directly via MEMORY_LIST_INDEX + follow-up reads
    const all = await chrome.storage.local.get(null);
    const entries = Object.entries(all)
      .filter(([k]) => k.startsWith('manual:site:'))
      .map(([k, v]) => ({ key: k, ...v }));
    if (entries.length === 0) { host.innerHTML = '<div class="text-muted">No manual templates yet</div>'; return; }
    host.innerHTML = entries.map(e => `
      <div class="memory-item" data-key="${esc(e.key)}">
        <div class="memory-item-main">
          <div class="memory-item-title">${esc(e.pattern || e.key)}</div>
          <div class="memory-item-sub">${fmtTime(e.updatedAt)} · ${esc((e.parseConfig?.rowMode || '') + '/' + (e.parseConfig?.colMode || ''))}</div>
        </div>
        <div class="memory-item-actions">
          <button class="btn btn-danger btn-sm" data-act="del">Delete</button>
        </div>
      </div>
    `).join('');
    host.querySelectorAll('.memory-item').forEach(row => {
      row.querySelector('[data-act="del"]').addEventListener('click', async () => {
        await chrome.storage.local.remove(row.dataset.key);
        renderManualTables();
      });
    });
  }

  async function renderPresets() {
    const host = el('memory-list-presets');
    host.innerHTML = 'Loading…';
    const res = await chrome.runtime.sendMessage({ type: 'MEMORY_LIST_PRESETS' });
    const list = res?.presets || [];
    if (list.length === 0) { host.innerHTML = '<div class="text-muted">No presets saved yet — save one from a configured drill</div>'; return; }
    host.innerHTML = list.map(p => `
      <div class="memory-item" data-name="${esc(p.name)}">
        <div class="memory-item-main">
          <div class="memory-item-title">${esc(p.name)}</div>
          <div class="memory-item-sub">${(p.fields || []).length} fields · ${fmtTime(p.updatedAt)}</div>
        </div>
        <div class="memory-item-actions">
          <button class="btn btn-danger btn-sm" data-act="del">Delete</button>
        </div>
      </div>
    `).join('');
    host.querySelectorAll('.memory-item').forEach(row => {
      row.querySelector('[data-act="del"]').addEventListener('click', async () => {
        await chrome.runtime.sendMessage({ type: 'MEMORY_DELETE_PRESET', name: row.dataset.name });
        renderPresets();
      });
    });
  }

  async function renderHistory() {
    const host = el('memory-list-history');
    host.innerHTML = 'Loading…';
    const res = await chrome.runtime.sendMessage({ type: 'MEMORY_LIST_HISTORY' });
    const list = res?.history || [];
    if (list.length === 0) { host.innerHTML = '<div class="text-muted">No captures yet</div>'; return; }
    const head = `
      <div class="memory-item" style="background:var(--bg-secondary);font-weight:600">
        <div class="memory-item-main">Last ${list.length} captures</div>
        <div class="memory-item-actions">
          <button id="memory-history-clear" class="btn btn-danger btn-sm">Clear</button>
        </div>
      </div>
    `;
    host.innerHTML = head + list.map(h => `
      <div class="memory-item">
        <div class="memory-item-main">
          <div class="memory-item-title">${esc(h.title || h.host || '—')}</div>
          <div class="memory-item-sub">${fmtTime(h.ts)} · ${h.rowCount || 0}r × ${h.colCount || 0}c · ${esc(h.format || '')}</div>
        </div>
      </div>
    `).join('');
    const clrBtn = el('memory-history-clear');
    if (clrBtn) clrBtn.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ type: 'MEMORY_CLEAR_HISTORY' });
      renderHistory();
    });
  }

  async function exportAll() {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'MEMORY_EXPORT_ALL' });
      if (!res?.ok) { toast('Export failed', 'error'); return; }
      const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `table-capture-memory-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      toast('Memory exported', 'success');
    } catch (e) { toast('Export error: ' + e.message, 'error'); }
  }

  async function importAll(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const payload = JSON.parse(text);
      const res = await chrome.runtime.sendMessage({ type: 'MEMORY_IMPORT_ALL', payload });
      if (!res?.ok) { toast('Import failed: ' + (res?.error || ''), 'error'); return; }
      toast('Memory imported', 'success');
      renderActivePanel();
    } catch (e) { toast('Import error: ' + e.message, 'error'); }
  }

  async function clearAll() {
    if (!confirm('Delete ALL memory (prefs, fields, manual templates, presets, history)? This cannot be undone.')) return;
    await chrome.runtime.sendMessage({ type: 'MEMORY_CLEAR_ALL' });
    toast('All memory cleared', 'success');
    renderActivePanel();
  }

  function bind() {
    // Tabs
    document.querySelectorAll('.memory-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.memory-tab').forEach(b => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.memory-panel').forEach(p => {
          p.classList.toggle('active', p.dataset.panel === btn.dataset.tab);
        });
        renderActivePanel();
      });
    });
    // Close
    const closeBtn = el('btn-memory-close');
    if (closeBtn) closeBtn.addEventListener('click', close);
    const backdrop = document.querySelector('#memory-modal .modal-backdrop');
    if (backdrop) backdrop.addEventListener('click', close);
    // Backup
    const expBtn = el('btn-memory-export');
    if (expBtn) expBtn.addEventListener('click', exportAll);
    const impInput = el('memory-import-file');
    if (impInput) impInput.addEventListener('change', (e) => importAll(e.target.files[0]));
    const clrBtn = el('btn-memory-clear-all');
    if (clrBtn) clrBtn.addEventListener('click', clearAll);
  }

  window.__tcMemoryUI = { open, close };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})();
