import { type Contour, type PathNode } from '../types/font';
import { uid } from './fontLogic';
import { fixDirections, newNode } from './pathEdit';

/*
  الأشكال الجاهزة (مستطيل وبيضوي): دوال نقية تُنتج مساراً عادياً مغلقاً (Contour) بنقاط ومقابض صحيحة،
  فيُحرَّر بكل أدوات المسار الموجودة. لا شيء خاص بالأشكال يُخزَّن في المشروع.
*/

export type ShapeKind = 'rect' | 'ellipse';

export interface ShapeBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** ثابت تقريب ربع الدائرة ببيزيه تكعيبي. */
export const KAPPA = 0.5522847498307936;

/** أصغر ضلع (بوحدات الخط) لشكل يُنشأ؛ ما دونه نقرة عابرة لا شكل. */
export const MIN_SHAPE_SIZE = 2;

/**
 * مربع السحب بين نقطتين، بأعداد صحيحة. مع `square` يصير الضلعان متساويين بطول الأكبر
 * ويبقى الاتجاه نحو المؤشر (مربع أو دائرة).
 */
export function shapeBox(a: { x: number; y: number }, b: { x: number; y: number }, square = false): ShapeBox {
  let dx = Math.round(b.x) - Math.round(a.x);
  let dy = Math.round(b.y) - Math.round(a.y);
  if (square) {
    const s = Math.max(Math.abs(dx), Math.abs(dy));
    dx = (dx < 0 ? -1 : 1) * s;
    dy = (dy < 0 ? -1 : 1) * s;
  }
  const ax = Math.round(a.x);
  const ay = Math.round(a.y);
  return { x0: Math.min(ax, ax + dx), y0: Math.min(ay, ay + dy), x1: Math.max(ax, ax + dx), y1: Math.max(ay, ay + dy) };
}

const node = (x: number, y: number, kind: PathNode['kind'], handleIn: PathNode['handleIn'], handleOut: PathNode['handleOut']): PathNode => ({
  ...newNode(x, y),
  kind,
  handleIn,
  handleOut,
});

/**
 * مسار الشكل: 4 نقاط، باتجاه الشكل الخارجي (عكس عقارب الساعة). المقابض نسبية للنقطة (كبقية المسارات).
 * يعيد null إن كان أي ضلع أقل من الحد الأدنى.
 */
export function buildShape(kind: ShapeKind, box: ShapeBox): Contour | null {
  const { x0, y0, x1, y1 } = box;
  if (x1 - x0 < MIN_SHAPE_SIZE || y1 - y0 < MIN_SHAPE_SIZE) return null;
  if (kind === 'rect') {
    return {
      id: uid('contour'),
      closed: true,
      nodes: [node(x0, y0, 'corner', null, null), node(x1, y0, 'corner', null, null), node(x1, y1, 'corner', null, null), node(x0, y1, 'corner', null, null)],
    };
  }
  const cx = Math.round((x0 + x1) / 2);
  const cy = Math.round((y0 + y1) / 2);
  const kx = Math.round(((x1 - x0) / 2) * KAPPA);
  const ky = Math.round(((y1 - y0) / 2) * KAPPA);
  return {
    id: uid('contour'),
    closed: true,
    nodes: [
      node(x1, cy, 'mirror', { x: 0, y: -ky }, { x: 0, y: ky }), // يمين، صعوداً
      node(cx, y1, 'mirror', { x: kx, y: 0 }, { x: -kx, y: 0 }), // أعلى، يساراً
      node(x0, cy, 'mirror', { x: 0, y: ky }, { x: 0, y: -ky }), // يسار، نزولاً
      node(cx, y0, 'mirror', { x: -kx, y: 0 }, { x: kx, y: 0 }), // أسفل، يميناً
    ],
  };
}

/**
 * يضيف الشكل إلى المسارات. اتجاهه وحده يُضبط بحسب تداخله مع الموجود (داخل مسار = ثقب)،
 * أما المسارات الأخرى فلا تُمس. يعيد المسارات الجديدة ومسار الشكل.
 */
export function addShape(contours: Contour[], shape: Contour): { contours: Contour[]; shape: Contour } {
  const fixed = fixDirections([...contours, shape]);
  const placed = fixed[fixed.length - 1];
  return { contours: [...contours, placed], shape: placed };
}
