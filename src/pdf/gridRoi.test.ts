import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectBubbleGrid,
  beyond,
  gridRoi,
  keepJob,
  cropRaster,
  offsetWords,
  TITLE_BLOCK_ZONE,
  type Circle,
  type HSeg,
  type VSeg,
} from './gridRoi';

const makeGrid = (xs: number[], ys: number[], d = 0.02): { circles: Circle[]; hsegs: HSeg[]; vsegs: VSeg[] } => {
  const circles: Circle[] = [];
  const hsegs: HSeg[] = [];
  const vsegs: VSeg[] = [];
  const topY = ys[0] - 0.08;
  const leftX = xs[0] - 0.08;
  for (const x of xs) {
    circles.push([x, topY, d]);
    vsegs.push([x, topY, ys[ys.length - 1] + 0.05]);
  }
  for (const y of ys) {
    circles.push([leftX, y, d]);
    hsegs.push([leftX, y, xs[xs.length - 1] + 0.05]);
  }
  return { circles, hsegs, vsegs };
};

test('detectBubbleGrid: clean 3x4 grid', () => {
  const { circles, hsegs, vsegs } = makeGrid([0.2, 0.4, 0.6], [0.2, 0.35, 0.5, 0.65]);
  const g = detectBubbleGrid(circles, hsegs, vsegs);
  assert.ok(g);
  assert.equal(g.x.length, 3);
  assert.equal(g.y.length, 4);
});

test('detectBubbleGrid: ignores pile circles inside plan', () => {
  const { circles, hsegs, vsegs } = makeGrid([0.2, 0.4, 0.6], [0.2, 0.4, 0.6]);
  // Add pile circles inside without long grid segments
  circles.push([0.3, 0.3, 0.02], [0.32, 0.3, 0.02], [0.5, 0.5, 0.02]);
  const g = detectBubbleGrid(circles, hsegs, vsegs);
  assert.ok(g);
  assert.equal(g.x.length, 3);
  assert.equal(g.y.length, 3);
});

test('detectBubbleGrid: circles without segments -> null', () => {
  const { circles } = makeGrid([0.2, 0.4, 0.6], [0.2, 0.4, 0.6]);
  assert.equal(detectBubbleGrid(circles, [], []), null);
});

test('detectBubbleGrid: one axis only -> null', () => {
  const { circles, vsegs } = makeGrid([0.2, 0.4, 0.6], [0.2, 0.4, 0.6]);
  assert.equal(detectBubbleGrid(circles, [], vsegs), null);
});

test('detectBubbleGrid: two side-by-side plans -> null', () => {
  const a = makeGrid([0.15, 0.25, 0.35], [0.2, 0.4]);
  const b = makeGrid([0.65, 0.75, 0.85], [0.25, 0.45]);
  const g = detectBubbleGrid([...a.circles, ...b.circles], [...a.hsegs, ...b.hsegs], [...a.vsegs, ...b.vsegs]);
  assert.equal(g, null);
});

const dashed = <T extends [number, number, number]>(segs: T[], dash: number, gap: number): T[] =>
  segs.flatMap(([a, b0, b1]) => {
    const out: T[] = [];
    for (let s = b0; s < b1; s += dash + gap) out.push([a, s, Math.min(b1, s + dash)] as T);
    return out;
  });

test('detectBubbleGrid: dash-dot gridlines (each dash shorter than 3 bubbles) still form the grid', () => {
  const { circles, hsegs, vsegs } = makeGrid([0.2, 0.4, 0.6], [0.2, 0.35, 0.5, 0.65]);
  // vsegs are [x, y0, y1]; hsegs are [x0, y, x1]: dash along x for those
  const dv = dashed(vsegs, 0.02, 0.005);
  const dh = dashed(hsegs.map(([x0, y, x1]) => [y, x0, x1] as [number, number, number]), 0.02, 0.005).map(([y, x0, x1]) => [x0, y, x1] as HSeg);
  const g = detectBubbleGrid(circles, dh, dv);
  assert.ok(g);
  assert.deepEqual([g.x.length, g.y.length], [3, 4]);
});

