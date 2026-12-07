/**
 * Pure helpers for project archive (.structboq.json), floor cloning,
 * private vs. government pricing summary, and 2D click-to-place member creation.
 */
import type { BOQProjectResult, ExtractedMember, FactorFParams, MaterialSpecs } from './qsEngine';
import type { ReviewLogEntry } from './reviewLog';
import type { SheetReading } from './sheetMerge';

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
  pdfBytes?: Uint8Array;
}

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
}

export interface PageGrid {
  /** Vertical gridlines (e.g. 1, 2, 3) sorted left-to-right */
  x: GridAxisLine[];
  /** Horizontal gridlines (e.g. A, B, C, D) sorted top-to-bottom */
  y: GridAxisLine[];
}

export type PageGridMap = Record<number, PageGrid>;

const clamp01 = (v: number) => Math.max(0.02, Math.min(0.98, Number(v.toFixed(4))));

/** Create a starter gridline layout so users can align immediately on any PDF page (even without OCR). */
export function createDefaultPageGrid(): PageGrid {
  return {
    x: [
      { label: '1', pos: 0.25, offsetM: 0 },
      { label: '2', pos: 0.5, offsetM: 3 },
      { label: '3', pos: 0.75, offsetM: 6 },
    ],
    y: [
      { label: 'A', pos: 0.25, offsetM: 0 },
      { label: 'B', pos: 0.42, offsetM: 3 },
      { label: 'C', pos: 0.58, offsetM: 6 },
      { label: 'D', pos: 0.75, offsetM: 9 },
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
 * Detect gridline bubble centers from a 1D ink-density profile [0..1] across a cropped strip.
 * Pure & deterministic so it runs in <5ms with zero OCR and is directly unit-testable.
 */
export function detectBubblePositionsFromProfile(
  profile: number[],
  stripStart: number,
  stripEnd: number,
): number[] {
  const n = profile.length;
  if (n < 8 || stripEnd <= stripStart) return [];
  let maxVal = 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    if (profile[i] > maxVal) maxVal = profile[i];
    sum += profile[i];
  }
  if (maxVal < 0.04) return [];
  const mean = sum / n;
  const thresh = Math.max(0.04, Math.min(maxVal * 0.32, mean + (maxVal - mean) * 0.25));

  // Find contiguous ink runs
  const raw: [number, number][] = [];
  let start = -1;
  for (let i = 0; i < n; i++) {
    if (profile[i] >= thresh) {
      if (start === -1) start = i;
    } else if (start !== -1) {
      raw.push([start, i - 1]);
      start = -1;
    }
  }
  if (start !== -1) raw.push([start, n - 1]);

  // Merge small internal gaps inside a single bubble ring (hollow circle has 2 walls + digit)
  const mergeGap = Math.max(2, Math.round(n * 0.025));
  const merged: [number, number][] = [];
  for (const seg of raw) {
    const prev = merged[merged.length - 1];
    if (prev && seg[0] - prev[1] <= mergeGap) {
      prev[1] = seg[1];
    } else {
      merged.push([seg[0], seg[1]]);
    }
  }

  // Filter out hairline noise (< 0.8% of strip) and compute weighted centroid per bubble
  const minWidth = Math.max(2, Math.round(n * 0.008));
  const centers: number[] = [];
  for (const [a, b] of merged) {
    if (b - a + 1 < minWidth) continue;
    let wSum = 0;
    let wx = 0;
    for (let i = a; i <= b; i++) {
      wSum += profile[i];
      wx += i * profile[i];
    }
    const idxCenter = wSum > 0 ? wx / wSum : (a + b) / 2;
    const norm = stripStart + (idxCenter / Math.max(1, n - 1)) * (stripEnd - stripStart);
    centers.push(clamp01(norm));
  }
  return centers;
}

/** Merge newly cropped bubble positions into an existing (or empty) PageGrid axis. */
export function mergeDetectedGridAxis(
  prev: PageGrid | undefined,
  axis: 'x' | 'y',
  positions: number[],
): PageGrid {
  const sorted = [...positions].sort((a, b) => a - b);
  const first = sorted[0] ?? 0;
  const second = sorted[1] ?? first + 0.2;
  const unitScale = second > first ? 3 / (second - first) : 10;
  const lines: GridAxisLine[] = sorted.map((pos, i) => ({
    label: axis === 'x' ? String(i + 1) : String.fromCharCode(65 + (i % 26)),
    pos: clamp01(pos),
    offsetM: i === 0 ? 0 : Number(((pos - first) * unitScale).toFixed(2)),
  }));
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
 * - rescaleAll = false (adjacent pair only): sets exact span between those two lines and shifts subsequent offsets.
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
  const lines = grid[axis].map(l => ({ ...l })).sort((a, b) => a.pos - b.pos);
  const lo = Math.min(idxA, idxB);
  const hi = Math.max(idxA, idxB);
  if (lo < 0 || hi >= lines.length || lo === hi) return grid;

  if (!rescaleAll && hi - lo === 1) {
    const oldSpan = Math.abs(lines[hi].offsetM - lines[lo].offsetM);
    const delta = distanceM - oldSpan;
    for (let i = hi; i < lines.length; i++) {
      lines[i].offsetM = Number((lines[i].offsetM + delta).toFixed(3));
    }
  } else {
    const pxSpan = Math.abs(lines[hi].pos - lines[lo].pos);
    if (pxSpan < 1e-4) return grid;
    const mPerUnit = distanceM / pxSpan;
    const basePos = lines[0].pos;
    for (let i = 0; i < lines.length; i++) {
      lines[i].offsetM = Number(((lines[i].pos - basePos) * mPerUnit).toFixed(3));
    }
  }
  return axis === 'x' ? { ...grid, x: lines } : { ...grid, y: lines };
}

/** Build an editable PageGrid from an OCR SheetReading (using placed instances to map meters -> page pos). */
export function seedPageGridFromReading(reading?: SheetReading): PageGrid | null {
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

  const fallbackMap = (arr: { offset_m: number }[]) => {
    const min = Math.min(...arr.map(a => a.offset_m));
    const max = Math.max(...arr.map(a => a.offset_m));
    const span = Math.max(1e-3, max - min);
    return (offsetM: number) => 0.18 + ((offsetM - min) / span) * 0.64;
  };

  const mapX = fitAxis(xPairs) || fallbackMap(gx);
  const mapY = fitAxis(yPairs) || fallbackMap(gy);

  return {
    x: gx.map(m => ({ label: m.label, pos: clamp01(mapX(m.offset_m)), offsetM: m.offset_m })).sort((a, b) => a.pos - b.pos),
    y: gy.map(m => ({ label: m.label, pos: clamp01(mapY(m.offset_m)), offsetM: m.offset_m })).sort((a, b) => a.pos - b.pos),
  };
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
      if (i >= 0) {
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
      if (j >= 0) {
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
): { index: number; patch: Partial<ExtractedMember> }[] {
  const xMap = new Map(grid.x.map(l => [l.label.toUpperCase(), l.offsetM]));
  const yMap = new Map(grid.y.map(l => [l.label.toUpperCase(), l.offsetM]));
  const updates: { index: number; patch: Partial<ExtractedMember> }[] = [];

  for (let i = 0; i < members.length; i++) {
    const m = members[i];
    if (m.memberType !== 'BEAM' || !m.gridLocation) continue;
    const onPage = !m.provenance?.evidence?.length || m.provenance.evidence.some(e => e.page === page);
    if (!onPage) continue;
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
  const gx = reading?.grid?.x || [];
  const gy = reading?.grid?.y || [];
  if (gx.length < 2 || gy.length < 2 || !reading?.instances?.length) return null;

  const xByLabel = new Map(gx.map(m => [m.label.toUpperCase(), m.offset_m]));
  const yByLabel = new Map(gy.map(m => [m.label.toUpperCase(), m.offset_m]));
  const xPairs: [number, number][] = [];
  const yPairs: [number, number][] = [];

  for (const inst of reading.instances) {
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

  const mapX = fitAxis(xPairs);
  const mapY = fitAxis(yPairs);
  if (!mapX || !mapY) return null;

  const xs = gx.map(m => ({ ...m, px: mapX(m.offset_m) })).sort((a, b) => a.px - b.px);
  const ys = gy.map(m => ({ ...m, py: mapY(m.offset_m) })).sort((a, b) => a.py - b.py);

  const nearX = [...xs].sort((a, b) => Math.abs(a.px - point.x) - Math.abs(b.px - point.x))[0];
  const nearY = [...ys].sort((a, b) => Math.abs(a.py - point.y) - Math.abs(b.py - point.y))[0];

  // For beams clicked between two grid lines along one axis, snap to the span and compute length
  if (memberType === 'BEAM') {
    const dx = Math.abs(nearX.px - point.x);
    const dy = Math.abs(nearY.py - point.y);
    if (dy < 0.045 && dx >= 0.025) {
      const i = xs.findIndex((m, k) => k < xs.length - 1 && point.x >= m.px && point.x <= xs[k + 1].px);
      if (i >= 0) {
        const a = xs[i], b = xs[i + 1];
        return {
          gridLocation: `${a.label}/${nearY.label}-${b.label}/${nearY.label}`,
          x: (a.px + b.px) / 2,
          y: nearY.py,
          spanM: Number(Math.abs(b.offset_m - a.offset_m).toFixed(3)),
        };
      }
    }
    if (dx < 0.045 && dy >= 0.025) {
      const j = ys.findIndex((m, k) => k < ys.length - 1 && point.y >= m.py && point.y <= ys[k + 1].py);
      if (j >= 0) {
        const a = ys[j], b = ys[j + 1];
        return {
          gridLocation: `${nearX.label}/${a.label}-${nearX.label}/${b.label}`,
          x: nearX.px,
          y: (a.py + b.py) / 2,
          spanM: Number(Math.abs(b.offset_m - a.offset_m).toFixed(3)),
        };
      }
    }
  }

  if (Math.hypot(nearX.px - point.x, nearY.py - point.y) <= 0.07) {
    return { gridLocation: `${nearX.label}/${nearY.label}`, x: nearX.px, y: nearY.py };
  }
  return null;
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
