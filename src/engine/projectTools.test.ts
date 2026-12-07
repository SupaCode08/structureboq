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
  detectBubblePositionsFromProfile,
  evaluateProjectQa,
  listMemberLevels,
  mergeDetectedGridAxis,
  parseProjectArchive,
  serializeProjectArchive,
  shiftPageGrid,
  snapPointToGrid,
  snapPointToPageGrid,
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
  const g1 = createDefaultPageGrid(); // x: 1@0.25(0m), 2@0.50(3m), 3@0.75(6m)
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

test('bubble crop detector finds 3 grid bubbles from 1D ink profile and merges X/Y axes independently', () => {
  const profile = new Array<number>(100).fill(0);
  // Simulate 3 hollow circle bubbles around index 10, 50, 90
  for (const c of [10, 50, 90]) {
    profile[c - 2] = 0.6;
    profile[c - 1] = 0.2;
    profile[c] = 0.4;
    profile[c + 1] = 0.2;
    profile[c + 2] = 0.6;
  }
  const posX = detectBubblePositionsFromProfile(profile, 0.2, 0.8);
  assert.equal(posX.length, 3);
  assert.ok(Math.abs(posX[0] - 0.26) < 0.02);
  assert.ok(Math.abs(posX[1] - 0.5) < 0.02);
  assert.ok(Math.abs(posX[2] - 0.74) < 0.02);

  const gX = mergeDetectedGridAxis(undefined, 'x', posX);
  assert.equal(gX.x.length, 3);
  assert.equal(gX.y.length, 0);
  const gXY = mergeDetectedGridAxis(gX, 'y', [0.25, 0.75]);
  assert.equal(gXY.x.length, 3);
  assert.equal(gXY.y.length, 2);
  assert.equal(gXY.y[0].label, 'A');
  assert.equal(gXY.y[1].label, 'B');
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
