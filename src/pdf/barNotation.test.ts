import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBarNote, barPhrases, gradeBySize, formatBar } from './barNotation.ts';

test('bar counts as written on Thai drawings', () => {
  assert.deepEqual(parseBarNote('2-DB16'), { kind: 'count', n: 2, grade: 'DB', dia: 16 });
  assert.deepEqual(parseBarNote('3RB12'), { kind: 'count', n: 3, grade: 'RB', dia: 12 });
  assert.deepEqual(parseBarNote('2-RB2'), { kind: 'count', n: 2, grade: 'RB', dia: 12 });
  assert.deepEqual(parseBarNote('2-015aa.'), { kind: 'count', n: 2, grade: null, dia: 15 });
  assert.deepEqual(parseBarNote('06HH.@0.175'), { kind: 'spacing', grade: null, dia: 6, s: 0.175 });
  assert.deepEqual(parseBarNote('3-RB9'), { kind: 'count', n: 3, grade: 'RB', dia: 9 });
  assert.deepEqual(parseBarNote('4ø12มม.'), { kind: 'count', n: 4, grade: null, dia: 12 });
  assert.deepEqual(parseBarNote('2 - Ø16 mm.'), { kind: 'count', n: 2, grade: null, dia: 16 });
  assert.deepEqual(parseBarNote('4012'), { kind: 'count', n: 4, grade: null, dia: 12 });
  assert.equal(parseBarNote('0.20'), null);
  assert.equal(parseBarNote('2562'), null);
  assert.equal(parseBarNote('62088'), null);
  assert.equal(parseBarNote('1:20'), null);
  assert.equal(parseBarNote('2-DB13'), null);
});

test('footing meshes, including OCR look-alikes of ø', () => {
  for (const t of ['5+5ø12มม.', '5+5¢12', '5+5612', '5+5-DB12', '5 + 5 Ø12'])
    assert.equal(parseBarNote(t)?.kind, 'mesh', t);
  assert.deepEqual(parseBarNote('7+8-DB12'), { kind: 'mesh', a: 7, b: 8, grade: 'DB', dia: 12 });
  assert.deepEqual(parseBarNote('6+11-DB12'), { kind: 'mesh', a: 6, b: 11, grade: 'DB', dia: 12 });
  assert.equal(parseBarNote('1+3:5'), null);
});

test('spaced bars: stirrups, slab and footing meshes', () => {
  assert.deepEqual(parseBarNote('RB6@0.20'), { kind: 'spacing', grade: 'RB', dia: 6, s: 0.2 });
  assert.deepEqual(parseBarNote('ป-RB6 mm.@ 0.20 m.'), { kind: 'spacing', grade: 'RB', dia: 6, s: 0.2 });
  assert.deepEqual(parseBarNote('Ø12mm.@0.15m.'), { kind: 'spacing', grade: null, dia: 12, s: 0.15 });
  assert.deepEqual(parseBarNote('DB12@0.20'), { kind: 'spacing', grade: 'DB', dia: 12, s: 0.2 });
  assert.deepEqual(parseBarNote('ø9@20ซม.'), { kind: 'spacing', grade: null, dia: 9, s: 0.2 });
  assert.equal(parseBarNote('RB6@1.50'), null);
});

test('bar text split by OCR is joined along the line', () => {
  const w = (text: string, x0: number, x1: number, y0 = 0.5) => ({ text, x0, x1, y0, y1: y0 + 0.01 });
  const got = barPhrases([w('5+5', 0.5, 0.52), w('ø12มม.', 0.523, 0.55), w('0.95', 0.7, 0.72), w('RB6', 0.3, 0.315), w('@0.20', 0.317, 0.34)]);
  assert.deepEqual(got.map(g => formatBar(g.note)).sort(), ['5+5-DB12', 'RB6@0.20']);
  assert.equal(barPhrases([w('5+5', 0.5, 0.52), w('12', 0.6, 0.61)]).length, 0);
  assert.equal(barPhrases([w('7', 0.5, 0.51), w('4ø12', 0.515, 0.54)])[0].text, '4ø12');
  assert.equal(barPhrases([w('RB6', 0.3, 0.315), w('@0.20', 0.317, 0.34, 0.53)]).length, 0);
});

test('an unmarked ø takes the grade the set writes for that size', () => {
  const set = gradeBySize(['2-RB12', '3-RB12', '2-DB16', 'RB6@0.20']);
  assert.equal(formatBar(parseBarNote('Ø12mm.@0.15m.')!, set), 'RB12@0.15');
  assert.equal(formatBar(parseBarNote('5+5ø12')!, gradeBySize(['4-DB12'])), '5+5-DB12');
  assert.equal(formatBar(parseBarNote('5+5ø12')!), '5+5-DB12');
  assert.equal(formatBar(parseBarNote('ø9@0.25')!), 'RB9@0.25');
});

