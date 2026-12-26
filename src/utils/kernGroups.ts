import { type Glyph, type KernPair } from '../types/font';

/*
  تقارب المتشابهات: حروف تشترك في الهيكل (ر ز، ا أ إ آ…) تأخذ قيمة الزوج نفسها.
  تُحفظ علامة على الزوج وتُفرَد الأزواج عند المعاينة والتصدير، فيرثها ما يُرسم لاحقاً.
*/

const ANY = ['اأإآ', 'دذ', 'رز', 'وؤ', 'بتث', 'جحخ', 'سش', 'صض', 'طظ', 'عغ']; // i18n-keep
/** أشكال البداية والوسط: السن نفسه، والفاء كالقاف. */
const JOINED = ['بتثنيئ', 'فق']; // i18n-keep
const ENDING = ['يئى']; // i18n-keep

export type KernGlyph = Pick<Glyph, 'name' | 'char' | 'form'>;

const FORM = { initial: 'init', medial: 'medi', final: 'fina', isolated: 'isol' } as const;

/*
  حرف المحرف وشكله. يُقرأ من رمزه لا من اسمه، فأسماء الخطوط المستوردة (u0631، uni0632.fina…)
  لا تطابق أسماءنا. البدائل ذات اللواحق الأخرى (.alt) خارج التقارب.
*/
function letterOf(g: KernGlyph): { letter: string; form: string } | null {
  const [, stem, suffix] = /^(.*?)(?:\.(isol|init|medi|fina))?$/.exec(g.name)!;
  if (stem.includes('.')) return null;
  const hex = /^(?:u|uni)(06[0-9A-Fa-f]{2})$/.exec(stem);
  const letter = /^[\u0600-\u06FF]$/.test(g.char) ? g.char : hex ? String.fromCodePoint(parseInt(hex[1], 16)) : '';
  return letter ? { letter, form: suffix ?? FORM[g.form] } : null;
}

function groupOf({ letter, form }: { letter: string; form: string }): string {
  const own = form === 'init' || form === 'medi' ? JOINED : ENDING;
  return [...own, ...ANY].find((group) => group.includes(letter)) ?? '';
}

/** الحروف المشابهة لحرف المحرف بالشكل نفسه (دونه). */
export function similarLetters(g: KernGlyph): string[] {
  const k = letterOf(g);
  return k ? [...groupOf(k)].filter((c) => c !== k.letter) : [];
}

/** أسماء المحارف الموجودة المشابهة لـ name بالشكل نفسه (تشمله هو أولاً). */
function similarNames(name: string, glyphs: readonly KernGlyph[]): string[] {
  const self = glyphs.find((g) => g.name === name);
  const k = self && letterOf(self);
  if (!k) return [name];
  const group = groupOf(k);
  const others = glyphs.filter((g) => {
    const o = letterOf(g);
    return g.name !== name && !!o && o.form === k.form && o.letter !== k.letter && group.includes(o.letter);
  });
  return [name, ...others.map((g) => g.name)];
}

/** الأزواج الفعلية على المحارف الموجودة. الزوج المضبوط صراحة يغلب الموروث من المتشابهات. */
export function expandKerning(pairs: KernPair[], glyphs: readonly KernGlyph[]): KernPair[] {
  if (!pairs.some((p) => p.similarLeft || p.similarRight)) return pairs;
  const out = new Map(pairs.map((p) => [`${p.left} ${p.right}`, p]));
  for (const p of pairs) {
    const lefts = p.similarLeft ? similarNames(p.left, glyphs) : [p.left];
    const rights = p.similarRight ? similarNames(p.right, glyphs) : [p.right];
    for (const left of lefts)
      for (const right of rights) {
        const key = `${left} ${right}`;
        if (!out.has(key)) out.set(key, { id: `${p.id}:${key}`, left, right, value: p.value });
      }
  }
  return [...out.values()];
}
