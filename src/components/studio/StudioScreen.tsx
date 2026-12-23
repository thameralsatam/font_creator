import React, { useEffect, useMemo, useRef, useState } from 'react';
import { VirtualGrid } from './VirtualGrid';
import {
  BoxSelect,
  Circle,
  FileText,
  Pencil,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  CircleHelp,
  Copy,
  Eye,
  FileDown,
  FileUp,
  Type,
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
  Grid3x3,
  Hand,
  Maximize2,
  Minimize2,
  Layers,
  Maximize,
  MousePointer2,
  Move,
  PenTool,
  Redo2,
  Ruler as RulerIcon,
  RotateCcw,
  RotateCw,
  Shapes,
  Spline,
  Square,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { isRtl, t } from '../../i18n';
import { type AnchorPoint, type Guide, type Connector, type FontMetrics, type FontProject, type Glyph } from '../../types/font';
import { MAX_CONNECTORS } from '../../utils/glyphLogic';
import { uid } from '../../utils/fontLogic';
import { ANCHOR_LABEL } from '../../utils/labels';
import { centerOnOrigin } from '../../utils/pathEdit';
import { ConnectorPreview } from '../ConnectorPreview';
import { DrawingAids, findGlyph, type Neighbors, type Trace } from './DrawingAids';
import { boundsOf, GRID_CHAIN } from '../../utils/pathEdit';
import { defaultAnchorPos, type InkBox } from '../../utils/anchorDefaults';
import { downloadTextFile } from '../../utils/download';
import { glyphToSvg, svgToGlyph } from '../../utils/svgGlyph';
import { inheritedAnchors, resolveAll, resolveGlyph } from '../../utils/composites';
import { FORM_LABEL } from '../../utils/labels';
import { HelpProvider, useHelp } from '../help/HelpContext';
import { HelpBook } from '../help/HelpBook';
import { HelpPanel } from '../help/HelpPanel';
import { Button } from '../ui/Button';
import { BarDivider, DragScroll } from '../ui/DragScroll';
import { Dropdown, MenuDivider, MenuItem, MenuLabel } from '../ui/Dropdown';
import { GlyphThumb } from '../GlyphThumb';
import { ComponentsMenu } from './ComponentsMenu';
import { StudioCanvas, type ViewOptions } from './StudioCanvas';
import { useStudioEditor, type SelectMode, type ToolId } from './useStudioEditor';
import { useViewport } from './useViewport';

interface StudioScreenProps {
  project: FontProject;
  glyph: Glyph;
  onSelectGlyph: (glyphId: string) => void;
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
const icon = 'h-4 w-4 stroke-[1.5]';

const TOOLS: Array<{ id: ToolId; label: string; key: string; Icon: typeof PenTool }> = [
  { id: 'select', label: t('تحديد'), key: 'V', Icon: MousePointer2 },
  { id: 'move', label: t('تحريك'), key: 'M', Icon: Move },
  { id: 'pen', label: t('قلم'), key: 'P', Icon: PenTool },
  { id: 'hand', label: t('اللوحة'), key: 'H', Icon: Hand },
  { id: 'ruler', label: t('مسطرة'), key: 'R', Icon: RulerIcon },
  { id: 'rect', label: t('مستطيل'), key: 'U', Icon: Square },
  { id: 'ellipse', label: t('بيضوي'), key: 'U', Icon: Circle },
];

/** حقل رقمي داخل القائمة: يُطبَّق عند Enter أو مغادرة الحقل، وإن كانت القيمة غير صالحة يرجع القديم. */
const NumberRow: React.FC<{
  label: string;
  value: number | null;
  helpId: string;
  onCommit: (n: number) => void;
}> = ({ label, value, helpId, onCommit }) => {
  const help = useHelp();
  return (
  <label
    className="flex items-center justify-between gap-3 rounded-xl px-2 py-1.5 text-xs"
    onPointerDown={help.on ? () => help.show(helpId) : undefined}
  >
    <span>{label}</span>
    <input
      readOnly={help.on}
      key={value ?? 'none'}
      dir="ltr"
      inputMode="numeric"
      disabled={value === null}
      defaultValue={value ?? ''}
      style={{ width: 96, height: 32 }}
      className="field text-center font-mono"
      onBlur={(e) => {
        if (help.on) return;
        const raw = e.currentTarget.value.trim();
        const n = Number(raw);
        if (value !== null && raw !== '' && Number.isFinite(n) && n !== value) onCommit(n);
        else e.currentTarget.value = value === null ? '' : String(value);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
      }}
    />
  </label>
  );
};

/** تدوير وتحجيم بقيم دقيقة. المربع يمثل صندوق المحدد، والنقطة المملوءة هي مركز الدوران والتحجيم. */
/** موضع ابتدائي معقول لنقطة ارتكاز جاهزة، يسحبها المستخدم بعده. */
function defaultAnchor(name: string, glyph: Glyph, m: FontMetrics, ink: InkBox | null): AnchorPoint {
  const [x, y] = defaultAnchorPos(name, glyph.category === 'diacritic', glyph.advanceWidth, m, ink);
  return { id: uid('anchor'), name, x, y };
}

const MAX_GUIDES = 12;

const PrecisePanel: React.FC<{
  help: ReturnType<typeof useHelp>;
  snap: boolean;
  onApply: (o: { rotate: number; scaleX: number; scaleY: number; ix: number; iy: number }) => void;
}> = ({ help, snap, onApply }) => {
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
        readOnly={help.on}
        onChange={(e) => set(e.target.value)}
        className="field w-20 text-center font-mono"
        style={{ height: 30 }}
      />
    </label>
  );
  return (
    <div className="space-y-2 px-2 pb-1" onPointerDown={help.on ? () => help.show('t.precise') : undefined}>
      <div className="flex items-center gap-3">
        <div className="flex shrink-0 flex-col items-center gap-1">
          <div dir="ltr" className="relative h-12 w-12 rounded-md border border-ink/40" title={t('مركز الدوران والتحجيم')}>
            {[0, 1, 2].flatMap((ix) =>
              [0, 1, 2].map((iy) => (
                <button
                  key={`${ix}${iy}`}
                  type="button"
                  aria-label={t('مركز الدوران')}
                  onClick={() => !help.on && setPv([ix, iy])}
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
        onClick={() => !help.on && onApply({ rotate: Number(rot), scaleX: Number(sw), scaleY: Number(sh), ix: pv[0], iy: pv[1] })}
      >
        {t('تطبيق')}
      </Button>
    </div>
  );
};

/*
  {t('ترتيب الاستوديو:')}
  {t('- الشريط العلوي: التنقل ثم الأدوات ثم مجموعات الميزات (كل مجموعة داخل زر منسدل).')}
  {t('- اللوحة في الوسط.')}
  {t('- الشريط السفلي: التكبير ثم التراجع ثم حالة المحرف.')}
  {t('كل شريط بسطر واحد قابل للسحب، والقوائم تنزل من الزر نفسه.')}
*/
const StudioInner: React.FC<StudioScreenProps> = ({
  project,
  glyph,
  onSelectGlyph,
  onUpdateGlyph,
  onUpdateProject,
  onBack,
}) => {
  const { metrics } = project;
  const help = useHelp();
  const [showBook, setShowBook] = useState(false);
  const [nudgeStep, setNudgeStep] = useState(10);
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
  const [traces, setTraces] = useState<Record<string, Trace>>({});
  const tracesRef = useRef(traces);
  tracesRef.current = traces;
  useEffect(() => () => Object.values(tracesRef.current).forEach((t) => URL.revokeObjectURL(t.url)), []);
  const trace = traces[glyph.id] ?? null;
  const setTrace = (t: Trace | null) =>
    setTraces((all) => {
      const next = { ...all };
      if (t) next[glyph.id] = t;
      else delete next[glyph.id];
      return next;
    });
  // للعرض فقط: المحارف بمساراتها الفعلية (بمكوّناتها)، فيطابق ما يُرى ما يُصدَّر
  const viewGlyphs = useMemo(() => resolveAll(project), [project.glyphs]);
  const glyphIndex = useMemo(() => viewGlyphs.findIndex((g) => g.id === glyph.id), [viewGlyphs, glyph.id]);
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
  const clampInt = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(n)));
  const connectors = project.connectors ?? [];
  const saveSelectionAsConnector = () => {
    const picked = editor.selectedContours();
    if (picked.length === 0) return editor.notify(t('حدد نقاط الوصلة أولاً.'));
    if (connectors.length >= MAX_CONNECTORS) return editor.notify(t('وصلت إلى حد الوصلات ({n}).', { n: MAX_CONNECTORS }));
    const next: Connector = {
      id: uid('conn'),
      name: t('وصلة {n}', { n: connectors.length + 1 }),
      contours: centerOnOrigin(picked),
    };
    onUpdateProject({ connectors: [...connectors, next] });
    editor.notify(t('حُفظت الوصلة. غيّر اسمها من «مطبخ الخط».'));
  };
  const svgInput = useRef<HTMLInputElement>(null);

  // Esc في وضع التعليمات: يغلق الشرح أولاً ثم يطفئ الوضع
  useEffect(() => {
    if (!help.on) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || showBook) return;
      if (document.querySelector('[role="menu"]')) return;
      if (help.topicId) help.show(null);
      else help.setOn(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [help, showBook]);

  const [options, setOptions] = useState<ViewOptions>({
    grid: true,
    metrics: true,
    nodes: true,
    anchors: true,
    direction: false,
    guides: true,
  });
  const toggle = (key: keyof ViewOptions) => setOptions((o) => ({ ...o, [key]: !o[key] }));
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
    enabled: !help.on,
    onUpdateGlyph,
    lockedOf: (components) => (components?.length ? resolveGlyph(project, { ...glyph, contours: [], components }).contours : []),
  });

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
  const pickSvg = () => {
    svgInput.current?.click();
  };

  const nodeCount = glyph.contours.reduce((sum, c) => sum + c.nodes.length, 0);
  const pathState =
    glyph.contours.length === 0 ? '—' : glyph.contours.every((c) => c.closed) ? t('مغلق') : t('مفتوح');

  const hasSelection = editor.selection.size > 0;
  const selPoint = (() => {
    if (editor.selection.size === 0) return null;
    for (const c of glyph.contours) for (const n of c.nodes) if (editor.selection.has(n.id)) return n;
    return null;
  })();
  const hasDrawing = glyph.contours.length > 0;
  const lsb = bounds ? Math.round(bounds.xMin) : null;
  const rsb = bounds ? glyph.advanceWidth - Math.round(bounds.xMax) : null;

  return (
    <div className="fixed inset-0 z-40 flex flex-col gap-2 bg-paper-deep p-2 sm:gap-3 sm:p-3">
      {/* الشريط العلوي */}
      <DragScroll label={t('الشريط العلوي')} className="glass-panel shrink-0 rounded-2xl">
        <Button variant="quiet" icon helpId="back" title={t('الرجوع إلى المشروع')} onClick={onBack}>
          <BackIcon className={icon} />
        </Button>

        <Dropdown
          label={glyph.name}
          labelOnMobile
          width={340}
          placement="bottom"
          helpId="glyphPicker"
          icon={<span className="font-heading text-lg leading-none">{glyph.char}</span>}
        >
          {(close) => (
            <>
              <MenuLabel>{t('اختر المحرف')}</MenuLabel>
              <VirtualGrid items={viewGlyphs} columns={4} rowHeight={74} focusIndex={glyphIndex} className="max-h-[50vh] p-1">
                {(g) => (
                  <button
                    key={g.id}
                    type="button"
                    title={g.name}
                    onClick={() => {
                      if (help.on) {
                        help.show('glyphItem');
                        return;
                      }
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


        <BarDivider />

        {editor.penContourId && (
          <>
            <Button variant="secondary" helpId="finishPen" title={t('إنهاء المسار (Enter)')} onClick={editor.finishPen}>
              <Check className={icon} />
              <span>{t('إنهاء المسار')}</span>
            </Button>
            <BarDivider />
          </>
        )}

        <Dropdown label={t('الملف')} helpId="fileMenu" icon={<FileText className={icon} />} placement="bottom" width={240}>
          {(close) => (
            <>
              <MenuLabel>{t('ملفات SVG')}</MenuLabel>
              <MenuItem label={t('إضافة من SVG')} helpId="file.add" icon={<FileUp className={icon} />} onClick={() => { close(); pickSvg(); }} />
              <MenuItem
                label={t('تصدير SVG')}
                helpId="file.export"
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

        <Dropdown label={t('تحرير')} helpId="editMenu" icon={<Pencil className={icon} />} placement="bottom" width={260}>
          {(close) => {
            const go = (fn: () => void) => () => {
              fn();
              close();
            };
            return (
              <>
                <MenuItem label={t('تراجع')} hint="Ctrl+Z" helpId="undo" disabled={!editor.canUndo} onClick={go(editor.undo)} />
                <MenuItem label={t('إعادة')} hint="Ctrl+Shift+Z" helpId="redo" disabled={!editor.canRedo} onClick={go(editor.redo)} />
                <MenuDivider />
                <MenuItem label={t('نسخ')} hint="Ctrl+C" helpId="edit.copy" disabled={!hasSelection} onClick={go(editor.copy)} />
                <MenuItem label={t('قص')} hint="Ctrl+X" helpId="edit.cut" disabled={!hasSelection} onClick={go(editor.cut)} />
                <MenuItem label={t('لصق')} hint="Ctrl+V" helpId="edit.paste" onClick={go(editor.paste)} />
                <MenuItem label={t('تكرار')} hint="Ctrl+D" helpId="t.duplicate" disabled={!hasDrawing} onClick={go(editor.duplicate)} />
                <MenuItem label={t('حذف المحدد')} hint="Delete" helpId="delete" disabled={!hasSelection} onClick={go(editor.deleteSelection)} />
                <MenuDivider />
                <MenuItem label={t('تحديد الكل')} hint="Ctrl+A" helpId="p.selectAll" disabled={!hasDrawing} onClick={go(editor.selectAll)} />
              </>
            );
          }}
        </Dropdown>

        <Dropdown label={t('عرض')} helpId="view" icon={<Eye className={icon} />} placement="bottom" width={300}>
          {() => (
            <>
              <MenuLabel>{t('إظهار')}</MenuLabel>
              <MenuItem label={t('الشبكة')} helpId="view.grid" active={options.grid} onClick={() => toggle('grid')} />
              <MenuItem label={t('خطوط المقاييس')} helpId="view.metrics" active={options.metrics} onClick={() => toggle('metrics')} />
              <MenuItem label={t('النقاط والمقابض')} helpId="view.nodes" active={options.nodes} onClick={() => toggle('nodes')} />
              <MenuItem label={t('نقاط الارتكاز')} helpId="view.anchors" active={options.anchors} onClick={() => toggle('anchors')} />
              <MenuItem label={t('خطوط الدليل')} helpId="view.guides" active={options.guides} onClick={() => toggle('guides')} />
              <MenuItem label={t('أسهم اتجاه المسارات')} helpId="view.direction" active={options.direction} onClick={() => toggle('direction')} />
              <div className="hidden lg:block">
                <MenuItem label={t('قائمة المحارف الجانبية')} helpId="sideList" active={showList} onClick={toggleList} />
              </div>
              <MenuItem label={t('مساعدات الرسم: جيران وصورة تتبع')} helpId="aids" active={aidsOpen} onClick={() => setAidsOpen((v) => !v)} />
              <MenuDivider />
              <MenuLabel>{t('الشبكة والالتصاق')}</MenuLabel>
              <div className="flex flex-wrap gap-1 px-2 pb-1">
                {GRID_CHAIN.map((g) => (
                  <Button key={g} variant="quiet" active={editor.settings.gridStep === g} onClick={() => editor.setGridStep(g)}>
                    <span className="font-mono">{g}</span>
                  </Button>
                ))}
              </div>
              <NumberRow label={t('حجم الشبكة (حر)')} helpId="settings.gridSize" value={editor.settings.gridStep} onCommit={(n) => editor.setGridStep(clampInt(n, 1, 500))} />
              <MenuLabel>{t('الأحجام أعلاه متداخلة: تبقى الخطوط الكبيرة في مكانها وتظهر بينها خطوط أدق.')}</MenuLabel>
              <NumberRow label={t('خطوة التحريك الحرة')} helpId="settings.nudge" value={nudgeStep} onCommit={(n) => setNudgeStep(clampInt(n, 1, 500))} />
              <MenuItem label={t('الالتصاق بالشبكة')} helpId="settings.snapGrid" active={editor.settings.snapGrid} onClick={() => editor.setSnapGrid(!editor.settings.snapGrid)} />
              <MenuItem label={t('الالتصاق بالنقاط والمقاييس')} helpId="settings.snapPoints" active={editor.settings.snapPoints} onClick={() => editor.setSnapPoints(!editor.settings.snapPoints)} />
              <MenuLabel>{t('Shift لتقييد الاتجاه، وAlt لتعطيل الالتصاق مؤقتاً.')}</MenuLabel>
              <MenuDivider />
              <MenuLabel>{t('خطوط الدليل ({n})', { n: (glyph.guides ?? []).length })}</MenuLabel>
              {(glyph.guides ?? []).map((g) => (
                <div key={g.id} className="flex items-center">
                  <div className="min-w-0 flex-1">
                    <NumberRow
                      label={g.axis === 'h' ? t('أفقي (الارتفاع)') : t('رأسي (الموضع)')}
                      helpId="view.guides"
                      value={g.pos}
                      onCommit={(n) => setGuides((all) => all.map((x) => (x.id === g.id ? { ...x, pos: Math.round(n) } : x)))}
                    />
                  </div>
                  <Button variant="quiet" icon title={t('حذف الخط')} onClick={() => setGuides((all) => all.filter((x) => x.id !== g.id))}>
                    <Trash2 className={icon} />
                  </Button>
                </div>
              ))}
              <MenuItem label={t('دليل أفقي عند النقطة المحددة')} helpId="view.guides" disabled={!selPoint} onClick={() => selPoint && addGuide('h', selPoint.y)} />
              <MenuItem label={t('دليل رأسي عند النقطة المحددة')} helpId="view.guides" disabled={!selPoint} onClick={() => selPoint && addGuide('v', selPoint.x)} />
              <MenuItem label={t('دليل أفقي جديد')} helpId="view.guides" onClick={() => addGuide('h', metrics.xHeight)} />
              <MenuItem label={t('دليل رأسي جديد')} helpId="view.guides" onClick={() => addGuide('v', Math.round(glyph.advanceWidth / 2))} />
              <MenuItem
                label={t('مسح كل خطوط الدليل')}
                helpId="view.guidesClear"
                disabled={!glyph.guides || glyph.guides.length === 0}
                onClick={() => setGuides(() => [])}
              />
            </>
          )}
        </Dropdown>

        <Dropdown label={t('المسار')} helpId="path" icon={<Spline className={icon} />} placement="bottom" width={310}>
          {(close) => {
            const go = (fn: () => void) => () => {
              fn();
              close();
            };
            return (
              <>
                <MenuLabel>{t('قفل المقبضين (للمحدد)')}</MenuLabel>
                <MenuItem label={t('أحرار')} hint={t('كل مقبض مستقل')} helpId="p.corner" disabled={!hasSelection} onClick={go(editor.corner)} />
                <MenuItem label={t('متقابلان بطول حر')} hint={t('خط واحد')} helpId="p.smooth" disabled={!hasSelection} onClick={go(editor.smooth)} />
                <MenuItem label={t('متقابلان بنفس الطول')} hint={t('تماثل')} helpId="p.mirror" disabled={!hasSelection} onClick={go(editor.mirror)} />
                <MenuItem label={t('مقفلان بوضعهما الحالي')} hint={t('يتحركان معاً')} helpId="p.locked" disabled={!hasSelection} onClick={go(editor.lock)} />
                <MenuItem label={t('نقطة عادية')} hint={t('بلا مقبضين')} helpId="p.plain" disabled={!hasSelection} onClick={go(editor.plain)} />
                <MenuItem label={t('تنعيم تلقائي')} helpId="p.auto" disabled={!hasSelection} onClick={go(editor.autoSmooth)} />
                <MenuDivider />
                <MenuLabel>{t('عمليات على المسارات (حدّد مسارين أو أكثر)')}</MenuLabel>
                <MenuItem label={t('دمج')} hint={t('شكل واحد')} helpId="p.unite" disabled={!hasSelection} onClick={go(() => void editor.booleanOp('unite'))} />
                <MenuItem label={t('طرح')} hint={t('الأعلى من الأساس')} helpId="p.subtract" disabled={!hasSelection} onClick={go(() => void editor.booleanOp('subtract'))} />
                <MenuItem label={t('تقاطع')} hint={t('المشترك فقط')} helpId="p.intersect" disabled={!hasSelection} onClick={go(() => void editor.booleanOp('intersect'))} />
                <MenuDivider />
                <NumberRow label={t('نصف قطر التقريب')} helpId="p.roundRadius" value={roundRadius} onCommit={(n) => setRoundRadius(clampInt(n, 1, 500))} />
                <MenuItem label={t('تقريب الزوايا المحددة')} helpId="p.round" disabled={!hasSelection} onClick={go(() => editor.roundSelected(roundRadius))} />
                <MenuItem label={t('حذف النقاط الزائدة')} hint={t('للمحدد أو للكل')} helpId="p.simplify" disabled={!hasDrawing} onClick={go(editor.simplifyPaths)} />
                <MenuDivider />
                <MenuItem label={t('إغلاق المسار')} helpId="p.close" onClick={go(editor.closeSelected)} />
                <MenuItem label={t('فتح المسار عند النقطة المحددة')} helpId="p.open" disabled={!hasSelection} onClick={go(editor.openAtSelected)} />
                <MenuItem label={t('ضبط الاتجاه تلقائياً')} helpId="p.fixDir" disabled={!hasDrawing} onClick={go(editor.autoDirection)} />
                <MenuItem label={t('عكس اتجاه المسار')} helpId="p.reverse" disabled={!hasSelection} onClick={go(editor.reverse)} />
              </>
            );
          }}
        </Dropdown>

        <Dropdown label={t('تحويل')} helpId="transform" icon={<Shapes className={icon} />} placement="bottom" width={300}>
          {() => {
            const ib = (id: string, title: string, Ico: typeof Shapes, fn: () => void) => (
              <Button key={title} variant="quiet" icon helpId={id} title={title} disabled={!hasDrawing} onClick={fn}>
                <Ico className={icon} />
              </Button>
            );
            return (
              <>
                <MenuLabel>{hasSelection ? t('على المسارات المحددة') : t('على المحرف كله')}</MenuLabel>
                <div className="flex flex-wrap gap-1 px-1.5 pb-1.5">
                  {ib('t.flipH', t('قلب أفقي'), FlipHorizontal2, () => editor.flip('h'))}
                  {ib('t.flipV', t('قلب رأسي'), FlipVertical2, () => editor.flip('v'))}
                  {ib('t.rot90r', t('تدوير 90° يميناً'), RotateCw, () => editor.rotate(-90))}
                  {ib('t.rot90l', t('تدوير 90° يساراً'), RotateCcw, () => editor.rotate(90))}
                  {ib('t.scaleUp', t('تكبير {n}%', { n: scalePct }), Maximize2, () => editor.scaleBy(1 + scalePct / 100))}
                  {ib('t.scaleDown', t('تصغير {n}%', { n: scalePct }), Minimize2, () => editor.scaleBy(1 / (1 + scalePct / 100)))}
                </div>
                <NumberRow label={t('نسبة التكبير والتصغير %')} helpId="t.scaleStep" value={scalePct} onCommit={(n) => setScalePct(clampInt(n, 1, 400))} />
                <MenuDivider />
                <MenuLabel>{t('محاذاة وتوزيع')}</MenuLabel>
                <div className="flex flex-wrap gap-1 px-1.5 pb-1.5">
                  {ib('t.align', t('محاذاة إلى اليسار'), AlignStartVertical, () => editor.align('left'))}
                  {ib('t.align', t('توسيط أفقي'), AlignCenterVertical, () => editor.align('hcenter'))}
                  {ib('t.align', t('محاذاة إلى اليمين'), AlignEndVertical, () => editor.align('right'))}
                  {ib('t.align', t('محاذاة إلى الأعلى'), AlignStartHorizontal, () => editor.align('top'))}
                  {ib('t.align', t('توسيط رأسي'), AlignCenterHorizontal, () => editor.align('vcenter'))}
                  {ib('t.align', t('محاذاة إلى الأسفل'), AlignEndHorizontal, () => editor.align('bottom'))}
                  {ib('t.distribute', t('توزيع أفقي متساوٍ'), AlignHorizontalDistributeCenter, () => editor.distribute('h'))}
                  {ib('t.distribute', t('توزيع رأسي متساوٍ'), AlignVerticalDistributeCenter, () => editor.distribute('v'))}
                </div>
                <MenuDivider />
                <MenuLabel>{t('تدوير وتحجيم بقيم')}</MenuLabel>
                <PrecisePanel help={help} snap={editor.settings.snapGrid} onApply={editor.transformPrecise} />
              </>
            );
          }}
        </Dropdown>

        <Dropdown label={t('المحرف')} helpId="glyphMenu" icon={<Type className={icon} />} placement="bottom" width={310}>
          {(close) => (
            <>
              <MenuLabel>{t('العرض والعارضان (بوحدات الخط)')}</MenuLabel>
              <NumberRow label={t('العرض الكامل')} helpId="metrics.advance" value={glyph.advanceWidth} onCommit={editor.setAdvance} />
              <NumberRow label={t('العارض الأيسر')} helpId="metrics.lsb" value={lsb} onCommit={editor.changeLsb} />
              <NumberRow label={t('العارض الأيمن')} helpId="metrics.rsb" value={rsb} onCommit={editor.changeRsb} />
              <MenuItem
                label={t('توسيط الرسم داخل العرض')}
                helpId="metrics.center"
                disabled={!hasDrawing && !lockedContours?.length}
                onClick={() => {
                  editor.centerGlyph();
                  close();
                }}
              />
              <MenuDivider />
              <MenuLabel>{t('وصلات المشروع ({n})', { n: connectors.length })}</MenuLabel>
              {connectors.length === 0 && (
                <p className="px-3 py-2 text-xs leading-6 text-ink-soft">
                  {t('لا وصلات بعد. حدد مسارات واحفظها وصلة، أو أضفها من «مطبخ الخط».')}
                </p>
              )}
              {connectors.map((c) => (
                <MenuItem
                  key={c.id}
                  label={c.name}
                  helpId="connectors.insert"
                  icon={<ConnectorPreview contours={c.contours} className="h-5 w-7" />}
                  onClick={() => {
                    editor.insertConnector(c.contours);
                    close();
                  }}
                />
              ))}
              <MenuItem
                label={t('حفظ المحدد كوصلة')}
                helpId="connectors.save"
                disabled={!hasSelection}
                onClick={() => {
                  saveSelectionAsConnector();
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
                    helpId="anchors.edit"
                    onClick={() => {
                      // «تخصيص»: ارتكاز خاص بالموضع الموروث نفسه يتغلب عليه ويمكن تحريكه
                      editor.setAnchors((all) => (has ? all.filter((a) => a.name !== key) : [...all, inh ? { ...inh, id: uid('anchor') } : defaultAnchor(key, glyph, metrics, bounds)]));
                      if (!has && !options.anchors) toggle('anchors');
                      close();
                    }}
                  />
                );
              })}
            </>
          )}
        </Dropdown>
        <ComponentsMenu project={project} glyph={glyph} setComponents={editor.setComponents} />

        <BarDivider />

        <Button
          variant="quiet"
          active={help.on}
          title={t('وضع التعليمات')}
          onClick={() => help.setOn(!help.on)}
        >
          <CircleHelp className={icon} />
          <span className="hidden md:inline">{t('تعليمات')}</span>
        </Button>
      </DragScroll>

      <div className="flex min-h-0 flex-1 gap-2 sm:gap-3">
        {/* قائمة المحارف الجانبية للشاشات الكبيرة */}
        <aside className={`glass-panel hidden w-52 shrink-0 flex-col overflow-hidden rounded-2xl xl:w-60 ${showList ? 'lg:flex' : ''}`}>
          <p className="shrink-0 px-3 pb-1 pt-3 text-xs text-ink-soft">{t('المحارف ({n})', { n: project.glyphs.length })}</p>
          <VirtualGrid items={viewGlyphs} columns={2} rowHeight={80} focusIndex={glyphIndex} className="min-h-0 flex-1 p-2">
            {(g) => (
              <button
                key={g.id}
                type="button"
                title={g.name}
                onClick={() => (help.on ? help.show('glyphItem') : onSelectGlyph(g.id))}
                className={`flex flex-col items-center gap-0.5 rounded-xl border p-1 transition-colors ${
                  g.id === glyph.id ? 'border-ink bg-sand/50' : 'border-ink/10 hover:bg-sand/30'
                }`}
              >
                <GlyphThumb glyph={g} metrics={metrics} showGrid={false} className="h-14 w-full" />
                <span dir="ltr" className="w-full truncate text-center font-mono text-[10px] text-ink-soft">{g.name}</span>
              </button>
            )}
          </VirtualGrid>
        </aside>

        <nav className="flex w-11 shrink-0 flex-col items-center gap-1 self-start rounded-2xl border border-ink/25 bg-surface p-1" aria-label={t('الأدوات')}>
          {TOOLS.map(({ id, label, key, Icon }) => (
            <Button
              key={id}
              variant="quiet"
              icon
              active={editor.tool === id}
              helpId={`tool.${id}`}
              title={`${label} (${key})`}
              onClick={() => editor.setTool(id)}
            >
              <Icon className={icon} />
            </Button>
          ))}
          <span className="my-0.5 h-px w-6 bg-ink/20" aria-hidden />
          <Dropdown label={t('طريقة التحديد')} helpId="tool.selectMode" iconOnly placement="bottom" width={270} icon={<BoxSelect className={icon} />}>
            {(close) => (
              <>
                <MenuLabel>{t('طريقة التحديد')}</MenuLabel>
                {SELECT_MODES.map((m) => (
                  <MenuItem
                    key={m.id}
                    label={m.label}
                    hint={m.hint}
                    helpId={`sel.${m.id}`}
                    active={editor.selectMode === m.id}
                    onClick={() => {
                      editor.setSelectMode(m.id);
                      editor.setTool('select');
                      close();
                    }}
                  />
                ))}
              </>
            )}
          </Dropdown>
        </nav>

        <main className="relative min-h-0 min-w-0 flex-1 overflow-hidden rounded-2xl border border-ink/25 bg-canvas shadow-sm">
          <StudioCanvas
            glyph={glyph}
            metrics={metrics}
            viewport={viewport}
            options={options}
            editor={editor}
            panMode={panMode}
            onHelp={help.on ? () => help.show('canvas') : undefined}
            neighbors={neighborGlyphs}
            locked={lockedContours}
            inheritedAnchors={inherited}
            trace={trace}
            onAnchors={(next) => editor.setAnchors(() => next, 'anchor-drag')}
          />
          {aidsOpen && (
            <DrawingAids
              glyphs={viewGlyphs}
              neighbors={neighbors}
              onNeighbors={setNeighbors}
              trace={trace}
              onTrace={setTrace}
              onClose={() => setAidsOpen(false)}
            />
          )}
          <HelpPanel onOpenBook={() => setShowBook(true)} />
          {editor.notice && (
            <div
              role="status"
              className="glass-panel pointer-events-none absolute inset-x-0 top-3 z-10 mx-auto w-fit max-w-[90%] rounded-xl px-4 py-2 text-xs"
            >
              {editor.notice}
            </div>
          )}
        </main>
      </div>

      <input ref={svgInput} type="file" accept=".svg,image/svg+xml" className="hidden" onChange={onSvgFile} />

      {/* الشريط السفلي */}
      <DragScroll label={t('الشريط السفلي')} className="glass-panel shrink-0 rounded-2xl">
        <Button variant="quiet" icon helpId="zoomOut" title={t('تصغير')} onClick={viewport.zoomOut}>
          <ZoomOut className={icon} />
        </Button>

        <Dropdown label={`${viewport.percent}%`} helpId="zoomMenu" labelOnMobile width={180} placement="top">
          {(close) => (
            <>
              <MenuLabel>{t('مستوى التكبير')}</MenuLabel>
              {ZOOM_PRESETS.map((p) => (
                <MenuItem
                  key={p}
                  label={`${p}%`}
                  helpId="zoomPreset"
                  active={viewport.percent === p}
                  onClick={() => {
                    viewport.zoomTo(p);
                    close();
                  }}
                />
              ))}
              <NumberRow label={t('مخصص %')} helpId="zoomCustom" value={viewport.percent} onCommit={(n) => { viewport.zoomTo(clampInt(n, 5, 2000)); close(); }} />
              <MenuDivider />
              <MenuItem
                label={t('ملاءمة المحرف للشاشة')}
                helpId="fit"
                onClick={() => {
                  viewport.fit();
                  close();
                }}
              />
            </>
          )}
        </Dropdown>

        <Button variant="quiet" icon helpId="zoomIn" title={t('تكبير')} onClick={viewport.zoomIn}>
          <ZoomIn className={icon} />
        </Button>
        <Button variant="quiet" icon helpId="fit" title={t('ملاءمة المحرف للشاشة')} onClick={viewport.fit}>
          <Maximize className={icon} />
        </Button>

        <BarDivider />

        <Button variant="quiet" icon helpId="undo" title={t('تراجع (Ctrl+Z)')} disabled={!editor.canUndo} onClick={editor.undo}>
          <Undo2 className={icon} />
        </Button>
        <Button variant="quiet" icon helpId="redo" title={t('إعادة (Ctrl+Shift+Z)')} disabled={!editor.canRedo} onClick={editor.redo}>
          <Redo2 className={icon} />
        </Button>

        <BarDivider />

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
            helpId="nudge"
            title={editor.settings.snapGrid ? t('تحريك المحدد {name} (خطوة شبكة)', { name }) : t('تحريك المحدد {name} ({step})', { name, step: nudgeStep })}
            disabled={!hasSelection}
            onClick={() => editor.nudgeDir(dx, dy, nudgeStep)}
          >
            <Ico className={icon} />
          </Button>
        ))}

        <BarDivider />

        <div
          className="flex shrink-0 items-center gap-3 whitespace-nowrap px-2 text-xs text-ink-soft"
          onPointerDown={help.on ? () => help.show('status') : undefined}
        >
          <span>
            {t('نقاط')} <span className="font-mono text-ink">{nodeCount}</span>
          </span>
          <span>
            {t('محدد')} <span className="font-mono text-ink">{editor.selection.size}</span>
          </span>
          <span>
            {t('مسارات')} <span className="font-mono text-ink">{glyph.contours.length}</span>
          </span>
          <span>
            {t('الحالة')} <span className="text-ink">{pathState}</span>
          </span>
          <span className="h-4 w-px bg-ink/20" />
          <span className="font-mono text-ink">{glyph.name}</span>
          <span>{FORM_LABEL[glyph.form]}</span>
        </div>
      </DragScroll>
      {showBook && <HelpBook onClose={() => setShowBook(false)} />}
    </div>
  );
};

/** المزوّد هنا لا في App: مغادرة الاستوديو تفكّه فينتهي وضع التعليمات تلقائياً. */
export const StudioScreen: React.FC<StudioScreenProps> = (props) => (
  <HelpProvider>
    <StudioInner {...props} />
  </HelpProvider>
);
