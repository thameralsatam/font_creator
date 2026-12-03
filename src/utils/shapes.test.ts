import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { type Contour } from '../types/font';
import { buildFontBuffer } from './fontBuild';
import { SKIP_PY, writeTemp } from './fontCompare';
import { createGlyph, createProject } from './fontLogic';
import { flattenContour, isCounterClockwise, signedArea, wrongDirectionCount } from './pathEdit';
import { getContourBounds } from './pathGeometry';
import { addShape, buildShape, MIN_SHAPE_SIZE, shapeBox } from './shapes';

const opts = { skip: SKIP_PY };

test('shapeBox: يُطبِّع اتجاه السحب في كل الأرباع', () => {
  const want = { x0: 10, y0: 20, x1: 110, y1: 70 };
  assert.deepEqual(shapeBox({ x: 10, y: 20 }, { x: 110, y: 70 }), want);
  assert.deepEqual(shapeBox({ x: 110, y: 70 }, { x: 10, y: 20 }), want);
  assert.deepEqual(shapeBox({ x: 10, y: 70 }, { x: 110, y: 20 }), want);
  assert.deepEqual(shapeBox({ x: 110, y: 20 }, { x: 10, y: 70 }), want);
});

test('shapeBox مع Shift: ضلعان متساويان بطول الأكبر، والاتجاه نحو المؤشر', () => {
  assert.deepEqual(shapeBox({ x: 0, y: 0 }, { x: 100, y: 40 }, true), { x0: 0, y0: 0, x1: 100, y1: 100 });
  assert.deepEqual(shapeBox({ x: 0, y: 0 }, { x: -30, y: 90 }, true), { x0: -90, y0: 0, x1: 0, y1: 90 });
  assert.deepEqual(shapeBox({ x: 50, y: 50 }, { x: 20, y: 10 }, true), { x0: 10, y0: 10, x1: 50, y1: 50 });
});

test('shapeBox: الإحداثيات أعداد صحيحة', () => {
  const b = shapeBox({ x: 0.4, y: 0.6 }, { x: 100.4, y: 50.5 });
  for (const v of Object.values(b)) assert.ok(Number.isInteger(v));
});

test('نقرة بلا سحب أو ضلع أقل من الحد: لا شكل', () => {
  assert.equal(buildShape('rect', { x0: 5, y0: 5, x1: 5, y1: 5 }), null);
  assert.equal(buildShape('ellipse', { x0: 0, y0: 0, x1: 100, y1: MIN_SHAPE_SIZE - 1 }), null);
  assert.ok(buildShape('rect', { x0: 0, y0: 0, x1: MIN_SHAPE_SIZE, y1: MIN_SHAPE_SIZE }));
});

test('المستطيل: 4 زوايا بلا مقابض، مغلق، مساحته صحيحة، اتجاهه خارجي', () => {
  const c = buildShape('rect', { x0: 10, y0: 20, x1: 210, y1: 120 })!;
  assert.equal(c.closed, true);
  assert.equal(c.nodes.length, 4);
  assert.ok(c.nodes.every((n) => n.kind === 'corner' && n.handleIn === null && n.handleOut === null));
  assert.equal(signedArea(c), 200 * 100);
  assert.ok(isCounterClockwise(c));
  assert.deepEqual(getContourBounds(c), { xMin: 10, yMin: 20, xMax: 210, yMax: 120 });
});

test('البيضوي: 4 نقاط بمقابض نسبية صحيحة، حدوده هي المربع، ومساحته πab', () => {
  const box = { x0: -100, y0: 0, x1: 300, y1: 200 };
  const c = buildShape('ellipse', box)!;
  assert.equal(c.nodes.length, 4);
  assert.ok(c.nodes.every((n) => n.kind === 'mirror' && n.handleIn && n.handleOut));
  const b = getContourBounds(c)!;
  assert.ok(Math.abs(b.xMin - -100) < 1.5 && Math.abs(b.xMax - 300) < 1.5 && Math.abs(b.yMin - 0) < 1.5 && Math.abs(b.yMax - 200) < 1.5, JSON.stringify(b));
  assert.ok(isCounterClockwise(c));
  const area = signedArea(c);
  const expected = Math.PI * 200 * 100;
  assert.ok(Math.abs(area - expected) / expected < 0.003, `${area} مقابل ${expected}`);
  // المقابض أعداد صحيحة ونسبية: مقبض النقطة اليمنى رأسي
  const right = c.nodes[0];
  assert.equal(right.handleOut!.x, 0);
  assert.ok(Number.isInteger(right.handleOut!.y) && right.handleOut!.y > 0);
});

test('الدائرة (مربع): كل نقاط المحيط على نصف القطر بدقة 0.1%', () => {
  const c = buildShape('ellipse', shapeBox({ x: 0, y: 0 }, { x: 400, y: 400 }, true))!;
  for (const p of flattenContour(c, 32)) {
    const r = Math.hypot(p.x - 200, p.y - 200);
    assert.ok(Math.abs(r - 200) / 200 < 0.002, `نصف القطر ${r}`);
  }
});

test('أبعاد فردية: النقاط والمقابض كلها أعداد صحيحة', () => {
  const c = buildShape('ellipse', { x0: 0, y0: 0, x1: 101, y1: 55 })!;
  for (const n of c.nodes) {
    for (const v of [n.x, n.y, n.handleIn!.x, n.handleIn!.y, n.handleOut!.x, n.handleOut!.y]) assert.ok(Number.isInteger(v));
  }
});

