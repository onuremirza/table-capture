# Review round 1 — v1.0.0

Adversarial self-review of the shipped v1.0.0 extension. The goal is to name the real risks honestly
rather than to claim the code is hardened — this is a portfolio-grade, personal-use tool, not a
security product. Findings are graded **Critical / Major / Minor**. Nothing here is a
data-loss-in-the-happy-path bug; they are breadth, maintenance, and correctness-under-stress risks.

## Critical

### C1 — No automated tests anywhere
There is no unit, integration, or e2e suite (ADR 0001 / design/03). Regressions in detection,
extraction (rowspan/colspan grid), URL normalization, the XLSX ZIP post-processor, or the drill-crawl
state machine are caught **only** by manual reload testing. The most intricate code (the OPC/ZIP
rewrite and the tab-pool re-entrancy) is exactly where a silent regression would hide, and there is
no guardrail beyond `node --check` (syntax only).
**Disposition:** accepted gap for v1.0.0; smoke check in CI is the floor. First candidate for future
work (roadmap) — even golden-file tests for detector/extractor/url-normalize/XLSX output would retire
most of this risk.

## Major

### J1 — `<all_urls>` permission breadth
Content scripts inject at `document_end` on **every** page, and `host_permissions` is `<all_urls>`.
This is the widest possible content-script surface: a bug in a content script runs on every site the
user visits, and the permission prompt is maximally scary. It is inherent to "detect tables on any
page," but it is not narrowed (no activeTab-first model, no host allowlist).
**Disposition:** inherent to the product and documented (design/03); mitigation is that nothing is
exfiltrated — the only egress is pages the user explicitly crawls and the optional Telegram call.
Narrowing the scope is a roadmap idea.

### J2 — XLSX post-processor complexity / maintenance
The Excel-Tables + freeze-panes feature is a hand-rolled OPC/ZIP rewrite: manual XML injection into
`[Content_Types].xml` / `sheetN.xml` / rels, a hand-written CRC32, and hand-built local-file/central-
directory/EOCD records (ADR 0003). It is correct today but brittle: a SheetJS upgrade that changes
the workbook's internal layout, or an edge-case worksheet, can produce a subtly corrupt file that
only Excel will reject.
**Disposition:** the lib is pinned to the vendored file and its output shape; the standing invariant
is "revalidate the post-processor before any lib swap." Would benefit most from a golden-file test
(ties into C1).

### J3 — Drill-crawl re-entrancy correctness
The tab-pool's `drain()` relies on a `draining` + `redrainPending` flag pair, per-slot `setTimeout`
politeness, a `backoffUntil` map, and a live-settings path that fires `drain()` twice to beat an
await-chain race (design/02). This is genuinely concurrent logic in a single-threaded but
async-interleaved worker that can be killed at any await. The correctness argument (persist every
transition + idempotent `resetInFlight`) is sound, but the invariants are subtle and easy to break
with a careless edit ("just add an await here").
**Disposition:** documented as a hard invariant (ADR 0004, design/02). No behavioral bug
found; the risk is future-edit regression, which loops back to C1.

## Minor

### m4 — MutationObserver performance on huge/dynamic pages
Detection rescans on a 500 ms-debounced `MutationObserver` over the whole document. On very large or
churny pages (infinite feeds, heavy SPAs) the periodic full rescan could add measurable cost.
**Disposition:** mitigated by the debounce, by re-emitting `TABLES_LIST` only when table IDs change,
and by re-merging (not re-scanning) manual tables. Acceptable; no evidence of a real hang.

### m5 — Telegram token stored in plain text
`settings:telegram` holds the bot token + chat ID unencrypted in `chrome.storage.local` (ADR 0005).
Anyone with local profile access can read it, and a compromised content-script context that could
reach storage would leak it.
**Disposition:** accepted for a personal tool and stated up front (README, design/03). Not a shared
secret; the mitigation is scope, not encryption.

### m6 — Detection heuristics are DOM-fragile
The `div`-grid heuristic (≥70% similar children) and ARIA detection depend on site markup and can
misfire (false positives on card grids, misses on unusual structures).
**Disposition:** by design there are four independent strategies plus a manual right-click fallback,
so a heuristic miss is recoverable by the user rather than a dead end.

## Outcome

No happy-path data-loss bug found. The dominant theme is **C1 (no tests)**, which amplifies J2 and J3
(the two most intricate subsystems have no regression net). The breadth risks (J1, m5) are inherent
and honestly documented rather than fixed. Recommended next investment: golden-file tests for
detector / extractor / url-normalize / XLSX output — the single highest-leverage item, retiring most
of C1/J2/J3's residual risk.
