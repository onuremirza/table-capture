# ADR 0001: No build tooling — vanilla JS, load unpacked

- **Status:** Accepted — shipped in v1.0.0.
- **Context:** A Chrome MV3 extension can run its source files directly; Chrome's "Load unpacked"
  reads `manifest.json` and loads the referenced `.js`/`.css`/`.html` as-is. A bundler, transpiler,
  linter, or test runner would each add a `package.json`, a `node_modules/`, a build step between
  editing a file and seeing it in the browser, and a toolchain to keep current — for a
  single-developer extension whose surface is DOM traversal, `chrome.*` APIs, and a UI.
- **Decision:** Ship **pure vanilla JavaScript with zero build tooling.** No `package.json`, no
  bundler, no transpiler, no linter, no test framework. Source files are exactly what Chrome loads.
  The only "toolchain" is Chrome's own reload button. Verification is a **smoke check**: `node
  --check` on every `.js` file under `background/`, `content/`, `popup/`, `utils/`, plus `JSON.parse`
  on `manifest.json`. This is mirrored in CI (`.github/workflows/ci.yml`).
- **Rationale:** The edit → reload → test loop is instant with no build. There is no framework whose
  features would justify a compile step; MV3 + modern Chrome (114+) already provides everything used
  (`DecompressionStream`, `chrome.sidePanel`, `chrome.alarms`, ES2020 syntax). A `node --check`
  catches the class of error a build would (syntax), without owning a dependency tree. Fewer moving
  parts means fewer supply-chain and version-drift surfaces (the one large dependency, SheetJS, is
  vendored as a single file — see ADR 0003).
- **Consequences:**
  - No transpilation → the code targets the `minimum_chrome_version` (114) directly; nothing polyfills
    older engines, and that is fine (the extension requires 114+).
  - No module bundler forces the isolated-world global-sharing pattern for content scripts (ADR 0002).
  - No automated unit/integration tests. This is a real, acknowledged gap — the mitigation is the
    smoke check + manual reload testing; see `docs/reviews/round-1.md`.
  - Introducing any build step is itself an architectural change and requires a superseding ADR.
