# ADR 0006: Raise `minimum_chrome_version` to 120

- **Status:** Accepted — shipped in v1.0.0.
- **Context:** The drill-down crawl keepalive depends on a **sub-minute** alarm. During an active
  crawl the scheduler keeps the MV3 service worker awake with a periodic tick —
  `chrome.alarms.create('tc-crawl-tick', { periodInMinutes: 0.5 })` (`background/scheduler.js`,
  `TICK_PERIOD_MIN = 0.5`, i.e. every 30 s). This is deliberately shorter than the MV3 service
  worker's ~30 s idle shutdown so the worker stays alive to dispatch, persist, and resume rows.
  Chrome only honours `periodInMinutes` values below `1` **from Chrome 120 onward**; on Chrome
  114–119 the value is silently **clamped to 1 minute**. The manifest previously declared
  `minimum_chrome_version: 114`.
- **Decision:** Bump `manifest.json` `minimum_chrome_version` from **114** to **120**.
- **Rationale:** On 114–119 the tick would fire at most once per minute while the service worker
  idle-kills at roughly 30 s, so the worker dies **between** ticks. The whole keepalive /
  crash-resume design then degrades silently on exactly the minimum supported Chrome: crawls stall
  when the worker is torn down and only limp forward on the next external wake. Declaring 120 as the
  floor makes the runtime guarantee (`periodInMinutes: 0.5` is respected) match the manifest instead
  of failing quietly below it. Chrome 120 shipped in late 2023 and is comfortably old, so the raised
  floor excludes essentially no current users. This was surfaced as **HI-2** in
  `docs/reviews/round-2.md`.
- **Consequences:**
  - Chrome 114–119 can no longer load the extension (`minimum_chrome_version` enforced by Chrome).
    Given 120's age this is an acceptable trade for a correct keepalive.
  - The 0.5-minute tick is now a supported invariant, not a best-effort value; keep it under the
    ~30 s idle-kill window. Do not lower the floor below 120 without revisiting the keepalive
    mechanism.
  - The other Chrome-120-era primitives the extension already relies on (`chrome.sidePanel`,
    `DecompressionStream`/`CompressionStream`) are equally guaranteed under this floor.
  - Docs that cited "Chrome 114+" as the current requirement were updated to 120 (README, ,
    `design/00`, `design/01`, `design/03`, ADR 0001, ADR 0003). `reviews/round-1.md` and
    `reviews/round-2.md` are left as historical snapshots.
