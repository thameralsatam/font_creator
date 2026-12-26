import { type Glyph, type KernPair } from '../types/font';
import { expandKerning } from './kernGroups';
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
  /** ارتفاعه عن السطر بسبب نقاط الدخول والخروج. */
  y?: number;
  /** قبله فراغ، فلا زوج مسافة مع سابقه. */
  spaced?: boolean;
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

export function shapeLine(text: string, glyphs: Glyph[], kerning: KernPair[] = [], space = 250): Line {
  const { sections, others } = buildSections(glyphs);
  const byChar = new Map<string, Slot>();
  for (const s of [...sections.arabic, ...sections.latin, ...sections.digits, ...sections.symbols]) {
    // «لا» المتصلة تحمل الحرفين نفسيهما، فلا تحل محل المنفصلة
    if (!s.data.name.endsWith('.fina')) byChar.set(s.data.char, s);
  }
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
      // بعد حرف متصل لا يتركّب إلا بالشكل المتصل
      if (!joinsPrev || final) {
        run.push({ glyph: final ?? lamAlef.glyph, char: c });
        i++;
        continue;
      }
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
  const latin = /[A-Za-z]/;
  // ترتيب العرض من البداية: داخل السطر العربي تبقى المقاطع اللاتينية والأرقام من اليسار إلى اليمين،
  // والفراغ يفصل بين الأعداد (لا ينقلب ترتيبها) ويبقى داخل الجملة اللاتينية
  const logical = run.flatMap((r, order) => {
    const blank = /^\s$/.test(r.char);
    if (!r.glyph && !blank) return [];
    const ltr = blank ? latin.test(run[order - 1]?.char ?? '') && latin.test(run[order + 1]?.char ?? '') : /[A-Za-z0-9\u0660-\u0669]/.test(r.char);
    return [{ glyph: r.glyph, blank, order, ltr }];
  });
  const visual: typeof logical = [];
  for (let i = 0; i < logical.length; ) {
    let j = i + 1;
    if (rtl && logical[i].ltr) while (logical[j]?.ltr) j++;
    const part = logical.slice(i, j);
    visual.push(...(rtl && part[0].ltr ? part.reverse() : part));
    i = j;
  }

  const pair = new Map(expandKerning(kerning, new Set(glyphs.map((g) => g.name))).map((k) => [`${k.left} ${k.right}`, k.value]));
  const kern = (a: Glyph, b?: Glyph) => (b ? pair.get(`${a.name} ${b.name}`) ?? 0 : 0);
  const items: LineItem[] = [];
  const after = new Set<number>(logical.filter((v, i) => !v.blank && logical[i - 1]?.blank).map((v) => v.order));
  let pen = 0;
  visual.forEach((v, i) => {
    const glyph = v.blank ? undefined : v.glyph;
    const width = v.glyph?.advanceWidth ?? space;
    const kv = glyph ? kern(glyph, visual[i + 1]?.blank ? undefined : visual[i + 1]?.glyph) : 0;
    // في العربي نتقدم من اليمين إلى اليسار (إحداثيات سالبة ثم تُزاح)
    let x = rtl ? (pen -= width) : pen;
    // وصل مائل: نقطة دخول هذا الحرف تنطبق على نقطة خروج سابقه
    const prev = items[items.length - 1];
    if (rtl && glyph && prev && !after.has(v.order) && prev.order === v.order - 1) {
      const out = prev.glyph.anchors.find((a) => a.name === 'exit');
      const inn = glyph.anchors.find((a) => a.name === 'entry');
      if (out && inn) pen = x = prev.x + out.x - inn.x - kern(prev.glyph, glyph);
    }
    if (glyph) items.push({ glyph, x, order: v.order, ...(after.has(v.order) ? { spaced: true } : {}) });
    pen += rtl ? -kv : width + kv;
  });
  for (let i = items.length - 2; rtl && i >= 0; i--) {
    const b = items[i + 1];
    const out = items[i].glyph.anchors.find((a) => a.name === 'exit');
    const inn = b.glyph.anchors.find((a) => a.name === 'entry');
    if (out && inn && b.order === items[i].order + 1 && !b.spaced) items[i].y = (b.y ?? 0) + inn.y - out.y;
  }
  const min = Math.min(0, ...items.map((i) => i.x));
  items.forEach((i) => (i.x -= min));
  const width = Math.max(0, ...items.map((i) => i.x + i.glyph.advanceWidth));
  return { items, width, missing };
}
