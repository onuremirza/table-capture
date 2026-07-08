// Table Capture - Auto-Paging Engine (Pagination + Infinite Scroll + Load More)
(function () {
  'use strict';

  if (window.__tcAutopagerLoaded) return;
  window.__tcAutopagerLoaded = true;

  let isRunning = false;
  let shouldStop = false;
  let accumulatedRows = [];
  let seenHashes = new Set();

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function hashRow(cells) {
    const text = cells.map(c => (c.text || c.innerText || '')).join('|');
    let hash = 0;
    for (let i = 0; i < text.length; i++) {
      hash = ((hash << 5) - hash) + text.charCodeAt(i);
      hash |= 0;
    }
    return hash;
  }

  function sendProgress(data) {
    chrome.runtime.sendMessage({
      type: MSG.AUTOPAGING_PROGRESS,
      ...data,
    }).catch(() => {});
  }

  // ============================================================
  //  PAGINATION CONTROL DETECTION
  // ============================================================

  // All "next" patterns including Turkish, German, French, Spanish, Arabic, CJK
  const NEXT_PATTERNS_EXACT = /^(next|sonraki|ileri|siguiente|weiter|suivant|avanti|volgende|próximo|далее|次へ|下一页|다음|>+|›|»|→|>>|▶)$/i;
  const NEXT_PATTERNS_CONTAINS = /(next\s*page|next\s*›|next\s*»|sonraki\s*sayfa|nächste\s*seite|page\s*suivante|siguiente\s*pág)/i;
  const LOAD_MORE_PATTERNS = /^(load\s*more|show\s*more|daha\s*fazla|mehr\s*(laden|anzeigen)|voir\s*plus|mostrar\s*más|ver\s*mais|もっと見る|查看更多|더\s*보기)$/i;
  const LOAD_MORE_CONTAINS = /(load[\s-]*more|show[\s-]*more|daha\s*fazla\s*(göster|yükle)|mehr\s*laden)/i;

  function isClickable(el) {
    if (!el || el.offsetHeight === 0 || el.offsetWidth === 0) return false;
    if (el.disabled) return false;
    if (el.classList.contains('disabled')) return false;
    if (el.getAttribute('aria-disabled') === 'true') return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') return false;
    return true;
  }

  function matchesNext(el) {
    const text = (el.innerText || el.textContent || '').trim().toLowerCase();
    const ariaLabel = (el.getAttribute('aria-label') || '').toLowerCase();
    const title = (el.getAttribute('title') || '').toLowerCase();
    const className = (el.className || '').toLowerCase();

    // Text match
    if (NEXT_PATTERNS_EXACT.test(text) || NEXT_PATTERNS_CONTAINS.test(text)) return true;
    // Aria match
    if (NEXT_PATTERNS_EXACT.test(ariaLabel) || NEXT_PATTERNS_CONTAINS.test(ariaLabel)) return true;
    // Title match
    if (NEXT_PATTERNS_EXACT.test(title)) return true;
    // Class match
    if (/\bnext\b/.test(className) || /\bpag[ie].*next\b/.test(className)) return true;
    // Icon-only buttons: check for SVG/icon with class containing "next" or "right"/"forward"
    if (text === '' && el.querySelector('svg, i, span[class*="icon"]')) {
      if (/next|right|forward|chevron.*right/i.test(el.innerHTML)) return true;
    }

    return false;
  }

  function matchesLoadMore(el) {
    const text = (el.innerText || el.textContent || '').trim().toLowerCase();
    const ariaLabel = (el.getAttribute('aria-label') || '').toLowerCase();
    const className = (el.className || '').toLowerCase();

    if (LOAD_MORE_PATTERNS.test(text) || LOAD_MORE_CONTAINS.test(text)) return true;
    if (LOAD_MORE_PATTERNS.test(ariaLabel) || LOAD_MORE_CONTAINS.test(ariaLabel)) return true;
    if (/load[\s_-]*more|show[\s_-]*more/i.test(className)) return true;
    return false;
  }

  function findPaginationControls(tableEl) {
    const result = {
      type: null,
      nextButton: null,
      loadMoreButton: null,
      score: { pagination: 0, infiniteScroll: 0, loadMore: 0 },
    };

    // Expand search area outward from table
    const searchAreas = [];
    let parent = tableEl.parentElement;
    for (let i = 0; i < 6 && parent && parent !== document.documentElement; i++) {
      searchAreas.push(parent);
      parent = parent.parentElement;
    }
    searchAreas.push(document.body);

    // --- 1) Next button ---
    for (const area of searchAreas) {
      if (result.nextButton) break;

      const clickables = area.querySelectorAll('a, button, [role="button"], [role="link"], li > a, span[onclick], div[onclick]');
      for (const el of clickables) {
        if (!isClickable(el)) continue;
        if (matchesNext(el)) {
          result.nextButton = el;
          result.score.pagination += 10;
          break;
        }
      }
    }

    // --- 2) Pagination nav with numbered links ---
    for (const area of searchAreas) {
      const paginationContainers = area.querySelectorAll(
        'nav, [class*="paginat"], [class*="pager"], [id*="paginat"], [role="navigation"], ul[class*="page"], ol[class*="page"]'
      );
      if (paginationContainers.length > 0) {
        result.score.pagination += 5;
        // If we didn't find a next button yet, try inside pagination container
        if (!result.nextButton) {
          for (const container of paginationContainers) {
            // Find current/active page
            const activePage = container.querySelector('.active, [aria-current="page"], .current, .selected');
            if (activePage) {
              // Next sibling link
              let sibling = activePage.nextElementSibling;
              // Sometimes active is inside an <li>, so check parent
              if (!sibling && activePage.parentElement) {
                const parentLi = activePage.closest('li');
                if (parentLi && parentLi.nextElementSibling) {
                  sibling = parentLi.nextElementSibling.querySelector('a, button');
                }
              }
              if (sibling && isClickable(sibling)) {
                result.nextButton = sibling;
                result.score.pagination += 5;
                break;
              }
            }
          }
        }
        break;
      }
    }

    // --- 3) "Load More" button ---
    for (const area of searchAreas) {
      if (result.loadMoreButton) break;
      const clickables = area.querySelectorAll('a, button, [role="button"], div[onclick], span[onclick]');
      for (const el of clickables) {
        if (!isClickable(el)) continue;
        if (matchesLoadMore(el)) {
          result.loadMoreButton = el;
          result.score.loadMore += 10;
          break;
        }
      }
    }

    // --- 4) Infinite scroll indicators ---
    // 4a) Check for scrollable container
    const scrollContainer = findScrollContainer(tableEl);
    if (scrollContainer && scrollContainer !== window) {
      const style = window.getComputedStyle(scrollContainer);
      if (style.overflowY === 'auto' || style.overflowY === 'scroll') {
        if (scrollContainer.scrollHeight > scrollContainer.clientHeight + 100) {
          result.score.infiniteScroll += 5;
        }
      }
    }

    // 4b) Window-level scroll (most common for infinite scroll pages)
    if (document.documentElement.scrollHeight > window.innerHeight + 500) {
      result.score.infiniteScroll += 2;
    }

    // 4c) Sentinel / loading / spinner elements near or after the table
    const sentinels = document.querySelectorAll(
      '[class*="loading"], [class*="spinner"], [class*="sentinel"], [class*="load-more"], [class*="infinite"], [class*="skeleton"], [class*="placeholder"], [data-testid*="loading"]'
    );
    for (const s of sentinels) {
      // Only count if the sentinel is below the table
      const sRect = s.getBoundingClientRect();
      const tRect = tableEl.getBoundingClientRect();
      if (sRect.top >= tRect.bottom - 50) {
        result.score.infiniteScroll += 4;
        break;
      }
    }

    // 4d) Check if any IntersectionObserver is active (heuristic)
    // Can't directly detect, but check for data-infinite, data-observer etc
    const infiniteMarkers = document.querySelectorAll('[data-infinite], [data-observer], [data-lazy], [data-scroll-load]');
    if (infiniteMarkers.length > 0) {
      result.score.infiniteScroll += 3;
    }

    // --- Determine type ---
    const scores = [
      { type: 'pagination', score: result.score.pagination, need: result.nextButton },
      { type: 'load-more', score: result.score.loadMore, need: result.loadMoreButton },
      { type: 'infinite-scroll', score: result.score.infiniteScroll, need: true },
    ].filter(s => s.need);

    scores.sort((a, b) => b.score - a.score);

    if (scores.length > 0 && scores[0].score > 0) {
      result.type = scores[0].type;
    }

    return result;
  }

  // ============================================================
  //  SCROLL CONTAINER DETECTION
  // ============================================================

  function findScrollContainer(el) {
    let current = el.parentElement;
    while (current && current !== document.body && current !== document.documentElement) {
      const style = window.getComputedStyle(current);
      if ((style.overflowY === 'auto' || style.overflowY === 'scroll') &&
          current.scrollHeight > current.clientHeight + 50) {
        return current;
      }
      current = current.parentElement;
    }
    return window;
  }

  // ============================================================
  //  ROW EXTRACTION
  // ============================================================

  function extractCurrentRows(tableEl, skipHeaders) {
    const rows = [];

    if (tableEl.tagName === 'TABLE') {
      const trs = tableEl.querySelectorAll('tr');
      const startIdx = skipHeaders ? 1 : 0;
      for (let i = startIdx; i < trs.length; i++) {
        const cells = [];
        trs[i].querySelectorAll('td, th').forEach(cell => {
          cells.push(window.__tcExtractor.extractCell(cell));
        });
        if (cells.length > 0) {
          rows.push({ cells, hash: hashRow(cells) });
        }
      }
    } else {
      // Div-based table
      const children = Array.from(tableEl.children).filter(c =>
        c.offsetHeight > 0 && window.getComputedStyle(c).display !== 'none'
      );
      const startIdx = skipHeaders ? 1 : 0;
      for (let i = startIdx; i < children.length; i++) {
        const cells = [];
        if (children[i].children.length > 0) {
          Array.from(children[i].children).forEach(cell => {
            cells.push(window.__tcExtractor.extractCell(cell));
          });
        } else {
          cells.push(window.__tcExtractor.extractCell(children[i]));
        }
        if (cells.length > 0) {
          rows.push({ cells, hash: hashRow(cells) });
        }
      }
    }
    return rows;
  }

  function addNewRows(newRows) {
    let addedCount = 0;
    for (const row of newRows) {
      if (!seenHashes.has(row.hash)) {
        seenHashes.add(row.hash);
        accumulatedRows.push(row);
        addedCount++;
      }
    }
    return addedCount;
  }

  // ============================================================
  //  RE-FIND TABLE after DOM changes
  // ============================================================

  function refindTable(originalTable) {
    // If original element is still in DOM and visible, return it
    if (document.body.contains(originalTable.element) && originalTable.element.offsetHeight > 0) {
      return originalTable.element;
    }

    // Table was replaced - try to find the new one
    // Strategy 1: Same parent, same position
    if (originalTable.element.parentElement && document.body.contains(originalTable.element.parentElement)) {
      const newTable = originalTable.element.parentElement.querySelector('table');
      if (newTable && newTable.offsetHeight > 0) return newTable;
    }

    // Strategy 2: Query all tables and match by column count / header similarity
    const allTables = document.querySelectorAll('table');
    for (const t of allTables) {
      if (t.offsetHeight === 0) continue;
      const firstRow = t.querySelector('tr');
      if (!firstRow) continue;
      const cols = firstRow.querySelectorAll('td, th').length;
      if (cols === originalTable.colCount) {
        return t;
      }
    }

    // Strategy 3: Just return the first visible table
    for (const t of allTables) {
      if (t.offsetHeight > 0 && t.querySelectorAll('tr').length > 1) {
        return t;
      }
    }

    return null;
  }

  // ============================================================
  //  WAIT FOR CONTENT CHANGE (robust)
  // ============================================================

  function waitForContentChange(watchEl, timeout = 15000) {
    return new Promise(resolve => {
      let resolved = false;

      // Snapshot of current state
      const startRowCount = watchEl.querySelectorAll ? watchEl.querySelectorAll('tr, [role="row"]').length : 0;
      const startText = (watchEl.innerText || '').substring(0, 200);

      const done = () => {
        if (resolved) return;
        resolved = true;
        observer.disconnect();
        clearTimeout(timer);
        // Extra settle time
        setTimeout(resolve, 600);
      };

      // Watch for mutations in the table AND its parent (table replacement case)
      const watchTarget = watchEl.parentElement || watchEl;
      const observer = new MutationObserver((mutations) => {
        // Check if content actually changed
        const currentRowCount = watchEl.querySelectorAll ? watchEl.querySelectorAll('tr, [role="row"]').length : 0;
        const currentText = (watchEl.innerText || '').substring(0, 200);

        if (currentRowCount !== startRowCount || currentText !== startText) {
          done();
          return;
        }

        // Check if the watched element was replaced (childList on parent)
        for (const m of mutations) {
          if (m.type === 'childList' && (m.addedNodes.length > 0 || m.removedNodes.length > 0)) {
            // Check if our watched element was removed
            for (const removed of m.removedNodes) {
              if (removed === watchEl || (removed.contains && removed.contains(watchEl))) {
                done();
                return;
              }
            }
            // Check if new tables were added
            for (const added of m.addedNodes) {
              if (added.nodeType === 1 && (added.tagName === 'TABLE' || added.querySelector?.('table'))) {
                done();
                return;
              }
            }
          }
        }
      });

      observer.observe(watchTarget, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: false,
      });

      // Also watch document.body for full page content swaps (SPA)
      const bodyObserver = new MutationObserver(() => {
        if (!document.body.contains(watchEl)) {
          bodyObserver.disconnect();
          done();
        }
      });
      bodyObserver.observe(document.body, { childList: true, subtree: false });

      const timer = setTimeout(() => {
        bodyObserver.disconnect();
        done();
      }, timeout);
    });
  }

  // ============================================================
  //  EXECUTE: BUTTON-BASED PAGINATION
  // ============================================================

  async function executePagination(table, nextButton, options = {}) {
    const { maxPages = 100, delay = 1000 } = options;
    const hasHeaders = table.hasHeaders;

    accumulatedRows = [];
    seenHashes.clear();

    let currentTableEl = table.element;

    // Collect current page rows
    const currentRows = extractCurrentRows(currentTableEl, hasHeaders);
    addNewRows(currentRows);

    sendProgress({ pagesLoaded: 1, rowsCollected: accumulatedRows.length, status: 'Collecting page 1...' });

    let consecutiveEmptyPages = 0;

    for (let page = 2; page <= maxPages; page++) {
      if (shouldStop) break;

      // Re-find the Next button (DOM may have changed)
      let currentNext = nextButton;
      if (!document.body.contains(currentNext) || !isClickable(currentNext)) {
        // Try to find new Next button
        const controls = findPaginationControls(currentTableEl);
        if (!controls.nextButton) {
          // Maybe pagination ended
          sendProgress({ status: `Page ${page - 1}: Next button disappeared, stopping.` });
          break;
        }
        currentNext = controls.nextButton;
      }

      // Check if Next is disabled / at last page
      if (!isClickable(currentNext)) {
        sendProgress({ status: `Page ${page - 1}: Next button disabled, stopping.` });
        break;
      }

      sendProgress({ pagesLoaded: page - 1, rowsCollected: accumulatedRows.length, status: `Clicking next (page ${page})...` });

      // Click and wait
      currentNext.scrollIntoView({ behavior: 'instant', block: 'center' });
      await sleep(100);
      currentNext.click();

      // Also dispatch synthetic events in case .click() isn't enough
      currentNext.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      currentNext.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));

      // Wait for content change
      await waitForContentChange(currentTableEl);
      await sleep(delay);

      // Re-find table element (might have been replaced in DOM)
      const newTableEl = refindTable(table);
      if (!newTableEl) {
        sendProgress({ status: `Page ${page}: Table lost after navigation, stopping.` });
        break;
      }
      currentTableEl = newTableEl;
      table.element = newTableEl; // Update reference

      // Extract new rows
      const newRows = extractCurrentRows(currentTableEl, hasHeaders);
      const addedCount = addNewRows(newRows);

      sendProgress({
        pagesLoaded: page,
        rowsCollected: accumulatedRows.length,
        newRows: addedCount,
        status: `Page ${page}: +${addedCount} new rows (total: ${accumulatedRows.length})`,
      });

      if (addedCount === 0) {
        consecutiveEmptyPages++;
        if (consecutiveEmptyPages >= 2) {
          sendProgress({ status: 'No new rows for 2 pages, stopping.' });
          break;
        }
      } else {
        consecutiveEmptyPages = 0;
      }
    }

    return accumulatedRows;
  }

  // ============================================================
  //  EXECUTE: LOAD MORE BUTTON
  // ============================================================

  async function executeLoadMore(table, loadMoreButton, options = {}) {
    const { maxPages = 100, delay = 1500 } = options;
    const hasHeaders = table.hasHeaders;
    let currentTableEl = table.element;

    accumulatedRows = [];
    seenHashes.clear();

    // Collect current rows
    const currentRows = extractCurrentRows(currentTableEl, hasHeaders);
    addNewRows(currentRows);

    sendProgress({ rowsCollected: accumulatedRows.length, status: 'Initial rows collected.' });

    let consecutiveEmpty = 0;

    for (let click = 1; click <= maxPages; click++) {
      if (shouldStop) break;

      // Re-find Load More button
      let currentBtn = loadMoreButton;
      if (!document.body.contains(currentBtn) || !isClickable(currentBtn)) {
        const controls = findPaginationControls(currentTableEl);
        if (!controls.loadMoreButton) {
          sendProgress({ status: 'Load More button disappeared, done.' });
          break;
        }
        currentBtn = controls.loadMoreButton;
      }

      if (!isClickable(currentBtn)) break;

      sendProgress({ status: `Clicking "Load More" (#${click})...`, rowsCollected: accumulatedRows.length });

      // Scroll to button and click
      currentBtn.scrollIntoView({ behavior: 'instant', block: 'center' });
      await sleep(200);
      currentBtn.click();

      // Wait for new content
      await waitForContentChange(currentTableEl);
      await sleep(delay);

      // Re-find table
      const newTableEl = refindTable(table);
      if (newTableEl) {
        currentTableEl = newTableEl;
        table.element = newTableEl;
      }

      // Extract all rows (load more appends, so re-extract entire table)
      const allRows = extractCurrentRows(currentTableEl, hasHeaders);
      const prevCount = accumulatedRows.length;

      // Reset and rebuild with dedup
      accumulatedRows = [];
      seenHashes.clear();
      addNewRows(allRows);

      const addedCount = accumulatedRows.length - prevCount;

      sendProgress({
        loadMoreClicks: click,
        rowsCollected: accumulatedRows.length,
        newRows: addedCount > 0 ? addedCount : 0,
        status: `Load More #${click}: total ${accumulatedRows.length} rows`,
      });

      if (addedCount <= 0) {
        consecutiveEmpty++;
        if (consecutiveEmpty >= 2) {
          sendProgress({ status: 'No new rows after 2 clicks, done.' });
          break;
        }
      } else {
        consecutiveEmpty = 0;
      }
    }

    return accumulatedRows;
  }

  // ============================================================
  //  EXECUTE: INFINITE SCROLL
  // ============================================================

  async function executeInfiniteScroll(table, options = {}) {
    const { delay = 2000, maxScrollAttempts = 200 } = options;
    const hasHeaders = table.hasHeaders;
    let currentTableEl = table.element;
    const scrollContainer = findScrollContainer(currentTableEl);

    accumulatedRows = [];
    seenHashes.clear();

    let previousRowCount = 0;
    let stableCount = 0;

    for (let attempt = 0; attempt < maxScrollAttempts; attempt++) {
      if (shouldStop) break;

      // Multiple scroll strategies
      // 1) Scroll the container
      if (scrollContainer === window) {
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
      } else {
        scrollContainer.scrollTo({ top: scrollContainer.scrollHeight, behavior: 'instant' });
      }

      // 2) Also try scrolling the table's last row into view
      const allRows = currentTableEl.querySelectorAll('tr, [role="row"]');
      if (allRows.length > 0) {
        const lastRow = allRows[allRows.length - 1];
        try { lastRow.scrollIntoView({ behavior: 'instant', block: 'end' }); } catch (e) {}
      }

      // 3) Try triggering scroll event manually (some sites listen for it)
      const scrollTarget = scrollContainer === window ? document : scrollContainer;
      scrollTarget.dispatchEvent(new Event('scroll', { bubbles: true }));

      // 4) Look for and scroll to sentinel elements
      const sentinels = document.querySelectorAll(
        '[class*="sentinel"], [class*="infinite"], [class*="load-trigger"], [data-infinite], [data-scroll-load]'
      );
      for (const s of sentinels) {
        try { s.scrollIntoView({ behavior: 'instant' }); } catch (e) {}
      }

      await sleep(delay);

      // Re-check table
      const newTableEl = refindTable(table);
      if (newTableEl) {
        currentTableEl = newTableEl;
        table.element = newTableEl;
      }

      const currentRowCount = currentTableEl.querySelectorAll('tr, [role="row"]').length ||
                              currentTableEl.children.length;

      sendProgress({
        scrollAttempts: attempt + 1,
        rowsLoaded: currentRowCount - (hasHeaders ? 1 : 0),
        status: `Scroll #${attempt + 1}: ${currentRowCount} rows in DOM`,
      });

      if (currentRowCount === previousRowCount) {
        stableCount++;
        if (stableCount >= 3) {
          sendProgress({ status: `No new rows after ${stableCount} scrolls, done.` });
          break;
        }
      } else {
        stableCount = 0;
        previousRowCount = currentRowCount;
      }

      // Also check for an explicit "end of results" message
      const endMessages = document.querySelectorAll(
        '[class*="no-more"], [class*="end-of"], [class*="all-loaded"], [class*="no-result"]'
      );
      for (const em of endMessages) {
        if (em.offsetHeight > 0) {
          sendProgress({ status: 'End of results detected.' });
          stableCount = 999; // force break
          break;
        }
      }
      if (stableCount >= 999) break;
    }

    // Extract all rows
    const allRows = extractCurrentRows(currentTableEl, hasHeaders);
    addNewRows(allRows);

    // Scroll back to top
    if (scrollContainer === window) {
      window.scrollTo({ top: 0, behavior: 'instant' });
    } else {
      scrollContainer.scrollTo({ top: 0, behavior: 'instant' });
    }

    return accumulatedRows;
  }

  // ============================================================
  //  MAIN ENTRY POINT
  // ============================================================

  async function startAutoPaging(tableId, options = {}) {
    if (isRunning) return;

    const table = window.__tcDetector.getTableById(tableId);
    if (!table) {
      chrome.runtime.sendMessage({ type: MSG.AUTOPAGING_ERROR, error: 'Table not found' }).catch(() => {});
      return;
    }

    isRunning = true;
    shouldStop = false;
    accumulatedRows = [];
    seenHashes.clear();

    try {
      // If user forced a type, use that
      const forceType = options.forceType || null;

      let controls;
      if (forceType) {
        controls = { type: forceType };
        if (forceType === 'pagination') {
          const c = findPaginationControls(table.element);
          controls.nextButton = c.nextButton;
        } else if (forceType === 'load-more') {
          const c = findPaginationControls(table.element);
          controls.loadMoreButton = c.loadMoreButton;
        }
      } else {
        controls = findPaginationControls(table.element);
      }

      sendProgress({ status: `Detected: ${controls.type || 'none'}`, type: controls.type });

      let rows;

      if (controls.type === 'pagination' && controls.nextButton) {
        rows = await executePagination(table, controls.nextButton, options);
      } else if (controls.type === 'load-more' && controls.loadMoreButton) {
        rows = await executeLoadMore(table, controls.loadMoreButton, options);
      } else if (controls.type === 'infinite-scroll') {
        rows = await executeInfiniteScroll(table, options);
      } else {
        // Fallback: try infinite scroll anyway (some pages don't have obvious indicators)
        sendProgress({ status: 'No controls found, trying scroll...' });
        rows = await executeInfiniteScroll(table, { ...options, maxScrollAttempts: 10, delay: 2000 });

        if (rows.length <= (table.rowCount || 0)) {
          chrome.runtime.sendMessage({
            type: MSG.AUTOPAGING_ERROR,
            error: 'No pagination, load-more button, or infinite scroll detected. Try right-clicking to manually capture.',
          }).catch(() => {});
          isRunning = false;
          return;
        }
      }

      // Build result
      const result = {
        tableId: tableId,
        headers: table.headers,
        rows: rows.map((row, idx) => ({
          index: idx,
          cells: row.cells,
        })),
        metadata: {
          sourceUrl: window.location.href,
          pageTitle: document.title,
          capturedAt: new Date().toISOString(),
          totalRows: rows.length,
          type: table.type,
          autoPaged: true,
          pagingType: controls.type,
        },
      };

      chrome.runtime.sendMessage({
        type: MSG.AUTOPAGING_COMPLETE,
        data: result,
      }).catch(() => {});

    } catch (err) {
      chrome.runtime.sendMessage({
        type: MSG.AUTOPAGING_ERROR,
        error: err.message || 'Unknown error during auto-paging',
      }).catch(() => {});
    } finally {
      isRunning = false;
      shouldStop = false;
    }
  }

  // ============================================================
  //  MESSAGE LISTENERS
  // ============================================================

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === MSG.DETECT_PAGINATION) {
      const table = window.__tcDetector.getTableById(message.tableId);
      if (!table) {
        sendResponse({ type: null, error: 'Table not found' });
        return true;
      }
      const result = findPaginationControls(table.element);
      sendResponse({
        type: result.type,
        score: result.score,
        hasNextButton: !!result.nextButton,
        hasLoadMore: !!result.loadMoreButton,
      });
      return true;
    }

    if (message.type === MSG.START_AUTOPAGING) {
      startAutoPaging(message.tableId, message.options || {});
      sendResponse({ started: true });
      return true;
    }

    if (message.type === MSG.STOP_AUTOPAGING) {
      shouldStop = true;
      sendResponse({ stopped: true });
      return true;
    }
  });

  window.__tcAutopager = {
    findPaginationControls,
    startAutoPaging,
    stop: () => { shouldStop = true; },
    isRunning: () => isRunning,
    getAccumulatedRows: () => accumulatedRows,
  };
})();
