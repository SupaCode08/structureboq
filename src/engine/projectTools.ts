/**
 * Pure helpers for project archive (.structboq.json), floor cloning,
 * private vs. government pricing summary, and 2D click-to-place member creation.
 */
import type { BOQProjectResult, ExtractedMember, FactorFParams, MaterialSpecs } from './qsEngine';
import type { ReviewLogEntry } from './reviewLog';
import type { GridAxisMark, PlanInstance, SheetReading } from './sheetMerge';

export interface PrivatePricingConfig {
  mode: 'gov' | 'private';
  overheadPct: number;
  profitPct: number;
  vatPct: number;
}

export const DEFAULT_PRIVATE_PRICING: PrivatePricingConfig = {
  mode: 'gov',
  overheadPct: 10,
  profitPct: 8,
  vatPct: 7,
};

export interface PrivateBidSummary {
  directCostThb: number;
  overheadThb: number;
  profitThb: number;
  subtotalThb: number;
  vatThb: number;
  grandTotalThb: number;
}

const clampPct = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 0);

/** Compute private-sector bid breakdown (Direct + Overhead + Profit + VAT). */
export function computePrivateBid(directCostThb: number, cfg: PrivatePricingConfig): PrivateBidSummary {
  const direct = Number.isFinite(directCostThb) && directCostThb > 0 ? directCostThb : 0;
  const oh = clampPct(cfg.overheadPct);
  const pf = clampPct(cfg.profitPct);
  const vat = clampPct(cfg.vatPct);
  const overheadThb = direct * (oh / 100);
  const profitThb = (direct + overheadThb) * (pf / 100);
  const subtotalThb = direct + overheadThb + profitThb;
  const vatThb = subtotalThb * (vat / 100);
  const grandTotalThb = subtotalThb + vatThb;
  return {
    directCostThb: Number(direct.toFixed(2)),
    overheadThb: Number(overheadThb.toFixed(2)),
    profitThb: Number(profitThb.toFixed(2)),
    subtotalThb: Number(subtotalThb.toFixed(2)),
    vatThb: Number(vatThb.toFixed(2)),
    grandTotalThb: Number(grandTotalThb.toFixed(2)),
  };
}

/** Distinct non-empty floor levels present in members. */
export function listMemberLevels(members: ExtractedMember[]): string[] {
  const seen = new Set<string>();
  for (const m of members) {
    const lv = (m.level || '').trim();
    if (lv) seen.add(lv);
  }
  return [...seen];
}

/** Clone all members from one floor level to a new target floor level. */
export function cloneFloorMembers(
  members: ExtractedMember[],
  fromLevel: string,
  toLevel: string,
): ExtractedMember[] {
  const src = fromLevel.trim();
  const dst = toLevel.trim();
  if (!src || !dst || src === dst) return [];
  const matches = members.filter(m => (m.level || '').trim() === src);
  return matches.map(m => ({
    ...m,
    level: dst,
    review: undefined,
    rebarSets: m.rebarSets ? m.rebarSets.map(s => ({ ...s })) : undefined,
    provenance: m.provenance
      ? {
          ...m.provenance,
          fieldSources: { ...m.provenance.fieldSources },
          evidence: (m.provenance.evidence || []).map(e => ({ ...e, label: `${e.label} (โคลนจาก ${src})` })),
          conflicts: m.provenance.conflicts ? [...m.provenance.conflicts] : undefined,
        }
      : undefined,
  }));
}

export interface ProjectArchive {
  format: 'structboq-project';
  version: 1;
  savedAt: string;
  projectName: string;
  members: ExtractedMember[];
  materialSpecs?: MaterialSpecs;
  factorFParams?: FactorFParams;
  privatePricing?: PrivatePricingConfig;
  reviewLog?: ReviewLogEntry[];
  /** Optional embedded source PDF bytes (base64) so reopening restores the drawing viewer */
  pdfFileName?: string;
  pdfBase64?: string;
  /** Optional per-page interactive gridlines (positions + calibrated distances) */
  pageGrids?: PageGridMap;
}

/** Latest work kept in this browser's IndexedDB so a closed tab or crash can be restored (archive without PDF + raw PDF bytes). */
export interface ProjectBackup {
  savedAt: string;
  projectName: string;
  memberCount: number;
  /** serializeProjectArchive output without pdfBase64 */
  raw: string;
  pdfFileName?: string;
  /** old backups: the drawing inline (newer ones keep it once in the PDF store under pdfKey) */
  pdfBytes?: Uint8Array;
  pdfKey?: string;
}

/** Drawings in the backup PDF store that no backup slot points to any more. */
export const unusedBackupPdfs = (backups: (ProjectBackup | undefined)[], keys: string[]) => {
  const used = new Set(backups.map(b => b?.pdfKey));
  return keys.filter(k => !used.has(k));
};

