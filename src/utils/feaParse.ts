import { type Glyph } from '../types/font';
import { t } from '../i18n';
import { type Rule, computeFeatures, ruleToFea } from './features';

export interface FeaError {
  line: number;
  message: string;
}

interface Tok {
  text: string;
  line: number;
}

/** يقسّم النص إلى رموز: كلمات و { و } و ; مع رقم السطر. التعليقات (#) تُهمل. */
function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let line = 1;
  let word = '';
  const flush = () => {
    if (word) out.push({ text: word, line });
    word = '';
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '#') {
      flush();
      while (i < src.length && src[i] !== '\n') i++;
      line++;
    } else if (ch === '\n') {
      flush();
      line++;
    } else if (ch === '{' || ch === '}' || ch === ';') {
      flush();
      out.push({ text: ch, line });
    } else if (/\s/.test(ch)) {
      flush();
    } else {
      word += ch;
    }
  }
  flush();
  return out;
}

/**
 * يقرأ مجموعة جزئية من FEA: كتل feature فيها سطور
 *   sub أ by ب;          (استبدال مفرد)
 *   sub أ ب by ج;        (دمج حرفين أو أكثر في محرف واحد)
 * وسطور languagesystem تُتجاهل. كل ما عدا ذلك يُبلَّغ كخطأ برقم السطر.
 */
