import type { FontMetrics, FontProject } from '../types/font';

/* تغيير حجم المربع يكبّر الرسم معه: المسارات والعروض والنقاط والمكوّنات والمسافات والمقاييس غير المعدّلة. */
export function scaleUpm(project: FontProject, typed: FontMetrics): Pick<FontProject, 'metrics' | 'glyphs' | 'kerning'> {
  const k = typed.upm / project.metrics.upm;
  const s = (v: number) => Math.round(v * k);
  const metrics = { ...typed };
  for (const key of ['ascender', 'capHeight', 'xHeight', 'descender'] as const) if (typed[key] === project.metrics[key]) metrics[key] = s(typed[key]);
  const point = <T extends { x: number; y: number }>(p: T): T => ({ ...p, x: s(p.x), y: s(p.y) });
  return {
    metrics,
    kerning: project.kerning?.map((p) => ({ ...p, value: s(p.value) })),
    glyphs: project.glyphs.map((g) => ({
      ...g,
      advanceWidth: s(g.advanceWidth),
      anchors: g.anchors.map(point),
      contours: g.contours.map((c) => ({
        ...c,
        nodes: c.nodes.map((n) => ({ ...point(n), ...(n.handleIn ? { handleIn: point(n.handleIn) } : {}), ...(n.handleOut ? { handleOut: point(n.handleOut) } : {}) })),
      })),
      ...(g.components ? { components: g.components.map((c) => ({ ...c, dx: s(c.dx), dy: s(c.dy) })) } : {}),
    })),
  };
}
