import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSections } from './slots';
import { createGlyph } from './fontLogic';

const g = (name: string, unicode: string) => createGlyph({ char: 'x', name, unicode, category: 'letter' });

test('المشروع الفارغ: خانات جاهزة بأشكالها ولا محارف خارجها', () => {
  const { sections, others } = buildSections([]);
  const beh = sections.arabic.find((s) => s.data.name === 'beh.isol')!;
  assert.deepEqual(beh.forms!.map((f) => f.data.name), ['beh.isol', 'beh.init', 'beh.medi', 'beh.fina']);
  assert.equal(sections.arabic.find((s) => s.data.name === 'alef.isol')!.forms!.length, 2);
  assert.equal(others.length, 0);
});

test('خط مستورد بأسماء مختلفة: يطابَق بالرمز، والشكل الجديد يتبع اسم الأساس', () => {
  const glyphs = [g('uni0628', 'U+0628'), g('uniFE91', 'U+FE91'), g('uni0628.medi', ''), g('foo', '')];
  const { sections, others } = buildSections(glyphs);
  const beh = sections.arabic.find((s) => s.data.name === 'beh.isol')!;
  assert.equal(beh.glyph, glyphs[0]);
  assert.equal(beh.forms![1].glyph, glyphs[1]);
  assert.equal(beh.forms![2].glyph, glyphs[2]);
  assert.equal(beh.forms![3].data.name, 'uni0628.fina');
  assert.deepEqual(others.map((s) => s.glyph!.name), ['foo']);
});
