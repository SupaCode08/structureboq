import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDxf } from './dxfParser.ts';
import { parseDwg, dbToMinimalDxf } from './dwgParser.ts';
import { calculateMember, normalizeDimension } from '../engine/qsEngine.ts';

test('DXF Parser: resolves beam length from LINE vector geometry on beam layer', () => {
  // DXF with a LINE from (0,0) to (4,0) on S-BEAM, and TEXT "B1 0.20x0.40" placed near it (2, 0.2)
  const dxf = [
    '0', 'SECTION',
    '2', 'HEADER',
    '9', '$INSUNITS',
    '70', '6', // 6 = Meters
    '0', 'ENDSEC',
    '0', 'SECTION',
    '2', 'ENTITIES',
    // Beam line: span 4.0 meters
    '0', 'LINE',
    '8', 'S-BEAM',
    '10', '0.0',
    '20', '0.0',
    '30', '0.0',
    '11', '4.0',
    '21', '0.0',
    '31', '0.0',
    // Text label without L= in string
    '0', 'TEXT',
    '8', 'S-BEAM',
    '10', '2.0',
    '20', '0.2',
    '1', 'B1 0.20x0.40',
    '0', 'ENDSEC',
    '0', 'EOF'
  ].join('\n');

  const result = parseDxf(dxf, 'beam_line.dxf');
  assert.equal(result.unit, 'm');
  assert.equal(result.members.length, 1);
  const m = result.members[0];
  assert.equal(m.tag, 'B1');
  assert.equal(m.width, 0.20);
  assert.equal(m.depth, 0.40);
  assert.equal(m.length, 4.00, 'Length should be calculated from LINE vector geometry');
  assert.notEqual(m.provenance?.fieldSources.length, 'missing');
});

test('DXF Parser: resolves beam length from LWPOLYLINE geometry', () => {
  // DXF with LWPOLYLINE from (0,0) to (5,0)
  const dxf = [
    '0', 'SECTION',
    '2', 'HEADER',
    '9', '$INSUNITS',
    '70', '6',
    '0', 'ENDSEC',
    '0', 'SECTION',
    '2', 'ENTITIES',
    '0', 'LWPOLYLINE',
    '8', 'S-BEAM',
    '90', '2', // 2 vertices
    '70', '0',
    '10', '0.0',
    '20', '0.0',
    '10', '5.0',
    '20', '0.0',
    '0', 'TEXT',
    '8', 'S-BEAM',
    '10', '2.5',
    '20', '0.3',
    '1', 'B2 0.25x0.50',
    '0', 'ENDSEC',
    '0', 'EOF'
  ].join('\n');

  const result = parseDxf(dxf, 'beam_polyline.dxf');
  assert.equal(result.members.length, 1);
  const m = result.members[0];
  assert.equal(m.tag, 'B2');
  assert.equal(m.length, 5.00, 'Length should be calculated from LWPOLYLINE geometry');
});

test('DXF Parser: associates DIMENSION measurement with adjacent beam', () => {
  const dxf = [
    '0', 'SECTION',
    '2', 'HEADER',
    '9', '$INSUNITS',
    '70', '6',
    '0', 'ENDSEC',
    '0', 'SECTION',
    '2', 'ENTITIES',
    '0', 'DIMENSION',
    '8', 'S-DIM',
    '10', '3.0',
    '20', '-0.5',
    '42', '6.00', // Measurement value = 6.00m
    '0', 'TEXT',
    '8', 'S-BEAM',
    '10', '3.0',
    '20', '0.0',
    '1', 'B3 0.20x0.45',
    '0', 'ENDSEC',
    '0', 'EOF'
  ].join('\n');

  const result = parseDxf(dxf, 'beam_dim.dxf');
  assert.equal(result.members.length, 1);
  const m = result.members[0];
  assert.equal(m.tag, 'B3');
  assert.equal(m.length, 6.00, 'Length should be derived from DIMENSION code 42');
});

test('DXF Parser: counts column INSERT blocks placed across drawing', () => {
  const dxf = [
    '0', 'SECTION',
    '2', 'HEADER',
    '9', '$INSUNITS',
    '70', '6',
    '0', 'ENDSEC',
    '0', 'SECTION',
    '2', 'ENTITIES',
    // 4 Column block inserts
    '0', 'INSERT', '2', 'C1', '8', 'S-COLS', '10', '0.0', '20', '0.0',
    '0', 'INSERT', '2', 'C1', '8', 'S-COLS', '10', '4.0', '20', '0.0',
    '0', 'INSERT', '2', 'C1', '8', 'S-COLS', '10', '0.0', '20', '4.0',
    '0', 'INSERT', '2', 'C1', '8', 'S-COLS', '10', '4.0', '20', '4.0',
    // Column spec text
    '0', 'TEXT', '8', 'S-COLS', '10', '10.0', '20', '10.0', '1', 'C1 0.20x0.20 H=3.00m',
    '0', 'ENDSEC',
    '0', 'EOF'
  ].join('\n');

  const result = parseDxf(dxf, 'columns.dxf');
  assert.equal(result.members.length, 1);
  const m = result.members[0];
  assert.equal(m.tag, 'C1');
  assert.equal(m.memberType, 'COLUMN');
  assert.equal(m.count, 4, 'Should count 4 INSERT instances for C1');
});

