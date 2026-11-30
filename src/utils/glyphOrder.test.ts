import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildFontBuffer, importFontBuffer } from './fontBuild';
import { SKIP_PY, snapshot, writeTemp } from './fontCompare';
import { createGlyph } from './fontLogic';

/*
 * PR 2 من المرحلة 2: ترتيب المحارف في الخط المستورد يبقى كما في الملف الأصلي حتى بلا جداول تنضيد
 * (كان يُعاد ترتيبه بالرمز). المحارف المضافة بعد الاستيراد تُلحق في النهاية، والمحذوفة تُسقط بلا أثر على الباقي.
 */
const FIXTURE = join(process.cwd(), 'test-fixtures', 'dejavu-subset.ttf');

// خط بلا أي جدول تنضيد وبترتيب محارف مخلوط (بذرة ثابتة): الرمز لا يطابق الترتيب
const MAKE = `
import sys, random
from fontTools.ttLib import TTFont
f = TTFont(sys.argv[1])
for t in ('GSUB', 'GPOS', 'GDEF', 'MATH'):
    if t in f: del f[t]
go = f.getGlyphOrder(); rest = go[1:]; random.Random(7).shuffle(rest)
f.setGlyphOrder([go[0]] + rest)
f.save(sys.argv[2])
`;
const py = (code: string, ...args: string[]) => {
  const r = spawnSync('python3', ['-I', '-c', code, ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
};
const bytesOf = (file: string) => {
  const b = readFileSync(file);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};
const opts = { skip: SKIP_PY };
const shuffled = () => {
  const file = writeTemp(new ArrayBuffer(0), 'shuffled.ttf');
  py(MAKE, FIXTURE, file);
  return file;
};

test('خط بلا جداول تنضيد: ترتيب المحارف الأصلي (غير المرتب بالرمز) يبقى بعد الاستيراد والتصدير', opts, async () => {
  const file = shuffled();
  const orig = snapshot(file);
  assert.equal(orig.layout.GSUB, null);
  const imp = await importFontBuffer(bytesOf(file), 'shuffled.ttf');
  assert.equal(imp.project.source, undefined, 'لا جداول أصلية، فلا مخطط مصدر');
  const got = snapshot(writeTemp(await buildFontBuffer(imp.project)));
  assert.deepEqual(got.cmap, orig.cmap, 'رقم كل رمز كما في الأصل');
  assert.deepEqual(got.adv, orig.adv, 'عروض بالترتيب نفسه');
});

test('محارف جديدة تُلحق في النهاية ومحذوفة تُسقط دون تحريك الباقي، ومرجع قديم لا يضر', opts, async () => {
  const file = shuffled();
  const imp = await importFontBuffer(bytesOf(file), 'shuffled.ttf');
  const p = imp.project;
  const names = p.glyphs.map((g) => g.name);
  const gone = p.glyphs[10];
  const fresh = createGlyph({ char: '', name: 'brandnew', unicode: 'U+E000', category: 'letter' });
  fresh.advanceWidth = 321;
  p.glyphs = [fresh, ...p.glyphs.filter((g) => g.id !== gone.id)]; // الجديد أولاً في المصفوفة عمداً
  p.glyphOrder = ['ghost-id', ...(p.glyphOrder ?? [])]; // مرجع لمحرف غير موجود
  const got = snapshot(writeTemp(await buildFontBuffer(p)));
  const expected = ['.notdef', ...names.filter((n) => n !== gone.name), 'brandnew'];
  assert.deepEqual(got.names, expected);
});

test('إيقاف الجداول الأصلية لخط بجداول: الترتيب الأصلي يبقى بدل الفرز بالرمز', opts, async () => {
  const orig = snapshot(FIXTURE);
  const imp = await importFontBuffer(bytesOf(FIXTURE), 'f.ttf');
  imp.project.source = { ...imp.project.source!, useOriginal: false };
  const got = snapshot(writeTemp(await buildFontBuffer(imp.project)));
  assert.deepEqual(got.cmap, orig.cmap);
  assert.deepEqual(got.adv, orig.adv);
});

test('مشروع بلا glyphOrder (قديم أو من الصفر) يبقى مرتباً بالرمز', opts, async () => {
  const imp = await importFontBuffer(bytesOf(FIXTURE), 'f.ttf');
  const p = imp.project;
  delete p.glyphOrder;
  p.source = undefined;
  const got = snapshot(writeTemp(await buildFontBuffer(p)));
  const cps = Object.keys(got.cmap).map(Number).sort((a, b) => a - b);
  const gids = cps.map((c) => got.cmap[String(c)]);
  assert.deepEqual(gids, [...gids].sort((a, b) => a - b), 'الرقم يتزايد مع الرمز');
});
