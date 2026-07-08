# ADR 0002: Isolated-world `window.__tc*` globals, no ES modules

- **Status:** Accepted — shipped in v1.0.0.
- **Context:** The extension injects several content scripts into every page. They need to share
  state and helpers with each other (detector → extractor → overlay → selector → autopager →
  drill-extractor) and to survive being re-injected. Two mechanisms exist: **ES modules**
  (`"type": "module"` content scripts / dynamic `import()`) or the classic **shared lexical global
  scope** of the extension's isolated world. Content scripts already share one isolated-world global
  object per frame, separate from the page. The service worker faces the analogous choice between
  ES-module workers and `importScripts`.
- **Decision:** **No ES modules anywhere.** Content scripts communicate through `window.__tc*`
  globals; each script is an IIFE that (a) attaches its export as `window.__tcXxx` and (b) guards
  against double-injection with a `window.__tcXxxLoaded` flag and early-returns if already loaded.
  Load order is **enforced by `manifest.json`** (the `content_scripts[].js` array is executed in
  order): `utils/messaging.js` → `utils/url-normalize.js` → `content/detector.js` →
  `extractor.js` → `overlay.js` → `selector.js` → `autopager.js` → `drill-extractor.js`. Shared
  message types and enums live only in `utils/messaging.js` (`MSG`, `CONTENT_MODE`, `EXPORT_FORMAT`,
  `DRILL_STATUS`, `DRILL_ROW_STATUS`) — never hardcoded strings. The service worker uses
  `importScripts(...)` and each background module attaches a `globalThis.__tc*` namespace.
- **Rationale:** MV3 module content scripts and cross-script dynamic imports add complexity and
  timing pitfalls for a set of scripts that always load together in a known order. The global +
  load-order approach is simple, has zero build cost (ADR 0001), and the re-injection guard makes it
  robust: SPA navigations and repeated programmatic injection would otherwise register duplicate
  `MutationObserver`s and event listeners. `importScripts` gives the worker the same ordered,
  no-bundler loading.
- **Consequences:**
  - **Load order is load-bearing.** Reordering the `content_scripts` array or the worker's
    `importScripts` list can break references. Any new content script needs its slot in the array and
    its own `__tcXxxLoaded` guard.
  - No tree-shaking / encapsulation; everything shared is a global on `window` / `globalThis`. Naming
    discipline (`__tc` prefix) prevents collisions with page globals.
  - Runtime diagnostics are just globals in the console (`__tcRunner.inspect()`,
    `__tcPersist.listJobs()`, `__tcMemory.quotaBytes()`).
  - A future move to modules would ripple through every file and the manifest — hence recorded here.
