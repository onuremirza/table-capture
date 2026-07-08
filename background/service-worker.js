// Table Capture - Background Service Worker
importScripts(
  '../lib/xlsx.full.min.js',
  '../utils/url-normalize.js',
  './persistence.js',
  './memory.js',
  './resume.js',
  './job-queue.js',
  './tab-pool.js',
  './scheduler.js',
  './source-rescanner.js',
  './notifier.js',
  './crawl-job.js'
);

// ========================================================================
//  ZIP POST-PROCESSOR — injects formal Excel Tables and freeze panes into
//  the XLSX produced by SheetJS (community build doesn't write these).
// ========================================================================

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

const TEXT_ENC = new TextEncoder();
const TEXT_DEC = new TextDecoder('utf-8');

// Parse a ZIP into {name -> {raw: compressed bytes, method: 0|8, size: uncompressed}}
// For files we need to read as text we decompress on demand.
function parseZip(bytes) {
  // Find end-of-central-directory record (search last 64KB for 0x06054b50)
  const EOCD_SIG = 0x06054b50;
  const LFH_SIG = 0x04034b50;
  const CFH_SIG = 0x02014b50;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP: no EOCD');

  const cdOffset = view.getUint32(eocd + 16, true);
  const cdEntries = view.getUint16(eocd + 10, true);

  const entries = new Map();
  const order = [];
  let p = cdOffset;
  for (let i = 0; i < cdEntries; i++) {
    if (view.getUint32(p, true) !== CFH_SIG) throw new Error('ZIP: bad CFH');
    const method = view.getUint16(p + 10, true);
    const crc = view.getUint32(p + 16, true);
    const compSize = view.getUint32(p + 20, true);
    const uncompSize = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const lhOffset = view.getUint32(p + 42, true);
    const name = TEXT_DEC.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;

    // Read local file header to find actual data offset
    if (view.getUint32(lhOffset, true) !== LFH_SIG) throw new Error('ZIP: bad LFH');
    const lhNameLen = view.getUint16(lhOffset + 26, true);
    const lhExtraLen = view.getUint16(lhOffset + 28, true);
    const dataStart = lhOffset + 30 + lhNameLen + lhExtraLen;
    const raw = bytes.subarray(dataStart, dataStart + compSize);

    entries.set(name, { raw, method, crc, compSize, uncompSize });
    order.push(name);
  }
  return { entries, order };
}

async function inflateRaw(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const s = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(s).arrayBuffer());
}
async function deflateRaw(bytes) {
  const cs = new CompressionStream('deflate-raw');
  const s = new Blob([bytes]).stream().pipeThrough(cs);
  return new Uint8Array(await new Response(s).arrayBuffer());
}

async function readEntryText(entry) {
  const raw = entry.raw;
  const data = entry.method === 0 ? raw : await inflateRaw(raw);
  return TEXT_DEC.decode(data);
}

// Build a ZIP from [{name, data: Uint8Array, method: 0|8}]
async function buildZip(files) {
  const parts = [];
  const central = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = TEXT_ENC.encode(f.name);
    const uncompSize = f.data.length;
    const crc = crc32(f.data);
    const comp = f.method === 0 ? f.data : await deflateRaw(f.data);
    const compSize = comp.length;

    // Local file header
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);           // version
    lv.setUint16(6, 0, true);            // flags
    lv.setUint16(8, f.method, true);     // method
    lv.setUint16(10, 0, true);           // time
    lv.setUint16(12, 0, true);           // date
    lv.setUint32(14, crc, true);
    lv.setUint32(18, compSize, true);
    lv.setUint32(22, uncompSize, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);           // extra len
    lfh.set(nameBytes, 30);

    parts.push(lfh, comp);

    // Central directory header
    const cfh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cfh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);           // version made by
    cv.setUint16(6, 20, true);           // version needed
    cv.setUint16(8, 0, true);            // flags
    cv.setUint16(10, f.method, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, compSize, true);
    cv.setUint32(24, uncompSize, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);           // external attrs
    cv.setUint32(42, offset, true);
    cfh.set(nameBytes, 46);
    central.push(cfh);

    offset += lfh.length + comp.length;
  }

  const cdStart = offset;
  let cdSize = 0;
  for (const c of central) cdSize += c.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, central.length, true);
  ev.setUint16(10, central.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdStart, true);

  let total = offset + cdSize + 22;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) { out.set(p, pos); pos += p.length; }
  for (const c of central) { out.set(c, pos); pos += c.length; }
  out.set(eocd, pos);
  return out;
}

