# 03 — Deferred / non-goals (YAGNI)

Things deliberately **not** built, so scope stays honest and the extension stays simple. Each is a
genuine deferral, not a hidden bug. Reversing any of these is an architectural change → new ADR.

## Build & tooling

- **No build system / bundler / transpiler.** Deliberate — ADR 0001. Adding one is itself an ADR.
- **No automated test suite.** There is no unit/integration/e2e harness; verification is `node
  --check` + `JSON.parse` (CI) plus manual reload testing. This is the largest acknowledged gap
  (`reviews/round-1.md`), left deferred because of the zero-tooling stance, not because it is
  unimportant.
- **No linter / formatter / type checker.** No ESLint, Prettier, or TypeScript.

## Product scope

- **No cloud sync, no accounts, no hosted backend.** All state is local `chrome.storage.local`;
  the only network egress is (a) the pages the user crawls and (b) the optional Telegram Bot API
  call. Sync/accounts would require a server and an auth model — out of scope for a personal tool.
- **No general web scraping.** The crawler follows links in **one** column, **one hop** deep. It is
  not a recursive spider, has no crawl-graph/frontier, and does not paginate detail pages.
- **No auth / login automation.** It reuses the browser's existing session for detail tabs but does
  not perform logins, solve captchas, or manage credentials. A detected captcha/rate-limit **pauses**
  the job for the human (design/02).
- **No proxy rotation / anti-bot evasion.** Politeness + backoff only; no IP rotation or
  fingerprint spoofing.
- **No richer XLSX styling** beyond the injected Excel Table style + frozen header (ADR 0003):
  no conditional formatting, charts, formulas, or multi-sheet-relationship features.
- **No non-Chromium browsers.** Chrome/Chromium **114+** only. The side panel, `DecompressionStream`
  /`CompressionStream`, and MV3 specifics are assumed present; no Firefox/Safari port.
- **No i18n of the UI.** Autopager has multilingual "next / load more" pattern lists, but the
  extension UI itself is not localized.

## Security posture (accepted, not fixed)

- **Telegram token stored in plain text** in `chrome.storage.local` — accepted for a personal tool
  (ADR 0005). No secret vault / encryption at rest.
- **`<all_urls>` host permission** — inherent to "works on any table on any page"; not narrowed to a
  site allowlist. Named honestly in `reviews/round-1.md`.
