import React, { useMemo, useRef, useState } from 'react';
import { VirtualGrid } from './VirtualGrid';
import {
  Circle,
  CircleDot,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  FileDown,
  FileUp,
  FlipHorizontal2,
  FlipVertical2,
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalDistributeCenter,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalDistributeCenter,
  Hand,
  Maximize2,
  Minimize2,
  Maximize,
  MousePointer2,
  MoveHorizontal,
  Pencil,
  Scissors,
  Spline,
  Eye,
  Anchor,
  PenTool,
  Redo2,
  RotateCcw,
  RotateCw,
  Shapes,
  Square,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { isRtl, t } from '../../i18n';
import { type AnchorPoint, type Guide, type FontMetrics, type FontProject, type Glyph, type NewGlyphData } from '../../types/font';
import { uid } from '../../utils/fontLogic';
import { ANCHOR_LABEL } from '../../utils/labels';
import { DrawingAids, findGlyph, type Neighbors, type Trace } from './DrawingAids';
import { boundsOf, GRID_SIZES } from '../../utils/pathEdit';
import { defaultAnchorPos, type InkBox } from '../../utils/anchorDefaults';
import { downloadTextFile } from '../../utils/download';
import { glyphToSvg, svgToGlyph } from '../../utils/svgGlyph';
import { arabicName } from '../../utils/searchNames';
import { inheritedAnchors, resolveAll, resolveGlyph } from '../../utils/composites';
import { FORM_LABEL } from '../../utils/labels';
import { Button } from '../ui/Button';
import { Dropdown, MenuDivider, MenuItem, MenuLabel } from '../ui/Dropdown';
import { GlyphThumb } from '../GlyphThumb';
import { ComponentsMenu } from './ComponentsMenu';
import { GlyphPreview } from './GlyphPreview';
import { isReady } from '../../utils/glyphLogic';
import { markBase } from '../../utils/markBase';
import { needsOf } from '../../utils/needs';
import { buildSections } from '../../utils/slots';
import { StudioCanvas, type ViewOptions } from './StudioCanvas';
import { useStudioEditor, type SelectMode, type ToolId } from './useStudioEditor';
import { useViewport } from './useViewport';

interface StudioScreenProps {
  project: FontProject;
  glyph: Glyph;
  onSelectGlyph: (glyphId: string) => void;
  /** ينشئ محرف خانة فارغة ويفتحه. */
  onCreateGlyph: (data: NewGlyphData) => void;
  onUpdateGlyph: (updater: (g: Glyph) => Glyph) => void;
  onUpdateProject: (patch: Partial<FontProject>) => void;
  onBack: () => void;
}

const ZOOM_PRESETS = [25, 50, 100, 200];

const SELECT_MODES: Array<{ id: SelectMode; label: string; hint: string }> = [
  { id: 'replace', label: t('تحديد عادي'), hint: t('كل تحديد جديد يستبدل السابق') },
  { id: 'add', label: t('جمع إلى المحدد'), hint: t('يبقى السابق ويُضاف الجديد') },
  { id: 'subtract', label: t('طرح من المحدد'), hint: t('ما تحدده يُزال من المحدد') },
];

const BackIcon = isRtl() ? ArrowRight : ArrowLeft;
const PrevIcon = isRtl() ? ChevronRight : ChevronLeft;
const NextIcon = isRtl() ? ChevronLeft : ChevronRight;
const icon = 'h-4 w-4 stroke-[1.5]';

const TOOLS: Array<{ id: ToolId; label: string; key: string; Icon: typeof PenTool }> = [
  { id: 'select', label: t('تحديد'), key: 'V', Icon: MousePointer2 },
  { id: 'pen', label: t('قلم'), key: 'P', Icon: PenTool },
  { id: 'hand', label: t('اليد'), key: 'H', Icon: Hand },
];

/** حقل رقمي: يُطبَّق عند Enter أو مغادرة الحقل، وإن كانت القيمة غير صالحة يرجع القديم. */
const NumberInput: React.FC<{ value: number | null; onCommit: (n: number) => void; className?: string }> = ({ value, onCommit, className = '' }) => (
  <input
    key={value ?? 'none'}
    dir="ltr"
    inputMode="numeric"
    disabled={value === null}
    defaultValue={value ?? ''}
    className={`field text-center font-mono ${className}`}
    onBlur={(e) => {
      const raw = e.currentTarget.value.trim();
      const n = Number(raw);
      if (value !== null && raw !== '' && Number.isFinite(n) && n !== value) onCommit(n);
      else e.currentTarget.value = value === null ? '' : String(value);
    }}
    onKeyDown={(e) => {
      if (e.key === 'Enter') e.currentTarget.blur();
    }}
  />
);

type FieldProps = { label: string; value: number | null; onCommit: (n: number) => void };

/** صف داخل قائمة. */
const NumberRow: React.FC<FieldProps> = ({ label, ...rest }) => (
  <label className="flex items-center justify-between gap-3 rounded-xl px-2 py-1.5 text-xs">
    <span>{label}</span>
    <NumberInput {...rest} className="h-8 w-24" />
  </label>
);

/** خانة ظاهرة دائماً بجانب اللوحة. */
const Field: React.FC<FieldProps> = ({ label, ...rest }) => (
  <label className="flex min-w-0 items-center gap-1 text-xs text-ink-soft lg:flex-col lg:gap-0.5">
    <span className="shrink-0">{label}</span>
    <NumberInput {...rest} className="h-9 w-full min-w-0 text-ink" />
  </label>
);

/** تدوير وتحجيم بقيم دقيقة. المربع يمثل صندوق المحدد، والنقطة المملوءة هي مركز الدوران والتحجيم. */
/** موضع ابتدائي معقول لنقطة ارتكاز جاهزة، يسحبها المستخدم بعده. */
function defaultAnchor(name: string, glyph: Glyph, m: FontMetrics, ink: InkBox | null): AnchorPoint {
  const [x, y] = defaultAnchorPos(name, glyph.category === 'diacritic', glyph.advanceWidth, m, ink);
  return { id: uid('anchor'), name, x, y };
}

const MAX_GUIDES = 12;

const PrecisePanel: React.FC<{
  snap: boolean;
  onApply: (o: { rotate: number; scaleX: number; scaleY: number; ix: number; iy: number }) => void;
}> = ({ snap, onApply }) => {
  // مع الالتصاق بالشبكة يبدأ المركز عند الركن السفلي الأيسر ليبقى الرسم على التقاطعات
  const [pv, setPv] = useState<[number, number]>(snap ? [0, 0] : [1, 1]);
  const [rot, setRot] = useState('0');
  const [sw, setSw] = useState('100');
  const [sh, setSh] = useState('100');
  const field = (label: string, v: string, set: (x: string) => void) => (
    <label className="flex items-center justify-between gap-2 text-xs">
      <span>{label}</span>
      <input
        dir="ltr"
        inputMode="decimal"
        value={v}
        onChange={(e) => set(e.target.value)}
        className="field w-20 text-center font-mono"
        style={{ height: 30 }}
      />
    </label>
  );
  return (
    <div className="space-y-2 px-2 pb-1">
      <div className="flex items-center gap-3">
        <div className="flex shrink-0 flex-col items-center gap-1">
          <div dir="ltr" className="relative h-12 w-12 rounded-md border border-ink/40" title={t('مركز الدوران والتحجيم')}>
            {[0, 1, 2].flatMap((ix) =>
              [0, 1, 2].map((iy) => (
                <button
                  key={`${ix}${iy}`}
                  type="button"
                  aria-label={t('مركز الدوران')}
                  onClick={() => setPv([ix, iy])}
                  style={{ left: `${ix * 50}%`, top: `${(2 - iy) * 50}%` }}
                  className={`absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border ${
                    pv[0] === ix && pv[1] === iy ? 'border-ink bg-ink' : 'border-ink/40 bg-paper'
                  }`}
                />
              ))
            )}
          </div>
          <span className="text-[10px] text-ink-soft">{t('المركز')}</span>
        </div>
        <div className="min-w-0 flex-1 space-y-1.5">
          {field(t('دوران °'), rot, setRot)}
          {field(t('العرض %'), sw, setSw)}
          {field(t('الارتفاع %'), sh, setSh)}
        </div>
      </div>
      <Button
        variant="secondary"
        className="w-full"
        onClick={() => onApply({ rotate: Number(rot), scaleX: Number(sw), scaleY: Number(sh), ix: pv[0], iy: pv[1] })}
      >
        {t('تطبيق')}
      </Button>
    </div>
  );
};

const StudioInner: React.FC<StudioScreenProps> = ({
  project,
  glyph,
  onSelectGlyph,
  onCreateGlyph,
  onUpdateGlyph,
  onBack,
}) => {
  const { metrics } = project;
  // خطوة الأسهم عند إيقاف الشبكة
  const nudgeStep = 10;
  const [showList, setShowList] = useState(() => {
    try {
      return localStorage.getItem('font-studio:side-list') !== '0';
    } catch {
      return true;
    }
  });
  const toggleList = () =>
    setShowList((v) => {
      try {
        localStorage.setItem('font-studio:side-list', v ? '0' : '1');
      } catch {
        /* لا يضر */
      }
      return !v;
    });
  const [aidsOpen, setAidsOpen] = useState(false);
  const [scalePct, setScalePct] = useState(10);
  const [roundRadius, setRoundRadius] = useState(40);
  const [neighbors, setNeighbors] = useState<Neighbors>({ left: '', right: '' });
  const [traces, setTraces] = useState<Record<string, Trace>>(traceStore);
  const trace = traces[glyph.id] ?? null;
  const setTrace = (t: Trace | null) =>
    setTraces((all) => {
      const next = { ...all };
      if (t) next[glyph.id] = t;
      else delete next[glyph.id];
      if (all[glyph.id] && all[glyph.id].url !== t?.url) URL.revokeObjectURL(all[glyph.id].url);
      traceStore = next;
      try {
        localStorage.setItem(TRACE_KEY, JSON.stringify(next));
      } catch {
        /* السعة ممتلئة: تبقى الصور ما دامت الصفحة مفتوحة */
      }
      return next;
    });
  // للعرض فقط: المحارف بمساراتها الفعلية (بمكوّناتها)، فيطابق ما يُرى ما يُصدَّر
  const viewGlyphs = useMemo(() => resolveAll(project), [project.glyphs]);
  // ترتيب التنقل مثل ترتيب الشبكة: كل حرف تليه أشكاله
  const ordered = useMemo(() => {
    const { sections, others } = buildSections(viewGlyphs);
    const all = [...sections.arabic, ...sections.latin, ...sections.digits, ...sections.symbols, ...others];
    return [...new Set(all.flatMap((slot) => (slot.forms ? slot.forms.map((f) => f.glyph) : [slot.glyph])).filter((g): g is Glyph => !!g))];
  }, [viewGlyphs]);
  const glyphIndex = ordered.findIndex((g) => g.id === glyph.id);
  const [find, setFind] = useState('');
  const found = useMemo(() => {
    const q = find.trim().toLowerCase();
    return q ? ordered.filter((g) => g.name.toLowerCase().includes(q) || g.char === q || arabicName(g).includes(q)) : ordered;
  }, [ordered, find]);
  const lockedContours = useMemo(
    () => (glyph.components?.length ? resolveGlyph(project, { ...glyph, contours: [] }).contours : undefined),
    [project.glyphs, glyph.components]
  );
  // ارتكازات موروثة من أول مكوّن: تُعرض مقفلة، وارتكاز المحرف الخاص بالاسم نفسه يتغلب عليها
  const inherited = useMemo(() => inheritedAnchors(project, glyph), [project.glyphs, glyph.components, glyph.anchors]);
  const neighborGlyphs = useMemo(
    () => ({ left: findGlyph(viewGlyphs, neighbors.left), right: findGlyph(viewGlyphs, neighbors.right) }),
    [viewGlyphs, neighbors]
  );
  // يُحسب عند فتح العلامة فقط، حتى لا يتحرك الحرف تحتها أثناء الرسم
  const under = useMemo(() => markBase(glyph, viewGlyphs, metrics), [glyph.id]);
  const clampInt = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(n)));
  const svgInput = useRef<HTMLInputElement>(null);

  const [options, setOptions] = useState<ViewOptions>({
    grid: true,
    metrics: true,
    nodes: true,
    anchors: true,
    direction: false,
    guides: true,
  });
  const toggle = (key: keyof ViewOptions) => setOptions((o) => ({ ...o, [key]: !o[key] }));
  const [showPreview, setShowPreview] = useState(false);
  const setGuides = (fn: (all: Guide[]) => Guide[]) => onUpdateGlyph((g) => ({ ...g, guides: fn(g.guides ?? []) }));
  const addGuide = (axis: 'h' | 'v', pos: number) => {
    if ((glyph.guides ?? []).length >= MAX_GUIDES) return editor.notify(t('الحد الأقصى {n} خطاً للمحرف الواحد.', { n: MAX_GUIDES }));
    if (!options.guides) toggle('guides');
    setGuides((all) => [...all, { id: uid('guide'), axis, pos: Math.round(pos) }]);
  };

  // الصندوق الذي تُحسب منه الملاءمة: العرض الكامل أفقياً والمقاييس رأسياً
  // حدود الرسم الفعلي: مسارات المحرف مع مسارات مكوّناته
  const bounds = useMemo(() => boundsOf(lockedContours ? [...glyph.contours, ...lockedContours] : glyph.contours), [glyph.contours, lockedContours]);
  const fitBox = useMemo(
    () => ({
      xMin: Math.min(0, bounds?.xMin ?? 0),
      xMax: Math.max(glyph.advanceWidth, bounds?.xMax ?? 0),
      yMin: metrics.descender,
      yMax: metrics.ascender,
    }),
    [bounds, glyph.advanceWidth, metrics.ascender, metrics.descender]
  );

  // من يملك المؤشر الواحد: اللوحة (تحريك) أم الأداة. يضبطه الكانفاس عند كل ضغطة.
  const panMode = useRef(false);
  const viewport = useViewport({ fitBox, fitKey: glyph.id, shouldPan: () => panMode.current });
  const editor = useStudioEditor({
    glyph,
    metrics,
    scale: viewport.view.scale,
    onUpdateGlyph,
    lockedOf: (components) => (components?.length ? resolveGlyph(project, { ...glyph, contours: [], components }).contours : []),
  });

  const toggleGrid = () => {
    editor.setSnapGrid(!options.grid);
    toggle('grid');
  };

  const onSvgFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const res = svgToGlyph(await file.text(), metrics);
    if (res.ok === false) {
      editor.notify(res.error);
      return;
    }
    editor.importContours(res.contours, res.advanceWidth, false);
  };
  const pickSvg = () => svgInput.current?.click();

  const hasSelection = editor.selection.size > 0;
  const selPoint = (() => {
    if (editor.selection.size === 0) return null;
    for (const c of glyph.contours) for (const n of c.nodes) if (editor.selection.has(n.id)) return n;
    return null;
  })();
  const hasDrawing = glyph.contours.length > 0;
  const lsb = bounds ? Math.round(bounds.xMin) : null;
  const rsb = bounds ? glyph.advanceWidth - Math.round(bounds.xMax) : null;

  const fields = (
    <>
      <Field label={t('يمين')} value={rsb} onCommit={editor.changeRsb} />
      <Field label={t('العرض')} value={glyph.advanceWidth} onCommit={editor.setAdvance} />
      <Field label={t('يسار')} value={lsb} onCommit={editor.changeLsb} />
    </>
  );

  // أشكال الحرف الحالي، للتنقل بينها من قائمة الحروف
  const slots = buildSections(project.glyphs).sections.arabic;
  const forms = slots.find((s) => s.forms?.some((f) => f.glyph?.id === glyph.id))?.forms;
  const strays = glyph.contours.filter((c) => c.nodes.length === 1).length;
  const needs = isReady(viewGlyphs.find((g) => g.id === glyph.id) ?? glyph) ? needsOf(project, glyph) : [];

  return (
    <div className="fixed inset-0 z-40 flex flex-col gap-2 bg-paper-deep p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      <header className="flex shrink-0 items-center gap-1 rounded-2xl border border-ink/10 bg-surface px-1.5 py-1 shadow-md">
        <Button variant="quiet" icon title={t('الرجوع إلى المشروع')} onClick={onBack}>
          <BackIcon className={icon} />
        </Button>
        <div className="flex min-w-0 items-center">
          <Button variant="quiet" icon title={t('الحرف السابق')} disabled={glyphIndex <= 0} onClick={() => onSelectGlyph(ordered[glyphIndex - 1].id)}>
            <PrevIcon className={icon} />
          </Button>
          <Dropdown label={`${glyph.char || glyph.name} · ${FORM_LABEL[glyph.form]}`} labelOnMobile width={340} placement="bottom">
            {(close) => (
              <>
              {forms && (
                <div data-testid="letter-forms" className="grid grid-cols-4 gap-1 border-b border-ink/10 p-1">
                  {forms.map((f) => (
                    <Button
                      key={f.form}
                      active={f.glyph?.id === glyph.id}
                      onClick={() => {
                        if (f.glyph) onSelectGlyph(f.glyph.id);
                        else onCreateGlyph(f.data);
                        close();
                      }}
                    >
                      {FORM_LABEL[f.form]}
                    </Button>
                  ))}
                </div>
              )}
              <div className="p-1">
                <input className="field w-full" type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder={t('ابحث بالاسم أو الحرف')} aria-label={t('ابحث بالاسم أو الحرف')} />
              </div>
              <VirtualGrid items={found} columns={4} rowHeight={74} focusIndex={find.trim() ? -1 : glyphIndex} className="max-h-[55vh] p-1">
                {(g) => (
                  <button
                    key={g.id}
                    type="button"
                    title={g.name}
                    onClick={() => {
                      onSelectGlyph(g.id);
                      close();
                    }}
                    className={`flex flex-col items-center gap-1 rounded-xl p-2 transition-colors ${
                      g.id === glyph.id ? 'bg-sand/60 ring-1 ring-ink' : 'hover:bg-sand/40'
                    }`}
                  >
                    <GlyphThumb glyph={g} metrics={metrics} className="h-10 w-full" />
                    <span className="max-w-full truncate font-mono text-[10px]">{g.name}</span>
                  </button>
                )}
              </VirtualGrid>
              </>
            )}
          </Dropdown>
          <Button variant="quiet" icon title={t('الحرف التالي')} disabled={glyphIndex >= ordered.length - 1} onClick={() => onSelectGlyph(ordered[glyphIndex + 1].id)}>
            <NextIcon className={icon} />
          </Button>
        </div>
        <div className="menu-mark ms-auto flex items-center">
          <ComponentsMenu project={project} glyph={glyph} setComponents={editor.setComponents} />
          <Button variant="quiet" icon title={t('تراجع (Ctrl+Z)')} disabled={!editor.canUndo} onClick={editor.undo}>
            <Undo2 className={icon} />
          </Button>
          <Button variant="quiet" icon title={t('إعادة (Ctrl+Shift+Z)')} disabled={!editor.canRedo} onClick={editor.redo}>
            <Redo2 className={icon} />
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-2 lg:flex-row">
        <aside className={`hidden w-52 shrink-0 flex-col overflow-hidden rounded-2xl border border-ink/10 bg-surface shadow-md ${showList ? 'lg:flex' : ''}`}>
          <VirtualGrid items={ordered} columns={2} rowHeight={80} focusIndex={glyphIndex} className="min-h-0 flex-1 p-2">
            {(g) => (
              <button
                key={g.id}
                type="button"
                title={g.name}
                onClick={() => onSelectGlyph(g.id)}
                className={`flex flex-col items-center gap-0.5 rounded-xl p-1 transition-colors ${
                  g.id === glyph.id ? 'bg-sand ring-2 ring-ink' : 'bg-surface hover:bg-sand/30'
                }`}
              >
                <GlyphThumb glyph={g} metrics={metrics} showGrid={false} className="h-14 w-full" />
                <span dir="ltr" className="w-full truncate text-center font-mono text-[10px] text-ink-soft">{g.name}</span>
              </button>
            )}
          </VirtualGrid>
        </aside>

        <nav
          className="tool-bar order-3 flex shrink-0 items-center justify-between rounded-2xl border border-ink/10 bg-surface p-1 shadow-md lg:order-none lg:flex-col lg:justify-start lg:gap-1 lg:p-1.5"
          aria-label={t('الأدوات')}
        >
          {TOOLS.map(({ id, label, key, Icon }) => (
            <Button key={id} variant="quiet" icon active={editor.tool === id} title={`${label} (${key})`} onClick={() => editor.setTool(id)}>
              <Icon className={icon} />
            </Button>
          ))}
          <Dropdown label={t('أشكال')} iconOnly icon={editor.tool === 'ellipse' ? <Circle className={icon} /> : editor.tool === 'free' ? <Pencil className={icon} /> : <Square className={icon} />} active={editor.tool === 'rect' || editor.tool === 'ellipse' || editor.tool === 'free'} width={300} placement="top">
            {(close) => (
              <>
                <MenuItem label={t('مستطيل')} icon={<Square className={icon} />} hint="U" active={editor.tool === 'rect'} onClick={() => { editor.setTool('rect'); close(); }} />
                <MenuItem label={t('بيضوي')} icon={<Circle className={icon} />} hint="U" active={editor.tool === 'ellipse'} onClick={() => { editor.setTool('ellipse'); close(); }} />
                <MenuItem label={t('رسم حر')} icon={<Pencil className={icon} />} active={editor.tool === 'free'} onClick={() => { editor.setTool('free'); close(); }} />
              </>
            )}
          </Dropdown>
          <span className="h-8 w-px shrink-0 bg-ink/15 lg:my-1 lg:h-px lg:w-8" aria-hidden />
          <div className="contents lg:hidden">
            <Dropdown label={t('العرض والفراغان')} iconOnly icon={<MoveHorizontal className={icon} />} width={300} placement="top">
              {() => (
                <div data-testid="measures">
                  <NumberRow label={t('فراغ اليمين')} value={rsb} onCommit={editor.changeRsb} />
                  <NumberRow label={t('العرض')} value={glyph.advanceWidth} onCommit={editor.setAdvance} />
                  <NumberRow label={t('فراغ اليسار')} value={lsb} onCommit={editor.changeLsb} />
                </div>
              )}
            </Dropdown>
          </div>
          <Dropdown label={t('تحرير')} iconOnly icon={<Scissors className={icon} />} width={300} placement="top">
          {(close) => {
            const go = (fn: () => void) => () => {
              fn();
              close();
            };
            return (
              <>
                <MenuItem label={t('نسخ')} hint="Ctrl+C" disabled={!hasSelection} onClick={go(editor.copy)} />
                <MenuItem label={t('قص')} hint="Ctrl+X" disabled={!hasSelection} onClick={go(editor.cut)} />
                <MenuItem label={t('لصق')} hint="Ctrl+V" onClick={go(editor.paste)} />
                <MenuItem label={t('تكرار')} hint="Ctrl+D" disabled={!hasDrawing} onClick={go(editor.duplicate)} />
                <MenuItem label={t('حذف المحدد')} hint="Delete" disabled={!hasSelection} onClick={go(editor.deleteSelection)} />
                <MenuDivider />
                {SELECT_MODES.map((m) => (
                  <MenuItem key={m.id} label={m.label} active={editor.selectMode === m.id} onClick={() => { editor.setSelectMode(m.id); editor.setTool('select'); close(); }} />
                ))}
                <MenuItem label={t('تحديد الكل')} hint="Ctrl+A" disabled={!hasDrawing} onClick={go(editor.selectAll)} />
                <MenuDivider />
          {(() => {
            const ib = (title: string, Ico: typeof Shapes, fn: () => void) => (
              <Button key={title} variant="quiet" icon title={title} disabled={!hasDrawing} onClick={fn}>
                <Ico className={icon} />
              </Button>
            );
            return (
              <>
                <MenuLabel>{hasSelection ? t('على المسارات المحددة') : t('على المحرف كله')}</MenuLabel>
                <div className="flex flex-wrap gap-1 px-1.5 pb-1.5">
                  {ib(t('قلب أفقي'), FlipHorizontal2, () => editor.flip('h'))}
                  {ib(t('قلب رأسي'), FlipVertical2, () => editor.flip('v'))}
                  {ib(t('تدوير 90° يميناً'), RotateCw, () => editor.rotate(-90))}
                  {ib(t('تدوير 90° يساراً'), RotateCcw, () => editor.rotate(90))}
                  {ib(t('تكبير {n}%', { n: scalePct }), Maximize2, () => editor.scaleBy(1 + scalePct / 100))}
                  {ib(t('تصغير {n}%', { n: scalePct }), Minimize2, () => editor.scaleBy(1 / (1 + scalePct / 100)))}
                </div>
                <NumberRow label={t('نسبة التكبير والتصغير %')} value={scalePct} onCommit={(n) => setScalePct(clampInt(n, 1, 400))} />
                <MenuDivider />
                <MenuLabel>{t('محاذاة وتوزيع')}</MenuLabel>
                <div className="flex flex-wrap gap-1 px-1.5 pb-1.5">
                  {ib(t('محاذاة إلى اليسار'), AlignStartVertical, () => editor.align('left'))}
                  {ib(t('توسيط أفقي'), AlignCenterVertical, () => editor.align('hcenter'))}
                  {ib(t('محاذاة إلى اليمين'), AlignEndVertical, () => editor.align('right'))}
                  {ib(t('محاذاة إلى الأعلى'), AlignStartHorizontal, () => editor.align('top'))}
                  {ib(t('توسيط رأسي'), AlignCenterHorizontal, () => editor.align('vcenter'))}
                  {ib(t('محاذاة إلى الأسفل'), AlignEndHorizontal, () => editor.align('bottom'))}
                  {ib(t('توزيع أفقي متساوٍ'), AlignHorizontalDistributeCenter, () => editor.distribute('h'))}
                  {ib(t('توزيع رأسي متساوٍ'), AlignVerticalDistributeCenter, () => editor.distribute('v'))}
                </div>
                <MenuDivider />
                <MenuLabel>{t('تدوير وتحجيم بقيم')}</MenuLabel>
                <PrecisePanel snap={editor.settings.snapGrid} onApply={editor.transformPrecise} />
              </>
            );
          })()}
              </>
            );
          }}
          </Dropdown>
          <Dropdown label={t('مسار')} iconOnly icon={<Spline className={icon} />} width={300} placement="top">
          {(close) => {
            const go = (fn: () => void) => () => {
              fn();
              close();
            };
            return (
              <>
                <MenuLabel>{t('عمليات على المسارات (حدّد مسارين أو أكثر)')}</MenuLabel>
                <MenuItem label={t('دمج')} hint={t('شكل واحد')} disabled={!hasSelection} onClick={go(() => void editor.booleanOp('unite'))} />
                <MenuItem label={t('طرح')} hint={t('الأعلى من الأساس')} disabled={!hasSelection} onClick={go(() => void editor.booleanOp('subtract'))} />
                <MenuItem label={t('تقاطع')} hint={t('المشترك فقط')} disabled={!hasSelection} onClick={go(() => void editor.booleanOp('intersect'))} />
                <MenuDivider />
                <NumberRow label={t('نصف قطر التقريب')} value={roundRadius} onCommit={(n) => setRoundRadius(clampInt(n, 1, 500))} />
                <MenuItem label={t('تقريب الزوايا المحددة')} disabled={!hasSelection} onClick={go(() => editor.roundSelected(roundRadius))} />
                <MenuItem label={t('حذف النقاط الزائدة')} hint={t('للمحدد أو للكل')} disabled={!hasDrawing} onClick={go(editor.simplifyPaths)} />
                <MenuDivider />
                <MenuItem label={t('إغلاق المسار')} onClick={go(editor.closeSelected)} />
                <MenuItem label={t('فتح المسار عند النقطة المحددة')} disabled={!hasSelection} onClick={go(editor.openAtSelected)} />
                <MenuItem label={t('ضبط الاتجاه تلقائياً')} disabled={!hasDrawing} onClick={go(editor.autoDirection)} />
                <MenuItem label={t('عكس اتجاه المسار')} disabled={!hasSelection} onClick={go(editor.reverse)} />
              </>
            );
          }}
          </Dropdown>
          <Dropdown label={t('عرض')} iconOnly icon={<Eye className={icon} />} width={300} placement="top">
          {() => (
            <>
              <MenuLabel>{t('إظهار')}</MenuLabel>
              <MenuItem label={t('مسطرة القياس')} hint="R" active={editor.tool === 'ruler'} onClick={() => editor.setTool(editor.tool === 'ruler' ? 'select' : 'ruler')} />
              <div className="lg:hidden">
                <MenuItem label={t('معاينة الحرف بين جيرانه')} active={showPreview} onClick={() => setShowPreview((v) => !v)} />
              </div>
              <MenuItem label={t('خطوط المقاييس')} active={options.metrics} onClick={() => toggle('metrics')} />
              <MenuItem label={t('النقاط والمقابض')} active={options.nodes} onClick={() => toggle('nodes')} />
              <MenuItem label={t('نقاط الارتكاز')} active={options.anchors} onClick={() => toggle('anchors')} />
              <MenuItem label={t('خطوط الدليل')} active={options.guides} onClick={() => toggle('guides')} />
              <MenuItem label={t('أسهم اتجاه المسارات')} active={options.direction} onClick={() => toggle('direction')} />
              <div className="hidden lg:block">
                <MenuItem label={t('قائمة المحارف الجانبية')} active={showList} onClick={toggleList} />
              </div>
              <MenuItem label={t('مساعدات الرسم: جيران وصورة تتبع')} active={aidsOpen} onClick={() => setAidsOpen((v) => !v)} />
              <MenuDivider />
              <MenuLabel>{t('الشبكة')}</MenuLabel>
              <MenuItem label={t('تفعيل الشبكة')} active={options.grid} onClick={toggleGrid} />
              <div className="flex gap-1 px-2 pb-1">
                {GRID_SIZES.map((g) => (
                  <Button key={g} variant="quiet" className="flex-1" disabled={!options.grid} active={options.grid && editor.settings.gridStep === g} onClick={() => editor.setGridStep(g)}>
                    <span className="font-mono">{g}</span>
                  </Button>
                ))}
              </div>
              <MenuDivider />
              <MenuLabel>{t('خطوط الدليل ({n})', { n: (glyph.guides ?? []).length })}</MenuLabel>
              {(glyph.guides ?? []).map((g) => (
                <div key={g.id} className="flex items-center">
                  <div className="min-w-0 flex-1">
                    <NumberRow
                      label={g.axis === 'h' ? t('أفقي (الارتفاع)') : t('رأسي (الموضع)')}
                      value={g.pos}
                      onCommit={(n) => setGuides((all) => all.map((x) => (x.id === g.id ? { ...x, pos: Math.round(n) } : x)))}
                    />
                  </div>
                  <Button variant="quiet" icon title={t('حذف الخط')} onClick={() => setGuides((all) => all.filter((x) => x.id !== g.id))}>
                    <Trash2 className={icon} />
                  </Button>
                </div>
              ))}
              <MenuItem label={t('دليل أفقي عند النقطة المحددة')} disabled={!selPoint} onClick={() => selPoint && addGuide('h', selPoint.y)} />
              <MenuItem label={t('دليل رأسي عند النقطة المحددة')} disabled={!selPoint} onClick={() => selPoint && addGuide('v', selPoint.x)} />
              <MenuItem label={t('دليل أفقي جديد')} onClick={() => addGuide('h', metrics.xHeight)} />
              <MenuItem label={t('دليل رأسي جديد')} onClick={() => addGuide('v', Math.round(glyph.advanceWidth / 2))} />
              <MenuItem
                label={t('مسح كل خطوط الدليل')}
                disabled={!glyph.guides || glyph.guides.length === 0}
                onClick={() => setGuides(() => [])}
              />
            </>
          )}
          </Dropdown>
          <Dropdown label={t('نقاط التشكيل')} iconOnly icon={<Anchor className={icon} />} width={300} placement="top">
          {(close) => (
            <>
              <MenuItem
                label={t('توسيط الرسم داخل العرض')}
                disabled={!hasDrawing && !lockedContours?.length}
                onClick={() => {
                  editor.centerGlyph();
                  close();
                }}
              />
              <MenuDivider />
              <MenuLabel>{t('نقاط الارتكاز (اسحبها على اللوحة)')}</MenuLabel>
              {Object.entries(ANCHOR_LABEL)
                .filter(([key]) => glyph.category === 'diacritic' || (key !== 'markTop' && key !== 'markBottom'))
                .map(([key, label]) => {
                const has = glyph.anchors.some((a) => a.name === key);
                const inh = inherited.find((a) => a.name === key);
                return (
                  <MenuItem
                    key={key}
                    label={`${has ? t('حذف') : inh ? t('تخصيص') : t('إضافة')}: ${label}${!has && inh ? ` (${t('موروث')})` : ''}`}
                    onClick={() => {
                      // «تخصيص»: ارتكاز خاص بالموضع الموروث نفسه يتغلب عليه ويمكن تحريكه
                      editor.setAnchors((all) => (has ? all.filter((a) => a.name !== key) : [...all, inh ? { ...inh, id: uid('anchor') } : defaultAnchor(key, glyph, metrics, bounds)]));
                      if (!has && !options.anchors) toggle('anchors');
                      close();
                    }}
                  />
                );
              })}
              <MenuDivider />
              <MenuLabel>{t('ملفات SVG')}</MenuLabel>
              <MenuItem label={t('إضافة من SVG')} icon={<FileUp className={icon} />} onClick={() => { close(); pickSvg(); }} />
              <MenuItem
                label={t('تصدير SVG')}
                icon={<FileDown className={icon} />}
                disabled={!hasDrawing}
                onClick={() => {
                  downloadTextFile(glyphToSvg(resolveGlyph(project, glyph), metrics), `${glyph.name}.svg`, 'image/svg+xml');
                  close();
                }}
              />
            </>
          )}
          </Dropdown>
        </nav>

        <main className="relative order-1 min-h-0 min-w-0 flex-1 overflow-hidden rounded-2xl border border-ink/10 bg-canvas lg:order-none">
          <StudioCanvas
            glyph={glyph}
            metrics={metrics}
            viewport={viewport}
            options={options}
            editor={editor}
            panMode={panMode}
            neighbors={neighborGlyphs}
            under={neighbors.left || neighbors.right ? null : under}
            locked={lockedContours}
            inheritedAnchors={inherited}
            trace={trace}
            onAnchors={(next) => editor.setAnchors(() => next, 'anchor-drag')}
          />
          {aidsOpen && (
            <DrawingAids glyphs={viewGlyphs} neighbors={neighbors} onNeighbors={setNeighbors} trace={trace} onTrace={setTrace} onClose={() => setAidsOpen(false)} />
          )}
          <div dir="ltr" className="absolute bottom-2 left-2 z-10 flex items-center rounded-xl bg-surface/90 shadow-sm">
            <Button variant="quiet" icon className="hidden lg:inline-flex" title={t('تصغير')} onClick={viewport.zoomOut}>
              <ZoomOut className={icon} />
            </Button>
            <div className="hidden lg:block">
            <Dropdown label={`${viewport.percent}%`} labelOnMobile width={180} placement="top">
              {(close) => (
                <>
                  {ZOOM_PRESETS.map((p) => (
                    <MenuItem
                      key={p}
                      label={`${p}%`}
                      active={viewport.percent === p}
                      onClick={() => {
                        viewport.zoomTo(p);
                        close();
                      }}
                    />
                  ))}
                  <NumberRow label={t('مخصص %')} value={viewport.percent} onCommit={(n) => { viewport.zoomTo(clampInt(n, 5, 2000)); close(); }} />
                </>
              )}
            </Dropdown>
            </div>
            <Button variant="quiet" icon className="hidden lg:inline-flex" title={t('تكبير')} onClick={viewport.zoomIn}>
              <ZoomIn className={icon} />
            </Button>
            <Button variant="quiet" icon title={t('ملاءمة المحرف للشاشة')} onClick={viewport.fit}>
              <Maximize className={icon} />
            </Button>
          </div>
          <div className="pointer-events-none absolute inset-x-2 top-2 z-10 flex flex-wrap items-start justify-center gap-2">
          {editor.penContourId && (
            <Button variant="primary" title={t('إنهاء المسار (Enter)')} onClick={editor.finishPen} className="pointer-events-auto shadow-lg">
              <Check className={icon} />
              <span>{t('إنهاء المسار')}</span>
            </Button>
          )}
          {!editor.penContourId && strays > 0 && (
            <div data-testid="stray-bar" className="pointer-events-auto flex items-center gap-1.5 rounded-xl bg-paper-deep px-2.5 py-1.5 text-xs shadow-md">
              <span>{t('نقاط شاردة: {n}', { n: strays })}</span>
              <Button onClick={() => editor.importContours(glyph.contours.filter((c) => c.nodes.length > 1), glyph.advanceWidth, true)}>{t('حذف')}</Button>
            </div>
          )}
          {!hasSelection && !editor.penContourId && needs.length > 0 && (
            <div data-testid="needs-bar" className="pointer-events-auto flex w-fit max-w-full flex-wrap items-center justify-center gap-1.5 rounded-xl bg-paper-deep px-2.5 py-1.5 text-xs shadow-md">
              <span>{t('ليعمل في الخط ارسم أيضاً:')}</span>
              {needs.map((n) => (
                <Button key={n.name} onClick={() => (n.glyph ? onSelectGlyph(n.glyph.id) : onCreateGlyph(n.data))}>
                  {n.label}
                </Button>
              ))}
            </div>
          )}
          {hasSelection && (
            <div data-testid="selection-bar" className="menu-mark pointer-events-auto flex w-fit items-center gap-1 rounded-xl bg-paper-deep px-1 shadow-md">
              <div dir="ltr" className="flex">
                {(
                  [
                    ['up', ArrowUp, 0, 1, t('للأعلى')],
                    ['down', ArrowDown, 0, -1, t('للأسفل')],
                    ['left', ArrowLeft, -1, 0, t('لليسار')],
                    ['right', ArrowRight, 1, 0, t('لليمين')],
                  ] as const
                ).map(([k, Ico, dx, dy, name]) => (
                  <Button
                    key={k}
                    variant="quiet"
                    icon
                    title={editor.settings.snapGrid ? t('تحريك المحدد {name} (خطوة شبكة)', { name }) : t('تحريك المحدد {name} ({step})', { name, step: nudgeStep })}
                    onClick={() => editor.nudgeDir(dx, dy, nudgeStep)}
                  >
                    <Ico className={icon} />
                  </Button>
                ))}
              </div>
              <Dropdown label={t('نوع النقطة')} iconOnly icon={<CircleDot className={icon} />} width={300}>
                {(close) => {
                  const go = (fn: () => void) => () => {
                    fn();
                    close();
                  };
                  return (
                    <>
                <MenuItem label={t('أحرار')} hint={t('كل مقبض مستقل')} disabled={!hasSelection} onClick={go(editor.corner)} />
                <MenuItem label={t('متقابلان بطول حر')} hint={t('خط واحد')} disabled={!hasSelection} onClick={go(editor.smooth)} />
                <MenuItem label={t('متقابلان بنفس الطول')} hint={t('تماثل')} disabled={!hasSelection} onClick={go(editor.mirror)} />
                <MenuItem label={t('مقفلان بوضعهما الحالي')} hint={t('يتحركان معاً')} disabled={!hasSelection} onClick={go(editor.lock)} />
                <MenuItem label={t('نقطة عادية')} hint={t('بلا مقبضين')} disabled={!hasSelection} onClick={go(editor.plain)} />
                <MenuItem label={t('تنعيم تلقائي')} disabled={!hasSelection} onClick={go(editor.autoSmooth)} />
                    </>
                  );
                }}
              </Dropdown>
              <Button variant="quiet" icon title={t('حذف المحدد')} onClick={editor.deleteSelection}>
                <Trash2 className={icon} />
              </Button>
            </div>
          )}
          </div>
          {editor.notice && (
            <div role="status" className="glass-panel pointer-events-none absolute inset-x-0 top-3 z-10 mx-auto w-fit max-w-[90%] rounded-xl px-4 py-2 text-xs">
              {editor.notice}
            </div>
          )}
        </main>

        <aside className={`order-2 shrink-0 flex-col gap-1.5 rounded-2xl border border-ink/10 bg-surface px-2 py-1.5 shadow-md lg:order-none lg:flex lg:w-60 lg:gap-4 lg:overflow-y-auto lg:p-3 ${showPreview ? 'flex' : 'hidden'}`}>
          <div className="hidden flex-col gap-2 lg:flex">{fields}</div>
          <div className={showPreview ? '' : 'hidden lg:block'}>
          <GlyphPreview project={project} glyphs={viewGlyphs} glyph={viewGlyphs.find((g) => g.id === glyph.id) ?? glyph} />
          </div>
        </aside>
      </div>

      <input ref={svgInput} type="file" accept=".svg,image/svg+xml" className="hidden" onChange={onSvgFile} />
    </div>
  );
};

// صور التتبع تبقى ما دامت الصفحة مفتوحة، فلا تضيع بالخروج من المحرر والعودة
const TRACE_KEY = 'font-studio-traces';
let traceStore: Record<string, Trace> = (() => {
  try {
    return JSON.parse(localStorage.getItem(TRACE_KEY) ?? '{}') as Record<string, Trace>;
  } catch {
    return {};
  }
})();

export const StudioScreen = StudioInner;