/** Chunked Uint8Array -> base64 (safe for multi-MB PDFs without call-stack overflow). */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/** Base64 -> ArrayBuffer for PDF.js loadPdf(). */
export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function serializeProjectArchive(data: Omit<ProjectArchive, 'format' | 'version' | 'savedAt'>): string {
  const archive: ProjectArchive = {
    format: 'structboq-project',
    version: 1,
    savedAt: new Date().toISOString(),
    ...data,
  };
  return JSON.stringify(archive, null, 2);
}

export function parseProjectArchive(raw: string): ProjectArchive {
  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('ไฟล์โปรเจกต์ไม่ใช่ JSON ที่ถูกต้อง');
  }
  if (!parsed || parsed.format !== 'structboq-project' || parsed.version !== 1) {
    throw new Error('ไม่รองรับรูปแบบไฟล์โปรเจกต์นี้ (ต้องเป็น .structboq.json v1)');
  }
  if (!Array.isArray(parsed.members)) {
    throw new Error('ไฟล์โปรเจกต์ไม่มีรายการชิ้นส่วน (members)');
  }
  const validTypes = new Set(['FOOTING', 'COLUMN', 'BEAM', 'SLAB', 'STAIR', 'WALL', 'DOOR', 'WINDOW', 'FINISH']);
  for (let i = 0; i < parsed.members.length; i++) {
    const m = parsed.members[i];
    if (!m || typeof m.tag !== 'string' || !m.tag.trim() || !validTypes.has(m.memberType)) {
      throw new Error(`ชิ้นส่วนลำดับที่ ${i + 1} มีข้อมูล tag หรือ memberType ไม่ถูกต้อง`);
    }
  }
  if (parsed.privatePricing && typeof parsed.privatePricing === 'object') {
    const p = parsed.privatePricing;
    parsed.privatePricing = {
      mode: p.mode === 'private' ? 'private' : 'gov',
      overheadPct: clampPct(Number(p.overheadPct)),
      profitPct: clampPct(Number(p.profitPct)),
      vatPct: clampPct(Number(p.vatPct)),
    };
  }
  return parsed as ProjectArchive;
}

export interface GridAxisLine {
  label: string;
  /** Normalized coordinate on THIS page: 0..1 (x for vertical, y for horizontal) */
  pos: number;
  /** Real-world cumulative distance from the first line in meters */
  offsetM: number;
  /** From a bubble crop: true = sits on the gridline drawn on the sheet, false = only the bubble middle was found */
  onDrawnLine?: boolean;
  /** which plan of the page the line belongs to, when plans drawn side by side (or stacked) each have their own lines on this axis */
  plan?: number;
}

export interface PageGrid {
  /** Vertical gridlines (e.g. 1, 2, 3) sorted left-to-right */
  x: GridAxisLine[];
  /** Horizontal gridlines (e.g. A, B, C, D) sorted top-to-bottom */
  y: GridAxisLine[];
}

export type PageGridMap = Record<number, PageGrid>;

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.max(0.02, Math.min(0.98, Number(v.toFixed(5)))) : 0.5);

/** Create a starter gridline layout so users can align immediately on any PDF page (even without OCR). */
// spacing stays 0 (shown as "?") until the user enters a distance: no guessed bay size
export function createDefaultPageGrid(): PageGrid {
  return {
    x: [
      { label: '1', pos: 0.25, offsetM: 0 },
      { label: '2', pos: 0.5, offsetM: 0 },
      { label: '3', pos: 0.75, offsetM: 0 },
    ],
    y: [
      { label: 'A', pos: 0.25, offsetM: 0 },
      { label: 'B', pos: 0.42, offsetM: 0 },
      { label: 'C', pos: 0.58, offsetM: 0 },
      { label: 'D', pos: 0.75, offsetM: 0 },
    ],
  };
}

/** Deep clone a PageGrid when copying layout from another page. */
export function copyGridToPage(source: PageGrid): PageGrid {
  return {
    x: source.x.map(l => ({ ...l })),
    y: source.y.map(l => ({ ...l })),
  };
}

/**
 * Grid bubbles inside a box the user dragged over one row (axis 'x') or column (axis 'y') of bubbles.
 * `dark` is the box's pixels, 1 = ink, row by row (w x h). Returns, in box pixels, each bubble's middle along the axis
 * (`c`, pixel centres at i + 0.5), its radius `r` and its middle across the box (`across`).
 * A line across the box at a ring cuts ink at least twice (both arcs) whatever the ink weight, so candidates are the
 * stretches cut 2+ times. Each must be round: ink on a circle of about its half width all around, at the best spot
 * across the box. The circle's middle is the center whatever the digit inside leans to; dimension text, ticks and
 * lines between the bubbles are not round and are dropped.
 */
