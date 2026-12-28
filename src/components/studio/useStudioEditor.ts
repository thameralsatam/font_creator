import { roundCorners, removeRedundant } from '../../utils/pathOps';
import { t } from '../../i18n';
import { booleanContours, type BoolOp } from '../../utils/pathBool';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type AnchorPoint, type Contour, type FontMetrics, type Glyph, type GlyphComponent, type PathNode, type Vec } from '../../types/font';
import {
  LIMITS,
  clampPoint,
  addContourWithNode,
  allNodeIds,
  appendNode,
  autoSmoothNodes,
  boundsOfTouched,
  centerInAdvance,
  clampAdvance,
  closeContour,
  closeContours,
  constrainAngle,
  cornerNodes,
  countNodes,
  deleteNodes,
  duplicateContours,
  pasteContours,
  GRID_SIZES,
  fixDirections,
  flipHFn,
  flipVFn,
  hitContour,
  hitEndpoint,
  hitHandle,
  hitNode,
  insertNodeOnSegment,
  moveNodes,
  nearestOnContours,
  openContourAt,
  newNode,
  nodesInRect,
  removeContour,
  reverseContour,
  reverseContours,
  rotateFn,
  scaleFn,
  setHandle,
  setLsb,
  setRsb,
  setSymmetricHandles,
  signedArea,
  smoothNodes,
  mirrorNodes,
  lockNodes,
  plainNodes,
  rulerSnap,
  alignContours,
  distributeContours,
  type AlignMode,
  boundsOf,
  canPullOutHandles,
  contoursWithNodes,
  snapPoint,
  transformNodes,
  wholeContourIds,
  wrongDirectionCount,
  gridNudgeDelta,
  type Snapshot,
  transformAnchors,
  type SnapContext,
  type SnapResult,
} from '../../utils/pathEdit';
import { addShape, buildShape, shapeBox, type ShapeBox, type ShapeKind } from '../../utils/shapes';

export type ToolId = 'select' | 'pen' | 'hand' | 'ruler' | 'rect' | 'ellipse' | 'free';

/** معاينة الشكل أثناء سحبه. */
export interface ShapeDraft {
  kind: ShapeKind;
  box: ShapeBox;
}

export interface Measure {
  a: Vec;
  b: Vec;
}

/** replace = تحديد جديد، add = جمع إلى ما سبق، subtract = طرح مما سبق. */
export type SelectMode = 'replace' | 'add' | 'subtract';

export interface PointerInfo {
  world: Vec;
  screen: Vec;
  shift: boolean;
  alt: boolean;
  touch: boolean;
}

export interface Rect {
  a: Vec;
  b: Vec;
}

export interface HoverTarget {
  kind: 'node' | 'handle' | 'contour' | 'first' | 'end' | 'remove' | 'insert';
  id: string;
}

export interface PenPreview {
  from: Vec;
  fromHandle: Vec | null;
  to: Vec;
}

interface Options {
  glyph: Glyph;
  metrics: FontMetrics;
  /** مقياس العرض الحالي (بكسل لكل وحدة خط). */
  scale: number;
  /** false أثناء وضع التعليمات: لا يستجيب المحرر لأي مؤشر أو مفتاح، وتبقى حالته كما هي. */
  enabled?: boolean;
  onUpdateGlyph: (updater: (g: Glyph) => Glyph) => void;
  /** مسارات المكوّنات المعطاة بمواضعها (تدخل في حساب العارضين والتوسيط). */
  lockedOf?: (components: GlyphComponent[] | undefined) => Contour[];
}

type Gesture =
  | { kind: 'none' }
  | { kind: 'measure'; pre: Snapshot; start: Vec }
  | { kind: 'shape'; pre: Snapshot; start: Vec }
  | { kind: 'free'; pre: Snapshot; pts: Vec[] }
  | {
      kind: 'drag';
      pre: Snapshot;
      base: Contour[];
      ids: ReadonlySet<string>;
      startWorld: Vec;
      startScreen: Vec;
      grab: Vec;
      mode: 'point' | 'delta';
      toggleId: string | null;
      moved: boolean;
    }
  | {
      kind: 'handle';
      pre: Snapshot;
      base: Contour[];
      nodeId: string;
      which: 'in' | 'out';
      origin: Vec;
      moved: boolean;
    }
  | {
      kind: 'marquee';
      pre: Snapshot;
      start: Vec;
      startScreen: Vec;
      selMode: SelectMode;
      initial: ReadonlySet<string>;
      moved: boolean;
    }
  | {
      kind: 'pen';
      pre: Snapshot;
      base: Contour[];
      nodeId: string;
      origin: Vec;
      startScreen: Vec;
      moved: boolean;
    };

const EMPTY: ReadonlySet<string> = new Set();
/** تاريخ التراجع لكل محرف ما دامت الصفحة مفتوحة. */
type History = { snap: Snapshot; past: Snapshot[]; future: Snapshot[] };
const HIST_KEY = 'font-studio-hist';
// آخر محرف كان مفتوحاً يبقى تاريخه بعد إعادة تحميل الصفحة
const histories = new Map<string, History>(
  (() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(HIST_KEY) ?? 'null') as [string, History] | null;
      return saved ? [saved] : [];
    } catch {
      return [];
    }
  })()
);
function keepHistory(id: string, h: History) {
  histories.set(id, h);
  try {
    sessionStorage.setItem(HIST_KEY, JSON.stringify([id, { snap: h.snap, past: h.past.slice(-20), future: h.future.slice(-20) }]));
  } catch {
    /* أكبر من سعة التخزين: يبقى في الذاكرة */
  }
}
const HISTORY_MAX = 100;
const NUDGE_COALESCE_MS = 700;
const DRAG_PX = 3;
const PEN_DRAG_PX = 5;

const dist = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y);

export /** حافظة المسارات داخل التطبيق، تبقى عند الانتقال بين المحارف. */
const GRID_KEY = 'font-studio-grid';
const SNAP_SEEN = 'font-studio-snap-seen';
const CLIP_KEY = 'font-studio-clip';

/** تبسيط خط الإصبع (Ramer–Douglas–Peucker) ثم مسار بنقاطه. */
function simplify(pts: Vec[], tol: number): Vec[] {
  if (pts.length < 3) return pts;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const len = dist(a, b);
  let at = 0;
  let max = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const d = len < 1e-6 ? dist(p, a) : Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / len;
    if (d > max) {
      max = d;
      at = i;
    }
  }
  return max <= tol ? [a, b] : [...simplify(pts.slice(0, at + 1), tol).slice(0, -1), ...simplify(pts.slice(at), tol)];
}
function freeContour(pts: Vec[], tol: number, closed: boolean): Contour {
  const out = simplify(pts, tol);
  // نهاية عادت إلى البداية لا تُكرَّر
  if (closed && out.length > 3 && dist(out[0], out[out.length - 1]) <= tol * 4) out.pop();
  return { id: 'free-' + pts.length + '-' + Math.round(pts[0].x), closed, nodes: out.map((p) => newNode(Math.round(p.x), Math.round(p.y))) };
}
const readPref = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

import { uid } from '../../utils/fontLogic';
type Clip = { from: string; contours: Contour[]; components: GlyphComponent[]; width: number };
let clipboard: Clip | null = (() => {
  try {
    return JSON.parse(sessionStorage.getItem('font-studio-clip') ?? 'null') as Clip | null;
  } catch {
    return null;
  }
})();

