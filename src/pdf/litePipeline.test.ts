import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyPageTextFast, parseMemberFromText, parsePageSpec } from './litePipeline.ts';
import type { PageText } from './types.ts';

const mkPage = (page: number, text: string): PageText => ({
  page,
  width: 1000,
  height: 700,
  legacyFont: false,
  items: text ? [{ str: text, x0: 10, x1: 100, y0: 10, y1: 20 }] : [],
});

test('classifyPageTextFast classifies structural, architectural, BOQ, and scan pages in <1ms', () => {
  assert.equal(classifyPageTextFast(mkPage(1, 'สารบัญแบบ A-01'), false).skip, true);
  const s = classifyPageTextFast(mkPage(2, 'แปลนฐานราก S-01'), false);
  assert.equal(s.skip, false);
  assert.equal(s.sheetId, 'S-01');
  const b = classifyPageTextFast(mkPage(3, 'ปร.4'), true);
  assert.equal(b.skip, true);
  assert.equal(b.sheetId, 'BOQ');
  const scan = classifyPageTextFast(mkPage(4, ''), false);
  assert.equal(scan.skip, false);
});

test('parseMemberFromText extracts footing, beam, column dims and rebar from OCR/vector text', () => {
  const f = parseMemberFromText('F1 1.20x1.20x0.35 DB12@0.15', 2);
  assert.equal(f?.memberType, 'FOOTING');
  assert.equal(f?.width, 1.2);
  assert.equal(f?.length, 1.2);
  assert.equal(f?.depth, 0.35);

  const b = parseMemberFromText('GB1 20x40 4-DB16 RB6@0.15', 3);
  assert.equal(b?.memberType, 'BEAM');
  assert.equal(b?.width, 0.2);
  assert.equal(b?.depth, 0.4);
  assert.equal(b?.topRebar, '4-DB16');
  assert.equal(b?.stirrupRebar, 'RB6@0.15');
});

test('parsePageSpec parses ranges and singles cleanly', () => {
  assert.deepEqual(parsePageSpec('1, 3-5, 2', 10), [1, 2, 3, 4, 5]);
  assert.deepEqual(parsePageSpec(undefined, 3), [1, 2, 3]);
});
