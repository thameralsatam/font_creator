import { nameList } from './searchNames';
import type OpenType from 'opentype.js';
import { expandKerning } from './kernGroups';
import { gapText, readableName } from './needs';
import {
  type Contour,
  type FontMetrics,
  type FontProject,
  type Glyph,
  type GlyphCategory,
  type PathNode,
  type KernPair,
} from '../types/font';
import { flattenForExport } from './composites';
import { createGlyph, createProject, uid, validateMetrics } from './fontLogic';
import { FORM_OF, type Rule, computeFeatures, ruleToFea, rulesForBuild, splitName } from './features';
import { presentationForm } from './arabicForms';
import { projectRules } from './feaParse';
import { exportAnchorChecks, joinEdgeChecks } from './exportChecks';
import { infoOf, parseVersion, resolveInfo, safePsName, styleOf } from './fontInfo';
import { type Anchor, type ReadMarkLookup, base64ToBytes, buildGdef, buildGpos, ignoreMarksInLigatures, dropVariationData, bytesToBase64, collectPositioning, injectTables, kerningDeltas, mergeCascadeIntoGpos, mergeCursiveIntoGpos, mergeGdefClasses, mergeKerningIntoGpos, mergeMarkBasesIntoGpos, mergeRulesIntoGsub, readGpos, readGposTable, readRawTable } from './gpos';
import { coordRange, fixDirections, wrongDirectionCount } from './pathEdit';
import { isRtl, t } from '../i18n';

/*
  بناء ملف خط حقيقي (OTF) من المشروع واستيراد خط موجود إلى مشروع.
  المكتبة تُحمَّل عند أول استعمال فقط حتى لا تثقل بقية الموقع.
*/

type OT = typeof OpenType;

async function loadOpenType(): Promise<OT> {
  const mod = (await import('opentype.js')) as unknown as { default?: OT } & OT;
  return mod.default ?? mod;
}

/**
 * حدود موارد الاستيراد. تتجاوز بقصد حدود التحرير اليدوي (LIMITS) لأن الخطوط الاحترافية تحوي محارف
 * معقدة (شعارات ورموز). إن تجاوز أي محرف حداً من هذه رُفض الاستيراد كاملاً ولا يُنشأ مشروع ناقص.
 * حجم الملف نفسه محدود بـ 8 ميغابايت عند الاستيراد، وهذا ما يضبط الذاكرة والتخزين فعلياً.
 */
// حدود ضد الملفات المعطوبة فقط: خطوط حقيقية فيها محرف بعرض 12 ضعف المربع (البسملة)
export const IMPORT_LIMITS = { maxGlyphs: 20000, maxNodes: 20000, maxContours: 1000, rangeFactor: 16 } as const;

/* ============================================================
   فحص المشروع قبل التصدير
   ============================================================ */

export interface BuildReport {
  /** تمنع التصدير. */
  errors: string[];
  /** تنبيهات لا تمنع. */
  warnings: string[];
}

/** فحص الاتجاه أثقل فحوص التصدير، ومسارات المحرف لا تُعدَّل في مكانها فتكفي نتيجة واحدة لها. */
const directions = new WeakMap<Glyph['contours'], boolean>();
function isWrong(contours: Glyph['contours']): boolean {
  let wrong = directions.get(contours);
  if (wrong === undefined) directions.set(contours, (wrong = wrongDirectionCount(contours) > 0));
  return wrong;
}

export function parseUnicode(u: string): number | null {
  const m = /^U\+([0-9A-F]{4,6})$/i.exec(u.trim());
  if (!m) return null;
  const cp = parseInt(m[1], 16);
  return cp <= 0x10ffff ? cp : null;
}


function withLineGap(buf: ArrayBuffer, gap?: number): ArrayBuffer {
  const hhea = gap ? readRawTable(buf, 'hhea') : null;
  if (!hhea) return buf;
  const copy = hhea.slice();
  new DataView(copy.buffer).setInt16(8, Math.min(gap!, 32767));
  return injectTables(buf, { hhea: copy });
}

export function checkProject(raw: FontProject): BuildReport {
  const project = flattenForExport(raw);
  const errors: string[] = [];
  const warnings: string[] = [];
  const glyphs = project.glyphs;

  if (glyphs.length === 0) errors.push(t('لا توجد محارف في المشروع.'));
  else if (!glyphs.some((g) => parseUnicode(g.unicode) !== null)) {
    errors.push(t('لا يوجد أي محرف له رمز يونيكود، فلن يُظهر الخط شيئاً عند الكتابة.'));
  }
  const m = validateMetrics(project.metrics);
  if (!m.isValid) errors.push(...m.errors);

  const open = glyphs.filter((g) => g.contours.some((c) => !c.closed));
  if (open.length) warnings.push(t('مسارات مفتوحة ستُغلق بخط مستقيم عند التصدير في: {names}.', { names: nameList(open.map((g) => g.name)) }));

  const wrong = glyphs.filter((g) => isWrong(g.contours));
  if (wrong.length) warnings.push(t('اتجاه مسارات خاطئ (ثقوب قد تظهر مملوءة) في: {names}. استعمل ضبط الاتجاه تلقائياً.', { names: nameList(wrong.map((g) => g.name)) }));

  const empty = glyphs.filter(
    (g) => g.contours.length === 0 && g.advanceWidth > 0 && g.name !== 'space' && parseUnicode(g.unicode) !== 0x20
  );
  if (empty.length) warnings.push(t('محارف بلا رسم: {names}.', { names: nameList(empty.map((g) => g.name)) }));

  const stray = glyphs.filter((g) => g.contours.some((c) => c.nodes.length === 1));
  if (stray.length) warnings.push(t('نقطة وحيدة شاردة في: {names}.', { names: nameList(stray.map((g) => g.name)) }));

  const noCode = glyphs.filter((g) => parseUnicode(g.unicode) === null);
  const feats = computeFeatures(glyphs);
  const fea = projectRules(project);
  const unnamed = noCode.filter((g) => !fea.rules.some((r) => r.to === g.name));
  const original = !!project.source?.useOriginal;
  if (!original && unnamed.length && noCode.length < glyphs.length) {
    warnings.push(t('محارف بلا رمز يونيكود ولا ميزة تستدعيها فلن تظهر أبداً: {names}. سمِّها بلاحقة .init أو .medi أو .fina.', { names: nameList(unnamed.map((g) => g.name)) }));
  }
  const nameSet = new Set(glyphs.map((g) => g.name));
  const usingOriginal = !!project.source?.useOriginal;
  const orphan = usingOriginal ? [] : (project.kerning ?? []).filter((k) => !nameSet.has(k.left) || !nameSet.has(k.right));
  if (orphan.length) warnings.push(t('{n} زوج في ضبط المسافات يشير إلى محرف محذوف أو أُعيدت تسميته، ولن يُكتب.', { n: orphan.length }));
  const cascadeBad = usingOriginal
    ? []
    : (project.cascades ?? []).filter((r) => {
        const g = glyphs.find((x) => x.name === r.glyph);
        return !g || (g.category !== 'letter' && g.category !== 'ligature');
      });
  if (cascadeBad.length)
    warnings.push(t('{n} قاعدة في إزاحة الحروف اللاحقة تشير إلى محرف محذوف أو ليس حرفاً، ولن تُكتب.', { n: cascadeBad.length }));
  const marksWithAnchor = glyphs.filter((g) => g.category === 'diacritic' && g.anchors.some((a) => a.name === 'top' || a.name === 'bottom'));
  const basesWithAnchor = glyphs.filter((g) => g.category !== 'diacritic' && g.anchors.some((a) => a.name === 'top' || a.name === 'bottom'));
  if (!usingOriginal && basesWithAnchor.length > 0 && marksWithAnchor.length === 0)
    warnings.push(t('على بعض الحروف نقاط ارتكاز (فوق/تحت) لكن لا علامة تشكيل لها ارتكاز، فلن يُكتب تموضع التشكيل.'));
  if (!usingOriginal && marksWithAnchor.length > 0 && basesWithAnchor.length === 0)
    warnings.push(t('لعلامات التشكيل نقاط ارتكاز لكن لا حرف لديه ارتكاز مقابل، فلن يُكتب تموضع التشكيل.'));
  const wideMarks = usingOriginal ? [] : marksWithAnchor.filter((g) => g.advanceWidth !== 0);
  if (wideMarks.length) warnings.push(t('علامات تشكيل لها عرض غير صفري (قد تأخذ حيزاً في برامج قديمة): {names}.', { names: nameList(wideMarks.map((g) => g.name)) }));
  const byCode = new Map<number, string[]>();
  glyphs.forEach((g) => {
    const own = new Set([g.unicode, ...(g.alsoUnicode ?? [])].map(parseUnicode));
    for (const c of own) if (c !== null) byCode.set(c, [...(byCode.get(c) ?? []), g.name]);
  });
  const dupCode = [...byCode.values()].filter((v) => v.length > 1);
  if (dupCode.length) warnings.push(t('محارف تشترك في رمز يونيكود واحد (يُعتمد أحدها فقط): {names}.', { names: nameList(dupCode.map((v) => v.join(isRtl() ? ' و ' : ' & '))) }));
  const seen = new Set<string>();
  const dupName = new Set<string>();
  glyphs.forEach((g) => (seen.has(g.name) ? dupName.add(g.name) : seen.add(g.name)));
  if (dupName.size) warnings.push(t('أسماء محارف مكررة: {names}.', { names: nameList([...dupName]) }));
  const stacked = glyphs.filter((g) =>
    g.contours.some((c) => c.nodes.some((n, i) => {
      const m = c.nodes[(i + 1) % c.nodes.length];
      return c.nodes.length > 2 && m !== n && Math.abs(m.x - n.x) < 0.5 && Math.abs(m.y - n.y) < 0.5;
    }))
  );
  if (stacked.length) warnings.push(t('نقاط متراكبة فوق بعضها في: {names}.', { names: nameList(stacked.map((g) => g.name)) }));
  if (original) return { errors, warnings };
  warnings.push(...exportAnchorChecks(project), ...joinEdgeChecks(project));
  if (fea.errors.length) warnings.push(t('في قواعد الأوبن تايب التي كتبتها {n} خطأ، وهذه القواعد لن تُكتب في الخط. راجعها في تبويب الكود.', { n: fea.errors.length }));
  if (feats.gaps.length) warnings.push(t('ميزات ناقصة: {names}.', { names: nameList(feats.gaps.map((x) => `${readableName(x.glyph)} (${gapText(x)})`)) }));
  if (feats.mismatches.length) warnings.push(t('شكل المحرف لا يطابق لاحقة اسمه: {names}.', { names: nameList(feats.mismatches) }));
  return { errors, warnings };
}

