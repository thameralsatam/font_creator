import test from 'node:test';
import assert from 'node:assert/strict';
import { markBase } from './markBase';
import { createGlyph } from './fontLogic';

const metrics = { upm: 1000, ascender: 800, descender: -200, xHeight: 500, capHeight: 700 };
const node = (x: number, y: number) => ({ id: `${x}${y}`, x, y, type: 'corner' as const });
const box = { id: 'c', closed: true, nodes: [node(0, 0), node(400, 0), node(400, 300)] };

test('التشكيل يُعرض فوق حرف: تلتقي نقطتا الارتكاز', () => {
  const dal = createGlyph({ char: 'د', name: 'dal.isol', unicode: 'U+062F', category: 'letter', advanceWidth: 500 });
  dal.contours = [box as never];
  dal.anchors = [{ id: 'a', name: 'top', x: 200, y: 400 }];
  const fatha = createGlyph({ char: 'َ', name: 'fatha', unicode: 'U+064E', category: 'diacritic', advanceWidth: 0 });
  fatha.anchors = [{ id: 'b', name: 'top', x: 50, y: 600 }];
  assert.deepEqual(markBase(fatha, [fatha, dal], metrics), { glyph: dal, dx: -150, dy: 200 });
  assert.equal(markBase(dal, [dal], metrics), null);
});
