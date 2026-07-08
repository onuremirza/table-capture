# 00 — Vision

## Problem

Data on the web lives in tables that resist copying. A "table" might be a real `<table>`, an ARIA
grid, or a pile of `<div>`s styled into a grid — and dragging to select it yields misaligned,
merged, or HTML-polluted junk. Worse, the data you actually want is often **one click deeper**: the
list page shows names and links, and the details (price, address, phone, status) are on each linked
page. Collecting that means opening every link by hand and pasting fields into a spreadsheet.

## What Table Capture Pro does

A Chrome extension that:

1. **Detects** tables of every shape on any page and lets you pick exactly the rows and columns you
   want.
2. **Exports** them cleanly to XLSX (with real, filterable Excel Tables and a frozen header), CSV,
   JSON, Markdown, or HTML.
3. **Drills down** — follows the links in a column, opens each detail page in the background,
   extracts the fields you define, and assembles everything into one export, with scheduling,
   crash-resume, and notifications.

## Who it is for

- Anyone who needs to get tabular data off a page and into a spreadsheet without hand-cleaning.
- People assembling a dataset from a list-plus-detail-pages site (directories, listings, catalogs,
  case lists) who would otherwise open hundreds of tabs.
- Power users who want per-site memory (saved field sets, presets, preferences) so a recurring
  capture is one click the next time.

## Scope (v1.0.0)

**In:** four detection strategies (standard / ARIA / div-heuristic / manual right-click); rich
content extraction (text, links, images, form values, rowspan/colspan); five export formats; the
XLSX post-processor for Excel Tables + freeze panes; auto-paging; the drill-down crawler with a
background tab-pool, per-job concurrency + politeness, scheduling, crash-resume, source rescan/
incremental append, and captcha/rate-limit detection; per-site memory + backup; a side-panel UI
(Tables | Jobs) that opens from the toolbar button; optional Telegram notifications.

**Out (see `03-deferred.md`):** any build system; cloud sync or accounts; a hosted backend; general
web scraping beyond table + one-hop drill-down; browsers other than Chromium 120+.

## Success criterion

On an arbitrary page with tabular data, a user can go from "there's a table here" to a clean XLSX —
including data that only exists one link deep — without writing code, cleaning cells by hand, or
opening the detail pages themselves.
