import React, { useMemo, useState } from 'react';
import { Minus, Plus, Trash2 } from 'lucide-react';
import { isRtl, t, tx } from '../i18n';
import { useLiveFont } from './useLiveFont';
import { type FontProject, type Glyph, type KernPair } from '../types/font';
import { boundsOf, setLsb, setRsb, type Snapshot } from '../utils/pathEdit';
import { resolveAll, resolveGlyph } from '../utils/composites';
import { glyphFillPath } from '../utils/pathGeometry';
import { shapeLine } from '../utils/shapeLine';
import { needsOf } from '../utils/needs';
import { base64ToBytes, classKernValue } from '../utils/gpos';
import { expandKerning, similarLetters } from '../utils/kernGroups';
import { uid } from '../utils/fontLogic';
import { Button } from './ui/Button';

export const MAX_KERN_PAIRS = 2000;
const STEP = 10;
const icon = 'h-4 w-4 stroke-[1.5]';

/** رقم بزرّي إنقاص وزيادة. يُطبَّق المكتوب عند Enter أو مغادرة الحقل. */
const Stepper: React.FC<{ label: string; value: number; onChange: (n: number) => void }> = ({ label, value, onChange }) => (
  <div className="flex items-center justify-between gap-2">
    <span className="text-sm">{label}</span>
    <div className="flex items-center gap-1.5">
      <Button icon title={t('إنقاص')} onClick={() => onChange(value - STEP)}>
        <Minus className={icon} />
      </Button>
      <input
        key={value}
        dir="ltr"
        inputMode="numeric"
        aria-label={label}
        defaultValue={value}
        className="field w-20 text-center font-mono"
        onBlur={(e) => {
          const n = Number(e.currentTarget.value.trim());
          if (e.currentTarget.value.trim() && Number.isFinite(n) && Math.round(n) !== value) onChange(Math.round(n));
          else e.currentTarget.value = String(value);
        }}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
      <Button icon title={t('زيادة')} onClick={() => onChange(value + STEP)}>
        <Plus className={icon} />
      </Button>
    </div>
  </div>
);