test('OCR forms of ø and ป seen on scanned and outline-font sheets', () => {
  assert.deepEqual(parseBarNote('2816'), { kind: 'count', n: 2, grade: null, dia: 16 });
  assert.deepEqual(parseBarNote('3@16'), { kind: 'count', n: 3, grade: null, dia: 16 });
  assert.deepEqual(parseBarNote('Uz6มม.@0.15'), { kind: 'spacing', grade: null, dia: 6, s: 0.15 });
  assert.deepEqual(parseBarNote('U06MM.@0.15'), { kind: 'spacing', grade: null, dia: 6, s: 0.15 });
  assert.equal(parseBarNote('@0.15'), null);
});

test('a ø dropped by OCR between count and size is restored only across a letter-wide gap', () => {
  const w = (text: string, x0: number, x1: number) => ({ text, x0, x1, y0: 0.255, y1: 0.262 });
  assert.deepEqual(barPhrases([w('5+5', 0.711, 0.722), w('12', 0.734, 0.743)]).map(g => formatBar(g.note)), ['5+5-DB12']);
  assert.equal(barPhrases([w('5+5', 0.711, 0.722), w('12', 0.76, 0.77)]).length, 0);
  assert.equal(barPhrases([w('0.95', 0.5, 0.52), w('12', 0.53, 0.54)]).length, 0);
});

test('label-OCR forms: damaged ป/ø before a spaced bar, Thai look-alikes of ø, Latin "มม."', () => {
  assert.deepEqual(parseBarNote('ๆ179มม.@0.20'), { kind: 'spacing', grade: null, dia: 9, s: 0.2 });
  assert.deepEqual(parseBarNote('ป676มม.@0.15'), { kind: 'spacing', grade: null, dia: 6, s: 0.15 });
  assert.deepEqual(parseBarNote('=--ป69 มม.@0.20'), { kind: 'spacing', grade: null, dia: 9, s: 0.2 });
  assert.deepEqual(parseBarNote('3ผู16มม.'), { kind: 'count', n: 3, grade: null, dia: 16 });
  assert.deepEqual(parseBarNote('2016 WU.'), { kind: 'count', n: 2, grade: null, dia: 16 });
  assert.equal(parseBarNote('1:20'), null);
  assert.equal(parseBarNote('S62088'), null);
  assert.equal(parseBarNote('F(0.95X0.95)'), null);
});

test('a stirrup whose "มม." OCR dropped still joins its spacing', () => {
  const w = (text: string, x0: number, x1: number) => ({ text, x0, x1, y0: 0.5, y1: 0.508 });
  const got = barPhrases([w('1.', 0.447, 0.453), w('26', 0.455, 0.463), w('.@0.15', 0.475, 0.495)]);
  assert.deepEqual(got.map(g => formatBar(g.note)), ['RB6@0.15']);
  assert.deepEqual(parseBarNote('ป.ø6มม.@0.175ม.'), { kind: 'spacing', grade: null, dia: 6, s: 0.175 });
});

test('spacing keeps a third decimal when it has one', () => {
  assert.equal(formatBar(parseBarNote('RB6@0.175')!), 'RB6@0.175');
  assert.equal(formatBar(parseBarNote('RB6@0.2')!), 'RB6@0.20');
});

test('a spacing cut short by OCR is restored to the written series', () => {
  assert.equal(formatBar(parseBarNote('RB6@0.17')!), 'RB6@0.175');
  assert.equal(formatBar(parseBarNote('RB6@0.12')!), 'RB6@0.125');
  assert.equal(formatBar(parseBarNote('RB6@0.15')!), 'RB6@0.15');
});

test('ties set in pairs: "2-RB6@0.10", also split by OCR into "2-RB6" "@" "0.10"', () => {
  assert.deepEqual(parseBarNote('2-RB6@0.10'), { kind: 'spacing', grade: 'RB', dia: 6, s: 0.1, legs: 2 });
  assert.equal(parseBarNote('2-6@0.10'), null);
  const w = (text: string, x0: number, x1: number) => ({ text, x0, x1, y0: 0.5, y1: 0.51 });
  const ph = barPhrases([w('2-RB6', 0.1, 0.13), w('@', 0.132, 0.137), w('0.10', 0.139, 0.15)]);
  assert.equal(ph.length, 1);
  assert.equal(formatBar(ph[0].note), 'RB6@0.10');
});