const MSG = {
  maxNodes: t('وصل المحرف إلى الحد الأقصى من النقاط ({n}).', { n: LIMITS.maxNodes }),
  maxContours: t('وصل المحرف إلى الحد الأقصى من المسارات ({n}).', { n: LIMITS.maxContours }),
  needSelection: t('حدد نقطة أو أكثر أولاً.'),
  outOfRange: t('التحويل سيُخرج الرسم عن الحدود المسموحة للمحرف.'),
  noDrawing: t('لا يوجد رسم في هذا المحرف.'),
  badMetric: t('القيمة تُخرج الرسم أو العرض عن الحدود المسموحة.'),
  noOpenPath: t('لا يوجد مسار مفتوح بثلاث نقاط أو أكثر ليُغلق.'),
  needOneClosed: t('حدد نقطة واحدة على مسار مغلق لفتحه عندها.'),
  dirsOk: t('اتجاه كل المسارات صحيح، لا حاجة لتغيير.'),
  alignFail: t('لا مسارات للمحاذاة، أو ستخرج عن حدود المحرف.'),
  distributeFail: t('التوزيع يحتاج ثلاثة مسارات على الأقل، أو يُخرج الرسم عن الحدود.'),
  badValue: t('أدخل أرقاماً صالحة: النسبة أكبر من صفر.'),
  copied: t('نُسخت المسارات المحددة.'),
  cutDone: t('قُصّت المسارات المحددة.'),
  clipEmpty: t('لا شيء منسوخ للصق.'),
  snapOn: t('الالتصاق بالشبكة شغّال. تستطيع إيقافه من قائمة العرض.'),
  cannotPaste: t('اللصق يتجاوز حدود النقاط أو المسارات أو مساحة المحرف.'),
  cannotDuplicate: t('التكرار يتجاوز حدود النقاط أو المسارات أو مساحة المحرف.'),
} as const;

/**
 * محرك التحرير: الأدوات والتحديد والالتصاق والتراجع والإعادة.
 * مصدر الحقيقة الوحيد للرسم هو glyph.contours. هذا المحرك يحتفظ بنسخة عمل متزامنة (work)
 * حتى لا تُقرأ قيمة قديمة بين حدثين متتاليين قبل إعادة الرسم.
 */
