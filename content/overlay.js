// Table Capture - Visual Overlays & Row/Column Selection
(function () {
  'use strict';

  if (window.__tcOverlayLoaded) return;
  window.__tcOverlayLoaded = true;

  let shadowHost = null;
  let shadowRoot = null;
  let activeTableId = null;
  let selectedRows = new Set();
  let excludedColumns = new Set();
  let rowSelectionMode = false;
  let isDragSelecting = false;
  let dragStartRow = -1;

  function ensureShadowRoot() {
    if (shadowRoot) return shadowRoot;

    shadowHost = document.createElement('div');
    shadowHost.id = 'tc-overlay-root';
    shadowHost.style.cssText = 'position:absolute;top:0;left:0;width:0;height:0;z-index:2147483646;pointer-events:none;';
    document.body.appendChild(shadowHost);
    shadowRoot = shadowHost.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      .tc-highlight {
        position: absolute;
        border: 3px dashed #4285f4;
        border-radius: 4px;
        pointer-events: none;
        transition: opacity 0.2s ease;
        box-shadow: 0 0 0 1px rgba(66,133,244,0.2);
      }
      .tc-badge {
        position: absolute;
        top: -12px;
        right: -8px;
        background: #4285f4;
        color: #fff;
        font-size: 11px;
        font-weight: 600;
        padding: 2px 8px;
        border-radius: 10px;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        pointer-events: auto;
        cursor: pointer;
        box-shadow: 0 2px 4px rgba(0,0,0,0.2);
      }
      .tc-badge:hover {
        background: #1a73e8;
      }
      .tc-row-checkbox-container {
        position: absolute;
        pointer-events: auto;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 24px;
        height: 24px;
        cursor: pointer;
        z-index: 2147483647;
      }
      .tc-row-checkbox {
        width: 16px;
        height: 16px;
        accent-color: #4285f4;
        cursor: pointer;
      }
      .tc-row-highlight {
        position: absolute;
        background: rgba(66,133,244,0.08);
        pointer-events: none;
        transition: background 0.15s ease;
      }
      .tc-row-selected {
        background: rgba(52,168,83,0.12) !important;
      }
      .tc-toolbar {
        position: absolute;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 12px;
        background: #fff;
        border: 1px solid #dadce0;
        border-radius: 8px;
        box-shadow: 0 2px 8px rgba(0,0,0,0.15);
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        font-size: 12px;
        pointer-events: auto;
        z-index: 2147483647;
      }
      .tc-toolbar button {
        padding: 4px 10px;
        border: 1px solid #dadce0;
        border-radius: 4px;
        background: #fff;
        cursor: pointer;
        font-size: 11px;
        font-family: inherit;
        color: #3c4043;
        transition: background 0.15s;
      }
      .tc-toolbar button:hover {
        background: #f1f3f4;
      }
      .tc-toolbar .tc-count {
        color: #5f6368;
        font-weight: 500;
        min-width: 60px;
      }
      .tc-col-exclude {
        position: absolute;
        pointer-events: auto;
        cursor: pointer;
        background: rgba(234,67,53,0.1);
        border: 2px solid rgba(234,67,53,0.4);
        transition: all 0.15s;
      }
    `;
    shadowRoot.appendChild(style);

    return shadowRoot;
  }

  function clearOverlays() {
    if (!shadowRoot) return;
    const overlays = shadowRoot.querySelectorAll('.tc-highlight, .tc-badge, .tc-row-checkbox-container, .tc-row-highlight, .tc-toolbar, .tc-col-exclude');
    overlays.forEach(o => o.remove());
    activeTableId = null;
    selectedRows.clear();
    excludedColumns.clear();
    rowSelectionMode = false;
  }

  function highlightTable(tableId) {
    const root = ensureShadowRoot();
    clearOverlays();
    activeTableId = tableId;

    const table = window.__tcDetector.getTableById(tableId);
    if (!table) return;

    const el = table.element;
    const rect = el.getBoundingClientRect();

    const highlight = document.createElement('div');
    highlight.className = 'tc-highlight';
    highlight.style.top = (rect.top + window.scrollY - 4) + 'px';
    highlight.style.left = (rect.left + window.scrollX - 4) + 'px';
    highlight.style.width = (rect.width + 8) + 'px';
    highlight.style.height = (rect.height + 8) + 'px';

    const tableIndex = window.__tcTables.findIndex(t => t.id === tableId);
    const badge = document.createElement('div');
    badge.className = 'tc-badge';
    badge.textContent = 'Table ' + (tableIndex + 1);
    highlight.appendChild(badge);

    root.appendChild(highlight);

    // Scroll table into view
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });

    // Update on scroll/resize
    const updatePosition = () => {
      if (!document.body.contains(el)) return;
      const newRect = el.getBoundingClientRect();
      highlight.style.top = (newRect.top + window.scrollY - 4) + 'px';
      highlight.style.left = (newRect.left + window.scrollX - 4) + 'px';
      highlight.style.width = (newRect.width + 8) + 'px';
      highlight.style.height = (newRect.height + 8) + 'px';
    };

    window.addEventListener('scroll', updatePosition, { passive: true });
    window.addEventListener('resize', updatePosition, { passive: true });

    // Store cleanup reference
    highlight._cleanup = () => {
      window.removeEventListener('scroll', updatePosition);
      window.removeEventListener('resize', updatePosition);
    };
  }

  function enableRowSelection(tableId) {
    const root = ensureShadowRoot();
    const table = window.__tcDetector.getTableById(tableId);
    if (!table) return;

    rowSelectionMode = true;
    selectedRows.clear();
    activeTableId = tableId;

    const el = table.element;
    const rows = el.querySelectorAll('tr');
    let startIndex = table.hasHeaders ? 1 : 0;

    // Add toolbar
    const tableRect = el.getBoundingClientRect();
    const toolbar = document.createElement('div');
    toolbar.className = 'tc-toolbar';
    toolbar.style.top = (tableRect.top + window.scrollY - 40) + 'px';
    toolbar.style.left = (tableRect.left + window.scrollX) + 'px';

    const selectAllBtn = document.createElement('button');
    selectAllBtn.textContent = 'Select All';
    selectAllBtn.onclick = () => {
      for (let i = 0; i < rows.length - startIndex; i++) selectedRows.add(i);
      updateRowVisuals(rows, startIndex);
      updateCountDisplay();
      notifySelectionChanged();
    };

    const clearBtn = document.createElement('button');
    clearBtn.textContent = 'Clear';
    clearBtn.onclick = () => {
      selectedRows.clear();
      updateRowVisuals(rows, startIndex);
      updateCountDisplay();
      notifySelectionChanged();
    };

    const invertBtn = document.createElement('button');
    invertBtn.textContent = 'Invert';
    invertBtn.onclick = () => {
      for (let i = 0; i < rows.length - startIndex; i++) {
        if (selectedRows.has(i)) selectedRows.delete(i);
        else selectedRows.add(i);
      }
      updateRowVisuals(rows, startIndex);
      updateCountDisplay();
      notifySelectionChanged();
    };

    const countSpan = document.createElement('span');
    countSpan.className = 'tc-count';
    countSpan.id = 'tc-row-count';
    countSpan.textContent = '0 selected';

    toolbar.appendChild(selectAllBtn);
    toolbar.appendChild(clearBtn);
    toolbar.appendChild(invertBtn);
    toolbar.appendChild(countSpan);
    root.appendChild(toolbar);

    function updateCountDisplay() {
      const countEl = root.getElementById('tc-row-count');
      if (countEl) countEl.textContent = selectedRows.size + ' selected';
    }

    // Add checkboxes for each data row
    for (let i = startIndex; i < rows.length; i++) {
      const row = rows[i];
      const rowRect = row.getBoundingClientRect();
      const dataIndex = i - startIndex;

      const container = document.createElement('div');
      container.className = 'tc-row-checkbox-container';
      container.style.top = (rowRect.top + window.scrollY + (rowRect.height - 24) / 2) + 'px';
      container.style.left = (tableRect.left + window.scrollX - 28) + 'px';
      container.dataset.rowIndex = dataIndex;

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'tc-row-checkbox';
      checkbox.dataset.rowIndex = dataIndex;

      checkbox.onchange = (e) => {
        if (e.target.checked) {
          selectedRows.add(dataIndex);
        } else {
          selectedRows.delete(dataIndex);
        }
        updateRowVisuals(rows, startIndex);
        updateCountDisplay();
        notifySelectionChanged();
      };

      // Drag select support
      container.onmousedown = (e) => {
        isDragSelecting = true;
        dragStartRow = dataIndex;
      };

      container.onmouseenter = () => {
        if (isDragSelecting) {
          const start = Math.min(dragStartRow, dataIndex);
          const end = Math.max(dragStartRow, dataIndex);
          for (let r = start; r <= end; r++) selectedRows.add(r);
          updateRowVisuals(rows, startIndex);
          updateCountDisplay();
        }
      };

      container.appendChild(checkbox);
      root.appendChild(container);

      // Row highlight
      const rowHighlight = document.createElement('div');
      rowHighlight.className = 'tc-row-highlight';
      rowHighlight.dataset.rowIndex = dataIndex;
      rowHighlight.style.top = (rowRect.top + window.scrollY) + 'px';
      rowHighlight.style.left = (tableRect.left + window.scrollX) + 'px';
      rowHighlight.style.width = tableRect.width + 'px';
      rowHighlight.style.height = rowRect.height + 'px';
      root.appendChild(rowHighlight);
    }

    document.addEventListener('mouseup', () => {
      if (isDragSelecting) {
        isDragSelecting = false;
        notifySelectionChanged();
      }
    });
  }

  function updateRowVisuals(rows, startIndex) {
    if (!shadowRoot) return;

    shadowRoot.querySelectorAll('.tc-row-checkbox').forEach(cb => {
      const idx = parseInt(cb.dataset.rowIndex);
      cb.checked = selectedRows.has(idx);
    });

    shadowRoot.querySelectorAll('.tc-row-highlight').forEach(hl => {
      const idx = parseInt(hl.dataset.rowIndex);
      if (selectedRows.has(idx)) {
        hl.classList.add('tc-row-selected');
      } else {
        hl.classList.remove('tc-row-selected');
      }
    });
  }

  function disableRowSelection() {
    rowSelectionMode = false;
    if (!shadowRoot) return;
    shadowRoot.querySelectorAll('.tc-row-checkbox-container, .tc-row-highlight, .tc-toolbar').forEach(el => el.remove());
  }

  function notifySelectionChanged() {
    chrome.runtime.sendMessage({
      type: MSG.ROW_SELECTION_CHANGED,
      selectedRows: Array.from(selectedRows),
      tableId: activeTableId,
    }).catch(() => {});
  }

  function getSelectedRows() {
    return Array.from(selectedRows);
  }

  function getExcludedColumns() {
    return Array.from(excludedColumns);
  }

  // Listen for messages
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    switch (message.type) {
      case MSG.HIGHLIGHT_TABLE:
        highlightTable(message.tableId);
        sendResponse({ success: true });
        return true;

      case MSG.CLEAR_OVERLAYS:
        clearOverlays();
        sendResponse({ success: true });
        return true;

      case MSG.TOGGLE_ROW_SELECTION:
        if (message.enabled) {
          enableRowSelection(message.tableId);
        } else {
          disableRowSelection();
        }
        sendResponse({ success: true });
        return true;

      case MSG.SELECT_ALL_ROWS: {
        const table = window.__tcDetector.getTableById(message.tableId);
        if (table) {
          const rowCount = table.rowCount;
          for (let i = 0; i < rowCount; i++) selectedRows.add(i);
          const rows = table.element.querySelectorAll('tr');
          updateRowVisuals(rows, table.hasHeaders ? 1 : 0);
          notifySelectionChanged();
        }
        sendResponse({ success: true });
        return true;
      }

      case MSG.CLEAR_ROW_SELECTION:
        selectedRows.clear();
        if (activeTableId) {
          const table = window.__tcDetector.getTableById(activeTableId);
          if (table) {
            const rows = table.element.querySelectorAll('tr');
            updateRowVisuals(rows, table.hasHeaders ? 1 : 0);
          }
        }
        notifySelectionChanged();
        sendResponse({ success: true });
        return true;

      case MSG.INVERT_ROW_SELECTION: {
        const t = window.__tcDetector.getTableById(message.tableId);
        if (t) {
          for (let i = 0; i < t.rowCount; i++) {
            if (selectedRows.has(i)) selectedRows.delete(i);
            else selectedRows.add(i);
          }
          const rows = t.element.querySelectorAll('tr');
          updateRowVisuals(rows, t.hasHeaders ? 1 : 0);
          notifySelectionChanged();
        }
        sendResponse({ success: true });
        return true;
      }

      case MSG.TOGGLE_COLUMN:
        if (excludedColumns.has(message.colIndex)) {
          excludedColumns.delete(message.colIndex);
        } else {
          excludedColumns.add(message.colIndex);
        }
        sendResponse({ excludedColumns: Array.from(excludedColumns) });
        return true;
    }
  });

  window.__tcOverlay = {
    highlightTable,
    clearOverlays,
    enableRowSelection,
    disableRowSelection,
    getSelectedRows,
    getExcludedColumns,
  };
})();