/* ============================================================
   من المشروع إلى ملف
   ============================================================ */

export { safePsName };

function contourToOT(ot: OT, path: InstanceType<OT['Path']>, c: Contour): void {
  const n = c.nodes;
  if (n.length < 2) return;
  const pt = (a: PathNode, b: PathNode) => {
    const h1 = a.handleOut;
    const h2 = b.handleIn;
    if (h1 || h2) {
      path.curveTo(
        a.x + (h1?.x ?? 0), a.y + (h1?.y ?? 0),
        b.x + (h2?.x ?? 0), b.y + (h2?.y ?? 0),
        b.x, b.y
      );
    } else {
      path.lineTo(b.x, b.y);
    }
  };
  path.moveTo(n[0].x, n[0].y);
  for (let i = 1; i < n.length; i++) pt(n[i - 1], n[i]);
  // المقطع الأخير نحو البداية يلزم رسمه فقط إن كان منحنياً، والإغلاق يرسم الخط المستقيم
  if (c.closed && (n[n.length - 1].handleOut || n[0].handleIn)) pt(n[n.length - 1], n[0]);
  path.close();
  void ot;
}

/** .notdef الأصلي المحفوظ عند الاستيراد (يُستعمل بدل المربع المولَّد). */
function savedNotdef(ot: OT, saved: NonNullable<FontProject['notdef']>) {
  const p = new ot.Path();
  for (const [c, ...n] of saved.path) {
    if (c === 'M') p.moveTo(n[0], n[1]);
    else if (c === 'L') p.lineTo(n[0], n[1]);
    else if (c === 'C') p.curveTo(n[0], n[1], n[2], n[3], n[4], n[5]);
    else p.close();
  }
  return { path: p, advance: saved.advance };
}

function notdefPath(ot: OT, m: FontMetrics) {
  const p = new ot.Path();
  const w = Math.round(m.upm * 0.55);
  const t = Math.round(m.upm * 0.06);
  const h = m.capHeight;
  // مربع خارجي عكس عقارب الساعة وداخله فراغ مع عقاربها
  p.moveTo(t, 0); p.lineTo(w - t, 0); p.lineTo(w - t, h); p.lineTo(t, h); p.close();
  p.moveTo(t * 2, t); p.lineTo(t * 2, h - t); p.lineTo(w - t * 2, h - t); p.lineTo(w - t * 2, t); p.close();
  return { path: p, advance: w };
}

/** الحافة اليسرى للرسم (xMin): قيمة hmtx الصحيحة للمحرف، وصفر لمحرف بلا رسم. */
function lsbOf(path: { commands: unknown[]; getBoundingBox(): { x1: number } }): number {
  return path.commands.length ? Math.round(path.getBoundingBox().x1) : 0;
}

export function glyphToOT(ot: OT, g: Glyph) {
  const path = new ot.Path();
  for (const c of fixDirections(g.contours)) contourToOT(ot, path, c);
  const cp = parseUnicode(g.unicode);
  const glyph = new ot.Glyph({
    name: g.name,
    unicode: cp ?? undefined,
    advanceWidth: Math.max(0, Math.round(g.advanceWidth)),
    path,
  });
  // الرموز الإضافية لا تعرفها المكتبة: تُحمل على الكائن ويقرؤها جدول cmap الخاص بنا
  const extra = (g.alsoUnicode ?? []).map(parseUnicode).filter((c): c is number => c !== null && c !== cp);
  if (extra.length) (glyph as unknown as { extraUnicodes: number[] }).extraUnicodes = extra;
  // المكتبة لا تقرأ الحافة اليسرى من خيارات البناء، فتُسند بعده (وإلا كُتبت 0 في hmtx)
  glyph.leftSideBearing = lsbOf(path);
  return glyph;
}

