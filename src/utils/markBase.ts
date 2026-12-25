import { type FontMetrics, type Glyph } from '../types/font';
import { defaultAnchorPos } from './anchorDefaults';
import { boundsOf } from './pathEdit';

const BELOW = new Set(['U+064D', 'U+0650', 'U+0655', 'U+065C']);
const PREFERRED = ['dal.isol', 'seen.isol', 'beh.isol', 'meem.isol'];

export interface Under {
  glyph: Glyph;
  dx: number;
  dy: number;
}

/**
 * حرف باهت يُرسم التشكيل فوقه أو تحته. يوضع بحيث تلتقي نقطتا الارتكاز كما سيظهر في الخط؛
 * وبلا ارتكاز للعلامة يبقى على سطر الأساس تحت وسط رسمها.
 */
export function markBase(mark: Glyph, glyphs: Glyph[], metrics: FontMetrics): Under | null {
  if (mark.category !== 'diacritic') return null;
  const letters = glyphs.filter((g) => g.category === 'letter' && g.contours.length > 0);
  const base = PREFERRED.map((n) => letters.find((g) => g.name === n)).find(Boolean) ?? letters[0];
  if (!base) return null;
  const side = mark.anchors.some((a) => a.name === 'bottom') || BELOW.has(mark.unicode.toUpperCase()) ? 'bottom' : 'top';
  const own = mark.anchors.find((a) => a.name === side);
  const anchor = base.anchors.find((a) => a.name === side);
  const [x, y] = anchor ? [anchor.x, anchor.y] : defaultAnchorPos(side, false, base.advanceWidth, metrics, boundsOf(base.contours));
  return { glyph: base, dx: (own ? own.x : mark.advanceWidth / 2) - x, dy: own ? own.y - y : 0 };
}
