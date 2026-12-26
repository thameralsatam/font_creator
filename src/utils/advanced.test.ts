import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFontBuffer } from './fontBuild';
import { SKIP_PY, shape, writeTemp } from './fontCompare';
import { createGlyph } from './fontLogic';
import { expandKerning, similarLetters } from './kernGroups';
import { feaFromText, feaText, projectRules } from './feaParse';
import { shapeLine } from './shapeLine';
import { type Contour, type FontProject, type Glyph } from '../types/font';

const box = (w: number): Contour => ({ id: 'c', closed: true, nodes: [[50, 0], [w - 50, 0], [w - 50, 400], [50, 400]].map(([x, y], i) => ({ id: `n${i}`, x, y, type: 'corner' })) as never });
const g = (name: string, char: string, unicode: string, w = 500): Glyph => {
  const x = createGlyph({ char, name, unicode, category: 'letter', advanceWidth: w });
  x.contours = [box(w)];
  return x;
};
const project = (glyphs: Glyph[], more: Partial<FontProject> = {}) =>
  ({ id: 'p', name: 'T', designer: '', version: '1.0.0', description: '', createdAt: '', updatedAt: '', metrics: { upm: 1000, ascender: 800, descender: -200, xHeight: 500, capHeight: 700 }, glyphs, ...more }) as FontProject;

test('تقارب المتشابهات يسري على ما يشبه الزوج، والصريح يغلبه', () => {
  assert.deepEqual(similarLetters(g('reh.fina', 'ر', '')), ['ز']);
  assert.ok(similarLetters(g('noon.init', 'ن', '')).includes('ب'));
  assert.deepEqual(similarLetters(g('noon', 'ن', 'U+0646')), []);
  // أسماء الخطوط المستوردة: u0631 وuni062F بلا حرف محفوظ
  const glyphs = [g('u0631', 'ر', 'U+0631'), g('u0632', 'ز', 'U+0632'), g('uni062F', '', ''), g('u0630', 'ذ', 'U+0630'), g('u0632.alt', '', '')];
  const pairs = [{ id: 'a', left: 'u0631', right: 'uni062F', value: -80, similarLeft: true, similarRight: true }, { id: 'b', left: 'u0632', right: 'uni062F', value: 0 }];
  const got = Object.fromEntries(expandKerning(pairs, glyphs).map((k) => [`${k.left} ${k.right}`, k.value]));
  assert.deepEqual(got, { 'u0631 uni062F': -80, 'u0632 uni062F': 0, 'u0631 u0630': -80, 'u0632 u0630': -80 });
});

test('صندوق الكود: حذف قاعدة وإضافة أخرى يبقيان، والحروف اللاحقة تضاف وحدها', () => {
  const beh = [g('beh', 'ب', 'U+0628'), g('beh.init', 'ب', 'U+FE91'), g('beh.fina', 'ب', 'U+FE90')];
  const text = feaText({ glyphs: beh });
  const edited = text.replace('    sub beh by beh.init;\n', '') + '\n# ملاحظتي\nfeature salt {\n    sub beh by beh.fina;\n} salt;';
  const saved = feaFromText(beh, edited);
  const later = [...beh, g('seen', 'س', 'U+0633'), g('seen.init', 'س', 'U+FEB3')];
  const rules = projectRules({ glyphs: later, ...saved }).rules.map((r) => `${r.feature} ${r.to}`);
  assert.ok(!rules.includes('init beh.init'));
  assert.ok(rules.includes('salt beh.fina') && rules.includes('fina beh.fina') && rules.includes('init seen.init'));
  assert.ok(feaText({ glyphs: later, ...saved }).startsWith('# ملاحظتي'));
  assert.deepEqual(feaFromText(beh, text), { customFea: '', feaOff: [] });
});

const sloped = () => {
  const a = g('beh', 'ب', 'U+0628');
  const b = g('seen', 'س', 'U+0633', 600);
  a.anchors = [{ id: '1', name: 'exit', x: 0, y: 200 }];
  b.anchors = [{ id: '2', name: 'entry', x: 600, y: 50 }];
  return [a, b];
};

test('الوصل المائل: السطر في الموقع يرفع الحرف السابق', () => {
  const line = shapeLine('بس', sloped());
  const [first, second] = [...line.items].sort((x, y) => x.order - y.order);
  assert.equal(first.y, -150);
  assert.equal(second.y ?? 0, 0);
  assert.equal(second.x + 600, first.x);
});

test('الوصل المائل والمتشابهات في الملف المصدَّر', { skip: SKIP_PY }, async () => {
  const out = shape(writeTemp(await buildFontBuffer(project(sloped()))), ['بس']);
  assert.ok(JSON.stringify(out).includes('-150'), JSON.stringify(out));
  const glyphs = [g('reh', 'ر', 'U+0631'), g('zain', 'ز', 'U+0632'), g('alef', 'ا', 'U+0627')];
  const file = writeTemp(await buildFontBuffer(project(glyphs, { kerning: [{ id: 'a', left: 'reh', right: 'alef', value: -80, similarLeft: true }] })));
  const [r, z] = shape(file, ['را', 'زا']);
  assert.equal(JSON.stringify(r.map((x) => x.slice(1))), JSON.stringify(z.map((x) => x.slice(1))));
  assert.ok(JSON.stringify(r).includes('420'), JSON.stringify(r));
});
