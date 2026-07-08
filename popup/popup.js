// Table Capture - Main UI logic (side panel)
(function () {
  'use strict';

  // State
  let tables = [];
  let selectedTableId = null;
  let selectedTableIndex = -1;
  let selectedRows = null;
  let excludedColumns = new Set();
  let autoPagedData = null;
  let isAutoPaging = false;
  let currentHost = null;
  let sitePrefsLoaded = false;
  let sitePrefsSaveTimer = null;

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  const emptyState = $('#empty-state');
  const tableList = $('#table-list');
  const detailPanel = $('#table-detail');
  const previewContainer = $('#preview-container');
  const columnToggles = $('#column-toggles');

  async function init() {
    await resolveCurrentHost();
    await scanTables();
    bindEvents();
    bindViewSwitcher();
    await setupCollapsibleSections();
    await maybeShowOnboarding();
  }

  async function maybeShowOnboarding() {
    try {
      const res = await chrome.storage.local.get('onboarding:seen-v1');
      if (res['onboarding:seen-v1']) return;

      const hint = document.createElement('div');
      hint.className = 'onboarding-callout';
      hint.innerHTML = `
        <div class="onboarding-title">👋 Welcome to Table Capture</div>
        <div class="onboarding-body">
          <ul>
            <li>Tables on the page appear automatically below.</li>
            <li>Don't see your data? Right-click any element → <strong>"Capture as Table"</strong>.</li>
            <li>Use <strong>Follow Links</strong> to open each row and extract fields.</li>
            <li>Press <strong>?</strong> for shortcuts. Your preferences are remembered per site.</li>
          </ul>
        </div>
        <div class="onboarding-actions">
          <button class="btn btn-primary btn-sm" id="onboarding-ok">Got it</button>
        </div>
      `;
      document.body.appendChild(hint);
      hint.querySelector('#onboarding-ok').addEventListener('click', async () => {
        hint.remove();
        await chrome.storage.local.set({ 'onboarding:seen-v1': true });
      });
    } catch {}
  }

  async function resolveCurrentHost() {
    try {
      const tab = await getActiveTab();
      currentHost = new URL(tab.url).hostname;
    } catch { currentHost = null; }
  }

  // Collapsible sections with chevron + persistent state
  async function setupCollapsibleSections() {
    const CHEVRON = '<svg class="section-chevron" viewBox="0 0 16 16" fill="currentColor"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    const DEFAULTS = {
      'Preview': true, 'Content Mode': true, 'Row Selection': false,
      'Columns': true, 'Auto-Paging': false, 'Follow Links': false,
      'Filename': false,
    };

    const stateRes = await chrome.storage.local.get('ui:sections').catch(() => ({}));
    const saved = (stateRes && stateRes['ui:sections']) || {};

    document.querySelectorAll('.detail-panel .section').forEach(section => {
      const h3 = section.querySelector('h3');
      if (!h3) return;
      if (section.querySelector('.section-header')) return;

      const rawLabel = h3.textContent.trim();
      const key = rawLabel.replace(/[^a-zA-Z ]/g, '').trim().split(/\s+/).slice(0, 3).join(' ');

      const header = document.createElement('div');
      header.className = 'section-header';
      header.appendChild(h3);
      const chevronWrap = document.createElement('span');
      chevronWrap.innerHTML = CHEVRON;
      header.appendChild(chevronWrap.firstElementChild);

      const body = document.createElement('div');
      body.className = 'section-body';
      while (section.firstChild) body.appendChild(section.firstChild);
      section.appendChild(header);
      section.appendChild(body);

      const isOpen = key in saved ? saved[key] : (DEFAULTS[rawLabel] !== false);
      if (!isOpen) section.classList.add('collapsed');

      header.addEventListener('click', async () => {
        section.classList.toggle('collapsed');
        const open = !section.classList.contains('collapsed');
        const cur = await chrome.storage.local.get('ui:sections').catch(() => ({}));
        const map = (cur && cur['ui:sections']) || {};
        map[key] = open;
        await chrome.storage.local.set({ 'ui:sections': map });
      });
    });
  }

  function bindViewSwitcher() {
    document.querySelectorAll('.view-tab').forEach(btn => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });
    window.addEventListener('tc-switch-view', (e) => switchView(e.detail.view));
  }

  function switchView(view) {
    document.querySelectorAll('.view-tab').forEach(b => {
      b.classList.toggle('active', b.dataset.view === view);
    });
    document.getElementById('tables-view').classList.toggle('hidden', view !== 'tables');
    document.getElementById('jobs-view').classList.toggle('hidden', view !== 'jobs');
    if (view === 'jobs' && window.__tcJobsView) window.__tcJobsView.refresh();
  }

  async function getActiveTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab;
  }

  async function sendToContent(message) {
    const tab = await getActiveTab();
    return chrome.tabs.sendMessage(tab.id, message);
  }

  // ---- Table Scanning ----
  async function scanTables() {
    try {
      const response = await sendToContent({ type: 'GET_TABLES' });
      tables = response.tables || [];
      renderTableList();
    } catch (err) {
      tables = [];
      renderTableList();
    }
  }

  function renderTableList() {
    if (tables.length === 0) {
      emptyState.classList.remove('hidden');
      tableList.classList.add('hidden');
      return;
    }
    emptyState.classList.add('hidden');
    tableList.classList.remove('hidden');

    tableList.innerHTML = tables.map((table, index) => {
      const headers = table.headers.length > 0
        ? table.headers.slice(0, 4).join(', ') + (table.headers.length > 4 ? '...' : '')
        : 'No headers detected';

      const typeBadge = table.type !== 'standard'
        ? `<span class="table-card-badge ${table.type === 'manual' ? 'manual' : ''}">${table.type}</span>`
        : '';

      return `
        <div class="table-card" data-table-id="${table.id}" data-index="${index}">
          <div class="table-card-icon">
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
              <rect x="1" y="1" width="16" height="16" rx="2" stroke="currentColor" stroke-width="1.5" fill="none"/>
              <line x1="6" y1="1" x2="6" y2="17" stroke="currentColor" stroke-width="1"/>
              <line x1="12" y1="1" x2="12" y2="17" stroke="currentColor" stroke-width="1"/>
              <line x1="1" y1="6" x2="17" y2="6" stroke="currentColor" stroke-width="1"/>
              <line x1="1" y1="12" x2="17" y2="12" stroke="currentColor" stroke-width="1"/>
            </svg>
          </div>
          <div class="table-card-info">
            <div class="table-card-title">Table ${index + 1} ${typeBadge}</div>
            <div class="table-card-headers">${escapeHtml(headers)}</div>
            <div class="table-card-meta">
              <span>${table.rowCount} rows</span>
              <span>${table.colCount} cols</span>
            </div>
          </div>
        </div>
      `;
    }).join('');

    tableList.querySelectorAll('.table-card').forEach(card => {
      card.addEventListener('click', () => {
        const tableId = card.dataset.tableId;
        const index = parseInt(card.dataset.index);
        selectTable(tableId, index);
      });
      card.addEventListener('mouseenter', () => {
        sendToContent({ type: 'HIGHLIGHT_TABLE', tableId: card.dataset.tableId }).catch(() => {});
      });
      card.addEventListener('mouseleave', () => {
        sendToContent({ type: 'CLEAR_OVERLAYS' }).catch(() => {});
      });
    });
  }

  // ---- Table Detail ----
  async function selectTable(tableId, index) {
    selectedTableId = tableId;
    selectedTableIndex = index;
    selectedRows = null;
    excludedColumns.clear();
    autoPagedData = null;
    sitePrefsLoaded = false;

    tableList.classList.add('hidden');
    detailPanel.classList.remove('hidden');

    const table = tables[index];
    $('#detail-title').textContent = `Table ${index + 1}`;
    $('#detail-info').textContent = `${table.rowCount} rows × ${table.colCount} cols • ${table.type}`;

    // Reset UI state
    $('#chk-select-rows').checked = false;
    $('#row-selection-info').classList.add('hidden');
    $('input[name="content-mode"][value="plain"]').checked = true;
    $('#export-filename').value = '';
    $('#paging-status').classList.add('hidden');
    $('#paging-options').classList.add('hidden');
    $('#paging-progress').classList.add('hidden');
    $('#detail-memory-badge').classList.add('hidden');

    sendToContent({ type: 'HIGHLIGHT_TABLE', tableId: tableId }).catch(() => {});
    renderColumnToggles(table);
    loadPreview(tableId);

    // Load site preferences for current host and apply
    await loadAndApplySitePrefs(table);

    if (window.__tcDrillPanel) window.__tcDrillPanel.onTableSelected(tableId, table);
  }

  async function loadAndApplySitePrefs(table) {
    if (!currentHost) return;
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'MEMORY_GET_SITE_PREFS',
        host: currentHost,
      });
      if (!res?.prefs) return;
      const p = res.prefs;

      // Content mode
      if (p.contentMode) {
        const radio = document.querySelector(`input[name="content-mode"][value="${p.contentMode}"]`);
        if (radio) radio.checked = true;
      }
      // Excluded columns — apply only if header signature matches the current table
      if (Array.isArray(p.excludedColumns) && p.headerSignature &&
          p.headerSignature === headerSig(table.headers)) {
        excludedColumns = new Set(p.excludedColumns);
        columnToggles.querySelectorAll('.col-toggle').forEach(t => {
          const col = parseInt(t.dataset.col);
          if (excludedColumns.has(col)) {
            t.classList.remove('active');
            t.classList.add('excluded');
          }
        });
      }
      // Filename pattern
      if (p.filenamePattern) $('#export-filename').value = p.filenamePattern;
      // Paging
      if (p.paging) {
        if (p.paging.delay) $('#paging-delay').value = p.paging.delay;
        if (p.paging.max) $('#paging-max').value = p.paging.max;
        if (p.paging.forceType) $('#force-paging-type').value = p.paging.forceType;
      }
      sitePrefsLoaded = true;
      $('#detail-memory-badge').classList.remove('hidden');
    } catch {}
  }

  function headerSig(headers) {
    if (!Array.isArray(headers)) return '';
    return headers.map(h => String(h || '').trim().toLowerCase()).join('|');
  }

  function scheduleSitePrefsSave() {
    if (!currentHost || selectedTableId == null) return;
    if (sitePrefsSaveTimer) clearTimeout(sitePrefsSaveTimer);
    sitePrefsSaveTimer = setTimeout(saveSitePrefs, 500);
  }

  async function saveSitePrefs() {
    if (!currentHost) return;
    const table = tables[selectedTableIndex];
    if (!table) return;
    const prefs = {
      contentMode: (document.querySelector('input[name="content-mode"]:checked') || {}).value || 'plain',
      excludedColumns: [...excludedColumns],
      headerSignature: headerSig(table.headers),
      filenamePattern: $('#export-filename').value.trim(),
      paging: {
        delay: parseInt($('#paging-delay').value) || 1000,
        max: parseInt($('#paging-max').value) || 100,
        forceType: $('#force-paging-type').value || '',
      },
    };
    try {
      await chrome.runtime.sendMessage({
        type: 'MEMORY_SET_SITE_PREFS', host: currentHost, prefs,
      });
    } catch {}
  }

  async function clearSitePrefsForHost() {
    if (!currentHost) return;
    try {
      await chrome.runtime.sendMessage({ type: 'MEMORY_CLEAR_SITE_PREFS', host: currentHost });
      $('#detail-memory-badge').classList.add('hidden');
      sitePrefsLoaded = false;
      showToast('Site preferences cleared', 'success');
    } catch {}
  }

  function renderColumnToggles(table) {
    if (table.headers.length === 0) {
      $('#column-section').classList.add('hidden');
      return;
    }
    $('#column-section').classList.remove('hidden');
    columnToggles.innerHTML = table.headers.map((header, i) => {
      return `<span class="col-toggle active" data-col="${i}" title="${escapeHtml(header)}">${escapeHtml(header.substring(0, 15))}</span>`;
    }).join('');

    columnToggles.querySelectorAll('.col-toggle').forEach(toggle => {
      toggle.addEventListener('click', () => {
        const col = parseInt(toggle.dataset.col);
        if (excludedColumns.has(col)) {
          excludedColumns.delete(col);
          toggle.classList.remove('excluded');
          toggle.classList.add('active');
        } else {
          excludedColumns.add(col);
          toggle.classList.remove('active');
          toggle.classList.add('excluded');
        }
        sendToContent({ type: 'TOGGLE_COLUMN', colIndex: col }).catch(() => {});
        scheduleSitePrefsSave();
      });
    });
  }

  async function loadPreview(tableId) {
    previewContainer.innerHTML = '<div class="preview-loading">Loading preview...</div>';
    try {
      const response = await sendToContent({
        type: 'PREVIEW_TABLE', tableId, maxRows: 10,
      });
      const data = response.data;
      if (!data || !data.rows || data.rows.length === 0) {
        previewContainer.innerHTML = '<div class="preview-loading">No data to preview</div>';
        return;
      }
      let html = '<table class="preview-table">';
      if (data.headers && data.headers.length > 0) {
        html += '<thead><tr>';
        data.headers.forEach(h => { html += `<th>${escapeHtml(h)}</th>`; });
        html += '</tr></thead>';
      }
      html += '<tbody>';
      data.rows.forEach(row => {
        html += '<tr>';
        row.cells.forEach(cell => {
          const text = (cell.text || '').substring(0, 50);
          html += `<td title="${escapeHtml(cell.text || '')}">${escapeHtml(text)}</td>`;
        });
        html += '</tr>';
      });
      html += '</tbody></table>';
      const table = tables[selectedTableIndex];
      if (table && table.rowCount > 10) {
        html += `<div class="preview-more">Showing 10 of ${table.rowCount} rows</div>`;
      }
      previewContainer.innerHTML = html;
    } catch {
      previewContainer.innerHTML = '<div class="preview-loading">Failed to load preview</div>';
    }
  }

  // ---- Event Bindings ----
  function bindEvents() {
    $('#btn-back').addEventListener('click', () => {
      detailPanel.classList.add('hidden');
      tableList.classList.remove('hidden');
      selectedTableId = null;
      autoPagedData = null;
      sendToContent({ type: 'CLEAR_OVERLAYS' }).catch(() => {});
      sendToContent({ type: 'TOGGLE_ROW_SELECTION', enabled: false }).catch(() => {});
    });

    $('#btn-refresh').addEventListener('click', () => {
      scanTables();
      showToast('Rescanned page');
    });

    // Content mode — auto-save
    document.querySelectorAll('input[name="content-mode"]').forEach(r => {
      r.addEventListener('change', scheduleSitePrefsSave);
    });

    // Filename — auto-save on blur
    $('#export-filename').addEventListener('blur', scheduleSitePrefsSave);

    // Paging inputs — auto-save
    ['paging-delay', 'paging-max', 'force-paging-type'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', scheduleSitePrefsSave);
    });

    // Memory badge reset link
    const resetLink = $('#link-memory-reset');
    if (resetLink) resetLink.addEventListener('click', (e) => {
      e.preventDefault();
      clearSitePrefsForHost();
    });

    // Empty state manual capture
    const btnEmpty = $('#btn-empty-manual');
    if (btnEmpty) btnEmpty.addEventListener('click', triggerManualCapture);

    $('#chk-select-rows').addEventListener('change', (e) => {
      const enabled = e.target.checked;
      sendToContent({
        type: 'TOGGLE_ROW_SELECTION', enabled, tableId: selectedTableId,
      }).catch(() => {});
      $('#row-selection-info').classList.toggle('hidden', !enabled);
      if (!enabled) selectedRows = null;
    });

    $('#btn-detect-paging').addEventListener('click', async () => {
      try {
        const result = await sendToContent({
          type: 'DETECT_PAGINATION', tableId: selectedTableId,
        });
        const statusEl = $('#paging-status');
        statusEl.classList.remove('hidden');
        if (result.type) {
          const typeLabels = {
            'pagination': 'Button pagination',
            'load-more': 'Load More button',
            'infinite-scroll': 'Infinite scroll',
          };
          statusEl.className = 'paging-status found';
          let info = `✓ ${typeLabels[result.type] || result.type} detected`;
          if (result.hasNextButton) info += ' (Next button found)';
          if (result.hasLoadMore) info += ' (Load More found)';
          statusEl.textContent = info;
          $('#paging-options').classList.remove('hidden');
          $('#force-paging-type').value = result.type;
        } else {
          statusEl.className = 'paging-status not-found';
          statusEl.textContent = '✗ No pagination detected — you can force a type from the dropdown';
          $('#paging-options').classList.remove('hidden');
        }
      } catch {
        showToast('Detection failed', 'error');
      }
    });

    $('#force-paging-type').addEventListener('change', () => {
      $('#paging-options').classList.remove('hidden');
    });

    $('#btn-start-paging').addEventListener('click', () => {
      const delay = parseInt($('#paging-delay').value) || 1000;
      const maxPages = parseInt($('#paging-max').value) || 100;
      const forceType = $('#force-paging-type').value || null;
      isAutoPaging = true;
      $('#paging-options').classList.add('hidden');
      $('#paging-status').classList.add('hidden');
      $('#paging-progress').classList.remove('hidden');
      $('#progress-fill').style.width = '0%';
      $('#paging-progress-text').textContent = 'Starting...';
      $('#paging-status-text').textContent = '';
      sendToContent({
        type: 'START_AUTOPAGING', tableId: selectedTableId,
        options: { delay, maxPages, forceType },
      }).catch(() => {});
    });

    $('#btn-stop-paging').addEventListener('click', () => {
      sendToContent({ type: 'STOP_AUTOPAGING' }).catch(() => {});
      isAutoPaging = false;
    });

    // ---- Export dropdown ----
    $('#btn-export-xlsx').addEventListener('click', () => exportTable('EXPORT_XLSX'));
    const moreBtn = $('#btn-export-more');
    const moreMenu = $('#export-menu');
    if (moreBtn && moreMenu) {
      moreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        moreMenu.classList.toggle('hidden');
      });
      document.addEventListener('click', () => moreMenu.classList.add('hidden'));
      moreMenu.addEventListener('click', (e) => {
        e.stopPropagation();
        const btn = e.target.closest('button[data-action]');
        if (!btn) return;
        moreMenu.classList.add('hidden');
        const act = btn.dataset.action;
        if (act === 'csv') exportTable('EXPORT_CSV');
        else if (act === 'json') exportTable('EXPORT_JSON');
        else if (act === 'md') exportTable('EXPORT_MARKDOWN');
        else if (act === 'html') exportTable('EXPORT_HTML');
        else if (act === 'tsv') copyToClipboard('tsv');
        else if (act === 'copymd') copyToClipboard('markdown');
        else if (act === 'screenshot') screenshotTable();
      });
    }

    $('#btn-batch-export').addEventListener('click', batchExport);

    // Memory & settings modal — opened from header cog
    const memBtn = $('#btn-memory-settings');
    if (memBtn) memBtn.addEventListener('click', () => {
      if (window.__tcMemoryUI) window.__tcMemoryUI.open();
    });

    // Shortcuts help
    const shortcutsBtn = $('#btn-shortcuts-help');
    if (shortcutsBtn) shortcutsBtn.addEventListener('click', openShortcutsModal);
    const shortcutsClose = $('#btn-shortcuts-close');
    if (shortcutsClose) shortcutsClose.addEventListener('click', closeShortcutsModal);
    const shortcutsBackdrop = document.querySelector('#shortcuts-modal .modal-backdrop');
    if (shortcutsBackdrop) shortcutsBackdrop.addEventListener('click', closeShortcutsModal);

    chrome.runtime.onMessage.addListener((message) => {
      switch (message.type) {
        case 'AUTOPAGING_PROGRESS':
          updatePagingProgress(message);
          break;
        case 'AUTOPAGING_COMPLETE':
          autoPagedData = message.data;
          isAutoPaging = false;
          $('#paging-progress').classList.add('hidden');
          {
            const statusEl = $('#paging-status');
            statusEl.classList.remove('hidden');
            statusEl.className = 'paging-status found';
            const pagingType = message.data.metadata?.pagingType || '';
            statusEl.textContent = `✓ Done! ${message.data.rows.length} rows loaded via ${pagingType}. Ready to export.`;
          }
          showToast(`Loaded ${message.data.rows.length} rows`, 'success');
          break;
        case 'AUTOPAGING_ERROR':
          isAutoPaging = false;
          $('#paging-progress').classList.add('hidden');
          {
            const statusEl = $('#paging-status');
            statusEl.classList.remove('hidden');
            statusEl.className = 'paging-status not-found';
            statusEl.textContent = `✗ ${message.error}`;
          }
          showToast(message.error, 'error');
          break;
        case 'ROW_SELECTION_CHANGED':
          selectedRows = message.selectedRows;
          $('#selected-count').textContent = `${message.selectedRows.length} rows selected`;
          break;
        case 'TABLES_LIST':
          tables = message.data || [];
          if (!selectedTableId) {
            renderTableList();
            if (message.newTableId) showToast('New table captured!', 'success');
          }
          break;
      }
    });
  }

  function openShortcutsModal() {
    const m = $('#shortcuts-modal');
    if (m) m.classList.remove('hidden');
  }
  function closeShortcutsModal() {
    const m = $('#shortcuts-modal');
    if (m) m.classList.add('hidden');
  }

  async function triggerManualCapture() {
    try {
      await sendToContent({ type: 'MANUAL_SELECT' });
      showToast('Select an element on the page…', '');
    } catch {
      showToast('Cannot reach page (chrome:// pages unsupported)', 'error');
    }
  }

  function updatePagingProgress(data) {
    const progressFill = $('#progress-fill');
    const progressText = $('#paging-progress-text');
    const statusText = $('#paging-status-text');
    if (data.pagesLoaded) {
      const maxPages = parseInt($('#paging-max').value) || 100;
      const pct = Math.min((data.pagesLoaded / maxPages) * 100, 95);
      progressFill.style.width = pct + '%';
      progressText.textContent = `Page ${data.pagesLoaded} — ${data.rowsCollected || 0} rows collected`;
    } else if (data.loadMoreClicks) {
      progressFill.style.width = '50%';
      progressText.textContent = `Load More ×${data.loadMoreClicks} — ${data.rowsCollected || 0} rows`;
    } else if (data.scrollAttempts) {
      progressFill.style.width = Math.min(data.scrollAttempts * 10, 90) + '%';
      progressText.textContent = `Scroll #${data.scrollAttempts} — ${data.rowsLoaded || 0} rows loaded`;
    } else if (data.rowsCollected) {
      progressText.textContent = `${data.rowsCollected} rows collected`;
    }
    if (data.status) statusText.textContent = data.status;
  }

  async function exportTable(exportType) {
    try {
      const contentMode = $('input[name="content-mode"]:checked').value;
      const filename = $('#export-filename').value || 'table-export';

      let data;
      if (autoPagedData) {
        data = autoPagedData;
        data.contentMode = contentMode;
      } else {
        const response = await sendToContent({
          type: 'EXTRACT_TABLE_DATA',
          tableId: selectedTableId,
          options: { selectedRows, excludedColumns: Array.from(excludedColumns), mode: contentMode },
        });
        data = response.data;
        data.contentMode = contentMode;
      }

      if (!data || !data.rows || data.rows.length === 0) {
        showToast('No data to export', 'error');
        return;
      }

      chrome.runtime.sendMessage({ type: exportType, data, filename });
      showToast(`Exporting ${data.rows.length} rows...`, 'success');

      // Log to history
      try {
        const tab = await getActiveTab();
        chrome.runtime.sendMessage({
          type: 'MEMORY_ADD_HISTORY',
          entry: {
            url: tab.url,
            host: currentHost,
            rowCount: data.rows.length,
            colCount: data.headers?.length || 0,
            headerSig: headerSig(data.headers || []),
            format: exportType.replace('EXPORT_', '').toLowerCase(),
            title: tab.title,
          },
        }).catch(() => {});
      } catch {}
    } catch (err) {
      showToast('Export failed: ' + err.message, 'error');
    }
  }

  async function copyToClipboard(format) {
    try {
      const contentMode = $('input[name="content-mode"]:checked').value;
      let data;
      if (autoPagedData) data = autoPagedData;
      else {
        const response = await sendToContent({
          type: 'EXTRACT_TABLE_DATA',
          tableId: selectedTableId,
          options: { selectedRows, excludedColumns: Array.from(excludedColumns), mode: contentMode },
        });
        data = response.data;
      }
      if (!data || !data.rows || data.rows.length === 0) {
        showToast('No data to copy', 'error');
        return;
      }
      const text = format === 'markdown' ? buildMarkdown(data) : buildTSV(data);
      await navigator.clipboard.writeText(text);
      showToast(`Copied ${data.rows.length} rows`, 'success');
    } catch (err) {
      showToast('Copy failed: ' + err.message, 'error');
    }
  }

  function buildTSV(data) {
    const lines = [];
    if (data.headers?.length > 0) lines.push(data.headers.join('\t'));
    data.rows.forEach(row => {
      const cells = row.cells.map(c => (c.text || '').replace(/\t/g, ' ').replace(/\n/g, ' '));
      lines.push(cells.join('\t'));
    });
    return lines.join('\n');
  }

  function buildMarkdown(data) {
    const lines = [];
    const headers = data.headers?.length > 0 ? data.headers : null;
    if (headers) {
      lines.push('| ' + headers.join(' | ') + ' |');
      lines.push('| ' + headers.map(() => '---').join(' | ') + ' |');
    }
    data.rows.forEach(row => {
      const cells = row.cells.map(c => (c.text || '').replace(/\|/g, '\\|').replace(/\n/g, ' '));
      lines.push('| ' + cells.join(' | ') + ' |');
    });
    return lines.join('\n');
  }

  async function screenshotTable() {
    try {
      const filename = $('#export-filename').value || 'table-screenshot';
      const table = tables[selectedTableIndex];
      chrome.runtime.sendMessage({ type: 'SCREENSHOT_TABLE', rect: table.rect, filename });
      showToast('Capturing screenshot...', 'success');
    } catch {
      showToast('Screenshot failed', 'error');
    }
  }

  async function batchExport() {
    if (tables.length === 0) { showToast('No tables to export', 'error'); return; }
    try {
      const allTables = [];
      const contentMode = 'plain';
      for (let i = 0; i < tables.length; i++) {
        const response = await sendToContent({
          type: 'EXTRACT_TABLE_DATA', tableId: tables[i].id, options: { mode: contentMode },
        });
        if (response.data && response.data.rows.length > 0) {
          response.data.contentMode = contentMode;
          response.data.sheetName = `Table ${i + 1}`;
          allTables.push(response.data);
        }
      }
      if (allTables.length === 0) { showToast('No data in tables', 'error'); return; }
      chrome.runtime.sendMessage({
        type: 'EXPORT_BATCH', tables: allTables, filename: 'all-tables-export',
      });
      showToast(`Exporting ${allTables.length} tables...`, 'success');
    } catch {
      showToast('Batch export failed', 'error');
    }
  }

  function showToast(message, type = '') {
    const toast = $('#toast');
    toast.textContent = message;
    toast.className = 'toast show ' + type;
    setTimeout(() => { toast.className = 'toast hidden'; }, 2500);
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  init();
})();
