import test from 'node:test';
import assert from 'node:assert/strict';
import { shapeLine } from './shapeLine';
import { createGlyph } from './fontLogic';

const g = (name: string, unicode: string, advanceWidth: number) => createGlyph({ char: 'x', name, unicode, category: 'letter', advanceWidth });
const glyphs = [g('beh.isol', 'U+0628', 600), g('beh.init', 'U+FE91', 300), g('beh.medi', 'U+FE92', 310), g('beh.fina', 'U+FE90', 500), g('alef.isol', 'U+0627', 200)];

test('الأشكال بحسب الموقع، والترتيب من اليمين', () => {
  const line = shapeLine('ببب', glyphs);
  assert.deepEqual(line.items.map((i) => i.glyph.name), ['beh.init', 'beh.medi', 'beh.fina']);
  assert.deepEqual(line.items.map((i) => i.x), [810, 500, 0]);
  assert.equal(line.width, 1110);
});

test('زوج المسافة: السالب يقرّب الثاني من الأول، والناقص يُذكر', () => {
  const line = shapeLine('اب ت', glyphs, [{ id: 'k', left: 'alef.isol', right: 'beh.isol', value: -50 }]);
  assert.deepEqual(line.items.map((i) => i.glyph.name), ['alef.isol', 'beh.isol']);
  assert.equal(line.items[0].x - (line.items[1].x + 600), -50);
  assert.deepEqual(line.missing, ['ت']);
});

test('الفراغ يبقى، والأعداد المفصولة به لا ينقلب ترتيبها', () => {
  const d = [g('two', 'U+0032', 500), g('seven', 'U+0037', 500), g('three.ar', 'U+0663', 500), g('five.ar', 'U+0665', 500)];
  const line = shapeLine('ا ٣٥ 27', [...glyphs, ...d], [], 250);
  assert.deepEqual([...line.items].sort((a, b) => a.x - b.x).map((i) => i.glyph.name), ['two', 'seven', 'three.ar', 'five.ar', 'alef.isol']);
  assert.equal(line.width, 4 * 500 + 200 + 2 * 250);
});

test('«لا» المنفصلة لا تُستبدل بالمتصلة الفارغة', () => {
  const lig = createGlyph({ char: 'لا', name: 'lam_alef', unicode: 'U+FEFB', category: 'ligature', advanceWidth: 500 });
  lig.contours = [{ closed: true, nodes: [] } as never];
  const fin = createGlyph({ char: 'لا', name: 'lam_alef.fina', unicode: 'U+FEFC', category: 'ligature', advanceWidth: 600 });
  assert.deepEqual(shapeLine('لا', [...glyphs, lig, fin]).items.map((i) => i.glyph.name), ['lam_alef']);
});
