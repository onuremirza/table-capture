// Table Capture - Right-Click Manual Element Selection & Expand + Parsing Config
(function () {
  'use strict';

  if (window.__tcSelectorLoaded) return;
  window.__tcSelectorLoaded = true;

  let lastRightClickedElement = null;
  let currentElement = null;
  let selectorShadowHost = null;
  let selectorShadowRoot = null;
  let parseConfig = null; // stores user's row/col parsing choices

  // Track right-clicked element
  document.addEventListener('contextmenu', (e) => {
    lastRightClickedElement = e.target;
  }, true);

  // ============================================================
  //  SHADOW DOM SETUP
  // ============================================================
  function ensureShadow() {
    if (selectorShadowRoot) return selectorShadowRoot;

    selectorShadowHost = document.createElement('div');
    selectorShadowHost.id = 'tc-selector-root';
    selectorShadowHost.style.cssText = 'position:absolute;top:0;left:0;width:0;height:0;z-index:2147483647;';
    document.body.appendChild(selectorShadowHost);
    selectorShadowRoot = selectorShadowHost.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = SELECTOR_CSS;
    selectorShadowRoot.appendChild(style);
    return selectorShadowRoot;
  }

  // ============================================================
  //  PHASE 1: ELEMENT SELECTION (Expand / Narrow)
  // ============================================================
  function showSelectorUI(element) {
    const root = ensureShadow();
    clearAll();
    currentElement = element;

    // Overlay
    const overlay = document.createElement('div');
    overlay.className = 'tc-overlay';
    overlay.id = 'tc-overlay';
    overlay.onclick = (e) => { e.stopPropagation(); clearAll(); };
    root.appendChild(overlay);

    // Highlight
    const hl = document.createElement('div');
    hl.className = 'tc-highlight';
    hl.id = 'tc-highlight';
    positionHighlight(hl, element);
    root.appendChild(hl);

    // Toolbar
    const tb = document.createElement('div');
    tb.className = 'tc-toolbar';
    tb.id = 'tc-toolbar';

    // Info
    const info = document.createElement('div');
    info.className = 'tc-info';
    info.id = 'tc-info';
    updateInfoText(info, element);
    tb.appendChild(info);

    tb.appendChild(sep());

    // Expand
    const btnExp = btn('↑ Expand', 'tc-btn-blue', () => {
      const p = currentElement.parentElement;
      if (p && p !== document.body && p !== document.documentElement) {
        currentElement = p;
        refreshPhase1();
      }
    });
    btnExp.id = 'tc-btn-expand';
    tb.appendChild(btnExp);

    // Narrow
    const btnNar = btn('↓ Narrow', 'tc-btn-yellow', () => {
      const kids = visibleChildren(currentElement)
        .sort((a, b) => (b.children.length * 10 + b.querySelectorAll('*').length) -
                        (a.children.length * 10 + a.querySelectorAll('*').length));
      if (kids.length > 0) { currentElement = kids[0]; refreshPhase1(); }
    });
    btnNar.id = 'tc-btn-narrow';
    tb.appendChild(btnNar);

    tb.appendChild(sep());

    // Next step
    tb.appendChild(btn('✓ Configure Parsing', 'tc-btn-green', () => {
      showParsingConfig(currentElement);
    }));

    // Cancel
    tb.appendChild(btn('✕', 'tc-btn-red', () => clearAll()));

    root.appendChild(tb);
    element.scrollIntoView({ behavior: 'smooth', block: 'center' });
    updateBtnStates();

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
  }

  function refreshPhase1() {
    if (!selectorShadowRoot || !currentElement) return;
    const hl = selectorShadowRoot.getElementById('tc-highlight');
    if (hl) positionHighlight(hl, currentElement);
    const info = selectorShadowRoot.getElementById('tc-info');
    if (info) updateInfoText(info, currentElement);
    updateBtnStates();
    currentElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // ============================================================
  //  PHASE 2: PARSING CONFIGURATION
  // ============================================================
  function showParsingConfig(element) {
    const root = ensureShadow();

    // Remove phase1 toolbar
    const oldTb = root.getElementById('tc-toolbar');
    if (oldTb) oldTb.remove();

    // Auto-detect tags inside selected element
    const tagCounts = {};
    element.querySelectorAll('*').forEach(el => {
      if (el.offsetHeight > 0) {
        const t = el.tagName.toLowerCase();
        tagCounts[t] = (tagCounts[t] || 0) + 1;
      }
    });

    // Sort by count, suggest most repeated tags as row candidates
    const sortedTags = Object.entries(tagCounts)
      .filter(([tag, count]) => count >= 2 && !['br', 'b', 'i', 'em', 'strong', 'span', 'a', 'img', 'svg', 'path', 'style', 'script'].includes(tag))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);

    // Direct children info
    const directChildren = visibleChildren(element);
    const directTags = {};
    directChildren.forEach(c => {
      const t = c.tagName.toLowerCase();
      directTags[t] = (directTags[t] || 0) + 1;
    });

    // Smart-detect: find repeating class pattern inside
    let autoRowSelector = '';
    const classCounts = {};
    element.querySelectorAll('[class]').forEach(el => {
      if (el.parentElement === element || el.parentElement?.parentElement === element) {
        const cls = '.' + el.className.trim().split(/\s+/)[0];
        if (cls.length > 1) classCounts[cls] = (classCounts[cls] || 0) + 1;
      }
    });
    const topClasses = Object.entries(classCounts)
      .filter(([, c]) => c >= 2)
      .sort((a, b) => b[1] - a[1]);
    if (topClasses.length > 0) autoRowSelector = topClasses[0][0];

    // Smart-detect: scan first row for extractable fields
    const sampleRow = autoRowSelector
      ? element.querySelector(autoRowSelector)
      : directChildren[0];
    const detectedFields = detectFieldsInRow(sampleRow);

    // Default config
    parseConfig = {
      rowMode: autoRowSelector ? 'selector' : 'children',
      rowSelector: autoRowSelector,
      colMode: detectedFields.length > 0 ? 'fields' : 'children',
      colDelimiter: '\t',
      firstRowHeader: detectedFields.length === 0,
      // Field mapping: array of {name, selector, attribute}
      fields: detectedFields,
    };

    // Build config panel
    const panel = document.createElement('div');
    panel.className = 'tc-config-panel';
    panel.id = 'tc-config-panel';

    panel.innerHTML = `
      <div class="tc-config-header">
        <h3>Configure Parsing</h3>
        <span class="tc-config-subtitle">${escapeHtml(describeElement(element))}</span>
      </div>

      <div class="tc-config-section">
        <label class="tc-config-label">Row detection — what is a "row"?</label>
        <div class="tc-radio-group" id="tc-row-mode">
          <label class="tc-radio">
            <input type="radio" name="tc-row-mode" value="children" ${parseConfig.rowMode === 'children' ? 'checked' : ''}>
            <span>Direct children <small>(${directChildren.length} items: ${Object.entries(directTags).map(([t,c]) => `${c}×&lt;${t}&gt;`).join(', ')})</small></span>
          </label>
          <label class="tc-radio">
            <input type="radio" name="tc-row-mode" value="selector" ${parseConfig.rowMode === 'selector' ? 'checked' : ''}>
            <span>CSS selector</span>
          </label>
          <label class="tc-radio">
            <input type="radio" name="tc-row-mode" value="lines">
            <span>Split by line breaks</span>
          </label>
        </div>

        <div id="tc-row-selector-box" class="tc-input-row ${parseConfig.rowMode !== 'selector' ? 'tc-hidden' : ''}">
          <input type="text" id="tc-row-selector" placeholder="e.g. p, li, .row, tr" class="tc-input" value="${escapeHtml(autoRowSelector)}">
          <div class="tc-tag-chips" id="tc-tag-chips">
            ${topClasses.map(([cls, count]) =>
              `<span class="tc-chip ${cls === autoRowSelector ? 'tc-chip-active' : ''}" data-selector="${cls}">${escapeHtml(cls)} ×${count}</span>`
            ).join('')}
            ${sortedTags.filter(([tag]) => !topClasses.some(([cls]) => cls === '.' + tag)).map(([tag, count]) =>
              `<span class="tc-chip" data-selector="${tag}">&lt;${tag}&gt; ×${count}</span>`
            ).join('')}
          </div>
        </div>
      </div>

      <div class="tc-config-section">
        <label class="tc-config-label">Column detection — how to split each row into cells?</label>
        <div class="tc-radio-group" id="tc-col-mode">
          <label class="tc-radio">
            <input type="radio" name="tc-col-mode" value="children" ${parseConfig.colMode === 'children' ? 'checked' : ''}>
            <span>Child elements of each row</span>
          </label>
          <label class="tc-radio">
            <input type="radio" name="tc-col-mode" value="fields" ${parseConfig.colMode === 'fields' ? 'checked' : ''}>
            <span>Field mapping (CSS selectors per column)</span>
          </label>
          <label class="tc-radio">
            <input type="radio" name="tc-col-mode" value="delimiter">
            <span>Split text by delimiter</span>
          </label>
          <label class="tc-radio">
            <input type="radio" name="tc-col-mode" value="text">
            <span>Whole text as single column</span>
          </label>
        </div>

        <div id="tc-col-delim-box" class="tc-input-row tc-hidden">
          <span class="tc-config-label">Delimiter:</span>
          <div class="tc-tag-chips">
            <span class="tc-chip tc-chip-active" data-delim="\\t">Tab</span>
            <span class="tc-chip" data-delim=",">Comma</span>
            <span class="tc-chip" data-delim="|">Pipe |</span>
            <span class="tc-chip" data-delim=";">Semi ;</span>
            <span class="tc-chip" data-delim=" ">Space</span>
          </div>
          <input type="text" id="tc-col-delimiter" placeholder="Custom delimiter" class="tc-input tc-input-sm" value="\\t">
        </div>

        <div id="tc-col-fields-box" class="tc-input-row ${parseConfig.colMode !== 'fields' ? 'tc-hidden' : ''}">
          <div class="tc-fields-list" id="tc-fields-list">
            ${renderFieldsList(parseConfig.fields)}
          </div>
          <button class="tc-btn-blue tc-btn-sm" id="tc-add-field">+ Add field</button>
        </div>
      </div>

      <div class="tc-config-section">
        <label class="tc-checkbox ${parseConfig.colMode === 'fields' ? 'tc-hidden' : ''}" id="tc-header-chk-wrapper">
          <input type="checkbox" id="tc-first-header" ${parseConfig.firstRowHeader ? 'checked' : ''}>
          <span>First row is header</span>
        </label>
      </div>

      <div class="tc-config-section">
        <label class="tc-config-label">Preview</label>
        <div class="tc-preview-box" id="tc-preview-box">
          <div class="tc-preview-loading">Generating preview...</div>
        </div>
      </div>

      <div class="tc-config-actions">
        <button class="tc-btn-green" id="tc-btn-confirm-parse">✓ Add Table</button>
        <button class="tc-btn-blue" id="tc-btn-back-select">← Back</button>
        <button class="tc-btn-red" id="tc-btn-cancel-parse">✕ Cancel</button>
      </div>
    `;

    root.appendChild(panel);

    // Bind events
    bindConfigEvents(element, panel);

    // Generate initial preview
    updatePreview(element);
  }

  function bindConfigEvents(element, panel) {
    // Row mode radios
    panel.querySelectorAll('input[name="tc-row-mode"]').forEach(radio => {
      radio.addEventListener('change', () => {
        parseConfig.rowMode = radio.value;
        const selectorBox = panel.querySelector('#tc-row-selector-box');
        selectorBox.classList.toggle('tc-hidden', radio.value !== 'selector');
        updatePreview(element);
      });
    });

    // Row selector input
    const rowInput = panel.querySelector('#tc-row-selector');
    if (rowInput) {
      rowInput.addEventListener('input', () => {
        parseConfig.rowSelector = rowInput.value;
        updatePreview(element);
      });
    }

    // Tag chips (click to set as selector)
    panel.querySelectorAll('#tc-tag-chips .tc-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        const sel = chip.dataset.selector;
        rowInput.value = sel;
        parseConfig.rowSelector = sel;
        // Auto-switch to selector mode
        const selectorRadio = panel.querySelector('input[name="tc-row-mode"][value="selector"]');
        selectorRadio.checked = true;
        parseConfig.rowMode = 'selector';
        panel.querySelector('#tc-row-selector-box').classList.remove('tc-hidden');
        updatePreview(element);
      });
    });

    // Column mode radios
    panel.querySelectorAll('input[name="tc-col-mode"]').forEach(radio => {
      radio.addEventListener('change', () => {
        parseConfig.colMode = radio.value;
        panel.querySelector('#tc-col-delim-box').classList.toggle('tc-hidden', radio.value !== 'delimiter');
        panel.querySelector('#tc-col-fields-box').classList.toggle('tc-hidden', radio.value !== 'fields');
        const headerWrapper = panel.querySelector('#tc-header-chk-wrapper');
        if (headerWrapper) headerWrapper.classList.toggle('tc-hidden', radio.value === 'fields');
        updatePreview(element);
      });
    });

    // Field mapping events
    bindFieldEvents(element, panel);

    // Delimiter chips
    panel.querySelectorAll('#tc-col-delim-box .tc-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        panel.querySelectorAll('#tc-col-delim-box .tc-chip').forEach(c => c.classList.remove('tc-chip-active'));
        chip.classList.add('tc-chip-active');
        const delim = chip.dataset.delim.replace('\\t', '\t');
        parseConfig.colDelimiter = delim;
        const delimInput = panel.querySelector('#tc-col-delimiter');
        delimInput.value = chip.dataset.delim;
        updatePreview(element);
      });
    });

    // Custom delimiter input
    const delimInput = panel.querySelector('#tc-col-delimiter');
    if (delimInput) {
      delimInput.addEventListener('input', () => {
        parseConfig.colDelimiter = delimInput.value.replace('\\t', '\t').replace('\\n', '\n');
        updatePreview(element);
      });
    }

    // First row header checkbox
    const headerChk = panel.querySelector('#tc-first-header');
    headerChk.addEventListener('change', () => {
      parseConfig.firstRowHeader = headerChk.checked;
      updatePreview(element);
    });

    // Bind field events initially
    function bindFieldEvents(el, pnl) {
      // Add field button
      const addBtn = pnl.querySelector('#tc-add-field');
      if (addBtn) {
        addBtn.onclick = (ev) => {
          ev.stopPropagation();
          parseConfig.fields.push({ name: 'Column ' + (parseConfig.fields.length + 1), selector: '', attribute: 'text' });
          refreshFieldsList(el, pnl);
          updatePreview(el);
        };
      }
      // Delegate events on field list
      const fieldsList = pnl.querySelector('#tc-fields-list');
      if (fieldsList) {
        fieldsList.addEventListener('input', (ev) => {
          const row = ev.target.closest('.tc-field-row');
          if (!row) return;
          const idx = parseInt(row.dataset.fieldIdx);
          if (ev.target.classList.contains('tc-field-name')) {
            parseConfig.fields[idx].name = ev.target.value;
          } else if (ev.target.classList.contains('tc-field-selector')) {
            parseConfig.fields[idx].selector = ev.target.value;
            updatePreview(el);
          }
        });
        fieldsList.addEventListener('change', (ev) => {
          const row = ev.target.closest('.tc-field-row');
          if (!row) return;
          const idx = parseInt(row.dataset.fieldIdx);
          if (ev.target.classList.contains('tc-field-attr')) {
            parseConfig.fields[idx].attribute = ev.target.value;
            updatePreview(el);
          }
        });
        fieldsList.addEventListener('click', (ev) => {
          const removeBtn = ev.target.closest('[data-remove-field]');
          if (removeBtn) {
            ev.stopPropagation();
            const idx = parseInt(removeBtn.dataset.removeField);
            parseConfig.fields.splice(idx, 1);
            refreshFieldsList(el, pnl);
            updatePreview(el);
          }
        });
      }
    }

    function refreshFieldsList(el, pnl) {
      const fieldsList = pnl.querySelector('#tc-fields-list');
      if (fieldsList) {
        fieldsList.innerHTML = renderFieldsList(parseConfig.fields);
      }
    }

    // Confirm
    panel.querySelector('#tc-btn-confirm-parse').addEventListener('click', (e) => {
      e.stopPropagation();
      confirmWithParsing(element);
    });

    // Back to selection
    panel.querySelector('#tc-btn-back-select').addEventListener('click', (e) => {
      e.stopPropagation();
      panel.remove();
      showSelectorUI(currentElement);
    });

    // Cancel
    panel.querySelector('#tc-btn-cancel-parse').addEventListener('click', (e) => {
      e.stopPropagation();
      clearAll();
    });
  }

  // ============================================================
  //  FIELD DETECTION & RENDERING
  // ============================================================
  function detectFieldsInRow(rowEl) {
    if (!rowEl) return [];
    const fields = [];

    // Try to find img
    const img = rowEl.querySelector('img');
    if (img) {
      fields.push({ name: 'Image', selector: 'img', attribute: 'src' });
    }

    // Try to find heading / title (bold text, h1-h6, .heading)
    const heading = rowEl.querySelector('h1,h2,h3,h4,h5,h6,span[style*="bold"],.heading span[style*="bold"],.heading a span');
    if (heading) {
      // Build a specific selector
      let sel = buildSmartSelector(heading, rowEl);
      fields.push({ name: 'Title', selector: sel, attribute: 'text' });
    }

    // Try to find links (product URL)
    const firstLink = rowEl.querySelector('a[href]');
    if (firstLink && firstLink.href && !firstLink.href.includes('javascript:')) {
      fields.push({ name: 'Link', selector: 'a[href]', attribute: 'href' });
    }

    // Try to find item number / article number
    const allSpans = rowEl.querySelectorAll('span');
    for (const span of allSpans) {
      const text = span.textContent.trim().toLowerCase();
      if (text.includes('item number') || text.includes('art.') || text.includes('artikel') || text.includes('ürün no')) {
        const nextSpan = span.nextElementSibling;
        if (nextSpan) {
          let sel = buildSmartSelector(nextSpan, rowEl);
          fields.push({ name: 'Item Number', selector: sel || '.additionalData div:first-child span:last-child', attribute: 'text' });
          break;
        }
      }
    }

    // Try to find brand
    for (const span of allSpans) {
      const text = span.textContent.trim().toLowerCase();
      if (text === 'brand:' || text === 'marka:' || text === 'hersteller:') {
        const nextSpan = span.nextElementSibling;
        if (nextSpan) {
          let sel = buildSmartSelector(nextSpan, rowEl);
          fields.push({ name: 'Brand', selector: sel || '.additionalData div:last-child span:last-child', attribute: 'text' });
          break;
        }
      }
    }

    // Try to find price
    const priceEl = rowEl.querySelector('.displayPrice,[class*="price"],[class*="Price"],[class*="fiyat"]');
    if (priceEl) {
      fields.push({ name: 'Price', selector: '.displayPrice,[class*="price"],[class*="Price"]', attribute: 'text' });
    }

    // Try to find description
    const headingEl = rowEl.querySelector('.heading');
    if (headingEl) {
      fields.push({ name: 'Description', selector: '.heading', attribute: 'text' });
    }

    return fields;
  }

  function buildSmartSelector(el, container) {
    // Try class-based selector first
    if (el.className && typeof el.className === 'string' && el.className.trim()) {
      const cls = '.' + el.className.trim().split(/\s+/)[0];
      if (container.querySelectorAll(cls).length <= 2) return cls;
    }
    // Try tag + nth-child
    const parent = el.parentElement;
    if (parent && parent !== container) {
      const parentSel = buildSmartSelector(parent, container);
      if (parentSel) {
        const siblings = Array.from(parent.children);
        const idx = siblings.indexOf(el);
        const tag = el.tagName.toLowerCase();
        const sameTag = siblings.filter(s => s.tagName === el.tagName);
        if (sameTag.length === 1) return parentSel + ' > ' + tag;
        return parentSel + ' > ' + tag + ':nth-child(' + (idx + 1) + ')';
      }
    }
    return el.tagName.toLowerCase();
  }

  function renderFieldsList(fields) {
    if (!fields || fields.length === 0) {
      return '<div class="tc-field-empty">No fields configured. Click "+ Add field" or use auto-detect.</div>';
    }
    return fields.map((f, i) => `
      <div class="tc-field-row" data-field-idx="${i}">
        <input type="text" class="tc-input tc-field-name" value="${escapeHtml(f.name)}" placeholder="Column name" title="Column name">
        <input type="text" class="tc-input tc-field-selector" value="${escapeHtml(f.selector)}" placeholder="CSS selector" title="CSS selector (within each row)">
        <select class="tc-field-attr" title="What to extract">
          <option value="text" ${f.attribute === 'text' ? 'selected' : ''}>Text</option>
          <option value="href" ${f.attribute === 'href' ? 'selected' : ''}>Link (href)</option>
          <option value="src" ${f.attribute === 'src' ? 'selected' : ''}>Image (src)</option>
          <option value="html" ${f.attribute === 'html' ? 'selected' : ''}>Inner HTML</option>
          <option value="value" ${f.attribute === 'value' ? 'selected' : ''}>Value (input)</option>
        </select>
        <button class="tc-btn-red tc-btn-xs" data-remove-field="${i}" title="Remove">✕</button>
      </div>
    `).join('');
  }

  // ============================================================
  //  PARSING ENGINE
  // ============================================================
  function parseElementToRows(element) {
    let rawRows = [];

    if (parseConfig.rowMode === 'children') {
      rawRows = visibleChildren(element);
    } else if (parseConfig.rowMode === 'selector' && parseConfig.rowSelector) {
      try {
        rawRows = Array.from(element.querySelectorAll(parseConfig.rowSelector))
          .filter(el => el.offsetHeight > 0);
      } catch (e) {
        rawRows = []; // invalid selector
      }
    } else if (parseConfig.rowMode === 'lines') {
      // Split by <br>, <p>, or newlines in text
      const html = element.innerHTML;
      const parts = html.split(/<br\s*\/?>/gi);
      // Create virtual elements for each part
      rawRows = parts.map(part => {
        const div = document.createElement('div');
        div.innerHTML = part.trim();
        return div;
      }).filter(div => div.textContent.trim().length > 0);
    }

    return rawRows;
  }

  function parseRowToCells(rowEl) {
    if (parseConfig.colMode === 'fields' && parseConfig.fields && parseConfig.fields.length > 0) {
      // Field mapping mode: extract each field by its CSS selector + attribute
      return parseConfig.fields.map(field => {
        try {
          const el = rowEl.querySelector(field.selector);
          if (!el) return { text: '' };

          let value = '';
          switch (field.attribute) {
            case 'href':
              value = el.href || el.getAttribute('href') || '';
              break;
            case 'src':
              value = el.src || el.getAttribute('src') || '';
              break;
            case 'html':
              value = el.innerHTML || '';
              break;
            case 'value':
              value = el.value || '';
              break;
            case 'text':
            default:
              value = (el.innerText || el.textContent || '').trim();
              break;
          }
          return { text: value };
        } catch (e) {
          return { text: '' };
        }
      });
    } else if (parseConfig.colMode === 'children') {
      const kids = Array.from(rowEl.children).filter(c =>
        c.offsetHeight !== 0 || rowEl.parentElement === null
      );
      if (kids.length === 0) {
        return [rowEl.textContent.trim()];
      }
      return kids.map(c => ({
        text: c.innerText ? c.innerText.trim() : c.textContent.trim(),
        html: c.innerHTML || c.textContent,
        el: c,
      }));
    } else if (parseConfig.colMode === 'delimiter') {
      const text = rowEl.innerText ? rowEl.innerText.trim() : rowEl.textContent.trim();
      const delim = parseConfig.colDelimiter || '\t';
      return text.split(delim).map(t => t.trim());
    } else {
      const text = rowEl.innerText ? rowEl.innerText.trim() : rowEl.textContent.trim();
      return [text];
    }
  }

  function buildParsedTable(element) {
    const rawRows = parseElementToRows(element);
    if (rawRows.length === 0) return { headers: [], rows: [], colCount: 0 };

    const allRows = rawRows.map(rowEl => {
      const cells = parseRowToCells(rowEl);
      return cells.map(c => {
        if (typeof c === 'string') return { text: c };
        return { text: c.text || '', html: c.html || '', el: c.el };
      });
    });

    let headers = [];
    let dataRows = allRows;
    let colCount = Math.max(...allRows.map(r => r.length), 0);

    if (parseConfig.colMode === 'fields' && parseConfig.fields && parseConfig.fields.length > 0) {
      // Headers come from field names
      headers = parseConfig.fields.map(f => f.name);
      colCount = headers.length;
      dataRows = allRows;
    } else if (parseConfig.firstRowHeader && allRows.length > 1) {
      headers = allRows[0].map(c => c.text);
      dataRows = allRows.slice(1);
    }

    return { headers, rows: dataRows, colCount };
  }

  // ============================================================
  //  PREVIEW
  // ============================================================
  let previewDebounce = null;

  function updatePreview(element) {
    clearTimeout(previewDebounce);
    previewDebounce = setTimeout(() => renderPreview(element), 150);
  }

  function renderPreview(element) {
    const box = selectorShadowRoot.getElementById('tc-preview-box');
    if (!box) return;

    const parsed = buildParsedTable(element);

    if (parsed.rows.length === 0) {
      box.innerHTML = '<div class="tc-preview-empty">No rows found. Try a different row mode or selector.</div>';
      return;
    }

    const previewRows = parsed.rows.slice(0, 8);
    let html = `<div class="tc-preview-stats">${parsed.rows.length} rows × ${parsed.colCount} cols</div>`;
    html += '<table class="tc-preview-table">';

    if (parsed.headers.length > 0) {
      html += '<thead><tr>';
      parsed.headers.forEach(h => html += `<th>${escapeHtml(h).substring(0, 30)}</th>`);
      html += '</tr></thead>';
    }

    html += '<tbody>';
    previewRows.forEach(row => {
      html += '<tr>';
      // Pad to colCount
      for (let c = 0; c < parsed.colCount; c++) {
        const cell = row[c];
        const text = cell ? escapeHtml(cell.text).substring(0, 40) : '';
        html += `<td title="${cell ? escapeHtml(cell.text) : ''}">${text || '<em style="color:#999">—</em>'}</td>`;
      }
      html += '</tr>';
    });
    html += '</tbody></table>';

    if (parsed.rows.length > 8) {
      html += `<div class="tc-preview-more">... and ${parsed.rows.length - 8} more rows</div>`;
    }

    box.innerHTML = html;
  }

  // ============================================================
  //  CONFIRM & ADD TABLE
  // ============================================================
  function confirmWithParsing(element) {
    const parsed = buildParsedTable(element);
    if (parsed.rows.length === 0) return;

    // Store parse config on the table info so extractor can use it
    const rect = element.getBoundingClientRect();
    const tableInfo = {
      element: element,
      type: 'manual',
      rowCount: parsed.rows.length,
      colCount: parsed.colCount,
      headers: parsed.headers,
      hasHeaders: parsed.headers.length > 0,
      rect: {
        top: rect.top + window.scrollY,
        left: rect.left + window.scrollX,
        width: rect.width,
        height: rect.height,
      },
      // Custom parsing config for extractor
      parseConfig: { ...parseConfig },
    };

    const id = window.__tcDetector.addManualTable(tableInfo);
    clearAll();

    chrome.runtime.sendMessage({
      type: MSG.TABLES_LIST,
      data: window.__tcDetector.getTableMetadata(),
      newTableId: id,
    }).catch(() => {});

    // Persist to memory so repeat visits auto-surface this template.
    chrome.runtime.sendMessage({
      type: 'MEMORY_SAVE_MANUAL',
      url: location.href,
      parseConfig: { ...parseConfig, hasHeaders: parsed.headers.length > 0 },
    }).catch(() => {});

    showPageToast(`Table captured! ${parsed.rows.length} rows × ${parsed.colCount} cols. Open extension to export.`);
  }

  // ============================================================
  //  HELPERS
  // ============================================================
  function visibleChildren(el) {
    return Array.from(el.children).filter(c =>
      c.offsetHeight > 0 && window.getComputedStyle(c).display !== 'none'
    );
  }

  function describeElement(el) {
    const tag = el.tagName.toLowerCase();
    const id = el.id ? `#${el.id}` : '';
    const cls = (typeof el.className === 'string' && el.className)
      ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.')
      : '';
    return `<${tag}${id}${cls}>`;
  }

  function updateInfoText(infoDiv, element) {
    const kids = visibleChildren(element);
    const desc = describeElement(element);
    const childInfo = kids.length > 0 ? `${kids.length} children` : 'no children';
    infoDiv.innerHTML = `
      <span class="tc-info-tag">${escapeHtml(desc)}</span>
      <span class="tc-info-detail">${childInfo}</span>
    `;
  }

  function updateBtnStates() {
    if (!selectorShadowRoot || !currentElement) return;
    const expBtn = selectorShadowRoot.getElementById('tc-btn-expand');
    const narBtn = selectorShadowRoot.getElementById('tc-btn-narrow');
    if (expBtn) {
      const p = currentElement.parentElement;
      expBtn.disabled = !p || p === document.body || p === document.documentElement;
    }
    if (narBtn) {
      narBtn.disabled = visibleChildren(currentElement).length === 0;
    }
  }

  function positionHighlight(hl, element) {
    const r = element.getBoundingClientRect();
    hl.style.top = (r.top + window.scrollY - 3) + 'px';
    hl.style.left = (r.left + window.scrollX - 3) + 'px';
    hl.style.width = (r.width + 6) + 'px';
    hl.style.height = (r.height + 6) + 'px';
  }

  function onScroll() {
    if (!currentElement || !selectorShadowRoot) return;
    const hl = selectorShadowRoot.getElementById('tc-highlight');
    if (hl) positionHighlight(hl, currentElement);
  }

  function btn(text, cls, onclick) {
    const b = document.createElement('button');
    b.className = cls;
    b.textContent = text;
    b.onclick = (e) => { e.stopPropagation(); onclick(); };
    return b;
  }

  function sep() {
    const s = document.createElement('div');
    s.className = 'tc-sep';
    return s;
  }

  function escapeHtml(str) {
    return (str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function showPageToast(msg) {
    const t = document.createElement('div');
    t.style.cssText = `position:fixed;bottom:80px;left:50%;transform:translateX(-50%);padding:12px 24px;background:#34a853;color:#fff;border-radius:10px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;font-weight:500;z-index:2147483647;box-shadow:0 4px 16px rgba(0,0,0,0.3);transition:opacity 0.3s;pointer-events:none;`;
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => { t.style.opacity = '0'; setTimeout(() => t.remove(), 300); }, 3000);
  }

  function clearAll() {
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', onScroll);
    if (!selectorShadowRoot) return;
    ['tc-overlay', 'tc-highlight', 'tc-toolbar', 'tc-config-panel'].forEach(id => {
      const el = selectorShadowRoot.getElementById(id);
      if (el) el.remove();
    });
    currentElement = null;
    parseConfig = null;
  }

  // ============================================================
  //  ENTRY POINT
  // ============================================================
  function startManualSelection() {
    if (!lastRightClickedElement) return;
    showSelectorUI(lastRightClickedElement);
  }

  // Message listeners
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === MSG.MANUAL_SELECT) {
      startManualSelection();
      sendResponse({ success: true });
      return true;
    }
    if (message.type === MSG.MANUAL_SELECT_CANCEL) {
      clearAll();
      sendResponse({ success: true });
      return true;
    }
  });

  // ESC to cancel
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && currentElement) {
      e.preventDefault();
      e.stopPropagation();
      clearAll();
    }
  }, true);

  // ============================================================
  //  FIELDS-ONLY PICKER (used by drill-down: detail page field config)
  // ============================================================
  let fp_state = null; // { fields:[], pickingIdx:-1, onSave, cancelled }

  function generateCssSelector(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return '#' + CSS.escape(el.id);
    const parts = [];
    let node = el;
    let depth = 0;
    while (node && node.nodeType === 1 && node !== document.body && depth < 6) {
      let seg = node.tagName.toLowerCase();
      if (node.classList.length > 0) {
        const cls = Array.from(node.classList).slice(0, 2).map(c => '.' + CSS.escape(c)).join('');
        seg += cls;
      }
      const parent = node.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter(c => c.tagName === node.tagName);
        if (siblings.length > 1) {
          seg += `:nth-of-type(${siblings.indexOf(node) + 1})`;
        }
      }
      parts.unshift(seg);
      node = node.parentElement;
      depth++;
    }
    return parts.join(' > ');
  }

  function openFieldsOnlyPicker(onSave) {
    if (fp_state) return;
    const root = ensureShadow();
    fp_state = { fields: [], pickingIdx: -1, onSave, cancelled: false };

    const panel = document.createElement('div');
    panel.className = 'tc-fp-panel';
    panel.id = 'tc-fp-panel';
    root.appendChild(panel);

    function renderFp() {
      panel.innerHTML = '';
      const title = document.createElement('div');
      title.className = 'tc-fp-title';
      title.textContent = '🎯 Define fields to extract from this page';
      panel.appendChild(title);

      const hint = document.createElement('div');
      hint.className = 'tc-fp-hint';
      hint.textContent = 'Click "Pick" then click an element on the page. Name each field.';
      panel.appendChild(hint);

      const list = document.createElement('div');
      list.className = 'tc-fp-list';
      fp_state.fields.forEach((f, idx) => {
        const row = document.createElement('div');
        row.className = 'tc-fp-row';
        row.innerHTML = `
          <input type="text" class="tc-fp-name" placeholder="Field name" value="${(f.name || '').replace(/"/g, '&quot;')}">
          <input type="text" class="tc-fp-sel" placeholder="CSS selector" value="${(f.selector || '').replace(/"/g, '&quot;')}">
          <select class="tc-fp-attr">
            <option value="text"${f.attribute === 'text' ? ' selected' : ''}>text</option>
            <option value="href"${f.attribute === 'href' ? ' selected' : ''}>href</option>
            <option value="src"${f.attribute === 'src' ? ' selected' : ''}>src</option>
            <option value="html"${f.attribute === 'html' ? ' selected' : ''}>html</option>
            <option value="value"${f.attribute === 'value' ? ' selected' : ''}>value</option>
          </select>
          <button class="tc-fp-pick tc-btn-blue" data-idx="${idx}">Pick</button>
          <button class="tc-fp-del tc-btn-red" data-idx="${idx}">×</button>
        `;
        const [nameInp, selInp, attrSel] = row.querySelectorAll('input.tc-fp-name, input.tc-fp-sel, select.tc-fp-attr');
        nameInp.oninput = (e) => { fp_state.fields[idx].name = e.target.value; };
        selInp.oninput = (e) => { fp_state.fields[idx].selector = e.target.value; };
        attrSel.onchange = (e) => { fp_state.fields[idx].attribute = e.target.value; };
        row.querySelector('.tc-fp-pick').onclick = () => startPickElement(idx);
        row.querySelector('.tc-fp-del').onclick = () => { fp_state.fields.splice(idx, 1); renderFp(); };
        list.appendChild(row);
      });
      panel.appendChild(list);

      const btnBar = document.createElement('div');
      btnBar.className = 'tc-fp-btnbar';

      const addBtn = document.createElement('button');
      addBtn.className = 'tc-btn-blue';
      addBtn.textContent = '+ Add field';
      addBtn.onclick = () => {
        fp_state.fields.push({ name: 'Field ' + (fp_state.fields.length + 1), selector: '', attribute: 'text' });
        renderFp();
      };

      const saveBtn = document.createElement('button');
      saveBtn.className = 'tc-btn-green';
      saveBtn.textContent = '✓ Save & Close';
      saveBtn.onclick = () => {
        const fields = fp_state.fields.filter(f => f.selector && f.name);
        const cb = fp_state.onSave;
        fp_state = null;
        panel.remove();
        removeHoverHighlight();
        if (cb) cb(fields);
      };

      const cancelBtn = document.createElement('button');
      cancelBtn.className = 'tc-btn-yellow';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.onclick = () => {
        const cb = fp_state.onSave;
        fp_state = null;
        panel.remove();
        removeHoverHighlight();
        if (cb) cb(null);
      };

      btnBar.appendChild(addBtn);
      btnBar.appendChild(saveBtn);
      btnBar.appendChild(cancelBtn);
      panel.appendChild(btnBar);
    }

    renderFp();

    // Element-pick capture
    function startPickElement(idx) {
      fp_state.pickingIdx = idx;
      panel.style.opacity = '0.25';
      document.addEventListener('mousemove', onHoverMove, true);
      document.addEventListener('click', onPickClick, true);
    }

    let hoverEl = null;
    function addHoverHighlight(el) {
      removeHoverHighlight();
      hoverEl = el;
      const hl = document.createElement('div');
      hl.className = 'tc-fp-hover';
      hl.id = 'tc-fp-hover';
      const rect = el.getBoundingClientRect();
      hl.style.top = (rect.top + window.scrollY) + 'px';
      hl.style.left = (rect.left + window.scrollX) + 'px';
      hl.style.width = rect.width + 'px';
      hl.style.height = rect.height + 'px';
      root.appendChild(hl);
    }
    function removeHoverHighlight() {
      const hl = root.getElementById('tc-fp-hover');
      if (hl) hl.remove();
      hoverEl = null;
    }

    function onHoverMove(e) {
      // Ignore hover over our own panel
      if (selectorShadowHost && selectorShadowHost.contains(e.target)) return;
      const el = document.elementFromPoint(e.clientX, e.clientY);
      if (el && el !== hoverEl) addHoverHighlight(el);
    }

    function onPickClick(e) {
      if (selectorShadowHost && selectorShadowHost.contains(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      const el = document.elementFromPoint(e.clientX, e.clientY);
      if (el) {
        const sel = generateCssSelector(el);
        if (fp_state && fp_state.pickingIdx >= 0) {
          const field = fp_state.fields[fp_state.pickingIdx];
          if (field) {
            field.selector = sel;
            // Auto-detect attribute: anchor → href, img → src, input → value
            if (el.tagName === 'A' && el.href) field.attribute = 'href';
            else if (el.tagName === 'IMG' && el.src) field.attribute = 'src';
            else if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) field.attribute = 'value';
          }
        }
      }
      document.removeEventListener('mousemove', onHoverMove, true);
      document.removeEventListener('click', onPickClick, true);
      removeHoverHighlight();
      fp_state.pickingIdx = -1;
      panel.style.opacity = '1';
      renderFp();
    }
  }

  // Simple single-element picker: user clicks one element, we return
  // { selector, attribute } where attribute is auto-guessed.
  function openSingleFieldPicker(onSave) {
    const root = ensureShadow();

    const banner = document.createElement('div');
    banner.className = 'tc-fp-panel';
    banner.id = 'tc-fp-single-banner';
    banner.style.cssText = 'width:300px; padding:12px 16px; bottom:20px; right:20px;';
    banner.innerHTML = `
      <div class="tc-fp-title">🎯 Click an element</div>
      <div class="tc-fp-hint" style="margin-bottom:0">Sayfada hedef elemente tıkla. Esc ile iptal.</div>
    `;
    root.appendChild(banner);

    let hoverEl = null;
    function addHover(el) {
      removeHover();
      hoverEl = el;
      const hl = document.createElement('div');
      hl.className = 'tc-fp-hover';
      hl.id = 'tc-fp-hover';
      const rect = el.getBoundingClientRect();
      hl.style.top = (rect.top + window.scrollY) + 'px';
      hl.style.left = (rect.left + window.scrollX) + 'px';
      hl.style.width = rect.width + 'px';
      hl.style.height = rect.height + 'px';
      root.appendChild(hl);
    }
    function removeHover() {
      const hl = root.getElementById('tc-fp-hover');
      if (hl) hl.remove();
      hoverEl = null;
    }

    function cleanup() {
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKey, true);
      removeHover();
      if (banner && banner.parentElement) banner.remove();
    }

    function onMove(e) {
      if (selectorShadowHost && selectorShadowHost.contains(e.target)) return;
      const el = document.elementFromPoint(e.clientX, e.clientY);
      if (el && el !== hoverEl) addHover(el);
    }
    function onClick(e) {
      if (selectorShadowHost && selectorShadowHost.contains(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      const el = document.elementFromPoint(e.clientX, e.clientY);
      cleanup();
      if (!el) { if (onSave) onSave(null); return; }
      const selector = generateCssSelector(el);
      let attribute = 'text';
      if (el.tagName === 'A' && el.href) attribute = 'href';
      else if (el.tagName === 'IMG' && el.src) attribute = 'src';
      else if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) attribute = 'value';
      if (onSave) onSave({ selector, attribute });
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); cleanup(); if (onSave) onSave(null); }
    }

    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey, true);
  }

  window.__tcSelector = { startManualSelection, clearSelectorUI: clearAll, openFieldsOnlyPicker, openSingleFieldPicker };

  // ============================================================
  //  CSS
  // ============================================================
  const SELECTOR_CSS = `
    * { box-sizing: border-box; margin: 0; padding: 0; }

    .tc-overlay {
      position: fixed; top:0; left:0; right:0; bottom:0;
      background: rgba(0,0,0,0.2);
      z-index: 2147483645;
      pointer-events: auto;
    }
    .tc-highlight {
      position: absolute;
      border: 3px solid #4285f4;
      background: rgba(66,133,244,0.08);
      border-radius: 4px;
      pointer-events: none;
      transition: all 0.15s ease;
      z-index: 2147483646;
    }

    /* Toolbar (Phase 1) */
    .tc-toolbar {
      position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%);
      display: flex; align-items: center; gap: 8px;
      padding: 10px 16px;
      background: #1a1a2e; border-radius: 12px;
      box-shadow: 0 8px 32px rgba(0,0,0,0.4);
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      font-size: 13px; color: #fff;
      pointer-events: auto; z-index: 2147483647;
      max-width: 90vw;
    }
    .tc-info { display: flex; flex-direction: column; gap: 2px; margin-right: 4px; }
    .tc-info-tag { color: #8ab4f8; font-size: 12px; font-weight: 600; font-family: Consolas, Monaco, monospace; }
    .tc-info-detail { color: #aaa; font-size: 11px; }
    .tc-sep { width: 1px; height: 28px; background: rgba(255,255,255,0.15); margin: 0 2px; }

    /* Buttons */
    button {
      padding: 7px 14px; border: none; border-radius: 6px; cursor: pointer;
      font-size: 12px; font-weight: 600; font-family: inherit;
      transition: all 0.15s; white-space: nowrap;
    }
    button:disabled { opacity: 0.4; cursor: default; }
    .tc-btn-blue { background: #4285f4; color: #fff; }
    .tc-btn-blue:hover:not(:disabled) { background: #1a73e8; }
    .tc-btn-yellow { background: #fbbc04; color: #1a1a2e; }
    .tc-btn-yellow:hover:not(:disabled) { background: #f9a825; }
    .tc-btn-green { background: #34a853; color: #fff; }
    .tc-btn-green:hover { background: #2d9649; }
    .tc-btn-red { background: #ea4335; color: #fff; }
    .tc-btn-red:hover { background: #d33828; }

    /* Config Panel (Phase 2) */
    .tc-config-panel {
      position: fixed; bottom: 10px; left: 50%; transform: translateX(-50%);
      width: 520px; max-width: 94vw; max-height: 80vh; overflow-y: auto;
      background: #1a1a2e; border-radius: 14px;
      box-shadow: 0 8px 40px rgba(0,0,0,0.5);
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      color: #e0e0e0; font-size: 13px;
      pointer-events: auto; z-index: 2147483647;
      padding: 16px 20px;
    }
    .tc-config-header h3 { color: #fff; font-size: 15px; margin-bottom: 2px; }
    .tc-config-subtitle { color: #8ab4f8; font-size: 12px; font-family: Consolas, Monaco, monospace; }
    .tc-config-section { margin-top: 14px; padding-top: 12px; border-top: 1px solid rgba(255,255,255,0.08); }
    .tc-config-label { display: block; font-size: 12px; font-weight: 600; color: #aaa; margin-bottom: 6px; }

    /* Radio / Checkbox */
    .tc-radio-group { display: flex; flex-direction: column; gap: 4px; }
    .tc-radio { display: flex; align-items: center; gap: 6px; cursor: pointer; padding: 4px 0; font-size: 12px; }
    .tc-radio input { accent-color: #4285f4; }
    .tc-radio small { color: #777; }
    .tc-checkbox { display: flex; align-items: center; gap: 6px; cursor: pointer; font-size: 12px; }
    .tc-checkbox input { accent-color: #4285f4; }

    /* Input */
    .tc-input-row { margin-top: 8px; }
    .tc-input {
      width: 100%; padding: 6px 10px; border: 1px solid rgba(255,255,255,0.15);
      border-radius: 6px; background: rgba(255,255,255,0.06); color: #e0e0e0;
      font-size: 12px; font-family: Consolas, Monaco, monospace; outline: none;
    }
    .tc-input:focus { border-color: #4285f4; }
    .tc-input-sm { width: 120px; margin-top: 6px; }
    .tc-hidden { display: none !important; }

    /* Tag chips */
    .tc-tag-chips { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
    .tc-chip {
      padding: 3px 10px; border-radius: 12px; font-size: 11px; cursor: pointer;
      background: rgba(255,255,255,0.08); color: #ccc; border: 1px solid rgba(255,255,255,0.1);
      transition: all 0.15s; font-family: Consolas, Monaco, monospace;
    }
    .tc-chip:hover { background: rgba(66,133,244,0.2); border-color: #4285f4; color: #8ab4f8; }
    .tc-chip-active { background: rgba(66,133,244,0.3); border-color: #4285f4; color: #8ab4f8; }

    /* Preview */
    .tc-preview-box {
      max-height: 200px; overflow: auto;
      border: 1px solid rgba(255,255,255,0.1); border-radius: 6px;
      background: rgba(0,0,0,0.2); margin-top: 4px;
    }
    .tc-preview-stats { padding: 6px 10px; font-size: 11px; color: #8ab4f8; font-weight: 600; background: rgba(66,133,244,0.08); }
    .tc-preview-table { width: 100%; border-collapse: collapse; font-size: 11px; }
    .tc-preview-table th {
      background: rgba(66,133,244,0.2); color: #8ab4f8; padding: 4px 8px; text-align: left;
      font-weight: 600; position: sticky; top: 0; white-space: nowrap;
    }
    .tc-preview-table td {
      padding: 3px 8px; border-bottom: 1px solid rgba(255,255,255,0.05);
      max-width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #ccc;
    }
    .tc-preview-table tr:hover td { background: rgba(255,255,255,0.03); }
    .tc-preview-empty { padding: 20px; text-align: center; color: #888; font-size: 12px; }
    .tc-preview-more { padding: 6px 10px; text-align: center; font-size: 11px; color: #666; }
    .tc-preview-loading { padding: 16px; text-align: center; color: #666; }

    /* Field mapping */
    .tc-fields-list { display: flex; flex-direction: column; gap: 6px; margin-bottom: 8px; }
    .tc-field-row {
      display: flex; gap: 4px; align-items: center;
    }
    .tc-field-name { width: 90px !important; flex-shrink: 0; }
    .tc-field-selector { flex: 1 !important; }
    .tc-field-attr {
      width: 80px; flex-shrink: 0;
      padding: 4px 6px; border: 1px solid rgba(255,255,255,0.15);
      border-radius: 4px; background: rgba(255,255,255,0.06); color: #ccc;
      font-size: 11px; font-family: inherit; outline: none;
    }
    .tc-field-attr:focus { border-color: #4285f4; }
    .tc-btn-xs { padding: 4px 8px !important; font-size: 11px !important; }
    .tc-btn-sm { padding: 5px 12px !important; font-size: 11px !important; }
    .tc-field-empty { color: #666; font-size: 12px; padding: 8px 0; }

    /* Config actions */
    .tc-config-actions {
      display: flex; gap: 8px; margin-top: 14px; padding-top: 12px;
      border-top: 1px solid rgba(255,255,255,0.08);
    }
    .tc-config-actions button { flex: 1; padding: 9px 14px; }

    /* Scrollbar */
    ::-webkit-scrollbar { width: 5px; height: 5px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.15); border-radius: 3px; }

    /* Fields-only picker (drill-down) */
    .tc-fp-panel {
      position: fixed; bottom: 20px; right: 20px;
      width: 540px; max-width: 94vw; max-height: 70vh; overflow-y: auto;
      background: #1a1a2e; border-radius: 14px;
      box-shadow: 0 8px 40px rgba(0,0,0,0.5);
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      color: #e0e0e0; font-size: 13px;
      pointer-events: auto; z-index: 2147483647;
      padding: 16px 20px;
    }
    .tc-fp-title { color:#fff; font-size:15px; font-weight:700; margin-bottom:4px; }
    .tc-fp-hint { color:#8ab4f8; font-size:12px; margin-bottom:12px; }
    .tc-fp-list { display:flex; flex-direction:column; gap:8px; }
    .tc-fp-row {
      display:grid; grid-template-columns: 1fr 2fr 80px auto auto; gap:6px; align-items:center;
    }
    .tc-fp-row input, .tc-fp-row select {
      padding:6px 8px; border:1px solid rgba(255,255,255,0.1); border-radius:5px;
      background:#0f0f1e; color:#e0e0e0; font-size:12px; font-family:inherit;
    }
    .tc-fp-row input:focus, .tc-fp-row select:focus { border-color:#4285f4; outline:none; }
    .tc-fp-row button { padding:6px 10px; font-size:11px; }
    .tc-fp-btnbar { display:flex; gap:8px; margin-top:14px; }
    .tc-fp-btnbar button { flex:1; padding:9px 14px; }
    .tc-fp-hover {
      position:absolute; border:2px dashed #fbbc04;
      background:rgba(251,188,4,0.12);
      pointer-events:none; z-index:2147483646;
    }
  `;
})();
