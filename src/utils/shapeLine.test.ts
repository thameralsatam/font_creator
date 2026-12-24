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
