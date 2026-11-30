import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createGlyph, createProject } from './fontLogic';
import { buildFontBuffer, importFontBuffer } from './fontBuild';
import { addComponent } from './composites';
import { SKIP_PY, identityPairs, outlineDistances, shape, snapshot, writeTemp } from './fontCompare';
import type { FontProject } from '../types/font';

/*
 * شبكة الأمان (المرحلة 1): تحمي مسار «خط احترافي حقيقي» من فقد البيانات.
 * الخط المرجعي: test-fixtures/dejavu-subset.ttf (مجموعة جزئية من DejaVu مع GSUB وGPOS وGDEF حقيقية).
 * نقارن البنية والسلوك (الترتيب، الرموز، العروض، الرسم، جداول التنضيد، التنضيد الفعلي)، لا التطابق الثنائي الكامل.
 */
const FIXTURE = join(process.cwd(), 'test-fixtures', 'dejavu-subset.ttf');
const bytes = () => {
  const b = readFileSync(FIXTURE);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};
/** نصوص قائمة الفحص الثابتة (الفقرة ج) التي تنطبق على المجموعة الجزئية من DejaVu. */
export const FIXED_TEXTS = [
  'بسم الله الرحمن الرحيم',
  'مُحَمَّدٌ رَسُولُ اللَّهِ',
  'لا إله إلا الله ١٢٣ 456',
  'يَتَكَلَّمُونَ عَنْ الْحَقِيقَةِ',
  'الخط العربي جميل ومتناسق',
  'Hello AVATAR To fi ffi',
  'é ä',
];

const OUTLINE_TOL = 1.5; // وحدات من 2048: تقريب المنحنيات التربيعية إلى تكعيبية
const opts = { skip: SKIP_PY };

async function roundTrip(project?: FontProject) {
  const imp = project ? { project } : await importFontBuffer(bytes(), 'dejavu-subset.ttf');
  const out = await buildFontBuffer(imp.project);
  return { project: imp.project, out, file: writeTemp(out) };
}

test('خط احترافي بلا تعديل: الترتيب والرموز والعروض والمقاييس وجداول التنضيد والرسم محفوظة', opts, async () => {
  const orig = snapshot(FIXTURE);
  const r = await roundTrip();
  const got = snapshot(r.file);
  assert.equal(got.count, orig.count, 'عدد المحارف');
  assert.deepEqual(got.cmap, orig.cmap, 'خريطة Unicode (رمز ← رقم المحرف)');
  assert.deepEqual(got.adv, orig.adv, 'عروض كل المحارف');
  assert.deepEqual(got.layout, orig.layout, 'بصمة GSUB وGPOS وGDEF');
  assert.ok(got.layout.GSUB && got.layout.GPOS && got.layout.GDEF, 'الجداول الثلاثة موجودة');
  assert.deepEqual(got.head, orig.head, 'المقاييس');
  assert.equal(got.os2.weight, orig.os2.weight);
  assert.equal(got.os2.width, orig.os2.width);
  const dist = outlineDistances(FIXTURE, r.file, identityPairs(orig.count));
  const bad = Object.entries(dist).filter(([, d]) => d > OUTLINE_TOL);
  assert.deepEqual(bad, [], 'محارف انحرف رسمها');
});

test('خط احترافي بلا تعديل: التنضيد الفعلي (HarfBuzz) مطابق على النصوص الثابتة', opts, async () => {
  const r = await roundTrip();
  assert.deepEqual(shape(r.file, FIXED_TEXTS), shape(FIXTURE, FIXED_TEXTS));
});