// Inject formal Excel Tables (ListObjects) + freeze panes into an XLSX produced
// by SheetJS. `tablesBySheet` maps SheetJS sheet XML filename to table definitions.
async function injectExcelTables(xlsxBytes, tableDefs) {
  const { entries, order } = parseZip(xlsxBytes);

  // Map worksheet XML file -> its table definition. Skip empty sheets (null def).
  const sheetsWithTables = new Map();
  let nextTableId = 1;
  tableDefs.forEach((def, i) => {
    if (!def) return;
    sheetsWithTables.set(`xl/worksheets/sheet${i + 1}.xml`, { ...def, tableId: nextTableId++ });
  });
  if (sheetsWithTables.size === 0) return xlsxBytes;

  // Modify existing XMLs and queue new ones
  const newFiles = [];
  const modified = new Map();

  for (const [sheetPath, def] of sheetsWithTables.entries()) {
    if (!entries.has(sheetPath)) continue;
    let sheetXml = await readEntryText(entries.get(sheetPath));

    // Inject sheetViews with frozen header if not present.
    // OOXML requires sheetViews after <dimension/> and before <sheetFormatPr>/<cols>/<sheetData>.
    if (!/<sheetViews/.test(sheetXml)) {
      const view = `<sheetViews><sheetView tabSelected="1" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`;
      if (/<dimension\s[^/]*\/>/.test(sheetXml)) {
        sheetXml = sheetXml.replace(/(<dimension\s[^/]*\/>)/, `$1${view}`);
      } else if (/<sheetFormatPr/.test(sheetXml)) {
        sheetXml = sheetXml.replace(/(<sheetFormatPr)/, `${view}$1`);
      } else if (/<cols>/.test(sheetXml)) {
        sheetXml = sheetXml.replace(/(<cols>)/, `${view}$1`);
      } else if (/<sheetData/.test(sheetXml)) {
        sheetXml = sheetXml.replace(/(<sheetData)/, `${view}$1`);
      } else {
        sheetXml = sheetXml.replace(/(<worksheet[^>]*>)/, `$1${view}`);
      }
    }

    // Add <tableParts> referencing the table
    const tableParts = `<tableParts count="1"><tablePart r:id="rId1"/></tableParts>`;
    sheetXml = sheetXml.replace(/<\/worksheet>/, `${tableParts}</worksheet>`);
    modified.set(sheetPath, TEXT_ENC.encode(sheetXml));

    // table{N}.xml
    const cols = def.headers.map((h, i) =>
      `<tableColumn id="${i + 1}" name="${escapeXmlAttr(h)}"/>`
    ).join('');
    const tableXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="${def.tableId}" name="TableData${def.tableId}" displayName="TableData${def.tableId}" ref="${def.ref}" totalsRowShown="0">
<autoFilter ref="${def.ref}"/>
<tableColumns count="${def.headers.length}">${cols}</tableColumns>
<tableStyleInfo name="TableStyleMedium2" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/>
</table>`;
    newFiles.push({ name: `xl/tables/table${def.tableId}.xml`, data: TEXT_ENC.encode(tableXml), method: 8 });

    // Sheet rels file name must match the sheet (e.g. sheet2.xml -> sheet2.xml.rels)
    const sheetNumMatch = sheetPath.match(/sheet(\d+)\.xml$/);
    const sheetNum = sheetNumMatch ? sheetNumMatch[1] : def.tableId;
    const relsPath = `xl/worksheets/_rels/sheet${sheetNum}.xml.rels`;
    const tableRelXml = `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table${def.tableId}.xml"/>`;

    if (entries.has(relsPath)) {
      // Merge into existing rels — append the table relationship, ensuring unique rId
      let existing = await readEntryText(entries.get(relsPath));
      const idCount = (existing.match(/Id="rId\d+"/g) || []).length;
      const newId = `rId${idCount + 1}`;
      const mergedRel = tableRelXml.replace('rId1', newId);
      existing = existing.replace(/<\/Relationships>/, `${mergedRel}</Relationships>`);
      modified.set(relsPath, TEXT_ENC.encode(existing));
      // Patch the <tableParts> we inserted earlier to use the new rId
      const patched = TEXT_DEC.decode(modified.get(sheetPath))
        .replace('<tablePart r:id="rId1"/>', `<tablePart r:id="${newId}"/>`);
      modified.set(sheetPath, TEXT_ENC.encode(patched));
    } else {
      const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${tableRelXml}
</Relationships>`;
      newFiles.push({ name: relsPath, data: TEXT_ENC.encode(relsXml), method: 8 });
    }
  }

  // Update [Content_Types].xml to register the added table parts
  if (entries.has('[Content_Types].xml') && newFiles.length > 0) {
    let ct = await readEntryText(entries.get('[Content_Types].xml'));
    const overrides = [...sheetsWithTables.values()].map(def =>
      `<Override PartName="/xl/tables/table${def.tableId}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"/>`
    ).join('');
    if (!ct.includes('spreadsheetml.table+xml')) {
      ct = ct.replace(/<\/Types>/, `${overrides}</Types>`);
    }
    modified.set('[Content_Types].xml', TEXT_ENC.encode(ct));
  }

  // Reassemble: existing entries (preserving compression), modified ones replace, new ones appended.
  const out = [];
  for (const name of order) {
    if (modified.has(name)) {
      out.push({ name, data: modified.get(name), method: 8 });
    } else {
      const e = entries.get(name);
      // Keep original compressed bytes — but buildZip takes uncompressed. Decompress then recompress.
      const data = e.method === 0 ? e.raw : await inflateRaw(e.raw);
      out.push({ name, data, method: e.method === 0 ? 0 : 8 });
    }
  }
  for (const nf of newFiles) out.push(nf);

  return buildZip(out);
}

function escapeXmlAttr(s) {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function u8ToBase64(bytes) {
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(s);
}

// ========================================================================
//  EXTENSION ACTION BADGE
// ========================================================================
let _lastCompleteAt = 0;
const BADGE_CLEAR_ALARM = 'tc-badge-clear';

async function updateBadge() {
  try {
    const P = globalThis.__tcPersist;
    if (!P) return;
    const jobs = await P.listJobs();
    const running = jobs.filter(j => j.status === 'running');
    const paused = jobs.filter(j => j.status === 'paused' && j.pausedReason);

    if (paused.length > 0) {
      await chrome.action.setBadgeText({ text: '!' });
      await chrome.action.setBadgeBackgroundColor({ color: '#ea4335' });
      return;
    }
    if (running.length > 0) {
      await chrome.action.setBadgeText({ text: String(running.length) });
      await chrome.action.setBadgeBackgroundColor({ color: '#1a73e8' });
      return;
    }
    if (_lastCompleteAt && (Date.now() - _lastCompleteAt) < 5 * 60 * 1000) {
      await chrome.action.setBadgeText({ text: '✓' });
      await chrome.action.setBadgeBackgroundColor({ color: '#34a853' });
      chrome.alarms.create(BADGE_CLEAR_ALARM, { when: _lastCompleteAt + 5 * 60 * 1000 });
      return;
    }
    await chrome.action.setBadgeText({ text: '' });
  } catch (e) {
    // Action may be unavailable while SW starting; ignore
  }
}

function markJobCompleted() {
  _lastCompleteAt = Date.now();
  updateBadge().catch(() => {});
}

globalThis.__tcBadge = { updateBadge, markJobCompleted };

// Handle badge clear alarm
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === BADGE_CLEAR_ALARM) {
    if (Date.now() - _lastCompleteAt >= 5 * 60 * 1000) {
      chrome.action.setBadgeText({ text: '' }).catch(() => {});
    }
  }
});

// Context menu setup
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: 'tc-capture-table',
    title: 'Capture as Table',
    contexts: ['all'],
  });
  // Side panel is the primary UI — action click opens it directly.
  if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
});

// Ensure panel-on-click persists across SW restarts (not just install).
if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
}

// Context menu click handler
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'tc-capture-table' && tab && typeof tab.id === 'number' && tab.id >= 0) {
    chrome.tabs.sendMessage(tab.id, { type: 'MANUAL_SELECT' }).catch(() => {});
  }
});

// Message handler
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  switch (message.type) {
    // HI-4: await the export and report the real outcome. Handlers keep the
    // message channel open (return true) and reply {success,error}. Callers that
    // ignore the reply are unaffected.
    case 'EXPORT_XLSX':
      (async () => {
        try { await exportXLSX(message.data, message.filename); sendResponse({ success: true }); }
        catch (e) { sendResponse({ success: false, error: (e && e.message) || String(e) }); }
      })();
      return true;

    case 'EXPORT_CSV':
      (async () => {
        try { await exportCSV(message.data, message.filename); sendResponse({ success: true }); }
        catch (e) { sendResponse({ success: false, error: (e && e.message) || String(e) }); }
      })();
      return true;

    case 'EXPORT_JSON':
      (async () => {
        try { await exportJSON(message.data, message.filename); sendResponse({ success: true }); }
        catch (e) { sendResponse({ success: false, error: (e && e.message) || String(e) }); }
      })();
      return true;

    case 'EXPORT_MARKDOWN':
      (async () => {
        try { await exportMarkdown(message.data, message.filename); sendResponse({ success: true }); }
        catch (e) { sendResponse({ success: false, error: (e && e.message) || String(e) }); }
      })();
      return true;

    case 'EXPORT_HTML':
      (async () => {
        try { await exportHTML(message.data, message.filename); sendResponse({ success: true }); }
        catch (e) { sendResponse({ success: false, error: (e && e.message) || String(e) }); }
      })();
      return true;

    case 'EXPORT_BATCH':
      (async () => {
        try { await exportBatch(message.tables, message.filename); sendResponse({ success: true }); }
        catch (e) { sendResponse({ success: false, error: (e && e.message) || String(e) }); }
      })();
      return true;

    case 'SCREENSHOT_TABLE':
      screenshotTable(message.rect, sender.tab.id, message.filename);
      sendResponse({ success: true });
      return true;

    // Forward messages between popup and content scripts
    case 'AUTOPAGING_PROGRESS':
    case 'AUTOPAGING_COMPLETE':
    case 'AUTOPAGING_ERROR':
    case 'ROW_SELECTION_CHANGED':
    case 'TABLES_LIST':
      // Forward to popup if it's open
      chrome.runtime.sendMessage(message).catch(() => {});
      return false;

    // ---- Drill-down crawl message handlers ----
    case 'DRILL_CREATE_JOB':
      (async () => {
        try { const job = await globalThis.__tcJob.createJob(message.config); sendResponse({ ok: true, job }); }
        catch (e) { sendResponse({ ok: false, error: e.message }); }
      })();
      return true;

    case 'DRILL_START_JOB':
      (async () => {
        try { const r = await globalThis.__tcJob.startJob(message.jobId); sendResponse(r); }
        catch (e) { sendResponse({ ok: false, error: e.message }); }
      })();
      return true;

    case 'DRILL_PAUSE_JOB':
      (async () => {
        try { const r = await globalThis.__tcJob.pauseJob(message.jobId); sendResponse(r); }
        catch (e) { sendResponse({ ok: false, error: e.message }); }
      })();
      return true;

    case 'DRILL_RESUME_JOB':
      (async () => {
        try { const r = await globalThis.__tcJob.resumeJob(message.jobId); sendResponse(r); }
        catch (e) { sendResponse({ ok: false, error: e.message }); }
      })();
      return true;

    case 'DRILL_DELETE_JOB':
      (async () => {
        try { const r = await globalThis.__tcJob.deleteJob(message.jobId); sendResponse(r); }
        catch (e) { sendResponse({ ok: false, error: e.message }); }
      })();
      return true;

    case 'DRILL_LIST_JOBS':
      (async () => {
        try { const jobs = await globalThis.__tcJob.listJobs(); sendResponse({ ok: true, jobs }); }
        catch (e) { sendResponse({ ok: false, error: e.message }); }
      })();
      return true;

    case 'DRILL_GET_JOB':
      (async () => {
        try {
          const job = await globalThis.__tcJob.getJob(message.jobId);
          const P = globalThis.__tcPersist;
          const rows = [];
          if (job) await P.forEachRow(message.jobId, (r) => { rows.push(r); });
          sendResponse({ ok: !!job, job, rows });
        } catch (e) { sendResponse({ ok: false, error: e.message }); }
      })();
      return true;

    case 'DRILL_EXPORT_JOB':
      (async () => {
        try {
          const merged = await globalThis.__tcJob.buildMergedTable(message.jobId);
          if (!merged) { sendResponse({ ok: false, error: 'no job' }); return; }
          merged.contentMode = 'plain';
          if (message.format === 'xlsx' || !message.format) {
            await exportXLSX(merged, message.filename);
          } else if (message.format === 'csv') {
            await exportCSV(merged, message.filename);
          } else if (message.format === 'json') {
            await exportJSON(merged, message.filename);
          } else if (message.format === 'markdown') {
            await exportMarkdown(merged, message.filename);
          } else if (message.format === 'html') {
            await exportHTML(merged, message.filename);
          }
          sendResponse({ ok: true });
        } catch (e) { sendResponse({ ok: false, error: e.message }); }
      })();
      return true;

    case 'DRILL_PICKER_START':
      (async () => {
        try {
          // SEC-H2: don't open a scraped link unless it's http(s) to an external host.
          const UrlN = globalThis.__tcUrlNormalize;
          if (!UrlN || !UrlN.isSafeCrawlUrl || !UrlN.isSafeCrawlUrl(message.firstRowLink)) {
            sendResponse({ ok: false, error: 'Unsafe or unsupported URL (only http/https to external hosts allowed)' });
            return;
          }
          const tab = await chrome.tabs.create({ url: message.firstRowLink, active: true });
          // Store the draft id so the content-script's saved fields can be matched back
          await chrome.storage.local.set({ [`drill:picker:${tab.id}`]: { jobDraftId: message.jobDraftId } });
          // Inject the picker invocation once tab is loaded
          const waitAndInvoke = async () => {
            const deadline = Date.now() + 30000;
            while (Date.now() < deadline) {
              try {
                const t = await chrome.tabs.get(tab.id);
                if (t.status === 'complete') break;
              } catch { return; }
              await new Promise(r => setTimeout(r, 300));
            }
            const isSingle = (message.jobDraftId || '').startsWith('SINGLE:');
            await chrome.scripting.executeScript({
              target: { tabId: tab.id },
              func: (jobDraftId, isSingle) => {
                if (!window.__tcSelector) return;
                if (isSingle && window.__tcSelector.openSingleFieldPicker) {
                  window.__tcSelector.openSingleFieldPicker((result) => {
                    // Wrap in fields array so popup handler can use the same plumbing
                    const fields = result ? [{ name: '_single', selector: result.selector, attribute: result.attribute }] : [];
                    chrome.runtime.sendMessage({ type: 'DRILL_FIELDS_SAVED', jobDraftId, fields });
                  });
                } else if (window.__tcSelector.openFieldsOnlyPicker) {
                  window.__tcSelector.openFieldsOnlyPicker((fields) => {
                    chrome.runtime.sendMessage({ type: 'DRILL_FIELDS_SAVED', jobDraftId, fields });
                  });
                }
              },
              args: [message.jobDraftId, isSingle],
            }).catch(() => {});
          };
          waitAndInvoke();
          sendResponse({ ok: true, tabId: tab.id });
        } catch (e) { sendResponse({ ok: false, error: e.message }); }
      })();
      return true;

    case 'DRILL_FIELDS_SAVED':
      (async () => {
        // Side panel persists across tab focus, so direct message delivery works.
        // No storage roundtrip needed.
        chrome.runtime.sendMessage(message).catch(() => {});
        if (sender.tab && sender.tab.id) {
          try { await chrome.tabs.remove(sender.tab.id); } catch {}
          try { await chrome.storage.local.remove(`drill:picker:${sender.tab.id}`); } catch {}
        }
        sendResponse({ ok: true });
      })();
      return true;

    // ---- Memory API handlers ----
    case 'MEMORY_GET_SITE_PREFS':
      (async () => {
        const prefs = await globalThis.__tcMemory.getSitePrefs(message.host);
        sendResponse({ ok: true, prefs });
      })();
      return true;

    case 'MEMORY_SET_SITE_PREFS':
      (async () => {
        await globalThis.__tcMemory.setSitePrefs(message.host, message.prefs || {});
        sendResponse({ ok: true });
      })();
      return true;

    case 'MEMORY_CLEAR_SITE_PREFS':
      (async () => {
        await globalThis.__tcMemory.clearSitePrefs(message.host);
        sendResponse({ ok: true });
      })();
      return true;

    case 'MEMORY_LIST_FIELD_SETS':
      (async () => {
        const sets = await globalThis.__tcMemory.getFieldSets(message.host);
        sendResponse({ ok: true, sets });
      })();
      return true;

    case 'MEMORY_SAVE_FIELD_SET':
      (async () => {
        const saved = await globalThis.__tcMemory.saveFieldSet(message.host, message.set || {});
        sendResponse({ ok: true, set: saved });
      })();
      return true;

    case 'MEMORY_DELETE_FIELD_SET':
      (async () => {
        await globalThis.__tcMemory.deleteFieldSet(message.host, message.setId);
        sendResponse({ ok: true });
      })();
      return true;

    case 'MEMORY_MATCH_FIELD_SET':
      (async () => {
        const match = await globalThis.__tcMemory.matchFieldSet(
          message.host, message.headerSignature, message.linkColHint
        );
        sendResponse({ ok: true, match });
      })();
      return true;

    case 'MEMORY_BUMP_FIELD_SET_USAGE':
      (async () => {
        await globalThis.__tcMemory.bumpFieldSetUsage(message.host, message.setId);
        sendResponse({ ok: true });
      })();
      return true;

    case 'MEMORY_GET_MANUAL_FOR_URL':
      (async () => {
        const tpl = await globalThis.__tcMemory.getManualTableForUrl(message.url);
        sendResponse({ ok: true, template: tpl });
      })();
      return true;

    case 'MEMORY_SAVE_MANUAL':
      (async () => {
        await globalThis.__tcMemory.saveManualTable(message.url, message.parseConfig || {});
        sendResponse({ ok: true });
      })();
      return true;

    case 'MEMORY_LIST_PRESETS':
      (async () => {
        const presets = await globalThis.__tcMemory.listPresets();
        sendResponse({ ok: true, presets });
      })();
      return true;

    case 'MEMORY_SAVE_PRESET':
      (async () => {
        await globalThis.__tcMemory.savePreset(message.name, message.payload || {});
        sendResponse({ ok: true });
      })();
      return true;

    case 'MEMORY_GET_PRESET':
      (async () => {
        const p = await globalThis.__tcMemory.getPreset(message.name);
        sendResponse({ ok: true, preset: p });
      })();
      return true;

    case 'MEMORY_DELETE_PRESET':
      (async () => {
        await globalThis.__tcMemory.deletePreset(message.name);
        sendResponse({ ok: true });
      })();
      return true;

    case 'MEMORY_LIST_HISTORY':
      (async () => {
        const list = await globalThis.__tcMemory.listHistory();
        sendResponse({ ok: true, history: list });
      })();
      return true;

    case 'MEMORY_ADD_HISTORY':
      (async () => {
        await globalThis.__tcMemory.addHistoryEntry(message.entry || {});
        sendResponse({ ok: true });
      })();
      return true;

    case 'MEMORY_CLEAR_HISTORY':
      (async () => {
        await globalThis.__tcMemory.clearHistory();
        sendResponse({ ok: true });
      })();
      return true;

    case 'MEMORY_EXPORT_ALL':
      (async () => {
        const data = await globalThis.__tcMemory.exportAll();
        sendResponse({ ok: true, data });
      })();
      return true;

    case 'MEMORY_IMPORT_ALL':
      (async () => {
        try { await globalThis.__tcMemory.importAll(message.payload); sendResponse({ ok: true }); }
        catch (e) { sendResponse({ ok: false, error: e.message }); }
      })();
      return true;

    case 'MEMORY_CLEAR_SITE':
      (async () => {
        await globalThis.__tcMemory.clearSite(message.host);
        sendResponse({ ok: true });
      })();
      return true;

    case 'MEMORY_CLEAR_ALL':
      (async () => {
        await globalThis.__tcMemory.clearAll();
        sendResponse({ ok: true });
      })();
      return true;

    case 'MEMORY_LIST_INDEX':
      (async () => {
        // Return (host, pref, fieldSetCount, manualCount) triples for the memory UI.
        const all = await chrome.storage.local.get(null);
        const hosts = new Set();
        for (const k of Object.keys(all)) {
          if (k.startsWith('prefs:site:')) hosts.add(k.slice('prefs:site:'.length));
          else if (k.startsWith('fields:site:')) hosts.add(k.slice('fields:site:'.length));
          else if (k.startsWith('manual:site:')) {
            const rest = k.slice('manual:site:'.length);
            const host = rest.split(':')[0];
            if (host) hosts.add(host);
          }
        }
        const rows = [];
        for (const host of hosts) {
          const prefs = all[`prefs:site:${host}`] || null;
          const fieldSets = all[`fields:site:${host}`] || [];
          const manualKeys = Object.keys(all).filter(k => k.startsWith(`manual:site:${host}:`));
          rows.push({
            host,
            hasPrefs: !!prefs,
            prefsUpdatedAt: prefs?.updatedAt || 0,
            fieldSetCount: fieldSets.length,
            manualCount: manualKeys.length,
            manualKeys,
          });
        }
        rows.sort((a, b) => (b.prefsUpdatedAt || 0) - (a.prefsUpdatedAt || 0));
        sendResponse({ ok: true, rows });
      })();
      return true;

    case 'DRILL_SCHEDULE_SET':
      (async () => {
        try {
          const P = globalThis.__tcPersist;
          const job = await P.getJob(message.jobId);
          if (!job) { sendResponse({ ok: false, error: 'job not found' }); return; }
          job.schedule = { intervalMinutes: message.intervalMinutes, incremental: !!message.incremental };
          await P.saveJob(job);
          await globalThis.__tcScheduler.setJobSchedule(message.jobId, message.intervalMinutes);
          sendResponse({ ok: true });
        } catch (e) { sendResponse({ ok: false, error: e.message }); }
      })();
      return true;

    case 'DRILL_SCHEDULE_CLEAR':
      (async () => {
        try {
          const P = globalThis.__tcPersist;
          const job = await P.getJob(message.jobId);
          if (job) { job.schedule = null; await P.saveJob(job); }
          await globalThis.__tcScheduler.clearJobAlarm(message.jobId);
          sendResponse({ ok: true });
        } catch (e) { sendResponse({ ok: false, error: e.message }); }
      })();
      return true;

    case 'DRILL_RESCAN_SOURCE':
      (async () => {
        try {
          const added = await globalThis.__tcRescanner.rescanAndQueueNew(message.jobId);
          sendResponse({ ok: true, added });
        } catch (e) { sendResponse({ ok: false, error: e.message }); }
      })();
      return true;

    case 'DRILL_SET_TELEGRAM':
      (async () => {
        try {
          await globalThis.__tcPersist.setTelegram(message.config || null);
          sendResponse({ ok: true });
        } catch (e) { sendResponse({ ok: false, error: e.message }); }
      })();
      return true;

    case 'DRILL_GET_TELEGRAM':
      (async () => {
        try {
          const cfg = await globalThis.__tcPersist.getTelegram();
          sendResponse({ ok: true, config: cfg });
        } catch (e) { sendResponse({ ok: false, error: e.message }); }
      })();
      return true;

    case 'DRILL_RETRY_FAILED':
      (async () => {
        try {
          const r = await globalThis.__tcJob.retryFailed(message.jobId);
          sendResponse(r);
        } catch (e) { sendResponse({ ok: false, error: e.message }); }
      })();
      return true;

    case 'DRILL_CLONE_JOB':
      (async () => {
        try {
          const r = await globalThis.__tcJob.cloneJob(message.jobId);
          sendResponse(r);
        } catch (e) { sendResponse({ ok: false, error: e.message }); }
      })();
      return true;

    case 'DRILL_DELETE_COMPLETED':
      (async () => {
        try {
          const r = await globalThis.__tcJob.deleteCompleted();
          sendResponse(r);
        } catch (e) { sendResponse({ ok: false, error: e.message }); }
      })();
      return true;

    case 'DRILL_UPDATE_SETTINGS':
      (async () => {
        try {
          const r = await globalThis.__tcJob.updateJobSettings(message.jobId, message.patch || {});
          sendResponse(r);
        } catch (e) { sendResponse({ ok: false, error: e.message }); }
      })();
      return true;

    // Forward drill progress/error/complete to popup (runner already does, but keep for sw internal fan-out)
    case 'DRILL_JOB_PROGRESS':
    case 'DRILL_JOB_COMPLETE':
    case 'DRILL_JOB_ERROR':
      chrome.runtime.sendMessage(message).catch(() => {});
      return false;
  }
});

// ---- Export Functions ----

function cleanText(s) {
  if (s == null) return '';
  return String(s).replace(/\r/g, '').replace(/[\t ]+/g, ' ').replace(/ *\n */g, '\n').trim();
}

// Convert numeric-looking strings to real numbers so Excel treats them as numbers.
// Handles "1,234.56", "1.234,56" (TR locale), "%12", "$1,200", "-3.14".
function coerceCell(v) {
  if (typeof v !== 'string') return v;
  const raw = v.trim();
  if (raw === '') return '';

  // Strip trailing/leading currency & percent for detection, but keep original if non-numeric
  const stripped = raw.replace(/^[$€£₺¥]\s*/, '').replace(/\s*%$/, '');

  // TR style: "1.234,56" -> "1234.56"
  const trStyle = /^-?\d{1,3}(\.\d{3})+,\d+$/.test(stripped) || /^-?\d+,\d+$/.test(stripped);
  // EN style: "1,234.56" or "1234.56" or "1234"
  const enStyle = /^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(stripped) || /^-?\d+(\.\d+)?$/.test(stripped);

  let normalized = null;
  if (trStyle) normalized = stripped.replace(/\./g, '').replace(',', '.');
  else if (enStyle) normalized = stripped.replace(/,/g, '');

  if (normalized !== null) {
    const n = Number(normalized);
    if (Number.isFinite(n)) return n;
  }
  return v;
}

function buildAOA(data, { coerceNumbers = false } = {}) {
  const aoa = [];
  const isRich = data.contentMode === 'rich';

  if (data.headers && data.headers.length > 0) {
    aoa.push(data.headers.map(cleanText));
  }

  if (data.rows) {
    data.rows.forEach(row => {
      const rowData = row.cells.map(cell => {
        const raw = isRich && cell.richText ? cell.richText : (cell.text || '');
        const cleaned = cleanText(raw);
        return coerceNumbers ? coerceCell(cleaned) : cleaned;
      });
      aoa.push(rowData);
    });
  }

  return aoa;
}

// Ensure Excel table column headers are unique and non-empty (Excel requirement).
function uniqueHeaders(headers, colCount) {
  const out = [];
  const seen = new Set();
  for (let i = 0; i < colCount; i++) {
    let h = (headers && headers[i] != null ? String(headers[i]) : '').trim();
    if (!h) h = `Column ${i + 1}`;
    let candidate = h;
    let n = 2;
    while (seen.has(candidate.toLowerCase())) candidate = `${h} (${n++})`;
    seen.add(candidate.toLowerCase());
    out.push(candidate);
  }
  return out;
}

// Prepare the sheet so it ends up as a proper Excel Table:
// - ensure a unique, non-empty header row (Excel requires it)
// - set !ref and !autofilter
// Returns metadata the post-processor uses to inject the formal ListObject.
function prepareSheetForTable(ws, aoa, hasHeaders) {
  if (!aoa || aoa.length === 0) return null;
  const colCount = Math.max(...aoa.map(r => r.length));
  if (colCount === 0) return null;

  let headers;
  if (!hasHeaders) {
    headers = Array.from({ length: colCount }, (_, i) => `Column ${i + 1}`);
    aoa.unshift(headers);
    const rebuilt = XLSX.utils.aoa_to_sheet(aoa);
    for (const k of Object.keys(ws)) delete ws[k];
    Object.assign(ws, rebuilt);
  } else {
    headers = uniqueHeaders(aoa[0], colCount);
    headers.forEach((h, i) => {
      const addr = XLSX.utils.encode_cell({ r: 0, c: i });
      ws[addr] = { t: 's', v: h };
    });
  }

  const rowCount = aoa.length;
  const ref = XLSX.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: rowCount - 1, c: colCount - 1 },
  });
  ws['!ref'] = ref;
  ws['!autofilter'] = { ref };

  return { headers, ref, rowCount, colCount };
}

function autoSizeCols(aoa) {
  if (!aoa || aoa.length === 0) return [];
  const colCount = Math.max(...aoa.map(r => r.length));
  const cols = [];
  for (let c = 0; c < colCount; c++) {
    let maxLen = 0;
    for (const row of aoa) {
      const v = row[c];
      const len = v == null ? 0 : String(v).length;
      if (len > maxLen) maxLen = len;
    }
    cols.push({ wch: Math.min(Math.max(maxLen + 2, 8), 60) });
  }
  return cols;
}

async function exportXLSX(data, filename) {
  try {
    const wb = XLSX.utils.book_new();
    const hasHeaders = !!(data.headers && data.headers.length > 0);
    const aoa = buildAOA(data, { coerceNumbers: true });
    const ws = XLSX.utils.aoa_to_sheet(aoa);

    const tableDef = prepareSheetForTable(ws, aoa, hasHeaders);
    ws['!cols'] = autoSizeCols(aoa);

    XLSX.utils.book_append_sheet(wb, ws, 'Table Data');

    const raw = new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }));
    const finalBytes = tableDef ? await injectExcelTables(raw, [tableDef]) : raw;
    const b64 = u8ToBase64(finalBytes);

    await chrome.downloads.download({
      url: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${b64}`,
      filename: `${filename || 'table-export'}.xlsx`,
      saveAs: true,
    });
  } catch (err) {
    console.error('XLSX export error:', err);
    throw err; // HI-4: propagate so the handler reports failure
  }
}