/** اسم ملف الخط المقترح للتصدير (مثل MyFont-Regular.otf). */
export function fontFileName(project: FontProject): string {
  const info = resolveInfo(project);
  // اسم PostScript داخل الخط لاتيني حصراً؛ أما اسم الملف فيحمل اسم المشروع ولو كان عربياً
  if (infoOf(project).postScriptName.trim() || !/[^\x20-\x7e]/.test(info.family)) return `${info.postScriptName}.otf`;
  const name = `${info.family}-${info.subfamily}`.replace(/[\\/:*?"<>|\p{Cc}]/gu, '').replace(/\s+/g, '-');
  return `${name}.otf`;
}

/**
 * fsSelection: USE_TYPO_METRICS دائماً. REGULAR لنمط معروف غير عريض وغير مائل، BOLD وITALIC بحسب التصنيف.
 * النمط الحر غير المعروف لا يُعطى علامة نمط، فلا نخمّن أنه Regular.
 */
export function fsSelectionFor(subfamily: string): number {
  let v = 0x80;
  const st = styleOf(subfamily);
  if (!st) return v;
  if (st.bold) v |= 0x20;
  if (st.italic) v |= 0x01;
  if (!st.bold && !st.italic) v |= 0x40;
  return v;
}

/** usWeightClass من تصنيف النمط؛ للنمط غير المعروف 400 (وزن عادي افتراضي لا ادعاء). */
export function weightClassFor(subfamily: string): number {
  return styleOf(subfamily)?.weight ?? 400;
}

/** صفحات الرموز المعلنة بحسب تغطية الخط الفعلية: لاتينية (1252) وعربية (1256) متى غُطّي 90% من أساسياتها. */
export function codePagesFor(unicodes: number[]): [number, number] {
  const has = new Set(unicodes);
  const share = (cps: number[]) => cps.filter((c) => has.has(c)).length / cps.length;
  const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  const latin = [...range(0x41, 0x5a), ...range(0x61, 0x7a)];
  const arabic = [...range(0x621, 0x63a), ...range(0x641, 0x64a)];
  let lo = 0;
  if (share(latin) >= 0.9) lo |= 1 << 0;
  if (share(arabic) >= 0.9) lo |= 1 << 6;
  return [lo >>> 0, 0];
}

interface CmapRun {
  start: number;
  end: number;
  startGid: number;
}

function groupCmapRuns(entries: Array<{ cp: number; gid: number }>): CmapRun[] {
  const runs: CmapRun[] = [];
  for (const { cp, gid } of entries) {
    const prev = runs[runs.length - 1];
    if (prev && cp === prev.end + 1 && gid === prev.startGid + (cp - prev.start)) {
      prev.end = cp;
    } else {
      runs.push({ start: cp, end: cp, startGid: gid });
    }
  }
  return runs;
}

/**
 * يبني جدول cmap مباشرةً بتجميع النطاقات المتصلة (Format 4 لـ BMP وFormat 12 عند وجود رموز >= U+FFFF
 * أو تجاوز سعة طول Format 4)، مما يتفادى الترتيب التربيعي والتسلسل البطيء داخل opentype.js.
 */
export function buildUnicodeCmap(glyphs: ReadonlyArray<{ unicode?: number; extraUnicodes?: number[] }>): Uint8Array {
  const byCode = new Map<number, number>();
  const valid = (cp: unknown): cp is number => typeof cp === 'number' && Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff;
  // الإضافية أولاً (الأول يغلب بين إضافيين متعارضين)، ثم الرئيسية فتتقدم على أي إضافي متعارض
  for (let gid = 1; gid < glyphs.length; gid++) {
    for (const cp of glyphs[gid].extraUnicodes ?? []) if (valid(cp) && !byCode.has(cp)) byCode.set(cp, gid);
  }
  for (let gid = 1; gid < glyphs.length; gid++) {
    const cp = glyphs[gid].unicode;
    if (valid(cp)) byCode.set(cp, gid);
  }
  const entries: Array<{ cp: number; gid: number }> = [];
  for (const [cp, gid] of byCode) entries.push({ cp, gid });
  entries.sort((a, b) => a.cp - b.cp);

  const bmpRuns = groupCmapRuns(entries.filter((e) => e.cp < 0xffff));
  const segCount = bmpRuns.length + 1;
  const format4Len = 16 + 8 * segCount;
  const includeFormat4 = format4Len <= 0xffff;
  const includeFormat12 = !includeFormat4 || entries.some((e) => e.cp >= 0xffff);
  const allRuns = includeFormat12 ? groupCmapRuns(entries) : [];
  const format12Len = includeFormat12 ? 16 + 12 * allRuns.length : 0;

  // سجلات: منصة Unicode ثم Windows، وكل زوج يشير إلى الجدول نفسه (لا تكرار للبيانات). (0,4) لا يكون إلا مع الصيغة 12.
  const records: Array<[number, number, 'f4' | 'f12']> = [];
  if (includeFormat4) records.push([0, 3, 'f4']);
  if (includeFormat12) records.push([0, 4, 'f12']);
  if (includeFormat4) records.push([3, 1, 'f4']);
  if (includeFormat12) records.push([3, 10, 'f12']);
  const numTables = records.length;
  const headerLen = 4 + 8 * numTables;
  const f4Offset = includeFormat4 ? headerLen : 0;
  const f12Offset = includeFormat12 ? headerLen + (includeFormat4 ? format4Len : 0) : 0;
  const out = new Uint8Array(headerLen + (includeFormat4 ? format4Len : 0) + format12Len);
  const dv = new DataView(out.buffer);

  dv.setUint16(0, 0);
  dv.setUint16(2, numTables);
  records.forEach(([plat, enc, kind], i) => {
    dv.setUint16(4 + 8 * i, plat);
    dv.setUint16(6 + 8 * i, enc);
    dv.setUint32(8 + 8 * i, kind === 'f4' ? f4Offset : f12Offset);
  });

  if (includeFormat4) {
    const segCountX2 = segCount * 2;
    const entrySelector = Math.floor(Math.log2(segCount));
    const searchRange = (1 << entrySelector) * 2;
    const rangeShift = segCountX2 - searchRange;
    dv.setUint16(f4Offset, 4);
    dv.setUint16(f4Offset + 2, format4Len);
    dv.setUint16(f4Offset + 4, 0);
    dv.setUint16(f4Offset + 6, segCountX2);
    dv.setUint16(f4Offset + 8, searchRange);
    dv.setUint16(f4Offset + 10, entrySelector);
    dv.setUint16(f4Offset + 12, rangeShift);

    const endOff = f4Offset + 14;
    const startOff = endOff + segCountX2 + 2;
    const deltaOff = startOff + segCountX2;
    for (let i = 0; i < bmpRuns.length; i++) {
      const r = bmpRuns[i];
      dv.setUint16(endOff + i * 2, r.end);
      dv.setUint16(startOff + i * 2, r.start);
      dv.setUint16(deltaOff + i * 2, (r.startGid - r.start) & 0xffff);
    }
    const term = bmpRuns.length;
    dv.setUint16(endOff + term * 2, 0xffff);
    dv.setUint16(startOff + term * 2, 0xffff);
    dv.setUint16(deltaOff + term * 2, 1);
  }

  if (includeFormat12) {
    dv.setUint16(f12Offset, 12);
    dv.setUint16(f12Offset + 2, 0);
    dv.setUint32(f12Offset + 4, format12Len);
    dv.setUint32(f12Offset + 8, 0);
    dv.setUint32(f12Offset + 12, allRuns.length);
    let gOff = f12Offset + 16;
    for (const r of allRuns) {
      dv.setUint32(gOff, r.start);
      dv.setUint32(gOff + 4, r.end);
      dv.setUint32(gOff + 8, r.startGid);
      gOff += 12;
    }
  }

  return out;
}

/**
 * حقول OS/2 التي نضبطها: ارتفاعا الحروف، مقاييس Typo، مقاييس Win، وfsSelection، وصفحات الرموز.
 * مقاييس Win موجبة دائماً وتغطي أكبر امتداد فعلي للمحارف حتى لا يُقصّ الرسم في ويندوز.
 * خط مستورد: يحتفظ بقيمه الأصلية (الوزن وfsSelection ما دام النمط لم يتغير، ومقاييس Win ما دام الارتفاعان لم يتغيرا،
 * وصفحات الرموز وبصمة الناشر وصلاحيات التضمين دائماً).
 */
export function os2Overrides(
  m: FontMetrics,
  subfamily: string,
  glyphs: Array<{ getBoundingBox(): { y1: number; y2: number }; unicode?: number; extraUnicodes?: number[] }>,
  origin?: FontProject['os2Origin']
) {
  const keep = origin && origin.subfamily.trim() === subfamily.trim() ? origin : null;
  const keepWin = origin?.win && origin.metrics && origin.metrics[0] === m.ascender && origin.metrics[1] === m.descender ? origin.win : null;
  let top = 0;
  let bottom = 0;
  for (const g of glyphs) {
    const b = g.getBoundingBox();
    if (Number.isFinite(b.y2)) top = Math.max(top, b.y2);
    if (Number.isFinite(b.y1)) bottom = Math.min(bottom, b.y1);
  }
  const cp = origin?.codePage ?? codePagesFor(glyphs.map((g) => g.unicode ?? 0).filter((u) => u > 0));
  const spaceChar = glyphs.some((g) => g.unicode === 0x20) ? 32 : 0;
  // نطاق الرموز يشمل الإضافية أيضاً (الحقل 16 بتاً فيُقصّ عند U+FFFF)
  const all = glyphs.flatMap((g) => [g.unicode ?? 0, ...(g.extraUnicodes ?? [])]).filter((u) => u > 0);
  const range = all.length ? { usFirstCharIndex: Math.min(Math.min(...all), 0xffff), usLastCharIndex: Math.min(Math.max(...all), 0xffff) } : {};
  return {
    ...range,
    sxHeight: m.xHeight,
    sCapHeight: m.capHeight,
    sTypoAscender: m.ascender,
    sTypoDescender: m.descender,
    usWinAscent: keepWin ? keepWin[0] : Math.max(Math.round(m.ascender), Math.ceil(top)),
    usWinDescent: keepWin ? keepWin[1] : Math.max(Math.abs(Math.round(m.descender)), Math.ceil(-bottom)),
    usWeightClass: keep ? keep.weight : weightClassFor(subfamily),
    fsSelection: keep ? keep.fsSelection : fsSelectionFor(subfamily),
    ulCodePageRange1: cp[0],
    ulCodePageRange2: cp[1],
    usDefaultChar: spaceChar,
    usBreakChar: spaceChar,
    ...(origin?.vendor !== undefined ? { achVendID: origin.vendor } : {}),
    ...(origin?.fsType !== undefined ? { fsType: origin.fsType } : {}),
  };
}

/** ملاحظات يملؤها البناء ليعرضها المستدعي (مثل تعذّر دمج تعديلات التقارب في الجدول الأصلي). */
export interface BuildNotes {
  warnings: string[];
}

export async function buildFontBuffer(raw: FontProject, notes?: BuildNotes): Promise<ArrayBuffer> {
  const flat = flattenForExport(raw);
  // خط بلا محرف مسافة يُظهر مربعاً بين الكلمات: تُضاف مسافة بربع المربع
  const hasSpace = flat.source || flat.glyphOrder?.length || flat.glyphs.some((g) => g.name === 'space' || parseUnicode(g.unicode) === 0x20);
  const space: Glyph = { id: 'auto-space', name: 'space', char: ' ', unicode: 'U+0020', category: 'symbol', form: 'isolated', advanceWidth: Math.round(flat.metrics.upm / 4), contours: [], anchors: [] };
  const project = hasSpace ? flat : { ...flat, glyphs: [...flat.glyphs, space] };
  const ot = await loadOpenType();
  const m = project.metrics;
  const nd = project.notdef ? savedNotdef(ot, project.notdef) : notdefPath(ot, m);
  const source = project.source && project.source.useOriginal ? project.source : null;
  // مع الجداول الأصلية يحتفظ المحرف الافتراضي (.notdef) بعرضه الأصلي حتى تبقى المسافات كما هي
  const notdef = new ot.Glyph({ name: '.notdef', unicode: 0, advanceWidth: source?.slots[0]?.advance || nd.advance, path: nd.path });
  notdef.leftSideBearing = lsbOf(nd.path);
  // نرتب المحارف: ذوات الرمز أولاً بترتيب الرمز، ثم الباقي بترتيب المشروع
  const withCode = project.glyphs
    .filter((g) => parseUnicode(g.unicode) !== null)
    .sort((a, b) => (parseUnicode(a.unicode) ?? 0) - (parseUnicode(b.unicode) ?? 0));
  const without = project.glyphs.filter((g) => parseUnicode(g.unicode) === null);
  // خط مستورد: يبقى ترتيب ملفه الأصلي (glyphOrder) ثم المحارف المضافة بترتيب المشروع؛ المعرّفات غير الموجودة تُتجاهل
  const ordered = ((): Glyph[] => {
    if (!project.glyphOrder?.length) return [...withCode, ...without];
    const byId = new Map(project.glyphs.map((g) => [g.id, g]));
    const seen = new Set<string>();
    const out: Glyph[] = [];
    for (const id of project.glyphOrder) {
      const g = byId.get(id);
      if (g && !seen.has(id)) {
        seen.add(id);
        out.push(g);
      }
    }
    for (const g of project.glyphs) if (!seen.has(g.id)) out.push(g);
    return out;
  })();
  let glyphs = [notdef, ...ordered.map((g) => glyphToOT(ot, g))];
  if (source) {
    // مع الجداول الأصلية يبقى ترتيب المحارف كما في الملف الأصلي، فتبقى أرقامها صالحة داخل الجداول
    const byId = new Map(project.glyphs.map((g) => [g.id, g]));
    const names = new Set(project.glyphs.map((g) => g.name));
    const used = new Set<string>();
    glyphs = source.slots.map((s, i) => {
      if (i === 0) return notdef;
      const g = s.id ? byId.get(s.id) : undefined;
      if (g) {
        used.add(g.id);
        return glyphToOT(ot, g);
      }
      // محرف حُذف أو لم يُستورد: يبقى مكانه فارغاً بعرضه الأصلي
      return new ot.Glyph({ name: names.has(s.name) ? `${s.name}.slot${i}` : s.name, advanceWidth: s.advance, path: new ot.Path() });
    });
    for (const g of project.glyphs) if (!used.has(g.id)) glyphs.push(glyphToOT(ot, g));
  }

  const info = resolveInfo(project);
  const font = new ot.Font({
    familyName: info.family,
    styleName: info.subfamily,
    unitsPerEm: m.upm,
    ascender: m.ascender,
    descender: m.descender,
    designer: info.designer,
    description: info.description,
    version: `Version ${info.version}`,
    glyphs,
    // تاريخ الإنشاء يبقى ثابتاً من المشروع، أما تاريخ التعديل فتكتبه المكتبة بوقت التصدير
    ...(Number.isFinite(Date.parse(project.createdAt))
      ? ({ createdTimestamp: Math.floor(Date.parse(project.createdAt) / 1000) } as object)
      : {}),
  });
  // جدول الأسماء: كل معلومات الخط تُكتب فيه، والفارغ منها لا يُكتب
  const names = font.names as unknown as Record<string, Record<string, string>>;
  names.fullName = { en: info.fullName };
  names.postScriptName = { en: info.postScriptName };
  // معرّف فريد لكل تصدير بدقة المللي ثانية، فلا يعدّه النظام نسخة الخط القديمة نفسها
  names.uniqueID = { en: `${info.postScriptName};${info.version};${new Date().toISOString()}` };
  const optional: Array<[string, string]> = [
    ['copyright', info.copyright],
    ['license', info.license],
    ['licenseURL', info.licenseUrl],
    ['manufacturer', info.manufacturer],
    ['designerURL', info.designerUrl],
  ];
  for (const [key, value] of optional) if (value.trim()) names[key] = { en: value.trim() };
  // سجلات لا يديرها المحرر (أسماء الميزات 256+ وأسماء أخرى) تعود كما كانت، فلا تفقد الميزات الأصلية أسماءها
  for (const [key, val] of Object.entries(project.nameExtras ?? {})) if (!names[key] || Object.values(names[key]).every((v) => !String(v).trim())) names[key] = { ...val };
  // المكتبة تملأ ما لا قيمة له بمسافة؛ نحذفها لئلا يظهر سجل اسم فارغ
  for (const key of Object.keys(names)) if (Object.values(names[key]).every((v) => !String(v).trim())) delete names[key];
  // ارتفاعا الحروف الصغيرة والكبيرة يُكتبان كما ضبطتهما، وإلا خمّنتهما المكتبة من حروف لاتينية
  // تُدمج فوق الجدول القائم (لا تستبدله) فتبقى حقوله الأخرى كالوزن والعرض
  const os2Table = (font.tables as unknown as { os2: Record<string, unknown> }).os2;
  Object.assign(os2Table, os2Overrides(m, info.subfamily, glyphs, project.os2Origin));
  if (m.lineGap) os2Table.sTypoLineGap = m.lineGap;

  // ميزات الأوبن تايب المستخرجة من أسماء المحارف (init وmedi وfina وisol وrlig)
  const sub = font.substitution as unknown as {
    addSingle(f: string, s: { sub: number; by: number }, script: string, lang: string): void;
    addLigature(f: string, s: { sub: number[]; by: number }, script: string, lang: string): void;
  };
  const index = new Map(glyphs.map((gl, i) => [gl.name, i]));
  for (const r of source ? [] : rulesForBuild({ rules: projectRules(project).rules, gaps: [], mismatches: [] })) {
    const ids = r.from.map((n) => index.get(n));
    const by = index.get(r.to);
    if (by === undefined || ids.some((x) => x === undefined)) continue;
    if (r.kind === 'single') {
      sub.addSingle(r.feature, { sub: ids[0] as number, by }, 'arab', 'dflt');
    } else {
      sub.addLigature(r.feature, { sub: ids as number[], by }, 'arab', 'dflt');
    }
  }

  // نبني جدول cmap سريعاً ونفرّغ unicodes قبل toArrayBuffer حتى لا تبني opentype.js جدولاً بطيئاً، مع إبقاء glyph.unicode لجدول OS/2
  const fastCmap = buildUnicodeCmap(glyphs);
  for (const g of glyphs) (g as unknown as { unicodes: number[] }).unicodes = [];

  const buf = withLineGap(font.toArrayBuffer(), m.lineGap);
  if (source) {
    const raw: Record<string, Uint8Array> = { cmap: fastCmap };
    for (const t of ['GSUB', 'GPOS', 'GDEF', 'gasp', 'JSTF', 'Silt'] as const) if (source.tables[t]) raw[t] = base64ToBytes(source.tables[t]!);
    // الإزاحة التتابعية تُدمج في جدول التموضع الأصلي دون تغيير بحوثه
    const casc = collectPositioning(project, (n) => index.get(n)).cascade;
    if (casc) {
      const merged = mergeCascadeIntoGpos(raw.GPOS ?? new Uint8Array(0), casc) ?? (raw.GPOS ? null : buildGpos([], null, casc));
      if (merged) raw.GPOS = merged;
    }
    // نقاط الدخول والخروج لا تُقرأ من الأصل، فما في المشروع أضافه المستخدم
    const joined = collectPositioning(project, (n) => index.get(n));
    if (joined.cursive.length) {
      const flag = joined.markGids.length ? 0x0008 : 0;
      const merged = raw.GPOS ? mergeCursiveIntoGpos(raw.GPOS, joined.cursive, flag) : buildGpos([], null, null, null, flag, joined.cursive);
      if (merged) raw.GPOS = merged;
      else notes?.warnings.push(t('تعذّر دمج نقاط اتصال الحروف في جدول المواضع الأصلي، فصُدّر دونها.'));
    }
    // فئات GDEF للمحارف المضافة بعد الاستيراد (علامات وربطات وأساسات) تُدمج في GDEF الأصلي دون استبدال فئاته ولا بقية بنيته
    {
      const had0 = new Set(source.slots.map((x) => x.id));
      const fresh0 = project.glyphs.filter((g) => !had0.has(g.id) && index.get(g.name) !== undefined);
      const clsOf = (g: Glyph): 1 | 2 | 3 => (g.category === 'diacritic' ? 3 : g.category === 'ligature' ? 2 : 1);
      if (fresh0.length) {
        if (raw.GDEF) {
          const r = mergeGdefClasses(raw.GDEF, fresh0.map((g) => ({ gid: index.get(g.name)!, cls: clsOf(g) })));
          if (r.status === 'failed') notes?.warnings.push(t('تعذّر دمج فئات المحارف المضافة (علامات أو ربطات) في جدول GDEF الأصلي (بنية غير مدعومة أو حجم يتجاوز الحد)، فصُدّر الجدول الأصلي كما هو وقد لا تُعامَل المحارف المضافة كعلامات أو ربطات في التنضيد.'));
          else raw.GDEF = r.table;
        } else if (fresh0.some((g) => clsOf(g) !== 1)) {
          // خط بلا GDEF: برنامج التنضيد يستنتج العلامات من يونيكود؛ بعد إضافة GDEF لا استنتاج، فنصنّف العلامات الموجودة بيونيكود أيضاً
          const isMark = (g: Glyph) => g.category === 'diacritic' || [g.unicode, ...(g.alsoUnicode ?? [])].some((u) => /^U\+[0-9A-F]+$/i.test(u) && /\p{M}/u.test(String.fromCodePoint(Number.parseInt(u.slice(2), 16))));
          const gid = (g: Glyph) => index.get(g.name);
          const marks = project.glyphs.filter(isMark).map(gid).filter((x): x is number => x !== undefined);
          const ligs = project.glyphs.filter((g) => g.category === 'ligature').map(gid).filter((x): x is number => x !== undefined);
          const built = buildGdef(marks, glyphs.length, ligs);
          if (built) raw.GDEF = built;
        }
      }
    }
    // تعديلات التقارب الفردية تُضاف فروقاً فوق قيم الجدول الأصلي (ومنها قيم الفئات) ولا تستبدلها
    const slotIds = new Set(source.slots.map((x) => x.id));
    const liveIds = new Set(project.glyphs.map((x) => x.id));
    const live = (gid: number) => gid >= source.slots.length || (source.slots[gid].id !== null && liveIds.has(source.slots[gid].id!));
    const current = expandKerning(project.kerning ?? [], project.glyphs).flatMap((k) => {
      const a = index.get(k.left);
      const b = index.get(k.right);
      return a !== undefined && b !== undefined ? [{ first: a, second: b, value: k.value }] : [];
    });
    if (current.length || raw.GPOS) {
      const deltas = kerningDeltas(raw.GPOS ?? null, current, live);
      if (deltas === null) {
        // الأصلي غير مقروء: لا شيء استُورد منه، فالتحذير فقط إن أضاف المستخدم أزواجاً لن تُطبَّق
        if (current.length) notes?.warnings.push(t('تعذّرت قراءة جدول المواضع الأصلي، فلم تُطبَّق تعديلات التقارب وصُدّر الجدول الأصلي كما هو.'));
      } else if (deltas.length) {
        const warned = new Set<string>();
        const merged = raw.GPOS
          ? mergeKerningIntoGpos(raw.GPOS, deltas, { gdef: raw.GDEF ?? null, warn: (w) => warned.add(w) })
          : buildGpos(deltas, null);
        if (warned.has('mixedFlags')) notes?.warnings.push(t('بعض أزواج التقارب تغطيها بحوث أصلية بأعلام تجاهل علامات مختلفة، فأُخذ علم أولها لتعديلاتك. قد يختلف سلوك تلك الأزواج عبر علامات التشكيل عن الأصل.'));
        if (warned.has('markSetLost')) notes?.warnings.push(t('بحث التقارب الأصلي يستعمل مجموعة تصفية علامات غير موجودة في GDEF، فلا يمكن حفظها لتعديلاتك: ستُطبَّق دون تصفية علامات وقد تختلف النتيجة عن الأصل عبر التشكيل.'));
        if (merged) raw.GPOS = merged;
        else notes?.warnings.push(t('تعذّر دمج تعديلات التقارب في جدول المواضع الأصلي لهذا الخط (بنية غير مدعومة أو حجم يتجاوز الحد)، فصُدّر الجدول الأصلي كما هو دون تعديلاتك.'));
      }
    }
    const had = new Set(slotIds);
    // علامات التشكيل الأصلية تتموضع فوق المحارف المضافة بعد الاستيراد (بنقاط ارتكازها الجديدة وفئات الخط الأصلية)
    const labels = source.markClasses;
    const origMarks = labels && raw.GPOS ? readGposTable(raw.GPOS) : null;
    if (origMarks && labels) {
      const newBases = project.glyphs.filter((gl) => !had.has(gl.id) && gl.category !== 'diacritic' && gl.anchors.length);
      const lookups = origMarks.markLookups.flatMap((ml, k) => {
        const names = labels[k] ?? [];
        const bases = newBases
          .map((gl): { gid: number | undefined; anchors: Array<Anchor | null> } => ({ gid: index.get(gl.name), anchors: names.map((nm) => gl.anchors.find((a) => a.name === nm) ?? null) }))
          .filter((b): b is { gid: number; anchors: Array<Anchor | null> } => b.gid !== undefined && b.anchors.some(Boolean));
        return bases.length ? [{ marks: ml.marks, bases, classCount: ml.classCount }] : [];
      });
      const merged = mergeMarkBasesIntoGpos(raw.GPOS!, lookups);
      if (merged) raw.GPOS = merged;
    }
    // أشكال الحروف المضافة بعد الاستيراد (init وmedi وfina وisol وrlig) تُدمج في GSUB الأصلي دون تغيير بحوثه
    const fresh = new Set(project.glyphs.filter((g) => !had.has(g.id)).map((g) => g.name));
    const rules = rulesForBuild({ rules: projectRules(project).rules, gaps: [], mismatches: [] }).filter((r) => fresh.has(r.to));
    const gid = (n: string) => index.get(n);
    const add = {
      singles: rules.filter((r) => r.kind === 'single' && gid(r.from[0]) !== undefined && gid(r.to) !== undefined).map((r) => ({ feature: r.feature, from: gid(r.from[0])!, to: gid(r.to)! })),
      ligatures: rules.filter((r) => r.kind === 'ligature' && r.from.every((n) => gid(n) !== undefined) && gid(r.to) !== undefined).map((r) => ({ feature: r.feature, from: r.from.map((n) => gid(n)!), to: gid(r.to)! })),
    };
    if (add.singles.length || add.ligatures.length) {
      const merged = mergeRulesIntoGsub(raw.GSUB ?? new Uint8Array(0), add);
      if (merged) raw.GSUB = merged;
    }
    return injectTables(buf, raw);
  }
  // جداول الموضع (كيرننغ وتشكيل): المكتبة لا تكتبها، فنحقنها في الملف بعد البناء
  const pos = collectPositioning(project, (n) => index.get(n));
  // إن وُجدت علامات في الخط فالتقارب يتجاوزها (IgnoreMarks) كي لا يقطعه التشكيل بين حرفين
  const gpos = buildGpos(pos.pairs, pos.marks, pos.cascade, pos.markMarks, pos.markGids.length ? 0x0008 : 0, pos.cursive);
  // تصنيف العلامات في GDEF لازم لبرامج التنضيد حتى لو لم يوجد كيرننغ ولا ارتكاز
  const gdef = buildGdef(pos.markGids, glyphs.length, pos.ligGids);
  const extra: Record<string, Uint8Array> = { cmap: fastCmap };
  if (gpos) extra.GPOS = gpos;
  if (gdef) extra.GDEF = gdef;
  const gsub = pos.markGids.length ? readRawTable(buf, 'GSUB') : null;
  if (gsub) extra.GSUB = ignoreMarksInLigatures(gsub);
  return injectTables(buf, extra);
}

/* ============================================================
   من ملف إلى مشروع
   ============================================================ */

interface Cmd {
  type: string;
  x?: number;
  y?: number;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
}

const nz = (v: { x: number; y: number }) => (v.x === 0 && v.y === 0 ? null : v);

/** هل المقبضان على خط واحد تقريباً (نقطة ناعمة)؟ */
function collinear(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  const la = Math.hypot(a.x, a.y);
  const lb = Math.hypot(b.x, b.y);
  if (la === 0 || lb === 0) return false;
  const cross = Math.abs(a.x * b.y - a.y * b.x) / (la * lb);
  const dot = a.x * b.x + a.y * b.y;
  return cross < 0.02 && dot < 0;
}

/** أوامر المسار (M L C Q Z) إلى مسارات المشروع. المنحنيات التربيعية تُحوَّل إلى تكعيبية. */
export function commandsToContours(cmds: Cmd[]): Contour[] {
  const out: Contour[] = [];
  let cur: PathNode[] | null = null;

  const finish = (closed: boolean) => {
    if (!cur) return;
    let nodes = cur;
    if (closed && nodes.length > 1) {
      const f = nodes[0];
      const l = nodes[nodes.length - 1];
      if (f.x === l.x && f.y === l.y) {
        nodes[0] = { ...f, handleIn: l.handleIn };
        nodes = nodes.slice(0, -1);
      }
    }
    // نقطتان متتاليتان في الموضع نفسه (تنتجان من تحويل منحنيات الخطوط الجاهزة) تُدمجان في نقطة واحدة
    const merged: PathNode[] = [];
    for (const n of nodes) {
      const p = merged[merged.length - 1];
      if (p && p.x === n.x && p.y === n.y) merged[merged.length - 1] = { ...p, handleOut: n.handleOut };
      else merged.push(n);
    }
    if (closed && merged.length > 2) {
      const f = merged[0];
      const l = merged[merged.length - 1];
      if (f.x === l.x && f.y === l.y) {
        merged[0] = { ...f, handleIn: l.handleIn };
        merged.pop();
      }
    }
    nodes = merged.map((n) => ({
      ...n,
      kind: n.handleIn && n.handleOut && collinear(n.handleIn, n.handleOut) ? ('smooth' as const) : ('corner' as const),
    }));
    if (nodes.length >= 2) out.push({ id: uid('contour'), closed, nodes });
    cur = null;
  };
  const mk = (x: number, y: number): PathNode => ({
    id: uid('node'), x: Math.round(x), y: Math.round(y), kind: 'corner', handleIn: null, handleOut: null,
  });

  for (const c of cmds) {
    if (c.type === 'M') {
      finish(false);
      cur = [mk(c.x ?? 0, c.y ?? 0)];
    } else if (!cur) {
      continue;
    } else if (c.type === 'L') {
      cur.push(mk(c.x ?? 0, c.y ?? 0));
    } else if (c.type === 'C' || c.type === 'Q') {
      const prev = cur[cur.length - 1];
      let c1x: number, c1y: number, c2x: number, c2y: number;
      const x = c.x ?? 0;
      const y = c.y ?? 0;
      if (c.type === 'C') {
        c1x = c.x1 ?? 0; c1y = c.y1 ?? 0; c2x = c.x2 ?? 0; c2y = c.y2 ?? 0;
      } else {
        const qx = c.x1 ?? 0;
        const qy = c.y1 ?? 0;
        c1x = prev.x + ((qx - prev.x) * 2) / 3; c1y = prev.y + ((qy - prev.y) * 2) / 3;
        c2x = x + ((qx - x) * 2) / 3; c2y = y + ((qy - y) * 2) / 3;
      }
      const node = mk(x, y);
      prev.handleOut = nz({ x: Math.round(c1x - prev.x), y: Math.round(c1y - prev.y) });
      node.handleIn = nz({ x: Math.round(c2x - node.x), y: Math.round(c2y - node.y) });
      cur.push(node);
    } else if (c.type === 'Z') {
      finish(true);
    }
  }
  finish(false);
  return out;
}

function categoryOf(cp: number | null): GlyphCategory {
  if (cp === null) return 'letter';
  if ((cp >= 0x064b && cp <= 0x065f) || cp === 0x0670) return 'diacritic';
  const ch = String.fromCodePoint(cp);
  if (/\p{N}/u.test(ch)) return 'number';
  if (/\p{L}/u.test(ch)) return 'letter';
  return 'symbol';
}

function cleanName(raw: string | undefined, cp: number | null, taken: Set<string>, index: number): string {
  let n = (raw ?? '').replace(/[^A-Za-z0-9._-]/g, '');
  if (!/^[A-Za-z_]/.test(n)) n = '';
  if (!n) n = cp !== null ? `uni${cp.toString(16).toUpperCase().padStart(4, '0')}` : `glyph${index}`;
  let name = n;
  for (let i = 2; taken.has(name); i++) name = `${n}.${i}`;
  taken.add(name);
  return name;
}

export interface ImportResult {
  project: FontProject;
  notes: string[];
  imported: number;
}

export function fontToProject(font: OpenType.Font, fileName: string, rawBuffer?: ArrayBuffer): ImportResult {
  const notes: string[] = [];
  const upm = font.unitsPerEm;
  if (!(upm >= 100 && upm <= 4096)) throw new Error(t('مقياس الخط (وحدات المربع) خارج المدى المدعوم من 100 إلى 4096.'));

  const names = font.names as unknown as Record<string, Record<string, string> | undefined>;
  const pick = (key: string) => {
    const v = names[key];
    return v ? v.en ?? v.ar ?? Object.values(v)[0] : undefined;
  };
  if ((font.tables as unknown as { fvar?: unknown }).fvar) notes.push(t('هذا خط متغيّر الأوزان: استُورد الوزن الافتراضي وحده، والملف المصدَّر يكون بوزن ثابت.'));
  const familyName = pick('fontFamily') || fileName.replace(/\.[^.]+$/, '') || t('خط مستورد');
  const project = createProject(familyName, pick('designer') ?? '', pick('description') ?? '');
  project.version = parseVersion(pick('version'));
  project.info = {
    ...infoOf(project),
    subfamily: pick('fontSubfamily') || 'Regular',
    fullName: pick('fullName') ?? '',
    postScriptName: /^[A-Za-z0-9-]{1,63}$/.test(pick('postScriptName') ?? '') ? pick('postScriptName')! : '',
    copyright: pick('copyright') ?? '',
    license: pick('license') ?? '',
    licenseUrl: pick('licenseURL') ?? '',
    manufacturer: pick('manufacturer') ?? '',
    designerUrl: pick('designerURL') ?? '',
  };

  const os2 = (font.tables as unknown as { os2?: { sCapHeight?: number; sxHeight?: number; usWeightClass?: number; fsSelection?: number; usWinAscent?: number; usWinDescent?: number; ulCodePageRange1?: number; ulCodePageRange2?: number; achVendID?: string; fsType?: number } }).os2;
  const metrics: FontMetrics = {
    upm,
    ascender: Math.round(font.ascender) > 0 ? Math.round(font.ascender) : Math.round(upm * 0.8),
    descender: Math.round(font.descender) < 0 ? Math.round(font.descender) : -Math.round(upm * 0.2),
    capHeight: os2?.sCapHeight ? Math.round(os2.sCapHeight) : Math.round(upm * 0.7),
    xHeight: os2?.sxHeight ? Math.round(os2.sxHeight) : Math.round(upm * 0.5),
  };
  metrics.capHeight = Math.min(metrics.capHeight, metrics.ascender);
  const lineGap = (font.tables as unknown as { hhea?: { lineGap?: number } }).hhea?.lineGap;
  if (lineGap && lineGap > 0) metrics.lineGap = Math.min(Math.round(lineGap), upm * 4);
  metrics.xHeight = Math.min(metrics.xHeight, metrics.capHeight);
  project.metrics = metrics;
  if (typeof os2?.usWeightClass === 'number' && typeof os2.fsSelection === 'number') {
    project.os2Origin = {
      weight: os2.usWeightClass,
      fsSelection: os2.fsSelection,
      subfamily: project.info.subfamily,
      ...(typeof os2.usWinAscent === 'number' && typeof os2.usWinDescent === 'number'
        ? { win: [os2.usWinAscent, os2.usWinDescent] as [number, number], metrics: [metrics.ascender, metrics.descender] as [number, number] }
        : {}),
      ...(typeof os2.ulCodePageRange1 === 'number' ? { codePage: [os2.ulCodePageRange1, os2.ulCodePageRange2 ?? 0] as [number, number] } : {}),
      ...(typeof os2.achVendID === 'string' ? { vendor: os2.achVendID } : {}),
      ...(typeof os2.fsType === 'number' ? { fsType: os2.fsType } : {}),
    };
  }
  // سجلات الأسماء غير المُدارة تُحفظ لتعود عند التصدير
  const MANAGED = new Set(['fontFamily', 'fontSubfamily', 'uniqueID', 'fullName', 'version', 'postScriptName', 'copyright', 'license', 'licenseURL', 'manufacturer', 'designer', 'designerURL', 'description', 'preferredFamily', 'preferredSubfamily']);
  const extras: Record<string, Record<string, string>> = {};
  for (const [key, val] of Object.entries(names)) {
    if (MANAGED.has(key) || !val) continue;
    const kept = Object.fromEntries(Object.entries(val).filter(([, v]) => typeof v === 'string' && v.trim()));
    if (Object.keys(kept).length) extras[key] = kept;
  }
  if (Object.keys(extras).length) project.nameExtras = extras;
  // المحرف الافتراضي الأصلي
  const nd0 = font.glyphs.get(0);
  if (nd0 && nd0.name === '.notdef') {
    const path: NonNullable<FontProject['notdef']>['path'] = [];
    for (const c of nd0.path.commands) {
      if (c.type === 'M' || c.type === 'L') path.push([c.type, Math.round(c.x), Math.round(c.y)]);
      else if (c.type === 'C') path.push(['C', Math.round(c.x1), Math.round(c.y1), Math.round(c.x2), Math.round(c.y2), Math.round(c.x), Math.round(c.y)]);
      else if (c.type === 'Q') {
        // منحنى تربيعي (TrueType) يُحوَّل إلى تكعيبي بالنقطة الحالية
        const last = path[path.length - 1];
        const x0 = last && last.length >= 3 ? (last[last.length - 2] as number) : 0;
        const y0 = last && last.length >= 3 ? (last[last.length - 1] as number) : 0;
        path.push(['C', Math.round(x0 + (2 / 3) * (c.x1 - x0)), Math.round(y0 + (2 / 3) * (c.y1 - y0)), Math.round(c.x + (2 / 3) * (c.x1 - c.x)), Math.round(c.y + (2 / 3) * (c.y1 - c.y)), Math.round(c.x), Math.round(c.y)]);
      } else path.push(['Z']);
    }
    project.notdef = { advance: Math.round(nd0.advanceWidth ?? 0), path };
  }

  const base = coordRange(metrics);
  const k = IMPORT_LIMITS.rangeFactor;
  const range = { xMin: base.xMin * k, xMax: base.xMax * k, yMin: base.yMin * k, yMax: base.yMax * k };
  const taken = new Set<string>();
  const nameByIndex = new Map<number, string>();
  const codes = new Set<number>();
  const glyphs: Glyph[] = [];
  const rejected: Array<{ name: string; reason: 'limits' | 'range' }> = [];
  if (font.glyphs.length - 1 > IMPORT_LIMITS.maxGlyphs) {
    throw new Error(
      t('رُفض الاستيراد كاملاً: في الخط {n} محرف والحد الأقصى المدعوم {max}. لم يُنشأ أي مشروع حتى لا يكون ناقصاً.', { n: font.glyphs.length - 1, max: IMPORT_LIMITS.maxGlyphs })
    );
  }

  for (let i = 0; i < font.glyphs.length; i++) {
    const g = font.glyphs.get(i);
    if (i === 0 || g.name === '.notdef') continue;
    const cp = typeof g.unicode === 'number' && g.unicode > 0 && !codes.has(g.unicode) ? g.unicode : null;
    let contours = commandsToContours(g.path.commands as unknown as Cmd[]);
    const nodeCount = contours.reduce((s, c) => s + c.nodes.length, 0);
    if (contours.length > IMPORT_LIMITS.maxContours || nodeCount > IMPORT_LIMITS.maxNodes) {
      rejected.push({ name: g.name ?? `glyph${i}`, reason: 'limits' });
      continue;
    }
    const outside = contours.some((c) =>
      c.nodes.some((n) => n.x < range.xMin || n.x > range.xMax || n.y < range.yMin || n.y > range.yMax)
    );
    if (outside) {
      rejected.push({ name: g.name ?? `glyph${i}`, reason: 'range' });
      continue;
    }
    contours = fixDirections(contours);
    if (cp !== null) codes.add(cp);
    // باقي رموز المحرف في جدول cmap الأصلي تُحفظ بدل أن تضيع؛ ما سبق لمحرف آخر لا يتكرر
    const rawCodes = (g as unknown as { unicodes?: number[] }).unicodes ?? [];
    const also = [...new Set(rawCodes)]
      .filter((u) => Number.isInteger(u) && u > 0 && u <= 0x10ffff && u !== cp && !codes.has(u))
      .sort((a, b) => a - b);
    also.forEach((u) => codes.add(u));
    const name = cleanName(g.name ?? undefined, cp, taken, i);
    nameByIndex.set(i, name);
    const glyph = createGlyph({
      char: cp !== null ? String.fromCodePoint(cp) : name,
      name,
      unicode: cp !== null ? `U+${cp.toString(16).toUpperCase().padStart(4, '0')}` : '',
      category: categoryOf(cp),
      // الشكل من لاحقة الاسم، وإلا من رمز الشكل التقديمي (uniFE91 مبتدئ)، وإلا منفصل
      form: (() => {
        const sfx = splitName(name).suffix;
        return sfx ? FORM_OF[sfx] : cp !== null ? presentationForm(cp) ?? 'isolated' : 'isolated';
      })(),
      advanceWidth: Math.min(Math.max(0, Math.round(g.advanceWidth ?? 0)), upm * IMPORT_LIMITS.rangeFactor),
    });
    glyphs.push({ ...glyph, contours, ...(also.length ? { alsoUnicode: also.map((u) => `U+${u.toString(16).toUpperCase().padStart(4, '0')}`) } : {}) });
  }

  if (rejected.length) {
    const first = rejected.slice(0, 5).map((r) => r.name).join('، ');
    throw new Error(
      t('رُفض الاستيراد كاملاً: {n} محرف يتجاوز حدود الموارد المدعومة (أكثر من {nodes} نقطة أو {contours} مساراً في المحرف، أو إحداثيات خارج المدى)، مثل: {names}. لم يُنشأ أي مشروع حتى لا يكون ناقصاً.', {
        n: rejected.length,
        nodes: IMPORT_LIMITS.maxNodes,
        contours: IMPORT_LIMITS.maxContours,
        names: first,
      })
    );
  }
  if (!validateMetrics(metrics).isValid) notes.push(t('مقاييس الخط المستورد غير متناسقة، راجعها من نافذة المقاييس.'));
  project.glyphs = glyphs;
  // ترتيب المحارف في الملف الأصلي (بلا .notdef) ليبقى عند التصدير حتى بلا جداول تنضيد
  project.glyphOrder = glyphs.map((g) => g.id);
  if (rawBuffer) {
    // نحفظ مكان كل محرف والجداول الأصلية لنعيد كتابتها كما هي عند التصدير بلا فقد
    const idByName = new Map(glyphs.map((g) => [g.name, g.id]));
    const slots: Array<{ id: string | null; name: string; advance: number }> = [];
    for (let i = 0; i < font.glyphs.length; i++) {
      const og = font.glyphs.get(i);
      const nm = nameByIndex.get(i);
      slots.push({ id: nm ? idByName.get(nm) ?? null : null, name: og.name ?? `glyph${i}`, advance: Math.round(og.advanceWidth ?? 0) });
    }
    const tables: { GSUB?: string; GPOS?: string; GDEF?: string; gasp?: string; JSTF?: string; Silt?: string } = {};
    for (const t of ['GSUB', 'GPOS', 'GDEF'] as const) {
      const raw = readRawTable(rawBuffer, t);
      // المصدَّر ثابت الوزن: بيانات التغيّر في جداول الخط المتغيّر بلا fvar تُعطب الملف
      if (raw) tables[t] = bytesToBase64((font.tables as unknown as { fvar?: unknown }).fvar ? dropVariationData(t, raw) : raw);
    }
    for (const tag of ['gasp', 'JSTF', 'Silt'] as const) {
      const raw = readRawTable(rawBuffer, tag);
      if (raw) tables[tag] = bytesToBase64(raw);
    }
    if (tables.GSUB || tables.GPOS) {
      project.source = { slots, tables, useOriginal: true };
      notes.push(t('حُفظت جداول الصياغة الأصلية كما هي (الأشكال السياقية، التشكيل، التقارب) وستُكتب في الخط عند التصدير بلا فقد. يمكنك إيقافها من صفحة «وصل الحروف والميزات».'));
    }
  }
  const fea = readFontRules(font, nameByIndex, glyphs);
  if (fea.count > 0) {
    project.customFea = fea.text;
    notes.push(t('استُوردت {n} قاعدة من الخط إلى الكود في صفحة «وصل الحروف والميزات».', { n: fea.count }));
  } else {
    notes.push(t('لم أجد في الخط قواعد تبديل أو دمج قابلة للاستيراد.'));
  }
  if ((font.tables as unknown as { gpos?: unknown }).gpos) {
    const g = rawBuffer ? readGpos(rawBuffer) : null;
    const nameOf = (gid: number) => nameByIndex.get(gid);
    const byName = new Map(glyphs.map((x, i) => [x.name, i]));
    if (g) {
      const kerning: KernPair[] = [];
      for (const p of g.pairs) {
        const l = nameOf(p.first);
        const r = nameOf(p.second);
        if (l && r) kerning.push({ id: uid('kern'), left: l, right: r, value: p.value });
      }
      if (kerning.length) project.kerning = kerning;
      let anchored = 0;
      const glyphOf = (gid: number) => {
        const nm = nameOf(gid);
        const i = nm === undefined ? undefined : byName.get(nm);
        return i === undefined ? undefined : glyphs[i];
      };
      const midY = (gl: Glyph) => {
        const ys = gl.contours.flatMap((c) => c.nodes.map((nd) => nd.y));
        return ys.length ? (Math.min(...ys) + Math.max(...ys)) / 2 : undefined;
      };
      // فئات العلامات تُسمّى بالهندسة لا برقمها: علامة تقع نقطة ارتكازها أسفل منتصف رسمها تعلو القاعدة (top) وإلا تحتها (bottom)
      const labelsFor = (ml: ReadMarkLookup): string[] => {
        const used = new Set<string>();
        return Array.from({ length: ml.classCount }, (_, c) => {
          let up = 0;
          let down = 0;
          for (const m of ml.marks) {
            if (m.cls !== c) continue;
            const gl = glyphOf(m.gid);
            const mid = gl ? midY(gl) : undefined;
            if (mid === undefined) continue;
            if (m.y < mid) up++;
            else down++;
          }
          let label = up === 0 && down === 0 ? `mark${c}` : up > down ? 'top' : 'bottom';
          if (used.has(label)) label = `mark${c}`;
          used.add(label);
          return label;
        });
      };
      const classLabels = g.markLookups.map(labelsFor);
      const put = (gl: Glyph | undefined, name: string, pt: Anchor, mark: boolean) => {
        if (!gl || gl.anchors.some((a) => a.name === name)) return;
        gl.anchors = [...gl.anchors, { id: uid('anchor'), name, x: pt.x, y: pt.y }];
        if (mark) gl.category = 'diacritic';
        anchored++;
      };
      g.markLookups.forEach((ml, k) => {
        ml.marks.forEach((m) => put(glyphOf(m.gid), classLabels[k][m.cls] ?? `mark${m.cls}`, m, true));
        ml.bases.forEach((b) => b.anchors.forEach((a, c) => a && put(glyphOf(b.gid), classLabels[k][c], a, false)));
      });
      if (project.source && classLabels.length) project.source.markClasses = classLabels;
      if (kerning.length) notes.push(t('استُوردت {n} قاعدة مسافة بين أزواج المحارف.', { n: kerning.length }));
      if (anchored) notes.push(t('استُوردت {n} نقطة ارتكاز لتموضع التشكيل.', { n: anchored }));
      if (g.skipped) notes.push(
        project.source
          ? t('قواعد المسافات المكتوبة بصيغة الفئات محفوظة وستبقى في الخط المصدَّر. لا تظهر في قائمة الأزواج، وتظهر قيمتها حين تختار الحرفين في «المسافات».')
          : t('بعض قواعد المسافات مكتوبة بصيغة الفئات ولا تُستورد بعد.')
      );
    }
    if (!g || (g.pairs.length === 0 && g.markLookups.length === 0)) {
      notes.push(t('قواعد المواضع في الخط الأصلي بصيغة غير مدعومة للاستيراد، فلم تُستورد.'));
    }
  }
  return { project, notes, imported: glyphs.length };
}

/** يقرأ قواعد التبديل المفرد والدمج من جدول GSUB ويكتبها بصيغة FEA. القواعد المطابقة للتلقائية تُستبعد. */
export function readFontRules(
  font: OpenType.Font,
  nameByIndex: Map<number, string>,
  glyphs: Glyph[]
): { text: string; count: number } {
  const gsub = font.tables.gsub as unknown as { scripts?: Array<{ tag: string }>; features?: Array<{ tag: string }> } | undefined;
  if (!gsub?.features || !gsub.scripts) return { text: '', count: 0 };
  const sub = font.substitution as unknown as {
    getSingle(f: string, s: string, l: string): Array<{ sub: number; by: number }>;
    getLigatures(f: string, s: string, l: string): Array<{ sub: number[]; by: number }>;
  };
  const okName = (n: string | undefined): n is string => !!n && /^[^\s;{}#'[\]]+$/.test(n);
  const auto = new Set(computeFeatures(glyphs).rules.map((r) => `${r.feature}|${r.from.join(' ')}|${r.to}`));
  const tags = [...new Set(gsub.features.map((f) => f.tag))].sort();
  const seen = new Set<string>();
  const byTag = new Map<string, Rule[]>();

  const add = (tag: string, from: number[], to: number) => {
    const f = from.map((i) => nameByIndex.get(i));
    const t = nameByIndex.get(to);
    if (!f.every(okName) || !okName(t)) return;
    const names = f as string[];
    const key = `${tag}|${names.join(' ')}`;
    if (seen.has(key) || auto.has(`${key}|${t}`)) return;
    seen.add(key);
    const list = byTag.get(tag) ?? [];
    list.push({ feature: tag, kind: names.length === 1 ? 'single' : 'ligature', from: names, to: t });
    byTag.set(tag, list);
  };

  for (const tag of tags) {
    for (const script of gsub.scripts) {
      try {
        for (const r of sub.getSingle(tag, script.tag, 'dflt')) add(tag, [r.sub], r.by);
        for (const r of sub.getLigatures(tag, script.tag, 'dflt')) add(tag, r.sub, r.by);
      } catch {
        /* نص لا يحوي هذه الميزة */
      }
    }
  }

  let count = 0;
  const blocks: string[] = [];
  for (const tag of tags) {
    const rules = byTag.get(tag);
    if (!rules?.length) continue;
    count += rules.length;
    blocks.push(`feature ${tag} {\n${rules.map((r) => `    ${ruleToFea(r)}`).join('\n')}\n} ${tag};`);
  }
  return { text: blocks.join('\n\n'), count };
}

/** ينتظر اكتمال تهيئة وحدة الضغط (قد تكتمل قبل أن نصل إليها، فلا نعتمد على الحدث وحده). */
function emReady(em: { calledRun?: boolean; onRuntimeInitialized?: () => void }): Promise<void> {
  return new Promise((resolve, reject) => {
    if (em.calledRun) {
      resolve();
      return;
    }
    const timer = setTimeout(() => reject(new Error(t('تعذّر تشغيل وحدة الضغط.'))), 20000);
    const prev = em.onRuntimeInitialized;
    em.onRuntimeInitialized = () => {
      clearTimeout(timer);
      prev?.();
      resolve();
    };
  });
}

/** WOFF2 للويب: وحدات الضغط والفك تُحمَّل عند الحاجة فقط. */
export async function toWoff2(buf: ArrayBuffer): Promise<Uint8Array> {
  const mod = await import('../vendor/woff2/compress_binding.js');
  const em = (mod as { default?: typeof mod.default }).default ?? (mod as unknown as typeof mod.default);
  await emReady(em);
  const out = em.compress(new Uint8Array(buf));
  if (out === false) throw new Error(t('فشل تحويل الخط إلى WOFF2.'));
  return out;
}

async function fromWoff2(buf: ArrayBuffer): Promise<Uint8Array> {
  const mod = await import('../vendor/woff2/decompress_binding.js');
  const em = (mod as { default?: typeof mod.default }).default ?? (mod as unknown as typeof mod.default);
  await emReady(em);
  const out = em.decompress(new Uint8Array(buf));
  if (out === false) throw new Error(t('فشل فك WOFF2.'));
  return out;
}

const isWoff2 = (buf: ArrayBuffer) => {
  const b = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  return b.length === 4 && b[0] === 0x77 && b[1] === 0x4f && b[2] === 0x46 && b[3] === 0x32;
};

export async function importFontBuffer(buf: ArrayBuffer, fileName: string): Promise<ImportResult> {
  if (isWoff2(buf)) {
    try {
      const raw = await fromWoff2(buf);
      buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
    } catch {
      throw new Error(t('تعذّرت قراءة ملف WOFF2. الملف تالف.'));
    }
  }
  const ot = await loadOpenType();
  let font: OpenType.Font;
  try {
    font = ot.parse(buf);
  } catch {
    throw new Error(t('تعذّرت قراءة الملف. المدعوم هو OTF وTTF وWOFF وWOFF2، وهذا الملف تالف أو بصيغة أخرى.'));
  }
  return fontToProject(font, fileName, buf);
}
