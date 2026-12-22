import { useCallback, useEffect, useRef, useState } from 'react';
import { type FontProject, type Glyph, type NewGlyphData } from '../types/font';
import { openStore, requestPersistence } from '../utils/storage';
import { type SyncPatch, applyPatch, createSync } from '../utils/projectSync';
import * as logic from '../utils/fontLogic';
import { removeWithDetach } from '../utils/composites';
import { type CopyResult, copyGlyphsInto } from '../utils/glyphLogic';

const SAVE_DELAY_MS = 400;
const RETRY_MS = 10000;
const CHANNEL = 'font-studio:projects';

export type SaveProblem = 'load' | 'save' | null;

/**
 * مخزن المشاريع الوحيد في التطبيق.
 * كل تعديل يمر من هنا، والحفظ المحلي تلقائي (مؤجَّل 400 مللي ثانية).
 */
export function useProjects() {
  const [projects, setProjects] = useState<FontProject[]>([]);
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState<SaveProblem>(null);
  const [broken, setBroken] = useState(0);
  const [copied, setCopied] = useState<string[]>([]);
  const latest = useRef(projects);
  latest.current = projects;
  const sync = useRef<ReturnType<typeof createSync> | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);

  const merge = useCallback((patch: SyncPatch) => {
    latest.current = applyPatch(latest.current, patch);
    setProjects((prev) => applyPatch(prev, patch));
    if (patch.copied.length) setCopied((prev) => [...prev, ...patch.copied.map((c) => c.name)]);
  }, []);

  const save = useCallback(async () => {
    const s = sync.current;
    if (!s) return;
    try {
      const { patch, written } = await s.save(() => latest.current);
      merge(patch);
      if (written.length) channel.current?.postMessage(written);
      setProblem(null);
    } catch {
      setProblem('save');
    }
  }, [merge]);

  // التحميل الأول. إن فشلت القراءة لا يُحفظ أي شيء حتى لا يُكتب فوق ما لم يُقرأ.
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const s = createSync(await openStore());
        const res = await s.load();
        if (!alive) return;
        sync.current = s;
        latest.current = res.projects;
        setProjects(res.projects);
        setBroken(res.broken);
        setReady(true);
        if (typeof BroadcastChannel !== 'undefined') {
          channel.current = new BroadcastChannel(CHANNEL);
          channel.current.onmessage = (e: MessageEvent<string[]>) => {
            void s.pull(e.data, () => latest.current).then(merge);
          };
        }
        void requestPersistence();
      } catch {
        if (alive) setProblem('load');
      }
    })();
    return () => {
      alive = false;
      channel.current?.close();
      channel.current = null;
    };
  }, [merge]);

  // حفظ مؤجَّل بعد كل تغيير
  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => void save(), SAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [projects, ready, save]);

  // بعد فشل الحفظ: محاولة دورية، وتنبيه قبل إغلاق الصفحة
  useEffect(() => {
    if (problem !== 'save') return;
    const timer = window.setInterval(() => void save(), RETRY_MS);
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('beforeunload', warn);
    };
  }, [problem, save]);

  // حفظ فوري عند إغلاق الصفحة أو إخفائها
  useEffect(() => {
    const flush = () => void save();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [save]);

  const createProject = useCallback(
    (name: string, designer: string, description: string): FontProject => {
      const project = logic.createProject(name, designer, description);
      setProjects((prev) => [project, ...prev]);
      return project;
    },
    []
  );

  /** يضيف مشروعاً جاهزاً (مستورداً من ملف خط). */
  const importProject = useCallback((project: FontProject) => {
    setProjects((prev) => [project, ...prev]);
  }, []);

  const renameProject = useCallback((id: string, name: string) => {
    setProjects((prev) => logic.renameProject(prev, id, name));
  }, []);

  const duplicateProject = useCallback((id: string) => {
    setProjects((prev) => logic.duplicateProject(prev, id));
  }, []);

  const deleteProject = useCallback((id: string) => {
    setProjects((prev) => logic.deleteProject(prev, id));
  }, []);

  const updateProject = useCallback(
    (id: string, patch: Partial<Omit<FontProject, 'id'>>) => {
      setProjects((prev) =>
        logic.updateProjectById(prev, id, (p) => ({ ...p, ...patch }))
      );
    },
    []
  );

  const addGlyph = useCallback(
    (projectId: string, data: NewGlyphData): Glyph => {
      const glyph = logic.createGlyph(data);
      setProjects((prev) =>
        logic.updateProjectById(prev, projectId, (p) => ({
          ...p,
          glyphs: [...p.glyphs, glyph],
        }))
      );
      return glyph;
    },
    []
  );

  /** يضيف عدة محارف دفعة واحدة (مجموعة جاهزة أو نسخة). */
  const addGlyphs = useCallback((projectId: string, glyphs: Glyph[]) => {
    if (glyphs.length === 0) return;
    setProjects((prev) =>
      logic.updateProjectById(prev, projectId, (p) => ({ ...p, glyphs: [...p.glyphs, ...glyphs] }))
    );
  }, []);

  const updateGlyph = useCallback(
    (projectId: string, glyphId: string, updater: (glyph: Glyph) => Glyph) => {
      setProjects((prev) =>
        logic.updateProjectById(prev, projectId, (p) => ({
          ...p,
          glyphs: p.glyphs.map((g) => (g.id === glyphId ? updater(g) : g)),
        }))
      );
    },
    []
  );

  const removeGlyph = useCallback((projectId: string, glyphId: string) => {
    setProjects((prev) =>
      logic.updateProjectById(prev, projectId, (p) => ({ ...p, glyphs: removeWithDetach(p, [glyphId]).glyphs }))
    );
  }, []);

  const removeGlyphs = useCallback((projectId: string, glyphIds: string[]) => {
    setProjects((prev) =>
      logic.updateProjectById(prev, projectId, (p) => ({ ...p, glyphs: removeWithDetach(p, glyphIds).glyphs }))
    );
  }, []);

  /** يعيد محارف محذوفة إلى أماكنها (للتراجع). ما كان موجوداً لا يتكرر. */
  const restoreGlyphs = useCallback((projectId: string, items: Array<{ glyph: Glyph; index: number }>, relink: Glyph[] = []) => {
    setProjects((prev) =>
      logic.updateProjectById(prev, projectId, (p) => {
        const next = [...p.glyphs];
        [...items]
          .sort((a, b) => a.index - b.index)
          .forEach(({ glyph, index }) => {
            if (!next.some((g) => g.id === glyph.id)) next.splice(Math.min(index, next.length), 0, glyph);
          });
        // المحارف التي فُك ارتباطها بالحذف تعود بمكوّناتها الأصلية بعد عودة مصدرها
        const back = new Map(relink.map((g) => [g.id, g]));
        return { ...p, glyphs: next.map((g) => back.get(g.id) ?? g) };
      })
    );
  }, []);

  /** ينسخ محارف إلى مشروع آخر ويعيد ما حدث (مضاف ومستبدل ومتخطى). */
  const copyGlyphsToProject = useCallback((targetId: string, glyphs: Glyph[], replace: boolean): CopyResult | null => {
    const target = latest.current.find((p) => p.id === targetId);
    if (!target) return null;
    const res = copyGlyphsInto(target.glyphs, glyphs, replace);
    setProjects((prev) => logic.updateProjectById(prev, targetId, (p) => ({ ...p, glyphs: res.glyphs })));
    return res;
  }, []);

  return {
    projects,
    ready,
    problem,
    broken,
    copied,
    dismissCopied: () => setCopied([]),
    retrySave: save,
    copyGlyphsToProject,
    restoreGlyphs,
    createProject,
    importProject,
    renameProject,
    duplicateProject,
    deleteProject,
    updateProject,
    addGlyph,
    addGlyphs,
    updateGlyph,
    removeGlyph,
    removeGlyphs,
  };
}
