# Plan: find the grid first, then OCR only inside it (plan sheets)

Date: 2026-12-07 · Branch: `feat/quantaboq-ideas` (work on it, **do not commit, do not push**)

## Goal

On plan sheets (sheets with a bubble grid), OCR only the region of the grid instead of the whole
sheet. Grid is found automatically before OCR; the user may confirm or correct it before reading.
Page selection (`PageSelector`) stays exactly as it is. Sheets with no grid (schedules, details,
general notes) are read the way they are read today.

Why: QuantaBOQ stays light because it never OCRs whole sheets; it reads only small crops
(bubble labels: Tesseract `eng`, PSM 7, whitelist `A-Z0-9`, ≤3 chars). We keep our automatic
reading but cut the area we OCR.

## What already exists (reuse, do not rewrite)

- Text layer first: `readTextLayers` / `pageTextToOcr` (`src/pdf/pdfText.ts`, used in
  `extractInBrowser`, `src/pdf/browserPipeline.ts:1000+`). Pages with a real text layer are not OCR'd.
- Vector-lettered pages: `ocrPdfPage` (`src/pdf/pdfOcrPipeline.ts:113`) already OCRs per text line
  (`jobs` from `vectorTextLines`) via `env.readVectorLines`.
- Scan pages: `env.renderPage` → `renderForOcr` → `scanPrep` gives `raster`, `lines`, `circles`
  (`findRings`, `src/pdf/scanPrep.ts:~146`); then `env.readScan(raster)` runs PaddleOCR on the whole page.
- Vector geometry before OCR: `extractSmallStrokes` + `pageGeometry` (`src/pdf/vectorText.ts:161`)
  give `circles`, `hsegs`, `vsegs` (normalized).
  **Check the circle size unit**: vector circles are `c[2]/w`, scan rings are documented as
  `diameter / width`. Make one unit before using both.
- Grid model for the UI: `PageGrid` / `GridAxisLine` (`src/engine/projectTools.ts:~168`),
  edited in `PdfViewer.tsx` (edit/calibrate/crop modes), stored in `pageGrids` in `App.tsx`.
- Bubble detection from a user marquee: `detectBubblePositionsFromProfile` (`projectTools.ts`).
- Sheet number read from the bottom-right corner: `sheetId` (`pdfOcrPipeline.ts:269`, words with
  `x0 > 0.8 && y0 > 0.8`). These words must still be read.

## Phase 1 — find the grid without OCR (pure, tested)

New file `src/pdf/gridRoi.ts` (pure functions only, no DOM):

1. `detectBubbleGrid(circles, hsegs, vsegs)` → `{ x: number[]; y: number[]; bubbles: Circle[] } | null`
   - Candidate bubbles: circles of about the same size (within ±20% of the group median).
   - Vertical gridlines: ≥2 bubbles on one row (same `cy` within half a radius), each with a long
     vertical segment passing through (or ending at) the bubble centre. Horizontal gridlines: same
     with columns and horizontal segments. Need ≥2 lines on each axis, else `null`.
   - The segment check is what rejects pile circles and section marks inside the plan.
   - Two separate grids on one sheet (two bubble rows for vertical lines whose x-ranges do not
     overlap, or a gap > 3× the median bay): return `null` in v1 (read full page) and say why.
2. `gridRoi(grid)` → normalized box: grid extent grown on each side by one median bay of that axis
   (at least 3 bubble diameters), clamped to 0..1.
3. `keepJob(box, roi, bubbles, titleZone)`: keep a text-line job when its centre is in the ROI,
   inside a bubble, or in the title-block zone (`x0 > 0.8 && y0 > 0.8`, same rule as `sheetId`).
   Also keep lines whose height ≥ 1.5× the page's median line height (plan titles such as
   "แปลนคานชั้น 2" sit outside the grid and the reader needs them). No dataset-specific numbers.
4. `cropRaster(raster, box)` and `offsetWords(words, box)` (scan path), round-trip tested.

