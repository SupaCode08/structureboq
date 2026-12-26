import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyGridSpansToMembers,
  base64ToBytes,
  bytesToBase64,
  calibrateGridPairDistance,
  cloneFloorMembers,
  computePrivateBid,
  copyGridToPage,
  createDefaultPageGrid,
  createPlacedMember,
  DEFAULT_PRIVATE_PRICING,
  detectBubblesInCrop,
  snapToDrawnLine,
  evaluateProjectQa,
  listMemberLevels,
  mergeDetectedGridAxis,
  parseProjectArchive,
  serializeProjectArchive,
  shiftPageGrid,
  snapPointToGrid,
  unusedBackupPdfs,
  snapPointToPageGrid,
  seedPageGridFromReading,
} from './projectTools.ts';
import { buildPdfFromJpegs } from '../export/pinnedPdf.ts';
import type { ExtractedMember } from './qsEngine.ts';
import type { SheetReading } from './sheetMerge.ts';

const sampleBeam: ExtractedMember = {
  tag: 'B1',
  memberType: 'BEAM',
  width: 0.2,
  depth: 0.4,
  length: 4.0,
  count: 1,
  gridLocation: 'A/1-2',
  level: 'ชั้น 2',
  topRebar: '2-DB12',
  bottomRebar: '2-DB12',
  stirrupRebar: 'RB6@0.15',
  provenance: {
    confidence: 0.9,
    fieldSources: { width: 'drawing', depth: 'drawing', length: 'grid', rebar: 'drawing' },
    evidence: [{ page: 2, label: 'แบบขยายคาน', text: 'B1 0.20x0.40', method: 'vision' }],
  },
  review: { status: 'approved', at: '2026-12-06T00:00:00Z' },
};

test('computePrivateBid calculates direct + OH + profit + VAT and clamps invalid percentages', () => {
  const bid = computePrivateBid(100_000, { mode: 'private', overheadPct: 10, profitPct: 10, vatPct: 7 });
  assert.equal(bid.overheadThb, 10_000);
  assert.equal(bid.profitThb, 11_000);
  assert.equal(bid.subtotalThb, 121_000);
  assert.equal(bid.vatThb, 8_470);
  assert.equal(bid.grandTotalThb, 129_470);

  const neg = computePrivateBid(-500, { ...DEFAULT_PRIVATE_PRICING, overheadPct: -10, vatPct: 200 });
  assert.equal(neg.grandTotalThb, 0);
});

test('cloneFloorMembers clones only matching level, clears review, and does not share mutable refs', () => {
  const members: ExtractedMember[] = [
    sampleBeam,
    { ...sampleBeam, tag: 'B2', level: 'ชั้น 1' },
  ];
  assert.deepEqual(listMemberLevels(members), ['ชั้น 2', 'ชั้น 1']);
  const cloned = cloneFloorMembers(members, 'ชั้น 2', 'ชั้น 3');
  assert.equal(cloned.length, 1);
  assert.equal(cloned[0].level, 'ชั้น 3');
  assert.equal(cloned[0].review, undefined);
  assert.ok(cloned[0].provenance?.evidence[0].label.includes('โคลนจาก ชั้น 2'));
  cloned[0].provenance!.fieldSources.width = 'reviewer';
  assert.equal(sampleBeam.provenance?.fieldSources.width, 'drawing');
  assert.deepEqual(cloneFloorMembers(members, 'ชั้น 2', 'ชั้น 2'), []);
});

test('serializeProjectArchive and parseProjectArchive roundtrip and reject corrupt payloads', () => {
  const raw = serializeProjectArchive({ projectName: 'House 1', members: [sampleBeam] });
  const parsed = parseProjectArchive(raw);
  assert.equal(parsed.projectName, 'House 1');
  assert.equal(parsed.members.length, 1);
  assert.equal(parsed.members[0].tag, 'B1');

  assert.throws(() => parseProjectArchive('{bad json'), /JSON/);
  assert.throws(() => parseProjectArchive(JSON.stringify({ format: 'other', version: 1, members: [] })), /รูปแบบไฟล์/);
  assert.throws(() => parseProjectArchive(JSON.stringify({ format: 'structboq-project', version: 1, members: [{ tag: '', memberType: 'BEAM' }] })), /ไม่ถูกต้อง/);

  const sanitized = parseProjectArchive(JSON.stringify({
    format: 'structboq-project',
    version: 1,
    projectName: 'BadPrice',
    members: [sampleBeam],
    privatePricing: { mode: 'bogus', overheadPct: 'NaN', profitPct: 150, vatPct: -5 },
  }));
  assert.deepEqual(sanitized.privatePricing, { mode: 'gov', overheadPct: 0, profitPct: 100, vatPct: 0 });
});

