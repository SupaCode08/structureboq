import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyPageTextFast, parseMemberFromText, parseMembersFromText, parsePageSpec } from './litePipeline.ts';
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
