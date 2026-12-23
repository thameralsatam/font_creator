import React, { useMemo, useState } from 'react';
import { t, tx } from '../i18n';
import { BookOpen, Copy, FileText, HardDrive, Plus, Settings2, Trash2 } from 'lucide-react';
import { type FontProject } from '../types/font';
import { isReady } from '../utils/glyphLogic';
import { FontInfoModal, type InfoPatch } from './FontInfoModal';
import { GlyphThumb } from './GlyphThumb';
import { HelpBook } from './help/HelpBook';
import { StorageModal, downloadBackup } from './StorageModal';
import { backupDue, lastBackupTime } from '../utils/storage';
import { uid } from '../utils/fontLogic';
import { ImportFontButton } from './ImportFontButton';
import { Button } from './ui/Button';
import { resolveAll } from '../utils/composites';
import { LangButton } from './ui/LangButton';
import { CardMenu } from './ui/CardMenu';
import { Dropdown, MenuItem, MenuLabel } from './ui/Dropdown';
import { Modal, ModalActions } from './ui/Modal';

interface ProjectsDashboardProps {
  projects: FontProject[];
  onOpenProject: (projectId: string) => void;
  onCreateProject: (name: string, designer: string, description: string) => void;
  onUpdateProject: (projectId: string, patch: InfoPatch) => void;
  onDuplicateProject: (projectId: string) => void;
  onDeleteProject: (projectId: string) => void;
  onImportProject: (project: FontProject) => void;
}

const icon = 'h-4 w-4 stroke-[1.5]';

const ProjectRow: React.FC<{
  project: FontProject;
  onOpen: (id: string) => void;
  onEdit: (p: FontProject) => void;
  onDuplicate: (id: string) => void;
  onDelete: (p: FontProject) => void;
}> = React.memo(({ project, onOpen, onEdit, onDuplicate, onDelete }) => {
  const sample = useMemo(() => resolveAll(project).find(isReady), [project.glyphs]);
  const drawn = useMemo(() => resolveAll(project).filter((g) => g.contours.length > 0 && isReady(g)).length, [project.glyphs]);
  return (
    <article className="capsule flex items-center gap-2 p-2">
      <button type="button" onClick={() => onOpen(project.id)} className="flex min-w-0 flex-1 items-center gap-3 text-start">
        <span className="plate flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden">
          {sample && sample.contours.length > 0 ? (
            <GlyphThumb glyph={sample} metrics={project.metrics} showGrid={false} className="h-full w-full p-1" />
          ) : (
            <span className="font-heading text-2xl text-ink/45">أب{/* i18n-keep */}</span>
          )}
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-base" title={project.name}>{project.name}</span>
          <span className="text-xs text-ink-soft">{tx('{n} محرف مرسوم', { n: <span className="font-mono">{drawn}</span> })}</span>
        </span>
      </button>
      <CardMenu label={t('إجراءات المشروع')}>
        {(close) => (
          <>
            <MenuItem label={t('تعديل المعلومات')} icon={<FileText className={icon} />} onClick={() => { close(); onEdit(project); }} />
            <MenuItem label={t('نسخ المشروع')} icon={<Copy className={icon} />} onClick={() => { close(); onDuplicate(project.id); }} />
            <MenuItem label={t('حذف المشروع')} icon={<Trash2 className={icon} />} onClick={() => { close(); onDelete(project); }} />
          </>
        )}
      </CardMenu>
    </article>
  );
});
ProjectRow.displayName = 'ProjectRow';

