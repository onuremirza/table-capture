# Table Capture Pro — Documentation index

Design notes for a zero-build, vanilla-JavaScript Chrome (Manifest V3) extension that detects HTML
tables, exports them to five formats, and follows links in a column to crawl detail pages. Shipped
at **v1.0.0**. Start with [design/00 — Vision](design/00-vision.md).

## ADRs (`adr/`)

Format: Status / Context / Decision / Rationale / Consequences.

| # | Title |
|---|---|
| [0001](adr/0001-no-build-tooling-vanilla-js.md) | No build tooling — vanilla JS, load unpacked |
| [0002](adr/0002-isolated-world-globals-no-es-modules.md) | Isolated-world `window.__tc*` globals, no ES modules |
| [0003](adr/0003-xlsx-postprocess-inject-tables-and-freeze-panes.md) | Hand-rolled ZIP post-processor for Excel Tables + freeze panes |
| [0004](adr/0004-background-tab-pool-for-drill-crawl.md) | Background tab-pool for the drill-down crawl |
| [0005](adr/0005-telegram-notifications.md) | Telegram Bot API notifications |
| [0006](adr/0006-raise-minimum-chrome-version-to-120.md) | Raise `minimum_chrome_version` to 120 (sub-minute keepalive alarms) |

## Design (`design/`)

- [00 — Vision](design/00-vision.md) · problem, who it's for, scope
- [01 — Architecture](design/01-architecture.md) · four execution contexts, message flow, storage layout
- [02 — Drill-crawl](design/02-drill-crawl.md) · crawl lifecycle, storage keys, resume correctness, captcha/rate-limit
- [03 — Deferred](design/03-deferred.md) · non-goals / YAGNI

## Roadmap & Reviews

- [Roadmap M0→M4](roadmap/README.md) · shipped milestones + future ideas + risks & brakes
- [Review round 1](reviews/round-1.md) · adversarial self-review of real risks
- [Review round 2](reviews/round-2.md) · full multi-dimension file-and-line audit (v1.0.0)

## Process

New architectural decision → new ADR. Deferred idea → `design/03-deferred.md`. Vision change →
`design/00-vision.md`. Review round → `reviews/round-N.md`. No build/test tooling is added without
an ADR — smoke check is `node --check` + `JSON.parse` (mirrored in `.github/workflows/ci.yml`).
