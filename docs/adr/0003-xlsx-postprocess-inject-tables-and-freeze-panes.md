# ADR 0003: Hand-rolled ZIP post-processor for Excel Tables + freeze panes

- **Status:** Accepted — shipped in v1.0.0.
- **Context:** XLSX export uses a vendored community build of SheetJS (`lib/xlsx.full.min.js`,
  ~950 KB). That build writes worksheet cells and column widths but **does not emit** two things a
  polished export needs: formal **Excel Tables** (`!tables` — the banded, filterable table object
  with a `tableStyle`) and **freeze panes** (`!views` — a frozen header row). Those are only in
  SheetJS Pro. Rewriting the whole export against a different library, or paying for Pro, was not
  wanted; the community build is otherwise sufficient and is a single vendored file (ADR 0001).
- **Decision:** Generate the workbook with community SheetJS, then **post-process the XLSX ZIP by
  hand** inside `service-worker.js`:
  1. Open the produced XLSX (a ZIP) with the native **`DecompressionStream`** (`deflate-raw`).
  2. Inject `xl/tables/tableN.xml` (style `TableStyleMedium2`) and
     `xl/worksheets/_rels/sheetN.xml.rels`; register the content types in `[Content_Types].xml`; and
     patch `sheetN.xml` to add `<tableParts>` and a `<sheetViews>` with a frozen header pane.
  3. Re-zip with a hand-written ZIP writer (local file headers / central directory / EOCD) using a
     hand-rolled **CRC32** and **`CompressionStream`**.
  Numbers are also coerced to real numeric cells (`t:'n'`) for the common locale/format shapes:
  `1.234,56` (TR), `1,234.56` (EN), `$1,200`, `%12`. CSV export carries a UTF-8 BOM; XLSX columns
  auto-size clamped to 8–60 chars.
- **Rationale:** The two missing features are pure XML/OPC additions on top of a valid workbook —
  exactly the kind of thing a targeted ZIP rewrite can do without a heavier library. The needed
  primitives (`DecompressionStream`/`CompressionStream`) are native in Chrome 114+, so this adds no
  dependency. The result is a genuine Excel Table with filter arrows and a frozen header — the main
  quality gap between a free and a paid export.
- **Consequences:**
  - The XLSX library is **pinned to this vendored version and its output shape.** Swapping SheetJS,
    or upgrading it such that its OPC layout changes, can break the injection. The invariant: don't
    change the lib without re-validating (and if needed restructuring) the ZIP post-processor.
  - The post-processor is intricate (manual OPC XML, CRC32, ZIP structures) and is a maintenance and
    correctness hotspot — flagged in `docs/reviews/round-1.md`.
  - Only the subset of table/freeze features actually emitted is supported; richer styling is out of
    scope (`docs/design/03-deferred.md`).

## Vendored SheetJS version (CQ-M3)

- **Pinned version:** SheetJS Community Build **0.20.3** (`lib/xlsx.full.min.js`; header banner
  `/*! xlsx.js (C) 2013-present SheetJS -- http://sheetjs.com */`). Source:
  <https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js>.
- **Why we post-process it:** this build emits worksheet cells and column widths only — no formal
  Excel Tables (`!tables`) and no freeze panes (`!views`) — so the hand-rolled ZIP rewrite above
  injects them. The post-processor is coupled to the OPC layout **this exact version** emits.
- **Security note:** 0.20.3 is patched for CVE-2023-30533 and CVE-2024-22363, and this extension
  never calls the vulnerable `XLSX.read` path — only `XLSX.write`.
- **Re-verify checklist on any lib swap/upgrade:** confirm the version banner; re-run an XLSX export
  and open it in Excel to confirm the banded Table + frozen header still appear; diff the produced
  `[Content_Types].xml` / `xl/worksheets/sheetN.xml` structure against what the injector expects.
