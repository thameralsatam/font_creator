import { t } from '../i18n';
import { type FontProject, type Glyph, type NewGlyphData } from '../types/font';
import { isReady } from './glyphLogic';
import { FORM_LABEL } from './labels';
import { PRESETS } from './presets';
import { buildSections, type Slot } from './slots';

/*
  ما ينقص حرفاً مرسوماً كي يعمل في الخط المصدَّر: الأشكال المتصلة تحتاج الحرف المنفصل،
  ولام ألف تحتاج شكلي اللام والألف. تُعرض بأسماء يفهمها المستخدم لا بأسماء المحارف.
*/

const stem = (name: string) => name.replace(/\.isol$/, '');
const CHARS = new Map(
  PRESETS.filter((p) => p.id === 'letters' || p.id === 'ligatures').flatMap((p) => p.items.map((i) => [stem(i.name), i.char] as const))
);

/** «س منفصل» بدل seen.isol. ما لا يُعرف يبقى باسمه. */
export function readableName(name: string): string {
  const [, base, suffix] = /^(.*?)(?:\.(isol|init|medi|fina))?$/.exec(name)!;
  const char = CHARS.get(base) ?? CHARS.get(name.replace(/\.[^.]+$/, ''));
  if (!char) return name;
  if ([...char].length > 1) return suffix === 'fina' ? `${char} ${FORM_LABEL.final}` : char;
  const form = suffix === 'init' ? 'initial' : suffix === 'medi' ? 'medial' : suffix === 'fina' ? 'final' : 'isolated';
  return `${char} ${FORM_LABEL[form]}`;
}

/** سبب نقص الميزة بأسماء مفهومة. */
export function gapText(gap: { message: string; missing?: string[]; base?: string }): string {
  if (gap.missing) return t('ينقص: {list}', { list: gap.missing.map(readableName).join(t('، ')) });
  return gap.base ? t('لا يوجد المحرف الأساسي {base}', { base: readableName(gap.base) }) : gap.message;
}

export interface Need {
  name: string;
  label: string;
  data: NewGlyphData;
  /** محرفه إن كان منشأً ولم يُرسم بعد. */
  glyph?: Glyph;
}

export function needsOf(project: FontProject, glyph: Glyph): Need[] {
  // الخط المستورد بجداوله الأصلية يركّب أشكاله بنفسه
  if (project.source?.useOriginal) return [];
  const byName = new Map<string, { data: NewGlyphData; glyph?: Glyph }>();
  const add = (s: Slot) => {
    for (const f of s.forms ?? [s]) byName.set(stem(f.data.name), f);
  };
  buildSections(project.glyphs).sections.arabic.forEach(add);

  const [, base, suffix] = /^(.*?)(?:\.(isol|init|medi|fina))?$/.exec(glyph.name)!;
  const wanted: string[] = [];
  if (base.startsWith('lam_alef')) {
    const alef = base.replace('lam_', '');
    wanted.push('lam', suffix === 'fina' ? 'lam.medi' : 'lam.init', alef, `${alef}.fina`);
  } else if (suffix && suffix !== 'isol') wanted.push(base);

  return wanted.flatMap((name) => {
    const hit = byName.get(name);
    if (!hit || (hit.glyph && (isReady(hit.glyph) || hit.glyph.components?.length))) return [];
    return [{ name: hit.data.name, label: readableName(hit.data.name), data: hit.data, glyph: hit.glyph }];
  });
}
