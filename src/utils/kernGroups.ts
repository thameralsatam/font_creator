import { type KernPair } from '../types/font';

/*
  تقارب المتشابهات: حروف تشترك في الهيكل (ر ز، ا أ إ آ…) تأخذ قيمة الزوج نفسها.
  تُحفظ علامة على الزوج وتُفرَد الأزواج عند المعاينة والتصدير، فيرثها ما يُرسم لاحقاً.
*/

const ANY = [
  ['alef', 'alefHamzaAbove', 'alefHamzaBelow', 'alefMadda'],
  ['dal', 'thal'],
  ['reh', 'zain'],
  ['waw', 'wawHamza'],
  ['beh', 'teh', 'theh'],
  ['jeem', 'hah', 'khah'],
  ['seen', 'sheen'],
  ['sad', 'dad'],
  ['tah', 'zah'],
  ['ain', 'ghain'],
];
/** أشكال البداية والوسط: السن نفسه، والفاء كالقاف. */
const JOINED = [['beh', 'teh', 'theh', 'noon', 'yeh', 'yehHamza'], ['feh', 'qaf']];
const ENDING = [['yeh', 'yehHamza', 'alefMaksura']];

/** أسماء المحارف المشابهة لـ name بالشكل نفسه (تشمله هو أولاً). */
export function similarNames(name: string): string[] {
  const [, base, suffix = ''] = /^(.*?)(\.(?:isol|init|medi|fina))?$/.exec(name)!;
  const joined = suffix === '.init' || suffix === '.medi';
  const group = [...(joined ? JOINED : ENDING), ...ANY].find((g) => g.includes(base));
  return group ? [name, ...group.filter((b) => b !== base).map((b) => b + suffix)] : [name];
}

/** الأزواج الفعلية على المحارف الموجودة. الزوج المضبوط صراحة يغلب الموروث من المتشابهات. */
export function expandKerning(pairs: KernPair[], names: ReadonlySet<string>): KernPair[] {
  if (!pairs.some((p) => p.similarLeft || p.similarRight)) return pairs;
  const out = new Map(pairs.map((p) => [`${p.left} ${p.right}`, p]));
  for (const p of pairs) {
    const lefts = p.similarLeft ? similarNames(p.left) : [p.left];
    const rights = p.similarRight ? similarNames(p.right) : [p.right];
    for (const left of lefts)
      for (const right of rights) {
        const key = `${left} ${right}`;
        if (!out.has(key) && names.has(left) && names.has(right)) out.set(key, { id: `${p.id}:${key}`, left, right, value: p.value });
      }
  }
  return [...out.values()];
}