// SEC-H1: neutralize spreadsheet formula injection. A scraped cell beginning
// with = + - @ (or a tab/CR that shifts the leading char) is treated as a
// formula/DDE payload by Excel/Sheets/LibreOffice. Prefix with an apostrophe so
// it is imported as literal text. (XLSX export writes string cells and is safe.)
function neutralizeFormula(str) {
  if (str && /^[=+\-@\t\r]/.test(str)) return "'" + str;
  return str;
}

async function exportCSV(data, filename) {
  try {
    const aoa = buildAOA(data);
    const BOM = '\uFEFF';

    const csvContent = aoa.map(row =>
      row.map(cell => {
        const str = neutralizeFormula((cell || '').toString());
        if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
          return '"' + str.replace(/"/g, '""') + '"';
        }
        return str;
      }).join(',')
    ).join('\r\n');

    const b64 = btoa(unescape(encodeURIComponent(BOM + csvContent)));

    await chrome.downloads.download({
      url: `data:text/csv;charset=utf-8;base64,${b64}`,
      filename: `${filename || 'table-export'}.csv`,
      saveAs: true,
    });
  } catch (err) {
    console.error('CSV export error:', err);
    throw err; // HI-4
  }
}

async function exportJSON(data, filename) {
  try {
    const headers = data.headers || [];
    const isRich = data.contentMode === 'rich';

    const jsonData = (data.rows || []).map(row => {
      const obj = {};
      row.cells.forEach((cell, i) => {
        const key = headers[i] || `column_${i + 1}`;
        if (isRich) {
          obj[key] = {
            text: cell.text || '',
            links: cell.links || [],
            images: cell.images || [],
          };
        } else {
          obj[key] = cell.text || '';
        }
      });
      return obj;
    });

    const jsonStr = JSON.stringify(jsonData, null, 2);
    const b64 = btoa(unescape(encodeURIComponent(jsonStr)));

    await chrome.downloads.download({
      url: `data:application/json;charset=utf-8;base64,${b64}`,
      filename: `${filename || 'table-export'}.json`,
      saveAs: true,
    });
  } catch (err) {
    console.error('JSON export error:', err);
    throw err; // HI-4
  }
}