export function detectBubblesInCrop(dark: Uint8Array, w: number, h: number, axis: 'x' | 'y'): { c: number; r: number; across: number }[] {
  const n = axis === 'x' ? w : h;
  const m = axis === 'x' ? h : w;
  if (n < 8 || m < 4) return [];
  const at = (i: number, j: number) => (i < 0 || j < 0 || i >= n || j >= m ? 0 : axis === 'x' ? dark[j * w + i] : dark[i * w + j]);
  const cuts = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) if (at(i, j) && !at(i, j - 1)) cuts[i]++;
  const mergeGap = Math.max(1, Math.round(n * 0.01)); // a broken arc on a scan
  const runs: [number, number][] = [];
  for (let i = 0, start = -1; i <= n; i++) {
    const on = i < n && cuts[i] >= 2;
    if (on && start === -1) start = i;
    if (!on && start !== -1) {
      const prev = runs[runs.length - 1];
      if (prev && start - prev[1] - 1 <= mergeGap) prev[1] = i - 1;
      else runs.push([start, i - 1]);
      start = -1;
    }
  }
  // ink near the circle, at 24 points; the ring line is about 1/40 of the radius thick or more
  const nearInk = (i: number, j: number, t: number) => {
    for (let di = -t; di <= t; di++) for (let dj = -t; dj <= t; dj++) if (at(Math.round(i) + di, Math.round(j) + dj)) return true;
    return false;
  };
  const round = (c: number, r: number) => {
    const t = Math.max(1, Math.round(r / 12));
    let best = 0, bestJ = 0;
    for (let cj = Math.ceil(r); cj <= m - 1 - r; cj++) {
      let hit = 0;
      for (let k = 0; k < 24; k++) if (nearInk(c + r * Math.cos((k * Math.PI) / 12), cj + r * Math.sin((k * Math.PI) / 12), t)) hit++;
      if (hit / 24 > best) { best = hit / 24; bestJ = cj; }
    }
    return [best, bestJ];
  };
  const found: { c: number; r: number; across: number }[] = [];
  for (const [a, b] of runs) {
    if (b - a < 4) continue;
    // the run may hold a line end or tick next to the ring: fit the circle near its middle and half width
    const step = Math.max(1, Math.round((b - a) / 50));
    let best = 0, fit = { c: 0, r: 0, across: 0 };
    for (let dc = -2 * step; dc <= 2 * step; dc += step) for (let dr = -2 * step; dr <= step; dr += step) {
      const c = (a + b) / 2 + dc, r = (b - a) / 2 + dr;
      if (r < 2) continue;
      const [sc, cj] = round(c, r);
      if (sc > best) { best = sc; fit = { c: c + 0.5, r, across: cj + 0.5 }; }
    }
    if (best >= 0.8) found.push(fit);
  }
  return found;
}

/**
 * The gridline drawn from a bubble: within the bubble's radius `r` of its middle `c` (pixels along the axis), the
 * pixel lines that stay inked over most of the stretch from the ring edge out to 5 radii on either side. Dash-dot
 * gridlines pass (about 70% ink). Returns the middle of that line's thickness, or null when no gridline is drawn there.
 */
export function snapToDrawnLine(dark: Uint8Array, w: number, h: number, axis: 'x' | 'y', c: number, across: number, r: number): number | null {
  const n = axis === 'x' ? w : h;
  const m = axis === 'x' ? h : w;
  const at = (i: number, j: number) => (i < 0 || j < 0 || i >= n || j >= m ? 0 : axis === 'x' ? dark[j * w + i] : dark[i * w + j]);
  const inkShare = (i: number) => {
    let best = 0;
    for (const dir of [-1, 1]) {
      const from = Math.round(across + dir * (r + 2));
      const len = Math.min(Math.round(5 * r), dir > 0 ? m - 1 - from : from);
      if (len < r) continue; // too little of the sheet around the bubble to tell
      let ink = 0;
      for (let k = 0; k <= len; k++) {
        const j = from + dir * k;
        // 3px tolerance handles 1px scan skew on thin dash-dot gridlines
        if (at(i, j) || at(i - 1, j) || at(i + 1, j)) ink++;
      }
      best = Math.max(best, ink / (len + 1));
    }
    return best;
  };
  // each band of inked pixel lines is one drawn line; keep the one nearest the bubble middle
  let best: number | null = null;
  for (let i = Math.floor(c - r), hi = Math.ceil(c + r); i <= hi; i++) {
    if (inkShare(i) < 0.38) continue;
    let j = i;
    while (j + 1 <= hi && inkShare(j + 1) >= 0.38) j++;
    const mid = (i + j) / 2 + 0.5;
    if (best === null || Math.abs(mid - c) < Math.abs(best - c)) best = mid;
    i = j;
  }
  return best;
}

/** Merge newly cropped bubble positions into an existing (or empty) PageGrid axis.
 * Supports multiple plans on the SAME page: if the new crop is spatially disjoint from existing plan(s),
 * existing plan(s) are preserved and the new crop is added as a separate plan with independent calibration.
 */
