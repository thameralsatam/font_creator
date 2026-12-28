import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import * as OpenType from 'opentype.js';
import { buildFontBuffer, buildUnicodeCmap, importFontBuffer } from './fontBuild';
import { createGlyph, createProject } from './fontLogic';
import { injectTables, readRawTable, featureTags } from './gpos';
import { containmentDepth, fixDirections, reverseContour, signedArea } from './pathEdit';
import type { Contour } from '../types/font';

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

/** منشئ SFNT سريع للخطوط الضخمة (>20000 محرف) يتجاوز بطء opentype.js عند توليد عينات الاختبار. */
function fastSyntheticTtf(n: number): ArrayBuffer {
  const total = n + 1;
  const glyphs: Array<{ unicode?: number }> = [{}];
  for (let i = 0; i < n; i++) {
    glyphs.push({ unicode: i < 0x600 ? 0x100 + i : 0x20000 + i });
  }
  const cmap = buildUnicodeCmap(glyphs);

  const head = new Uint8Array(54);
  const hdv = new DataView(head.buffer);
  hdv.setUint32(0, 0x00010000);
  hdv.setUint32(4, 0x00010000);
  hdv.setUint32(12, 0x5f0f3cf5);
  hdv.setUint16(16, 3);
  hdv.setUint16(18, 1000);
  hdv.setInt16(36, 0);
  hdv.setInt16(38, 0);
  hdv.setInt16(40, 500);
  hdv.setInt16(42, 600);
  hdv.setUint16(46, 8);
  hdv.setUint16(50, 1); // long loca

  const hhea = new Uint8Array(36);
  const hhdv = new DataView(hhea.buffer);
  hhdv.setUint32(0, 0x00010000);
  hhdv.setInt16(4, 800);
  hhdv.setInt16(6, -200);
  hhdv.setUint16(10, 500);
  hhdv.setUint16(34, total);

  const maxp = new Uint8Array(32);
  const mdv = new DataView(maxp.buffer);
  mdv.setUint32(0, 0x00010000);
  mdv.setUint16(4, total);

  const os2 = new Uint8Array(86);
  const odv = new DataView(os2.buffer);
  odv.setUint16(0, 1);
  odv.setInt16(2, 500);
  odv.setUint16(4, 400);
  odv.setUint16(6, 5);
  odv.setUint16(62, 0x100);
  odv.setUint16(64, 0xffff);
  odv.setInt16(68, 800);
  odv.setInt16(70, -200);
  odv.setUint16(74, 800);
  odv.setUint16(76, 200);

  const hmtx = new Uint8Array(4 * total);
  const mtdv = new DataView(hmtx.buffer);
  for (let i = 0; i < total; i++) mtdv.setUint16(i * 4, 500);

  const loca = new Uint8Array(4 * (total + 1));
  const glyf = new Uint8Array(4);

  // name table: platform=3, encoding=1, lang=0x409, nameID 1 ("Huge") & 2 ("Regular")
  const strBytes = [0, 72, 0, 117, 0, 103, 0, 101, 0, 82, 0, 101, 0, 103, 0, 117, 0, 108, 0, 97, 0, 114];
  const name = new Uint8Array(6 + 2 * 12 + strBytes.length);
  const ndv = new DataView(name.buffer);
  ndv.setUint16(2, 2);
  ndv.setUint16(4, 6 + 24);
  const recs: Array<[number, number, number]> = [[1, 8, 0], [2, 14, 8]];
  recs.forEach(([id, len, off], idx) => {
    const r = 6 + idx * 12;
    ndv.setUint16(r, 3);
    ndv.setUint16(r + 2, 1);
    ndv.setUint16(r + 4, 0x409);
    ndv.setUint16(r + 6, id);
    ndv.setUint16(r + 8, len);
    ndv.setUint16(r + 10, off);
  });
  name.set(strBytes, 6 + 24);

  const post = new Uint8Array(32);
  new DataView(post.buffer).setUint32(0, 0x00030000);

  const base = new Uint8Array(12);
  new DataView(base.buffer).setUint32(0, 0x00010000);
  return injectTables(base.buffer, {
    head,
    hhea,
    maxp,
    'OS/2': os2,
    hmtx,
    loca,
    glyf,
    cmap,
    name,
    post,
  });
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

test('تجاوز عدد المحارف الأقصى يرفض الاستيراد كاملاً بسرعة', async () => {
  const t0 = performance.now();
  const src = fastSyntheticTtf(20000 + 1);
  const genMs = performance.now() - t0;
  assert.ok(genMs < 2000, `توليد الخط الاصطناعي استغرق وقتاً طويلاً: ${genMs.toFixed(0)} ms`);
  const parsed = ot.parse(src);
  assert.equal(parsed.glyphs.length, 20002);
  await assert.rejects(() => importFontBuffer(src, 'huge.ttf'), (e: Error) => e.message.includes('رُفض الاستيراد كاملاً') && e.message.includes(String(20000)));
});

test('محرف واحد يتجاوز حد النقاط يرفض الخط كاملاً بلا مشروع ناقص', async () => {
  const src = syntheticFont(50, (i, p) => (i === 7 ? boxPath(600, 700, 20000 / 4 + 10) : p));
  await assert.rejects(() => importFontBuffer(src, 'x.otf'), (e: Error) => e.message.includes('رُفض الاستيراد كاملاً') && e.message.includes('g7'));
});

test('محرف بإحداثيات خارج المدى يرفض الخط كاملاً', async () => {
  const src = syntheticFont(20, (i, p) => {
    if (i !== 3) return p;
    const q = new ot.Path(); q.moveTo(-20000, 0); q.lineTo(100, 0); q.lineTo(100, 100); q.close(); return q;
  });
  await assert.rejects(() => importFontBuffer(src, 'x.otf'), (e: Error) => e.message.includes('رُفض الاستيراد كاملاً') && e.message.includes('g3'));
});

test('buildUnicodeCmap: Format 4 وFormat 12 والنطاقات المتصلة والرموز خارج BMP وتجاوز سعة Format 4', () => {
  // سجلات الجدول: [المنصة، الترميز، الإزاحة]. منصة Unicode (0,3) و(0,4) تشير إلى الجدولين نفسهما مع Windows
  const recs = (u: Uint8Array) => {
    const d = new DataView(u.buffer);
    return Array.from({ length: d.getUint16(2) }, (_, k) => ({ id: `${d.getUint16(4 + 8 * k)},${d.getUint16(6 + 8 * k)}`, off: d.getUint32(8 + 8 * k) }));
  };
  const at = (u: Uint8Array, id: string) => recs(u).find((r) => r.id === id)!.off;

  // 1) خالٍ من الرموز: يخرج جدول Format 4 صالحاً بمقطع النهاية فقط
  const emptyCmap = buildUnicodeCmap([{ unicode: 0 }]);
  const edv = new DataView(emptyCmap.buffer);
  assert.deepEqual(recs(emptyCmap).map((r) => r.id), ['0,3', '3,1']);
  assert.equal(at(emptyCmap, '0,3'), at(emptyCmap, '3,1'), 'السجلان يشيران إلى الجدول نفسه');
  assert.equal(edv.getUint16(at(emptyCmap, '3,1')), 4);
  assert.equal(edv.getUint16(at(emptyCmap, '3,1') + 6), 2); // segCountX2 = 2

  // 2) نطاق متصل في BMP + فجوة + رمز مكرر + خارج BMP
  const mixed = buildUnicodeCmap([
    { unicode: 0 },
    { unicode: 0x0041 }, // gid 1 -> run A..C
    { unicode: 0x0042 }, // gid 2
    { unicode: 0x0043 }, // gid 3
    { unicode: 0x0628 }, // gid 4 (باء)
    { unicode: 0x0628 }, // gid 5 (مكرر، آخر محرف يكسب بلا تداخل)
    { unicode: 0x1f600 }, // gid 6 (خارج BMP)
    { unicode: 0x20000 }, // gid 7
    { unicode: 0x20001 }, // gid 8 (متصل مع 0x20000)
  ]);
  const mdv = new DataView(mixed.buffer);
  assert.deepEqual(recs(mixed).map((r) => r.id), ['0,3', '0,4', '3,1', '3,10']);
  assert.equal(at(mixed, '0,4'), at(mixed, '3,10'));
  const f4Off = at(mixed, '3,1');
  assert.equal(mdv.getUint16(f4Off), 4);
  assert.equal(mdv.getUint16(f4Off + 6), 6); // 2 runs (0x41..0x43, 0x628) + terminator = 3 -> segCountX2 = 6
  const f12Off = at(mixed, '3,10');
  assert.equal(mdv.getUint16(f12Off), 12);
  assert.equal(mdv.getUint32(f12Off + 12), 4); // (0x41..0x43), (0x628), (0x1F600), (0x20000..0x20001)

  // 3) أكثر من 8189 مقطعاً متقطعاً في BMP يتفادى فيض uint16 بالانتقال إلى Format 12 فقط (بلا (0,3))
  const fragmented: Array<{ unicode?: number }> = [{}];
  for (let i = 0; i < 8200; i++) fragmented.push({ unicode: 0x100 + i * 2 });
  const bigCmap = buildUnicodeCmap(fragmented);
  const bdv = new DataView(bigCmap.buffer);
  assert.deepEqual(recs(bigCmap).map((r) => r.id), ['0,4', '3,10']);
  assert.equal(bdv.getUint16(at(bigCmap, '3,10')), 12);
  assert.equal(bdv.getUint32(at(bigCmap, '3,10') + 12), 8200);
});

test('تصدير واستيراد خط يحوي رموز BMP ورموزاً خارج BMP مع GSUB وGPOS وGDEF وترتيب محارف كامل', async () => {
  const nd = (id: string, x: number, y: number) => ({ id, x, y, kind: 'corner' as const, handleIn: null, handleOut: null });
  const box = (k: string): Contour => ({ id: 'c' + k, closed: true, nodes: [nd(k + '1', 50, 0), nd(k + '2', 450, 0), nd(k + '3', 450, 600), nd(k + '4', 50, 600)] });
  const p = createProject('MixedCmap', 'Designer', '');
  const mk = (name: string, cp: number | null, cat: 'letter' | 'symbol' | 'diacritic' = 'letter', w = 500) => {
    const g = createGlyph({
      char: cp !== null ? String.fromCodePoint(cp) : name,
      name,
      unicode: cp !== null ? `U+${cp.toString(16).toUpperCase().padStart(4, '0')}` : '',
      category: cat,
      form: name.endsWith('.init') ? 'initial' : 'isolated',
      advanceWidth: w,
    });
    g.contours = [box(name)];
    return g;
  };
  const beh = mk('beh', 0x0628);
  beh.anchors = [{ id: 'a1', name: 'top', x: 250, y: 650 }];
  const fatha = mk('fatha', 0x064e, 'diacritic', 0);
  fatha.anchors = [{ id: 'a2', name: 'top', x: 100, y: 0 }];
  p.glyphs = [
    mk('space', 0x0020, 'symbol', 250),
    mk('A', 0x0041, 'letter', 600),
    beh,
    fatha,
    mk('beh.init', null, 'letter', 480),
    mk('u1F600', 0x1f600, 'symbol', 700),
    mk('u20000', 0x20000, 'letter', 650),
    mk('u20001', 0x20001, 'letter', 660),
    mk('uFFFE', 0xfffe, 'symbol', 520),
  ];
  p.glyphs[0].contours = [];
  p.kerning = [{ id: 'k1', left: 'A', right: 'u20000', value: -80 }];

  const buf = await buildFontBuffer(p);
  assert.ok(readRawTable(buf, 'GSUB'), 'GSUB present');
  assert.ok(readRawTable(buf, 'GPOS'), 'GPOS present');
  assert.ok(readRawTable(buf, 'GDEF'), 'GDEF present');
  assert.ok(featureTags(readRawTable(buf, 'GSUB')!).includes('init'));
  assert.ok(featureTags(readRawTable(buf, 'GPOS')!).includes('kern'));
  assert.ok(featureTags(readRawTable(buf, 'GPOS')!).includes('mark'));

  const f = ot.parse(buf);
  assert.equal(f.glyphs.length, p.glyphs.length + 1);
  assert.equal((f.tables as unknown as { os2: { usDefaultChar: number; usBreakChar: number } }).os2.usDefaultChar, 32);
  assert.equal((f.tables as unknown as { os2: { usDefaultChar: number; usBreakChar: number } }).os2.usBreakChar, 32);
  assert.equal(f.charToGlyphIndex(String.fromCodePoint(0x1f600)), f.glyphs.get(f.charToGlyphIndex(String.fromCodePoint(0x1f600))).index);
  assert.equal(f.charToGlyph(String.fromCodePoint(0x20000)).advanceWidth, 650);
  assert.equal(f.charToGlyph(String.fromCodePoint(0x20001)).advanceWidth, 660);
  assert.equal(f.charToGlyph(String.fromCodePoint(0xfffe)).advanceWidth, 520);

  const re = await importFontBuffer(buf, 'mixed.otf');
  assert.equal(re.imported, p.glyphs.length);
  const gotCodes = new Set(re.project.glyphs.map((g) => g.unicode).filter(Boolean));
  assert.ok(gotCodes.has('U+1F600'));
  assert.ok(gotCodes.has('U+20000'));
  assert.ok(gotCodes.has('U+20001'));
  assert.ok(gotCodes.has('U+FFFE'));
  assert.equal(re.project.kerning?.[0]?.value, -80);
});

test('fixDirections يطابق منطق containmentDepth بدقة تامة على المسارات المتداخلة والمنحنية', () => {
  const n = (id: string, x: number, y: number, hi: { x: number; y: number } | null = null, ho: { x: number; y: number } | null = null) => ({
    id, x, y, kind: 'corner' as const, handleIn: hi, handleOut: ho,
  });
  const box = (id: string, x1: number, y1: number, x2: number, y2: number, cw = false): Contour => ({
    id,
    closed: true,
    nodes: cw
      ? [n(id + '1', x1, y1), n(id + '4', x1, y2), n(id + '3', x2, y2), n(id + '2', x2, y1)]
      : [n(id + '1', x1, y1), n(id + '2', x2, y1), n(id + '3', x2, y2), n(id + '4', x1, y2)],
  });
  // مستطيلان متداخلان + ثقب متداخل + جزيرة + ملامس خارجي + منحنى مغلق
  const curve: Contour = {
    id: 'cv',
    closed: true,
    nodes: [
      n('cv1', 200, 200, { x: 0, y: -40 }, { x: 40, y: 0 }),
      n('cv2', 400, 200, { x: -40, y: 0 }, { x: 0, y: 40 }),
      n('cv3', 400, 400, { x: 0, y: 40 }, { x: -40, y: 0 }),
      n('cv4', 200, 400, { x: 40, y: 0 }, { x: 0, y: -40 }),
    ],
  };
  const contours: Contour[] = [
    box('outer', 0, 0, 1000, 1000, true),       // خطأ (مع العقارب -> يجب أن ينعكس)
    box('hole', 100, 100, 900, 900, false),     // خطأ (ثقب عكس العقارب -> يجب أن ينعكس)
    curve,                                      // جزيرة داخل الثقب
    box('islandHole', 250, 250, 350, 350, false),
    box('touchOutside', 1000, 0, 1200, 500, true), // ملامس من الخارج
    box('overlapA', 1300, 0, 1500, 200, false),
    box('overlapB', 1400, 100, 1600, 300, true),
    { ...box('open', 10, 10, 50, 50, false), closed: false },
  ];
  const fast = fixDirections(contours);
  const reference = contours.map((c) => {
    if (!c.closed || c.nodes.length < 3) return c;
    const area = signedArea(c);
    if (area === 0) return c;
    const wantCcw = containmentDepth(contours, c) % 2 === 0;
    return (area > 0) === wantCcw ? c : reverseContour(c);
  });
  assert.deepEqual(fast.map((c) => c.nodes), reference.map((c) => c.nodes));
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
test('DejaVu Sans الحقيقي: كل المحارف، نفس خريطة الرموز والعروض والترتيب وجداول التخطيط بعد التصدير', { skip: !existsSync(DEJAVU) && 'DejaVu غير موجود' }, async () => {
  const src = toAB(readFileSync(DEJAVU));
  const a = ot.parse(src);
  const r = await importFontBuffer(src, 'DejaVuSans.ttf');
  const nonEmpty = (f: OpenType.Font) => Array.from({ length: f.glyphs.length - 1 }, (_, i) => f.glyphs.get(i + 1)).filter((g) => g.path.commands.length > 0 || g.unicode).length;
  assert.ok(r.imported >= a.glyphs.length - 1 - 0, `استُورد ${r.imported} من ${a.glyphs.length - 1}`);
  assert.ok(nonEmpty(a) > 6000);
  const outBuf = toAB((await buildFontBuffer(r.project)) as unknown as Buffer);
  const out = ot.parse(outBuf);
  assert.equal(out.glyphs.length, a.glyphs.length, 'عدد الخانات');
  for (const tag of ['GSUB', 'GPOS', 'GDEF'] as const) {
    const orig = readRawTable(src, tag);
    const rebuilt = readRawTable(outBuf, tag);
    if (orig) {
      assert.ok(rebuilt, `جدول ${tag} محفوظ`);
      assert.deepEqual(Array.from(rebuilt!), Array.from(orig), `تطابق بايتات ${tag}`);
    }
  }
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