export function useStudioEditor({ glyph, metrics, scale, enabled = true, onUpdateGlyph, lockedOf }: Options) {
  const lockedRef = useRef(lockedOf);
  lockedRef.current = lockedOf;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const metricsRef = useRef(metrics);
  metricsRef.current = metrics;
  const updateRef = useRef(onUpdateGlyph);
  updateRef.current = onUpdateGlyph;
  const guidesRef = useRef(glyph.guides);
  guidesRef.current = glyph.guides;

  /* ---------- نسخة العمل ---------- */
  const work = useRef<Snapshot>({ contours: glyph.contours, advanceWidth: glyph.advanceWidth, anchors: glyph.anchors, components: glyph.components });
  const applied = useRef<Snapshot>(work.current);
  if (
    applied.current.contours !== glyph.contours ||
    applied.current.advanceWidth !== glyph.advanceWidth ||
    applied.current.anchors !== glyph.anchors ||
    applied.current.components !== glyph.components
  ) {
    // تغيير خارجي (مثل تبديل المحرف): نتبنّاه
    work.current = { contours: glyph.contours, advanceWidth: glyph.advanceWidth, anchors: glyph.anchors, components: glyph.components };
    applied.current = work.current;
  }

  /* ---------- الحالة ---------- */
  const [tool, setToolState] = useState<ToolId>('select');
  const toolRef = useRef<ToolId>('select');
  const [selection, setSelectionState] = useState<ReadonlySet<string>>(EMPTY);
  const selRef = useRef<ReadonlySet<string>>(EMPTY);
  const [penId, setPenIdState] = useState<string | null>(null);
  const penRef = useRef<string | null>(null);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [measure, setMeasureState] = useState<Measure | null>(null);
  const measureRef = useRef<Measure | null>(null);
  const setMeasure = (m: Measure | null) => {
    measureRef.current = m;
    setMeasureState(m);
  };
  const [shapeDraft, setShapeDraftState] = useState<ShapeDraft | null>(null);
  const shapeRef = useRef<ShapeDraft | null>(null);
  const setShapeDraft = (d: ShapeDraft | null) => {
    shapeRef.current = d;
    setShapeDraftState(d);
  };
  const [preview, setPreview] = useState<PenPreview | null>(null);
  const [snapMark, setSnapMark] = useState<SnapResult | null>(null);
  const [hover, setHoverState] = useState<HoverTarget | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [spaceHeld, setSpaceHeld] = useState(false);
  // اختيار الشبكة يبقى بين الحروف والزيارات
  const [gridStep, setGridStep] = useState(() => {
    const saved = Number(readPref(GRID_KEY)?.split(':')[0]);
    return (GRID_SIZES as readonly number[]).includes(saved) ? saved : 50;
  });
  const [snapGrid, setSnapGrid] = useState(() => readPref(GRID_KEY)?.split(':')[1] !== 'off');
  useEffect(() => {
    try {
      localStorage.setItem(GRID_KEY, `${gridStep}:${snapGrid ? 'on' : 'off'}`);
    } catch { /* التخزين محجوب: يبقى الاختيار لهذه الزيارة */ }
  }, [gridStep, snapGrid]);
  const settings = useRef({ gridStep, snapGrid });
  settings.current = { gridStep, snapGrid };

  const gesture = useRef<Gesture>({ kind: 'none' });
  const past = useRef<Snapshot[]>([]);
  const future = useRef<Snapshot[]>([]);
  const lastKey = useRef<{ key: string; at: number } | null>(null);
  const [counts, setCounts] = useState({ past: 0, future: 0 });
  const noticeTimer = useRef<number | undefined>(undefined);
  const hoverRef = useRef<HoverTarget | null>(null);
  const lastDown = useRef<{ at: number; x: number; y: number; count: number } | null>(null);
  const [selectMode, setSelectModeState] = useState<SelectMode>('replace');
  const modeRef = useRef<SelectMode>('replace');
  const setSelectMode = (m: SelectMode) => {
    modeRef.current = m;
    setSelectModeState(m);
  };

  const setSelection = (ids: ReadonlySet<string>) => {
    selRef.current = ids;
    setSelectionState(ids);
  };
  const setPenId = (id: string | null) => {
    penRef.current = id;
    setPenIdState(id);
  };
  const setHover = (h: HoverTarget | null) => {
    const a = hoverRef.current;
    if (a?.kind === h?.kind && a?.id === h?.id) return;
    hoverRef.current = h;
    setHoverState(h);
  };
  const flash = (msg: string) => {
    setNotice(msg);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 2600);
  };
  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);

  /* ---------- تطبيق وتسجيل ---------- */
  const apply = (patch: Partial<Snapshot>) => {
    const next: Snapshot = { ...work.current, ...patch };
    work.current = next;
    applied.current = next;
    updateRef.current((g) => ({
      ...g,
      contours: next.contours,
      advanceWidth: next.advanceWidth,
      anchors: next.anchors ?? g.anchors,
      ...(next.components || g.components ? { components: next.components } : {}),
    }));
  };

  const syncCounts = () =>
    setCounts({ past: past.current.length, future: future.current.length });

  const pushHistory = (snap: Snapshot, key?: string) => {
    const now = Date.now();
    if (key && lastKey.current?.key === key && now - lastKey.current.at < NUDGE_COALESCE_MS) {
      lastKey.current.at = now;
      return;
    }
    lastKey.current = key ? { key, at: now } : null;
    past.current.push(snap);
    if (past.current.length > HISTORY_MAX) past.current.shift();
    future.current = [];
    syncCounts();
  };

  /** تعديل مسجّل في التراجع. */
  const commit = (patch: Partial<Snapshot>, key?: string) => {
    pushHistory(work.current, key);
    apply(patch);
  };

  /** تحديد صالح: يستبعد نقاطاً حُذفت أو اختفت بالتراجع. */
  const liveSelection = (): ReadonlySet<string> => {
    const live = allNodeIds(work.current.contours);
    const out = new Set<string>();
    selRef.current.forEach((id) => {
      if (live.has(id)) out.add(id);
    });
    return out;
  };

  const penContour = (): Contour | null => {
    const id = penRef.current;
    return (id && work.current.contours.find((c) => c.id === id)) || null;
  };

  const snapCtx = (): SnapContext => ({
    metrics: metricsRef.current,
    gridStep: settings.current.gridStep,
    snapGrid: settings.current.snapGrid,
  });

  /* ---------- القلم ---------- */
  const finishPen = () => {
    const c = penContour();
    if (c && c.nodes.length < 2) {
      commit({ contours: removeContour(work.current.contours, c.id) });
    }
    setPenId(null);
    setPreview(null);
  };

  const setTool = (t: ToolId) => {
    if (t === toolRef.current) return;
    cancelGesture();
    finishPen();
    toolRef.current = t;
    setToolState(t);
    setMeasure(null);
    setShapeDraft(null);
    setMarquee(null);
    setSnapMark(null);
    setHover(null);
  };

  // مرة واحدة: الالتصاق يحرّك النقاط، فليعرف المستخدم أين يطفئه
  const warnSnap = () => {
    if (!settings.current.snapGrid || readPref(SNAP_SEEN)) return;
    try {
      localStorage.setItem(SNAP_SEEN, '1');
    } catch {
      /* التخزين غير متاح */
    }
    flash(MSG.snapOn);
  };

  /* ---------- الإيماءات ---------- */
  const cancelGesture = () => {
    const g = gesture.current;
    if (g.kind !== 'none') {
      if (work.current.contours !== g.pre.contours || work.current.advanceWidth !== g.pre.advanceWidth) {
        apply(g.pre);
      }
      gesture.current = { kind: 'none' };
    }
    setShapeDraft(null);
    setMarquee(null);
    setSnapMark(null);
  };

  const hitRadius = (touch: boolean, mouse: number, fingers: number) =>
    (touch ? fingers : mouse) / scaleRef.current;

  /** نقطة المسطرة: التصاق بالنقاط والمقابض وحواف الشكل، ثم بخطوط المقاييس. Alt يعطّل الالتصاق. */
  const rulerPoint = (info: PointerInfo, from?: Vec): Vec => {
    if (!info.alt) {
      const hit = rulerSnap(work.current.contours, info.world, hitRadius(info.touch, 10, 16));
      if (hit) {
        setSnapMark({ x: hit.x, y: hit.y, kind: 'point' });
        return { x: hit.x, y: hit.y };
      }
    }
    // الشبكة والمقاييس حسب إعداد الالتصاق، ثم يستقيم الخط أفقياً أو رأسياً إن اقترب منهما
    const s = snapPoint(info.world, snapCtx(), info.alt);
    const pt = { x: s.x, y: s.y };
    if (from && !info.alt) {
      const thr = 6 / scaleRef.current;
      if (Math.abs(pt.x - from.x) < thr) pt.x = from.x;
      if (Math.abs(pt.y - from.y) < thr) pt.y = from.y;
    }
    return pt;
  };

  /** نقطة الشكل: التقاط الشبكة والمقاييس والنقاط، داخل حدود المحرف، بأعداد صحيحة. Alt يعطّل الالتصاق. */
  const shapePoint = (info: PointerInfo): Vec => {
    const s = snapPoint(info.world, snapCtx(), info.alt);
    const c = clampPoint({ x: s.x, y: s.y }, metricsRef.current);
    return { x: Math.round(c.x), y: Math.round(c.y) };
  };

  const pointerDown = (info: PointerInfo) => {
    if (!enabledRef.current) return;
    const t = toolRef.current;
    if (t === 'hand') return;
    const contours = work.current.contours;
    const pre = work.current;

    if (t === 'pen' || t === 'rect' || t === 'ellipse') warnSnap();
    if (t === 'pen') return penDown(info);

    if (t === 'free') {
      gesture.current = { kind: 'free', pre, pts: [clampPoint(info.world, metricsRef.current)] };
      return;
    }

    if (t === 'rect' || t === 'ellipse') {
      const start = shapePoint(info);
      gesture.current = { kind: 'shape', pre, start };
      setShapeDraft({ kind: t, box: shapeBox(start, start) });
      return;
    }

    if (t === 'ruler') {
      const start = rulerPoint(info);
      gesture.current = { kind: 'measure', pre, start };
      setMeasure({ a: start, b: start });
      return;
    }

    if (t === 'select') {
      const now = Date.now();
      const prev = lastDown.current;
      const fast = prev && now - prev.at < 380 && Math.hypot(info.screen.x - prev.x, info.screen.y - prev.y) < 8;
      const count = fast ? prev.count + 1 : 1;
      lastDown.current = { at: now, x: info.screen.x, y: info.screen.y, count };
      // مرتان على نقطة: عادية أو ناعمة. مرتان على المحيط: نقطة جديدة بين نقطتين.
      if (count === 2) {
        lastDown.current = null;
        if (doubleClick(info, false) || doubleClick(info, true)) return;
      }
      const sel = liveSelection();
      const hh = hitHandle(contours, sel, info.world, hitRadius(info.touch, 8, 14));
      if (hh) {
        const n = contours.flatMap((c) => c.nodes).find((x) => x.id === hh.nodeId);
        if (n) {
          gesture.current = {
            kind: 'handle',
            pre,
            base: contours,
            nodeId: hh.nodeId,
            which: hh.which,
            origin: { x: n.x, y: n.y },
            moved: false,
          };
          return;
        }
      }
      const hn = hitNode(contours, info.world, hitRadius(info.touch, 9, 16));
      if (hn) {
        const node = contours.flatMap((c) => c.nodes).find((x) => x.id === hn.nodeId)!;
        const mode = modeRef.current;
        // Alt + سحب من نقطة بلا مقبضين (سطح المكتب): يُخرج منها مقبضين متماثلين لصنع منحنى
        if (info.alt && !info.touch && mode !== 'subtract' && canPullOutHandles(node)) {
          setSelection(new Set([hn.nodeId]));
          gesture.current = {
            kind: 'pen',
            pre,
            base: contours,
            nodeId: hn.nodeId,
            origin: { x: node.x, y: node.y },
            startScreen: info.screen,
            moved: false,
          };
          return;
        }
        if (mode === 'subtract') {
          const rest = new Set(sel);
          rest.delete(hn.nodeId);
          setSelection(rest);
          return;
        }
        let ids: ReadonlySet<string> = sel;
        let toggleId: string | null = null;
        if (mode === 'add') {
          ids = new Set([...sel, hn.nodeId]);
        } else if (info.shift) {
          if (sel.has(hn.nodeId)) toggleId = hn.nodeId;
          else ids = new Set([...sel, hn.nodeId]);
        } else if (!sel.has(hn.nodeId)) {
          ids = new Set([hn.nodeId]);
        }
        setSelection(ids);
        gesture.current = {
          kind: 'drag',
          pre,
          base: contours,
          ids,
          startWorld: info.world,
          startScreen: info.screen,
          grab: { x: node.x, y: node.y },
          mode: 'point',
          toggleId,
          moved: false,
        };
        return;
      }
      // داخل الشكل أو على محيطه: يُمسك المسار كله ويُسحب
      const hc = modeRef.current === 'replace' ? hitContour(contours, info.world, hitRadius(info.touch, 8, 14)) : null;
      if (hc) {
        const ids = new Set(contours.find((x) => x.id === hc)!.nodes.map((n) => n.id));
        if (info.shift) sel.forEach((id) => ids.add(id));
        setSelection(ids);
        gesture.current = { kind: 'drag', pre, base: contours, ids, startWorld: info.world, startScreen: info.screen, grab: info.world, mode: 'delta', toggleId: null, moved: false };
        return;
      }
      const mode = modeRef.current;
      const selMode: SelectMode = mode === 'replace' && info.shift ? 'add' : mode;
      const initial = selMode === 'replace' ? EMPTY : sel;
      if (selMode === 'replace') setSelection(EMPTY);
      gesture.current = {
        kind: 'marquee',
        pre,
        start: info.world,
        startScreen: info.screen,
        selMode,
        initial,
        moved: false,
      };
    }
  };

  /**
   * دائرة إغلاق المسار: لا تعمل قبل ثلاث نقاط، وتضيق في الأشكال الصغيرة كي لا تبتلع النقطة التالية.
   */
  const closeRadius = (info: PointerInfo, nodes: PathNode[]) =>
    nodes.length < 3
      ? 0
      : Math.min(hitRadius(info.touch, 10, 18), 0.6 * Math.min(...nodes.slice(1).map((n) => dist(n, nodes[0]))));

  const penDown = (info: PointerInfo) => {
    const m = metricsRef.current;
    const pre = work.current;
    const contours = pre.contours;
    const rEnd = hitRadius(info.touch, 10, 18);
    const pen = penContour();
    const snapped = (anchor?: Vec): Vec => {
      const s = snapPoint(info.world, snapCtx(), info.alt);
      return info.shift && anchor ? constrainAngle(anchor, s) : s;
    };

    if (pen) {
      const first = pen.nodes[0];
      // النقرة على موضع النقطة الأولى تغلق، ولو كان الالتصاق قد أزاحها عن موضع اللمس
      if (pen.nodes.length >= 3 && (dist(info.world, first) <= closeRadius(info, pen.nodes) || dist(snapped(), first) < 1)) {
        const closed = closeContour(contours, pen.id);
        const fixed = fixDirections(closed);
        const mine = fixed.find((c) => c.id === pen.id);
        commit({ contours: closed.map((c) => (c.id === pen.id && mine ? mine : c)) });
        setPenId(null);
        setPreview(null);
        setSelection(EMPTY);
        return;
      }
      if (countNodes(contours) >= LIMITS.maxNodes) {
        flash(MSG.maxNodes);
        return;
      }
      const last = pen.nodes[pen.nodes.length - 1];
      const p = snapped(last);
      if (dist(p, last) < 1) return;
      const node = newNode(p.x, p.y);
      apply({ contours: appendNode(contours, pen.id, node) });
      setSelection(new Set([node.id]));
      gesture.current = {
        kind: 'pen',
        pre,
        base: work.current.contours,
        nodeId: node.id,
        origin: p,
        startScreen: info.screen,
        moved: false,
      };
      return;
    }

    const ep = hitEndpoint(contours, info.world, rEnd);
    if (!ep) {
      // مسار موجود (مغلق أو مفتوح): نقطة = حذفها، مقطع = إدراج نقطة عليه
      const hn = hitNode(contours, info.world, rEnd);
      if (hn) {
        // أول نقرة تحدد النقطة، والنقر على المحددة يحذفها: لمسة خاطئة لا تخرب الشكل
        if (liveSelection().has(hn.nodeId)) {
          commit({ contours: deleteNodes(contours, new Set([hn.nodeId])) });
          setSelection(EMPTY);
        } else setSelection(new Set([hn.nodeId]));
        return;
      }
      const seg = nearestOnContours(contours, info.world, hitRadius(info.touch, 8, 14));
      if (seg) {
        insertAt(seg.contourId, seg.index, seg.t, pre, info);
        return;
      }
    }
    if (ep) {
      if (ep.end === 'first') {
        apply({
          contours: contours.map((c) => (c.id === ep.contourId ? reverseContour(c) : c)),
        });
      }
      setPenId(ep.contourId);
      setSelection(new Set([ep.nodeId]));
      return;
    }

    if (contours.length >= LIMITS.maxContours) {
      flash(MSG.maxContours);
      return;
    }
    if (countNodes(contours) >= LIMITS.maxNodes) {
      flash(MSG.maxNodes);
      return;
    }
    const p = snapped();
    const node = newNode(p.x, p.y);
    const added = addContourWithNode(contours, node);
    apply({ contours: added.contours });
    setPenId(added.contourId);
    setSelection(new Set([node.id]));
    void m;
    gesture.current = {
      kind: 'pen',
      pre,
      base: work.current.contours,
      nodeId: node.id,
      origin: p,
      startScreen: info.screen,
      moved: false,
    };
  };

  /** يدرج نقطة على مقطع ويبدأ سحبها فوراً. */
  const insertAt = (contourId: string, index: number, t: number, pre: Snapshot, info: PointerInfo): boolean => {
    const res = insertNodeOnSegment(work.current.contours, contourId, index, t);
    if (!res) {
      flash(MSG.maxNodes);
      return false;
    }
    apply({ contours: res.contours });
    setSelection(new Set([res.nodeId]));
    const n = res.contours.flatMap((c) => c.nodes).find((x) => x.id === res.nodeId)!;
    gesture.current = {
      kind: 'drag',
      pre,
      base: work.current.contours,
      ids: new Set([res.nodeId]),
      startWorld: info.world,
      startScreen: info.screen,
      grab: { x: n.x, y: n.y },
      mode: 'point',
      toggleId: null,
      moved: false,
    };
    return true;
  };

  /** نقر مزدوج بأداة التحديد: على نقطة يبدّل ناعمة/زاوية، وعلى مقطع يدرج نقطة. */
  const doubleClick = (info: PointerInfo, segment: boolean): boolean => {
    const contours = work.current.contours;
    const pre = work.current;
    const hn = hitNode(contours, info.world, hitRadius(info.touch, 9, 16));
    if (hn && segment) return false;
    if (hn) {
      const node = contours.flatMap((c) => c.nodes).find((x) => x.id === hn.nodeId)!;
      const ids = new Set([hn.nodeId]);
      // له مقبضان: يرجع نقطة عادية. بلا مقبضين: يصير ناعماً تلقائياً.
      const next =
        node.handleIn || node.handleOut
          ? plainNodes(contours, ids)
          : autoSmoothNodes(contours, ids, metricsRef.current);
      commit({ contours: next });
      setSelection(ids);
      return true;
    }
    if (!segment) return false;
    const seg = nearestOnContours(contours, info.world, hitRadius(info.touch, 8, 14));
    if (seg) {
      gesture.current = { kind: 'none' };
      return insertAt(seg.contourId, seg.index, seg.t, pre, info);
    }
    return false;
  };

  const resolveHover = (info: PointerInfo): HoverTarget | null => {
    const t = toolRef.current;
    const contours = work.current.contours;
    if (t === 'pen') {
      const pen = penContour();
      const rEnd = hitRadius(info.touch, 10, 18);
      if (pen && pen.nodes.length >= 3 && dist(info.world, pen.nodes[0]) <= closeRadius(info, pen.nodes)) {
        return { kind: 'first', id: pen.nodes[0].id };
      }
      if (!pen) {
        const ep = hitEndpoint(contours, info.world, rEnd);
        if (ep) return { kind: 'end', id: ep.nodeId };
        const hn = hitNode(contours, info.world, rEnd);
        if (hn) return { kind: 'remove', id: hn.nodeId };
        const seg = nearestOnContours(contours, info.world, hitRadius(info.touch, 8, 14));
        if (seg) return { kind: 'insert', id: `${seg.contourId}:${seg.index}:${Math.round(seg.point.x)}:${Math.round(seg.point.y)}` };
      }
      return null;
    }
    if (t === 'select') {
      const hh = hitHandle(contours, liveSelection(), info.world, hitRadius(info.touch, 8, 14));
      if (hh) return { kind: 'handle', id: `${hh.nodeId}:${hh.which}` };
      const hn = hitNode(contours, info.world, hitRadius(info.touch, 9, 16));
      if (hn) return { kind: 'node', id: hn.nodeId };
      const hc = hitContour(contours, info.world, hitRadius(info.touch, 8, 14));
      return hc ? { kind: 'contour', id: hc } : null;
    }
    return null;
  };

  const pointerMove = (info: PointerInfo) => {
    if (!enabledRef.current) return;
    const g = gesture.current;
    const m = metricsRef.current;

    if (g.kind === 'none') {
      if (info.touch) return;
      if (toolRef.current === 'rect' || toolRef.current === 'ellipse') {
        setHover(null);
        shapePoint(info);
        return;
      }
      setHover(resolveHover(info));
      if (toolRef.current === 'ruler') {
        rulerPoint(info);
        return;
      }
      if (toolRef.current === 'pen') {
        const pen = penContour();
        const last = pen?.nodes[pen.nodes.length - 1];
        const s = snapPoint(info.world, snapCtx(), info.alt);
        setPreview(
          pen && last
            ? {
                from: { x: last.x, y: last.y },
                fromHandle: last.handleOut,
                to: info.shift ? constrainAngle(last, s) : s,
              }
            : null
        );
      }
      return;
    }

    if (g.kind === 'free') {
      const p = clampPoint(info.world, m);
      if (dist(p, g.pts[g.pts.length - 1]) * scaleRef.current < 2) return;
      g.pts.push(p);
      apply({ contours: [...g.pre.contours, freeContour(g.pts, 2 / scaleRef.current, false)] });
      return;
    }

    if (g.kind === 'shape') {
      const e = shapePoint(info);
      const kind = shapeRef.current?.kind ?? (toolRef.current === 'ellipse' ? 'ellipse' : 'rect');
      setShapeDraft({ kind, box: shapeBox(g.start, e, info.shift) });
      return;
    }

    if (g.kind === 'measure') {
      const s = rulerPoint(info, g.start);
      const t = info.shift ? constrainAngle(g.start, s) : s;
      setMeasure({ a: g.start, b: { x: t.x, y: t.y } });
      return;
    }

    if (g.kind === 'drag') {
      if (!g.moved && dist(info.screen, g.startScreen) < DRAG_PX) return;
      g.moved = true;
      let dx: number;
      let dy: number;
      if (g.mode === 'point') {
        let target: Vec = {
          x: g.grab.x + (info.world.x - g.startWorld.x),
          y: g.grab.y + (info.world.y - g.startWorld.y),
        };
        if (info.shift) target = constrainAngle(g.grab, target);
        const s = snapPoint(target, snapCtx(), info.alt);
        const fin = info.shift ? constrainAngle(g.grab, s) : s;
        dx = fin.x - g.grab.x;
        dy = fin.y - g.grab.y;
      } else {
        let v: Vec = { x: info.world.x - g.startWorld.x, y: info.world.y - g.startWorld.y };
        if (info.shift) v = constrainAngle({ x: 0, y: 0 }, v);
        const step = settings.current.gridStep;
        const corner = settings.current.snapGrid && !info.alt ? boundsOf(g.base, g.ids) : null;
        // والشبكة مفعّلة تقع زاوية المحدد على تقاطع، فلا يبقى الرسم بين الخطوط
        const onGrid = (from: number, d: number) => (d === 0 ? 0 : Math.round((from + d) / step) * step - from);
        dx = corner ? onGrid(corner.xMin, v.x) : Math.round(v.x);
        dy = corner ? onGrid(corner.yMin, v.y) : Math.round(v.y);
      }
      apply({ contours: moveNodes(g.base, g.ids, dx, dy, m) });
      return;
    }

    if (g.kind === 'handle') {
      let target = info.world;
      const s = snapPoint(target, snapCtx(), info.alt);
      target = info.shift ? constrainAngle(g.origin, s) : s;
      g.moved = true;
      apply({
        contours: setHandle(g.base, g.nodeId, g.which, { x: target.x - g.origin.x, y: target.y - g.origin.y }, m),
      });
      return;
    }

    if (g.kind === 'marquee') {
      if (!g.moved && dist(info.screen, g.startScreen) < DRAG_PX) return;
      g.moved = true;
      setMarquee({ a: g.start, b: info.world });
      const inside = nodesInRect(work.current.contours, g.start, info.world);
      const insideSet = new Set(inside);
      if (g.selMode === 'subtract') {
        setSelection(new Set([...g.initial].filter((id) => !insideSet.has(id))));
      } else {
        setSelection(new Set([...(g.selMode === 'add' ? g.initial : EMPTY), ...inside]));
      }
      return;
    }

    // القلم: سحب بعد الإضافة يصنع مقبضين متماثلين
    if (!g.moved && dist(info.screen, g.startScreen) < PEN_DRAG_PX) return;
    g.moved = true;
    const s = snapPoint(info.world, snapCtx(), info.alt);
    const t = info.shift ? constrainAngle(g.origin, s) : s;
    apply({
      contours: setSymmetricHandles(g.base, g.nodeId, { x: t.x - g.origin.x, y: t.y - g.origin.y }, m),
    });
  };

  const pointerUp = (info: PointerInfo) => {
    if (!enabledRef.current && gesture.current.kind === 'none') return;
    const g = gesture.current;
    if (g.kind === 'none') return;
    gesture.current = { kind: 'none' };
    setMarquee(null);
    setSnapMark(null);

    if (g.kind === 'free') {
      apply(g.pre);
      const shape = freeContour(g.pts, 3 / scaleRef.current, true);
      if (shape.nodes.length < 3) return;
      const contours = g.pre.contours;
      if (contours.length >= LIMITS.maxContours) return void flash(MSG.maxContours);
      if (countNodes(contours) + shape.nodes.length > LIMITS.maxNodes) return void flash(MSG.maxNodes);
      const ids = new Set(shape.nodes.map((n) => n.id));
      const all = autoSmoothNodes([...contours, shape], ids, metricsRef.current);
      const fixed = fixDirections(all).find((c) => c.id === shape.id);
      commit({ contours: all.map((c) => (c.id === shape.id && fixed ? fixed : c)) });
      setSelection(EMPTY);
      return;
    }

    if (g.kind === 'shape') {
      const d = shapeRef.current;
      setShapeDraft(null);
      const shape = d ? buildShape(d.kind, d.box) : null;
      if (!shape) return;
      const contours = work.current.contours;
      if (contours.length >= LIMITS.maxContours) {
        flash(MSG.maxContours);
        return;
      }
      if (countNodes(contours) + shape.nodes.length > LIMITS.maxNodes) {
        flash(MSG.maxNodes);
        return;
      }
      const added = addShape(contours, shape);
      commit({ contours: added.contours });
      setSelection(new Set(added.shape.nodes.map((n) => n.id)));
      return;
    }

    if (g.kind === 'measure') {
      const m = measureRef.current;
      if (m && dist(m.a, m.b) < 1) setMeasure(null);
      return;
    }
    if (g.kind === 'drag' && !g.moved && g.toggleId) {
      const next = new Set(selRef.current);
      next.delete(g.toggleId);
      setSelection(next);
    }
    const changed =
      work.current.contours !== g.pre.contours || work.current.advanceWidth !== g.pre.advanceWidth;
    if (changed) pushHistory(g.pre);
    void info;
  };

  const pointerLeave = () => {
    if (gesture.current.kind !== 'none') return;
    setHover(null);
    setPreview(null);
    setSnapMark(null);
  };

  /* ---------- تراجع وإعادة ---------- */
  const undo = () => {
    const prev = past.current.pop();
    if (!prev) return;
    cancelGesture();
    future.current.push(work.current);
    lastKey.current = null;
    apply(prev);
    setPenId(null);
    setPreview(null);
    setSelection(liveSelection());
    syncCounts();
  };

  const redo = () => {
    const next = future.current.pop();
    if (!next) return;
    cancelGesture();
    past.current.push(work.current);
    lastKey.current = null;
    apply(next);
    setPenId(null);
    setPreview(null);
    setSelection(liveSelection());
    syncCounts();
  };

  /* ---------- أوامر ---------- */
  /** التحويلات تعمل دائماً على مسارات كاملة: المسارات التي فيها تحديد، أو المحرف كله. */
  const targetIds = (): ReadonlySet<string> => {
    const sel = liveSelection();
    return sel.size > 0 ? wholeContourIds(work.current.contours, sel) : allNodeIds(work.current.contours);
  };

  const selectAll = () => {
    setSelection(allNodeIds(work.current.contours));
  };

  const clearSelection = () => setSelection(EMPTY);
  const hasMeasure = () => measureRef.current !== null;
  const clearMeasure = () => setMeasure(null);

  /** المسارات التي فيها تحديد. */
  const selectedContours = (): Contour[] => contoursWithNodes(work.current.contours, liveSelection());

  const deleteSelection = () => {
    const sel = liveSelection();
    if (sel.size === 0) {
      flash(MSG.needSelection);
      return;
    }
    const wasPen = penContour();
    commit({ contours: deleteNodes(work.current.contours, sel) });
    if (wasPen && !penContour()) setPenId(null);
    setSelection(EMPTY);
  };

  const nudge = (dx: number, dy: number) => {
    const sel = liveSelection();
    if (sel.size === 0) return;
    const next = moveNodes(work.current.contours, sel, dx, dy, metricsRef.current);
    if (next === work.current.contours) return;
    commit({ contours: next }, 'nudge');
  };

  /**
   * تحريك باتجاه. مع الالتصاق بالشبكة: خطوة واحدة إلى أقرب خط شبكة في الاتجاه (Shift خمس خطوات)
   * مهما كانت قيمة الخطوة. بلا التصاق: free وحدة.
   */
  const nudgeDir = (ux: number, uy: number, free: number, big = false) => {
    const sel = liveSelection();
    if (sel.size === 0) return;
    if (!settings.current.snapGrid) return nudge(ux * free, uy * free);
    const b = boundsOf(work.current.contours, sel);
    if (!b) return;
    const g = settings.current.gridStep;
    const extra = big ? g * 4 : 0;
    const dx = ux ? gridNudgeDelta(b.xMin, ux > 0 ? 1 : -1, g) + Math.sign(ux) * extra : 0;
    const dy = uy ? gridNudgeDelta(b.yMin, uy > 0 ? 1 : -1, g) + Math.sign(uy) * extra : 0;
    nudge(dx, dy);
  };

  const runTransform = (fn: (p: Vec) => Vec, mirrored: boolean) => {
    const ids = targetIds();
    if (ids.size === 0) {
      flash(MSG.noDrawing);
      return;
    }
    const next = transformNodes(work.current.contours, ids, fn, mirrored, metricsRef.current);
    if (!next) {
      flash(MSG.outOfRange);
      return;
    }
    // بلا تحديد يشمل التحويل الرسم كله، فتتحول نقاط الارتكاز معه وتبقى في مكانها منه
    commit({ contours: next, ...(liveSelection().size === 0 ? { anchors: transformAnchors(work.current.anchors, fn) } : {}) });
  };

  /** تعديل نقاط الارتكاز (إضافة وحذف وسحب) ضمن سجل التراجع. */
  const setAnchors = (fn: (all: AnchorPoint[]) => AnchorPoint[], key?: string) => {
    commit({ anchors: fn(work.current.anchors ?? []) }, key);
  };

  /** تعديل مكوّنات المحرف (إضافة وإزاحة وحذف وفك) ضمن سجل التراجع. */
  const setComponents = (fn: (all: GlyphComponent[]) => GlyphComponent[], patch?: Partial<Snapshot>, key?: string) => {
    const next = fn(work.current.components ?? []);
    commit({ ...patch, components: next.length ? next : undefined }, key);
  };

  const center = () => {
    const b = boundsOfTouched(work.current.contours, liveSelection());
    return b ? { cx: (b.xMin + b.xMax) / 2, cy: (b.yMin + b.yMax) / 2 } : null;
  };

  const flip = (axis: 'h' | 'v') => {
    const c = center();
    if (!c) return flash(MSG.noDrawing);
    runTransform(axis === 'h' ? flipHFn(c.cx) : flipVFn(c.cy), true);
  };

  /** deg موجبة = عكس عقارب الساعة. */
  const rotate = (deg: number) => {
    const c = center();
    if (!c) return flash(MSG.noDrawing);
    runTransform(rotateFn(c.cx, c.cy, deg), false);
  };

  const scaleBy = (k: number) => {
    // مع الالتصاق بالشبكة يثبت الركن السفلي الأيسر فيبقى الرسم على تقاطعات الشبكة
    const b = boundsOfTouched(work.current.contours, liveSelection());
    const c = b && settings.current.snapGrid ? { cx: b.xMin, cy: b.yMin } : center();
    if (!c) return flash(MSG.noDrawing);
    runTransform(scaleFn(c.cx, c.cy, k), false);
  };

  const nodeOp = (fn: (c: Contour[], ids: ReadonlySet<string>) => Contour[]) => {
    const sel = liveSelection();
    if (sel.size === 0) return flash(MSG.needSelection);
    commit({ contours: fn(work.current.contours, sel) });
  };

  const smooth = () => nodeOp(smoothNodes);
  const mirror = () => nodeOp(mirrorNodes);
  const lock = () => nodeOp(lockNodes);
  const plain = () => nodeOp(plainNodes);

  const align = (mode: AlignMode) => {
    const m = metricsRef.current;
    const box = { xMin: 0, xMax: work.current.advanceWidth, yMin: m.descender, yMax: m.ascender };
    const next = alignContours(work.current.contours, liveSelection(), mode, box, m);
    if (!next) return flash(MSG.alignFail);
    commit({ contours: next });
  };

  const distribute = (axis: 'h' | 'v') => {
    const next = distributeContours(work.current.contours, liveSelection(), axis, metricsRef.current);
    if (!next) return flash(MSG.distributeFail);
    commit({ contours: next });
  };

  /** تدوير وتحجيم بقيم دقيقة حول نقطة ارتكاز من صندوق المحدد (ix من اليسار 0 إلى اليمين 2، iy من الأسفل 0 إلى الأعلى 2). */
  const transformPrecise = (o: { rotate: number; scaleX: number; scaleY: number; ix: number; iy: number }) => {
    const { rotate: deg, scaleX, scaleY, ix, iy } = o;
    if (![deg, scaleX, scaleY].every(Number.isFinite) || scaleX <= 0 || scaleY <= 0) return flash(MSG.badValue);
    const b = boundsOfTouched(work.current.contours, liveSelection());
    if (!b) return flash(MSG.noDrawing);
    const px = b.xMin + ((b.xMax - b.xMin) * ix) / 2;
    const py = b.yMin + ((b.yMax - b.yMin) * iy) / 2;
    const kx = scaleX / 100;
    const ky = scaleY / 100;
    const a = (deg * Math.PI) / 180;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    runTransform((p) => {
      const x = (p.x - px) * kx;
      const y = (p.y - py) * ky;
      return { x: px + x * cos - y * sin, y: py + x * sin + y * cos };
    }, false);
  };
  const corner = () => nodeOp(cornerNodes);
  const autoSmooth = () => nodeOp((c, ids) => autoSmoothNodes(c, ids, metricsRef.current));

  const reverse = () => {
    const before = work.current.contours;
    if (before.length === 0) return flash(MSG.noDrawing);
    const next = reverseContours(before, liveSelection());
    commit({ contours: next });
    const n = next.filter((c, i) => c !== before[i]).length;
    const one = next.find((c, i) => c !== before[i]);
    flash(
      n === 1 && one && one.closed && one.nodes.length >= 3
        ? signedArea(one) > 0 ? t('انعكس اتجاه المسار، وهو الآن عكس عقارب الساعة.') : t('انعكس اتجاه المسار، وهو الآن مع عقارب الساعة.')
        : t('انعكس اتجاه {n} مسار.', { n })
    );
  };

  /** تقريب الزوايا الحادة في المحدد بنصف قطر معطى. */
  const roundSelected = (radius: number) => {
    const sel = liveSelection();
    if (sel.size === 0) return flash(t('حدّد الزوايا التي تريد تقريبها أولاً.'));
    const r = roundCorners(work.current.contours, sel, Math.max(1, radius));
    if (r.count === 0) return flash(t('لا توجد في التحديد زاوية حادة ضلعاها مستقيمان.'));
    if (countNodes(r.contours) > LIMITS.maxNodes) return flash(MSG.maxNodes);
    commit({ contours: r.contours });
    setSelection(new Set(r.newIds));
    flash(t('قُرّبت {n} زاوية.', { n: r.count }));
  };

  /** حذف النقاط الزائدة في المحدد (أو في المحرف كله إن لم يوجد تحديد). */
  const simplifyPaths = () => {
    const r = removeRedundant(work.current.contours, liveSelection());
    if (r.removed === 0) return flash(t('لا توجد نقاط زائدة.'));
    commit({ contours: r.contours });
    flash(t('حُذفت {n} نقطة زائدة.', { n: r.removed }));
  };

  /** دمج أو طرح أو تقاطع المسارات المغلقة المحددة. الأول في الترتيب هو الأساس. */
  const booleanOp = async (op: BoolOp) => {
    const before = work.current.contours;
    const picked = new Set(selectedContours().map((c) => c.id));
    const shapes = before.filter((c) => picked.has(c.id) && c.closed && c.nodes.length >= 3);
    if (shapes.length < 2) return flash(t('حدّد مسارين مغلقين على الأقل (بنقطة من كل واحد).'));
    flash(t('جارٍ التنفيذ...'));
    const res = await booleanContours(shapes, op);
    if (work.current.contours !== before) return flash(t('تغيّر الرسم أثناء العملية، أعد المحاولة.'));
    if (!res) return flash(op === 'intersect' ? t('لا يوجد تقاطع بين المسارات.') : t('تعذّرت العملية على هذه المسارات.'));
    const at = before.findIndex((c) => picked.has(c.id) && shapes.includes(c));
    const rest = before.filter((c) => !shapes.includes(c));
    const next = [...rest.slice(0, at), ...res, ...rest.slice(at)];
    if (next.length > LIMITS.maxContours) return flash(MSG.maxContours);
    if (countNodes(next) > LIMITS.maxNodes) return flash(MSG.maxNodes);
    commit({ contours: fixDirections(next) });
    setSelection(allNodeIds(res));
    flash(op === 'unite' ? t('تم الدمج.') : op === 'subtract' ? t('تم الطرح.') : t('تم أخذ التقاطع.'));
  };

  const autoDirection = () => {
    const before = work.current.contours;
    if (before.length === 0) return flash(MSG.noDrawing);
    const n = wrongDirectionCount(before);
    if (n === 0) return flash(MSG.dirsOk);
    commit({ contours: fixDirections(before) });
    flash(t('صُحّح اتجاه {n} مسار: الخارجي عكس عقارب الساعة والثقوب معها.', { n }));
  };

  const closeSelected = () => {
    const before = work.current.contours;
    const closed = closeContours(before, liveSelection());
    if (!closed.some((c, i) => c !== before[i])) return flash(MSG.noOpenPath);
    const fixed = fixDirections(closed);
    // الاتجاه يُصحَّح للمسارات التي أُغلقت الآن فقط
    const next = closed.map((c, i) => (c !== before[i] ? fixed[i] : c));
    commit({ contours: next });
    if (penRef.current && !penContour()) setPenId(null);
    if (penContour()?.closed) {
      setPenId(null);
      setPreview(null);
    }
  };

  const openAtSelected = () => {
    const sel = liveSelection();
    const c = sel.size === 1 ? work.current.contours.find((x) => x.closed && x.nodes.some((n) => sel.has(n.id))) : null;
    if (!c) return flash(MSG.needOneClosed);
    commit({ contours: openContourAt(work.current.contours, [...sel][0]) });
  };

  const copySelection = (): boolean => {
    const sel = liveSelection();
    const src = work.current.contours.filter((c) => c.nodes.some((n) => sel.has(n.id)));
    // المكوّنات تُنسخ مع المحرف كله (كل مساراته محددة، أو لا مسارات له)
    const whole = src.length === work.current.contours.length;
    const components = whole ? (work.current.components ?? []) : [];
    if (src.length === 0 && components.length === 0) {
      flash(MSG.needSelection);
      return false;
    }
    clipboard = { from: glyph.id, contours: JSON.parse(JSON.stringify(src)) as Contour[], components: components.map((c) => ({ ...c })), width: glyph.advanceWidth };
    try {
      sessionStorage.setItem(CLIP_KEY, JSON.stringify(clipboard));
    } catch {
      /* تبقى في الذاكرة */
    }
    return true;
  };

  const copy = () => {
    if (copySelection()) flash(MSG.copied);
  };

  const cut = () => {
    if (!copySelection()) return;
    deleteSelection();
    flash(MSG.cutDone);
  };

  const paste = () => {
    if (!clipboard) return flash(MSG.clipEmpty);
    const same = clipboard.from === glyph.id;
    const res = pasteContours(work.current.contours, clipboard.contours, same ? 40 : 0, same ? -40 : 0, metricsRef.current);
    if (!res) return flash(MSG.cannotPaste);
    // اللصق في حرف فارغ (بلا مسارات ولا مكوّنات) يأخذ معه عرض مصدره
    const own = work.current.components ?? [];
    const empty = !same && work.current.contours.length === 0 && own.length === 0;
    // مكوّن يشير إلى هذا المحرف أو مكرر في موضعه لا يُضاف
    const added = same ? [] : clipboard.components.filter((c) => c.ref !== glyph.id && !own.some((o) => o.ref === c.ref && o.dx === c.dx && o.dy === c.dy));
    commit({ contours: res.contours, ...(added.length ? { components: [...own, ...added.map((c) => ({ ...c, id: uid('cmp') }))] } : {}), ...(empty ? { advanceWidth: clipboard.width } : {}) });
    setSelection(res.newIds);
  };

  const duplicate = () => {
    const res = duplicateContours(work.current.contours, liveSelection(), 40, -40, metricsRef.current);
    if (!res) return flash(MSG.cannotDuplicate);
    commit({ contours: res.contours });
    setSelection(res.newIds);
  };

  /** يضيف مسارات (من ملف SVG مثلاً) إلى الرسم أو يستبدله بها. يُسجَّل في التراجع. */
  const importContours = (incoming: Contour[], advanceWidth: number, replace: boolean) => {
    const base = replace ? [] : work.current.contours;
    const next = [...base, ...incoming];
    if (next.length > LIMITS.maxContours) return flash(MSG.maxContours);
    if (countNodes(next) > LIMITS.maxNodes) return flash(MSG.maxNodes);
    const fixed = fixDirections(next);
    const patch: Partial<Snapshot> = { contours: fixed };
    if (replace || base.length === 0) patch.advanceWidth = clampAdvance(advanceWidth, metricsRef.current);
    commit(patch);
    setSelection(allNodeIds(incoming.length ? fixed.filter((c) => incoming.some((i) => i.id === c.id)) : []));
  };

  const setAdvance = (v: number) => {
    const next = clampAdvance(v, metricsRef.current);
    if (next !== Math.round(v)) flash(t('العرض خارج المسموح، فضُبط على {n}.', { n: next }));
    if (next === work.current.advanceWidth) return;
    commit({ advanceWidth: next });
  };

  const applySnapshot = (s: Snapshot | null) => {
    if (!s) return flash(MSG.badMetric);
    commit(s);
  };
  const lockedNow = () => lockedRef.current?.(work.current.components);
  const changeLsb = (v: number) => applySnapshot(setLsb(work.current, v, metricsRef.current, lockedNow()));
  const changeRsb = (v: number) => applySnapshot(setRsb(work.current, v, metricsRef.current, lockedNow()));
  const centerGlyph = () => applySnapshot(centerInAdvance(work.current, metricsRef.current, lockedNow()));

  /* ---------- تبديل المحرف ---------- */
  // تاريخ التراجع يبقى لكل محرف ما دام المحرر مفتوحاً، ويُهمَل إن تغيّر المحرف من خارجه
  const kept = useRef(histories);
  const shown = useRef<{ id: string; snap: Snapshot }>({ id: glyph.id, snap: work.current });
  useEffect(() => {
    const left = shown.current;
    if (left.id !== glyph.id) kept.current.set(left.id, { snap: left.snap, past: past.current, future: future.current });
    const back = kept.current.get(glyph.id);
    const same =
      back &&
      back.snap.advanceWidth === glyph.advanceWidth &&
      (back.snap.contours === glyph.contours || JSON.stringify(back.snap.contours) === JSON.stringify(glyph.contours));
    past.current = same ? back.past : [];
    future.current = same ? back.future : [];
    lastKey.current = null;
    gesture.current = { kind: 'none' };
    penRef.current = null;
    selRef.current = EMPTY;
    setPenIdState(null);
    setMeasure(null);
    setSelectionState(EMPTY);
    setPreview(null);
    setMarquee(null);
    setSnapMark(null);
    setHover(null);
    syncCounts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [glyph.id]);
  useEffect(() => {
    shown.current = { id: glyph.id, snap: work.current };
  });
  useEffect(() => {
    const save = () => {
      const last = shown.current;
      keepHistory(last.id, { snap: last.snap, past: past.current, future: future.current });
    };
    window.addEventListener('pagehide', save);
    return () => {
      window.removeEventListener('pagehide', save);
      save();
    };
  }, []);

  /* ---------- لوحة المفاتيح ---------- */
  const latest = useRef({
    undo, redo, selectAll, clearSelection, deleteSelection, nudge, setTool, finishPen, duplicate, copy, cut, paste, hasMeasure, clearMeasure, nudgeDir,
  });
  latest.current = { undo, redo, selectAll, clearSelection, deleteSelection, nudge, setTool, finishPen, duplicate, copy, cut, paste, hasMeasure, clearMeasure, nudgeDir };

  useEffect(() => {
    const typing = (t: EventTarget | null) =>
      t instanceof HTMLElement &&
      (t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
    const onButton = (t: EventTarget | null) => t instanceof HTMLElement && t.tagName === 'BUTTON';

    const down = (e: KeyboardEvent) => {
      if (typing(e.target)) return;
      if (!enabledRef.current) return;
      const L = latest.current;
      const mod = e.ctrlKey || e.metaKey;

      if (mod) {
        if (e.code === 'KeyZ') {
          e.preventDefault();
          if (e.shiftKey) L.redo();
          else L.undo();
        } else if (e.code === 'KeyY') {
          e.preventDefault();
          L.redo();
        } else if (e.code === 'KeyA') {
          e.preventDefault();
          L.selectAll();
        } else if (e.code === 'KeyD') {
          e.preventDefault();
          L.duplicate();
        } else if (e.code === 'KeyC') {
          e.preventDefault();
          L.copy();
        } else if (e.code === 'KeyX') {
          e.preventDefault();
          L.cut();
        } else if (e.code === 'KeyV') {
          e.preventDefault();
          L.paste();
        }
        return;
      }
      if (e.altKey) return;

      switch (e.code) {
        case 'Space':
          if (!onButton(e.target)) {
            e.preventDefault();
            setSpaceHeld(true);
          }
          return;
        case 'Delete':
        case 'Backspace':
          e.preventDefault();
          L.deleteSelection();
          return;
        case 'Escape':
          if (document.querySelector('[role="menu"]')) return;
          if (gesture.current.kind === 'shape') {
            gesture.current = { kind: 'none' };
            setShapeDraft(null);
            setSnapMark(null);
          } else if (penRef.current) L.finishPen();
          else if (L.hasMeasure()) L.clearMeasure();
          else L.clearSelection();
          return;
        case 'Enter':
          if (!onButton(e.target) && penRef.current) L.finishPen();
          return;
        case 'ArrowLeft':
        case 'ArrowRight':
        case 'ArrowUp':
        case 'ArrowDown': {
          const step = e.shiftKey ? 10 : 1;
          const dx = e.code === 'ArrowLeft' ? -step : e.code === 'ArrowRight' ? step : 0;
          const dy = e.code === 'ArrowDown' ? -step : e.code === 'ArrowUp' ? step : 0;
          e.preventDefault();
          L.nudgeDir(Math.sign(dx), Math.sign(dy), step, e.shiftKey);
          return;
        }
        case 'KeyV':
          L.setTool('select');
          return;
        case 'KeyP':
          L.setTool('pen');
          return;
        case 'KeyH':
          L.setTool('hand');
          return;
        case 'KeyR':
          L.setTool('ruler');
          return;
        case 'KeyU':
          // U يفتح المستطيل، وبضغطة أخرى يتبدّل بين المستطيل والبيضوي
          L.setTool(toolRef.current === 'rect' ? 'ellipse' : 'rect');
          return;
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false);
    };
    const blur = () => setSpaceHeld(false);

    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, []);

  /* ---------- قيم للواجهة ---------- */
  const liveIds = useMemo(() => allNodeIds(glyph.contours), [glyph.contours]);
  const shownSelection = useMemo(() => {
    const out = new Set<string>();
    selection.forEach((id) => {
      if (liveIds.has(id)) out.add(id);
    });
    return out as ReadonlySet<string>;
  }, [selection, liveIds]);

  const activePen = penId ? glyph.contours.find((c) => c.id === penId) ?? null : null;
  const handleNodeIds = useMemo(() => {
    const out = new Set<string>(shownSelection);
    if (activePen) out.add(activePen.nodes[activePen.nodes.length - 1].id);
    return out as ReadonlySet<string>;
  }, [shownSelection, activePen]);

  return {
    tool,
    setTool,
    selection: shownSelection,
    handleNodeIds,
    penContourId: activePen ? activePen.id : null,
    marquee,
    preview,
    snapMark,
    hover,
    notice,
    notify: flash,
    spaceHeld,
    canUndo: counts.past > 0,
    canRedo: counts.future > 0,
    settings: { gridStep, snapGrid },
    setGridStep,
    setSnapGrid,
    pointerDown,
    pointerMove,
    pointerUp,
    pointerLeave,
    cancelGesture,
    undo,
    redo,
    selectAll,
    clearSelection,
    deleteSelection,
    finishPen,
    flip,
    rotate,
    scaleBy,
    smooth,
    corner,
    autoSmooth,
    nudge,
    selectMode,
    setSelectMode,
    reverse,
    autoDirection,
    roundSelected,
    simplifyPaths,
    booleanOp,
    closeSelected,
    openAtSelected,
    duplicate,
    copy,
    cut,
    paste,
    importContours,
    measure,
    shapeDraft,
    clearMeasure,
    mirror,
    lock,
    plain,
    align,
    distribute,
    transformPrecise,
    nudgeDir,
    setAdvance,
    changeLsb,
    changeRsb,
    centerGlyph,
    setAnchors,
    setComponents,
  };
}

export type StudioEditor = ReturnType<typeof useStudioEditor>;
