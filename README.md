# Table Capture Pro

**Capture any HTML table on any web page, export it to Excel / CSV / JSON / Markdown / HTML — and optionally follow the links inside a column to crawl detail pages into a single sheet.** A zero-build, vanilla-JavaScript Chrome (Manifest V3) extension.

> Status: **v1.0.0 shipped.** Detection (standard / ARIA / div-heuristic / manual right-click), five export formats with formal Excel Tables + frozen header, a drill-down crawler (background tab-pool, scheduling, crash-resume) and Telegram job notifications all work. Design notes (ADRs, design docs, roadmap, review) live in [`docs/`](docs/README.md).

---

## What it does

You are on a page with a table — a real `<table>`, an ARIA grid, or a `<div>` grid that only looks like a table. Table Capture Pro finds it, lets you pick rows and columns, and exports clean data. When a column contains links (a list of products, cases, listings…), it can open each link in the background and pull fields out of the detail page, assembling everything into one export.

## Features

- **Four detection strategies** — real `<table>`, `role="table|grid|treegrid"` (ARIA), a `<div>`/flex grid heuristic (≥70% similar children), and **manual right-click → "Capture as Table"** for anything the heuristics miss. A `MutationObserver` (debounced) rescans dynamic pages and re-emits the table list only when it actually changes.
- **Five export formats** — XLSX, CSV (UTF-8 BOM), JSON, Markdown, HTML.
- **Real Excel Tables + frozen header row** — the vendored community SheetJS build does not write Excel Tables (`!tables`) or freeze panes (`!views`), so a hand-rolled ZIP post-processor injects them after generation (banded table style, filter arrows, frozen header). Numbers written in TR/EN/currency/percent formats are coerced to real numeric cells.
- **Content modes** — Plain (text only), Rich (adds rich text, links, images, detected form values), Raw HTML. Rowspan/colspan are resolved on a 2-D grid.
- **Row / column selection**, filename patterns, and **auto-paging** (multilingual "next / load more" detection) to gather multi-page tables before export.
- **Drill-down crawl** — pick a link column, define the fields to extract from each detail page (visually or manually), set concurrency / politeness delay / schedule, and start. Jobs run in a background tab-pool, persist across restarts, resume after a crash, and can be paused / resumed / retried / cloned / rescanned.
- **Scheduled incremental re-runs** — re-open the source page on a schedule, match the table by header signature, and append only new rows (with URL normalization to dedup).
- **Per-site memory** — remembers content-mode/column preferences, saved field sets, manual-table parse configs, reusable presets, and a capture history; exportable/importable as a backup file.
- **Telegram notifications** — get a message when a crawl job completes or stalls (captcha / rate-limit).
- **Side panel** — the extension's UI opens in Chrome's side panel (Tables + Jobs), so it stays open while you switch tabs (Chrome 120+).

## Install (Load unpacked)

This is an unpacked developer extension — there is no build step and no store listing yet.

1. Open `chrome://extensions`.
2. Enable **Developer mode** (top-right).
3. Click **Load unpacked** and select this project folder (the one containing `manifest.json`).
4. Pin the extension; open it with the toolbar button or **Ctrl+Shift+T**.

Requires **Chrome 120+** (`minimum_chrome_version` 120 — the crawl keepalive relies on sub-minute alarms that only exist on Chrome 120+; see [ADR 0006](docs/adr/0006-raise-minimum-chrome-version-to-120.md)). After editing any source file, click the reload icon on the extension card.

## Usage

Clicking the toolbar button (or pressing **Ctrl+Shift+T**) opens the extension in Chrome's **side panel**, which hosts the whole UI and stays open while you switch tabs.

- **Tables view.** The side panel lists tables detected on the current page. Select one to preview it, choose a content mode, pick rows/columns, set a filename, and export in any format. If a column has links, a **Follow Links** section appears to start a drill-down crawl.
- **Jobs view.** Switch to Jobs (top nav, or press `J`) to see crawl jobs with live progress bars; open a job for live settings (Parallel / Delay) and actions (Pause / Resume / Retry failed / Clone / Export / Rescan / Delete). Because it lives in the side panel, job progress keeps updating as you move between tabs.
- **Drill-down crawl.** Capture a table in Rich mode → **Follow Links** → choose the link column → define detail-page fields (Visual picker or manual) → set concurrency (1–5), politeness delay, and an optional schedule → **Start Crawl**. Results stream into the job and export as one sheet.
- **Keyboard shortcuts** (side panel): `T`/`J` switch views, `N`/`E`/`C`/`R` actions, `Esc` close, `?` cheat-sheet.

## Telegram notification setup

Notifications are optional and off until configured.

1. In Telegram, create a bot with **@BotFather** and copy the **bot token**.
2. Get your numeric **chat ID** (e.g. message **@userinfobot**).
3. In the side panel's **Jobs** view, open the **Telegram** modal (⚙), paste the bot token + chat ID, and send the test notification.

The extension calls the Telegram Bot API directly (`api.telegram.org/bot<token>/sendMessage`). The token and chat ID are stored in `chrome.storage.local` in plain text (this is a personal-use tool). Messages are sent on job completion and when a job stalls on a captcha / rate-limit.

## Permissions & why

| Permission | Why |
|---|---|
| `host_permissions: <all_urls>` | Tables and drill-down detail pages can be on any site; content scripts and background extraction need to run anywhere. |
| `activeTab`, `scripting` | Inject detection/extraction into the current page and, for drill-down, into background detail tabs (`executeScript`). |
| `downloads` | Save exported XLSX/CSV/JSON/Markdown/HTML files. |
| `tabs` | Open background tabs for the drill-down tab-pool and for scheduled source rescans. |
| `storage` | Persist jobs, rows, per-site memory, and settings (`chrome.storage.local`). |
| `alarms` | Keep the MV3 service worker alive during crawls and drive the scheduler. |
| `contextMenus` | The right-click "Capture as Table" entry. |
| `clipboardWrite` | "Copy as …" actions. |
| `sidePanel` | The side-panel UI that hosts the Tables + Jobs views (Chrome 120+). |

The breadth of `<all_urls>` is inherent to "works on any table on any page" — see [`docs/design/03-deferred.md`](docs/design/03-deferred.md) and [`docs/reviews/round-1.md`](docs/reviews/round-1.md) for the honest trade-off.

## Project layout

```
manifest.json          # MV3 manifest — MUST stay at repo root (Load unpacked reads it)
background/            # service worker + importScripts modules (crawl engine, persistence, notifier…)
content/              # content scripts injected at document_end (detector, extractor, overlays, drill)
utils/                # shared globals: messaging.js (message types), url-normalize.js
popup/                # popup + side-panel UI (Tables|Jobs), drill panel, jobs view, shortcuts
lib/                  # vendored SheetJS (xlsx.full.min.js, community build)
icons/                # action icons
docs/                 # ADRs / design / roadmap / reviews (public design notes)
```

There is **no `package.json` and no bundler** — this is deliberate (see [ADR 0001](docs/adr/0001-no-build-tooling-vanilla-js.md)). Smoke check: `node --check` on the JS files + `JSON.parse` on `manifest.json` (mirrored in CI).

## License

[MIT](LICENSE) © 2026 onuremirza
