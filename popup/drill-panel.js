// Table Capture - Drill-Down Panel (wizard + fields memory integration)
(function () {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const el = (id) => document.getElementById(id);

  let draft = {
    fields: [],
    linkColIdx: -1,
    concurrency: 2,
    politenessMs: 1000,
    scheduleMinutes: null,
    incremental: false,
    notifyTelegram: false,
    _pendingPickerDraftId: null,
    _loadedFromSetId: null,
  };

  let currentTableData = null;
  let currentHost = null;
  let currentHeaders = [];
  let currentStep = 1;

  function esc(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function headerSig(headers) {
    if (!Array.isArray(headers)) return '';
    return headers.map(h => String(h || '').trim().toLowerCase()).join('|');
  }

  // ----- Step UI -----
  function showStep(n) {
    currentStep = n;
    const step1 = el('drill-step1');
    const step2 = el('drill-step2');
    if (step1) step1.classList.toggle('hidden', n !== 1);
    if (step2) step2.classList.toggle('hidden', n !== 2);
    document.querySelectorAll('.drill-step').forEach(chip => {
      const idx = parseInt(chip.dataset.step);
      chip.classList.toggle('active', idx === n);
      chip.classList.toggle('done', idx < n);
    });
  }
  function updateNextEnabled() {
    const btn = el('btn-drill-next');
    if (!btn) return;
    const canContinue = draft.linkColIdx >= 0 && draft.fields.length > 0 &&
                        draft.fields.every(f => f.selector && f.name);
    btn.disabled = !canContinue;
  }

  // ----- Link column population -----
  function renderLinkColumns(headers, richCells) {
    const sel = el('drill-link-col');
    if (!sel) return;
    sel.innerHTML = '';
    let candidateCount = 0;
    for (let i = 0; i < (headers || []).length; i++) {
      let isCandidate = false;
      if (richCells) {
        for (const row of richCells) {
          const c = row.cells[i];
          if (c && c.links && c.links.length > 0 && c.links[0].href) { isCandidate = true; break; }
          if (c && typeof c.text === 'string' && /^https?:\/\//i.test(c.text.trim())) { isCandidate = true; break; }
        }
      }
      if (isCandidate) {
        const opt = document.createElement('option');
        opt.value = i;
        opt.textContent = `${i}: ${headers[i] || '(no header)'}`;
        sel.appendChild(opt);
        candidateCount++;
      }
    }
    const drillSection = el('drill-section');
    if (drillSection) {
      drillSection.classList.toggle('hidden', candidateCount === 0);
      if (candidateCount > 0) {
        const h3 = drillSection.querySelector('h3');
        if (h3) {
          let badge = h3.querySelector('.section-badge');
          if (!badge) {
            badge = document.createElement('span');
            badge.className = 'section-badge';
            h3.appendChild(badge);
          }
          badge.textContent = `${candidateCount} col${candidateCount === 1 ? '' : 's'}`;
        }
      }
    }
    if (candidateCount > 0) draft.linkColIdx = parseInt(sel.value);
    updateNextEnabled();
  }

  // ----- Fields editor -----
  function renderFieldsEditor() {
    const editor = el('drill-fields-editor');
    if (!editor) return;
    if (!editor.querySelector('.drill-fields-editor-head')) {
      editor.innerHTML = `
        <div class="drill-fields-editor-head">
          <span>Fields</span>
          <div class="drill-fields-editor-actions">
            <button id="btn-drill-test-all" class="btn btn-outline btn-sm" title="Test all fields on first row">🧪 Test all</button>
            <button id="btn-drill-add-field" class="btn btn-outline btn-sm">+ Add</button>
            <button id="btn-drill-save-set" class="btn btn-outline btn-sm" title="Save for this site">💾 Save</button>
          </div>
        </div>
        <div class="drill-fields-list" id="drill-fields-list"></div>
        <div id="drill-test-preview"></div>
      `;
      el('btn-drill-test-all').onclick = testAllFields;
      el('btn-drill-add-field').onclick = () => {
        draft.fields.push({ name: 'Field ' + (draft.fields.length + 1), selector: '', attribute: 'text' });
        renderFieldsEditor();
        updateFieldsCount();
        updateNextEnabled();
      };
      el('btn-drill-save-set').onclick = saveCurrentFieldSet;
    }

    const list = el('drill-fields-list');
    list.innerHTML = '';

    draft.fields.forEach((f, idx) => {
      const card = document.createElement('div');
      card.className = 'field-card';
      card.draggable = true;
      card.dataset.idx = idx;
      card.innerHTML = `
        <div class="field-card-head">
          <span class="field-drag-handle" title="Drag to reorder">⋮⋮</span>
          <input type="text" class="field-name" data-key="name" value="${esc(f.name || '')}" placeholder="Field name">
          <button class="field-card-del" title="Remove">✕</button>
        </div>
        <div class="field-card-selector-row">
          <input type="text" class="field-selector" data-key="selector" value="${esc(f.selector || '')}" placeholder="CSS selector (e.g. h1.title)">
          <button class="field-btn-pick" title="Pick from page">🎯 Pick</button>
        </div>
        <div class="field-card-meta-row">
          <select class="field-attr" data-key="attribute">
            <option value="text"${f.attribute === 'text' ? ' selected' : ''}>text</option>
            <option value="href"${f.attribute === 'href' ? ' selected' : ''}>href</option>
            <option value="src"${f.attribute === 'src' ? ' selected' : ''}>src</option>
            <option value="html"${f.attribute === 'html' ? ' selected' : ''}>html</option>
            <option value="value"${f.attribute === 'value' ? ' selected' : ''}>value</option>
          </select>
          <button class="field-btn-test" title="Test this field">Test</button>
          <span class="field-test-result" id="field-test-${idx}">—</span>
        </div>
      `;
      card.querySelectorAll('input.field-name, input.field-selector, select.field-attr').forEach(inp => {
        const apply = () => { draft.fields[idx][inp.dataset.key] = inp.value; updateNextEnabled(); };
        inp.oninput = apply;
        inp.onchange = apply;
      });
      card.querySelector('.field-card-del').onclick = (e) => {
        e.stopPropagation();
        draft.fields.splice(idx, 1);
        renderFieldsEditor();
        updateFieldsCount();
        updateNextEnabled();
      };
      card.querySelector('.field-btn-pick').onclick = (e) => {
        e.stopPropagation();
        openSingleFieldPicker(idx);
      };
      card.querySelector('.field-btn-test').onclick = (e) => {
        e.stopPropagation();
        testSingleField(idx);
      };
      card.addEventListener('dragstart', (e) => {
        card.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(idx));
      });
      card.addEventListener('dragend', () => {
        card.classList.remove('dragging');
        list.querySelectorAll('.field-card').forEach(c => c.classList.remove('drag-over'));
      });
      card.addEventListener('dragover', (e) => { e.preventDefault(); card.classList.add('drag-over'); });
      card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
      card.addEventListener('drop', (e) => {
        e.preventDefault();
        card.classList.remove('drag-over');
        const fromIdx = parseInt(e.dataTransfer.getData('text/plain'));
        const toIdx = idx;
        if (!Number.isFinite(fromIdx) || fromIdx === toIdx) return;
        const moved = draft.fields.splice(fromIdx, 1)[0];
        draft.fields.splice(toIdx, 0, moved);
        renderFieldsEditor();
      });
      list.appendChild(card);
    });
    updateNextEnabled();
  }

  function updateFieldsCount() {
    const c = el('drill-fields-count');
    if (c) c.textContent = `${draft.fields.length} field${draft.fields.length === 1 ? '' : 's'}`;
  }

  // ----- Saved field sets (memory integration) -----
  async function loadSavedFieldSets() {
    const banner = el('drill-saved-sets');
    if (!banner || !currentHost) { if (banner) banner.classList.add('hidden'); return; }
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'MEMORY_LIST_FIELD_SETS', host: currentHost,
      });
      const sets = res?.sets || [];
      if (sets.length === 0) { banner.classList.add('hidden'); return; }

      // Find best match
      const sig = headerSig(currentHeaders);
      const linkColHint = currentHeaders[draft.linkColIdx] || '';
      let matchRes = null;
      try {
        const r = await chrome.runtime.sendMessage({
          type: 'MEMORY_MATCH_FIELD_SET',
          host: currentHost, headerSignature: sig, linkColHint,
        });
        matchRes = r?.match || null;
      } catch {}
      const matchedId = matchRes?.set?.id;

      banner.innerHTML = `
        <div class="drill-saved-sets-head">
          <span>💾 Saved fields for ${esc(currentHost)}</span>
          <span class="text-muted">${sets.length} set${sets.length === 1 ? '' : 's'}</span>
        </div>
        <div class="drill-saved-sets-chips"></div>
      `;
      const chips = banner.querySelector('.drill-saved-sets-chips');
      sets.forEach(s => {
        const chip = document.createElement('span');
        chip.className = 'saved-set-chip' + (s.id === matchedId ? ' best-match' : '');
        chip.innerHTML = `<span>${esc(s.name)} · ${s.fields.length}f</span><span class="del" title="Delete">✕</span>`;
        chip.querySelector('span:first-child').addEventListener('click', () => applyFieldSet(s));
        chip.querySelector('.del').addEventListener('click', async (e) => {
          e.stopPropagation();
          if (!confirm(`Delete saved field set "${s.name}"?`)) return;
          await chrome.runtime.sendMessage({
            type: 'MEMORY_DELETE_FIELD_SET', host: currentHost, setId: s.id,
          });
          loadSavedFieldSets();
        });
        chips.appendChild(chip);
      });
      banner.classList.remove('hidden');
    } catch { banner.classList.add('hidden'); }
  }

  function applyFieldSet(set) {
    draft.fields = set.fields.map(f => ({ ...f }));
    draft._loadedFromSetId = set.id;
    el('drill-fields-editor').classList.remove('hidden');
    renderFieldsEditor();
    updateFieldsCount();
    showToast(`Loaded "${set.name}" (${set.fields.length} fields)`, 'success');
    // Bump usage asynchronously
    if (currentHost) {
      chrome.runtime.sendMessage({
        type: 'MEMORY_BUMP_FIELD_SET_USAGE', host: currentHost, setId: set.id,
      }).catch(() => {});
    }
  }

  async function saveCurrentFieldSet() {
    if (!currentHost) { showToast('No host detected', 'error'); return; }
    if (draft.fields.length === 0) { showToast('No fields to save', 'error'); return; }
    const linkColHint = currentHeaders[draft.linkColIdx] || '';
    const name = prompt('Name this field set:', `${currentHost} · ${draft.fields.length}f`);
    if (!name) return;
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'MEMORY_SAVE_FIELD_SET',
        host: currentHost,
        set: {
          id: draft._loadedFromSetId || undefined,
          name,
          headerSignature: headerSig(currentHeaders),
          linkColHint,
          fields: draft.fields,
        },
      });
      if (res?.ok) {
        draft._loadedFromSetId = res.set?.id;
        showToast('Saved', 'success');
        loadSavedFieldSets();
      } else {
        showToast('Save failed', 'error');
      }
    } catch (e) {
      showToast('Save failed: ' + e.message, 'error');
    }
  }

  // ----- First row link extraction -----
  function getFirstRowLink() {
    if (draft.linkColIdx < 0 || !currentTableData) return null;
    const row = currentTableData.rows[0];
    if (!row) return null;
    const cell = row.cells[draft.linkColIdx];
    const href = (cell && cell.links && cell.links[0]?.href) ||
                 (cell && typeof cell.text === 'string' && /^https?:\/\//i.test(cell.text.trim()) ? cell.text.trim() : '');
    return href || null;
  }

  // ----- Field testing -----
  async function runExtractionInBackgroundTab(url, fields) {
    const tab = await chrome.tabs.create({ url, active: false });
    try {
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        try {
          const t = await chrome.tabs.get(tab.id);
          if (t.status === 'complete') break;
        } catch { throw new Error('tab closed'); }
        await new Promise(r => setTimeout(r, 250));
      }
      const [injection] = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: false },
        func: async (fs) => {
          if (window.__tcDrill && window.__tcDrill.extractFields) {
            return await window.__tcDrill.extractFields(fs, { waitReady: true });
          }
          return { __error: 'drill extractor missing' };
        },
        args: [fields],
      });
      return injection?.result || { __error: 'no result' };
    } finally {
      try { await chrome.tabs.remove(tab.id); } catch {}
    }
  }

  async function testAllFields() {
    const validFields = draft.fields.filter(f => f.selector && f.name);
    if (validFields.length === 0) { showToast('Define fields first', 'error'); return; }
    const link = getFirstRowLink();
    if (!link) { showToast('No link in first row (pick a link column)', 'error'); return; }
    const btn = el('btn-drill-test-all');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Testing...'; }
    try {
      const result = await runExtractionInBackgroundTab(link, validFields);
      if (result.__blocked) { showToast(`Blocked: ${result.__blocked}`, 'error'); return; }
      if (result.__error) { showToast(`Error: ${result.__error}`, 'error'); return; }
      renderTestPreview(validFields, result.fields || {});
    } catch (e) {
      showToast('Test error: ' + e.message, 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '🧪 Test all'; }
    }
  }

  function renderTestPreview(fields, results) {
    const box = el('drill-test-preview');
    if (!box) return;
    const rows = fields.map(f => {
      const v = results[f.name];
      const ok = v != null && v !== '';
      const short = ok ? String(v).substring(0, 80) : '(empty)';
      return `
        <div class="test-preview-row ${ok ? 'ok' : 'fail'}">
          <span class="icon">${ok ? '✅' : '❌'}</span>
          <span class="field-name">${esc(f.name)}</span>
          <span class="field-val" title="${esc(String(v || ''))}">${esc(short)}</span>
        </div>
      `;
    }).join('');
    box.innerHTML = `
      <div class="test-preview">
        <div class="test-preview-head">
          <span>Test results (first row)</span>
          <button class="test-preview-close" title="Close">✕</button>
        </div>
        <div class="test-preview-body">${rows}</div>
      </div>
    `;
    box.querySelector('.test-preview-close').onclick = () => { box.innerHTML = ''; };
  }

  async function testSingleField(idx) {
    const f = draft.fields[idx];
    if (!f || !f.selector) { flashFieldResult(idx, 'fail', 'selector empty'); return; }
    const link = getFirstRowLink();
    if (!link) { flashFieldResult(idx, 'fail', 'no link'); return; }
    flashFieldResult(idx, '', '⏳ testing...');
    try {
      const result = await runExtractionInBackgroundTab(link, [f]);
      if (result.__error) { flashFieldResult(idx, 'fail', result.__error); return; }
      if (result.__blocked) { flashFieldResult(idx, 'fail', 'blocked: ' + result.__blocked); return; }
      const v = result.fields && result.fields[f.name];
      if (v != null && v !== '') flashFieldResult(idx, 'ok', String(v));
      else flashFieldResult(idx, 'fail', '(empty)');
    } catch (e) {
      flashFieldResult(idx, 'fail', e.message);
    }
  }
  function flashFieldResult(idx, type, text) {
    const el2 = document.getElementById('field-test-' + idx);
    if (!el2) return;
    el2.className = 'field-test-result ' + (type || '');
    el2.textContent = text;
    el2.title = text;
  }

  // ----- Picker flows — no more storage roundtrip -----
  async function openSingleFieldPicker(idx) {
    const link = getFirstRowLink();
    if (!link) { showToast('Pick a link column first', 'error'); return; }
    const pickId = 'pick_' + Date.now();
    draft._pendingPickerDraftId = 'SINGLE:' + pickId + ':' + idx;
    await chrome.runtime.sendMessage({
      type: 'DRILL_PICKER_START',
      jobDraftId: draft._pendingPickerDraftId,
      firstRowLink: link,
    });
    showToast('Pick the element on the opened page → selector will update here', '');
  }

  async function openVisualPicker() {
    if (draft.linkColIdx < 0 || !currentTableData) {
      showToast('Pick a link column first', 'error');
      return;
    }
    const firstRow = currentTableData.rows[0];
    if (!firstRow) { showToast('Table has no rows', 'error'); return; }
    const cell = firstRow.cells[draft.linkColIdx];
    const href = (cell && cell.links && cell.links[0]?.href) ||
                 (cell && typeof cell.text === 'string' && /^https?:\/\//i.test(cell.text.trim()) ? cell.text.trim() : '');
    if (!href) { showToast('No link in first row', 'error'); return; }

    const draftId = 'draft_' + Date.now();
    draft._pendingPickerDraftId = draftId;
    await chrome.runtime.sendMessage({
      type: 'DRILL_PICKER_START', jobDraftId: draftId, firstRowLink: href,
    });
    showToast('Pick fields on the opened page → "✓ Save & Close"', '');
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type !== 'DRILL_FIELDS_SAVED') return;
    const pendingId = draft._pendingPickerDraftId;
    if (!pendingId || msg.jobDraftId !== pendingId) return;
    draft._pendingPickerDraftId = null;

    if (!Array.isArray(msg.fields) || msg.fields.length === 0) {
      showToast('Cancelled', '');
      return;
    }

    // Single-field pick: update only that field's selector/attribute
    if (pendingId.startsWith('SINGLE:')) {
      const parts = pendingId.split(':');
      const idx = parseInt(parts[parts.length - 1]);
      const picked = msg.fields[0];
      if (draft.fields[idx] && picked) {
        draft.fields[idx].selector = picked.selector || '';
        if (picked.attribute) draft.fields[idx].attribute = picked.attribute;
        renderFieldsEditor();
        showToast('✓ Selector updated', 'success');
      }
      return;
    }

    // Full visual pick — replace field list
    draft.fields = msg.fields;
    el('drill-fields-editor').classList.remove('hidden');
    renderFieldsEditor();
    updateFieldsCount();
    showToast(`${msg.fields.length} fields defined`, 'success');
  });

  async function refreshDrillPanelForTable(tableId) {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const response = await chrome.tabs.sendMessage(tab.id, {
        type: 'EXTRACT_TABLE_DATA', tableId, options: { mode: 'rich' },
      });
      if (response && response.data) {
        currentTableData = response.data;
        currentHeaders = response.data.headers || [];
        try { currentHost = new URL(tab.url).hostname; } catch { currentHost = null; }
        renderLinkColumns(response.data.headers, response.data.rows);
        await loadSavedFieldSets();
      }
    } catch { currentTableData = null; }
  }

  // ----- Start crawl -----
  async function startCrawl() {
    if (!currentTableData) { showToast('No table data', 'error'); return; }
    if (draft.linkColIdx < 0) { showToast('Pick a link column', 'error'); return; }
    if (draft.fields.length === 0) { showToast('Define at least one field', 'error'); return; }

    draft.concurrency = parseInt(el('drill-concurrency').value) || 2;
    draft.politenessMs = parseInt(el('drill-politeness').value) || 1000;
    draft.scheduleMinutes = el('drill-schedule').value ? parseInt(el('drill-schedule').value) : null;
    draft.incremental = el('drill-incremental').checked;
    draft.notifyTelegram = el('drill-notify-telegram').checked;
    draft.linkColIdx = parseInt(el('drill-link-col').value);

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const tableTitle = currentTableData.metadata?.pageTitle || tab.title || 'Untitled';

    const cfg = {
      name: `Crawl · ${tableTitle.substring(0, 40)}`,
      sourceUrl: currentTableData.metadata?.sourceUrl || tab.url,
      sourceTable: {
        headers: currentTableData.headers,
        rows: currentTableData.rows,
        tableType: currentTableData.metadata?.type || 'standard',
      },
      tableIndexHint: 0,
      linkColumnIndex: draft.linkColIdx,
      fields: draft.fields,
      settings: { concurrency: draft.concurrency, politenessMs: draft.politenessMs },
      schedule: draft.scheduleMinutes ? { intervalMinutes: draft.scheduleMinutes, incremental: draft.incremental } : null,
      notify: { telegram: draft.notifyTelegram },
    };

    const res = await chrome.runtime.sendMessage({ type: 'DRILL_CREATE_JOB', config: cfg });
    if (!res || !res.ok) { showToast('Job failed: ' + (res?.error || ''), 'error'); return; }

    const jobId = res.job.id;
    await chrome.runtime.sendMessage({ type: 'DRILL_START_JOB', jobId });
    if (draft.scheduleMinutes) {
      await chrome.runtime.sendMessage({
        type: 'DRILL_SCHEDULE_SET', jobId,
        intervalMinutes: draft.scheduleMinutes,
        incremental: draft.incremental,
      });
    }

    // Auto-save the field set for future trips to this host
    if (currentHost && !draft._loadedFromSetId) {
      chrome.runtime.sendMessage({
        type: 'MEMORY_SAVE_FIELD_SET',
        host: currentHost,
        set: {
          name: `Auto · ${tableTitle.substring(0, 30)}`,
          headerSignature: headerSig(currentHeaders),
          linkColHint: currentHeaders[draft.linkColIdx] || '',
          fields: draft.fields,
        },
      }).catch(() => {});
    }

    showToast(`Job started (${res.job.progress.pending} rows)`, 'success');
    window.dispatchEvent(new CustomEvent('tc-switch-view', { detail: { view: 'jobs' } }));
  }

  function showToast(msg, type) {
    const t = el('toast');
    if (!t) return;
    t.className = 'toast ' + (type || '');
    t.textContent = msg;
    t.classList.remove('hidden');
    setTimeout(() => t.classList.add('hidden'), 2500);
  }

  // ----- Presets -----
  async function renderPresetRow() {
    const step1 = el('drill-step1');
    if (!step1) return;
    let row = el('drill-preset-row');
    const res = await chrome.runtime.sendMessage({ type: 'MEMORY_LIST_PRESETS' });
    const presets = res?.presets || [];
    if (!row) {
      row = document.createElement('div');
      row.id = 'drill-preset-row';
      row.className = 'drill-preset-row';
      row.innerHTML = `
        <span>Preset:</span>
        <select id="drill-preset-select">
          <option value="">— none —</option>
        </select>
        <button id="btn-drill-preset-apply" class="btn btn-outline btn-sm">Apply</button>
        <button id="btn-drill-preset-save" class="btn btn-outline btn-sm" title="Save current fields as preset">💾 Save preset</button>
      `;
      step1.insertBefore(row, step1.firstChild);
      el('btn-drill-preset-apply').addEventListener('click', applySelectedPreset);
      el('btn-drill-preset-save').addEventListener('click', saveAsPreset);
    }
    const sel = el('drill-preset-select');
    sel.innerHTML = '<option value="">— none —</option>' +
      presets.map(p => `<option value="${esc(p.name)}">${esc(p.name)} · ${(p.fields || []).length}f</option>`).join('');
  }
  async function applySelectedPreset() {
    const name = el('drill-preset-select').value;
    if (!name) return;
    const res = await chrome.runtime.sendMessage({ type: 'MEMORY_GET_PRESET', name });
    const p = res?.preset;
    if (!p) { showToast('Preset not found', 'error'); return; }
    draft.fields = (p.fields || []).map(f => ({ ...f }));
    el('drill-fields-editor').classList.remove('hidden');
    renderFieldsEditor();
    updateFieldsCount();
    updateNextEnabled();
    showToast(`Applied preset "${name}"`, 'success');
  }
  async function saveAsPreset() {
    if (draft.fields.length === 0) { showToast('Define fields first', 'error'); return; }
    const name = prompt('Preset name:', '');
    if (!name) return;
    await chrome.runtime.sendMessage({
      type: 'MEMORY_SAVE_PRESET',
      name,
      payload: {
        fields: draft.fields,
        linkColHint: currentHeaders[draft.linkColIdx] || '',
        settings: { concurrency: draft.concurrency, politenessMs: draft.politenessMs },
      },
    });
    showToast('Preset saved', 'success');
    renderPresetRow();
  }

  function bind() {
    const vBtn = el('btn-drill-config-visual'); if (vBtn) vBtn.addEventListener('click', openVisualPicker);
    const mBtn = el('btn-drill-config-manual'); if (mBtn) mBtn.addEventListener('click', () => {
      el('drill-fields-editor').classList.toggle('hidden');
      if (draft.fields.length === 0) {
        draft.fields.push({ name: 'Field 1', selector: '', attribute: 'text' });
      }
      renderFieldsEditor();
      updateFieldsCount();
    });
    const sBtn = el('btn-start-crawl'); if (sBtn) sBtn.addEventListener('click', startCrawl);
    const lSel = el('drill-link-col'); if (lSel) lSel.addEventListener('change', (e) => {
      draft.linkColIdx = parseInt(e.target.value);
      loadSavedFieldSets();
      updateNextEnabled();
    });
    const nextBtn = el('btn-drill-next'); if (nextBtn) nextBtn.addEventListener('click', () => showStep(2));
    const backBtn = el('btn-drill-back'); if (backBtn) backBtn.addEventListener('click', () => showStep(1));
  }

  window.__tcDrillPanel = {
    onTableSelected: async (tableId) => {
      draft.linkColIdx = -1;
      draft.concurrency = parseInt(el('drill-concurrency')?.value) || 2;
      draft.politenessMs = parseInt(el('drill-politeness')?.value) || 1000;
      draft.scheduleMinutes = null;
      draft.incremental = false;
      draft.notifyTelegram = false;
      draft._loadedFromSetId = null;
      showStep(1);
      await refreshDrillPanelForTable(tableId);
      renderPresetRow().catch(() => {});
      if (draft.fields.length > 0) {
        el('drill-fields-editor').classList.remove('hidden');
        renderFieldsEditor();
        updateFieldsCount();
      }
    },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})();