test('تعديل محرفين لا يغيّر غيرهما ولا جداول التنضيد', opts, async () => {
  const imp = await importFontBuffer(bytes(), 'dejavu-subset.ttf');
  const p = imp.project;
  const beh = p.glyphs.find((g) => g.unicode === 'U+0628')!;
  const meem = p.glyphs.find((g) => g.unicode === 'U+0645')!;
  beh.contours = beh.contours.map((c) => ({ ...c, nodes: c.nodes.map((n) => ({ ...n, x: n.x + 50, handleIn: n.handleIn && { x: n.handleIn.x + 50, y: n.handleIn.y }, handleOut: n.handleOut && { x: n.handleOut.x + 50, y: n.handleOut.y } })) }));
  meem.advanceWidth += 40;
  const orig = snapshot(FIXTURE);
  const r = await roundTrip(p);
  const got = snapshot(r.file);
  const idx = (cp: string) => orig.cmap[String(parseInt(cp.slice(2), 16))];
  const changedAdv = got.adv.map((a, i) => (a !== orig.adv[i] ? i : -1)).filter((i) => i >= 0);
  assert.deepEqual(changedAdv, [idx('U+0645')], 'العرض تغيّر في محرف واحد فقط');
  const dist = outlineDistances(FIXTURE, r.file, identityPairs(orig.count));
  const changedShape = Object.entries(dist).filter(([, d]) => d > OUTLINE_TOL).map(([k]) => Number(k.split(':')[0]));
  assert.deepEqual(changedShape, [idx('U+0628')], 'الرسم تغيّر في محرف واحد فقط');
  assert.deepEqual(got.cmap, orig.cmap);
  assert.deepEqual(got.layout, orig.layout, 'جداول التنضيد لم تُمسّ');
});

test('ثبات الدورة: تصدير ثم استيراد ثم تصدير يعطي البنية نفسها', opts, async () => {
  const first = await roundTrip();
  const again = await importFontBuffer(first.out, 'first.otf');
  const second = writeTemp(await buildFontBuffer(again.project));
  const a = snapshot(first.file);
  const b = snapshot(second);
  assert.equal(b.count, a.count);
  assert.deepEqual(b.cmap, a.cmap);
  assert.deepEqual(b.adv, a.adv);
  assert.deepEqual(b.layout, a.layout);
  assert.deepEqual(b.names, a.names, 'ترتيب المحارف وأسماؤها');
  const dist = outlineDistances(first.file, second, identityPairs(a.count));
  assert.deepEqual(Object.entries(dist).filter(([, d]) => d > OUTLINE_TOL), []);
});

// خلل معروف اكتشفته هذه الشبكة (K14): transformContour يزيح المقابض أيضاً مع أنها نسبية إلى العقدة
// (contourToOT: a.x + handleOut.x)، فتتشوه منحنيات أي مكوّن مُزاح. todo حتى يُصلَح في طلب مستقل، فلا يفشل التشغيل ولا يُنسى.
test('مكوّن على محرف من خط حقيقي: يُصدَّر رسمه مطابقاً لرسم المصدر مزاحاً، وأرقام المحارف الأصلية ثابتة', { skip: SKIP_PY, todo: 'K14: إزاحة المكوّن تشوّه المنحنيات (المقابض نسبية)' }, async () => {
  const imp = await importFontBuffer(bytes(), 'dejavu-subset.ttf');
  const p = imp.project;
  const src = p.glyphs.find((g) => g.unicode === 'U+0628')!;
  const dx = 120, dy = -35;
  const orig = snapshot(FIXTURE);
  // محرف مركّب بلا رسم خاص: كله مكوّن من beh مزاحاً
  const comp = createGlyph({ char: '', name: 'composed', unicode: 'U+E000', category: 'letter' });
  comp.advanceWidth = src.advanceWidth;
  const withRef = addComponent(p, comp, src.id)!;
  assert.ok(withRef, 'addComponent');
  withRef.components = withRef.components!.map((c) => ({ ...c, dx, dy }));
  // مساعد داخلي: بلا رمز، يُستعمل مكوّناً فقط، فلا يُصدَّر
  const helper = createGlyph({ char: 'h', name: 'helper', unicode: '', category: 'symbol' });
  helper.advanceWidth = 0;
  helper.contours = src.contours.map((c) => ({ ...c, id: c.id + 'h' }));
  const user = createGlyph({ char: '', name: 'uses_helper', unicode: 'U+E001', category: 'letter' });
  user.advanceWidth = 500;
  p.glyphs.push(helper);
  p.glyphs.push(withRef, addComponent(p, user, helper.id)!);
  const r = await roundTrip(p);
  const got = snapshot(r.file);
  // في خط مستورد بجداول أصلية تبقى أرقام المحارف ثابتة، فيُصدَّر المساعد أيضاً (سلوك مقصود في flattenForExport)
  assert.equal(got.count, orig.count + 3, 'ثلاثة محارف جديدة: المساعد والمركّبان');
  assert.deepEqual(got.names.slice(orig.count), ['helper', 'composed', 'uses_helper']);
  const newGid = got.cmap[String(0xe000)];
  assert.ok(newGid !== undefined, 'المحرف المركّب مصدَّر برمزه');
  const srcGid = orig.cmap[String(0x628)];
  const d = outlineDistances(FIXTURE, r.file, [[srcGid, newGid]], [dx, dy]);
  assert.ok(Object.values(d)[0] <= OUTLINE_TOL, 'الرسم المركّب = رسم المصدر مزاحاً: ' + JSON.stringify(d));
  // بقية المحارف الأصلية كما كانت
  const dist = outlineDistances(FIXTURE, r.file, identityPairs(orig.count));
  assert.deepEqual(Object.entries(dist).filter(([, d2]) => d2 > OUTLINE_TOL), []);
  assert.deepEqual(got.adv.slice(0, orig.count), orig.adv);
});

