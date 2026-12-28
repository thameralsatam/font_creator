import { isRtl, t } from '../i18n';
import { readableName } from './needs';

/* الاسم العربي للمحرف كما يكتبه المستخدم في البحث («كسرة»، «ب أول»). */
const MARKS: Record<string, string> = {
  '064B': 'فتحتان تنوين الفتح', '064C': 'ضمتان تنوين الضم', '064D': 'كسرتان تنوين الكسر', // i18n-keep
  '064E': 'فتحة', '064F': 'ضمة', '0650': 'كسرة', '0651': 'شدة', '0652': 'سكون', '0670': 'ألف خنجرية', '0640': 'تطويل', '0020': 'مسافة', // i18n-keep
};

export const arabicName = (g: { name: string; unicode: string }): string =>
  MARKS[g.unicode.replace(/^U\+/i, '').toUpperCase()] ?? readableName(g.name);

/** قائمة أسماء في التنبيهات: بالعربي حين تكون الواجهة عربية، وحتى ثلاثين اسماً. */
export const shownName = (name: string): string => (isRtl() ? readableName(name) : name);
export const nameList = (names: string[]): string => {
  const sep = isRtl() ? '، ' : ', ';
  const shown = names.slice(0, 30).map(shownName).join(sep);
  return names.length <= 30 ? shown : t('{names} و{n} أخرى', { names: shown, n: names.length - 30 });
};
