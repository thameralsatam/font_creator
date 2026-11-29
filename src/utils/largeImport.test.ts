import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import * as OpenType from 'opentype.js';
import { buildFontBuffer, importFontBuffer } from './fontBuild';

/* خطوط كبيرة: لا قصّ صامت. إما استيراد كامل بكل المحارف، وإما رفض كامل بلا مشروع ناقص. */

type OTLib = typeof OpenType;
const ot = ((OpenType as unknown as { default?: OTLib }).default ?? OpenType) as OTLib;
const toAB = (b: ArrayBuffer | Buffer) => (b instanceof ArrayBuffer ? b : (b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer));

function boxPath(w: number, h: number, extra = 0) {
  const p = new ot.Path();
  p.moveTo(50, 0); p.lineTo(w - 50, 0); p.lineTo(w - 50, h); p.lineTo(50, h); p.close();
  for (let i = 0; i < extra; i++) {
    const x = 100 + (i % 20) * 10;
    p.moveTo(x, 100); p.lineTo(x + 5, 100); p.lineTo(x + 5, 105); p.lineTo(x, 105); p.close();
  }
  return p;
}

/** خط اصطناعي: n محرفاً بتشكيلات مختلفة، كل واحد بـ unicode خاص وعرض خاص وارتفاع خاص. */
function syntheticFont(n: number, tweak?: (i: number, p: OpenType.Path) => OpenType.Path): ArrayBuffer {
  const glyphs = [new ot.Glyph({ name: '.notdef', advanceWidth: 500, path: new ot.Path() })];
  for (let i = 0; i < n; i++) {
    const cp = i < 0x600 ? 0x100 + i : 0x20000 + i; // يشمل نطاقات علوية خارج BMP
    const path = boxPath(400 + (i % 50) * 10, 300 + (i % 400));
    glyphs.push(new ot.Glyph({ name: 'g' + i, unicode: cp, advanceWidth: 400 + (i % 50) * 10 + 60, path: tweak ? tweak(i, path) : path }));
  }
  const f = new ot.Font({ familyName: 'Big', styleName: 'Regular', unitsPerEm: 1000, ascender: 800, descender: -200, glyphs });
  return f.toArrayBuffer();
}
const rawInfo = (buf: ArrayBuffer) => {
  const f = ot.parse(buf);
  const out = new Map<string, { w: number; bb: number[]; cp: number | undefined }>();
  for (let i = 1; i < f.glyphs.length; i++) {
    const g = f.glyphs.get(i);
    const b = g.getPath(0, 0, f.unitsPerEm).getBoundingBox();
    out.set(g.name ?? String(i), { w: g.advanceWidth ?? 0, bb: [b.x1, b.y1, b.x2, b.y2].map(Math.round), cp: g.unicode });
  }
  return { count: f.glyphs.length, out };
};

test('خط من 1500 محرف يُستورد كاملاً ويُصدَّر بنفس الترتيب والرموز والرسم والعروض', async () => {
  const src = syntheticFont(1500);
  const r = await importFontBuffer(src, 'big.otf');
  assert.equal(r.imported, 1500);
  assert.equal(r.project.glyphs.length, 1500);
  assert.ok(!r.notes.some((n) => n.includes('فلم يُستورد')), 'لا ملاحظات عن محارف مهملة');
  const out = await buildFontBuffer(r.project);
  const a = rawInfo(src);
  const b = rawInfo(toAB(out as unknown as Buffer));
  assert.equal(b.count, a.count, 'عدد المحارف في الملف المصدَّر');
  for (const [name, v] of a.out) {
    const w = b.out.get(name);
    assert.ok(w, `محرف ناقص: ${name}`);
    assert.equal(w.cp, v.cp, `رمز ${name}`);
    assert.equal(w.w, v.w, `عرض ${name}`);
    assert.deepEqual(w.bb, v.bb, `رسم ${name}`);
  }
  // الترتيب الأصلي محفوظ
  const orderA = ot.parse(src), orderB = ot.parse(toAB(out as unknown as Buffer));
  for (let i = 0; i < orderA.glyphs.length; i++) assert.equal(orderB.glyphs.get(i).name, orderA.glyphs.get(i).name, `ترتيب الخانة ${i}`);
});

test('محرف معقد فوق حد التحرير (400 نقطة) لكن ضمن حد الاستيراد يُقبل كاملاً', async () => {
  const src = syntheticFont(5, (i, p) => (i === 2 ? boxPath(600, 700, 110) : p)); // ~444 نقطة في 111 مساراً
  const r = await importFontBuffer(src, 'x.otf');
  assert.equal(r.imported, 5);
  assert.ok(r.project.glyphs[2].contours.reduce((s, c) => s + c.nodes.length, 0) > 400);
});