test('addShape: خارج الموجود يبقى خارجياً، وداخل مسار يصير ثقباً، والمسارات الأخرى لا تُمس', () => {
  const outer = buildShape('rect', { x0: 0, y0: 0, x1: 400, y1: 400 })!;
  const outside = addShape([outer], buildShape('rect', { x0: 500, y0: 0, x1: 600, y1: 100 })!);
  assert.ok(isCounterClockwise(outside.shape));
  assert.equal(wrongDirectionCount(outside.contours), 0);
  const hole = addShape([outer], buildShape('ellipse', { x0: 100, y0: 100, x1: 300, y1: 300 })!);
  assert.ok(!isCounterClockwise(hole.shape), 'داخل مسار: ثقب باتجاه معاكس');
  assert.equal(hole.contours[0], outer, 'المسار القديم هو نفسه (لم يُمس)');
  assert.equal(hole.contours.length, 2);
});

test('addShape: مسار موجود باتجاه معكوس عمداً لا يُغيَّر', () => {
  const reversed: Contour = buildShape('rect', { x0: 0, y0: 0, x1: 100, y1: 100 })!;
  const flipped = { ...reversed, nodes: [...reversed.nodes].reverse() };
  assert.ok(!isCounterClockwise(flipped));
  const r = addShape([flipped], buildShape('rect', { x0: 300, y0: 0, x1: 400, y1: 100 })!);
  assert.equal(r.contours[0], flipped);
});

const AREA = `
import sys, json
from fontTools.ttLib import TTFont
from fontTools.pens.areaPen import AreaPen
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.recordingPen import DecomposingRecordingPen
f = TTFont(sys.argv[1])
gs = f.getGlyphSet()
out = {}
for name in sys.argv[2:]:
    a = AreaPen(gs); gs[name].draw(a)
    b = BoundsPen(gs); gs[name].draw(b)
    out[name] = {'area': a.value, 'bounds': b.bounds}
print(json.dumps(out))
`;

test('بعد التصدير: حدود ومساحة المستطيل والبيضوي في الخط تطابق ما رُسم (fontTools)', opts, async () => {
  const p = createProject('Shapes', 'Tester', '');
  const mk = (name: string, cp: number, c: Contour) => {
    const g = createGlyph({ char: String.fromCodePoint(cp), name, unicode: `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`, category: 'letter', form: 'isolated', advanceWidth: 600 });
    g.contours = [c];
    return g;
  };
  const rect = buildShape('rect', { x0: 50, y0: 0, x1: 450, y1: 300 })!;
  const ell = buildShape('ellipse', { x0: 50, y0: 0, x1: 450, y1: 300 })!;
  p.glyphs = [mk('A', 0x41, rect), mk('B', 0x42, ell)];
  const file = writeTemp(await buildFontBuffer(p), 'shapes.ttf');
  const r = spawnSync('python3', ['-I', '-c', AREA, file, 'A', 'B'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  const got = JSON.parse(r.stdout) as Record<string, { area: number; bounds: number[] }>;
  assert.deepEqual(got.A.bounds, [50, 0, 450, 300]);
  assert.equal(Math.abs(got.A.area), 400 * 300);
  const eb = got.B.bounds;
  assert.ok(Math.abs(eb[0] - 50) <= 2 && Math.abs(eb[1]) <= 2 && Math.abs(eb[2] - 450) <= 2 && Math.abs(eb[3] - 300) <= 2, JSON.stringify(eb));
  const expected = Math.PI * 200 * 150;
  assert.ok(Math.abs(Math.abs(got.B.area) - expected) / expected < 0.01, `${got.B.area} مقابل ${expected}`);
  assert.ok(got.A.area * got.B.area > 0, 'اتجاه الشكلين واحد في الخط');
});

const deepFreeze = <T>(o: T): T => {
  if (o && typeof o === 'object') {
    Object.values(o as object).forEach(deepFreeze);
    Object.freeze(o);
  }
  return o;
};

test('addShape لا يغيّر بيانات أي مسار قديم، حتى لو اتجاهه خطأ (مقارنة المحتوى لا المرجع فقط)', () => {
  const rectPath = (x0: number, y0: number, x1: number, y1: number) => buildShape('rect', { x0, y0, x1, y1 })!;
  const rev = (c: Contour): Contour => ({ ...c, nodes: [...c.nodes].reverse() });
  // خارجي باتجاه معكوس، وثقب داخله باتجاه معكوس (أي خارجي الشكل)، ومسار منفصل صحيح
  const wrongOuter = rev(rectPath(0, 0, 600, 600));
  const wrongInner = rectPath(100, 100, 200, 200); // ثقب يلزمه اتجاه عقارب الساعة؛ هذا عكس عقاربها = خطأ
  const fine = rectPath(800, 0, 900, 100);
  const old = [wrongOuter, wrongInner, fine];
  assert.ok(wrongDirectionCount(old) > 0, 'شرط الاختبار: في القديم مسارات اتجاهها خطأ');
  const before = structuredClone(old);
  deepFreeze(old); // أي تعديل في المكان يرمي خطأ

  const shapes = [
    buildShape('rect', { x0: 250, y0: 250, x1: 350, y1: 350 })!, // داخل المسار الخطأ
    buildShape('ellipse', { x0: 120, y0: 120, x1: 180, y1: 180 })!, // داخل الثقب الخطأ (عمق 2)
    buildShape('ellipse', { x0: 1000, y0: 0, x1: 1100, y1: 100 })!, // خارج الكل
  ];
  for (const s of shapes) {
    const r = addShape(old, s);
    assert.deepEqual(r.contours.slice(0, old.length), before, 'المسارات القديمة مطابقة لما كانت عليه (محتوى، لا مرجع)');
    assert.equal(r.contours.length, old.length + 1);
    assert.equal(r.contours[r.contours.length - 1], r.shape);
  }
  assert.deepEqual(old, before, 'المصفوفة المدخلة نفسها لم تتغير');
});
