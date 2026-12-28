import { createGlyph } from '../utils/fontLogic';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { arabicName } from '../utils/searchNames';
import { ArrowLeft, ArrowRight, CheckSquare, Copy, Download, Eraser, GitFork, Layers, MoreHorizontal, Pencil, Plus, Search, Trash2, Upload } from 'lucide-react';
import { isRtl, t, tx } from '../i18n';
import { type Contour, type FontProject, type Glyph, type GlyphForm, type NewGlyphData } from '../types/font';
import { LIMITS, countNodes, fixDirections } from '../utils/pathEdit';
import { downloadBlob, downloadTextFile } from '../utils/download';
import { zipStore } from '../utils/zip';
import { FORM_OF, splitName } from '../utils/features';
import { PRESETS } from '../utils/presets';
import { defaultUnicode } from '../utils/fontLogic';
import { glyphToSvg, svgToGlyph } from '../utils/svgGlyph';
import { type GlyphMeta, isReady } from '../utils/glyphLogic';
import { type SectionId, type Slot, buildSections } from '../utils/slots';
import { FORM_LABEL } from '../utils/labels';
import { SpacingView } from './SpacingView';
import { FontSettingsView, type SettingsPage } from './FontSettingsView';
import { type InfoPatch } from './FontInfoModal';
import { GlyphAddModal } from './GlyphAddModal';
import { GlyphThumb } from './GlyphThumb';
import { CopyGlyphsModal } from './CopyGlyphsModal';
import { GlyphEditModal } from './GlyphEditModal';
import { PresetModal } from './PresetModal';
import { Button } from './ui/Button';
import { Dropdown, MenuDivider, MenuItem } from './ui/Dropdown';
import { DeriveModal } from './DeriveModal';
import { useLiveFont } from './useLiveFont';
import { composedText } from '../utils/composed';
import { resolveAll, resolveGlyph } from '../utils/composites';
import { Modal, ModalActions } from './ui/Modal';
import { Toast } from './ui/Toast';

interface FontScreenProps {
  project: FontProject;
  onBackToProjects: () => void;
  onEnterStudio: (glyphId?: string) => void;
  onSaveMetrics: (updates: Partial<FontProject>) => void;
  onUpdateInfo: (patch: InfoPatch) => void;
  onUpdateGlyph: (glyphId: string, updater: (g: Glyph) => Glyph) => void;
  onAddNewGlyph: (glyphData: NewGlyphData) => void;
  /** ينشئ محرف خانة فارغة ويفتحه في المحرر. */
  onCreateAndOpen: (glyphData: NewGlyphData) => void;
  onAddPreset: (items: NewGlyphData[]) => void;
  onEditGlyph: (glyphId: string, meta: GlyphMeta) => void;
  onDeleteGlyph: (glyphId: string) => void;
  onDeleteGlyphs: (glyphIds: string[]) => void;
  onDuplicateGlyph: (glyphId: string) => void;
  onAddDerived: (glyphs: Glyph[]) => void;
  onUpdateProject: (patch: Partial<FontProject>) => void;
  onSetGlyphSvg: (glyphId: string, contours: Contour[], advanceWidth: number) => void;
  onRestoreGlyphs: (items: Array<{ glyph: Glyph; index: number }>, relink?: Glyph[]) => void;
  otherProjects: FontProject[];
  onCopyToProject: (targetId: string, glyphIds: string[], replace: boolean) => { added: number; replaced: number; skipped: number; droppedCodes?: number } | null;
  onApplySvgBatch: (
    adds: Array<{ data: NewGlyphData; contours: Contour[]; advanceWidth: number }>,
    replaces: Array<{ id: string; contours: Contour[]; advanceWidth: number }>
  ) => void;
}

const PAGE = 150;
const BackIcon = isRtl() ? ArrowRight : ArrowLeft;
const icon = 'h-4 w-4 stroke-[1.5]';

type Tab = SectionId | 'others';
const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'arabic', label: t('عربي') },
  { id: 'latin', label: t('لاتيني') },
  { id: 'digits', label: t('أرقام') },
  { id: 'symbols', label: t('رموز') },
  { id: 'others', label: t('أخرى') },
];

type View = 'glyphs' | 'spacing' | 'font';

