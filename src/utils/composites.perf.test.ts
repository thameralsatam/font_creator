import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveAll, wouldCycle } from './composites';
import { createGlyph } from './fontLogic';

test('خط كبير بمكوّنات: فك كل المحارف وفحص الدورات لا يتضاعف تربيعياً', () => {
  const make = (i: number) => createGlyph({ char: '', name: `g${i}`, unicode: '', category: 'letter', form: 'isolated' });
  const glyphs = Array.from({ length: 6000 }, (_, i) => make(i));
  for (let i = 1; i < glyphs.length; i++) glyphs[i] = { ...glyphs[i], components: [{ id: `c${i}`, ref: glyphs[0].id, dx: 1, dy: 0 }] };
  const started = performance.now();
  assert.equal(resolveAll({ glyphs }).length, 6000);
  for (const g of glyphs) wouldCycle({ glyphs }, glyphs[0].id, g.id);
  assert.ok(performance.now() - started < 3000);
});
