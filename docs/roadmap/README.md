# Roadmap

Table Capture Pro is **shipped at v1.0.0** — the milestones below were delivered in order; each has
a demonstrable exit criterion. Future work is listed as open ideas, not commitments.

## M0 — Detection + export ✅ DONE

Four detection strategies (`standard` / `aria` / `div`-heuristic / `manual` right-click) with a
debounced `MutationObserver` rescan; row/column selection; content modes (Plain / Rich / Raw HTML)
with rowspan/colspan resolution; export to XLSX / CSV / JSON / Markdown / HTML; filename patterns;
multilingual auto-paging.

> **Exit criterion:** on standard, ARIA, and div-grid tables, the detected rows/columns export to a
> clean XLSX/CSV/JSON/Markdown/HTML file matching the on-screen table (spans resolved, selected
> rows/columns only).

## M1 — Excel Tables + freeze panes ✅ DONE

Hand-rolled ZIP post-processor over the vendored community SheetJS build (ADR 0003): inject formal
Excel Tables (`!tables`, `TableStyleMedium2`) + frozen header (`!views`) via native
`DecompressionStream`/`CompressionStream` + CRC32; numeric coercion for TR/EN/currency/percent
formats; CSV UTF-8 BOM.

> **Exit criterion:** an exported XLSX opens in Excel with a real banded Table (filter arrows), a
> frozen header row, and locale-formatted numbers stored as numeric cells — none of which the base
> SheetJS build emits.

## M2 — Drill-down crawl + persistence ✅ DONE

Follow-links crawler (ADR 0004): link-column pick, visual/manual field definition, background
tab-pool with per-job concurrency (1–5) + global cap (8) + per-slot politeness, chunked
`chrome.storage.local` persistence (200 rows/chunk), one-sheet export of results.

> **Exit criterion:** starting from a captured table with a link column, a crawl opens each detail
> page in the background, extracts the defined fields, and exports all rows as one sheet; progress is
> visible and results persist across popup close.

## M3 — Scheduler + resume + Telegram + side panel ✅ DONE

`chrome.alarms` scheduler with re-run presets + `source-rescanner.js` incremental append (header-
signature match, URL-normalized dedup); crash-resume (`resume.js` resets `in_progress` → `pending`);
captcha/rate-limit detection → job pause; Telegram notifications on complete/stall (ADR 0005);
standalone side-panel Jobs monitor; per-site memory (prefs / field sets / manual tables / presets /
history) with backup/restore.

> **Exit criterion:** kill the service worker mid-crawl → on restart the job resumes with no lost or
> double-processed rows; a scheduled job reopens its source and appends only new rows; a stalled job
> pauses and (if configured) sends a Telegram message; the side panel keeps showing job progress
> after the popup closes.

## Future / ideas (open, uncommitted)

- Automated tests (some harness for detector/extractor/URL-normalize/XLSX output) — the biggest gap.
- Narrowing `<all_urls>` (e.g. activeTab-first, opt-in host grants) if feasible without breaking UX.
- Additional export targets or richer XLSX styling.
- Chrome Web Store packaging (the project is MIT-licensed — see `LICENSE`).

## Risks & brakes

| Risk | Brake |
|---|---|
| **DOM-fragile detection** — sites change markup; heuristics (div-grid, ARIA) misfire | Four independent strategies + manual right-click fallback; `MutationObserver` rescan; header-signature matching for rescans |
| **`<all_urls>` breadth** — content scripts run everywhere | Inherent to the product; documented honestly (design/03, reviews/round-1); no data leaves the browser except crawled pages + optional Telegram |
| **No automated tests** — regressions caught only by manual reload | `node --check` + `JSON.parse` smoke check in CI; small, single-purpose modules; deferred as a known gap (design/03) |
| **SheetJS vendored-version drift** — an upgrade can change OPC layout and break the ZIP post-processor | Lib pinned to the vendored file + its output shape (ADR 0003); invariant: revalidate the post-processor before any swap |
| **Drill-crawl re-entrancy** — `drain()` race could drop or double-dispatch work | `draining` + `redrainPending` contract + persist-every-transition + idempotent `resetInFlight` (design/02) |
| **MutationObserver perf** on huge/very-dynamic pages | 500 ms debounce; re-emit only on ID change; manual tables re-merged, not rescanned |
