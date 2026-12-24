/*
  رموز جاهزة (لا، الله...) قد يتركها الخط فارغة لأنه يركّبها من الحروف بميزاته.
  هذه الدالة تعطي النص الذي يكتبه المستخدم لينتج الرمز، أو null لغير المركّبات.
*/
const FINAL_LAM_ALEF = new Set([0xfef6, 0xfef8, 0xfefa, 0xfefc]);

export function composedText(unicode: string): string | null {
  const cp = parseInt(unicode.replace(/^U\+/i, ''), 16);
  if (!((cp >= 0xfb50 && cp <= 0xfdff) || (cp >= 0xfe70 && cp <= 0xfefc))) return null;
  const typed = String.fromCodePoint(cp).normalize('NFKC');
  if ([...typed].length < 2 || /\s/.test(typed)) return null;
  return (FINAL_LAM_ALEF.has(cp) ? '\u0640' : '') + typed;
}