export function mergeDetectedGridAxis(
  prev: PageGrid | undefined,
  axis: 'x' | 'y',
  positions: number[],
  onDrawnLine?: boolean[],
): PageGrid {
  const validIdx = positions.map((_, i) => i).filter(i => Number.isFinite(positions[i]));
  if (validIdx.length === 0) return prev ? copyGridToPage(prev) : { x: [], y: [] };
  const order = validIdx.sort((a, b) => positions[a] - positions[b]);
  const sorted = order.map(i => positions[i]);
  const prevAxis = prev?.[axis] || [];

  // Group existing lines by plan id so two plans on the same page stay independent
  const byPlan = new Map<number, GridAxisLine[]>();
  for (const l of prevAxis) {
    const pid = l.plan ?? 0;
    const arr = byPlan.get(pid) || [];
    arr.push(l);
    byPlan.set(pid, arr);
  }

  const pad = sorted.length > 1 ? Math.min(0.04, (sorted[sorted.length - 1] - sorted[0]) / (sorted.length - 1) / 3) : 0.02;
  const cropMin = sorted[0] - pad;
  const cropMax = sorted[sorted.length - 1] + pad;
  const overlapsCrop = (group: GridAxisLine[]) => {
    const gMin = Math.min(...group.map(l => l.pos));
    const gMax = Math.max(...group.map(l => l.pos));
    return !(cropMax < gMin || cropMin > gMax);
  };

  const overlappingPids = [...byPlan.entries()].filter(([, grp]) => overlapsCrop(grp)).map(([pid]) => pid);
  const nonOverlappingPids = [...byPlan.entries()].filter(([, grp]) => !overlapsCrop(grp)).map(([pid]) => pid);

  const hasMultiplePlans = nonOverlappingPids.length > 0 || prevAxis.some(l => l.plan !== undefined);
  const others: GridAxisLine[] = nonOverlappingPids.flatMap(pid =>
    (byPlan.get(pid) || []).map(l => ({ ...l, ...(hasMultiplePlans ? { plan: pid } : {}) })),
  );
  const old = overlappingPids.length === 1 ? byPlan.get(overlappingPids[0]) : undefined;
  const targetPlan = !hasMultiplePlans
    ? undefined
    : overlappingPids.length > 0
      ? overlappingPids[0]
      : Math.max(-1, ...byPlan.keys()) + 1;

  // Re-cropping the same plan with the same bubble count keeps user-entered labels and calibrated distances
  const keep = old && old.length === sorted.length ? [...old].sort((a, b) => a.pos - b.pos) : null;
  const lines: GridAxisLine[] = [...others, ...sorted.map((pos, i) => ({
    label: keep ? keep[i].label : axis === 'x' ? String(i + 1) : String.fromCharCode(65 + (i % 26)),
    pos: clamp01(pos),
    offsetM: keep ? keep[i].offsetM : 0,
    ...(targetPlan !== undefined ? { plan: targetPlan } : {}),
    ...(onDrawnLine ? { onDrawnLine: onDrawnLine[order[i]] } : {}),
  }))].sort((a, b) => a.pos - b.pos);
  return {
    x: axis === 'x' ? lines : (prev?.x ? prev.x.map(l => ({ ...l })) : []),
    y: axis === 'y' ? lines : (prev?.y ? prev.y.map(l => ({ ...l })) : []),
  };
}

/** Shift all gridlines on a single page by (dx, dy) in normalized [0..1] coordinates. */
export function shiftPageGrid(grid: PageGrid, dx: number, dy: number): PageGrid {
  return {
    x: grid.x.map(l => ({ ...l, pos: clamp01(l.pos + dx) })).sort((a, b) => a.pos - b.pos),
    y: grid.y.map(l => ({ ...l, pos: clamp01(l.pos + dy) })).sort((a, b) => a.pos - b.pos),
  };
}

/**
 * Calibrate real-world gridline spacing by selecting two lines on the same axis and entering distanceM.
 * - rescaleAll = true (default): computes meters/pixel from the selected pair and rescales EVERY line on that axis proportionally.
 * - rescaleAll = false (adjacent pair only): sets exact span between those two lines and shifts subsequent offsets
 *   (falls back to rescaling when the axis has no spacing yet).
 */