test('a note OCR returned as two overlapping boxes ("4" over "912" for "4ø12") still joins', () => {
  const w = (text: string, x0: number, x1: number, y0: number, y1: number) => ({ text, x0, x1, y0, y1 });
  const got = barPhrases([w('4', 0.158, 0.168, 0.199, 0.207), w('912', 0.164, 0.174, 0.198, 0.21)]);
  assert.deepEqual(got.map(g => formatBar(g.note)), ['4-DB12']);
});

test('English stirrup notes and round-bar sizes: "Strr-1RB6mm.@0.15m", ø15 / ø19, a set of unmarked ø15 means round bar', () => {
  assert.equal(formatBar(parseBarNote('Strr-1RB6mm.@0.15m')!), 'RB6@0.15');
  assert.deepEqual(parseBarNote('2-@15'), { kind: 'count', n: 2, grade: null, dia: 15 });
  const set = gradeBySize(['2-ø15', '3-ø15', '2-ø15', '2-ø12']);
  assert.equal(formatBar(parseBarNote('2-ø12')!, set), '2-RB12');
  assert.equal(formatBar(parseBarNote('2-ø12')!, gradeBySize(['2-ø12', '2-ø16'])), '2-DB12');
});

test('Thai standard construction drawing symbols (วสท. / มอก. / กรมโยธาธิการฯ)', () => {
  // 1. Thai stirrups (ป., ปล., ปลอก, 2-ปล.)
  assert.deepEqual(parseBarNote('ปล.RB6@0.15'), { kind: 'spacing', grade: 'RB', dia: 6, s: 0.15 });
  assert.deepEqual(parseBarNote('ปลอก-RB6@0.15'), { kind: 'spacing', grade: 'RB', dia: 6, s: 0.15 });
  assert.deepEqual(parseBarNote('ปลอก RB6 @ 0.15 ม.'), { kind: 'spacing', grade: 'RB', dia: 6, s: 0.15 });
  assert.deepEqual(parseBarNote('2-ปล.RB6@0.10'), { kind: 'spacing', grade: 'RB', dia: 6, s: 0.1, legs: 2 });

  // 2. Thai two-way mesh notations (#, ตะแกรง 2 ทาง, สองทาง)
  assert.deepEqual(parseBarNote('DB12@0.15#'), { kind: 'spacing', grade: 'DB', dia: 12, s: 0.15 });
  assert.deepEqual(parseBarNote('DB12@0.15 ม. ตะแกรง 2 ทาง'), { kind: 'spacing', grade: 'DB', dia: 12, s: 0.15 });
  assert.deepEqual(parseBarNote('DB12@0.15 ม. (สองทาง)'), { kind: 'spacing', grade: 'DB', dia: 12, s: 0.15 });

  // 3. Beam top / bottom / extra rebar placement annotations
  assert.deepEqual(parseBarNote('2-DB16 (บน)'), { kind: 'count', n: 2, grade: 'DB', dia: 16 });
  assert.deepEqual(parseBarNote('3-DB16 (ล่าง)'), { kind: 'count', n: 3, grade: 'DB', dia: 16 });
  assert.deepEqual(parseBarNote('2-DB12 (พิเศษ)'), { kind: 'count', n: 2, grade: 'DB', dia: 12 });

  // 4. Thai numerals in government drawings (๑ ๒ ๓ ๔ ๕ ๖ ๗ ๘ ๙ ๐)
  assert.deepEqual(parseBarNote('๔-DB๑๒'), { kind: 'count', n: 4, grade: 'DB', dia: 12 });
  assert.deepEqual(parseBarNote('๒-DB๑๖'), { kind: 'count', n: 2, grade: 'DB', dia: 16 });
  assert.deepEqual(parseBarNote('ป-RB๖@๐.๑๕'), { kind: 'spacing', grade: 'RB', dia: 6, s: 0.15 });

  // 5. Thai standard TIS grades (มอก. 24: SD30, SD40, SD50 / มอก. 20: SR24)
  assert.deepEqual(parseBarNote('2-SD40-DB16'), { kind: 'count', n: 2, grade: 'DB', dia: 16 });
  assert.deepEqual(parseBarNote('2-SD40 16'), { kind: 'count', n: 2, grade: 'DB', dia: 16 });
  assert.deepEqual(parseBarNote('2-SD30 12'), { kind: 'count', n: 2, grade: 'DB', dia: 12 });
  assert.deepEqual(parseBarNote('2-SR24-RB9'), { kind: 'count', n: 2, grade: 'RB', dia: 9 });
});

