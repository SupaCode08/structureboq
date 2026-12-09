import test from 'node:test';
import assert from 'node:assert/strict';
import { boxLabel } from './SourceViewer.tsx';

test('boxLabel extracts member name or keeps whole text as appropriate', () => {
  assert.equal(boxLabel(undefined), undefined);
  assert.equal(boxLabel('F0.50X0.50 0.50 0.10 B12-DB16'), 'F0.50X0.50');
  assert.equal(boxLabel('C1'), 'C1');
  assert.equal(boxLabel('B12-DB16 @ 0.20'), 'B12-DB16 @ 0.20');
  assert.equal(boxLabel('F0.90X0.90X0.30 @ A/1'), 'F(0.90x0.90x0.30) at A1');
  assert.equal(boxLabel('F(0.95X0.95) @ B/1'), 'F(0.95x0.95) at B1');
  assert.equal(boxLabel('C1 @ B/1'), 'C1 at B1');
  assert.equal(boxLabel('B2 @ A/1–A/2'), 'B2 at A1–A2');
});