test('DXF Parser: leaves span missing when no geometry matches text label', () => {
  const dxf = [
    '0', 'SECTION',
    '2', 'HEADER',
    '9', '$INSUNITS',
    '70', '6',
    '0', 'ENDSEC',
    '0', 'SECTION',
    '2', 'ENTITIES',
    '0', 'TEXT',
    '8', 'S-BEAM',
    '10', '100.0',
    '20', '100.0',
    '1', 'B99 0.20x0.40',
    '0', 'ENDSEC',
    '0', 'EOF'
  ].join('\n');

  const result = parseDxf(dxf, 'no_geom.dxf');
  assert.equal(result.members.length, 1);
  const m = result.members[0];
  assert.equal(m.length, 0);
  assert.equal(m.provenance?.fieldSources.length, 'missing');
});

test('DWG Parser: rejects empty or non-DWG binary headers cleanly', async () => {
  await assert.rejects(() => parseDwg(new ArrayBuffer(2), 'empty.dwg'), /ว่างเปล่า/);
  const bogus = new TextEncoder().encode('NOT_A_DWG_FILE').buffer;
  await assert.rejects(() => parseDwg(bogus, 'fake.dwg'), /AC10/);
});

// --- P0 audit: legacy POLYLINE, bulge, units, ambiguity, block counting ---
const dxfDoc = (insunits: number | null, ...entities: string[][]) => [
  ...(insunits === null ? [] : ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', String(insunits), '0', 'ENDSEC']),
  '0', 'SECTION', '2', 'ENTITIES', ...entities.flat(), '0', 'ENDSEC', '0', 'EOF',
].join('\n');
const text = (s: string, x: number, y: number, layer = 'S-BEAM') => ['0', 'TEXT', '8', layer, '10', String(x), '20', String(y), '1', s];
const line = (x1: number, y1: number, x2: number, y2: number, layer = 'S-BEAM') => ['0', 'LINE', '8', layer, '10', String(x1), '20', String(y1), '11', String(x2), '21', String(y2)];
const vertex = (x: number, y: number, bulge?: number) => ['0', 'VERTEX', '8', 'S-BEAM', '10', String(x), '20', String(y), ...(bulge ? ['42', String(bulge)] : []), '70', '0'];
const legacyPoly = (closed: boolean, ...v: string[][]) => [['0', 'POLYLINE', '8', 'S-BEAM', '66', '1', '10', '0', '20', '0', '70', closed ? '1' : '0'], ...v].flat();

test('DXF: legacy POLYLINE collects every VERTEX before it is finished (open, multi-vertex, SEQEND)', () => {
  const r = parseDxf(dxfDoc(6, legacyPoly(false, vertex(0, 0), vertex(3, 0), vertex(3, 4)), ['0', 'SEQEND'], text('B1 0.20x0.40', 1.5, 0.2)), 'p.dxf');
  assert.equal(r.preview?.polylines.length, 1);
  assert.deepEqual(r.preview!.polylines[0].vertices.map(v => [v.x, v.y]), [[0, 0], [3, 0], [3, 4]]);
  assert.equal(r.members[0].length, 7, 'length is the whole polyline 3 + 4');
});

test('DXF: closed legacy POLYLINE adds the closing side; a zero-length side adds nothing', () => {
  const r = parseDxf(dxfDoc(6, legacyPoly(true, vertex(0, 0), vertex(4, 0), vertex(4, 0), vertex(4, 3)), ['0', 'SEQEND'], text('B1 0.20x0.40', 2, 0.2)), 'p.dxf');
  assert.equal(r.preview!.polylines[0].isClosed, true);
  assert.equal(r.members[0].length, 12, '4 + 0 + 3 + 5 (closing side)');
});

test('DXF: POLYLINE without SEQEND, several POLYLINEs and LINEs mixed are each kept', () => {
  const r = parseDxf(dxfDoc(6,
    legacyPoly(false, vertex(0, 0), vertex(2, 0)),           // no SEQEND: ended by the next entity
    line(0, 10, 5, 10),
    legacyPoly(false, vertex(0, 20), vertex(6, 20)), ['0', 'SEQEND'],
  ), 'p.dxf');
  assert.equal(r.preview!.polylines.length, 2);
  assert.deepEqual(r.preview!.polylines.map(p => p.vertices.length), [2, 2]);
  assert.equal(r.preview!.lines.length, 1);
});

test('DXF: a bulge makes the side an arc (semicircle of chord 2 is pi long)', () => {
  const lw = ['0', 'LWPOLYLINE', '8', 'S-BEAM', '90', '2', '70', '0', '10', '0', '20', '0', '42', '1', '10', '2', '20', '0'];
  const r = parseDxf(dxfDoc(6, lw, text('B1 0.20x0.40', 1, 0.3)), 'arc.dxf');
  assert.equal(r.members[0].length, 3.142);
  const leg = parseDxf(dxfDoc(6, legacyPoly(false, vertex(0, 0, 1), vertex(2, 0)), ['0', 'SEQEND'], text('B1 0.20x0.40', 1, 0.3)), 'arc2.dxf');
  assert.equal(leg.members[0].length, 3.142);
});

test('DXF units: millimetre drawing matches the label by metres, not by 3 drawing units', () => {
  const r = parseDxf(dxfDoc(4, line(0, 0, 4000, 0), text('B1 200x400', 2000, 200)), 'mm.dxf');
  assert.equal(r.unit, 'mm');
  assert.equal(r.members[0].length, 4000);
  assert.equal(r.members[0].provenance!.fieldSources.length, 'drawing');
});

test('DXF units: inch and foot drawings convert to metres in the engine', () => {
  assert.equal(normalizeDimension(157.48, 'in'), 4);
  assert.equal(normalizeDimension(13.1234, 'ft'), 4);
  const ft = parseDxf(dxfDoc(2, line(0, 0, 13.1234, 0), text('B1 0.66x1.31', 6.5, 0.5)), 'ft.dxf');
  assert.equal(ft.unit, 'ft');
  const res = calculateMember(ft.members[0], 1);
  assert.ok(Math.abs(res.lengthGrossM - 4) < 0.001, `13.12 ft is 4 m, not 13 m (got ${res.lengthGrossM})`);
});

test('DXF units: no $INSUNITS is unknown, never metres; a length taken from geometry is only inferred', () => {
  for (const r of [parseDxf(dxfDoc(0, line(0, 0, 4, 0), text('B1 0.20x0.40', 2, 0.2)), 'u.dxf'), parseDxf(dxfDoc(null, line(0, 0, 4, 0), text('B1 0.20x0.40', 2, 0.2)), 'u.dxf')]) {
    assert.equal(r.unit, 'unknown');
    assert.ok(r.warnings.some(w => /หน่วย/.test(w)));
    assert.equal(r.members[0].length, 4);
    assert.equal(r.members[0].provenance!.fieldSources.length, 'inferred');
    assert.equal(calculateMember(r.members[0], 1).status, 'NEEDS_REVIEW');
  }
});

test('DXF matching: two lines of different length equally near the label are ambiguous, not a pick', () => {
  const r = parseDxf(dxfDoc(6, line(0, 0, 4, 0), line(0, 0.4, 6, 0.4), text('B1 0.20x0.40', 2, 0.2)), 'amb.dxf');
  const m = r.members[0];
  assert.equal(m.length, 0);
  assert.equal(m.provenance!.fieldSources.length, 'missing');
  assert.ok((m.provenance!.conflicts || []).some(c => /4\.00/.test(c) && /6\.00/.test(c)));
  // the same line drawn twice is one candidate, not a conflict
  const dup = parseDxf(dxfDoc(6, line(0, 0, 4, 0), line(4, 0, 0, 0), text('B1 0.20x0.40', 2, 0.2)), 'dup.dxf');
  assert.equal(dup.members[0].length, 4);
});

test('DXF columns: each column tag counts only its own blocks, once', () => {
  const ins = (name: string, x: number) => ['0', 'INSERT', '2', name, '8', 'S-COLS', '10', String(x), '20', '0'];
  const r = parseDxf(dxfDoc(6,
    ins('C1', 0), ins('C1', 4), ins('C1', 8), ins('C1', 12), ins('C2', 16), ins('C2', 20), ins('C10', 24),
    text('C1 0.20x0.20 H=3.00', 0, 1, 'S-COLS'), text('C1 0.20x0.20 H=3.00', 4, 1, 'S-COLS'), text('C2 0.25x0.25 H=3.00', 16, 1, 'S-COLS'),
  ), 'cols.dxf');
  const total = (tag: string) => r.members.filter(m => m.tag === tag).reduce((s, m) => s + (m.count ?? 0), 0);
  assert.equal(total('C1'), 4, 'C1 = its 4 blocks: not C2, not C10, not counted again for the second label');
  assert.equal(total('C2'), 2);
});

test('DWG fallback: a DWG with no units stays unknown (not metres) and keeps polyline arcs', () => {
  const dxf = dbToMinimalDxf({ header: {}, entities: [
    { type: 'LWPOLYLINE', layer: 'S-BEAM', vertices: [{ x: 0, y: 0, bulge: 1 }, { x: 2, y: 0 }] },
    { type: 'TEXT', layer: 'S-BEAM', text: 'B1 0.20x0.40', startPoint: { x: 1, y: 0.3 } },
  ] });
  const r = parseDxf(dxf, 'x.dwg');
  assert.equal(r.unit, 'unknown');
  assert.equal(r.members[0].length, 3.142);
  assert.equal(parseDxf(dbToMinimalDxf({ header: { INSUNITS: 4 }, entities: [] }), 'y.dwg').unit, 'mm');
});