export function calibrateGridPairDistance(
  grid: PageGrid,
  axis: 'x' | 'y',
  idxA: number,
  idxB: number,
  distanceM: number,
  rescaleAll = true,
): PageGrid {
  if (!Number.isFinite(distanceM) || distanceM <= 0) return grid;
  const all = grid[axis].map(l => ({ ...l })).sort((a, b) => a.pos - b.pos);
  if (Math.min(idxA, idxB) < 0 || Math.max(idxA, idxB) >= all.length || idxA === idxB) return grid;
  // distances are measured within one plan: each plan's lines count from its own first line
  const plan = all[idxA].plan ?? 0;
  if ((all[idxB].plan ?? 0) !== plan) return grid;
  const lines = all.filter(l => (l.plan ?? 0) === plan);
  const lo = lines.indexOf(all[Math.min(idxA, idxB)]);
  const hi = lines.indexOf(all[Math.max(idxA, idxB)]);

  // an axis with no spacing yet (all offsets equal) can only be scaled from the picked pair
  const calibrated = lines.some(l => l.offsetM !== lines[0].offsetM);
  if (!rescaleAll && hi - lo === 1 && calibrated) {
    const oldSpan = Math.abs(lines[hi].offsetM - lines[lo].offsetM);
    const delta = distanceM - oldSpan;
    for (let i = hi; i < lines.length; i++) {
      lines[i].offsetM = Number((lines[i].offsetM + delta).toFixed(3));
    }
  } else {
    const pxSpan = Math.abs(lines[hi].pos - lines[lo].pos);
    if (pxSpan < 1e-4) return grid;
    const mPerUnit = distanceM / pxSpan;
    // Architectural gridlines follow 5 cm (0.05 m) modules; snapping pixel-scaled bays within ±1% (1.5–2.4 cm)
    // removes scan jitter (e.g. 2.98 / 2.99 / 1.01 -> 3.00 / 1.00) while keeping exact user-typed distances intact.
    const snapBay = (v: number) => {
      const mod = Math.round(v * 20) / 20;
      const tol = Math.min(0.024, Math.max(0.015, v * 0.01));
      return Math.abs(v - mod) <= tol ? mod : Number(v.toFixed(3));
    };
    const spans = lines.slice(0, -1).map((l, i) => {
      if (hi - lo === 1 && i === lo) return Number(distanceM.toFixed(3));
      return snapBay((lines[i + 1].pos - l.pos) * mPerUnit);
    });
    // Guarantee the user-entered pair [lo..hi] always sums to exact distanceM
    const pairSum = spans.slice(lo, hi).reduce((s, v) => s + v, 0);
    const residual = Number((distanceM - pairSum).toFixed(3));
    if (Math.abs(residual) > 1e-4 && hi > lo) {
      let widest = lo;
      for (let i = lo + 1; i < hi; i++) if (spans[i] > spans[widest]) widest = i;
      spans[widest] = Number((spans[widest] + residual).toFixed(3));
    }
    lines[0].offsetM = 0;
    for (let i = 0; i < spans.length; i++) {
      lines[i + 1].offsetM = Number((lines[i].offsetM + spans[i]).toFixed(3));
    }
  }
  return axis === 'x' ? { ...grid, x: all } : { ...grid, y: all };
}

/** Fit the reading's grid offsets (m) to page positions from its placed instances; a map is null where it cannot be fitted. */
function fitReadingGrid(reading?: SheetReading) {
  const gx = reading?.grid?.x || [];
  const gy = reading?.grid?.y || [];
  if (gx.length < 2 || gy.length < 2) return null;

  const xByLabel = new Map(gx.map(m => [m.label.toUpperCase(), m.offset_m]));
  const yByLabel = new Map(gy.map(m => [m.label.toUpperCase(), m.offset_m]));
  const xPairs: [number, number][] = [];
  const yPairs: [number, number][] = [];

  for (const inst of reading?.instances || []) {
    if (!inst.box_2d || inst.box_2d.length !== 4 || !inst.from_grid) continue;
    const cx = (inst.box_2d[1] + inst.box_2d[3]) / 2000;
    const cy = (inst.box_2d[0] + inst.box_2d[2]) / 2000;
    const parts = inst.from_grid.toUpperCase().split('/');
    if (parts.length !== 2) continue;
    if (!inst.to_grid || inst.to_grid === inst.from_grid) {
      const xo = xByLabel.get(parts[0]) ?? xByLabel.get(parts[1]);
      const yo = yByLabel.get(parts[1]) ?? yByLabel.get(parts[0]);
      if (xo !== undefined) xPairs.push([xo, cx]);
      if (yo !== undefined) yPairs.push([yo, cy]);
    }
  }

  const fitAxis = (pairs: [number, number][]) => {
    if (pairs.length < 2) return null;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const [m, p] of pairs) { sx += m; sy += p; sxx += m * m; sxy += m * p; }
    const n = pairs.length;
    const den = n * sxx - sx * sx;
    if (Math.abs(den) < 1e-6) return null;
    const a = (n * sxy - sx * sy) / den;
    const b = (sy - a * sx) / n;
    if (Math.abs(a) < 1e-4) return null;
    return (offsetM: number) => a * offsetM + b;
  };
  return { gx, gy, mapX: fitAxis(xPairs), mapY: fitAxis(yPairs) };
}

const gridFromMaps = (gx: { label: string; offset_m: number }[], gy: { label: string; offset_m: number }[], mapX: (m: number) => number, mapY: (m: number) => number): PageGrid => ({
  x: gx.map(m => ({ label: m.label, pos: clamp01(mapX(m.offset_m)), offsetM: m.offset_m })).sort((a, b) => a.pos - b.pos),
  y: gy.map(m => ({ label: m.label, pos: clamp01(mapY(m.offset_m)), offsetM: m.offset_m })).sort((a, b) => a.pos - b.pos),
});

/** One plan's grid: ONLY when real page positions exist (drawn/chain `pos` or a clean instance fit).
 * Never dumps fake 0.18..0.82 spreads or collapsed overlapping lines on screen.
 */
