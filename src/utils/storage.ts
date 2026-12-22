import { type FontProject } from '../types/font';
import { t } from '../i18n';

const STORAGE_KEY = 'font-studio:projects:v1';

function looksLikeProject(value: unknown): value is FontProject {
  if (typeof value !== 'object' || value === null) return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.id === 'string' &&
    typeof p.name === 'string' &&
    typeof p.metrics === 'object' &&
    p.metrics !== null &&
    Array.isArray(p.glyphs) &&
    Array.isArray(p.features)
  );
}

export function loadProjects(): FontProject[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const data: unknown = JSON.parse(raw);
    return Array.isArray(data) ? data.filter(looksLikeProject) : [];
  } catch {
    return [];
  }
}

/** يعيد false عند الفشل (مثل امتلاء مساحة التخزين) ولا يرمي خطأ. */
export function saveProjects(projects: FontProject[]): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(projects));
    return true;
  } catch {
    return false;
  }
}

/* ============================================================
   المخزن: سجلّ مستقل لكل مشروع في IndexedDB مع رقم نسخة (rev).
   التخزين المحلي القديم يُستعمل فقط حيث لا يوجد IndexedDB إطلاقاً.
   ============================================================ */

export interface Stored {
  rev: string;
  project: FontProject;
}
/** project = null يعني حذفاً. baseRev = النسخة التي بُني عليها التعديل (null لمشروع جديد). */
export interface Change {
  id: string;
  baseRev: string | null;
  project: FontProject | null;
}
export interface CommitResult {
  revs: Record<string, string>;
  conflicts: string[];
}
export interface ProjectStore {
  load(): Promise<{ items: Stored[]; broken: number }>;
  get(id: string): Promise<Stored | null>;
  /** كل التغييرات في معاملة واحدة. المتعارض لا يُكتب. يرمي خطأ إن فشلت الكتابة. */
  commit(changes: Change[]): Promise<CommitResult>;
}

const DB_NAME = 'font-studio';
const STORE = 'kv';
const LEGACY_KEY = 'projects';
const SCHEMA_KEY = 'schema';
const PREFIX = 'project:';

const newRev = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const request = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
const finished = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
  });
const isStored = (v: unknown): v is Stored =>
  typeof v === 'object' && v !== null && typeof (v as Stored).rev === 'string' && looksLikeProject((v as Stored).project);

function idbStore(db: IDBDatabase): ProjectStore {
  return {
    async load() {
      // الترحيل من المفتاح الواحد القديم في معاملة واحدة. القديم يبقى كما هو نسخةً احتياطية.
      const mig = db.transaction(STORE, 'readwrite');
      const os = mig.objectStore(STORE);
      const done = finished(mig);
      let broken = 0;
      if ((await request(os.get(SCHEMA_KEY))) !== 2) {
        const old: unknown = await request(os.get(LEGACY_KEY));
        const list = Array.isArray(old) ? old : loadProjects();
        for (const p of list) {
          if (looksLikeProject(p)) os.put({ rev: newRev(), project: p }, PREFIX + p.id);
          else os.put({ rev: newRev(), project: p }, PREFIX + newRev());
        }
        os.put(2, SCHEMA_KEY);
      }
      await done;

      const read = db.transaction(STORE, 'readonly').objectStore(STORE);
      const all: unknown[] = await request(read.getAll(IDBKeyRange.bound(PREFIX, PREFIX + '\uffff')));
      const items = all.filter(isStored);
      broken = all.length - items.length; // تبقى في المخزن ولا تُمس
      return { items, broken };
    },
    async get(id) {
      const v: unknown = await request(db.transaction(STORE, 'readonly').objectStore(STORE).get(PREFIX + id));
      return isStored(v) ? v : null;
    },
    async commit(changes) {
      const tx = db.transaction(STORE, 'readwrite');
      const os = tx.objectStore(STORE);
      const done = finished(tx);
      done.catch(() => {});
      const res: CommitResult = { revs: {}, conflicts: [] };
      try {
        for (const c of changes) {
          const cur = (await request(os.get(PREFIX + c.id))) as Stored | undefined;
          const same = c.project ? (cur?.rev ?? null) === c.baseRev : !cur || cur.rev === c.baseRev;
          if (!same) {
            res.conflicts.push(c.id);
            continue;
          }
          if (c.project) {
            res.revs[c.id] = newRev();
            os.put({ rev: res.revs[c.id], project: c.project }, PREFIX + c.id);
          } else os.delete(PREFIX + c.id);
        }
      } catch (e) {
        try {
          tx.abort();
        } catch {
          /* أُجهضت من قبل */
        }
        throw e;
      }
      await done;
      return res;
    },
  };
}