test('a Thai unit read as junk after the size is dropped, never a bare number', () => {
  assert.deepEqual(parseBarNote('2-015981.'), { kind: 'count', n: 2, grade: null, dia: 15 });
  assert.deepEqual(parseBarNote('2-01510.'), { kind: 'count', n: 2, grade: null, dia: 15 });
  assert.deepEqual(parseBarNote('2-0151.'), { kind: 'count', n: 2, grade: null, dia: 15 });
  assert.deepEqual(parseBarNote('3-1520.'), { kind: 'count', n: 3, grade: null, dia: 15 });
  assert.deepEqual(parseBarNote('3-0152W.'), { kind: 'count', n: 3, grade: null, dia: 15 });
  assert.deepEqual(parseBarNote('2-15x01.'), { kind: 'count', n: 2, grade: null, dia: 15 });
  assert.deepEqual(parseBarNote('2-61218.'), { kind: 'count', n: 2, grade: null, dia: 12 });
  assert.deepEqual(parseBarNote('2-912s.'), { kind: 'count', n: 2, grade: null, dia: 12 });
  assert.deepEqual(parseBarNote('2-122.'), { kind: 'count', n: 2, grade: null, dia: 12 });
  assert.deepEqual(parseBarNote('3-β121.'), { kind: 'count', n: 3, grade: null, dia: 12 });
  assert.deepEqual(parseBarNote('3-1522.'), { kind: 'count', n: 3, grade: null, dia: 15 });
  assert.deepEqual(parseBarNote('3-012.L'), { kind: 'count', n: 3, grade: null, dia: 12 });
  assert.deepEqual(parseBarNote('4-012x.'), { kind: 'count', n: 4, grade: null, dia: 12 });
  assert.deepEqual(parseBarNote('5+512.'), { kind: 'mesh', a: 5, b: 5, grade: null, dia: 12 });
  assert.deepEqual(parseBarNote('5+512x.'), { kind: 'mesh', a: 5, b: 5, grade: null, dia: 12 });
  assert.deepEqual(parseBarNote('4+412s.'), { kind: 'mesh', a: 4, b: 4, grade: null, dia: 12 });
  assert.deepEqual(parseBarNote('3+3-012N.L'), { kind: 'mesh', a: 3, b: 3, grade: null, dia: 12 });
  assert.equal(parseBarNote('2-1500'), null);
  assert.equal(parseBarNote('75-125'), null);
  assert.equal(parseBarNote('24-230'), null);
  assert.equal(parseBarNote('77-2545'), null);
  assert.equal(parseBarNote('0.20'), null);
  assert.equal(parseBarNote('2562'), null);
  assert.equal(parseBarNote('62088'), null);
  assert.equal(parseBarNote('1:20'), null);
  assert.equal(parseBarNote('2-DB13'), null);
  assert.equal(parseBarNote('50-401'), null);
});

test('footing detail OCR misreads: trailing "%" / "%." unit and diameter sign look-alikes in mesh', () => {
  // Trailing % / %. unit look-alike removed when norm would otherwise strip size digits
  assert.deepEqual(parseBarNote('5012%.'), { kind: 'count', n: 5, grade: null, dia: 12 });
  assert.deepEqual(parseBarNote('5012%'), { kind: 'count', n: 5, grade: null, dia: 12 });
  assert.deepEqual(parseBarNote('5012'), { kind: 'count', n: 5, grade: null, dia: 12 });

  // Mesh with diameter sign 0 read as second digit of b, with or without trailing %.
  assert.deepEqual(parseBarNote('5+5012'), { kind: 'mesh', a: 5, b: 5, grade: null, dia: 12 });
  assert.deepEqual(parseBarNote('5+5012%.'), { kind: 'mesh', a: 5, b: 5, grade: null, dia: 12 });
  assert.deepEqual(parseBarNote('5+5012%'), { kind: 'mesh', a: 5, b: 5, grade: null, dia: 12 });

  // Unchanged mesh notations must keep exact values
  assert.deepEqual(parseBarNote('6+11-DB12'), { kind: 'mesh', a: 6, b: 11, grade: 'DB', dia: 12 });
  assert.deepEqual(parseBarNote('7+8-DB12'), { kind: 'mesh', a: 7, b: 8, grade: 'DB', dia: 12 });
  assert.deepEqual(parseBarNote('5+5-DB12'), { kind: 'mesh', a: 5, b: 5, grade: 'DB', dia: 12 });
  assert.deepEqual(parseBarNote('5+5Ø12'), { kind: 'mesh', a: 5, b: 5, grade: null, dia: 12 });
  assert.deepEqual(parseBarNote('7+8Ø12'), { kind: 'mesh', a: 7, b: 8, grade: null, dia: 12 });
});