function seedPlanGrid(grid?: SheetReading['grid'], instances: PlanInstance[] = []): PageGrid | null {
  const fit = fitReadingGrid({ page: 0, sheet_type: '', sections: [], grid, instances });
  if (!fit) return null;
  const buildAxis = (marks: GridAxisMark[], map: ((m: number) => number) | null): GridAxisLine[] | null => {
    const hasAllPos = marks.every(m => typeof m.pos === 'number' && Number.isFinite(m.pos));
    if (!hasAllPos && !map) return null;
    const raw = marks.map(m => ({
      label: m.label,
      pos: hasAllPos ? m.pos! : map!(m.offset_m),
      offsetM: m.offset_m,
    }));
    // Reject out-of-page or collapsed regressions (e.g. A and B stacked on top of each other)
    if (raw.some(l => !Number.isFinite(l.pos) || l.pos < 0.01 || l.pos > 0.99)) return null;
    const lines = raw.map(l => ({ ...l, pos: clamp01(l.pos) })).sort((a, b) => a.pos - b.pos);
    if (lines.length < 2) return null;
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].pos - lines[i - 1].pos < 0.015) return null;
    }
    if (lines[lines.length - 1].pos - lines[0].pos < 0.04) return null;
    return lines;
  };
  const x = buildAxis(fit.gx, fit.mapX);
  const y = buildAxis(fit.gy, fit.mapY);
  if (!x || !y) return null;
  return { x, y };
}

/**
 * Build an editable PageGrid from an OCR SheetReading. Several plans on one page: an axis the plans share
 * (same lines within 1.5% page tolerance) is drawn once, otherwise each plan's lines are kept, tagged with `plan`.
 */
export function seedPageGridFromReading(reading?: SheetReading): PageGrid | null {
  const plans = reading?.plan_grids;
  if (!reading || !plans || plans.length < 2) return seedPlanGrid(reading?.grid, reading?.instances);
  const valid = plans
    .map(g => seedPlanGrid(g, reading.instances.filter(i => (i.plan_title || '') === g.title)))
    .filter((g): g is PageGrid => !!g);
  if (!valid.length) return seedPlanGrid(reading.grid, reading.instances);
  if (valid.length === 1) return valid[0];
  const sameAxis = (a: GridAxisLine[], b: GridAxisLine[]) =>
    a.length === b.length && a.every((l, i) => l.label === b[i].label && Math.abs(l.pos - b[i].pos) <= 0.015);
  const axis = (ax: 'x' | 'y') => valid.every(g => sameAxis(g[ax], valid[0][ax]))
    ? valid[0][ax]
    : valid.flatMap((g, k) => g[ax].map(l => ({ ...l, plan: k }))).sort((a, b) => a.pos - b.pos);
  return { x: axis('x'), y: axis('y') };
}

/** Snap a normalized (x, y) click directly against an interactive PageGrid. */
export function snapPointToPageGrid(
  point: { x: number; y: number },
  grid?: PageGrid,
  memberType?: string,
): GridSnapResult | null {
  if (!grid || grid.x.length < 2 || grid.y.length < 2) return null;
  const xs = [...grid.x].sort((a, b) => a.pos - b.pos);
  const ys = [...grid.y].sort((a, b) => a.pos - b.pos);
  const nearX = [...xs].sort((a, b) => Math.abs(a.pos - point.x) - Math.abs(b.pos - point.x))[0];
  const nearY = [...ys].sort((a, b) => Math.abs(a.pos - point.y) - Math.abs(b.pos - point.y))[0];

  if (memberType === 'BEAM') {
    const dx = Math.abs(nearX.pos - point.x);
    const dy = Math.abs(nearY.pos - point.y);
    if (dy < 0.045 && dx >= 0.02) {
      const i = xs.findIndex((m, k) => k < xs.length - 1 && point.x >= m.pos && point.x <= xs[k + 1].pos);
      if (i >= 0 && (xs[i].plan ?? 0) === (xs[i + 1].plan ?? 0)) {
        const a = xs[i], b = xs[i + 1];
        return {
          gridLocation: `${a.label}/${nearY.label}-${b.label}/${nearY.label}`,
          x: (a.pos + b.pos) / 2,
          y: nearY.pos,
          spanM: Number(Math.abs(b.offsetM - a.offsetM).toFixed(3)),
        };
      }
    }
    if (dx < 0.045 && dy >= 0.02) {
      const j = ys.findIndex((m, k) => k < ys.length - 1 && point.y >= m.pos && point.y <= ys[k + 1].pos);
      if (j >= 0 && (ys[j].plan ?? 0) === (ys[j + 1].plan ?? 0)) {
        const a = ys[j], b = ys[j + 1];
        return {
          gridLocation: `${nearX.label}/${a.label}-${nearX.label}/${b.label}`,
          x: nearX.pos,
          y: (a.pos + b.pos) / 2,
          spanM: Number(Math.abs(b.offsetM - a.offsetM).toFixed(3)),
        };
      }
    }
  }

  if (Math.hypot(nearX.pos - point.x, nearY.pos - point.y) <= 0.07) {
    return { gridLocation: `${nearX.label}/${nearY.label}`, x: nearX.pos, y: nearY.pos };
  }
  return null;
}

