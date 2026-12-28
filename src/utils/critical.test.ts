import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FontProject, Glyph } from '../types/font';
import { addMarkAnchors } from './autoAnchors';
import { buildFontBuffer } from './fontBuild';
import { SKIP_PY, shape, writeTemp } from './fontCompare';
import { resolveGlyph } from './composites';
import { createProject } from './fontLogic';

const box = (y: number, h: number) => ({ id: `c${y}`, closed: true, nodes: [[50, y], [450, y], [450, y + h], [50, y + h]].map(([x, yy], i) => ({ id: `n${y}${i}`, x, y: yy, type: 'corner' })) }) as never;
const g = (name: string, char: string, unicode: string, category: Glyph['category'], form: Glyph['form'], extra: Partial<Glyph> = {}): Glyph => ({ id: name, name, char, unicode, category, form, advanceWidth: category === 'diacritic' ? 0 : 500, contours: [box(0, 400)], anchors: [], ...extra });

const project = (): FontProject => ({
  ...createProject('x', '', ''),
  metrics: { upm: 1000, ascender: 800, capHeight: 700, xHeight: 500, descender: -200 },
  kerning: [],
  glyphs: [
    g('lam.isol', 'ل', 'U+0644', 'letter', 'isolated'),
    g('lam.init', 'ل', '', 'letter', 'initial'),
    g('alef.isol', 'ا', 'U+0627', 'letter', 'isolated'),
    g('alef.fina', 'ا', '', 'letter', 'final'),
    g('lam_alef', 'لا', 'U+FEFB', 'ligature', 'isolated'),
    g('fatha', 'َ', 'U+064E', 'diacritic', 'isolated', { contours: [box(600, 100)], anchors: [{ id: 'a', name: 'top', x: 250, y: 600 }] }),
    g('kasra', 'ِ', 'U+0650', 'diacritic', 'isolated', { contours: [], components: [{ id: 'k', ref: 'fatha', dx: 0, dy: -800 }] }),
  ],
});

test('الكسرة المنسوخة من الفتحة لا ترث «فوق»', () => {
  const p = project();
  assert.deepEqual(resolveGlyph(p, p.glyphs[6]).anchors, []);
  const names = addMarkAnchors(p).glyphs[6].anchors.map((a) => a.name);
  assert.deepEqual(names, ['bottom', 'markBottom']);
});

test('الإضافة الجماعية تكمل الحروف والرابطة ولا تغيّر الموجود', () => {
  const p = project();
  const done = addMarkAnchors(p);
  assert.ok(done.glyphs.slice(0, 5).every((x) => x.anchors.length === 2));
  assert.equal(done.glyphs[5].anchors[0], p.glyphs[5].anchors[0]);
  assert.equal(addMarkAnchors({ ...p, glyphs: done.glyphs }).added, 0);
});

test('«لَا» تبقى رابطة، والمسافة موجودة في الملف', { skip: SKIP_PY }, async () => {
  const p = project();
  const file = writeTemp(await buildFontBuffer({ ...p, glyphs: addMarkAnchors(p).glyphs }));
  const [plain, marked, space] = shape(file, ['لا', 'لَا', ' ']);
  assert.equal(plain.length, 1);
  assert.equal(marked.length, 2);
  assert.ok(marked.some((x) => x[0] === plain[0][0]), 'الرابطة نفسها');
  assert.notEqual(space[0][0], 0);
});