interface Place {
  scroll?: number;
  limit?: number;
  view: View;
  text: string;
  tab: Tab;
  /** الصفحة المفتوحة داخل قسم «الخط» */
  page?: SettingsPage;
  picked: string | null;
  form: GlyphForm;
}
/** آخر قسم وخانة لكل مشروع، فيعود المستخدم من المحرر إلى مكانه. */
const places = new Map<string, Place>();

const slotKey = (s: Slot) => s.glyph?.id ?? s.data.name;
const drawn = (g?: Glyph) => !!g && g.contours.length > 0 && isReady(g);

export const FontScreen: React.FC<FontScreenProps> = (props) => {
  const { project, onBackToProjects, onEnterStudio } = props;
  const { metrics } = project;
  // للعرض والفحص: المحارف بمساراتها الفعلية. التعديل والتراجع يعملان على المحارف الأصلية (project.glyphs)
  const glyphs = useMemo(() => resolveAll(project), [project.glyphs]);
  const { sections, others } = useMemo(() => buildSections(glyphs), [glyphs]);

  const [place, setPlace] = useState<Place>(() => places.get(project.id) ?? { view: 'glyphs', text: 'باب دار', tab: 'arabic', picked: null, form: 'isolated' }); // i18n-keep
  const go = (patch: Partial<Place>) =>
    setPlace((p) => {
      const next = { ...p, ...patch };
      places.set(project.id, next);
      return next;
    });
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(() => places.get(project.id)?.limit ?? PAGE);
  const [showAdd, setShowAdd] = useState(false);
  const [showPreset, setShowPreset] = useState(false);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [showCopy, setShowCopy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const toggle = useCallback((id: string) => setPicked((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  }), []);
  const stopSelecting = () => {
    setSelecting(false);
    setPicked(new Set());
  };
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [derivingId, setDerivingId] = useState<string | null>(null);
  const [bulkWarn, setBulkWarn] = useState<{ ids: string[]; message: string } | null>(null);
  const [svgError, setSvgError] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ message: string; items: Array<{ glyph: Glyph; index: number }>; relink: Glyph[] } | null>(null);
  const undoTimer = useRef<number | undefined>(undefined);
  const svgInput = useRef<HTMLInputElement>(null);
  const batchInput = useRef<HTMLInputElement>(null);
  const [batch, setBatch] = useState<{
    adds: Array<{ data: NewGlyphData; contours: Contour[]; advanceWidth: number }>;
    replaces: Array<{ id: string; name: string; contours: Contour[]; advanceWidth: number }>;
    failed: string[];
  } | null>(null);
  const svgTarget = useRef<string | null>(null);

  // الدوال المرسلة للبطاقات ثابتة حتى لا تُعاد رسم مئات البطاقات مع كل تغيير
  const latest = useRef(props);
  latest.current = props;
  const duplicate = useCallback((id: string) => latest.current.onDuplicateGlyph(id), []);
  const exportSvg = useCallback((id: string) => {
    const { project: p } = latest.current;
    const g = p.glyphs.find((x) => x.id === id);
    if (g) downloadTextFile(glyphToSvg(resolveGlyph(p, g), p.metrics), `${g.name}.svg`, 'image/svg+xml');
  }, []);
  const importSvg = useCallback((id: string) => {
    svgTarget.current = id;
    svgInput.current?.click();
  }, []);

  const exportAllSvg = () => {
    const files = glyphs
      .map((g) => resolveGlyph(project, g))
      .filter((g) => g.contours.length > 0)
      .map((g) => ({ name: `${g.name}.svg`, data: new TextEncoder().encode(glyphToSvg(g, metrics)) }));
    if (files.length === 0) return;
    downloadBlob(new Blob([zipStore(files) as BlobPart], { type: 'application/zip' }), `${project.name}-svg.zip`);
  };

  const onBatchFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (list.length === 0) return;
    const presetByName = new Map(PRESETS.flatMap((p) => p.items).map((i) => [i.name, i]));
    const byName = new Map(glyphs.map((g) => [g.name, g]));
    const seen = new Set<string>();
    const out: NonNullable<typeof batch> = { adds: [], replaces: [], failed: [] };
    for (const f of list) {
      const name = f.name.replace(/\.svg$/i, '').trim().replace(/[^A-Za-z0-9._-]/g, '_');
      if (!name || seen.has(name)) {
        out.failed.push(t('{name}: اسم غير صالح أو مكرر', { name: f.name }));
        continue;
      }
      seen.add(name);
      const res = svgToGlyph(await f.text(), metrics);
      if (res.ok === false) {
        out.failed.push(`${f.name}: ${res.error}`);
        continue;
      }
      const existing = byName.get(name);
      if (existing) {
        out.replaces.push({ id: existing.id, name, contours: res.contours, advanceWidth: res.advanceWidth });
        continue;
      }
      const preset = presetByName.get(name);
      const suffix = splitName(name).suffix;
      const one = name.length === 1 ? name : '';
      const data: NewGlyphData = preset
        ? { ...preset }
        : {
            char: one,
            name,
            unicode: one ? defaultUnicode(one) : '',
            category: 'letter',
            form: suffix ? FORM_OF[suffix] : 'isolated',
          };
      out.adds.push({ data, contours: res.contours, advanceWidth: res.advanceWidth });
    }
    setBatch(out);
  };

  const onSvgFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const id = svgTarget.current;
    if (!file || !id) return;
    const res = svgToGlyph(await file.text(), metrics);
    if (res.ok === false) {
      setSvgError(res.error);
      return;
    }
    const target = project.glyphs.find((g) => g.id === id);
    if (!target || target.contours.length === 0) return props.onSetGlyphSvg(id, res.contours, res.advanceWidth);
    // الإضافة لا تستبدل شيئاً: يبقى رسمه وعرضه ويُضاف رسم الملف إليه
    const merged = fixDirections([...target.contours, ...res.contours]);
    if (merged.length > LIMITS.maxContours || countNodes(merged) > LIMITS.maxNodes) {
      setSvgError(t('الإضافة تتجاوز الحد المسموح من المسارات أو النقاط في المحرف الواحد.'));
      return;
    }
    props.onSetGlyphSvg(id, merged, target.advanceWidth);
  };

  const q = query.trim().toLowerCase();
  const list: Slot[] = useMemo(() => {
    if (!q) return place.tab === 'others' ? others : sections[place.tab];
    // البحث في كل الخانات ولو فارغة، وبأي شكل من أشكال الحرف
    const hit = (g: { name: string; char: string; unicode: string }) =>
      g.name.toLowerCase().includes(q) || g.char.toLowerCase() === q || g.unicode.toLowerCase().includes(q) || arabicName(g).includes(q);
    return [...sections.arabic, ...sections.latin, ...sections.digits, ...sections.symbols, ...others].filter((slot) =>
      (slot.forms ?? [slot]).some((f) => hit(f.data) || (!!f.glyph && hit(f.glyph)))
    );
  }, [q, place.tab, sections, others]);
  const shown = list.slice(0, limit);
  // «لا» و«الله» ونحوها: إن كانت خانتها فارغة في خط مستورد يركّبها بميزاته، تُعرض كما تظهر عند الكتابة
  const made = (data: { unicode?: string }, g?: Glyph) =>
    project.source?.useOriginal && !drawn(g) ? composedText(g?.unicode || data.unicode || '') : null;
  const live = useLiveFont(project, shown.some((s) => made(s.data, s.glyph) !== null));
  const current = list.find((s) => slotKey(s) === place.picked || s.data.name === place.picked) ?? null;
  const part = current?.forms?.find((f) => f.form === place.form) ?? current?.forms?.[0] ?? current;
  const glyph = part?.glyph;

  const openPart = (p: { data: NewGlyphData; glyph?: Glyph }) => {
    places.set(project.id, { ...place, scroll: window.scrollY, limit });
    if (p.glyph) onEnterStudio(p.glyph.id);
    else props.onCreateAndOpen(p.data);
  };
  useEffect(() => {
    if (place.scroll) requestAnimationFrame(() => window.scrollTo({ top: place.scroll }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const press = (s: Slot) => {
    if (selecting) return s.glyph && toggle(s.glyph.id);
    // الضغطة الأولى تختار الخانة، والثانية تفتحها
    if (current && slotKey(current) === slotKey(s)) return openPart(part!);
    go({ picked: slotKey(s), form: 'isolated' });
  };

  /** أسماء المحارف المعتمدة على المحذوف مكوّناً، وهذه يُفك ارتباطها قبل الحذف فيبقى شكلها كما هو. */
  const dependentNames = (ids: string[]) =>
    project.glyphs.filter((g) => !ids.includes(g.id) && g.components?.some((c) => ids.includes(c.ref))).map((g) => g.name);
  const detachNote = (ids: string[]) => {
    const names = dependentNames(ids);
    if (names.length === 0) return null;
    return (
      <p className="mt-2 rounded-xl border border-sand-deep/60 bg-sand/40 p-3 text-sm leading-7" data-testid="detach-warning">
        {tx('تحذير: {n} محرف يستعمل المحذوف مكوّناً ({names}). ستُفك ارتباطاتها قبل الحذف فيبقى شكلها كما هو تماماً، لكنها لن تتبع بعد ذلك أي تعديل على الأصل.', {
          n: <span className="font-mono">{names.length}</span>,
          names: <span dir="ltr" className="font-mono">{names.slice(0, 4).join(', ')}{names.length > 4 ? '…' : ''}</span>,
        })}
      </p>
    );
  };

  /** يحذف محارف ويعرض شريط التراجع خمس ثوانٍ. */
  const deleteWithUndo = (ids: string[], message: string) => {
    const items = project.glyphs.flatMap((g, index) => (ids.includes(g.id) ? [{ glyph: g, index }] : []));
    if (items.length === 0) return;
    // المحارف المعتمدة على المحذوف يُفك ارتباطها؛ نحفظ صورتها الأصلية ليعيدها التراجع
    const relink = project.glyphs.filter((g) => !ids.includes(g.id) && g.components?.some((c) => ids.includes(c.ref)));
    if (ids.length === 1) props.onDeleteGlyph(ids[0]);
    else props.onDeleteGlyphs(ids);
    window.clearTimeout(undoTimer.current);
    setUndo({ message, items, relink });
    undoTimer.current = window.setTimeout(() => setUndo(null), 5000);
  };

  const notReadyIds = useMemo(() => glyphs.filter((g) => !isReady(g)).map((g) => g.id), [glyphs]);
  const editing = glyphs.find((g) => g.id === editingId) ?? null;
  const deleting = glyphs.find((g) => g.id === deletingId) ?? null;

  const navItem = (view: View, label: string) => (
    <button
      type="button"
      onClick={() => {
        go({ view, page: 'home' });
        window.scrollTo({ top: 0 });
      }}
      aria-current={place.view === view ? 'page' : undefined}
      className={`min-h-14 flex-1 border-t-[3px] text-sm sm:min-h-10 sm:flex-none sm:rounded-xl sm:border-0 sm:px-6 ${
        place.view === view ? 'border-ink text-ink sm:bg-ink sm:text-paper' : 'border-transparent text-ink-soft'
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="flex flex-col gap-4 pb-16 sm:pb-0">
      <header className="flex items-center gap-2">
        <Button variant="quiet" icon title={t('الرجوع إلى قائمة المشاريع')} onClick={onBackToProjects}>
          <BackIcon className={icon} />
        </Button>
        <h1 className="min-w-0 flex-1 truncate text-lg" title={project.name}>{project.name}</h1>
        {place.view === 'glyphs' && (
        <Dropdown label={t('المزيد')} iconOnly framed icon={<MoreHorizontal className={icon} />} placement="bottom" width={230}>
          {(close) => {
            const run = (fn: () => void) => () => {
              close();
              fn();
            };
            return (
              <>
                <MenuItem label={t('محرف مخصص')} icon={<Plus className={icon} />} onClick={run(() => setShowAdd(true))} />
                <MenuItem label={t('مجموعات جاهزة')} icon={<Layers className={icon} />} onClick={run(() => setShowPreset(true))} />
                <MenuItem label={t('تحديد عدة محارف')} icon={<CheckSquare className={icon} />} onClick={run(() => setSelecting(true))} />
                <MenuDivider />
                <MenuItem label={t('استيراد ملفات SVG')} icon={<Upload className={icon} />} onClick={run(() => batchInput.current?.click())} />
                <MenuItem label={t('تصدير كل المحارف')} icon={<Download className={icon} />} onClick={run(exportAllSvg)} />
                {notReadyIds.length > 0 && <MenuItem label={t('حذف المحارف الفارغة')} icon={<Eraser className={icon} />} hint={String(notReadyIds.length)} onClick={run(() => setConfirmEmpty(true))} />}
                <MenuDivider />
              </>
            );
          }}
        </Dropdown>
        )}
        <Button
          variant="primary"
          onClick={() => {
            go({ view: 'font', page: 'export' });
            window.scrollTo({ top: 0 });
          }}
        >
          <Download className={icon} />
          <span>{t('تصدير الخط')}</span>
        </Button>
      </header>

      <nav className="fixed inset-x-0 bottom-0 z-30 flex border-t border-ink/10 bg-surface sm:sticky sm:top-2 sm:bottom-auto sm:gap-1 sm:self-center sm:rounded-2xl sm:border-0 sm:p-1">
        {navItem('glyphs', t('الحروف'))}
        {navItem('spacing', t('المسافات'))}
        {navItem('font', t('الخط'))}
      </nav>

      {place.view === 'spacing' && (
        <SpacingView project={project} text={place.text} onText={(text) => go({ text })} onKerning={(kerning) => props.onUpdateProject({ kerning })} onUpdateGlyph={props.onUpdateGlyph} />
      )}
      {place.view === 'font' && (
        <FontSettingsView
          project={project}
          onUpdateProject={props.onUpdateProject}
          onSaveMetrics={props.onSaveMetrics}
          onUpdateInfo={props.onUpdateInfo}
          onAddGlyphs={props.onAddPreset}
          onOpenGlyph={(id) => onEnterStudio(id)}
          page={place.page ?? 'home'}
          onPage={(page) => go({ page })}
        />
      )}

      {place.view === 'glyphs' && (
        <>
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" className="flex min-w-0 flex-1 gap-1 sm:flex-none">
          {TABS.filter((x) => x.id !== 'others' || others.length > 0).map((x) => (
            <button
              key={x.id}
              type="button"
              role="tab"
              aria-selected={!q && place.tab === x.id}
              onClick={() => {
                setQuery('');
                setLimit(PAGE);
                go({ tab: x.id, picked: null });
              }}
              className={`min-h-11 flex-1 rounded-xl border px-3 text-sm sm:flex-none sm:px-5 ${!q && place.tab === x.id ? 'border-ink bg-ink text-paper' : 'border-ink/20 bg-surface'}`}
            >
              {x.label}
            </button>
          ))}
        </div>
        <label className="relative w-full sm:ms-auto sm:w-64">
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 stroke-[1.5] text-ink-soft" />
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(PAGE);
            }}
            placeholder={t('ابحث بالاسم أو الحرف أو الرمز')}
            aria-label={t('بحث في المحارف')}
            className="field ps-9"
          />
        </label>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row lg:items-start">
        <div className="min-w-0 flex-1">
          {list.length === 0 && <p className="py-10 text-center text-sm text-ink-soft">{t('لا محارف مطابقة.')}</p>}
          <div className="grid grid-cols-5 gap-2.5 sm:grid-cols-[repeat(auto-fill,minmax(4.25rem,1fr))] sm:gap-3">
            {shown.map((s) => {
              const on = selecting ? !!s.glyph && picked.has(s.glyph.id) : !!current && slotKey(current) === slotKey(s);
              // الحرف المرسوم بأي شكل يظهر مرسوماً ولو لم يُرسم منفصلاً
              const face = drawn(s.glyph) ? s.glyph : s.forms?.find((f) => drawn(f.glyph))?.glyph;
              return (
                <button
                  key={slotKey(s)}
                  type="button"
                  title={s.glyph?.name ?? s.data.name}
                  data-testid={`slot-${s.data.name}`}
                  aria-pressed={on}
                  disabled={selecting && !s.glyph}
                  onClick={() => press(s)}
                  className={`flex aspect-square flex-col items-center justify-center overflow-hidden rounded-2xl transition-colors ${on ? 'bg-sand ring-2 ring-ink' : face || (live && made(s.data, s.glyph)) ? 'bg-surface shadow-sm' : 'bg-ink/[0.04] hover:bg-ink/[0.08]'} disabled:opacity-40`}
                >
                  {face ? (
                    <GlyphThumb glyph={face} metrics={metrics} showGrid={false} className="h-full w-full p-1" />
                  ) : live && made(s.data, s.glyph) ? (
                    <span data-testid="made-by-font" className="text-2xl leading-none" style={{ fontFamily: live }}>{made(s.data, s.glyph)}</span>
                  ) : (
                    <span className="font-heading text-xl text-ink/45">{(s.data.category === 'ligature' && s.data.form === 'final' ? '\u0640' : '') + (s.data.char || '·')}</span>
                  )}
                </button>
              );
            })}
          </div>
          {list.length > limit && (
            <div className="mt-3 flex justify-center">
              <Button onClick={() => setLimit((n) => n + PAGE)}>{t('عرض المزيد ({n})', { n: list.length - limit })}</Button>
            </div>
          )}
        </div>

        {current && part && !selecting ? (
          <aside data-testid="slot-panel" className="sticky bottom-16 z-20 flex flex-col gap-2 rounded-2xl border border-ink/20 bg-paper-deep p-2.5 shadow-lg sm:bottom-3 lg:top-3 lg:bottom-auto lg:w-72 lg:shrink-0">
            <div className="flex items-center gap-2">
              <span className="font-heading text-3xl lg:text-6xl">{current.data.char}</span>
              <span dir="ltr" className="min-w-0 flex-1 truncate text-end font-mono text-xs text-ink-soft">{glyph?.name ?? part.data.name}</span>
              {glyph && (
                <Dropdown label={t('إجراءات المحرف')} iconOnly framed icon={<MoreHorizontal className={icon} />} width={220}>
                  {(close) => {
                    const run = (fn: () => void) => () => {
                      close();
                      fn();
                    };
                    return (
                      <>
                        <MenuItem label={t('تعديل البيانات')} icon={<Pencil className={icon} />} onClick={run(() => setEditingId(glyph.id))} />
                        <MenuItem label={t('تكرار')} icon={<Copy className={icon} />} onClick={run(() => duplicate(glyph.id))} />
                        <MenuItem label={t('اشتق من هذا المحرف…')} icon={<GitFork className={icon} />} onClick={run(() => setDerivingId(glyph.id))} />
                        <MenuItem label={t('تصدير SVG')} icon={<Download className={icon} />} onClick={run(() => exportSvg(glyph.id))} />
                        <MenuItem label={t('إضافة رسم من SVG')} icon={<Upload className={icon} />} onClick={run(() => importSvg(glyph.id))} />
                        <MenuItem label={t('حذف')} icon={<Trash2 className={icon} />} onClick={run(() => setDeletingId(glyph.id))} />
                      </>
                    );
                  }}
                </Dropdown>
              )}
              <Button variant="primary" onClick={() => openPart(part)}>{t('فتح المحرر')}</Button>
            </div>
            {live && made(current.data, current.glyph) && (
              <div className="rounded-xl bg-surface p-2 text-center">
                <p className="text-5xl leading-normal" style={{ fontFamily: live }}>{made(current.data, current.glyph)}</p>
                <p className="text-xs text-ink-soft">{t('الخط يركّبها من حروفها، ولا تحتاج رسماً.')}</p>
              </div>
            )}
            {current.forms && (
              <div className="grid grid-cols-4 gap-1.5">
                {current.forms.map((f) => {
                  const on = f === part;
                  return (
                    <button
                      key={f.form}
                      type="button"
                      aria-pressed={on}
                      data-testid={`form-${f.form}`}
                      onClick={() => (on ? openPart(f) : go({ form: f.form }))}
                      className={`flex h-20 flex-col items-center justify-center gap-0.5 rounded-xl border bg-surface ${on ? 'border-2 border-ink' : 'border-ink/20'}`}
                    >
                      {drawn(f.glyph) ? (
                        <GlyphThumb glyph={f.glyph!} metrics={metrics} showGrid={false} className="h-11 w-full" />
                      ) : (
                        <span className="font-heading text-2xl text-ink/45">
                          {(f.form === 'medial' || f.form === 'final' ? '\u0640' : '') + current.data.char + (f.form === 'initial' || f.form === 'medial' ? '\u0640' : '')}
                        </span>
                      )}
                      <span className="text-[11px] text-ink-soft">{FORM_LABEL[f.form]}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </aside>
        ) : (
          // يحجز مكان اللوحة على الحاسوب حتى لا تنزاح الشبكة عند فتحها
          <div aria-hidden className="hidden lg:block lg:w-72 lg:shrink-0" />
        )}
      </div>

        </>
      )}

      {selecting && (
        <div className="capsule sticky bottom-16 z-30 flex flex-wrap items-center gap-1.5 p-2 shadow-xl">
          <span className="px-2 text-sm">
            {tx('{n} محدد', { n: <span className="font-mono">{picked.size}</span> })}
          </span>
          <Button variant="quiet" onClick={() => setPicked(new Set(list.flatMap((s) => (s.glyph ? [s.glyph.id] : []))))}>{t('تحديد المعروض')}</Button>
          <Button variant="quiet" disabled={picked.size === 0} onClick={() => setPicked(new Set())}>{t('مسح التحديد')}</Button>
          <span className="flex-1" />
          <Button variant="secondary" disabled={picked.size === 0} onClick={() => setShowCopy(true)}>
            <Copy className={icon} />
            <span>{t('نسخ إلى مشروع')}</span>
          </Button>
          <Button
            variant="secondary"
            disabled={picked.size === 0}
            onClick={() => {
              const message = t('حُذف {n} محرف', { n: picked.size });
              if (dependentNames([...picked]).length > 0) return setBulkWarn({ ids: [...picked], message });
              deleteWithUndo([...picked], message);
              stopSelecting();
            }}
          >
            <Trash2 className={icon} />
            <span>{t('حذف')}</span>
          </Button>
          <Button variant="quiet" onClick={stopSelecting}>{t('إنهاء')}</Button>
        </div>
      )}

      {showCopy && (
        <CopyGlyphsModal
          count={picked.size}
          targets={props.otherProjects}
          onClose={() => setShowCopy(false)}
          onCopy={(targetId, replace) => {
            const r = props.onCopyToProject(targetId, [...picked], replace);
            setShowCopy(false);
            if (!r) return;
            const parts = [r.added && t('أُضيف {n}', { n: r.added }), r.replaced && t('استُبدل {n}', { n: r.replaced }), r.skipped && t('تُخطي {n}', { n: r.skipped }), r.droppedCodes && t('أُسقط {n} رمز إضافي متعارض', { n: r.droppedCodes })].filter(Boolean);
            setNote(parts.join(t('، ')) || t('لم يتغير شيء'));
            window.setTimeout(() => setNote(null), 4000);
            stopSelecting();
          }}
        />
      )}
      {note && <Toast message={note} plain actionLabel={t('حسنًا')} onAction={() => setNote(null)} />}

      {undo && (
        <Toast
          message={undo.message}
          actionLabel={t('تراجع')}
          onAction={() => {
            props.onRestoreGlyphs(undo.items, undo.relink);
            window.clearTimeout(undoTimer.current);
            setUndo(null);
          }}
        />
      )}

      {showAdd && <GlyphAddModal glyphs={glyphs} onAdd={(data) => {
        props.onAddNewGlyph(data);
        // محرف بلا خانة قياسية يذهب إلى «أخرى»: ننتقل إليها كي لا يبدو أنه اختفى
        if (buildSections([createGlyph(data)]).others.length) {
          setQuery('');
          go({ tab: 'others', picked: null });
        }
      }} onClose={() => setShowAdd(false)} />}
      {showPreset && <PresetModal existing={glyphs} onAdd={props.onAddPreset} onClose={() => setShowPreset(false)} />}
      {editing && (
        <GlyphEditModal
          key={editing.id}
          glyph={editing}
          glyphs={glyphs}
          onSave={(meta) => props.onEditGlyph(editing.id, meta)}
          onClose={() => setEditingId(null)}
        />
      )}

      <input ref={svgInput} type="file" accept=".svg,image/svg+xml" className="hidden" onChange={(e) => void onSvgFile(e)} />

      <input ref={batchInput} type="file" multiple accept=".svg,image/svg+xml" className="hidden" onChange={(e) => void onBatchFiles(e)} />

      {batch && (
        <Modal title={t('استيراد ملفات SVG')} size="sm" onClose={() => setBatch(null)}>
          <div className="space-y-2 text-sm leading-7">
            <p>
              {tx('{a} محرف جديد سيُضاف، و{b} محرف موجود سيُستبدل رسمه{warn}.', {
                a: <span className="font-mono">{batch.adds.length}</span>,
                b: <span className="font-mono">{batch.replaces.length}</span>,
                warn: batch.replaces.length > 0 ? t(' (لا يمكن التراجع)') : '',
              })}
            </p>
            {batch.failed.length > 0 && (
              <ul className="space-y-1 rounded-2xl border border-ink/20 p-3 text-xs">
                {batch.failed.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            )}
          </div>
          <ModalActions>
            <Button onClick={() => setBatch(null)}>{t('إلغاء')}</Button>
            <Button
              variant="primary"
              disabled={batch.adds.length + batch.replaces.length === 0}
              onClick={() => {
                props.onApplySvgBatch(batch.adds, batch.replaces);
                setBatch(null);
              }}
            >
              {t('تنفيذ')}
            </Button>
          </ModalActions>
        </Modal>
      )}

      {svgError && (
        <Modal title={t('تعذّر استيراد SVG')} size="sm" onClose={() => setSvgError(null)}>
          <p className="text-sm leading-7">{svgError}</p>
          <ModalActions>
            <Button variant="primary" onClick={() => setSvgError(null)}>{t('حسناً')}</Button>
          </ModalActions>
        </Modal>
      )}

      {deleting && (
        <Modal title={t('حذف المحرف')} size="sm" onClose={() => setDeletingId(null)}>
          <p className="text-sm leading-7">
            {tx('سيُحذف المحرف {name} مع رسمه. تستطيع التراجع خلال خمس ثوانٍ.', { name: <span dir="ltr" className="font-mono">{deleting.name}</span> })}
          </p>
          {detachNote([deleting.id])}
          <ModalActions>
            <Button onClick={() => setDeletingId(null)}>{t('إلغاء')}</Button>
            <Button
              variant="primary"
              onClick={() => {
                deleteWithUndo([deleting.id], t('حُذف المحرف {name}', { name: deleting.name }));
                setDeletingId(null);
              }}
            >
              {t('حذف')}
            </Button>
          </ModalActions>
        </Modal>
      )}

      {derivingId && (
        <DeriveModal glyphs={project.glyphs} sourceId={derivingId} onDerive={props.onAddDerived} onClose={() => setDerivingId(null)} />
      )}

      {bulkWarn && (
        <Modal title={t('حذف محارف مستعملة مكوّناتٍ')} size="sm" onClose={() => setBulkWarn(null)}>
          <p className="text-sm leading-7">{t('سيُحذف {n} محرف.', { n: bulkWarn.ids.length })}</p>
          {detachNote(bulkWarn.ids)}
          <ModalActions>
            <Button onClick={() => setBulkWarn(null)}>{t('إلغاء')}</Button>
            <Button
              variant="primary"
              onClick={() => {
                deleteWithUndo(bulkWarn.ids, bulkWarn.message);
                setBulkWarn(null);
                stopSelecting();
              }}
            >
              {t('حذف')}
            </Button>
          </ModalActions>
        </Modal>
      )}

      {confirmEmpty && (
        <Modal title={t('حذف المحارف غير المرسومة')} size="sm" onClose={() => setConfirmEmpty(false)}>
          <p className="text-sm leading-7">
            {tx('سيُحذف {n} محرف لم يُرسم فيه مسار مغلق بعد (محرف الفراغ يبقى). تستطيع التراجع خلال خمس ثوانٍ، أو إعادتها من المجموعات الجاهزة.', { n: <span className="font-mono">{notReadyIds.length}</span> })}
          </p>
          {detachNote(notReadyIds)}
          <ModalActions>
            <Button onClick={() => setConfirmEmpty(false)}>{t('إلغاء')}</Button>
            <Button
              variant="primary"
              onClick={() => {
                deleteWithUndo(notReadyIds, t('حُذف {n} محرف فارغ', { n: notReadyIds.length }));
                setConfirmEmpty(false);
              }}
            >
              {t('حذف')}
            </Button>
          </ModalActions>
        </Modal>
      )}
    </div>
  );
};