test('detectBubbleGrid: more column dots than bubbles, dots at the crossings are not bubbles', () => {
  const xs = [0.2, 0.4, 0.6], ys = [0.2, 0.35, 0.5, 0.65];
  const { circles, hsegs, vsegs } = makeGrid(xs, ys);
  for (const x of xs) for (const y of ys) circles.push([x, y, 0.004]);
  const g = detectBubbleGrid(circles, hsegs, vsegs);
  assert.ok(g);
  assert.ok(g.bubbles.every(b => b[2] === 0.02));
  // dots alone (no bubbles at the line ends) are no grid
  assert.equal(detectBubbleGrid(circles.filter(c => c[2] < 0.01), hsegs, vsegs), null);
});

test('gridRoi: grows by 1 median bay (at least 3 bubble diameters) and clamps to 0..1', () => {
  const { circles, hsegs, vsegs } = makeGrid([0.2, 0.4, 0.6], [0.1, 0.3, 0.5]);
  const g = detectBubbleGrid(circles, hsegs, vsegs)!;
  const roi = gridRoi(g);
  assert.ok(Math.abs(roi.x0 - 0.0) < 1e-6);
  assert.ok(Math.abs(roi.x1 - 0.8) < 1e-6);
  assert.ok(Math.abs(roi.y0 - 0.0) < 1e-6);
  assert.ok(Math.abs(roi.y1 - 0.7) < 1e-6);
});

test('keepJob: keeps ROI, bubble, title-block, and large-title lines; drops outside noise', () => {
  const roi = { x0: 0.15, y0: 0.15, x1: 0.75, y1: 0.75 };
  const bubbles: Circle[] = [[0.2, 0.08, 0.02]];
  assert.equal(keepJob({ x0: 0.3, y0: 0.3, x1: 0.35, y1: 0.32 }, roi, bubbles, TITLE_BLOCK_ZONE, 0.015), true);
  assert.equal(keepJob({ x0: 0.195, y0: 0.075, x1: 0.205, y1: 0.085 }, roi, bubbles, TITLE_BLOCK_ZONE, 0.015), true);
  assert.equal(keepJob({ x0: 0.85, y0: 0.85, x1: 0.92, y1: 0.87 }, roi, bubbles, TITLE_BLOCK_ZONE, 0.015), true);
  assert.equal(keepJob({ x0: 0.4, y0: 0.85, x1: 0.55, y1: 0.88 }, roi, bubbles, TITLE_BLOCK_ZONE, 0.015), true);
  assert.equal(keepJob({ x0: 0.02, y0: 0.02, x1: 0.08, y1: 0.035 }, roi, bubbles, TITLE_BLOCK_ZONE, 0.015), false);
});

test('cropRaster and offsetWords: round-trip returns words to page coordinates', () => {
  const W = 100, H = 80;
  const data = new Uint8Array(W * H).fill(255);
  data[30 * W + 40] = 0; // pixel at (0.4, 0.375)
  const cropped = cropRaster({ data, width: W, height: H }, { x0: 0.2, y0: 0.25, x1: 0.6, y1: 0.75 });
  assert.equal(cropped.width, 40);
  assert.equal(cropped.height, 40);
  assert.equal(cropped.data[10 * 40 + 20], 0);
  const [mapped] = offsetWords([{ text: 'B1', x0: 0.5, y0: 0.25, x1: 0.75, y1: 0.5, conf: 95, vertical: false }], cropped.box);
  assert.ok(Math.abs(mapped.x0 - 0.4) < 1e-6);
  assert.ok(Math.abs(mapped.y0 - 0.375) < 1e-6);
  assert.ok(Math.abs(mapped.x1 - 0.5) < 1e-6);
  assert.ok(Math.abs(mapped.y1 - 0.5) < 1e-6);
});

test('a bubble names a grid line only from beyond the other axis, not from a column dot or the other axis inside it', () => {
  const ys = [0.3, 0.5, 0.7];
  assert.ok(beyond(0.2, ys, 0.03));   // above the top row: the column's bubble
  assert.ok(beyond(0.8, ys, 0.03));   // below the bottom row
  assert.ok(!beyond(0.5, ys, 0.03));  // on a crossing: a column dot
  assert.ok(!beyond(0.29, ys, 0.03)); // touching the top row
});
