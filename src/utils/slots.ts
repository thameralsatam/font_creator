import { type Glyph, type GlyphForm, type NewGlyphData } from '../types/font';
import { PRESETS } from './presets';

/*
  خانات شبكة الحروف: لكل خانة محرف معروف مسبقاً (اسمه ورمزه وتصنيفه).
  الخانة الفارغة تُنشئ محرفها عند أول فتح، والمحرف الموجود يُطابَق برمزه ثم باسمه.
*/

export type SectionId = 'arabic' | 'latin' | 'digits' | 'symbols';

export interface Slot {
  data: NewGlyphData;
  glyph?: Glyph;
  /** أشكال الحرف العربي المتصل، وأولها المنفصل. */
  forms?: Array<{ form: GlyphForm; data: NewGlyphData; glyph?: Glyph }>;
}

const preset = (id: string) => PRESETS.find((p) => p.id === id)!.items;
const latin = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'].map<NewGlyphData>((c) => ({
  char: c,
  name: c,
  unicode: `U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`,
  category: 'letter',
}));

const ITEMS: Record<SectionId, NewGlyphData[]> = {
  // «لا» المتصلة تبويب داخل خانة «لا»، لا خانة مستقلة
  arabic: [...preset('letters'), ...preset('ligatures').filter((i) => !i.name.endsWith('.fina')), ...preset('marks')],
  latin,
  digits: [...preset('arabicDigits'), ...preset('latinDigits')],
  symbols: preset('punct'),
};

const stem = (name: string) => name.replace(/\.isol$/, '');
const FORM_ITEMS = new Map(preset('forms').map((i) => [i.name, i]));
const LIGATURE_FINALS = new Map(preset('ligatures').filter((i) => i.name.endsWith('.fina')).map((i) => [i.name, i]));

function indexGlyphs(glyphs: Glyph[]) {
  const byCode = new Map<string, Glyph>();
  const byName = new Map<string, Glyph>();
  for (const g of glyphs) {
    for (const code of [g.unicode, ...(g.alsoUnicode ?? [])]) {
      const key = code?.toUpperCase();
      if (key && !byCode.has(key)) byCode.set(key, g);
    }
    if (!byName.has(g.name)) byName.set(g.name, g);
  }
  return (data: NewGlyphData, ...names: string[]): Glyph | undefined => {
    const coded = data.unicode ? byCode.get(data.unicode.toUpperCase()) : undefined;
    if (coded) return coded;
    for (const n of [data.name, ...names]) if (byName.has(n)) return byName.get(n);
    return undefined;
  };
}

/** أقسام الشبكة، ومعها المحارف التي لا خانة لها (others). */
export function buildSections(glyphs: Glyph[]): { sections: Record<SectionId, Slot[]>; others: Slot[] } {
  const find = indexGlyphs(glyphs);
  const used = new Set<string>();
  const take = (g?: Glyph) => {
    if (g) used.add(g.id);
    return g;
  };
  const slot = (data: NewGlyphData): Slot => {
    const glyph = take(find(data, stem(data.name)));
    const base = stem(data.name);
    // الشكل الجديد يتبع اسم المحرف الأساسي الموجود، لأن ميزات الاتصال تُبنى من الاسم
    const root = glyph ? stem(glyph.name) : base;
    const forms = (['init', 'medi', 'fina'] as const).flatMap((suffix) => {
      const item = data.name.endsWith('.isol') ? FORM_ITEMS.get(`${base}.${suffix}`) : LIGATURE_FINALS.get(`${base}.${suffix}`);
      if (!item) return [];
      const named = { ...item, name: `${root}.${suffix}` };
      return [{ form: item.form!, data: named, glyph: take(find(named, item.name)) }];
    });
    return { data, glyph, ...(forms.length ? { forms: [{ form: 'isolated' as GlyphForm, data, glyph }, ...forms] } : {}) };
  };
  const sections = {
    arabic: ITEMS.arabic.map(slot),
    latin: ITEMS.latin.map(slot),
    digits: ITEMS.digits.map(slot),
    symbols: ITEMS.symbols.map(slot),
  };
  const others = glyphs.filter((g) => !used.has(g.id)).map((g) => ({ data: g, glyph: g }));
  return { sections, others };
}
