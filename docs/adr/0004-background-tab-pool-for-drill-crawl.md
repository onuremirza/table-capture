# ADR 0004: Background tab-pool for the drill-down crawl

- **Status:** Accepted — shipped in v1.0.0.
- **Context:** The drill-down feature follows links in a chosen column and extracts fields from each
  linked detail page. To read a page's rendered DOM (including JS-rendered content), the extension
  loads it in a real tab and runs `chrome.scripting.executeScript` against it — `fetch` + parse would
  miss client-rendered pages and share no session. A job can have hundreds or thousands of rows, so
  it needs bounded parallelism, must be polite to the target site, and must survive the MV3 service
  worker being killed (~30 s idle) mid-crawl.
- **Decision:** Run drill-down through a **background tab-pool** (`background/tab-pool.js`,
  `__tcRunner`):
  - Open detail pages as **background tabs** (`active:false`), wait for `status==='complete'`,
    `executeScript` the extractor, write the row result immediately, then close the tab.
  - **Concurrency is per job (1–5)**, capped globally at `MAX_TOTAL_CONCURRENT = 8`.
  - **Politeness is per slot:** after a tab closes, that slot waits `politenessMs` before claiming the
    next row (`setTimeout(drain, politenessMs)`); it does not gate concurrent dispatch. `drain()`
    fires up to N tabs at once with a 150 ms stagger. A separate `backoffUntil` map gates dispatch
    only during rate-limit/failure backoff.
  - `drain()` uses a **`draining` + `redrainPending`** re-entrancy pattern so a settings-change or
    completion that calls `drain()` during an in-flight drain is not dropped.
  - **Crash-resume:** every row transition is persisted (`persistence.js`, chunked 200/chunk);
    `resume.js:resetInFlight()` runs on cold-start / `onStartup` / `onInstalled` and resets any
    `in_progress` row (whose tab/extraction was lost) back to `pending`, idempotently. A `chrome.alarms`
    30 s tick keeps the worker alive during a crawl.
- **Rationale:** Real tabs give correct rendering and reuse the browser session. Per-job concurrency
  with a global cap prevents one job (or several) from opening unbounded tabs. Per-slot politeness
  plus backoff is the minimum needed to not hammer a site. Persist-every-transition + reset-in-flight
  is what makes an MV3 worker kill a non-event: state is always on disk, and the only thing lost — an
  in-flight extraction — is safely retried.
- **Consequences:**
  - Background tabs consume real memory/CPU; hence the 1–5 / global-8 caps.
  - The re-entrancy pattern is subtle: do not add blocking awaits to `drain()`'s outer loop or remove
    the redrain loop (flagged in `docs/reviews/round-1.md`).
  - Extraction correctness depends on detecting "page ready" and on captcha/rate-limit handling
    (`drill-extractor.js` returns `{__blocked: …}`; the pool pauses the job) — see
    `docs/design/02-drill-crawl.md`.