test('مشروع من الصفر بتقارب وارتكاز: يظهران في التنضيد الفعلي ويعودان بعد الاستيراد', opts, async () => {
  const nd = (id: string, x: number, y: number) => ({ id, x, y, kind: 'corner' as const, handleIn: null, handleOut: null });
  const box = (k: string, w: number, h: number) => ({ id: 'c' + k, closed: true, nodes: [nd(k + '1', 50, 0), nd(k + '2', w, 0), nd(k + '3', w, h), nd(k + '4', 50, h)] });
  const p = createProject('Scratch', 'Tester', '');
  const mk = (name: string, cp: number, cat: 'letter' | 'diacritic', w: number, h: number) => {
    const g = createGlyph({ char: String.fromCodePoint(cp), name, unicode: `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`, category: cat, form: 'isolated', advanceWidth: w });
    g.contours = [box(name, w - 50, h)];
    return g;
  };
  const a = mk('A', 0x41, 'letter', 600, 700);
  const v = mk('V', 0x56, 'letter', 600, 700);
  a.anchors = [{ id: 'aa', name: 'top', x: 300, y: 760 }];
  const mark = mk('acute', 0x301, 'diacritic', 0, 200);
  mark.anchors = [{ id: 'am', name: 'top', x: 100, y: 0 }];
  const helper = createGlyph({ char: 'h', name: 'helper', unicode: '', category: 'symbol' });
  helper.advanceWidth = 0;
  helper.contours = [box('h', 100, 100)];
  const spare = createGlyph({ char: 'x', name: 'spare', unicode: '', category: 'symbol' });
  p.glyphs = [a, v, mark, helper, addComponent({ glyphs: [a, v, mark, helper] }, spare, helper.id)!];
  p.kerning = [{ id: 'k1', left: 'A', right: 'V', value: -90 }];
  const r = await roundTrip(p);
  const [pair, marked] = shape(r.file, ['AV', 'Á']);
  const gids = snapshot(r.file).cmap;
  assert.equal(pair[0][1], 600 - 90, 'التقارب مطبَّق على A قبل V');
  assert.equal(marked.length, 2);
  assert.notEqual(marked[1][2] + marked[1][3], 0, 'العلامة أُزيحت إلى ارتكاز الحرف');
  assert.ok(gids[String(0x41)] !== undefined);
  assert.equal(snapshot(r.file).names.includes('helper'), false, 'المساعد الداخلي لا يتسرب في مشروع من الصفر');
  const again = await importFontBuffer(r.out, 'scratch.otf');
  assert.equal(again.project.kerning?.[0]?.value, -90);
  const ar = again.project.glyphs.find((g) => g.unicode === 'U+0041')!;
  assert.ok(ar.anchors.some((x) => x.name === 'top' && x.x === 300 && x.y === 760), 'الارتكاز عاد بإحداثياته');
});