test('createPlacedMember pins bboxNorm to clicked page coordinates and preserves section evidence', () => {
  const placed = createPlacedMember(sampleBeam, 5, { x: 0.5, y: 0.4 });
  assert.equal(placed.count, 1);
  assert.equal(placed.review, undefined);
  assert.equal(placed.provenance?.evidence[0].page, 5);
  assert.equal(placed.provenance?.evidence[0].method, 'manual');
  assert.ok(placed.provenance?.evidence[0].bboxNorm);
  assert.equal(placed.provenance?.evidence.length, 2);
});

test('snapPointToGrid snaps columns to grid intersection and beams to span length', () => {
  const reading: SheetReading = {
    page: 2,
    sheet_type: 'framing_plan',
    grid: {
      x: [{ label: 'A', offset_m: 0 }, { label: 'B', offset_m: 4.0 }],
      y: [{ label: '1', offset_m: 0 }, { label: '2', offset_m: 3.0 }],
    },
    instances: [
      { tag: 'C1', member_type: 'COLUMN', from_grid: 'A/1', box_2d: [190, 190, 210, 210] },
      { tag: 'C1', member_type: 'COLUMN', from_grid: 'B/1', box_2d: [190, 590, 210, 610] },
      { tag: 'C1', member_type: 'COLUMN', from_grid: 'A/2', box_2d: [490, 190, 510, 210] },
      { tag: 'C1', member_type: 'COLUMN', from_grid: 'B/2', box_2d: [490, 590, 510, 610] },
    ],
    sections: [],
  };
  const colSnap = snapPointToGrid({ x: 0.61, y: 0.49 }, reading, 'COLUMN');
  assert.equal(colSnap?.gridLocation, 'B/2');
  const beamSnap = snapPointToGrid({ x: 0.40, y: 0.21 }, reading, 'BEAM');
  assert.equal(beamSnap?.gridLocation, 'A/1-B/1');
  assert.equal(beamSnap?.spanM, 4.0);

  const placedBeam = createPlacedMember(sampleBeam, 2, { x: 0.40, y: 0.21 }, 'ชั้น 2', reading);
  assert.equal(placedBeam.gridLocation, 'A/1-B/1');
  assert.equal(placedBeam.length, 4.0);
});

test('evaluateProjectQa flags low/high steel ratio and missing dimensions', () => {
  const qaLow = evaluateProjectQa({
    totalConcreteVolumeM3: 10,
    totalRebarWeightKg: 400,
    items: [
      { status: 'NEEDS_REVIEW', widthM: 0, depthM: 0.4, lengthNetM: 4, volumeNetM3: 0, totalCostThb: 0 },
      { status: 'AUTO_RELEASE', widthM: 0.2, depthM: 0.4, lengthNetM: 4, volumeNetM3: 0.32, totalCostThb: 0 },
    ],
  } as any);
  assert.equal(qaLow.steelRatioKgPerM3, 40);
  assert.equal(qaLow.steelStatus, 'low');
  assert.equal(qaLow.missingDimCount, 1);
  assert.equal(qaLow.zeroCostCount, 1);
  assert.equal(qaLow.pendingReviewCount, 1);
  assert.ok(qaLow.warnings.length >= 3);
});

test('bytesToBase64/base64ToBytes roundtrip and buildPdfFromJpegs emits valid PDF-1.4', () => {
  const sample = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  assert.deepEqual(base64ToBytes(bytesToBase64(sample)), sample);

  const pdf = buildPdfFromJpegs([{ jpeg: sample, widthPx: 1000, heightPx: 700 }]);
  const text = new TextDecoder('latin1').decode(pdf);
  assert.ok(text.startsWith('%PDF-1.4\n'));
  assert.ok(text.includes('/Count 1'));
  assert.ok(text.includes('/Filter /DCTDecode'));
  assert.ok(text.includes('%%EOF'));
});

