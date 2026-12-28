import { uncoverAnchors } from './autoAnchors';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FontProject, Glyph } from '../types/font';
import { addMarkAnchors } from './autoAnchors';
import { buildFontBuffer, importFontBuffer } from './fontBuild';
import { dropVariationData } from './gpos';
import { SKIP_PY, shape, writeTemp } from './fontCompare';
import { resolveGlyph } from './composites';
import { scaleUpm } from './scaleUpm';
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

test('إسقاط بيانات التغيّر من GDEF 1.3 وGPOS 1.1', () => {
  const gdef = new Uint8Array(20).fill(7);
  gdef.set([0, 1, 0, 3]);
  const out = dropVariationData('GDEF', gdef);
  assert.deepEqual([...out.slice(0, 4), ...out.slice(14, 18)], [0, 1, 0, 2, 0, 0, 0, 0]);
  const gpos = new Uint8Array(16).fill(7);
  gpos.set([0, 1, 0, 1]);
  assert.deepEqual([...dropVariationData('GPOS', gpos).slice(3, 4), ...dropVariationData('GPOS', gpos).slice(10, 14)], [0, 0, 0, 0, 0]);
});

test('محرف أعرض من ضعف المربع يُستورد بعرضه كاملاً', async () => {
  const p = project();
  const wide = g('wide', 'x', 'U+0078', 'symbol', 'isolated', { advanceWidth: 9000, contours: [{ id: 'w', closed: true, nodes: [[0, 0], [8900, 0], [8900, 400]].map(([x, y], i) => ({ id: `w${i}`, x, y, type: 'corner' })) } as never] });
  const back = await importFontBuffer(await buildFontBuffer({ ...p, glyphs: [wide] }), 'w.otf');
  assert.equal(back.project.glyphs.find((x) => x.unicode === 'U+0078')?.advanceWidth, 9000);
});

test('تغيير حجم المربع يكبّر الرسم والمقاييس غير المعدّلة', () => {
  const p = project();
  const out = scaleUpm(p, { ...p.metrics, upm: 2000, capHeight: 1500 });
  assert.deepEqual([out.metrics.ascender, out.metrics.capHeight, out.glyphs[0].advanceWidth, out.glyphs[0].contours[0].nodes[2].x, out.glyphs[6].components![0].dy], [1600, 1500, 1000, 900, -1600]);
});

test('a dot added over the inherited anchor gives the composite its own raised anchor', () => {
  const sq = (id: string, y: number) => ({
    id,
    closed: true,
    nodes: [[100, y], [300, y], [300, y + 100], [100, y + 100]].map(([x, ny], i) => ({ id: `${id}${i}`, x, y: ny, handleIn: null, handleOut: null, kind: 'corner' as const })),
  });
  const g = (id: string, category: string, extra: object) => ({ id, name: id, unicode: '', char: 'ب', category, form: 'isolated', advanceWidth: 400, contours: [], anchors: [], ...extra });
  const base = g('b', 'letter', { contours: [sq('c', 0)], anchors: [{ id: 'a', name: 'top', x: 200, y: 140 }] });
  const dot = g('d', 'symbol', { char: '•', contours: [sq('e', 0)] });
  const both = g('x', 'letter', { components: [{ id: 'p', ref: 'b', dx: 0, dy: 0 }, { id: 'q', ref: 'd', dx: 0, dy: 200 }] });
  const project = { metrics: { upm: 1000, ascender: 800, capHeight: 700, xHeight: 500, descender: -200 }, glyphs: [base, dot, both] };
  const fresh = uncoverAnchors(project as never, both as never);
  assert.equal(fresh.length, 1);
  assert.ok(fresh[0].y > 300, String(fresh[0].y));
});
