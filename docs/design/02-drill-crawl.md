# 02 — Drill-down crawl

The drill-down crawler follows links in one column of a captured table, opens each detail page in the
background, extracts a user-defined set of fields, and assembles the results into one export. It is
the most stateful part of the extension; this document is the correctness reference. Design decision:
ADR 0004.

## Lifecycle

1. The user captures a table in **Rich** mode (so cells carry `links[]`).
2. `popup/drill-panel.js` shows the **Follow Links** section **only if** at least one column has
   `cell.links[]` — otherwise it is hidden entirely.
3. The user picks the **link column**, defines the **fields** to pull from each detail page (Visual
   picker or manual), sets **concurrency / delay / schedule**, and clicks **Start Crawl**.
4. `crawl-job.js:createJob` persists the job meta + settings and chunks all rows to
   `crawl:rows:<id>:<chunkIdx>` (200 rows/chunk).
5. `crawl-job.js:startJob` sets `status='running'`, arms the tick alarm, and calls `__tcRunner.drain()`.
6. `tab-pool.js:drain()` claims pending rows and fires `runOne(job, claimed)` fire-and-forget, up to
   `job.settings.concurrency` per job.
7. Each `runOne` opens a background tab (`active:false`), waits for `status==='complete'`,
   `executeScript`s `window.__tcDrill.extractFields(fields)`, writes the result immediately with
   `__tcQueue.markDone`, closes the tab, and schedules the next drain after `politenessMs`.

## Storage keys

| Key | Contents |
|---|---|
| `crawl:index` | `string[]` of job ids |
| `crawl:job:<id>` | job meta + settings + progress counters (`total/done/failed/skipped`) |
| `crawl:rows:<id>:<chunkIdx>` | 200 rows/chunk (each row: url, status, extracted fields) |
| `crawl:meta:<id>` | `{ chunkCount, knownUrlSet[] }` for incremental dedup |
| `settings:telegram` | `{ botToken, chatId }` (plain text — personal tool, ADR 0005) |
| `drill:pending` / `drill:pending-single` | transient visual-picker markers (popup pick-up on re-open) |
| `drill:draft:<draftId>` | picker result (fields array) staged for the popup |
| `ui:sections` | collapsible-section state map |

Row status values (`DRILL_ROW_STATUS`): `pending` → `in_progress` → `done` / `failed` / `skipped`.
Job status (`DRILL_STATUS`): `pending` / `running` / `paused` / `completed` / `failed`.

## Parallelism & politeness

- **Concurrency is per job (1–5)**, globally capped at `MAX_TOTAL_CONCURRENT = 8`.
- **Politeness is per slot:** after a tab closes, its slot waits `politenessMs` before claiming the
  next row (`setTimeout(drain, politenessMs)` in `runOne`'s `finally`). It does **not** gate concurrent
  dispatch — `drain()` fires N tabs at once with a 150 ms stagger.
- A separate `backoffUntil` map gates dispatch only during rate-limit / failure backoff.
- **Live settings update** (`crawl-job.js:updateJobSettings`) patches `concurrency` / `politenessMs`
  / `maxRetries` on a running job and triggers `drain()` twice (immediate + `setTimeout(200)`) to
  defeat the await-chain race.

## Re-entrancy (the `drain()` contract)

`drain()` uses a **`draining` + `redrainPending`** pattern: if called while a drain is in flight,
`redrainPending = true` is set and the in-flight drain loops once more before releasing `draining`.
This is why a `updateJobSettings` → new `drain()` call, or a completion callback, is never dropped.
**Do not** add blocking awaits to the outer loop or remove the redrain loop.

## Resume correctness

`resume.js:resetInFlight()` runs on cold-start, `onStartup`, and `onInstalled`. For each running /
paused job, rows stuck at `in_progress` (their tab/extraction was lost when the MV3 worker was
killed) are reset to `pending`, idempotently (a per-lifetime sentinel prevents double-runs). Because
`persistence.js` persists every row transition, the only work ever lost to a worker kill is a single
in-flight extraction, which is simply retried. A `chrome.alarms` 30 s tick (`tc-crawl-tick`) keeps
the worker alive during an active crawl.

### Popup-closes-when-picker-opens

Opening a foreground tab steals focus from the popup, which closes — so a `DRILL_FIELDS_SAVED`
message would vanish. Pattern: the popup writes `drill:pending` (+ `drill:pending-single`) to
storage; the worker writes `drill:draft:<id>` on save; the next popup open runs `checkPendingDraft()`
/ `checkPendingSinglePick()`, applies the draft, and cleans up. `onTableSelected` preserves
`draft.fields` across table clicks so the pickup is not accidentally reset.

## Captcha / rate-limit handling

`content/drill-extractor.js` detects blocks by title regex and selectors
(`iframe[src*="recaptcha"]`, `#cf-challenge`, `.h-captcha`, …) and returns
`{ __blocked: 'captcha' | 'rate_limit' | 'challenge' }`. The pool then marks the row failed, flips
the job to `paused` with a `pausedReason`, broadcasts `DRILL_JOB_ERROR`, and pings Telegram if
configured (ADR 0005). The user resolves the block and resumes from the popup / side panel.

## Scheduling & incremental append

Schedule presets (minutes): 15, 60, 360, 1440, 10080. `chrome.alarms.create('tc-crawl-sched:<jobId>',
{ periodInMinutes })`. On fire, `source-rescanner.js` reopens `sourceUrl` in a background tab, runs
detector + extractor via `executeScript`, matches the source table by `headerSignature` +
`tableIndexHint`, and appends only **new** rows — URLs normalized by `utils/url-normalize.js` (strip
fragment; drop `utm_*` / `fbclid` / `gclid` / `ref`; lowercase host; trim trailing slash) and deduped
against `crawl:meta:<id>.knownUrlSet`.