test('per-page gridline calibration (2-line distance), shift, copy isolation, snap, and beam sync', () => {
  const g0 = createDefaultPageGrid();
  assert.ok([...g0.x, ...g0.y].every(l => l.offsetM === 0)); // no guessed spacing
  // already calibrated: x: 1@0.25(0m), 2@0.50(3m), 3@0.75(6m)
  const g1 = { x: g0.x.map((l, i) => ({ ...l, offsetM: 3 * i })), y: g0.y.map((l, i) => ({ ...l, offsetM: 3 * i })) };
  // Default proportional rescale: setting 1-2 = 4.5m rescales 2-3 proportionally to 4.5m too (total = 9.0m)
  const calAdj = calibrateGridPairDistance(g1, 'x', 0, 1, 4.5);
  assert.equal(calAdj.x[0].offsetM, 0);
  assert.equal(calAdj.x[1].offsetM, 4.5);
  assert.equal(calAdj.x[2].offsetM, 9.0);

  // Single-span override (rescaleAll = false): only span 1-2 changes, span 2-3 stays 3.0m -> line 3 = 7.5m
  const calSingle = calibrateGridPairDistance(g1, 'x', 0, 1, 4.5, false);
  assert.equal(calSingle.x[1].offsetM, 4.5);
  assert.equal(calSingle.x[2].offsetM, 7.5);

  // Non-adjacent pair calibration: set total 1-3 = 8.0m -> rescales proportionally (2 at midpoint = 4.0m)
  const calTotal = calibrateGridPairDistance(g1, 'x', 0, 2, 8.0);
  assert.equal(calTotal.x[1].offsetM, 4);
  assert.equal(calTotal.x[2].offsetM, 8);

  // Per-page isolation: copy & shift page 2 without mutating page 1
  const g2 = shiftPageGrid(copyGridToPage(calAdj), 0.05, -0.02);
  assert.equal(g2.x[0].pos, 0.3);
  assert.equal(calAdj.x[0].pos, 0.25);

  // Direct snap on PageGrid for column & beam
  const colSnap = snapPointToPageGrid({ x: 0.26, y: 0.26 }, calAdj, 'COLUMN');
  assert.equal(colSnap?.gridLocation, '1/A');
  const beamSnap = snapPointToPageGrid({ x: 0.38, y: 0.255 }, calAdj, 'BEAM');
  assert.equal(beamSnap?.gridLocation, '1/A-2/A');
  assert.equal(beamSnap?.spanM, 4.5);

  // Beam sync updates only beams on that page matching the calibrated grid
  const members: ExtractedMember[] = [
    { ...sampleBeam, gridLocation: '1/A-2/A', length: 3.0, provenance: { confidence: 0.9, fieldSources: {}, evidence: [{ page: 1, label: 'plan', method: 'manual' }] } },
    { ...sampleBeam, gridLocation: '1/A-2/A', length: 3.0, provenance: { confidence: 0.9, fieldSources: {}, evidence: [{ page: 2, label: 'plan', method: 'manual' }] } },
  ];
  const updates = applyGridSpansToMembers(members, calAdj, 1);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].index, 0);
  assert.equal(updates[0].patch.length, 4.5);
});

test('cropped bubbles become grid axes: X and Y merge independently, names and distances kept on a re-crop', () => {
  const posX = [0.26, 0.5, 0.74];
  const gX = mergeDetectedGridAxis(undefined, 'x', posX);
  assert.equal(gX.x.length, 3);
  assert.equal(gX.y.length, 0);
  const gXY = mergeDetectedGridAxis(gX, 'y', [0.25, 0.75]);
  assert.equal(gXY.x.length, 3);
  assert.equal(gXY.y.length, 2);
  assert.equal(gXY.y[0].label, 'A');
  assert.equal(gXY.y[1].label, 'B');
  // spacing is not guessed: offsets stay 0 until the user enters a distance
  assert.ok([...gXY.x, ...gXY.y].every(l => l.offsetM === 0));

  // cropping the same bubbles again moves the lines but keeps the names and distances entered
  const named = { ...gXY, x: gXY.x.map((l, i) => ({ ...l, label: 'ABC'[i], offsetM: [0, 3.5, 5.7][i] })) };
  const again = mergeDetectedGridAxis(named, 'x', [0.27, 0.51, 0.73]);
  assert.deepEqual(again.x.map(l => [l.label, l.pos, l.offsetM]), [['A', 0.27, 0], ['B', 0.51, 3.5], ['C', 0.73, 5.7]]);
  // flags follow their positions through the sort
  assert.deepEqual(mergeDetectedGridAxis(undefined, 'x', [0.7, 0.3], [false, true]).x.map(l => [l.pos, l.onDrawnLine]), [[0.3, true], [0.7, false]]);
  // a different number of bubbles starts the axis over
  assert.equal(mergeDetectedGridAxis(named, 'x', [0.3, 0.7]).x[1].label, '2');
});