/** Recompute beam lengths on a page when the user calibrates its gridline distances. */
export function applyGridSpansToMembers(
  members: ExtractedMember[],
  grid: PageGrid,
  page: number,
  axis?: 'x' | 'y',
): { index: number; patch: Partial<ExtractedMember> }[] {
  // several plans on one page share grid names (each has its own "1"): a member reads the lines of the plan it sits in
  const planAt = (ls: GridAxisLine[], at?: number) => {
    if (at === undefined || !ls.some(l => l.plan)) return undefined;
    const span = (k: number) => ls.filter(l => (l.plan ?? 0) === k).map(l => l.pos);
    return [...new Set(ls.map(l => l.plan ?? 0))].find(k => at >= Math.min(...span(k)) - 0.02 && at <= Math.max(...span(k)) + 0.02);
  };
  // only the calibrated axis: the other one may still hold no or stale spacing
  const labelMap = (ls: GridAxisLine[], skip: boolean, plan?: number) =>
    new Map(skip ? [] : ls.filter(l => plan === undefined || (l.plan ?? 0) === plan).map(l => [l.label.toUpperCase(), l.offsetM]));
  const updates: { index: number; patch: Partial<ExtractedMember> }[] = [];

  for (let i = 0; i < members.length; i++) {
    const m = members[i];
    if (m.memberType !== 'BEAM' || !m.gridLocation) continue;
    const onPage = !m.provenance?.evidence?.length || m.provenance.evidence.some(e => e.page === page);
    if (!onPage) continue;
    const box = m.provenance?.evidence?.find(e => e.page === page && e.bboxNorm)?.bboxNorm;
    const xMap = labelMap(grid.x, axis === 'y', planAt(grid.x, box && (box[0] + box[2]) / 2));
    const yMap = labelMap(grid.y, axis === 'x', planAt(grid.y, box && (box[1] + box[3]) / 2));
    // Matches "1/A-2/A", "A/1-A/2", "1/A–2/A"
    const match = m.gridLocation.toUpperCase().match(/^([A-Z0-9ก-ฮ]+)\/([A-Z0-9ก-ฮ]+)\s*[-–]\s*([A-Z0-9ก-ฮ]+)\/([A-Z0-9ก-ฮ]+)$/);
    if (!match) continue;
    const [, a1, a2, b1, b2] = match;
    let span: number | null = null;
    if (a2 === b2 && xMap.has(a1) && xMap.has(b1)) span = Math.abs(xMap.get(b1)! - xMap.get(a1)!);
    else if (a1 === b1 && yMap.has(a2) && yMap.has(b2)) span = Math.abs(yMap.get(b2)! - yMap.get(a2)!);
    else if (a1 === b1 && xMap.has(a2) && xMap.has(b2)) span = Math.abs(xMap.get(b2)! - xMap.get(a2)!);
    else if (a2 === b2 && yMap.has(a1) && yMap.has(b1)) span = Math.abs(yMap.get(b1)! - yMap.get(a1)!);

    if (span !== null && span > 0 && Math.abs(span - (m.length || 0)) > 0.001) {
      updates.push({
        index: i,
        patch: {
          length: Number(span.toFixed(3)),
          provenance: m.provenance
            ? { ...m.provenance, fieldSources: { ...m.provenance.fieldSources, length: 'grid' } }
            : undefined,
        },
      });
    }
  }
  return updates;
}

export interface GridSnapResult {
  gridLocation: string;
  x: number;
  y: number;
  spanM?: number;
}

/**
 * Snap a normalized (x, y) click on a drawing page to the sheet's grid intersections or beam spans.
 * Uses placed instances on that sheet to map grid offsets (m) to normalized page coordinates.
 */
export function snapPointToGrid(
  point: { x: number; y: number },
  reading?: SheetReading,
  memberType?: string,
): GridSnapResult | null {
  const fit = fitReadingGrid(reading);
  if (!fit?.mapX || !fit.mapY) return null;
  return snapPointToPageGrid(point, gridFromMaps(fit.gx, fit.gy, fit.mapX, fit.mapY), memberType);
}