Tests: `src/pdf/gridRoi.test.ts` (add to the `npm test` list in `package.json`), synthetic inputs:
a clean 3×4 grid; same grid plus pile circles inside (ignored); circles without segments → `null`;
one axis only → `null`; two side-by-side plans → `null`; ROI margins; job filter keeps title-block,
bubble and large-title lines; crop + offset returns words to page coordinates.

## Phase 2 — OCR inside the ROI (`ocrPdfPage`)

- Add optional `env.roi?: 'auto' | 'off' | { x: number[]; y: number[] }` (default `'auto'`).
- Vector path with `readVectorLines`: run `detectBubbleGrid` on the page geometry before OCR; if a
  grid is found, filter `jobs` with `keepJob`. The tesseract-tile path (no `readVectorLines`) stays as is.
- Scan path: after `renderPage`, run `detectBubbleGrid` on `prep.circles` + `prep.lines`; if found,
  OCR `cropRaster(prep.raster, roi ∪ titleZone)` (two crops if they do not touch) and
  `offsetWords` back. No grid → whole page as today. The tesseract fallback path stays as is.
- Return `roi?: { box; areaFrac; reason }` on the page result and log it in `perPage` / `processLog`
  so `ReadingLog` shows "อ่านเฉพาะกรอบกริด (NN% ของหน้า)" or why the full page was read.
- Geometry (`rects`, `hsegs`, `vsegs`, `circles`) is still taken from the whole page.
- OCR cache: the key already carries the code identity (`OCR_ID`). A user-given grid (phase 3)
  must also change the key (append a short hash of the grid), or skip the cache for that page.

## Phase 3 — let the user track the grid before reading (optional step)

- After pages are chosen in `PageSelector` (unchanged), add one optional button
  "ตรวจกริดก่อนอ่าน". For each chosen page: run the phase-1 detection (vector: operator list;
  scan: render + scanPrep), show the page in `PdfViewer` with the found lines in edit mode.
  Per page the user picks: ใช้กริดนี้ (possibly after dragging lines) · อ่านเต็มหน้า.
  Skipping the step = `'auto'` for every page.
- Pass the answers as `opts.gridHints: Record<number, { x: number[]; y: number[] } | 'full'>`
  into `extractInBrowser` → `env.roi` per page.
- A confirmed grid also seeds `pageGrids[page]` (positions; labels from phase 4; distances stay 0
  until calibrated — never invent spacings).

## Phase 4 — read bubble labels (crop per bubble)

- For each bubble: crop its box (vector: rasterize the strokes inside the circle; scan: crop the
  raster), binarize, OCR with Tesseract `eng`, PSM 7, whitelist `A-Z0-9`, keep ≤3 chars.
  Reuse the existing Tesseract worker setup in `browserPipeline.ts` (separate worker or
  `setParameters` around the call; do not change the parameters of workers used elsewhere).
- Labels go into the phase-3 grid and `pageGrids`. Unread label = empty, shown for the user to type.

## Rules (from `CLAUDE.md` / `AGENTS.md` of this repo)

- Minimal change that is complete; reuse existing helpers; no new dependency.
- Reader rules stay general: no constants tuned to one drawing set.
- A value the drawing did not give is never passed off as read.
- While coding run only `npm test`, `npx tsc --noEmit`, `npm run build`.
- When phases 1–2 are finished (they change OCR in `src/pdf/`), run once:
  `FULL_BOQ=1 npx tsx scripts/check_ocr_current.ts` (~10 min). Never `--write-baseline`.
  If it reports a regression, make `'off'` the default (ROI behind a setting) and report the numbers.
- Do not render PDFs or re-OCR sets beyond that one check. Do not commit or push.
  Do not touch files outside this repo.

## Done when

- `npx tsc --noEmit`, `npm test`, `npm run build` pass; new tests cover phase-1 logic.
- `check_ocr_current.ts` passes with ROI on (or ROI is off by default with the failing numbers reported).
- Report: files changed, per-page OCR time before/after from the `[StructBOQ timing]` log of the
  check run, pages that fell back to full page and why, anything skipped.
