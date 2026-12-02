import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildFontBuffer, importFontBuffer, type BuildNotes } from './fontBuild';
import { SKIP_PY, shape, writeTemp } from './fontCompare';
import { base64ToBytes, buildGpos, injectTables, planKerningDeltas, readRawTable } from './gpos';
import type { FontProject } from '../types/font';

/*
 * PR A من المرحلة 3: التقارب المضاف يتجاوز العلامات حيث يتجاوزها الأصل (IgnoreMarks)، وفي الخط الجديد يتجاوزها حين توجد علامات.
 * نثبت النتيجة الفعلية بالتنضيد في HarfBuzz لا قيمة علم البحث وحدها.
 * النص: A + علامة (U+0301 أو U+0308) + V. تقدّم A هو أول قيمة x_advance.
 */
const FIXTURE = join(process.cwd(), 'test-fixtures', 'dejavu-subset.ttf');
const opts = { skip: SKIP_PY };

const makeFont = (fea: string, name: string, extra = '') => {
  const script = `
import sys
from fontTools.ttLib import TTFont
from fontTools.feaLib.builder import addOpenTypeFeaturesFromString
f = TTFont(sys.argv[1])
if 'GPOS' in f: del f['GPOS']
${extra}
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
async function load(file: string) {
  const imp = await importFontBuffer(bytesOf(file), 'k.ttf');
  assert.ok(imp.project.source?.useOriginal);
  return imp.project;
}
const pair = (p: FontProject, l: string, r: string) => p.kerning!.find((k) => k.left === l && k.right === r);
const setPair = (p: FontProject, l: string, r: string, v: number) => {
  const e = pair(p, l, r);
  if (e) e.value = v;
  else (p.kerning ??= []).push({ id: `k${l}${r}`, left: l, right: r, value: v });
};
const out = async (p: FontProject, notes?: BuildNotes) => writeTemp(await buildFontBuffer(p, notes));
/** تقدّم A في «A+علامة+V» وفي «AV». */
const advA = (file: string, mark: string) => shape(file, [`A${mark}V`, 'AV']).map((g) => g[0][1]);

const HEAD = 'languagesystem DFLT dflt; languagesystem latn dflt;';
const IGNORE = `${HEAD} feature kern { lookupflag IgnoreMarks; pos A V -60; } kern;`;
const PLAIN = `${HEAD} feature kern { pos A V -60; } kern;`;

test('الأصل IgnoreMarks: التقارب الأصلي يعبر العلامة (أساس التجربة)', opts, () => {
  const f = makeFont(IGNORE, 'ign.ttf');
  const [across, plain] = advA(f, '́');
  assert.equal(across, plain, 'الأصل يتجاوز العلامة فيطبّق -60 في الحالتين');
});

test('الأصل IgnoreMarks: تعديلك على الزوج يعبر العلامة أيضاً كالأصل', opts, async () => {
  const f = makeFont(IGNORE, 'ign.ttf');
  const p = await load(f);
  const [base] = advA(f, '́');
  setPair(p, 'A', 'V', -80); // فرق -20
  const [across, plain] = advA(await out(p), '́');
  assert.equal(plain, base - 20, 'بلا علامة: الأصل + الفرق');
  assert.equal(across, base - 20, 'عبر العلامة: الفرق يُطبَّق أيضاً (قبل الإصلاح كان يضيع)');
});

test('الأصل بلا IgnoreMarks: تعديلك لا يعبر العلامة (لا تغيير في السلوك)', opts, async () => {
  const f = makeFont(PLAIN, 'plain.ttf');
  const p = await load(f);
  const [origAcross] = advA(f, '́');
  setPair(p, 'A', 'V', -80);
  const [across, plain] = advA(await out(p), '́');
  assert.equal(across, origAcross, 'عبر العلامة لا يعمل الأصل ولا الفرق');
  assert.notEqual(plain, across);
});

test('زوج جديد لا يغطيه الأصل: يأخذ العلم الغالب (IgnoreMarks) فيعبر العلامة', opts, async () => {
  const f = makeFont(IGNORE, 'ign.ttf');
  const p = await load(f);
  setPair(p, 'o', 'a', -30);
  const file = await out(p);
  const [across, plain] = shape(file, ['óa', 'oa']).map((g) => g[0][1]);
  assert.equal(plain, across, 'الزوج الجديد يعبر العلامة كبقية تقارب الخط');
  const none = shape(f, ['oa'])[0][0][1];
  assert.equal(plain, none - 30);
});

test('مجموعة تصفية العلامات: تُحفظ للفرق (علامة واحدة تُتجاوز وأخرى لا)', opts, async () => {
  const fea = `${HEAD} @skip = [acutecomb]; feature kern { lookupflag UseMarkFilteringSet @skip; pos A V -60; } kern;`;
  const f = makeFont(fea, 'set.ttf');
  const p = await load(f);
  const [acute0, diaer0] = shape(f, ['ÁV', 'ÄV']).map((g) => g[0][1]);
  const plain0 = shape(f, ['AV'])[0][0][1];
  // المجموعة تحوي العلامات التي تُحتسب: acutecomb تقطع التقارب، وما سواها (uni0308) يُتجاوز
  assert.equal(acute0, shape(f, ['A\u0301V'])[0][0][1]);
  assert.notEqual(acute0, plain0, 'العلامة داخل المجموعة تقطع التقارب الأصلي');
  assert.equal(diaer0, plain0, 'العلامة خارج المجموعة تُتجاوز');
  setPair(p, 'A', 'V', -80);
  const notes: BuildNotes = { warnings: [] };
  const file = await out(p, notes);
  const [acute, diaer] = shape(file, ['A\u0301V', 'A\u0308V']).map((g) => g[0][1]);
  assert.equal(acute, acute0, 'الفرق لا يعبر العلامة التي تقطع في الأصل');
  assert.equal(diaer, plain0 - 20, 'ويعبر العلامة المتجاوَزة كالأصل (قبل الإصلاح كان يضيع)');
  assert.deepEqual(notes.warnings, [], 'لا تحذير لأن المجموعة حُفظت فعلاً');
});

test('مجموعة تصفية غير قابلة للحفظ: يسقط العلم مع تحذير صريح لا ادعاء بالمطابقة', opts, async () => {
  const fea = `${HEAD} @skip = [acutecomb]; feature kern { lookupflag UseMarkFilteringSet @skip; pos A V -60; } kern;`;
  const f = makeFont(fea, 'set.ttf');
  const p = await load(f);
  const gpos = base64ToBytes(p.source!.tables.GPOS!);
  const plan = planKerningDeltas(gpos, [{ first: 1, second: 2, value: -5 }], null); // بلا GDEF فلا مجموعات
  assert.ok(plan.warnings.has('markSetLost'));
  assert.ok(plan.groups.every((g) => (g.flag & 0x10) === 0 && g.markSet === 0));
  // ومع GDEF الأصلي (يحوي المجموعة) لا فقد
  const gdef = base64ToBytes(p.source!.tables.GDEF!);
  const kept = planKerningDeltas(gpos, [{ first: 1, second: 2, value: -5 }], gdef);
  assert.equal(kept.warnings.has('markSetLost'), false);
});

test('خط جديد فيه علامات: التقارب المولَّد يعبر العلامة (IgnoreMarks)', opts, async () => {
  const f = makeFont(PLAIN, 'plain.ttf');
  const p = await load(f);
  p.source!.useOriginal = false; // مسار الخط الجديد
  for (const g of p.glyphs) if (g.name === 'acutecomb') g.category = 'diacritic';
  setPair(p, 'A', 'V', -60);
  const file = await out(p);
  const [across, plain] = shape(file, ['ÁV', 'AV']).map((g) => g[0][1]);
  assert.equal(across, plain, 'قبل الإصلاح كانت العلامة تقطع التقارب');
});

test('خط جديد بلا علامات: لا تغيير (العلم 0 كالسابق)', opts, async () => {
  const f = makeFont(PLAIN, 'plain.ttf');
  const p = await load(f);
  p.source!.useOriginal = false;
  for (const g of p.glyphs) if (g.category === 'diacritic') g.category = 'other' as typeof g.category;
  setPair(p, 'A', 'V', -60);
  const file = await out(p);
  const gpos = readRawTable(bytesOf(file), 'GPOS')!;
  const flags: number[] = [];
  const dv = new DataView(gpos.buffer, gpos.byteOffset, gpos.byteLength);
  const ll = dv.getUint16(8);
  for (let i = 0; i < dv.getUint16(ll); i++) flags.push(dv.getUint16(ll + dv.getUint16(ll + 2 + 2 * i) + 2));
  assert.deepEqual(flags, [0]);
  const [plain] = shape(file, ['AV']).map((g) => g[0][1]);
  assert.equal(plain, shape(f, ['AV'])[0][0][1]);
});

/** جدول GPOS يبدأ ببحث تقارب ضخم مضمَّن (حجمه قريب من حد 16 بت) ثم بحث علامات صغير: إزاحة الثاني تقترب من 65535. */
function bigGpos(extraPairs: number): { table: Uint8Array; pairs: number } {
  const marks = { marks: [{ gid: 2, cls: 0, x: 0, y: 0 }], bases: [{ gid: 1, anchors: [{ x: 0, y: 0 }, null] }] };
  const mk = (m: number) => {
    const pairs = [];
    for (let i = 0; i < m; i++) pairs.push({ first: 1 + Math.floor(i / 280), second: 1 + (i % 280), value: -1 - ((i * 7) % 3000) });
    return pairs;
  };
  const fits = (m: number) => {
    // حجم البحث الأول = طول جدول التقارب وحده بعد بداية قائمة البحوث (الأولى فيه)؛ البحث الثاني يبدأ بعده وإزاحته 16 بت
    const t = buildGpos(mk(m), null)!;
    const ll = new DataView(t.buffer, t.byteOffset, t.byteLength).getUint16(8);
    const size0 = t.length - (ll + 4);
    return 2 + 4 + size0 <= 0xffff;
  };
  let lo = 1000;
  let hi = 280 * 280;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  const m = lo - extraPairs;
  return { table: buildGpos(mk(m), marks)!, pairs: m };
}

/** خط مستورد جدول GPOS الأصلي فيه هو الجدول الكبير، فتقارب المشروع مطابق للأصل (لا فروق إلا ما نعدّله). */
async function loadBig(extraPairs: number) {
  const { table } = bigGpos(extraPairs);
  const file = writeTemp(injectTables(bytesOf(makeFont(PLAIN, 'plain.ttf')), { GPOS: table }), 'bigsrc.ttf');
  const q = await load(file);
  return { q, table };
}

test('K17: جدول أصلي يلامس حد الإزاحات 64KB: لا دمج، الأصلي كما هو، وتحذير صريح', opts, async () => {
  const { q, table: orig } = await loadBig(0);
  assert.ok(orig.length > 60000, `الجدول الأصلي كبير (${orig.length})`);
  assert.deepEqual(Array.from(base64ToBytes(q.source!.tables.GPOS!)), Array.from(orig));
  setPair(q, 'A', 'V', -4321);
  const notes: BuildNotes = { warnings: [] };
  const o = await buildFontBuffer(q, notes);
  assert.deepEqual(Array.from(readRawTable(o, 'GPOS')!), Array.from(orig), 'الأصلي كما هو');
  assert.equal(notes.warnings.length, 1);
  assert.ok(notes.warnings[0].includes('التقارب') && notes.warnings[0].includes('الحد'), notes.warnings[0]);
});

test('K17 (ضابط): بهامش كافٍ تحت الحد يُدمج الفرق بلا تحذير', opts, async () => {
  const { q, table: orig } = await loadBig(4000);
  setPair(q, 'A', 'V', -4321);
  const notes: BuildNotes = { warnings: [] };
  const o = await buildFontBuffer(q, notes);
  assert.ok(readRawTable(o, 'GPOS')!.length > orig.length, 'أُضيف بحث الفرق');
  assert.deepEqual(notes.warnings, []);
});