test('تجاوز عدد المحارف الأقصى يرفض الاستيراد كاملاً', async () => {
  const src = syntheticFont(20000 + 1);
  await assert.rejects(() => importFontBuffer(src, 'huge.otf'), (e: Error) => e.message.includes('رُفض الاستيراد كاملاً') && e.message.includes(String(20000)));
});

test('محرف واحد يتجاوز حد النقاط يرفض الخط كاملاً بلا مشروع ناقص', async () => {
  const src = syntheticFont(50, (i, p) => (i === 7 ? boxPath(600, 700, 2000 / 4 + 10) : p));
  await assert.rejects(() => importFontBuffer(src, 'x.otf'), (e: Error) => e.message.includes('رُفض الاستيراد كاملاً') && e.message.includes('g7'));
});

test('محرف بإحداثيات خارج المدى يرفض الخط كاملاً', async () => {
  const src = syntheticFont(20, (i, p) => {
    if (i !== 3) return p;
    const q = new ot.Path(); q.moveTo(-5000, 0); q.lineTo(100, 0); q.lineTo(100, 100); q.close(); return q;
  });
  await assert.rejects(() => importFontBuffer(src, 'x.otf'), (e: Error) => e.message.includes('رُفض الاستيراد كاملاً') && e.message.includes('g3'));
});

/** مستطيل الحبر الدقيق مع تجاهل المسارات ذات النقطة الواحدة (لا ترسم شيئاً، والمحرر يُسقطها عمداً). */
function inkBox(g: OpenType.Glyph, upm: number) {
  const cmds = g.getPath(0, 0, upm).commands;
  const kept: typeof cmds = [];
  let sub: typeof cmds = [];
  const flush = () => {
    const pts = sub.filter((c) => c.type !== 'Z').map((c) => c as { x: number; y: number });
    if (pts.some((c) => c.x !== pts[0].x || c.y !== pts[0].y)) kept.push(...sub);
    sub = [];
  };
  for (const c of cmds) { if (c.type === 'M') flush(); sub.push(c); }
  flush();
  if (!kept.length) return null;
  // حدود دقيقة بأخذ عينات من المنحنيات (حدود opentype.js تقريبية للمنحنيات)
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (x: number, y: number) => { box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y); };
  let cx = 0, cy = 0;
  for (const c of kept) {
    if (c.type === 'M' || c.type === 'L') { cx = c.x; cy = c.y; add(cx, cy); }
    else if (c.type === 'Q') {
      for (let i = 1; i <= 32; i++) { const t = i / 32, u = 1 - t; add(u * u * cx + 2 * u * t * c.x1 + t * t * c.x, u * u * cy + 2 * u * t * c.y1 + t * t * c.y); }
      cx = c.x; cy = c.y;
    } else if (c.type === 'C') {
      for (let i = 1; i <= 32; i++) { const t = i / 32, u = 1 - t; add(u ** 3 * cx + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t ** 3 * c.x, u ** 3 * cy + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t ** 3 * c.y); }
      cx = c.x; cy = c.y;
    }
  }
  return box;
}

const DEJAVU = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';
test('DejaVu Sans الحقيقي: كل المحارف، نفس خريطة الرموز والعروض والترتيب بعد التصدير', { skip: !existsSync(DEJAVU) && 'DejaVu غير موجود' }, async () => {
  const src = toAB(readFileSync(DEJAVU));
  const a = ot.parse(src);
  const r = await importFontBuffer(src, 'DejaVuSans.ttf');
  const nonEmpty = (f: OpenType.Font) => Array.from({ length: f.glyphs.length - 1 }, (_, i) => f.glyphs.get(i + 1)).filter((g) => g.path.commands.length > 0 || g.unicode).length;
  assert.ok(r.imported >= a.glyphs.length - 1 - 0, `استُورد ${r.imported} من ${a.glyphs.length - 1}`);
  assert.ok(nonEmpty(a) > 6000);
  const out = ot.parse(toAB((await buildFontBuffer(r.project)) as unknown as Buffer));
  assert.equal(out.glyphs.length, a.glyphs.length, 'عدد الخانات');
  for (let i = 0; i < a.glyphs.length; i++) {
    const ga = a.glyphs.get(i), gb = out.glyphs.get(i);
    assert.equal(gb.unicode || 0, ga.unicode || 0, `رمز الخانة ${i} (${ga.name})`);
    assert.equal(gb.advanceWidth, ga.advanceWidth, `عرض الخانة ${i}`);
    const ba = inkBox(ga, a.unitsPerEm), bb = inkBox(gb, out.unitsPerEm);
    assert.equal(!!ba, !!bb, `وجود رسم الخانة ${i} (${ga.name})`);
    if (ba && bb) {
      const d = Math.max(...ba.map((v, k) => Math.abs(v - bb[k])));
      assert.ok(d <= 1.5, `رسم الخانة ${i} (${ga.name}) انحرف ${d.toFixed(2)} وحدة`);
    }
  }
});