export const SpacingView: React.FC<{
  project: FontProject;
  text: string;
  onText: (text: string) => void;
  onKerning: (kerning: KernPair[]) => void;
  onUpdateGlyph: (id: string, updater: (g: Glyph) => Glyph) => void;
}> = ({ project, text, onText, onKerning, onUpdateGlyph }) => {
  const m = project.metrics;
  const glyphs = useMemo(() => resolveAll(project), [project.glyphs]);
  const kerning = project.kerning ?? [];
  const live = useLiveFont(project, !!project.source?.useOriginal);
  const line = useMemo(() => shapeLine(text, glyphs, project.kerning, m.upm / 4), [text, glyphs, project.kerning, m.upm]);
  // ما يظهر في السطر هنا لكنه لن يعمل في الملف المصدَّر حتى يُرسم أصله
  const needs = useMemo(() => [...new Set(line.items.flatMap((i) => needsOf(project, i.glyph).map((n) => n.label)))], [line, project]);
  const [picked, setPicked] = useState(0);

  const ordered = useMemo(() => [...line.items].sort((a, b) => a.order - b.order), [line]);
  const at = Math.min(picked, ordered.length - 1);
  const current = ordered[at];
  const next = ordered[at + 1]?.spaced ? undefined : ordered[at + 1];
  const glyph = current?.glyph;
  const source = glyph ? project.glyphs.find((g) => g.id === glyph.id) : undefined;
  const bounds = glyph ? boundsOf(glyph.contours) : null;
  const own = glyph && next ? kerning.find((k) => k.left === glyph.name && k.right === next.glyph.name) : undefined;
  // قيمة ورثها هذا الزوج من زوج مشابه
  const inherited = !own && glyph && next ? expandKerning(kerning, glyphs).find((k) => k.left === glyph.name && k.right === next.glyph.name) : undefined;
  const pair = own ?? inherited;
  // قيمة الفئات من الخط الأصلي: تبقى في الملف، وما يُضبط هنا يُضاف فوقها
  const classValue = useMemo(() => {
    const src = project.source;
    if (!src?.useOriginal || !src.tables.GPOS || !glyph || !next) return 0;
    const gid = (id: string) => src.slots.findIndex((s) => s.id === id);
    const a = gid(glyph.id);
    const b = gid(next.glyph.id);
    return a < 0 || b < 0 ? 0 : classKernValue(base64ToBytes(src.tables.GPOS), a, b);
  }, [project.source, glyph?.id, next?.glyph.id]);

  const setSide = (fn: typeof setLsb, value: number) => {
    if (!source) return;
    const locked = source.components?.length ? resolveGlyph(project, { ...source, contours: [] }).contours : undefined;
    onUpdateGlyph(source.id, (g) => {
      const snap: Snapshot = { contours: g.contours, advanceWidth: g.advanceWidth, anchors: g.anchors, components: g.components };
      const res = fn(snap, value, m, locked);
      return res ? { ...g, ...res } : g;
    });
  };
  const setKern = (value: number) => {
    if (!glyph || !next) return;
    const v = Math.max(-m.upm, Math.min(m.upm, value));
    // الصفر يحذف الزوج، إلا إن كان استثناءً من قيمة موروثة أو يحمل «على المتشابهة»
    const keep = !!inherited || !!(own?.similarLeft || own?.similarRight);
    if (own) onKerning(v === 0 && !keep ? kerning.filter((k) => k.id !== own.id) : kerning.map((k) => (k.id === own.id ? { ...k, value: v } : k)));
    else if ((v !== 0 || inherited) && kerning.length < MAX_KERN_PAIRS) onKerning([...kerning, { id: uid('kern'), left: glyph.name, right: next.glyph.name, value: v }]);
  };
  const similar = (side: 'similarLeft' | 'similarRight', of: Glyph) => {
    const others = similarLetters(of);
    if (!others.length) return null;
    // يظهر قبل ضبط أي مسافة أيضاً: تفعيله ينشئ الزوج بقيمته الحالية
    const toggle = (on: boolean) => {
      if (!own) {
        if (on && glyph && next && kerning.length < MAX_KERN_PAIRS) onKerning([...kerning, { id: uid('kern'), left: glyph.name, right: next.glyph.name, value: inherited?.value ?? 0, [side]: true }]);
        return;
      }
      const changed = { ...own, [side]: on };
      const empty = changed.value === 0 && !changed.similarLeft && !changed.similarRight && !inherited;
      onKerning(empty ? kerning.filter((k) => k.id !== own.id) : kerning.map((k) => (k.id === own.id ? changed : k)));
    };
    return (
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={!!own?.[side]} onChange={(e) => toggle(e.target.checked)} />
        <span>{t('ومثله: {list}', { list: others.join(t('، ')) })}</span>
      </label>
    );
  };

  const pad = m.upm * 0.15;
  const top = m.ascender + pad;
  const height = m.ascender - m.descender + pad * 2;
  const width = Math.max(line.width, m.upm) + pad * 2;

  return (
    <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <input
          value={text}
          onChange={(e) => {
            onText(e.target.value);
            setPicked(0);
          }}
          placeholder={t('اكتب نص التجربة')}
          aria-label={t('نص التجربة')}
          dir="auto"
          className="field h-12 text-base"
        />
        <div dir="ltr" className="overflow-x-auto rounded-2xl bg-surface">
          <svg data-testid="spacing-line" viewBox={`${-pad} ${-top} ${width} ${height}`} className="block h-56 w-full sm:h-72">
            <line x1={-pad} x2={width} y1={0} y2={0} className="stroke-ink" strokeOpacity="0.2" strokeWidth={m.upm / 500} />
            {line.items.map((it) => {
              const on = it === current;
              return (
                <g
                  key={it.order}
                  transform={`translate(${it.x},${-(it.y ?? 0)})`}
                  role="button"
                  aria-label={it.glyph.name}
                  aria-pressed={on}
                  onClick={() => setPicked(ordered.indexOf(it))}
                  className="cursor-pointer"
                >
                  <rect y={-m.ascender} width={Math.max(it.glyph.advanceWidth, 1)} height={m.ascender - m.descender} className={on ? 'fill-sand/60' : 'fill-transparent'} />
                  {it.glyph.contours.length > 0 ? (
                    <path d={glyphFillPath(it.glyph.contours)} transform="scale(1,-1)" className="fill-ink" />
                  ) : (
                    <text x={it.glyph.advanceWidth / 2} y={-m.upm * 0.15} textAnchor="middle" fontSize={m.upm * 0.4} className="fill-ink/30">
                      {it.glyph.char}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
        {live && text.trim() !== '' && (
          <div className="rounded-2xl bg-surface px-3 py-2">
            <p className="text-xs text-ink-soft">{t('كما يظهر في الخط')}</p>
            <p data-testid="live-line" dir="auto" className="overflow-x-auto whitespace-nowrap text-4xl leading-loose" style={{ fontFamily: live }}>
              {text}
            </p>
          </div>
        )}
        {needs.length > 0 && (
          <p role="alert" className="rounded-2xl bg-sand/40 px-3 py-2 text-xs">
            {t('لن يعمل في الخط المصدَّر حتى ترسم: {list}', { list: needs.join(t('، ')) })}
          </p>
        )}
        {line.missing.length > 0 && <p className="text-xs text-ink-soft">{t('غير موجود في الخط: {list}', { list: line.missing.join(' ') })}</p>}
      </div>

      <div className="flex flex-col gap-3 lg:w-80 lg:shrink-0">
        {!glyph && <p className="py-6 text-center text-sm text-ink-soft">{t('اكتب حروفاً رسمتها لتضبط مسافاتها.')}</p>}
        {glyph && (
          <section className="flex flex-col gap-2.5 rounded-2xl bg-surface p-3">
            <h2 className="text-sm">
              {tx('الحرف {name}', { name: <span dir="ltr" className="font-mono text-xs text-ink-soft">{glyph.name}</span> })}
            </h2>
            {bounds ? (
              <>
                <Stepper label={t('فراغ اليمين')} value={glyph.advanceWidth - Math.round(bounds.xMax)} onChange={(v) => setSide(setRsb, v)} />
                <Stepper label={t('فراغ اليسار')} value={Math.round(bounds.xMin)} onChange={(v) => setSide(setLsb, v)} />
              </>
            ) : (
              <Stepper label={t('العرض')} value={glyph.advanceWidth} onChange={(v) => source && onUpdateGlyph(source.id, (g) => ({ ...g, advanceWidth: Math.max(0, v) }))} />
            )}
          </section>
        )}
        {glyph && next && (
          <section className="flex flex-col gap-2.5 rounded-2xl bg-sand/40 p-3">
            <h2 className="text-sm">
              {t('بين هذين الحرفين')}{' '}
              <span dir={isRtl() ? 'rtl' : 'ltr'} className="font-heading">
                {glyph.char} · {next.glyph.char}
              </span>
            </h2>
            <Stepper label={t('المسافة')} value={pair?.value ?? 0} onChange={setKern} />
            {classValue !== 0 && <p className="text-xs text-ink-soft">{t('من الخط الأصلي: {n}. ما تضبطه هنا يُضاف فوقها.', { n: classValue })}</p>}
            {inherited && <p className="text-xs text-ink-soft">{t('قيمة موروثة من زوج مشابه، وتعديلها يخصّ هذين فقط.')}</p>}
            {similar('similarLeft', glyph)}
            {similar('similarRight', next.glyph)}
          </section>
        )}
        {kerning.length > 0 && (
          <section className="rounded-2xl bg-surface p-3">
            <h2 className="mb-1 text-sm">{t('الأزواج المضبوطة ({n})', { n: kerning.length })}</h2>
            <ul className="max-h-48 overflow-y-auto">
              {kerning.map((k) => (
                <li key={k.id} className="flex items-center gap-2">
                  <span dir="ltr" className="min-w-0 flex-1 truncate font-mono text-xs">
                    {k.left} · {k.right}
                  </span>
                  <span dir="ltr" className="font-mono text-xs">{k.value}</span>
                  <Button variant="quiet" icon title={t('حذف الزوج')} onClick={() => onKerning(kerning.filter((x) => x.id !== k.id))}>
                    <Trash2 className={icon} />
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
};
