import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildFontBuffer, buildUnicodeCmap, checkProject, importFontBuffer } from './fontBuild';
import { SKIP_PY, snapshot, writeTemp } from './fontCompare';
import { applyGlyphMeta, copyGlyphsInto, duplicateGlyph } from './glyphLogic';
import { createGlyph, createProject, validateNewGlyph } from './fontLogic';

/*
 * PR 1 من المرحلة 2: محرف واحد قد يخدم أكثر من رمز (مثل المسافة غير القاطعة). الرمز الأول في unicode،
 * والباقي في alsoUnicode، وكلها تُكتب في cmap. الخطوط الاصطناعية تُشتق من الخط المرجعي بـfontTools أثناء الاختبار.
 */
const FIXTURE = join(process.cwd(), 'test-fixtures', 'dejavu-subset.ttf');

const MAKE = `
import sys
from fontTools.ttLib import TTFont
f = TTFont(sys.argv[1]); go = f.getGlyphOrder()
best = f.getBestCmap()
for t in f['cmap'].tables:
    if (t.platformID, t.platEncID) in ((3, 1), (3, 10), (0, 3), (0, 4)): t.cmap = {}
# رمزان إضافيان للمسافة، ورمز خارج BMP للحرف A
cm = dict(best); cm[0xA0] = best[0x20]; cm[0x2002] = best[0x20]; cm[0x1F600] = best[0x41]
from fontTools.ttLib.tables._c_m_a_p import CmapSubtable
f['cmap'].tables = []
for fmt, p, e, m in ((4, 3, 1, {k: v for k, v in cm.items() if k < 0x10000}), (12, 3, 10, cm)):
    t = CmapSubtable.newSubtable(fmt); t.platformID = p; t.platEncID = e; t.language = 0; t.cmap = m; f['cmap'].tables.append(t)
f.save(sys.argv[2])
`;
const RECORDS = `
import sys, json
from fontTools.ttLib import TTFont
f = TTFont(sys.argv[1])
print(json.dumps([[t.platformID, t.platEncID, t.format, {str(k): f.getGlyphID(v) for k, v in t.cmap.items()}] for t in f['cmap'].tables]))
`;
const py = (code: string, ...args: string[]) => {
  const r = spawnSync('python3', ['-I', '-c', code, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout;
};
const bytesOf = (file: string) => {
  const b = readFileSync(file);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};
const opts = { skip: SKIP_PY };

test('محرف بعدة رموز: كلها تعود في cmap بعد الاستيراد والتصدير (بما فيها خارج BMP)', opts, async () => {
  const multi = writeTemp(new ArrayBuffer(0), 'multi.ttf');
  py(MAKE, FIXTURE, multi);
  const want = snapshot(multi).cmap;
  assert.ok(want[String(0xa0)] !== undefined && want[String(0x1f600)] !== undefined, 'الخط الاصطناعي سليم');
  const imp = await importFontBuffer(bytesOf(multi), 'multi.ttf');
  const space = imp.project.glyphs.find((g) => g.unicode === 'U+0020')!;
  assert.deepEqual(space.alsoUnicode, ['U+00A0', 'U+2002'], 'الرمزان الإضافيان محفوظان مرتّبين');
  assert.deepEqual(imp.project.glyphs.find((g) => g.unicode === 'U+0041')!.alsoUnicode, ['U+1F600']);
  assert.equal(imp.project.glyphs.find((g) => g.unicode === 'U+0042')!.alsoUnicode, undefined, 'محرف بلا رموز إضافية لا يحمل الحقل');
  const out = writeTemp(await buildFontBuffer(imp.project));
  assert.deepEqual(snapshot(out).cmap, want, 'خريطة Unicode كاملة (رمز ← رقم المحرف)');
});

test('سجلات cmap: Windows (3,1) و(3,10) مع سجلي منصة Unicode (0,3) و(0,4) بالمحتوى نفسه', opts, async () => {
  const multi = writeTemp(new ArrayBuffer(0), 'multi.ttf');
  py(MAKE, FIXTURE, multi);
  const out = writeTemp(await buildFontBuffer((await importFontBuffer(bytesOf(multi), 'multi.ttf')).project));
  const recs = JSON.parse(py(RECORDS, out)) as Array<[number, number, number, Record<string, number>]>;
  assert.deepEqual(recs.map((r) => `${r[0]},${r[1]},${r[2]}`), ['0,3,4', '0,4,12', '3,1,4', '3,10,12']);
  assert.deepEqual(recs[0][3], recs[2][3], '(0,3) مطابق لـ(3,1)');
  assert.deepEqual(recs[1][3], recs[3][3], '(0,4) مطابق لـ(3,10)');
  // خط كله ضمن BMP: لا سجل (0,4)
  const plain = writeTemp(await buildFontBuffer((await importFontBuffer(bytesOf(FIXTURE), 'f.ttf')).project));
  const plainRecs = JSON.parse(py(RECORDS, plain)) as Array<[number, number, number]>;
  assert.deepEqual(plainRecs.map((r) => `${r[0]},${r[1]},${r[2]}`), ['0,3,4', '3,1,4']);
});

test('buildUnicodeCmap: الرمز الرئيسي يتقدم على الإضافي المتعارض، والإضافي يدخل الجدول', () => {
  const dv = (u: Uint8Array) => new DataView(u.buffer, u.byteOffset, u.byteLength);
  const t = buildUnicodeCmap([{}, { unicode: 0x41, extraUnicodes: [0x61, 0x62] }, { unicode: 0x61 }]);
  const d = dv(t);
  const n = d.getUint16(2);
  const f4 = d.getUint32(4 + 8 * [...Array(n).keys()].findIndex((i) => d.getUint16(4 + 8 * i) === 3 && d.getUint16(6 + 8 * i) === 1) + 4);
  const segX2 = d.getUint16(f4 + 6);
  const ends = Array.from({ length: segX2 / 2 }, (_, i) => d.getUint16(f4 + 14 + 2 * i));
  const starts = Array.from({ length: segX2 / 2 }, (_, i) => d.getUint16(f4 + 16 + segX2 + 2 * i));
  const deltas = Array.from({ length: segX2 / 2 }, (_, i) => d.getUint16(f4 + 16 + 2 * segX2 + 2 * i));
  const gidOf = (cp: number) => {
    const s = starts.findIndex((st, i) => st <= cp && cp <= ends[i]);
    return s < 0 ? 0 : (cp + deltas[s]) & 0xffff;
  };
  assert.equal(gidOf(0x41), 1);
  assert.equal(gidOf(0x62), 1, 'الرمز الإضافي غير المتعارض يدخل الجدول');
  assert.equal(gidOf(0x61), 2, 'a يبقى للمحرف 2 صاحب الرمز الرئيسي لا للإضافي المتعارض');
});

test('نسخ المحرف وتعديل بياناته والتحقق: الرموز الإضافية لا تتكرر', () => {
  const p = createProject('M', 'D', '');
  const a = { ...createGlyph({ char: 'a', name: 'a', unicode: 'U+0061', category: 'letter' }), alsoUnicode: ['U+00AA'] };
  const b = createGlyph({ char: 'b', name: 'b', unicode: 'U+0062', category: 'letter' });
  p.glyphs = [a, b];
  assert.equal(duplicateGlyph(p.glyphs, a.id)!.alsoUnicode, undefined, 'النسخة لا ترث الرموز الإضافية');
  // تعيين رمز رئيسي لمحرف آخر يساوي رمزاً إضافياً لمحرف موجود: مرفوض
  assert.ok(validateNewGlyph(p.glyphs, { char: 'x', name: 'x', unicode: 'U+00AA', category: 'letter', form: 'isolated' }), 'مرفوض');
  // جعل الرمز الرئيسي للمحرف نفسه أحد إضافياته لا يكرره
  const moved = applyGlyphMeta(a, { char: 'a', name: 'a', unicode: 'U+00AA', category: 'letter', form: 'isolated' });
  assert.deepEqual(moved.alsoUnicode, undefined);
  // فحص التصدير يحذّر من اشتراك رمز إضافي مع رمز محرف آخر
  const c = { ...createGlyph({ char: 'c', name: 'c', unicode: 'U+0063', category: 'letter' }), alsoUnicode: ['U+0062'] };
  const report = checkProject({ ...p, glyphs: [a, b, c] });
  assert.ok(report.warnings.some((w) => w.includes('c') && w.includes('b')), report.warnings.join(' | '));
  // النسخ بين المشاريع: الرمز الإضافي المتعارض مع المشروع الهدف يُسقَط ويُعدّ
  const target = [createGlyph({ char: 'z', name: 'z', unicode: 'U+00AA', category: 'letter' })];
  const res = copyGlyphsInto(target, [a], false);
  assert.equal(res.added, 1);
  assert.equal(res.glyphs[1].alsoUnicode, undefined);
  assert.equal(res.droppedCodes, 1);
});