async function exportMarkdown(data, filename) {
  try {
    const headers = data.headers || [];
    const aoa = buildAOA(data);
    let md = '';

    if (headers.length > 0) {
      md += '| ' + headers.join(' | ') + ' |\n';
      md += '| ' + headers.map(() => '---').join(' | ') + ' |\n';

      aoa.slice(1).forEach(row => {
        const cells = row.map(c => neutralizeFormula((c || '').toString()).replace(/\|/g, '\\|').replace(/\n/g, ' '));
        md += '| ' + cells.join(' | ') + ' |\n';
      });
    } else {
      aoa.forEach(row => {
        const cells = row.map(c => neutralizeFormula((c || '').toString()).replace(/\|/g, '\\|').replace(/\n/g, ' '));
        md += '| ' + cells.join(' | ') + ' |\n';
      });
    }

    const b64 = btoa(unescape(encodeURIComponent(md)));

    await chrome.downloads.download({
      url: `data:text/markdown;charset=utf-8;base64,${b64}`,
      filename: `${filename || 'table-export'}.md`,
      saveAs: true,
    });
  } catch (err) {
    console.error('Markdown export error:', err);
    throw err; // HI-4
  }
}

async function exportHTML(data, filename) {
  try {
    const headers = data.headers || [];
    const isRich = data.contentMode === 'rich';

    let html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Table Export</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; margin: 20px; background: #f8f9fa; }
  table { border-collapse: collapse; width: 100%; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
  th { background: #4285f4; color: #fff; padding: 10px 14px; text-align: left; font-weight: 600; }
  td { padding: 8px 14px; border-bottom: 1px solid #e8eaed; }
  tr:hover { background: #f1f3f4; }
  tr:nth-child(even) { background: #fafafa; }
  tr:nth-child(even):hover { background: #f1f3f4; }
  .meta { color: #5f6368; font-size: 12px; margin-top: 16px; }
  a { color: #1a73e8; text-decoration: none; }
  a:hover { text-decoration: underline; }
  img { max-width: 100px; max-height: 60px; }
</style>
</head>
<body>
<table>
`;

    if (headers.length > 0) {
      html += '<thead><tr>';
      headers.forEach(h => { html += `<th>${escapeHtml(h)}</th>`; });
      html += '</tr></thead>\n';
    }

    html += '<tbody>\n';
    (data.rows || []).forEach(row => {
      html += '<tr>';
      row.cells.forEach(cell => {
        let content = escapeHtml(cell.text || '');

        if (isRich) {
          if (cell.links && cell.links.length > 0) {
            content = cell.links.map(l =>
              `<a href="${escapeHtml(l.href)}" target="_blank">${escapeHtml(l.text || l.href)}</a>`
            ).join(', ');
          }
          if (cell.images && cell.images.length > 0) {
            content += cell.images.map(img =>
              ` <img src="${escapeHtml(img.src)}" alt="${escapeHtml(img.alt)}">`
            ).join('');
          }
        }

        html += `<td>${content}</td>`;
      });
      html += '</tr>\n';
    });

    html += `</tbody>
</table>
<p class="meta">Exported from ${escapeHtml(data.metadata?.sourceUrl || '')} on ${data.metadata?.capturedAt || new Date().toISOString()}</p>
</body>
</html>`;

    const b64 = btoa(unescape(encodeURIComponent(html)));

    await chrome.downloads.download({
      url: `data:text/html;charset=utf-8;base64,${b64}`,
      filename: `${filename || 'table-export'}.html`,
      saveAs: true,
    });
  } catch (err) {
    console.error('HTML export error:', err);
    throw err; // HI-4
  }
}

async function exportBatch(tables, filename) {
  try {
    const wb = XLSX.utils.book_new();
    const tableDefs = [];

    tables.forEach((data, index) => {
      const hasHeaders = !!(data.headers && data.headers.length > 0);
      const aoa = buildAOA(data, { coerceNumbers: true });
      const ws = XLSX.utils.aoa_to_sheet(aoa);

      const def = prepareSheetForTable(ws, aoa, hasHeaders);
      ws['!cols'] = autoSizeCols(aoa);
      tableDefs.push(def);

      const sheetName = data.sheetName || `Table ${index + 1}`;
      XLSX.utils.book_append_sheet(wb, ws, sheetName.substring(0, 31));
    });

    const raw = new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }));
    const finalBytes = tableDefs.some(Boolean) ? await injectExcelTables(raw, tableDefs) : raw;
    const b64 = u8ToBase64(finalBytes);

    await chrome.downloads.download({
      url: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${b64}`,
      filename: `${filename || 'tables-batch-export'}.xlsx`,
      saveAs: true,
    });
  } catch (err) {
    console.error('Batch export error:', err);
    throw err; // HI-4
  }
}

async function screenshotTable(rect, tabId, filename) {
  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(null, { format: 'png' });

    // Send the screenshot data to a content script for cropping
    // Since we can't use Canvas in service worker, we'll create an offscreen document
    // For simplicity, download the full screenshot with table info
    chrome.downloads.download({
      url: dataUrl,
      filename: `${filename || 'table-screenshot'}.png`,
      saveAs: true,
    });
  } catch (err) {
    console.error('Screenshot error:', err);
  }
}

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