export const ProjectsDashboard: React.FC<ProjectsDashboardProps> = ({
  projects,
  onOpenProject,
  onCreateProject,
  onUpdateProject,
  onDuplicateProject,
  onDeleteProject,
  onImportProject,
}) => {
  const [query, setQuery] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<FontProject | null>(null);
  const [deleting, setDeleting] = useState<FontProject | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const [showStorage, setShowStorage] = useState(false);
  const [remindHidden, setRemindHidden] = useState(false);
  const [backedUp, setBackedUp] = useState(false);
  const needBackup = !remindHidden && !backedUp && backupDue(Date.now(), lastBackupTime(), projects.length > 0);
  const restore = (list: FontProject[]) =>
    list.forEach((p) =>
      onImportProject(projects.some((x) => x.id === p.id) ? { ...p, id: uid('project'), name: t('{name} (مستعاد)', { name: p.name }) } : p)
    );

  const [newName, setNewName] = useState('');
  const [newDesigner, setNewDesigner] = useState('');

  const hasProjects = projects.length > 0;
  const q = query.trim().toLowerCase();
  const filtered = projects.filter(
    (p) =>
      !q ||
      p.name.toLowerCase().includes(q) ||
      p.designer.toLowerCase().includes(q) ||
      p.description.toLowerCase().includes(q)
  );

  const closeCreate = () => {
    setShowCreate(false);
    setNewName('');
    setNewDesigner('');
  };

  const submitCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    onCreateProject(newName, newDesigner, '');
    closeCreate();
  };

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="truncate text-2xl">{t('صانع الخطوط')}</h1>
        <div className="flex shrink-0 items-center gap-1.5">
          <LangButton />
          <Dropdown label={t('الإعدادات')} iconOnly framed icon={<Settings2 className={icon} />} placement="bottom" width={220}>
            {(close) => (
              <>
                <MenuItem label={t('كتاب التعليمات')} icon={<BookOpen className={icon} />} onClick={() => { close(); setShowHelp(true); }} />
                <MenuItem label={t('التخزين')} icon={<HardDrive className={icon} />} onClick={() => { close(); setShowStorage(true); }} />
              </>
            )}
          </Dropdown>
        </div>
      </div>

      <Button variant="primary" onClick={() => setShowCreate(true)} className="h-16 justify-center text-lg">
        <Plus className={icon} />
        <span>{t('خط جديد')}</span>
      </Button>
      <ImportFontButton onImport={onImportProject} large />

      {hasProjects && needBackup && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-2xl border border-ink/20 bg-sand/35 p-3 text-xs leading-6">
          <span className="min-w-0 flex-1">{t('مشاريعك محفوظة داخل المتصفح فقط. نزّل نسخة احتياطية حتى لا تضيع لو مُسحت بيانات الموقع.')}</span>
          <Button variant="secondary" onClick={() => { downloadBackup(projects); setBackedUp(true); }}>{t('تنزيل نسخة')}</Button>
          <Button variant="quiet" onClick={() => setRemindHidden(true)}>{t('لاحقًا')}</Button>
        </div>
      )}

      {hasProjects && (
        <>
          <h2 className="mt-2 text-sm">{t('خطوطي')}</h2>
          {projects.length > 6 && (
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('ابحث باسم الخط أو المصمم أو الوصف')} aria-label={t('بحث في المشاريع')} className="field" />
          )}
          {filtered.length === 0 && <p className="py-6 text-center text-sm text-ink-soft">{t('لا توجد مشاريع تطابق بحثك.')}</p>}
          <div className="flex flex-col gap-2">
            {filtered.map((project) => (
              <ProjectRow key={project.id} project={project} onOpen={onOpenProject} onEdit={setEditing} onDuplicate={onDuplicateProject} onDelete={setDeleting} />
            ))}
          </div>
        </>
      )}

      {showHelp && <HelpBook onClose={() => setShowHelp(false)} />}
      {showStorage && <StorageModal projects={projects} onRestore={restore} onClose={() => setShowStorage(false)} />}

      {showCreate && (
        <Modal title={t('إنشاء مشروع خط جديد')} onClose={closeCreate}>
          <form onSubmit={submitCreate} className="space-y-3.5">
            <div>
              <label htmlFor="new-name" className="mb-1 block text-xs text-ink-soft">{t('اسم الخط')}</label>
              <input
                id="new-name"
                autoFocus
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder={t('مثال: خط الياقوت')}
                className="field"
              />
            </div>
            <div>
              <label htmlFor="new-designer" className="mb-1 block text-xs text-ink-soft">{t('المصمم أو الاستوديو')}</label>
              <input
                id="new-designer"
                value={newDesigner}
                onChange={(e) => setNewDesigner(e.target.value)}
                placeholder={t('المصمم')}
                className="field"
              />
            </div>
            <ModalActions>
              <Button onClick={closeCreate}>{t('إلغاء')}</Button>
              <Button type="submit" variant="primary">{t('بدء المشروع')}</Button>
            </ModalActions>
          </form>
        </Modal>
      )}

      {editing && (
        <FontInfoModal
          project={editing}
          onSave={(patch) => onUpdateProject(editing.id, patch)}
          onClose={() => setEditing(null)}
        />
      )}

      {deleting && (
        <Modal title={t('تأكيد حذف المشروع')} size="sm" onClose={() => setDeleting(null)}>
          <p className="text-xs leading-relaxed text-ink-soft">
            {t('سيُحذف «{name}» نهائياً مع كل ما رُسم فيه من محارف، ولا يمكن استرجاعه.', { name: deleting.name })}
          </p>
          <ModalActions>
            <Button onClick={() => setDeleting(null)}>{t('تراجع')}</Button>
            <Button
              variant="primary"
              onClick={() => {
                onDeleteProject(deleting.id);
                setDeleting(null);
              }}
            >
              {t('تأكيد الحذف')}
            </Button>
          </ModalActions>
        </Modal>
      )}
    </div>
  );
};