test('bubble crop: centers are the middle of each ring; digits, dimension line, ticks and text are not bubbles', () => {
  // a 320 x 70 px box over a row of 3 bubbles (r 12, 2 px rings) the way a plan draws them
  const w = 320, h = 70, cy = 20, r = 12;
  const centers = [40, 150, 280];
  for (const [lean, drawn] of [[0, true], [5, true], [-6, false]] as const) {
    const dark = new Uint8Array(w * h);
    const ink = (x: number, y: number) => { if (x >= 0 && y >= 0 && x < w && y < h) dark[Math.round(y) * w + Math.round(x)] = 1; };
    for (const c of centers) {
      for (let t = 0; t < 720; t++) for (const rr of [r, r - 1]) ink(c + rr * Math.cos((t * Math.PI) / 360), cy + rr * Math.sin((t * Math.PI) / 360));
      for (let y = cy - 5; y <= cy + 5; y++) { ink(c + lean, y); ink(c + lean + 1, y); } // the digit, leaning
      if (drawn) for (let y = cy + r; y < h; y++) if (y % 10 < 7) ink(c + 2, y); // dash-dot gridline below, drawn 2 px off the ring's middle
    }
    for (let x = 40; x <= 280; x++) ink(x, 55); // dimension line along part of the row, with ticks
    for (const x of centers) for (let y = 51; y <= 59; y++) ink(x - 1, y);
    for (let x = 85; x <= 105; x += 3) for (let y = 42; y <= 49; y++) ink(x, y); // dimension text "3.60": wide, short
    for (let x = 85; x <= 105; x++) { ink(x, 42); ink(x, 49); }
    const found = detectBubblesInCrop(dark, w, h, 'x');
    const got = found.map(f => f.c);
    assert.equal(got.length, 3, `lean ${lean}: ${got}`);
    // pixel centres: the ring around pixel 40 has its middle at 40.5
    got.forEach((g, i) => assert.ok(Math.abs(g - (centers[i] + 0.5)) <= 1, `lean ${lean}: ${got}`));
    // the line is moved onto the drawn gridline when there is one, else left at the ring's middle (null)
    const snapped = found.map(f => snapToDrawnLine(dark, w, h, 'x', f.c, f.across, f.r));
    snapped.forEach((v, i) => drawn ? assert.equal(v, centers[i] + 2.5, `snap ${snapped}`) : assert.equal(v, null, `no line ${snapped}`));
    // the same row as a column (axis y): transposed pixels give the same centers
    const tr = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) tr[x * h + y] = dark[y * w + x];
    const gotY = detectBubblesInCrop(tr, h, w, 'y').map(f => f.c);
    assert.equal(gotY.length, 3);
    gotY.forEach((g, i) => assert.ok(Math.abs(g - (centers[i] + 0.5)) <= 1, `axis y lean ${lean}: ${gotY}`));
  }
});

