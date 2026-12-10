import type { OcrWord } from './types';

export type Circle = [number, number, number]; // [cx, cy, diameter / width]
export type HSeg = [number, number, number];   // [x0, y, x1]
export type VSeg = [number, number, number];   // [x, y0, y1]
export type NormBox = { x0: number; y0: number; x1: number; y1: number };
export type BubbleGrid = { x: number[]; y: number[]; bubbles: Circle[] };
export type GrayRaster = { data: Uint8Array; width: number; height: number };

const median = (nums: number[]): number => {
  if (!nums.length) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const cluster1D = (vals: number[], tol: number): number[] => {
  if (!vals.length) return [];
  const s = [...vals].sort((a, b) => a - b);
  const groups: number[][] = [[s[0]]];
  for (let i = 1; i < s.length; i++) {
    const g = groups[groups.length - 1];
    if (s[i] - g[g.length - 1] <= tol) g.push(s[i]);
    else groups.push([s[i]]);
  }
  return groups.map(g => g.reduce((a, b) => a + b, 0) / g.length);
};

const hasLargeGap = (sorted: number[]): boolean => {
  if (sorted.length < 3) return false;
  const gaps: number[] = [];
  for (let i = 1; i < sorted.length; i++) gaps.push(sorted[i] - sorted[i - 1]);
  const med = median(gaps);
  return med > 0 && gaps.some(g => g > 3 * med);
};

/**
 * Join collinear pieces `[a, b0, b1]` (same `a` within `tol`, gap along b at most `gap`) into one
 * segment: CAD gridlines are dash-dot, each dash far shorter than the line it belongs to.
 */
export function joinCollinear(segs: [number, number, number][], tol: number, gap: number): [number, number, number][] {
  const s = [...segs].sort((p, q) => p[0] - q[0]);
  const out: [number, number, number][] = [];
  for (let i = 0; i < s.length;) {
    let j = i + 1;
    while (j < s.length && s[j][0] - s[j - 1][0] <= tol) j++;
    const group = s.slice(i, j).sort((p, q) => p[1] - q[1]);
    let cur: [number, number, number] = [...group[0]];
    for (const g of group.slice(1)) {
      if (g[1] - cur[2] <= gap) cur[2] = Math.max(cur[2], g[2]);
      else { out.push(cur); cur = [...g]; }
    }
    out.push(cur);
    i = j;
  }
  return out;
}

/**
 * Find a single structural bubble grid from normalized circles and line segments.
 * Returns null (with a reason) when no grid is found or multiple separate grids exist.
 */
export function findBubbleGrid(
  circles: Circle[],
  hsegs: HSeg[],
  vsegs: VSeg[],
): { grid: BubbleGrid | null; reason: string } {
  if (circles.length < 4) return { grid: null, reason: 'วงกลมไม่พอสำหรับกริด' };
  // circles of about one size (within ±20%), largest size first: column dots or pile marks can
  // outnumber the bubbles, so the most common size is not always the bubble size
  const groups: Circle[][] = [];
  for (const c of [...circles].filter(c => c[2] > 0).sort((a, b) => b[2] - a[2])) {
    const g = groups[groups.length - 1];
    if (g && g[0][2] - c[2] <= 0.2 * g[0][2]) g.push(c);
    else groups.push([c]);
  }
  const usable = groups.filter(g => g.length >= 4);
  if (!usable.length) return { grid: null, reason: 'วงกลมขนาดเดียวกันไม่พอ' };
  let first = '';
  for (const g of usable) {
    const res = gridOfSize(g, hsegs, vsegs);
    if (res.grid) return res;
    first ||= res.reason;
  }
  return { grid: null, reason: first };
}

function gridOfSize(cands: Circle[], hsegs: HSeg[], vsegs: VSeg[]): { grid: BubbleGrid | null; reason: string } {
  const d = median(cands.map(c => c[2]));
  const r = d / 2;
  const minSegLen = 3 * d;
  // dash-dot gridlines: join the dashes first; one bubble diameter of gap is allowed (dash gaps, and
  // the line starting just off the bubble's edge)
  const vLong = joinCollinear(vsegs, d * 0.1, d).filter(([, y0, y1]) => y1 - y0 >= minSegLen);
  const hLong = joinCollinear(hsegs.map(([x0, y, x1]) => [y, x0, x1] as [number, number, number]), d * 0.1, d)
    .filter(([, x0, x1]) => x1 - x0 >= minSegLen);

  // Bubbles backed by a long vertical segment passing through or ending at the bubble
  const vBubbles = cands.filter(([cx, cy]) =>
    vLong.some(([vx, vy0, vy1]) => Math.abs(vx - cx) <= r && vy0 <= cy + d && vy1 >= cy - d),
  );
  // Bubbles backed by a long horizontal segment passing through or ending at the bubble
  const hBubbles = cands.filter(([cx, cy]) =>
    hLong.some(([hy, hx0, hx1]) => Math.abs(hy - cy) <= r && hx0 <= cx + d && hx1 >= cx - d),
  );

  // Group vBubbles into rows (same cy within half a radius); keep rows with >= 2 bubbles
  const vRows: Circle[][] = [];
  for (const b of [...vBubbles].sort((a, b) => a[1] - b[1])) {
    const row = vRows.find(rw => Math.abs(rw[0][1] - b[1]) <= r * 0.5);
    if (row) row.push(b);
    else vRows.push([b]);
  }
  let goodVRows = vRows.filter(rw => rw.length >= 2);
  if (!goodVRows.length) return { grid: null, reason: 'ไม่พบแถวฟองกริดแนวตั้ง' };

  // Group hBubbles into columns (same cx within half a radius); keep cols with >= 2 bubbles
  const hCols: Circle[][] = [];
  for (const b of [...hBubbles].sort((a, b) => a[0] - b[0])) {
    const col = hCols.find(cl => Math.abs(cl[0][0] - b[0]) <= r * 0.5);
    if (col) col.push(b);
    else hCols.push([b]);
  }
  let goodHCols = hCols.filter(cl => cl.length >= 2);
  if (!goodHCols.length) return { grid: null, reason: 'ไม่พบคอลัมน์ฟองกริดแนวนอน' };

  // a bubble sits at the end of its gridline, outside the lines of the other axis; circles at the
  // crossings (column dots) are not bubbles
  const ys = goodHCols.flat().map(b => b[1]), xs = goodVRows.flat().map(b => b[0]);
  const yMin = Math.min(...ys), yMax = Math.max(...ys), xMin = Math.min(...xs), xMax = Math.max(...xs);
  goodVRows = goodVRows.filter(rw => rw[0][1] < yMin - r || rw[0][1] > yMax + r);
  goodHCols = goodHCols.filter(cl => cl[0][0] < xMin - r || cl[0][0] > xMax + r);
  if (!goodVRows.length || !goodHCols.length) return { grid: null, reason: 'วงกลมอยู่ที่จุดตัดเส้น ไม่ใช่ฟองกริด' };

  // Reject two separate side-by-side / stacked grids whose ranges do not overlap
  for (let i = 0; i < goodVRows.length; i++) {
    const xsA = goodVRows[i].map(b => b[0]);
    const minA = Math.min(...xsA), maxA = Math.max(...xsA);
    for (let j = i + 1; j < goodVRows.length; j++) {
      const xsB = goodVRows[j].map(b => b[0]);
      if (maxA < Math.min(...xsB) || Math.max(...xsB) < minA) {
        return { grid: null, reason: 'พบกริดมากกว่า 1 ชุดในหน้าเดียว' };
      }
    }
  }
  for (let i = 0; i < goodHCols.length; i++) {
    const ysA = goodHCols[i].map(b => b[1]);
    const minA = Math.min(...ysA), maxA = Math.max(...ysA);
    for (let j = i + 1; j < goodHCols.length; j++) {
      const ysB = goodHCols[j].map(b => b[1]);
      if (maxA < Math.min(...ysB) || Math.max(...ysB) < minA) {
        return { grid: null, reason: 'พบกริดมากกว่า 1 ชุดในหน้าเดียว' };
      }
    }
  }

  const x = cluster1D(goodVRows.flat().map(b => b[0]), r * 0.5);
  const y = cluster1D(goodHCols.flat().map(b => b[1]), r * 0.5);
  if (x.length < 2 || y.length < 2) return { grid: null, reason: 'จำนวนเส้นกริดไม่ถึง 2x2' };
  if (hasLargeGap(x) || hasLargeGap(y)) return { grid: null, reason: 'พบช่องว่างกริดกว้างผิดปกติ' };

  const bubbles = Array.from(new Set([...goodVRows.flat(), ...goodHCols.flat()]));
  return { grid: { x, y, bubbles }, reason: '' };
}

/** a grid bubble sits past the ends of the lines of the other axis, never between them (those are column dots or another axis' bubbles) */
export const beyond = (at: number, cross: number[], d: number) => at < Math.min(...cross) - d / 2 || at > Math.max(...cross) + d / 2;

export function detectBubbleGrid(circles: Circle[], hsegs: HSeg[], vsegs: VSeg[]): BubbleGrid | null {
  return findBubbleGrid(circles, hsegs, vsegs).grid;
}

/** Normalized ROI box: grid extent grown by 1 median bay per axis (at least 3 bubble diameters), clamped to 0..1. */
export function gridRoi(grid: BubbleGrid): NormBox {
  const medD = grid.bubbles.length ? median(grid.bubbles.map(b => b[2])) : 0.02;
  const xGaps = grid.x.slice(1).map((v, i) => v - grid.x[i]);
  const yGaps = grid.y.slice(1).map((v, i) => v - grid.y[i]);
  const marginX = Math.max(median(xGaps), 3 * medD);
  const marginY = Math.max(median(yGaps), 3 * medD);
  return {
    x0: Math.max(0, grid.x[0] - marginX),
    y0: Math.max(0, grid.y[0] - marginY),
    x1: Math.min(1, grid.x[grid.x.length - 1] + marginX),
    y1: Math.min(1, grid.y[grid.y.length - 1] + marginY),
  };
}

export const TITLE_BLOCK_ZONE: NormBox = { x0: 0.8, y0: 0.8, x1: 1, y1: 1 };

/** Keep a normalized text-line box if its centre is in ROI, a bubble, titleZone, or its height >= 1.5x medianH. */
export function keepJob(
  box: NormBox,
  roi: NormBox,
  bubbles: Circle[],
  titleZone: NormBox = TITLE_BLOCK_ZONE,
  medianH = 0,
): boolean {
  const cx = (box.x0 + box.x1) / 2;
  const cy = (box.y0 + box.y1) / 2;
  if (cx >= roi.x0 && cx <= roi.x1 && cy >= roi.y0 && cy <= roi.y1) return true;
  if (cx >= titleZone.x0 && cx <= titleZone.x1 && cy >= titleZone.y0 && cy <= titleZone.y1) return true;
  if (medianH > 0 && box.y1 - box.y0 >= 1.5 * medianH) return true;
  return bubbles.some(([bx, by, bd]) => Math.hypot(cx - bx, cy - by) <= bd * 0.6);
}

/** Crop a grayscale raster to a normalized box, returning the cropped raster and exact normalized box. */
export function cropRaster(raster: GrayRaster, box: NormBox): GrayRaster & { box: NormBox } {
  const { width: W, height: H, data } = raster;
  const px0 = Math.max(0, Math.floor(box.x0 * W));
  const py0 = Math.max(0, Math.floor(box.y0 * H));
  const px1 = Math.min(W, Math.ceil(box.x1 * W));
  const py1 = Math.min(H, Math.ceil(box.y1 * H));
  const cw = Math.max(1, px1 - px0);
  const ch = Math.max(1, py1 - py0);
  const out = new Uint8Array(cw * ch).fill(255);
  for (let row = 0; row < ch; row++) {
    const srcY = py0 + row;
    if (srcY >= H) break;
    const srcStart = srcY * W + px0;
    const copyW = Math.min(cw, W - px0);
    if (copyW > 0) out.set(data.subarray(srcStart, srcStart + copyW), row * cw);
  }
  return {
    data: out,
    width: cw,
    height: ch,
    box: { x0: px0 / W, y0: py0 / H, x1: (px0 + cw) / W, y1: (py0 + ch) / H },
  };
}

/** Map words in cropped-raster normalized coordinates (0..1) back to full-page normalized coordinates. */
export function offsetWords(words: OcrWord[], box: NormBox): OcrWord[] {
  const w = box.x1 - box.x0;
  const h = box.y1 - box.y0;
  return words.map(wd => ({
    ...wd,
    x0: box.x0 + wd.x0 * w,
    y0: box.y0 + wd.y0 * h,
    x1: box.x0 + wd.x1 * w,
    y1: box.y0 + wd.y1 * h,
  }));
}
