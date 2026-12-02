import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildFontBuffer, importFontBuffer, type BuildNotes } from './fontBuild';
import { SKIP_PY, shape, writeTemp } from './fontCompare';
import { base64ToBytes, mergeGdefClasses, readRawTable } from './gpos';
import { createGlyph } from './fontLogic';
import type { FontProject } from '../types/font';

/*
 * PR B من المرحلة 3: GDEF كامل (أساس 1، ربطة 2، علامة 3) ويُدمج مع الأصلي دون استبداله.
 * نقرأ GDEF بـ fontTools وننضّد بـ HarfBuzz: محرف مضاف بلا فئة في GDEF يُعامَل «غير مصنَّف» فلا يتجاوزه IgnoreMarks.
 */
const FIXTURE = join(process.cwd(), 'test-fixtures', 'dejavu-subset.ttf');
const opts = { skip: SKIP_PY };
const HEAD = 'languagesystem DFLT dflt; languagesystem latn dflt;';
const IGNORE = `${HEAD} @skip = [acutecomb]; feature kern { lookupflag IgnoreMarks; pos A V -60; } kern;`;
// بحث بمجموعة تصفية علامات: يُنتج GDEF فيه MarkGlyphSets فنثبت بقاءها
const SET = `${HEAD} @skip = [acutecomb]; feature kern { lookupflag UseMarkFilteringSet @skip; pos A V -60; } kern;`;

