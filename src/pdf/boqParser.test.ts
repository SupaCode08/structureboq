import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBoqPages, boqTotalsByVariant } from './boqParser.ts';
import type { PageText, TextItem } from './types.ts';

// a ปร.4 page: ลำดับ | รายการ | จำนวน | หน่วย | ค่าวัสดุ (ราคา/หน่วย, จำนวนเงิน) | ค่าแรง (ราคา/หน่วย, จำนวนเงิน) | รวม
const X = { no: 40, desc: 80, qty: 300, unit: 360, mRate: 420, mAmt: 480, lRate: 540, lAmt: 600, total: 660 };
const cell = (str: string, x: number, y: number): TextItem => ({ str, x0: x, x1: x + Math.max(8, str.length * 4), y0: y, y1: y + 8 });
const row = (y: number, no: string, desc: string, qty: string, unit: string, ...money: string[]) => [
  cell(no, X.no, y), cell(desc, X.desc, y), cell(qty, X.qty, y), cell(unit, X.unit, y),
  ...money.map((m, i) => cell(m, [X.mRate, X.mAmt, X.lRate, X.lAmt, X.total][i], y)),
].filter(c => c.str);
const page = (rows: TextItem[][], ocr = false): PageText => ({
  page: 3, width: 700, height: 900, legacyFont: false, ocr,
  items: [cell('ลำดับ', X.no - 20, 10), cell('รายการ', X.desc + 60, 10), cell('จำนวน', X.qty, 10), cell('หน่วย', X.unit, 10), ...rows.flat()],
});

test('BOQ check: quantity × unit rate = amount holds -> line is checked ok', () => {
  const doc = parseBoqPages([page([row(30, '2.3.1', 'คอนกรีตฐานราก', '11.60', 'ลบ.ม.', '2,100.00', '24,360.00', '616.38', '7,150.00', '31,510.00')])], 'a.pdf');
  assert.equal(doc.lines[0].quantity, 11.6);
  assert.equal(doc.lines[0].quantityCheck, 'ok');
  assert.ok(!doc.warnings.some(w => /ผลคูณ/.test(w)));
});

test('BOQ check: a misread quantity both price pairs disagree with is corrected, and the read value is kept', () => {
  // OCR dropped the decimal point: 24.51 read as 2451 — material and labour amounts both say 24.51
  const doc = parseBoqPages([page([row(30, '2.3.4', 'คอนกรีตพื้นวางบนดิน', '2451', 'ลบ.ม.', '2,100.00', '51,471.00', '590.00', '14,460.90', '65,931.90')], true)], 'scan.pdf');
  const ln = doc.lines[0];
  assert.equal(ln.quantity, 24.51);
  assert.equal(ln.quantityRead, 2451);
  assert.equal(ln.quantityCheck, 'corrected');
  assert.ok(doc.warnings.some(w => /2\.3\.4/.test(w) && /2451/.test(w) && /24\.51/.test(w)));
  const src = Object.values(boqTotalsByVariant(doc))[0].structural_concrete_m3.sources[0];
  assert.match(src.text, /แก้จาก 2451/);
});

test('BOQ check: only one priced pair disagreeing is flagged, never changed', () => {
  const doc = parseBoqPages([page([row(30, '2.1.1', 'งานขุดดินฐานราก', '1183', 'ลบ.ม.', '-', '-', '150.00', '17,745.00', '17,745.00')], true)], 'scan.pdf');
  const ln = doc.lines[0];
  assert.equal(ln.quantity, 1183, 'one witness is not enough to change a read value');
  assert.equal(ln.quantityCheck, 'mismatch');
  assert.ok(doc.warnings.some(w => /2\.1\.1/.test(w) && /ตรวจต้นฉบับ/.test(w)));
  assert.match(Object.values(boqTotalsByVariant(doc))[0].excavation_m3.sources[0].text, /ไม่ตรงผลคูณ/);
});

test('BOQ check: a line without prices is left unchecked', () => {
  const doc = parseBoqPages([page([row(30, '2.1.1', 'งานขุดดินฐานราก', '118.30', 'ลบ.ม.')])], 'q.pdf');
  assert.equal(doc.lines[0].quantity, 118.3);
  assert.equal(doc.lines[0].quantityCheck, undefined);
});

test('BOQ check: one pair agreeing means the quantity is right (the other price was misread)', () => {
  const doc = parseBoqPages([page([row(30, '2.3.1', 'คอนกรีตฐานราก', '11.60', 'ลบ.ม.', '2,100.00', '24,360.00', '616.38', '71,500.00', '95,860.00')], true)], 'b.pdf');
  assert.equal(doc.lines[0].quantity, 11.6);
  assert.equal(doc.lines[0].quantityCheck, 'ok');
});
