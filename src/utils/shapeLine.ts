import { type Glyph, type KernPair } from '../types/font';
import { JOINING, type Joining } from './features';
import { buildSections, type Slot } from './slots';

/*
  سطر المسافات: يختار لكل حرف شكله بحسب جيرانه ويرتبه كما يُكتب، بعروض المحارف وأزواج المسافات.
  معاينة للضبط وليست محرك صياغة كاملاً؛ التجربة الحقيقية تبني ملف الخط.
*/

export interface LineItem {
  glyph: Glyph;
  /** موضع أقصى يسار المحرف بوحدات الخط. */
  x: number;
  /** ترتيبه في الكتابة. */
  order: number;
}

export interface Line {
  items: LineItem[];
  width: number;
  /** حروف لا محرف لها في الخط. */
  missing: string[];
}

const MARK = /\p{Mn}/u;
const RTL = /[\u0600-\u06FF\uFB50-\uFEFF]/u;
const stem = (name: string) => name.replace(/\.isol$/, '');

export function shapeLine(text: string, glyphs: Glyph[], kerning: KernPair[] = []): Line {
  const { sections, others } = buildSections(glyphs);
  const byChar = new Map<string, Slot>();
  for (const s of [...sections.arabic, ...sections.latin, ...sections.digits, ...sections.symbols]) byChar.set(s.data.char, s);
  for (const s of others) {
    const m = /^U\+([0-9A-F]{4,6})$/i.exec(s.glyph!.unicode);
    if (m && !byChar.has(String.fromCodePoint(parseInt(m[1], 16)))) byChar.set(String.fromCodePoint(parseInt(m[1], 16)), s);
  }
  const chars = [...text];
  const joinOf = (c: string): Joining => {
    const slot = byChar.get(c);
    return (slot && JOINING[stem(slot.data.name)]) || 'U';
  };
  const near = (i: number, step: number) => {
    let j = i + step;
    while (chars[j] && MARK.test(chars[j])) j += step;
    return chars[j] ?? '';
  };

  const run: Array<{ glyph?: Glyph; char: string }> = [];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    const prev = near(i, -1);
    const joinsPrev = !!prev && joinOf(prev) === 'D' && joinOf(c) !== 'U';
    const lamAlef = c === 'ل' && chars[i + 1] ? byChar.get(c + chars[i + 1]) : undefined; // i18n-keep
    // الرمز الجاهز الفارغ (يتركّب بميزات الخط) لا يحل محل الحرفين
    if (lamAlef?.glyph && (lamAlef.glyph.contours.length > 0 || lamAlef.glyph.components?.length)) {
      const final = joinsPrev ? glyphs.find((g) => g.name === `${lamAlef.glyph!.name}.fina`) : undefined;
      run.push({ glyph: final ?? lamAlef.glyph, char: c });
      i++;
      continue;
    }
    const slot = byChar.get(c);
    const next = near(i, 1);
    const joinsNext = joinOf(c) === 'D' && !!next && joinOf(next) !== 'U';
    const form = joinsPrev ? (joinsNext ? 'medial' : 'final') : joinsNext ? 'initial' : 'isolated';
    const glyph = slot?.forms?.find((f) => f.form === form)?.glyph ?? slot?.glyph;
    run.push({ glyph, char: c });
  }

  const missing = [...new Set(run.filter((r) => !r.glyph && r.char.trim()).map((r) => r.char))];
  const rtl = RTL.test(text);
  // ترتيب العرض من البداية: داخل السطر العربي تبقى المقاطع اللاتينية والأرقام من اليسار إلى اليمين
  const logical = run.flatMap((r, order) => (r.glyph ? [{ glyph: r.glyph, order, ltr: /[A-Za-z0-9\u0660-\u0669]/.test(r.char) }] : []));
  const visual: typeof logical = [];
  for (let i = 0; i < logical.length; ) {
    let j = i + 1;
    if (rtl && logical[i].ltr) while (logical[j]?.ltr) j++;
    const part = logical.slice(i, j);
    visual.push(...(rtl && part[0].ltr ? part.reverse() : part));
    i = j;
  }

  const pair = new Map(kerning.map((k) => [`${k.left} ${k.right}`, k.value]));
  const kern = (a: Glyph, b?: Glyph) => (b ? pair.get(`${a.name} ${b.name}`) ?? 0 : 0);
  const items: LineItem[] = [];
  let pen = 0;
  visual.forEach((v, i) => {
    if (rtl) {
      // نتقدم من اليمين إلى اليسار (إحداثيات سالبة ثم تُزاح)
      pen -= v.glyph.advanceWidth;
      items.push({ glyph: v.glyph, x: pen, order: v.order });
      pen -= kern(v.glyph, visual[i + 1]?.glyph);
    } else {
      items.push({ glyph: v.glyph, x: pen, order: v.order });
      pen += v.glyph.advanceWidth + kern(v.glyph, visual[i + 1]?.glyph);
    }
  });
  const min = Math.min(0, ...items.map((i) => i.x));
  items.forEach((i) => (i.x -= min));
  const width = Math.max(0, ...items.map((i) => i.x + i.glyph.advanceWidth));
  return { items, width, missing };
}
