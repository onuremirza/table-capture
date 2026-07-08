# 01 — Architecture

## Four execution contexts

The extension is split across four contexts that communicate via `chrome.runtime` /
`chrome.tabs.sendMessage` (Manifest V3, `minimum_chrome_version` 120):

1. **Side Panel** (`popup/sidepanel.html`) — the **primary UI and the actual entry point.** The
   `manifest.json` `action` has **no** `default_popup`, and the service worker calls
   `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`, so clicking the toolbar
   button (or `Ctrl+Shift+T`) opens the side panel. It hosts the full UI — a **Tables** view and a
   **Jobs** view behind a top-nav switcher, plus the memory/settings modal — and persists across tab
   switches. Loads `popup.js`, `drill-panel.js`, `jobs-view.js`, `memory-ui.js`, `shortcuts.js`.
2. **Popup** (`popup/popup.html` + `popup.js`) — **legacy / orphaned.** Nothing wires it up (no
   `default_popup`, no `setPopup`, no `chrome.sidePanel.open` call), so it is unreachable, and it has
   diverged from the side panel (no `memory-ui.js`, older export buttons, a now-dead 📌 detach
   button). Kept only for history; the side panel is the real UI. (See reviews/round-2 CQ-M1.)
3. **Content scripts** (`content/` + `utils/`) — injected at `document_end` on `<all_urls>`. They
   share the isolated-world global scope via `window.__tc*` (ADR 0002).
4. **Service worker** (`background/service-worker.js`) — the orchestrator. `importScripts`es all
   background modules, and owns downloads, XLSX generation + the ZIP post-processor (ADR 0003), the
   crawl engine, scheduling, the action badge, and Telegram (ADR 0005).

## Content-script load order (enforced by `manifest.json`)

```
utils/messaging.js  →  utils/url-normalize.js  →  content/detector.js  →
content/extractor.js  →  content/overlay.js  →  content/selector.js  →
content/autopager.js  →  content/drill-extractor.js
```

Each is an IIFE with a `window.__tcXxxLoaded` re-injection guard; shared enums/message types live
only in `utils/messaging.js`. See ADR 0002.

## Service-worker module layout

`service-worker.js` `importScripts` (in order): `lib/xlsx.full.min.js` → `utils/url-normalize.js` →
`persistence.js` → `memory.js` → `resume.js` → `job-queue.js` → `tab-pool.js` → `scheduler.js` →
`source-rescanner.js` → `notifier.js` → `crawl-job.js`. Each attaches a `globalThis.__tc*` namespace:

| Module | Namespace | Role |
|---|---|---|
| `persistence.js` | `__tcPersist` | chunked `chrome.storage.local` (200 rows/chunk), debounced flush, quota |
| `memory.js` | `__tcMemory` | per-site prefs / field sets / manual tables / presets / history + backup + eviction |
| `resume.js` | `__tcResume` | reset `in_progress` → `pending` on startup/install |
| `job-queue.js` | `__tcQueue` | atomic row transitions against persistence |
| `tab-pool.js` | `__tcRunner` | N background tabs, backoff, politeness (ADR 0004) |
| `scheduler.js` | `__tcScheduler` | `chrome.alarms` tick (30 s) + cron-preset re-runs |
| `source-rescanner.js` | `__tcRescanner` | reopen source page, match by header signature, extract fresh rows |
| `notifier.js` | `__tcNotifier` | Telegram Bot API (ADR 0005) |
| `crawl-job.js` | `__tcJob` | job lifecycle (create/start/pause/resume/delete/retry/clone/update) |
| (inline) | `__tcBadge` | action-icon badge updates |

## Message flow

- **Popup → content:** `chrome.tabs.sendMessage` (e.g. `GET_TABLES`, `SELECT_TABLE`,
  `EXTRACT_TABLE_DATA`).
- **Popup → worker / content → worker:** `chrome.runtime.sendMessage` (e.g. `EXPORT_XLSX`,
  `DRILL_CREATE_JOB`, `MEMORY_*`).
- **Async worker events** (`DRILL_JOB_PROGRESS`, `AUTOPAGING_PROGRESS`, `DRILL_JOB_ERROR`…) are
  **re-broadcast** by the worker via `chrome.runtime.sendMessage` so the popup **and** the side panel
  both receive them.
- All message names and enums (`MSG`, `CONTENT_MODE`, `EXPORT_FORMAT`, `DRILL_STATUS`,
  `DRILL_ROW_STATUS`) are defined once in `utils/messaging.js`.

## Table detection & extraction

`detector.js` produces four `type`s — `standard` (real `<table>`), `aria`
(`role=table|grid|treegrid`), `div` (grid/flex heuristic, ≥70% similar children), `manual`
(right-click "Capture as Table", carries a `parseConfig`). `window.__tcTables` is the live list; a
debounced `MutationObserver` re-emits `TABLES_LIST` only when IDs change. Manual tables are held in a
parallel array and re-merged after every rescan (do not wipe them). `extractor.js` resolves
rowspan/colspan on a 2-D grid and supports `PLAIN` / `RICH` / `RAW_HTML` content modes; its
`extractFieldsFromBody(fields)` is reused by the drill-down crawler.

## Storage layout (`chrome.storage.local`)

**Crawl / UI:** `crawl:index` (jobId[]), `crawl:job:<id>` (meta + settings + progress),
`crawl:rows:<id>:<chunkIdx>` (200 rows/chunk), `crawl:meta:<id>` (chunkCount + knownUrlSet for
incremental dedup), `settings:telegram`, `drill:pending` / `drill:pending-single` (transient picker
markers), `drill:draft:<draftId>` (staged picker result), `ui:sections` (collapse state).

**Per-site memory** (`memory.js`): `prefs:site:<host>`, `fields:site:<host>` (saved field sets),
`manual:site:<host>:<path>` (manual-table parse configs, path-pattern collapses `/123` → `/:id`),
`preset:<name>`, `history:list` (capped 50), `memory:index` (LRU host/preset index, `MAX_HOSTS`
500, evicts least-recently-updated over ~8 MB). Backup/restore via `exportAll`/`importAll`.

Full drill-down details in `02-drill-crawl.md`.
