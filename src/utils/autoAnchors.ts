import type { AnchorPoint, FontProject, Glyph } from '../types/font';
import { defaultAnchorPos } from './anchorDefaults';
import { flattenForExport, inheritedAnchors, isBelowMark } from './composites';
import { getGlyphBounds } from './pathGeometry';
import { uid } from './fontLogic';

const ARABIC = /[\u0600-\u06FF]/;

/*
  نقاط التشكيل الناقصة دفعةً واحدة: «فوق» و«تحت» لكل حرف عربي ورابطة لها رسم، ولكل علامة نقطة تعلّقها
  ونقطة تراكبها. النقطة الموضوعة لا تتغير، إلا الموروثة التي يعلو رسمُ الحرف المركّب (نقاطه أو همزته) عليها.
*/
export function addMarkAnchors(project: FontProject): { glyphs: Glyph[]; added: number } {
  const flat = new Map(flattenForExport(project).glyphs.map((g) => [g.id, g]));
  let added = 0;
  const glyphs = project.glyphs.map((g) => {
    const full = flat.get(g.id);
    const ink = full && getGlyphBounds(full);
    if (!full || !ink) return g;
    const isMark = g.category === 'diacritic';
    const arabic = ARABIC.test(g.char) || g.category === 'ligature';
    if (!isMark && !(arabic && (g.category === 'letter' || g.category === 'ligature'))) return g;
    const find = (name: string) => full.anchors.find((a) => a.name === name);
    const names = isMark ? (isBelowMark(g) ? ['bottom', 'markBottom'] : ['top', 'markTop']) : ['top', 'bottom'];
    const fresh: AnchorPoint[] = [];
    for (const name of names) {
      const has = find(name);
      // الموروثة (ليست من نقاط المحرف نفسه) تُستبدل إن دخلت في رسمه
      const buried = !isMark && has && !g.anchors.some((a) => a.name === name) && (name === 'top' ? has.y < ink.yMax : has.y > ink.yMin);
      if (has && !buried) continue;
      const [x, y] = defaultAnchorPos(name, isMark, full.advanceWidth, project.metrics, ink);
      fresh.push({ id: uid('anc'), name, x, y });
    }
    added += fresh.length;
    return fresh.length ? { ...g, anchors: [...g.anchors, ...fresh] } : g;
  });
  return { glyphs, added };
}

/** نقاط «فوق/تحت» لمركّب غطّى رسمُه المضافُ (نقطة أو همزة) الموروثةَ؛ تُضاف له وحده. */
export function uncoverAnchors(project: FontProject, glyph: Glyph): AnchorPoint[] {
  const next = addMarkAnchors({ ...project, glyphs: project.glyphs.map((g) => (g.id === glyph.id ? glyph : g)) }).glyphs.find((g) => g.id === glyph.id);
  const inherited = new Set(inheritedAnchors(project, glyph).map((a) => a.name));
  return next?.anchors.filter((a) => inherited.has(a.name) && !glyph.anchors.some((own) => own.name === a.name)) ?? [];
}