export function parseFea(text: string, names: ReadonlySet<string>): { rules: Rule[]; errors: FeaError[] } {
  const toks = tokenize(text);
  const rules: Rule[] = [];
  const errors: FeaError[] = [];
  const seen = new Set<string>();
  let i = 0;

  const skipStatement = () => {
    while (i < toks.length && toks[i].text !== ';') i++;
    i++;
  };

  while (i < toks.length) {
    const tk = toks[i];
    if (tk.text === 'languagesystem') {
      skipStatement();
      continue;
    }
    if (tk.text !== 'feature') {
      errors.push({ line: tk.line, message: t('«{word}» غير مدعومة. المدعوم: كتل feature وأوامر sub فقط.', { word: tk.text }) });
      skipStatement();
      continue;
    }
    const tag = toks[i + 1];
    const open = toks[i + 2];
    if (!tag || !/^[A-Za-z0-9]{4}$/.test(tag.text)) {
      errors.push({ line: tk.line, message: t('وسم الميزة يجب أن يكون أربعة أحرف، مثل init أو rlig.') });
      i++;
      continue;
    }
    if (!open || open.text !== '{') {
      errors.push({ line: tag.line, message: t('بعد وسم الميزة يجب أن تأتي { .') });
      i += 2;
      continue;
    }
    i += 3;
    let closed = false;
    while (i < toks.length) {
      if (toks[i].text === '}') {
        closed = true;
        i++;
        break;
      }
      // عبارة حتى الفاصلة المنقوطة
      const start = toks[i];
      const words: string[] = [];
      while (i < toks.length && toks[i].text !== ';' && toks[i].text !== '}') words.push(toks[i++].text);
      if (toks[i]?.text === ';') i++;
      else {
        errors.push({ line: start.line, message: t('ينقص ; في نهاية العبارة.') });
        continue;
      }
      if (words[0] !== 'sub') {
        errors.push({ line: start.line, message: t('«{word}» غير مدعومة داخل الميزة. المدعوم: sub فقط.', { word: words[0] }) });
        continue;
      }
      const by = words.indexOf('by');
      const from = words.slice(1, by);
      const to = words.slice(by + 1);
      if (by < 2 || to.length !== 1) {
        errors.push({ line: start.line, message: t('الصيغة: {a}   أو   {b}', { a: 'sub A by B;', b: 'sub A B by C;' }) });
        continue;
      }
      if ([...from, ...to].some((n) => /[[\]']/.test(n))) {
        errors.push({ line: start.line, message: t('الأقواس والمجموعات غير مدعومة بعد. اكتب أسماء المحارف مباشرة.') });
        continue;
      }
      const missing = [...from, ...to].find((n) => !names.has(n));
      if (missing) {
        errors.push({ line: start.line, message: t('المحرف «{name}» غير موجود في المشروع.', { name: missing }) });
        continue;
      }
      const key = `${tag.text}|${from.join(' ')}`;
      if (seen.has(key)) {
        errors.push({ line: start.line, message: t('قاعدة مكررة لنفس المصدر في هذه الميزة.') });
        continue;
      }
      seen.add(key);
      rules.push({ feature: tag.text, kind: from.length === 1 ? 'single' : 'ligature', from, to: to[0] });
    }
    if (!closed) errors.push({ line: tag.line, message: t('الكتلة غير مغلقة: ينقص } .') });
    else if (toks[i] && toks[i].text === tag.text) {
      i++;
      if (toks[i]?.text === ';') i++;
      else errors.push({ line: tag.line, message: t('ينقص ; بعد اسم الميزة الختامي.') });
    } else {
      errors.push({ line: tag.line, message: t('بعد } يجب أن يأتي وسم الميزة نفسه ({tag}) ثم ; .', { tag: tag.text }) });
    }
  }
  return { rules, errors };
}

const ruleKey = (r: Rule) => `${r.feature}|${r.from.join(' ')}`;

/**
 * كل قواعد المشروع: التلقائية من أسماء المحارف، مع ما أضافه المستخدم أو غيّره، دون ما حذفه.
 * قاعدة المستخدم تحلّ محل التلقائية إن تطابقت الميزة والمصدر.
 */
export function projectRules(project: { glyphs: Glyph[]; customFea?: string; feaOff?: string[] }): { rules: Rule[]; errors: FeaError[] } {
  const auto = computeFeatures(project.glyphs).rules;
  const names = new Set(project.glyphs.map((g) => g.name));
  const custom = parseFea(project.customFea ?? '', names);
  const own = new Set([...custom.rules.map(ruleKey), ...(project.feaOff ?? [])]);
  return { rules: [...auto.filter((r) => !own.has(ruleKey(r))), ...custom.rules], errors: custom.errors };
}

/** القواعد كنص FEA، كل ميزة في كتلتها. */
function toFea(rules: Rule[]): string {
  return [...new Set(rules.map((r) => r.feature))]
    .map((tag) => `feature ${tag} {\n${rules.filter((r) => r.feature === tag).map((r) => `    ${ruleToFea(r)}`).join('\n')}\n} ${tag};`)
    .join('\n\n');
}

const comments = (text: string) => text.split('\n').filter((l) => l.trim().startsWith('#'));

/** نص الصندوق الواحد: تعليقات المستخدم ثم كل القواعد السارية. ما تعذّرت قراءته يبقى كما كتبه. */
export function feaText(project: { glyphs: Glyph[]; customFea?: string; feaOff?: string[] }): string {
  const { rules, errors } = projectRules(project);
  if (errors.length) return [toFea(computeFeatures(project.glyphs).rules), project.customFea].filter(Boolean).join('\n\n');
  return [comments(project.customFea ?? '').join('\n'), toFea(rules)].filter(Boolean).join('\n\n');
}

/** يحفظ الفرق عن التلقائي فقط، فتبقى الحروف المرسومة لاحقاً تضاف قواعدها وحدها. */
export function feaFromText(glyphs: Glyph[], text: string): { customFea: string; feaOff: string[] } {
  const auto = computeFeatures(glyphs).rules;
  const written = parseFea(text, new Set(glyphs.map((g) => g.name))).rules;
  const same = new Set(auto.map((r) => `${ruleKey(r)}|${r.to}`));
  const kept = new Set(written.map(ruleKey));
  const changed = written.filter((r) => !same.has(`${ruleKey(r)}|${r.to}`));
  return {
    customFea: [comments(text).join('\n'), toFea(changed)].filter(Boolean).join('\n\n'),
    feaOff: auto.map(ruleKey).filter((k) => !kept.has(k)),
  };
}
