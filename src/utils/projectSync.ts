import { type FontProject } from '../types/font';
import { uid } from './fontLogic';
import { t } from '../i18n';
import { type Change, type ProjectStore } from './storage';

/*
 * مزامنة قائمة المشاريع مع المخزن.
 * القاعدة: لا يكتب التبويب إلا ما غيّره هو، ولا يكتب فوق سجلّ تغيّر في مكان آخر بعد أن قرأه.
 * عند التعارض يبقى الإثنان: الأحدث في المخزن بمعرّفه، ونسختنا كمشروع جديد.
 */

export interface SyncPatch {
  /** مشاريع تغيّرت في المخزن: تحل محل ما في القائمة (أو تُضاف). */
  put: FontProject[];
  /** مشاريع حُذفت من مكان آخر. */
  remove: string[];
  /** معرّفات تعارضت ونسخنا تعديلاتنا عليها إلى مشروع جديد. */
  copied: Array<{ from: string; to: string; name: string }>;
}

const emptyPatch = (): SyncPatch => ({ put: [], remove: [], copied: [] });

export function createSync(store: ProjectStore) {
  const saved = new Map<string, { rev: string; project: FontProject }>();
  let queue: Promise<unknown> = Promise.resolve();
  /** العمليات بالترتيب، وفشل إحداها لا يوقف ما بعدها. */
  const run = <T>(job: () => Promise<T>): Promise<T> => {
    const next = queue.then(job, job);
    queue = next.catch(() => {});
    return next;
  };

  const changes = (list: readonly FontProject[]): Change[] => {
    const out: Change[] = [];
    const ids = new Set<string>();
    for (const p of list) {
      ids.add(p.id);
      const s = saved.get(p.id);
      if (!s || s.project !== p) out.push({ id: p.id, baseRev: s?.rev ?? null, project: p });
    }
    for (const [id, s] of saved) if (!ids.has(id)) out.push({ id, baseRev: s.rev, project: null });
    return out;
  };

  return {
    async load(): Promise<{ projects: FontProject[]; broken: number }> {
      const res = await store.load();
      saved.clear();
      for (const s of res.items) saved.set(s.project.id, s);
      const projects = res.items.map((s) => s.project).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      return { projects, broken: res.broken };
    },

    /** هل في القائمة ما لم يُحفظ بعد؟ */
    dirty: (list: readonly FontProject[]) => changes(list).length > 0,

    /** يحفظ الفرق فقط. يرمي خطأ إن فشلت الكتابة، ويبقى الفرق معلَّقاً للمحاولة التالية. */
    save(getList: () => readonly FontProject[]): Promise<{ patch: SyncPatch; written: string[] }> {
      return run(async () => {
        const todo = changes(getList());
        const patch = emptyPatch();
        if (todo.length === 0) return { patch, written: [] };
        const res = await store.commit(todo);
        const written: string[] = [];
        const lost: Change[] = [];
        for (const c of todo) {
          if (res.conflicts.includes(c.id)) {
            lost.push(c);
            continue;
          }
          written.push(c.id);
          if (c.project) saved.set(c.id, { rev: res.revs[c.id], project: c.project });
          else saved.delete(c.id);
        }
        for (const c of lost) {
          const theirs = await store.get(c.id);
          if (c.project) {
            const copy: FontProject = { ...c.project, id: uid('font'), name: t('{name} (نسخة من تبويب آخر)', { name: c.project.name }) };
            const r = await store.commit([{ id: copy.id, baseRev: null, project: copy }]);
            saved.set(copy.id, { rev: r.revs[copy.id], project: copy });
            written.push(copy.id);
            patch.put.push(copy);
            patch.copied.push({ from: c.id, to: copy.id, name: copy.name });
          }
          if (theirs) {
            saved.set(c.id, theirs);
            patch.put.push(theirs.project);
          } else {
            saved.delete(c.id);
            patch.remove.push(c.id);
          }
        }
        return { patch, written };
      });
    },

    /** تبويب آخر كتب هذه المعرّفات: نأخذ الجديد لما لا تعديل غير محفوظ لنا عليه. */
    pull(ids: string[], getList: () => readonly FontProject[]): Promise<SyncPatch> {
      return run(async () => {
        const patch = emptyPatch();
        for (const id of ids) {
          const theirs = await store.get(id);
          const mine = getList().find((p) => p.id === id);
          const s = saved.get(id);
          if ((mine || s) && mine !== s?.project) continue; // عندنا تعديل أو حذف غير محفوظ: يُحسم عند الحفظ
          if (theirs) {
            if (s?.rev === theirs.rev) continue;
            saved.set(id, theirs);
            patch.put.push(theirs.project);
          } else if (s) {
            saved.delete(id);
            patch.remove.push(id);
          }
        }
        return patch;
      });
    },
  };
}

/** يطبّق ما جاء من المخزن على القائمة الحالية. التعديلات التي جرت أثناء التعارض تنتقل إلى النسخة. */
export function applyPatch(list: FontProject[], patch: SyncPatch): FontProject[] {
  if (patch.put.length === 0 && patch.remove.length === 0) return list;
  const put = new Map(patch.put.map((p) => [p.id, p]));
  for (const { from, to } of patch.copied) {
    const latest = list.find((p) => p.id === from);
    const copy = put.get(to);
    if (latest && copy) put.set(to, { ...latest, id: to, name: copy.name });
  }
  const next = list.filter((p) => !patch.remove.includes(p.id)).map((p) => put.get(p.id) ?? p);
  const known = new Set(next.map((p) => p.id));
  const added = [...put.values()].filter((p) => !known.has(p.id));
  return added.length ? [...added, ...next] : next;
}
