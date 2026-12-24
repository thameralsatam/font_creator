import React from 'react';
import { type FontProject, type Glyph } from '../../types/font';
import { glyphFillPath } from '../../utils/pathGeometry';
import { shapeLine } from '../../utils/shapeLine';

/** الحرف بين جيرانه كما يُكتب: الأشكال المتصلة ثلاثاً، والمنفصل مكرراً. */
export const GlyphPreview: React.FC<{ project: FontProject; glyphs: Glyph[]; glyph: Glyph }> = ({ project, glyphs, glyph }) => {
  const c = glyph.char;
  if (!c) return null;
  const line = shapeLine(glyph.form === 'isolated' ? `${c} ${c}` : `${c}${c}${c}`, glyphs, project.kerning);
  const { ascender, descender } = project.metrics;
  if (line.items.length === 0 || line.width <= 0) return null;
  return (
    <svg data-testid="glyph-preview" viewBox={`0 ${-ascender} ${line.width} ${ascender - descender}`} className="h-14 w-full shrink-0 lg:h-24" aria-hidden>
      {line.items.map((it) => (
        <path key={it.order} d={glyphFillPath(it.glyph.contours)} transform={`translate(${it.x},0) scale(1,-1)`} className="fill-ink" />
      ))}
    </svg>
  );
};