test('extra unit digit in count note and spacing notes with junk before @', () => {
  // FIX 1: extra digit after bar size from Thai unit "มม."
  assert.deepEqual(parseBarNote('29123'), { kind: 'count', n: 2, grade: null, dia: 12 });
  assert.deepEqual(parseBarNote('30123'), { kind: 'count', n: 3, grade: null, dia: 12 });
  assert.equal(parseBarNote('2912345'), null);
  assert.equal(parseBarNote('29'), null);

  // FIX 2: spacing notes with junk between diameter and "@"
  assert.deepEqual(parseBarNote('09H@0.25%#'), { kind: 'spacing', grade: null, dia: 9, s: 0.25 });
  assert.deepEqual(parseBarNote('09H%.@0.20%#'), { kind: 'spacing', grade: null, dia: 9, s: 0.20 });
  assert.equal(parseBarNote('09H@'), null);
  assert.equal(parseBarNote('0912@0.20'), null);
});

test('a spacing with a third decimal off the 5 mm grid drops it ("มม." read as a digit); 0.125 stays', () => {
  assert.equal((parseBarNote('ø6@0.153') as { s: number }).s, 0.15);
  assert.equal((parseBarNote('ø6@0.125') as { s: number }).s, 0.125);
});

test('beam detail dashed stirrups and unit junk before @ or $', () => {
  assert.deepEqual(parseBarNote('—106@0.15'), { kind: 'spacing', grade: null, dia: 6, s: 0.15 });
  assert.deepEqual(parseBarNote('——L06Ju.@0.15'), { kind: 'spacing', grade: null, dia: 6, s: 0.15 });
  assert.deepEqual(parseBarNote('063.@0.15'), { kind: 'spacing', grade: null, dia: 6, s: 0.15 });
  assert.deepEqual(parseBarNote('20163%.'), { kind: 'count', n: 2, grade: null, dia: 16 });
  assert.deepEqual(parseBarNote('3016%N.'), { kind: 'count', n: 3, grade: null, dia: 16 });
});

test('two-zone stirrups: "RB6@0.10/0.20", "2-RB6@0.10/@0.20", "RB6@10/20ซม."', () => {
  const n1 = parseBarNote('RB6@0.10/0.20');
  assert.deepEqual(n1, { kind: 'spacing', grade: 'RB', dia: 6, s: 0.1, s2: 0.2 });
  assert.equal(formatBar(n1!), 'RB6@0.10/0.20');

  const n2 = parseBarNote('2-RB6@0.10/@0.20');
  assert.deepEqual(n2, { kind: 'spacing', grade: 'RB', dia: 6, s: 0.1, s2: 0.2, legs: 2 });
  assert.equal(formatBar(n2!), 'RB6@0.10/0.20');

  const n3 = parseBarNote('ป.RB6@10/20ซม.');
  assert.deepEqual(n3, { kind: 'spacing', grade: 'RB', dia: 6, s: 0.1, s2: 0.2 });
});

test('spacing: OCR noise around the spacing is read through', () => {
  const read = (s: string) => { const n = parseBarNote(s); return n && formatBar(n); };
  // "มม." between size and "@" read as NN. / NH. / HH,
  assert.equal(read('06NN.@0.15'), 'RB6@0.15');
  assert.equal(read('6NH.@0.20'), 'RB6@0.20');
  assert.equal(read('012NN.@0.175'), 'DB12@0.175');
  assert.equal(read('09HH,@0.25'), 'RB9@0.25');
  // decimal comma, "@" lost after the unit, stray bracket after the spacing
  assert.equal(read('Ø12@0,20'), 'DB12@0.20');
  assert.equal(read('RB6mm.0.25'), 'RB6@0.25');
  assert.equal(read('9@0.20['), 'RB9@0.20');
  assert.equal(read('RB9@0.20('), 'RB9@0.20');
  // still not bar text
  assert.equal(read('@0.25'), null);
  assert.equal(read('1:100'), null);
  assert.equal(read('RB6mm.'), null);
});

test('a length with a decimal point is not a bar group ("3.25", "4. 2 5", "2.20 ม.")', () => {
  for (const t of ['3.25', '3.10', '2.20', '4.ø25', '7,20']) assert.equal(parseBarNote(t), null, t);
  const w = (text: string, x0: number) => ({ text, x0, x1: x0 + 6 * text.length, y0: 0, y1: 10 });
  assert.equal(barPhrases([w('4.', 0), w('2', 16), w('5', 26)]).length, 0);
  assert.deepEqual(parseBarNote('4ø25'), { kind: 'count', n: 4, grade: null, dia: 25 });
});
