// Table Capture - Table Detection Engine
(function () {
  'use strict';

  if (window.__tcDetectorLoaded) return;
  window.__tcDetectorLoaded = true;

  // Store detected tables
  window.__tcTables = [];

  // SVG/MathML elements don't have innerText — fall back to textContent
  function elText(el) {
    return ((el && (el.innerText || el.textContent)) || '').trim();
  }

  // Manual tables are stored separately so they survive re-scans
  let manualTables = [];
  let tableIdCounter = 0;

  function generateTableId(table) {
    const headers = getTableHeaders(table.element || table.el);
    const colCount = table.colCount || 0;
    const base = colCount + '|' + headers.join('|');
    let hash = 0;
    for (let i = 0; i < base.length; i++) {
      hash = ((hash << 5) - hash) + base.charCodeAt(i);
      hash |= 0;
    }
    return 'tc-' + Math.abs(hash).toString(36) + '-' + (tableIdCounter++);
  }

  function getTableHeaders(el) {
    const headers = [];
    if (!el) return headers;

    // For standard tables
    if (el.tagName === 'TABLE') {
      const thead = el.querySelector('thead');
      if (thead) {
        const ths = thead.querySelectorAll('th, td');
        ths.forEach(th => headers.push(elText(th).substring(0, 50)));
        if (headers.length > 0) return headers;
      }

      const firstRow = el.querySelector('tr');
      if (firstRow) {
        const cells = firstRow.querySelectorAll('th');
        if (cells.length > 0) {
          cells.forEach(th => headers.push(elText(th).substring(0, 50)));
          return headers;
        }
        const tds = firstRow.querySelectorAll('td');
        if (tds.length > 0) {
          const allBold = Array.from(tds).every(td => {
            const style = window.getComputedStyle(td);
            return style.fontWeight === 'bold' || parseInt(style.fontWeight) >= 700;
          });
          if (allBold) {
            tds.forEach(td => headers.push(elText(td).substring(0, 50)));
            return headers;
          }
        }
      }
    }

    // For ARIA tables
    const headerCells = el.querySelectorAll('[role="columnheader"]');
    if (headerCells.length > 0) {
      headerCells.forEach(h => headers.push(elText(h).substring(0, 50)));
      return headers;
    }

    // For div-based: try first child's children as headers
    const children = Array.from(el.children).filter(c => c.offsetHeight > 0);
    if (children.length > 0 && children[0].children.length > 0) {
      Array.from(children[0].children).forEach(cell => {
        const text = elText(cell).substring(0, 50);
        if (text) headers.push(text);
      });
    }

    return headers;
  }

  function countTableDimensions(el) {
    const rows = el.querySelectorAll('tr');
    let maxCols = 0;
    rows.forEach(row => {
      let colCount = 0;
      row.querySelectorAll('td, th').forEach(cell => {
        colCount += parseInt(cell.getAttribute('colspan')) || 1;
      });
      if (colCount > maxCols) maxCols = colCount;
    });
    return { rowCount: rows.length, colCount: maxCols };
  }

  function isLayoutTable(el, rowCount, colCount) {
    if (rowCount < 2 || colCount < 2) return true;
    if (el.getAttribute('role') === 'presentation' || el.getAttribute('role') === 'none') return true;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return true;
    if (rowCount === 1 && colCount === 1) return true;
    return false;
  }

  function getElementRect(el) {
    const rect = el.getBoundingClientRect();
    return {
      top: rect.top + window.scrollY,
      left: rect.left + window.scrollX,
      width: rect.width,
      height: rect.height,
    };
  }

  function detectStandardTables() {
    const tables = [];
    const tableElements = document.querySelectorAll('table');

    tableElements.forEach(el => {
      const dims = countTableDimensions(el);
      if (isLayoutTable(el, dims.rowCount, dims.colCount)) return;

      const headers = getTableHeaders(el);
      const hasHeaders = headers.length > 0;

      const tableInfo = {
        element: el,
        type: 'standard',
        rowCount: dims.rowCount - (hasHeaders ? 1 : 0),
        colCount: dims.colCount,
        headers: headers,
        hasHeaders: hasHeaders,
        rect: getElementRect(el),
      };
      tableInfo.id = generateTableId(tableInfo);
      tables.push(tableInfo);
    });

    return tables;
  }

  function detectAriaTables() {
    const tables = [];
    const ariaElements = document.querySelectorAll('[role="table"], [role="grid"], [role="treegrid"]');

    ariaElements.forEach(el => {
      if (el.tagName === 'TABLE') return;

      const rows = el.querySelectorAll('[role="row"]');
      if (rows.length < 2) return;

      let maxCols = 0;
      rows.forEach(row => {
        const cells = row.querySelectorAll('[role="cell"], [role="gridcell"], [role="columnheader"], [role="rowheader"]');
        if (cells.length > maxCols) maxCols = cells.length;
      });

      if (maxCols < 2) return;

      const headers = [];
      const headerCells = el.querySelectorAll('[role="columnheader"]');
      headerCells.forEach(h => headers.push(elText(h).substring(0, 50)));

      const tableInfo = {
        element: el,
        type: 'aria',
        rowCount: rows.length - (headers.length > 0 ? 1 : 0),
        colCount: maxCols,
        headers: headers,
        hasHeaders: headers.length > 0,
        rect: getElementRect(el),
      };
      tableInfo.id = generateTableId(tableInfo);
      tables.push(tableInfo);
    });

    return tables;
  }

  function detectDivTables() {
    const tables = [];

    const candidates = document.querySelectorAll(
      '[class*="table"], [class*="grid"], [class*="list"], [class*="rows"], [data-table], [data-grid]'
    );

    candidates.forEach(container => {
      if (container.tagName === 'TABLE') return;
      if (container.getAttribute('role') === 'table' || container.getAttribute('role') === 'grid') return;

      const children = Array.from(container.children).filter(c => {
        const style = window.getComputedStyle(c);
        return style.display !== 'none' && c.offsetHeight > 0;
      });

      if (children.length < 3) return;

      const firstTag = children[0].tagName;
      const firstChildCount = children[0].children.length;
      if (firstChildCount < 2) return;

      let similarCount = 0;
      children.forEach(child => {
        if (child.tagName === firstTag && Math.abs(child.children.length - firstChildCount) <= 1) {
          similarCount++;
        }
      });

      if (similarCount / children.length < 0.7) return;

      const containerStyle = window.getComputedStyle(container);
      const childStyle = window.getComputedStyle(children[0]);
      const isGridLike = containerStyle.display.includes('grid') ||
        childStyle.display === 'flex' ||
        childStyle.display === 'grid' ||
        containerStyle.display === 'flex';

      if (!isGridLike && similarCount < children.length * 0.8) return;

      const headers = [];
      Array.from(children[0].children).forEach(cell => {
        headers.push(elText(cell).substring(0, 50));
      });

      const tableInfo = {
        element: container,
        type: 'div',
        rowCount: children.length - 1,
        colCount: firstChildCount,
        headers: headers,
        hasHeaders: true,
        rect: getElementRect(container),
      };
      tableInfo.id = generateTableId(tableInfo);
      tables.push(tableInfo);
    });

    return tables;
  }

  function scanForTables() {
    // Save manual tables before re-scanning
    const savedManual = manualTables.filter(t => document.body.contains(t.element));

    window.__tcTables = [];
    tableIdCounter = 0;

    const standard = detectStandardTables();
    const aria = detectAriaTables();
    const divTables = detectDivTables();

    // Rebuild auto-detected list
    window.__tcTables = [...standard, ...aria, ...divTables];

    // Re-add manual tables (they survive re-scans)
    // Keep original ID so popup references stay valid across rescans
    for (const mt of savedManual) {
      const isDuplicate = window.__tcTables.some(t => t.element === mt.element);
      if (!isDuplicate) {
        if (mt.element.offsetHeight > 0) {
          mt.rect = getElementRect(mt.element);
        }
        window.__tcTables.push(mt);
      }
    }

    // Update manualTables reference
    manualTables = savedManual;

    return getTableMetadata();
  }

  function getTableMetadata() {
    return window.__tcTables.map((t, index) => ({
      id: t.id,
      index: index,
      type: t.type,
      rowCount: t.rowCount,
      colCount: t.colCount,
      headers: t.headers,
      hasHeaders: t.hasHeaders,
      rect: t.rect,
    }));
  }

  function addManualTable(tableInfo) {
    tableInfo.id = generateTableId(tableInfo);

    // Check if element is already in the list
    const existing = window.__tcTables.find(t => t.element === tableInfo.element);
    if (existing) {
      return existing.id; // Don't add duplicate
    }

    window.__tcTables.push(tableInfo);
    manualTables.push(tableInfo); // Also keep in manual list
    return tableInfo.id;
  }

  function removeManualTable(tableId) {
    window.__tcTables = window.__tcTables.filter(t => t.id !== tableId);
    manualTables = manualTables.filter(t => t.id !== tableId);
  }

  // MutationObserver for dynamic tables
  const TC_OWN_IDS = new Set(['tc-overlay-root', 'tc-selector-root']);
  function isOwnMutation(m) {
    const t = m.target;
    return t && t.nodeType === 1 && TC_OWN_IDS.has(t.id);
  }

  let observerDebounce = null;
  const observer = new MutationObserver((mutations) => {
    if (mutations.every(isOwnMutation)) return;

    clearTimeout(observerDebounce);
    observerDebounce = setTimeout(() => {
      const prevIds = window.__tcTables.map(t => t.id).sort().join(',');
      scanForTables();
      const newIds = window.__tcTables.map(t => t.id).sort().join(',');
      if (prevIds !== newIds) {
        chrome.runtime.sendMessage({
          type: MSG.TABLES_LIST,
          data: getTableMetadata(),
        }).catch(() => {});
      }
    }, 500);
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
  });

  // Initial scan
  scanForTables();

  // Listen for messages
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === MSG.GET_TABLES) {
      const tables = scanForTables();
      sendResponse({ tables: tables });
      return true;
    }
  });

  // Expose for other content scripts
  window.__tcDetector = {
    scanForTables,
    getTableMetadata,
    addManualTable,
    removeManualTable,
    getTableById: (id) => window.__tcTables.find(t => t.id === id),
    getTableByIndex: (index) => window.__tcTables[index],
  };
})();
