// Table Capture - Rich Data Extraction Engine
(function () {
  'use strict';

  if (window.__tcExtractorLoaded) return;
  window.__tcExtractorLoaded = true;

  function extractCell(cell) {
    const result = {
      text: (cell.innerText || cell.textContent || '').trim(),
      html: cell.innerHTML,
      links: [],
      images: [],
      richText: '',
    };

    // Extract links
    cell.querySelectorAll('a[href]').forEach(a => {
      const href = a.href;
      if (href && !href.startsWith('javascript:')) {
        result.links.push({
          href: href,
          text: (a.innerText || a.textContent || '').trim(),
        });
      }
    });

    // Extract images
    cell.querySelectorAll('img').forEach(img => {
      result.images.push({
        src: img.src,
        alt: img.alt || '',
        width: img.naturalWidth,
        height: img.naturalHeight,
      });
    });

    // Extract form values
    const input = cell.querySelector('input, select, textarea');
    if (input) {
      if (input.tagName === 'SELECT') {
        result.text = input.options[input.selectedIndex]?.text || result.text;
      } else if (input.type === 'checkbox' || input.type === 'radio') {
        result.text = input.checked ? '✓' : '✗';
      } else {
        result.text = input.value || result.text;
      }
    }

    // Extract time
    const time = cell.querySelector('time');
    if (time && time.getAttribute('datetime')) {
      result.text = result.text || time.getAttribute('datetime');
    }

    // Check background image
    const bgImage = window.getComputedStyle(cell).backgroundImage;
    if (bgImage && bgImage !== 'none') {
      const match = bgImage.match(/url\(["']?(.*?)["']?\)/);
      if (match) {
        result.images.push({
          src: match[1],
          alt: 'background',
          width: 0,
          height: 0,
        });
      }
    }

    // Build rich text
    result.richText = result.text;
    if (result.links.length > 0) {
      const linksStr = result.links.map(l => l.href).join(' | ');
      result.richText += ' [Links: ' + linksStr + ']';
    }
    if (result.images.length > 0) {
      const imgsStr = result.images.map(i => i.src).join(' | ');
      result.richText += ' [Images: ' + imgsStr + ']';
    }

    return result;
  }

  function extractStandardTable(tableEl, options = {}) {
    const { selectedRows, excludedColumns, mode = CONTENT_MODE.PLAIN } = options;
    const grid = [];
    const rows = tableEl.querySelectorAll('tr');

    // Build 2D grid handling colspan/rowspan
    rows.forEach((tr, rowIdx) => {
      if (!grid[rowIdx]) grid[rowIdx] = [];
      let colIdx = 0;

      tr.querySelectorAll('td, th').forEach(cell => {
        // Skip cells already filled by rowspan/colspan
        while (grid[rowIdx][colIdx] !== undefined) colIdx++;

        const cellData = extractCell(cell);
        cellData.isHeader = cell.tagName === 'TH';

        const colspan = parseInt(cell.getAttribute('colspan')) || 1;
        const rowspan = parseInt(cell.getAttribute('rowspan')) || 1;

        for (let r = rowIdx; r < rowIdx + rowspan; r++) {
          for (let c = colIdx; c < colIdx + colspan; c++) {
            if (!grid[r]) grid[r] = [];
            grid[r][c] = (r === rowIdx && c === colIdx)
              ? cellData
              : { ...cellData, isSpanned: true };
          }
        }

        colIdx += colspan;
      });
    });

    // Determine headers
    let headers = [];
    let dataStartRow = 0;

    if (grid.length > 0 && grid[0].every(c => c && c.isHeader)) {
      headers = grid[0].map(c => c.text);
      dataStartRow = 1;
    }

    // Build result
    const result = {
      headers: headers,
      rows: [],
    };

    for (let i = dataStartRow; i < grid.length; i++) {
      // Filter selected rows
      if (selectedRows && !selectedRows.includes(i - dataStartRow)) continue;

      const row = grid[i] || [];
      const cells = row.map((cell, colIdx) => {
        // Filter excluded columns
        if (excludedColumns && excludedColumns.includes(colIdx)) return null;

        if (!cell) return { text: '', richText: '', links: [], images: [] };

        if (mode === CONTENT_MODE.PLAIN) {
          return { text: cell.text };
        } else if (mode === CONTENT_MODE.RICH) {
          return {
            text: cell.text,
            richText: cell.richText,
            links: cell.links,
            images: cell.images,
          };
        } else {
          return {
            text: cell.text,
            richText: cell.richText,
            html: cell.html,
            links: cell.links,
            images: cell.images,
          };
        }
      }).filter(c => c !== null);

      result.rows.push({
        index: i - dataStartRow,
        cells: cells,
      });
    }

    // Filter excluded columns from headers
    if (excludedColumns && headers.length > 0) {
      result.headers = headers.filter((_, i) => !excludedColumns.includes(i));
    }

    return result;
  }

  function extractAriaTable(el, options = {}) {
    const { selectedRows, excludedColumns, mode = CONTENT_MODE.PLAIN } = options;
    const rows = el.querySelectorAll('[role="row"]');
    const headers = [];
    let dataStartRow = 0;

    // Check for header row
    const headerCells = el.querySelectorAll('[role="columnheader"]');
    if (headerCells.length > 0) {
      headerCells.forEach(h => headers.push(((h.innerText || h.textContent) || '').trim()));
      dataStartRow = 1;
    }

    const result = { headers: [], rows: [] };

    rows.forEach((row, rowIdx) => {
      if (rowIdx < dataStartRow) return;
      if (selectedRows && !selectedRows.includes(rowIdx - dataStartRow)) return;

      const cells = row.querySelectorAll('[role="cell"], [role="gridcell"]');
      const rowCells = [];

      cells.forEach((cell, colIdx) => {
        if (excludedColumns && excludedColumns.includes(colIdx)) return;

        const cellData = extractCell(cell);
        if (mode === CONTENT_MODE.PLAIN) {
          rowCells.push({ text: cellData.text });
        } else {
          rowCells.push(cellData);
        }
      });

      result.rows.push({ index: rowIdx - dataStartRow, cells: rowCells });
    });

    if (excludedColumns && headers.length > 0) {
      result.headers = headers.filter((_, i) => !excludedColumns.includes(i));
    } else {
      result.headers = headers;
    }

    return result;
  }

  function extractDivTable(el, options = {}) {
    const { selectedRows, excludedColumns, mode = CONTENT_MODE.PLAIN } = options;
    const children = Array.from(el.children).filter(c => {
      const style = window.getComputedStyle(c);
      return style.display !== 'none' && c.offsetHeight > 0;
    });

    if (children.length < 2) return { headers: [], rows: [] };

    // First child as header
    const headers = [];
    Array.from(children[0].children).forEach(cell => {
      headers.push(((cell.innerText || cell.textContent) || '').trim().substring(0, 100));
    });

    const result = { headers: [], rows: [] };

    for (let i = 1; i < children.length; i++) {
      if (selectedRows && !selectedRows.includes(i - 1)) continue;

      const cells = Array.from(children[i].children);
      const rowCells = [];

      cells.forEach((cell, colIdx) => {
        if (excludedColumns && excludedColumns.includes(colIdx)) return;

        const cellData = extractCell(cell);
        if (mode === CONTENT_MODE.PLAIN) {
          rowCells.push({ text: cellData.text });
        } else {
          rowCells.push(cellData);
        }
      });

      result.rows.push({ index: i - 1, cells: rowCells });
    }

    if (excludedColumns && headers.length > 0) {
      result.headers = headers.filter((_, i) => !excludedColumns.includes(i));
    } else {
      result.headers = headers;
    }

    return result;
  }

  // Extract manual tables that have custom parseConfig
  function extractManualTable(el, tableInfo, options = {}) {
    const { selectedRows, excludedColumns, mode = CONTENT_MODE.PLAIN } = options;
    const pc = tableInfo.parseConfig;

    if (!pc) {
      // No parse config — fall back to div-table extraction
      return extractDivTable(el, options);
    }

    // --- Get raw row elements ---
    let rawRows = [];
    if (pc.rowMode === 'children') {
      rawRows = Array.from(el.children).filter(c => {
        try { return c.offsetHeight > 0 && window.getComputedStyle(c).display !== 'none'; }
        catch(e) { return true; }
      });
    } else if (pc.rowMode === 'selector' && pc.rowSelector) {
      try {
        rawRows = Array.from(el.querySelectorAll(pc.rowSelector))
          .filter(r => { try { return r.offsetHeight > 0; } catch(e) { return true; } });
      } catch (e) { rawRows = []; }
    } else if (pc.rowMode === 'lines') {
      const parts = el.innerHTML.split(/<br\s*\/?>/gi);
      rawRows = parts.map(part => {
        const div = document.createElement('div');
        div.innerHTML = part.trim();
        return div;
      }).filter(div => div.textContent.trim().length > 0);
    }

    if (rawRows.length === 0) return { headers: [], rows: [] };

    // --- Parse each row into cells ---
    function parseRow(rowEl) {
      if (pc.colMode === 'fields' && pc.fields && pc.fields.length > 0) {
        // Field mapping: extract each field via CSS selector + attribute
        return pc.fields.map(field => {
          try {
            const el = rowEl.querySelector(field.selector);
            if (!el) return { text: '', richText: '', links: [], images: [] };

            const base = extractCell(el);
            let value = '';
            switch (field.attribute) {
              case 'href': value = el.href || el.getAttribute('href') || ''; break;
              case 'src': value = el.src || el.getAttribute('src') || ''; break;
              case 'html': value = el.innerHTML || ''; break;
              case 'value': value = el.value || ''; break;
              case 'text': default: value = base.text; break;
            }
            return { text: value, richText: value, links: base.links, images: base.images };
          } catch (e) {
            return { text: '', richText: '', links: [], images: [] };
          }
        });
      } else if (pc.colMode === 'children') {
        const kids = Array.from(rowEl.children).filter(c => {
          try { return c.offsetHeight > 0; } catch(e) { return true; }
        });
        if (kids.length === 0) {
          return [extractCell(rowEl)];
        }
        return kids.map(c => extractCell(c));
      } else if (pc.colMode === 'delimiter') {
        const text = (rowEl.innerText || rowEl.textContent || '').trim();
        const delim = pc.colDelimiter || '\t';
        return text.split(delim).map(t => ({
          text: t.trim(), richText: t.trim(), links: [], images: [],
        }));
      } else {
        return [extractCell(rowEl)];
      }
    }

    const allParsedRows = rawRows.map(r => parseRow(r));

    // --- Headers ---
    let headers = [];
    let dataStartIdx = 0;
    if (pc.colMode === 'fields' && pc.fields && pc.fields.length > 0) {
      headers = pc.fields.map(f => f.name || '');
      dataStartIdx = 0; // No header row consumed from data
    } else if (pc.firstRowHeader && allParsedRows.length > 1) {
      headers = allParsedRows[0].map(c => c.text || '');
      dataStartIdx = 1;
    }

    // --- Build result ---
    const result = { headers: [], rows: [] };

    for (let i = dataStartIdx; i < allParsedRows.length; i++) {
      const dataIdx = i - dataStartIdx;
      if (selectedRows && !selectedRows.includes(dataIdx)) continue;

      const cells = allParsedRows[i]
        .map((cell, colIdx) => {
          if (excludedColumns && excludedColumns.includes(colIdx)) return null;
          if (mode === CONTENT_MODE.PLAIN) return { text: cell.text };
          return cell;
        })
        .filter(c => c !== null);

      result.rows.push({ index: dataIdx, cells });
    }

    if (excludedColumns && headers.length > 0) {
      result.headers = headers.filter((_, i) => !excludedColumns.includes(i));
    } else {
      result.headers = headers;
    }

    return result;
  }

  function extractTable(tableId, options = {}) {
    const table = window.__tcDetector.getTableById(tableId);
    if (!table) return null;

    let data;
    if (table.type === 'manual' && table.parseConfig) {
      data = extractManualTable(table.element, table, options);
    } else if (table.type === 'standard') {
      data = extractStandardTable(table.element, options);
    } else if (table.type === 'aria') {
      data = extractAriaTable(table.element, options);
    } else if (table.type === 'div' || table.type === 'manual') {
      data = extractDivTable(table.element, options);
    } else {
      data = extractStandardTable(table.element, options);
    }

    return {
      tableId: tableId,
      headers: data.headers,
      rows: data.rows,
      metadata: {
        sourceUrl: window.location.href,
        pageTitle: document.title,
        capturedAt: new Date().toISOString(),
        totalRows: data.rows.length,
        type: table.type,
      },
    };
  }

  function extractPreview(tableId, maxRows = 10) {
    return extractTable(tableId, {
      selectedRows: Array.from({ length: maxRows }, (_, i) => i),
      mode: CONTENT_MODE.PLAIN,
    });
  }

  // Listen for messages
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === MSG.EXTRACT_TABLE_DATA) {
      const data = extractTable(message.tableId, message.options || {});
      sendResponse({ data: data });
      return true;
    }

    if (message.type === MSG.PREVIEW_TABLE) {
      const data = extractPreview(message.tableId, message.maxRows || 10);
      sendResponse({ data: data });
      return true;
    }
  });

  // Extract configured fields from a detail page (document.body as the "row element").
  // Returns a plain { fieldName: stringValue } map — convenient for drill-down.
  function extractFieldsFromBody(fields) {
    const out = {};
    if (!Array.isArray(fields)) return out;
    for (const f of fields) {
      if (!f || !f.selector) { out[f && f.name ? f.name : '_'] = ''; continue; }
      try {
        const el = document.querySelector(f.selector);
        if (!el) { out[f.name || f.selector] = ''; continue; }
        let value = '';
        switch (f.attribute) {
          case 'href': value = el.href || el.getAttribute('href') || ''; break;
          case 'src': value = el.src || el.getAttribute('src') || ''; break;
          case 'html': value = el.innerHTML || ''; break;
          case 'value': value = el.value || ''; break;
          case 'text':
          default:
            value = ((el.innerText || el.textContent) || '').trim();
        }
        out[f.name || f.selector] = value;
      } catch (e) {
        out[f.name || f.selector] = '';
      }
    }
    return out;
  }

  // Expose for other content scripts
  window.__tcExtractor = {
    extractTable,
    extractPreview,
    extractCell,
    extractFieldsFromBody,
  };
})();