test('entering bays one by one keeps earlier bays exact, even when the hand-placed lines are off', () => {
  // drawing: 3.50 / 2.20 / 3.00 (total 8.70); lines placed by hand on the scan, slightly off scale
  let g = mergeDetectedGridAxis(undefined, 'x', [0.200, 0.442, 0.588, 0.790]);
  // an adjacent pair on an axis with no spacing yet scales the axis from that pair
  g = calibrateGridPairDistance(g, 'x', 1, 2, 2.2, false);
  assert.equal(Number((g.x[2].offsetM - g.x[1].offsetM).toFixed(3)), 2.2);
  for (const [a, d] of [[0, 3.5], [1, 2.2], [2, 3.0]] as const) g = calibrateGridPairDistance(g, 'x', a, a + 1, d, false);
  const bays = g.x.slice(1).map((l, i) => Number((l.offsetM - g.x[i].offsetM).toFixed(3)));
  assert.deepEqual(bays, [3.5, 2.2, 3.0]);

  // calibrating X updates beams along X only, never a beam along Y from the uncalibrated Y axis
  g = mergeDetectedGridAxis(g, 'y', [0.3, 0.6]);
  g.y[1].offsetM = 9; // stale Y value
  const members: ExtractedMember[] = [
    { ...sampleBeam, gridLocation: '1/A-2/A', length: 1 },
    { ...sampleBeam, gridLocation: '1/A-1/B', length: 4 },
  ];
  const updates = applyGridSpansToMembers(members, g, 2, 'x');
  assert.deepEqual(updates.map(u => [u.index, u.patch.length]), [[0, 3.5]]);
});

test('calibrateGridPairDistance snaps ±1.5cm scan jitter (2.99/1.01 -> 3.00/1.00) while preserving exact typed spans', () => {
  // Mirrors real scan: A-B=1.00, B-C=3.00, C-D=1.00 (total 5.00), with 1px jitter producing 2.99 & 1.01 raw
  const g0 = mergeDetectedGridAxis(undefined, 'y', [0.2000, 0.3000, 0.5991, 0.7000]);
  const cal1 = calibrateGridPairDistance(g0, 'y', 0, 1, 1.0, true);
  const bays1 = cal1.y.slice(1).map((l, i) => Number((l.offsetM - cal1.y[i].offsetM).toFixed(3)));
  assert.deepEqual(bays1, [1.0, 3.0, 1.0]);
  assert.equal(cal1.y[3].offsetM, 5.0);

  // Calibrating overall span A-D = 5.00 also gives exact [1.0, 3.0, 1.0]
  const calTotal = calibrateGridPairDistance(g0, 'y', 0, 3, 5.0, true);
  const baysT = calTotal.y.slice(1).map((l, i) => Number((l.offsetM - calTotal.y[i].offsetM).toFixed(3)));
  assert.deepEqual(baysT, [1.0, 3.0, 1.0]);

  // Exact non-modular typed distance (e.g. 2.83m) is NEVER altered
  const calExact = calibrateGridPairDistance(g0, 'y', 0, 1, 2.83, true);
  assert.equal(calExact.y[1].offsetM, 2.83);

  // 2.98m scan jitter on a 3.00m bay snaps cleanly to 3.00m (both bays = 3.00m)
  const g3 = mergeDetectedGridAxis(undefined, 'x', [0.1000, 0.3000, 0.4987]);
  const cal3 = calibrateGridPairDistance(g3, 'x', 0, 1, 3.0, true);
  const bays3 = cal3.x.slice(1).map((l, i) => Number((l.offsetM - cal3.x[i].offsetM).toFixed(3)));
  assert.deepEqual(bays3, [3.0, 3.0]);
});

test('two side-by-side plans on the SAME page keep separate gridlines and independent calibration', () => {
  // Crop Plan 1 (left side of sheet: x = 0.10..0.38)
  const p1 = mergeDetectedGridAxis(undefined, 'x', [0.10, 0.24, 0.38]);
  // Crop Plan 2 (right side of SAME sheet: x = 0.58..0.88) -> must KEEP Plan 1 and add Plan 2!
  const both = mergeDetectedGridAxis(p1, 'x', [0.58, 0.73, 0.88]);
  assert.equal(both.x.length, 6);
  assert.deepEqual(both.x.map(l => l.plan), [0, 0, 0, 1, 1, 1]);

  // Calibrate Plan 1 (indices 0-1 = 3.0m) without affecting Plan 2 (indices 3-5 stay 0)
  const cal1 = calibrateGridPairDistance(both, 'x', 0, 1, 3.0, true);
  assert.deepEqual(cal1.x.slice(0, 3).map(l => l.offsetM), [0, 3, 6]);
  assert.deepEqual(cal1.x.slice(3, 6).map(l => l.offsetM), [0, 0, 0]);

  // Calibrate Plan 2 (indices 3-4 = 4.0m) without affecting Plan 1
  const cal2 = calibrateGridPairDistance(cal1, 'x', 3, 4, 4.0, true);
  assert.deepEqual(cal2.x.slice(0, 3).map(l => l.offsetM), [0, 3, 6]);
  assert.deepEqual(cal2.x.slice(3, 6).map(l => l.offsetM), [0, 4, 8]);
});

