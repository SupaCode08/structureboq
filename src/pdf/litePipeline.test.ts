import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyPageTextFast,
  dedupeTiledWords,
  dedupeTopAndSideViews,
  extractLineSegmentsFromBinarized,
  isPlanSheetType,
  mergeCroppedMemberIntoExisting,
  parseMemberFromText,
  parseMembersFromText,
  parsePageSpec,
} from './litePipeline.ts';
import type { PageText } from './types.ts';

const mkPage = (page: number, text: string): PageText => ({
  page,
  width: 1000,
  height: 700,
  legacyFont: false,
  items: text ? [{ str: text, x0: 10, x1: 100, y0: 10, y1: 20 }] : [],
});

test('classifyPageTextFast classifies structural, architectural, index, BOQ, and scan pages', () => {
  assert.equal(classifyPageTextFast(mkPage(1, 'สารบัญแบบ A-01'), false).skip, true);
  const s = classifyPageTextFast(mkPage(2, 'แปลนฐานราก S-01'), false);
  assert.equal(s.skip, false);
  assert.equal(s.sheetId, 'S-01');
  const idx = classifyPageTextFast(mkPage(3, 'A-01 S-01 สารบัญ'), false);
  assert.equal(idx.skip, true);
  const b = classifyPageTextFast(mkPage(4, 'ปร.4'), true);
  assert.equal(b.skip, true);
  assert.equal(b.sheetId, 'BOQ');
  const scan = classifyPageTextFast(mkPage(5, ''), false);
  assert.equal(scan.skip, false);
});

test('parseMemberFromText uses barNotation and NEVER guesses unread length/thickness', () => {
  const f = parseMemberFromText('F1 1.20x1.20x0.35 DB12@0.15', 2);
  assert.equal(f?.memberType, 'FOOTING');
  assert.equal(f?.width, 1.2);
  assert.equal(f?.length, 1.2);
  assert.equal(f?.depth, 0.35);
  assert.equal(f?.stirrupRebar, 'DB12@0.15');

  // Beam without length: length MUST be 0 (missing), never guessed 4.0m
  const b = parseMemberFromText('GB1 20x40 2-DB16 3-DB12 RB6@0.15', 3);
  assert.equal(b?.memberType, 'BEAM');
  assert.equal(b?.width, 0.2);
  assert.equal(b?.depth, 0.4);
  assert.equal(b?.length, 0);
  assert.equal(b?.provenance?.fieldSources.length, 'missing');
  assert.equal(b?.topRebar, '2-DB16');
  assert.equal(b?.bottomRebar, '3-DB12');
  assert.equal(b?.stirrupRebar, 'RB6@0.15');
});

test('parseMembersFromText extracts multiple rows from a single cropped schedule table', () => {
  const table = [
    'B1 0.20x0.40 2-DB16 2-DB12 RB6@0.15',
    'B2 0.20x0.50 3-DB16 3-DB16 RB6@0.12',
    'C1 0.25x0.25 4-DB16 RB6@0.15',
  ].join('\n');
  const list = parseMembersFromText(table, 5);
  assert.equal(list.length, 3);
  assert.deepEqual(list.map(m => m.tag), ['B1', 'B2', 'C1']);
});

test('parsePageSpec parses ranges and singles cleanly', () => {
  assert.deepEqual(parsePageSpec('1, 3-5, 2', 10), [1, 2, 3, 4, 5]);
  assert.deepEqual(parsePageSpec(undefined, 3), [1, 2, 3]);
});

test('dedupeTopAndSideViews merges side/detail view into top view plan member without double counting', () => {
  const planB1 = {
    tag: 'B1', memberType: 'BEAM' as const, width: 0, depth: 0, length: 4.0, count: 1, unit: 'm',
    gridLocation: '1/A-2/A', level: 'ชั้น 1',
    provenance: { confidence: 0.9, fieldSources: { length: 'grid' as const }, evidence: [{ page: 4, label: 'แปลนคาน', method: 'vision' as const }] },
  };
  const planB1OtherSpan = {
    ...planB1, gridLocation: '2/A-3/A', length: 3.0,
  };
  const sectionB1 = {
    tag: 'B1', memberType: 'BEAM' as const, width: 0.2, depth: 0.4, length: 0, count: 1, unit: 'm',
    gridLocation: 'น.9', level: 'ชั้น 1', topRebar: '2-DB16', bottomRebar: '3-DB12', stirrupRebar: 'RB6@0.15',
    provenance: { confidence: 0.85, fieldSources: { width: 'drawing' as const, depth: 'drawing' as const }, evidence: [{ page: 9, label: 'แบบขยาย', method: 'vision' as const }] },
  };
  const deduped = dedupeTopAndSideViews([planB1, planB1OtherSpan, sectionB1]);
  assert.equal(deduped.length, 2, 'Two distinct plan spans stay separate; side/detail view merges into plan member');
  assert.equal(deduped[0].width, 0.2);
  assert.equal(deduped[0].depth, 0.4);
  assert.equal(deduped[0].length, 4.0);
  assert.equal(deduped[0].topRebar, '2-DB16');
  assert.equal(deduped[0].provenance?.evidence.length, 2);

  // mergeCroppedMemberIntoExisting updates existing tag instead of adding duplicate
  const res = mergeCroppedMemberIntoExisting([planB1], sectionB1);
  assert.equal(res.action, 'update');
  if (res.action === 'update') {
    assert.equal(res.patch.width, 0.2);
    assert.equal(res.patch.depth, 0.4);
    assert.equal(res.patch.length, undefined, 'Never clobber existing plan span length');
  }
  assert.equal(isPlanSheetType('framing_plan'), true);
  assert.equal(isPlanSheetType('section_detail'), false);
});

test('extractLineSegmentsFromBinarized extracts normalized hsegs/vsegs and dedupeTiledWords collapses seam duplicates', () => {
  const w = 200, h = 200;
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  const drawDark = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    rgba[i] = rgba[i + 1] = rgba[i + 2] = 0;
  };
  // Draw one horizontal gridline at y=40 (x=20..180) and one vertical gridline at x=100 (y=20..180)
  for (let x = 20; x <= 180; x++) { drawDark(x, 40); drawDark(x, 41); }
  for (let y = 20; y <= 180; y++) { drawDark(100, y); drawDark(101, y); }

  const { hsegs, vsegs } = extractLineSegmentsFromBinarized(rgba, w, h);
  assert.equal(hsegs.length, 1);
  assert.equal(vsegs.length, 1);
  assert.ok(Math.abs(hsegs[0][1] - 0.2) < 0.02);
  assert.ok(Math.abs(vsegs[0][0] - 0.5) < 0.02);

  // Overlapping tile seam duplicate keeps higher-confidence word only
  const deduped = dedupeTiledWords([
    { text: 'B1', x0: 0.49, y0: 0.20, x1: 0.51, y1: 0.22, vertical: false, conf: 72 },
    { text: 'B1', x0: 0.492, y0: 0.201, x1: 0.512, y1: 0.221, vertical: false, conf: 91 },
    { text: 'B1', x0: 0.70, y0: 0.20, x1: 0.72, y1: 0.22, vertical: false, conf: 88 },
  ]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].conf, 91);
});
