import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildFontBuffer, importFontBuffer, type BuildNotes } from './fontBuild';
import { SKIP_PY, shape, snapshot, writeTemp } from './fontCompare';
import { base64ToBytes, readRawTable } from './gpos';
import type { FontProject } from '../types/font';

/*
 * PR 3 من المرحلة 2: في خط مستورد بجداوله الأصلية، تعديلات التقارب الفردية تُضاف فروقاً في بحث جديد فوق GPOS الأصلي
 * فتُجمع مع قيمه (ومنها قيم الفئات التي لا تُقرأ بعد). نثبت القيمة النهائية الفعلية بالتنضيد في HarfBuzz.
 */
const FIXTURE = join(process.cwd(), 'test-fixtures', 'dejavu-subset.ttf');

// خط اصطناعي: GSUB وGDEF من الخط المرجعي، وGPOS جديد فيه أزواج فردية (A V وT o) وزوج فئات (W/Y مع a/e)
const MAKE = `
import sys
from fontTools.ttLib import TTFont
from fontTools.feaLib.builder import addOpenTypeFeaturesFromString
f = TTFont(sys.argv[1])
for t in ('GPOS',):
    if t in f: del f[t]
fea = '''
languagesystem DFLT dflt; languagesystem latn dflt; languagesystem arab dflt;
@L = [W Y]; @R = [a e];
feature kern { pos A V -60; pos T o -40; pos @L @R -25; } kern;
'''
addOpenTypeFeaturesFromString(f, fea)
f.save(sys.argv[2])
`;
const make = () => {
  const out = writeTemp(new ArrayBuffer(0), 'kern.ttf');
  const r = spawnSync('python3', ['-I', '-c', MAKE, FIXTURE, out], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return out;
};
const bytesOf = (file: string) => {
  const b = readFileSync(file);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};
const opts = { skip: SKIP_PY };
const TEXTS = ['AV', 'To', 'Wa', 'Ye', 'Av', 'Hello AVATAR To', 'بسم الله الرحمن'];

async function load() {
  const file = make();
  const imp = await importFontBuffer(bytesOf(file), 'kern.ttf');
  const p: FontProject = imp.project;
  assert.ok(p.source?.useOriginal, 'جداول أصلية مفعّلة');
  return { file, p };
}
const pair = (p: FontProject, l: string, r: string) => p.kerning!.find((k) => k.left === l && k.right === r)!;
async function exportOf(p: FontProject, notes?: BuildNotes) {
  return writeTemp(await buildFontBuffer(p, notes));
}
/** تقدّم الحرف الأول في كل نص (أول قيمة x_advance) كما ينضّده HarfBuzz. */
const adv0 = (file: string, texts: string[]) => shape(file, texts).map((g) => g[0][1]);

test('الخط الاصطناعي: الأزواج الفردية تُستورد وزوج الفئات لا يُقرأ', opts, async () => {
  const { p } = await load();
  assert.equal(pair(p, 'A', 'V').value, -60);
  assert.equal(pair(p, 'T', 'o').value, -40);
  assert.equal(p.kerning!.length, 2, 'زوج الفئات لا يظهر في القائمة');
});

test('بلا أي تعديل تقارب: GPOS الأصلي يُصدَّر بايتاً ببايت والتنضيد مطابق', opts, async () => {
  const { file, p } = await load();
  const out = await exportOf(p);
  assert.deepEqual(snapshot(out).layout, snapshot(file).layout);
  assert.deepEqual(shape(out, TEXTS), shape(file, TEXTS));
});

test('تعديل زوج فردي موجود: القيمة النهائية = الأصلية + الفرق بالضبط، وغيره لا يتغير', opts, async () => {
  const { file, p } = await load();
  pair(p, 'A', 'V').value = -100; // كانت -60
  const out = await exportOf(p);
  const before = adv0(file, TEXTS);
  const after = adv0(out, TEXTS);
  assert.equal(after[0], before[0] - 40, 'AV: -60 صارت -100');
  assert.deepEqual(after.slice(1), before.slice(1), 'بقية النصوص (To وزوج الفئات وغيرها) كما هي');
});

test('حذف زوج فردي: يعود التقدم إلى بلا تقارب، وإضافة زوج جديد تضاف قيمته', opts, async () => {
  const { file, p } = await load();
  p.kerning = p.kerning!.filter((k) => !(k.left === 'T' && k.right === 'o'));
  p.kerning.push({ id: 'new1', left: 'A', right: 'v', value: -30 });
  const out = await exportOf(p);
  const before = shape(file, TEXTS);
  const after = shape(out, TEXTS);
  assert.equal(after[1][0][1], before[1][0][1] + 40, 'To: حُذف -40 فرجع التقدم الأصلي بلا تقارب');
  assert.equal(after[4][0][1], before[4][0][1] - 30, 'Av: زوج جديد -30');
  assert.deepEqual(after[0], before[0], 'AV كما هو');
});

test('زوج تغطيه فئة في الأصل: ضبطك يُضاف فوق قيمة الفئة ولا يستبدلها', opts, async () => {
  const { file, p } = await load();
  p.kerning!.push({ id: 'new2', left: 'W', right: 'a', value: -10 }); // الفئة تعطي -25 أصلاً
  const out = await exportOf(p);
  assert.equal(adv0(out, ['Wa'])[0], adv0(file, ['Wa'])[0] - 10, 'النتيجة -35 = -25 (الفئة) + -10');
  assert.equal(adv0(out, ['Ye'])[0], adv0(file, ['Ye'])[0], 'زوج آخر في الفئة نفسها لم يتأثر');
});

test('بعد الدمج: بحوث GPOS الأصلية وGSUB وGDEF سليمة بايتاً، والتصدير ثم الاستيراد يحفظ التعديل', opts, async () => {
  const { file, p } = await load();
  pair(p, 'A', 'V').value = -100;
  const out = await exportOf(p);
  const orig = readRawTable(bytesOf(file), 'GPOS')!;
  const merged = readRawTable(bytesOf(out), 'GPOS')!;
  assert.ok(merged.length > orig.length, 'أُضيف بحث جديد');
  assert.deepEqual(Array.from(merged.slice(merged.length - orig.length)), Array.from(orig), 'نسخة الجدول الأصلي كاملة في نهاية الجدول الجديد');
  const a = snapshot(file).layout;
  const b = snapshot(out).layout;
  assert.equal(b.GSUB, a.GSUB);
  assert.equal(b.GDEF, a.GDEF);
  // دورة ثانية: إعادة استيراد الملف المصدَّر ثم تصديره دون تعديل يعطي التنضيد نفسه
  const again = await importFontBuffer(bytesOf(out), 'out.ttf');
  const out2 = await exportOf(again.project);
  assert.deepEqual(shape(out2, TEXTS), shape(out, TEXTS));
});

test('زوج عربي (اتجاه من اليمين): الفرق يقع على الحرف الأول منطقياً، والتنضيد يعكس الترتيب', opts, async () => {
  const { file, p } = await load();
  const before = shape(file, ['بب'])[0];
  assert.equal(before.length, 2);
  // الخرج بترتيب العرض: الأول منطقياً هو الأخير في المصفوفة
  const gidOf = (i: number) => before[i][0];
  const nameOfGid = (gid: number) => p.glyphs.find((g) => g.id === p.source!.slots[gid].id)!.name;
  p.kerning!.push({ id: 'ar1', left: nameOfGid(gidOf(1)), right: nameOfGid(gidOf(0)), value: -50 });
  const out = await exportOf(p);
  const after = shape(out, ['بب'])[0];
  assert.equal(after[1][1], before[1][1] - 50, 'تقدّم الحرف الأول منطقياً نقص 50');
  assert.equal(after[0][1], before[0][1], 'الثاني كما هو');
});

test('فشل الدمج (جدول غير مفهوم): الأصلي يُصدَّر كما هو مع تحذير صريح لا فقد صامت', opts, async () => {
  const { p } = await load();
  const orig = base64ToBytes(p.source!.tables.GPOS!);
  const bad = Uint8Array.from(orig);
  bad[3] = 1; // نسخة 1.1: حقل تغيّرات الميزات غير مدعوم في الدمج
  p.source!.tables.GPOS = Buffer.from(bad).toString('base64');
  pair(p, 'A', 'V').value = -100;
  const notes: BuildNotes = { warnings: [] };
  const out = await buildFontBuffer(p, notes);
  assert.deepEqual(Array.from(readRawTable(out, 'GPOS')!), Array.from(bad), 'الجدول الأصلي كما هو');
  assert.equal(notes.warnings.length, 1);
  assert.ok(notes.warnings[0].includes('التقارب'), notes.warnings[0]);
  // وبلا تعديلات لا تحذير
  const clean = await load();
  const n2: BuildNotes = { warnings: [] };
  await buildFontBuffer(clean.p, n2);
  assert.deepEqual(n2.warnings, []);
});