/** Create a new member instance placed by clicking on a 2D PDF plan at normalized (x, y) in [0..1]. */
export function createPlacedMember(
  template: ExtractedMember,
  page: number,
  point: { x: number; y: number },
  level?: string,
  reading?: SheetReading,
  pageGrid?: PageGrid,
): ExtractedMember {
  const snapped = snapPointToPageGrid(point, pageGrid, template.memberType) || snapPointToGrid(point, reading, template.memberType);
  const x = Math.max(0.02, Math.min(0.98, snapped ? snapped.x : point.x));
  const y = Math.max(0.02, Math.min(0.98, snapped ? snapped.y : point.y));
  const pad = 0.018;
  const bboxNorm: [number, number, number, number] = [
    Math.max(0, Number((x - pad).toFixed(4))),
    Math.max(0, Number((y - pad).toFixed(4))),
    Math.min(1, Number((x + pad).toFixed(4))),
    Math.min(1, Number((y + pad).toFixed(4))),
  ];
  const baseSources = template.provenance?.fieldSources ? { ...template.provenance.fieldSources } : {};
  return {
    ...template,
    count: 1,
    ...(snapped?.spanM ? { length: snapped.spanM } : {}),
    gridLocation: snapped ? snapped.gridLocation : `หมุดบนแบบ น.${page} (${Math.round(x * 100)}%,${Math.round(y * 100)}%)`,
    level: level?.trim() || template.level || 'ชั้น 1',
    review: undefined,
    rebarSets: template.rebarSets ? template.rebarSets.map(s => ({ ...s })) : undefined,
    provenance: {
      confidence: 0.9,
      fieldSources: { ...baseSources, count: 'reviewer', ...(snapped?.spanM ? { length: 'grid' as const } : {}) },
      evidence: [
        { page, bboxNorm, label: snapped ? `วางบนกริด ${snapped.gridLocation}` : `วางบนแบบ ${template.tag}`, text: snapped ? `${template.tag} @ ${snapped.gridLocation}` : template.tag, method: 'manual' },
        ...(template.provenance?.evidence || []).filter(e => e.label.startsWith('แบบขยาย')).slice(0, 1),
      ],
    },
  };
}

export interface ProjectQaSummary {
  steelRatioKgPerM3: number | null;
  steelStatus: 'ok' | 'low' | 'high' | 'empty';
  missingDimCount: number;
  zeroCostCount: number;
  pendingReviewCount: number;
  /** items whose volume per piece is far above the median of their member type (a hint to look, not an engineering limit) */
  outlierTags: string[];
  warnings: string[];
}

/** Per-piece volume above this multiple of its member type's median is flagged; needs OUTLIER_MIN_ITEMS of that type. Heuristic, not a code value. */
export const OUTLIER_FACTOR = 5;
export const OUTLIER_MIN_ITEMS = 5;

/** Pre-export project-wide QA check (steel-to-concrete ratio 60-160 kg/m3, missing dims/prices). */
export function evaluateProjectQa(result: BOQProjectResult): ProjectQaSummary {
  const active = result.items.filter(it => it.status !== 'REJECTED' && it.review?.status !== 'rejected');
  const vol = result.totalConcreteVolumeM3 || 0;
  const rebar = result.totalRebarWeightKg || 0;
  const ratio = vol > 0 ? Number((rebar / vol).toFixed(1)) : null;
  const steelStatus: ProjectQaSummary['steelStatus'] =
    ratio === null ? 'empty' : ratio < 60 ? 'low' : ratio > 160 ? 'high' : 'ok';

  const missingDimCount = active.filter(it => it.widthM <= 0 || it.depthM <= 0 || it.lengthNetM <= 0).length;
  const zeroCostCount = active.filter(it => it.volumeNetM3 > 0 && !((it.totalCostThb || 0) > 0)).length;
  const pendingReviewCount = active.filter(it => it.status === 'NEEDS_REVIEW' && !it.review).length;

  const perPiece = (it: (typeof active)[number]) => it.volumeNetM3 / Math.max(1, it.count || 1);
  const outlierTags: string[] = [];
  for (const type of new Set(active.map(it => it.memberType))) {
    const group = active.filter(it => it.memberType === type && it.volumeNetM3 > 0);
    if (group.length < OUTLIER_MIN_ITEMS) continue;
    const sorted = group.map(perPiece).sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    for (const it of group) if (perPiece(it) > OUTLIER_FACTOR * median) outlierTags.push(it.tag);
  }

  const warnings: string[] = [];
  if (steelStatus === 'low' && ratio !== null) warnings.push(`อัตราเหล็กเฉลี่ยทั้งอาคารต่ำ (${ratio} กก./ลบ.ม. < 60) — ตรวจว่าลืมถอดเหล็กคาน/ฐานรากหรือไม่`);
  if (steelStatus === 'high' && ratio !== null) warnings.push(`อัตราเหล็กเฉลี่ยทั้งอาคารสูง (${ratio} กก./ลบ.ม. > 160) — ตรวจปริมาณเหล็กหรือจำนวนชิ้นซ้ำ`);
  if (missingDimCount > 0) warnings.push(`มี ${missingDimCount} รายการที่มิติไม่ครบ (กว้าง/ลึก/ยาว = 0)`);
  if (zeroCostCount > 0) warnings.push(`มี ${zeroCostCount} รายการที่ยังไม่มีราคาต่อหน่วย`);
  if (pendingReviewCount > 0) warnings.push(`มี ${pendingReviewCount} รายการที่ยังรอผู้ตรวจ`);
  if (outlierTags.length) warnings.push(`ชิ้นใหญ่ผิดปกติ (คอนกรีตต่อชิ้น > ${OUTLIER_FACTOR} เท่าของค่ากลางชนิดเดียวกัน): ${[...new Set(outlierTags)].join(', ')} — ตรวจมิติ/จำนวน`);

  return { steelRatioKgPerM3: ratio, steelStatus, missingDimCount, zeroCostCount, pendingReviewCount, outlierTags, warnings };
}