test('seedPageGridFromReading rejects unfitted/collapsed grids and merges nearly-aligned stacked plan axes', () => {
  // Missing pos + no fitted instances -> MUST return null (never dump bogus 0.18..0.82 lines over text!)
  const unfitted: SheetReading = {
    page: 1, sheet_type: 'footing_plan', sections: [], instances: [],
    grid: { x: [{ label: '1', offset_m: 0 }, { label: '2', offset_m: 3 }], y: [{ label: 'A', offset_m: 0 }, { label: 'B', offset_m: 3 }] },
  };
  assert.equal(seedPageGridFromReading(unfitted), null);

  // Collapsed Y lines (A and B within 0.003 of each other) -> MUST return null
  const collapsed: SheetReading = {
    page: 1, sheet_type: 'footing_plan', sections: [], instances: [],
    grid: {
      x: [{ label: '1', offset_m: 0, pos: 0.55 }, { label: '2', offset_m: 3, pos: 0.70 }],
      y: [{ label: 'A', offset_m: 0, pos: 0.680 }, { label: 'B', offset_m: 3, pos: 0.683 }],
    },
  };
  assert.equal(seedPageGridFromReading(collapsed), null);

  // Two stacked plans sharing X within 0.004 jitter -> X drawn ONCE (3 lines, not 6), Y kept separate (plan 0 & 1)
  const stacked: SheetReading = {
    page: 1, sheet_type: 'footing_plan', sections: [], instances: [],
    plan_grids: [
      {
        title: 'แบบตอกเข็ม',
        x: [{ label: '1', offset_m: 0, pos: 0.550 }, { label: '2', offset_m: 3, pos: 0.650 }, { label: '3', offset_m: 6, pos: 0.750 }],
        y: [{ label: 'A', offset_m: 0, pos: 0.20 }, { label: 'B', offset_m: 3, pos: 0.40 }],
      },
      {
        title: 'แบบฐานแผ่',
        x: [{ label: '1', offset_m: 0, pos: 0.553 }, { label: '2', offset_m: 3, pos: 0.652 }, { label: '3', offset_m: 6, pos: 0.754 }],
        y: [{ label: 'A', offset_m: 0, pos: 0.60 }, { label: 'B', offset_m: 3, pos: 0.80 }],
      },
    ],
  };
  const seeded = seedPageGridFromReading(stacked)!;
  assert.equal(seeded.x.length, 3, 'Shared X columns merge cleanly instead of duplicating into 6 lines');
  assert.equal(seeded.y.length, 4, 'Two vertically stacked plans keep separate Y rows');
  assert.deepEqual(seeded.y.map(l => l.plan), [0, 0, 1, 1]);
});

test('evaluateProjectQa flags a piece far larger than its type median, and pending reviews', () => {
  const col = (tag: string, vol: number, count = 1, extra: any = {}) =>
    ({ tag, memberType: 'COLUMN', status: 'AUTO_RELEASE', count, widthM: 0.2, depthM: 0.2, lengthNetM: 3, volumeNetM3: vol, totalCostThb: 1, ...extra });
  const base = { totalConcreteVolumeM3: 10, totalRebarWeightKg: 1000 };
  // 5 columns at 0.12 m3/pc; C9 holds 0.7 m3 in one piece (> 5 x median) -> flagged
  const qa = evaluateProjectQa({ ...base, items: [col('C1', 0.12), col('C2', 0.24, 2), col('C3', 0.12), col('C4', 0.12), col('C9', 0.7)] } as any);
  assert.deepEqual(qa.outlierTags, ['C9']);
  assert.ok(qa.warnings.some(w => w.includes('C9')));
  // same volume spread over 6 pieces is 0.117 per piece: not an outlier
  assert.deepEqual(evaluateProjectQa({ ...base, items: [col('C1', 0.12), col('C2', 0.12), col('C3', 0.12), col('C4', 0.12), col('C9', 0.7, 6)] } as any).outlierTags, []);
  // fewer than 5 of a type: no median check
  assert.deepEqual(evaluateProjectQa({ ...base, items: [col('C1', 0.12), col('C2', 0.12), col('C9', 0.7)] } as any).outlierTags, []);
  // a rejected item is ignored; an unreviewed NEEDS_REVIEW item is counted
  const qa2 = evaluateProjectQa({ ...base, items: [col('C1', 0.12, 1, { status: 'NEEDS_REVIEW' }), col('C2', 9, 1, { status: 'REJECTED' })] } as any);
  assert.equal(qa2.pendingReviewCount, 1);
  assert.ok(qa2.warnings.some(w => w.includes('รอผู้ตรวจ')));
});