/** بديل لمتصفح بلا IndexedDB. يدمج بالمعرّف فلا يمحو ما أضافه تبويب آخر. */
function localStore(): ProjectStore {
  const read = (): FontProject[] => loadProjects();
  return {
    async load() {
      return { items: read().map((project) => ({ rev: '', project })), broken: 0 };
    },
    async get(id) {
      const project = read().find((p) => p.id === id);
      return project ? { rev: '', project } : null;
    },
    async commit(changes) {
      let list = read();
      const revs: Record<string, string> = {};
      for (const c of changes) {
        const at = list.findIndex((p) => p.id === c.id);
        if (!c.project) list = list.filter((p) => p.id !== c.id);
        else {
          revs[c.id] = '';
          if (at < 0) list = [c.project, ...list];
          else list = list.map((p, i) => (i === at ? c.project! : p));
        }
      }
      if (!saveProjects(list)) throw new Error('localStorage write failed');
      return { revs, conflicts: [] };
    },
  };
}

/** يفتح المخزن. خطأ القراءة يُرمى كما هو: لا نعرض قائمة فارغة ولا نحفظ فوق ما لم نقرأه. */
export async function openStore(): Promise<ProjectStore> {
  if (typeof indexedDB === 'undefined') return localStore();
  let db: IDBDatabase;
  try {
    db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } catch (e) {
    // وضع خاص في بعض المتصفحات يمنع IndexedDB تماماً
    const name = (e as DOMException | null)?.name;
    if (name === 'InvalidStateError' || name === 'SecurityError') return localStore();
    throw e;
  }
  db.onversionchange = () => db.close();
  return idbStore(db);
}

export interface StorageInfo {
  /** ما يستعمله الموقع كله (بايت)، أو null إن لم يدعم المتصفح التقدير. */
  usage: number | null;
  /** الحد الذي يسمح به المتصفح لهذا الموقع. */
  quota: number | null;
  /** هل طلب المتصفح حماية البيانات من المسح التلقائي وقبلها؟ */
  persisted: boolean | null;
}

export async function getStorageInfo(): Promise<StorageInfo> {
  const s = typeof navigator !== 'undefined' ? navigator.storage : undefined;
  try {
    const est = s?.estimate ? await s.estimate() : undefined;
    const persisted = s?.persisted ? await s.persisted() : null;
    return { usage: est?.usage ?? null, quota: est?.quota ?? null, persisted };
  } catch {
    return { usage: null, quota: null, persisted: null };
  }
}

/** يطلب من المتصفح عدم مسح بيانات الموقع تلقائياً عند ضيق المساحة. */
export async function requestPersistence(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}

export function projectsSize(projects: FontProject[]): number {
  try {
    return new Blob([JSON.stringify(projects)]).size;
  } catch {
    return 0;
  }
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} ${t('بايت')}`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} ${t('ك.ب')}`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} ${t('م.ب')}`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} ${t('ج.ب')}`;
}

/* ============================================================
   النسخ الاحتياطي: ملف واحد يحمل كل المشاريع
   ============================================================ */

const BACKUP_KEY = 'font-studio:last-backup';
export const BACKUP_REMIND_DAYS = 14;

export function backupJson(projects: FontProject[]): string {
  return JSON.stringify({ app: 'font-studio', version: 1, exportedAt: new Date().toISOString(), projects });
}

/** يقرأ ملف نسخة احتياطية ويعيد مشاريعه، أو null إن لم يكن ملفاً صالحاً. */
export function parseBackup(text: string): FontProject[] | null {
  try {
    const data: unknown = JSON.parse(text);
    const list = Array.isArray(data) ? data : (data as { projects?: unknown })?.projects;
    if (!Array.isArray(list)) return null;
    const ok = list.filter(looksLikeProject);
    return ok.length > 0 ? ok : null;
  } catch {
    return null;
  }
}

export function markBackupDone(): void {
  try {
    window.localStorage.setItem(BACKUP_KEY, String(Date.now()));
  } catch {
    /* التخزين غير متاح */
  }
}

export function lastBackupTime(): number | null {
  try {
    const v = Number(window.localStorage.getItem(BACKUP_KEY));
    return v > 0 ? v : null;
  } catch {
    return null;
  }
}

/** هل يحتاج المستخدم تذكيراً بالنسخ الاحتياطي؟ */
export function backupDue(now: number, last: number | null, hasProjects: boolean): boolean {
  if (!hasProjects) return false;
  if (last === null) return true;
  return now - last > BACKUP_REMIND_DAYS * 86400000;
}