const makeFont = (fea: string, name: string, dropGdef = false) => {
  const script = `
import sys
from fontTools.ttLib import TTFont
from fontTools.feaLib.builder import addOpenTypeFeaturesFromString
f = TTFont(sys.argv[1])
if 'GPOS' in f: del f['GPOS']
if ${dropGdef ? 'True' : 'False'} and 'GDEF' in f: del f['GDEF']
addOpenTypeFeaturesFromString(f, sys.argv[3])
f.save(sys.argv[2])
`;
  const out = writeTemp(new ArrayBuffer(0), name);
  const r = spawnSync('python3', ['-I', '-c', script, FIXTURE, out, fea], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return out;
};
const bytesOf = (file: string) => {
  const b = readFileSync(file);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};
const DUMP = `
import sys, json
from fontTools.ttLib import TTFont
f = TTFont(sys.argv[1])
if 'GDEF' not in f:
    print(json.dumps(None)); sys.exit()
g = f['GDEF'].table
order = f.getGlyphOrder()
out = {'classes': dict(g.GlyphClassDef.classDefs) if g.GlyphClassDef else {},
       'attach': dict(g.MarkAttachClassDef.classDefs) if g.MarkAttachClassDef else None,
       'sets': [sorted(c.glyphs) if hasattr(c, 'glyphs') else None for c in g.MarkGlyphSetsDef.Coverage] if getattr(g, 'MarkGlyphSetsDef', None) else None}
print(json.dumps(out))
`;
interface Dump { classes: Record<string, number>; attach: Record<string, number> | null; sets: string[][] | null }
const gdefOf = (file: string): Dump | null => {
  const r = spawnSync('python3', ['-I', '-c', DUMP, file], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout) as Dump | null;
};
async function load(file: string) {
  const imp = await importFontBuffer(bytesOf(file), 'g.ttf');
  assert.ok(imp.project.source?.useOriginal);
  return imp.project;
}
const out = async (p: FontProject, notes?: BuildNotes) => writeTemp(await buildFontBuffer(p, notes));
const addGlyph = (p: FontProject, name: string, category: 'diacritic' | 'ligature' | 'letter', unicode = '') => {
  const g = createGlyph({ char: '', name, unicode, category });
  g.advanceWidth = category === 'diacritic' ? 0 : 400;
  p.glyphs.push(g);
};

test('بلا إضافات: GDEF الأصلي يُصدَّر بايتاً ببايت (مشاريع قديمة لا تتأثر)', opts, async () => {
  const f = makeFont(SET, 'set.ttf');
  const p = await load(f);
  const orig = base64ToBytes(p.source!.tables.GDEF!);
  const o = await buildFontBuffer(p);
  assert.deepEqual(Array.from(readRawTable(o, 'GDEF')!), Array.from(orig));
});

test('علامة وربطة وأساس مضافة: تُصنَّف 3 و2 و1، وفئات الأصل وبقية بنية GDEF تبقى', opts, async () => {
  const f = makeFont(SET, 'set.ttf');
  const before = gdefOf(f)!;
  assert.ok(before.sets && before.sets.length, 'الخط الاصطناعي فيه مجموعات تصفية علامات');
  const p = await load(f);
  addGlyph(p, 'newmark', 'diacritic', 'U+0323');
  addGlyph(p, 'new_lig', 'ligature');
  addGlyph(p, 'newbase', 'letter', 'U+E000');
  const after = gdefOf(await out(p))!;
  assert.equal(after.classes.newmark, 3);
  assert.equal(after.classes.new_lig, 2);
  assert.equal(after.classes.newbase, 1);
  for (const [n, c] of Object.entries(before.classes)) assert.equal(after.classes[n], c, `فئة ${n} الأصلية لم تتغير`);
  assert.deepEqual(after.attach, before.attach, 'فئات المرفقات كما هي');
  assert.deepEqual(after.sets, before.sets, 'مجموعات تصفية العلامات كما هي');
});

test('HarfBuzz: علامة مضافة بلا فئة كانت تقطع التقارب؛ الآن يتجاوزها IgnoreMarks كالعلامات الأصلية', opts, async () => {
  const f = makeFont(IGNORE, 'ign.ttf');
  const p = await load(f);
  addGlyph(p, 'privatemark', 'diacritic', 'U+E001'); // رمز خاص: لا يستنتج التنضيد علاميته من يونيكود
  const file = await out(p);
  const [across, plain, acute] = shape(file, ['A\uE001V', 'AV', 'A\u0301V']).map((g) => g[0][1]);
  assert.equal(across, plain, 'العلامة المضافة تُتجاوز');
  assert.equal(acute, plain, 'والعلامة الأصلية كما كانت');
});

test('خط بلا GDEF: إضافة علامة تُنشئ GDEF يحفظ العلامات الأصلية (استنتاج يونيكود) ويصنّف المضافة', opts, async () => {
  const f = makeFont(`${HEAD} feature kern { lookupflag IgnoreMarks; pos A V -60; } kern;`, 'nogdef.ttf', true);
  assert.equal(gdefOf(f), null, 'لا GDEF في الأصل');
  const p = await load(f);
  assert.ok(!p.source!.tables.GDEF);
  addGlyph(p, 'newmark', 'diacritic'); // بلا رمز: لا يُستنتج من يونيكود
  const file = await out(p);
  const d = gdefOf(file)!;
  assert.ok(d, 'أُنشئ GDEF');
  assert.equal(d.classes.newmark, 3);
  assert.equal(d.classes.acutecomb, 3, 'العلامة الأصلية (من يونيكود) لا تفقد علاميتها');
  assert.equal(d.classes.A, 1);
  const [across, plain] = shape(file, ['ÁV', 'AV']).map((g) => g[0][1]);
  assert.equal(across, plain, 'التقارب ما زال يتجاوز العلامة الأصلية');
});

test('خط بلا GDEF وإضافة أساس فقط: لا يُنشأ GDEF (سلوك الاستنتاج الأصلي يبقى)', opts, async () => {
  const f = makeFont(`${HEAD} feature kern { pos A V -60; } kern;`, 'nogdef.ttf', true);
  const p = await load(f);
  addGlyph(p, 'newbase', 'letter', 'U+E000');
  assert.equal(gdefOf(await out(p)), null);
});

test('GDEF بنسخة غير مدعومة: يُصدَّر كما هو مع تحذير صريح', opts, async () => {
  const f = makeFont(SET, 'set.ttf');
  const p = await load(f);
  const bad = Uint8Array.from(base64ToBytes(p.source!.tables.GDEF!));
  bad[1] = 2; // النسخة الرئيسية 2
  p.source!.tables.GDEF = Buffer.from(bad).toString('base64');
  addGlyph(p, 'newmark', 'diacritic', 'U+0323');
  const notes: BuildNotes = { warnings: [] };
  const o = await buildFontBuffer(p, notes);
  assert.deepEqual(Array.from(readRawTable(o, 'GDEF')!), Array.from(bad));
  assert.equal(notes.warnings.length, 1);
  assert.ok(notes.warnings[0].includes('GDEF'), notes.warnings[0]);
});

test('GDEF يتجاوز حد الإزاحة 16 بت: يُصدَّر كما هو مع تحذير، وبلا إضافات لا تحذير', opts, async () => {
  const f = makeFont(SET, 'set.ttf');
  const p = await load(f);
  const orig = base64ToBytes(p.source!.tables.GDEF!);
  const big = new Uint8Array(70000);
  big.set(orig);
  p.source!.tables.GDEF = Buffer.from(big).toString('base64');
  const clean: BuildNotes = { warnings: [] };
  await buildFontBuffer(p, clean);
  assert.deepEqual(clean.warnings, []);
  addGlyph(p, 'newmark', 'diacritic', 'U+0323');
  const notes: BuildNotes = { warnings: [] };
  const o = await buildFontBuffer(p, notes);
  assert.equal(readRawTable(o, 'GDEF')!.length, 70000);
  assert.equal(notes.warnings.length, 1);
  assert.ok(notes.warnings[0].includes('GDEF'));
});

test('mergeGdefClasses: لا يستبدل فئة موجودة، ويعيد الأصل إن لم يوجد جديد', () => {
  // GDEF 1.0 بفئات: المحرف 1 = 3، المحرف 2 = 1 (ClassDef صيغة 2)
  const classDef = [0, 2, 0, 2, 0, 1, 0, 1, 0, 3, 0, 2, 0, 2, 0, 1];
  const orig = Uint8Array.from([0, 1, 0, 0, 0, 12, 0, 0, 0, 0, 0, 0, ...classDef]);
  const same = mergeGdefClasses(orig, [{ gid: 1, cls: 1 }, { gid: 2, cls: 3 }]);
  assert.equal(same.status, 'unchanged');
  assert.deepEqual(Array.from(same.table), Array.from(orig));
  const r = mergeGdefClasses(orig, [{ gid: 1, cls: 1 }, { gid: 5, cls: 2 }]);
  assert.equal(r.status, 'merged');
  const dv = new DataView(r.table.buffer);
  assert.equal(dv.getUint16(4), orig.length, 'ClassDef جديد يُلحق في النهاية');
  assert.deepEqual(Array.from(r.table.slice(0, orig.length)).filter((_, i) => i !== 5 && i !== 4), Array.from(orig).filter((_, i) => i !== 5 && i !== 4));
});

test('خط جديد: الربطات تأخذ الفئة 2 والعلامات 3 والباقي 1', opts, async () => {
  const f = makeFont(`${HEAD} feature kern { pos A V -60; } kern;`, 'plain.ttf');
  const p = await load(f);
  p.source = undefined;
  addGlyph(p, 'lam_alef', 'ligature', 'U+E010');
  addGlyph(p, 'fatha2', 'diacritic', 'U+064E');
  const d = gdefOf(await out(p))!;
  assert.equal(d.classes.lam_alef, 2);
  assert.equal(d.classes.fatha2, 3);
  assert.equal(d.classes.A, 1);
});