test('unusedBackupPdfs keeps only drawings a backup slot points to', () => {
  const rec = (pdfKey?: string) => ({ savedAt: '', projectName: 'p', memberCount: 1, raw: '{}', pdfKey });
  assert.deepEqual(unusedBackupPdfs([rec('k2'), rec('k1')], ['k0', 'k1', 'k2']), ['k0']);
  assert.deepEqual(unusedBackupPdfs([rec('k2'), undefined, rec()], ['k1', 'k2']), ['k1']);
});

test('two plans side by side on one page: rows drawn once, each plan keeps its own columns, spans stay inside a plan', () => {
  const rows = [{ label: 'A', offset_m: 0, pos: 0.3 }, { label: 'B', offset_m: 4, pos: 0.6 }];
  const cols = (x0: number, bay: number) => [0, 1, 2].map(i => ({ label: String(i + 1), offset_m: i * bay, pos: x0 + i * 0.1 }));
  const reading: SheetReading = {
    page: 12, sheet_type: 'framing_plan', sections: [], instances: [],
    grid: { x: cols(0.1, 3), y: rows },
    plan_grids: [{ title: 'แปลนคาน ชั้น 1', x: cols(0.1, 3), y: rows }, { title: 'แปลนโครงหลังคา', x: cols(0.6, 3.2), y: rows }],
  };
  const g = seedPageGridFromReading(reading)!;
  assert.deepEqual(g.y.map(l => [l.label, l.pos, l.plan]), [['A', 0.3, undefined], ['B', 0.6, undefined]]);
  assert.deepEqual(g.x.map(l => [l.label, l.pos, l.plan]), [['1', 0.1, 0], ['2', 0.2, 0], ['3', 0.3, 0], ['1', 0.6, 1], ['2', 0.7, 1], ['3', 0.8, 1]]);
  // no beam across the gap between the plans
  assert.equal(snapPointToPageGrid({ x: 0.45, y: 0.3 }, g, 'BEAM'), null);
  assert.equal(snapPointToPageGrid({ x: 0.65, y: 0.3 }, g, 'BEAM')!.spanM, 3.2);
  // a distance between two lines of different plans is refused; inside a plan it counts from that plan's first line
  assert.equal(calibrateGridPairDistance(g, 'x', 2, 3, 5), g);
  const cal = calibrateGridPairDistance(g, 'x', 3, 4, 3.5, false);
  assert.deepEqual(cal.x.map(l => l.offsetM), [0, 3, 6, 0, 3.5, 6.7]);
  // a beam named 1/A-2/A in the right plan takes that plan's 1-2
  const beam = { ...sampleBeam, gridLocation: '1/A-2/A', length: 3, provenance: { evidence: [{ page: 12, bboxNorm: [0.62, 0.29, 0.68, 0.31] as [number, number, number, number], label: 'x', method: 'vision' as const }], fieldSources: {}, confidence: 1, conflicts: [] } };
  assert.equal(applyGridSpansToMembers([beam], cal, 12, 'x')[0].patch.length, 3.5);
  // cropping the left plan's bubbles again re-centres its three lines; the right plan's lines stay as they were
  const re = mergeDetectedGridAxis(cal, 'x', [0.205, 0.105, 0.305]);
  assert.deepEqual(re.x.map(l => [l.label, l.pos, l.plan, l.offsetM]), [['1', 0.105, 0, 0], ['2', 0.205, 0, 3], ['3', 0.305, 0, 6], ['1', 0.6, 1, 0], ['2', 0.7, 1, 3.5], ['3', 0.8, 1, 6.7]]);
});
