import { Suspense, lazy, useState } from 'react';
import { ProjectsDashboard } from './components/ProjectsDashboard';
import { FontScreen } from './components/FontScreen';
const StudioScreen = lazy(() =>
  import('./components/studio/StudioScreen').then((m) => ({ default: m.StudioScreen }))
);
import { KitchenPage, type KitchenSection } from './components/KitchenPage';
import { ExportModal } from './components/ExportModal';
import { SaveBanner } from './components/SaveBanner';
import { useProjects } from './state/useProjects';
import { Button } from './components/ui/Button';
import { type FontMetrics, type NewGlyphData } from './types/font';
import { createGlyph } from './utils/fontLogic';
import { t } from './i18n';
import { applyGlyphMeta, duplicateGlyph, type GlyphMeta } from './utils/glyphLogic';
import { glyphsForCopy } from './utils/composites';

export type AppView = 'dashboard' | 'overview' | 'studio' | 'kitchen';

export default function App() {
  const store = useProjects();
  const { projects } = store;

  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [selectedGlyphId, setSelectedGlyphId] = useState<string | null>(null);
  const [view, setView] = useState<AppView>('dashboard');
  const [kitchenSection, setKitchenSection] = useState<KitchenSection>('features');
  const [isExportOpen, setIsExportOpen] = useState(false);

  // لا يوجد مشروع افتراضي بديل: إن لم يوجد المشروع المطلوب نبقى في القائمة
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;
  const activeGlyph = activeProject
    ? activeProject.glyphs.find((g) => g.id === selectedGlyphId) ??
      activeProject.glyphs[0] ??
      null
    : null;

  // الشاشة الفعلية: لا نعرض الاستوديو بدون محرف ولا التفاصيل بدون مشروع
  const screen: AppView = !activeProject
    ? 'dashboard'
    : view === 'studio' && !activeGlyph
      ? 'overview'
      : view;

  const handleOpenProject = (projectId: string) => {
    setActiveProjectId(projectId);
    setSelectedGlyphId(null);
    setView('overview');
  };

  const handleCreateProject = (
    name: string,
    designer: string,
    description: string
  ) => {
    const project = store.createProject(name, designer, description);
    handleOpenProject(project.id);
  };

  const handleDeleteProject = (projectId: string) => {
    store.deleteProject(projectId);
    if (activeProjectId === projectId) {
      setActiveProjectId(null);
      setSelectedGlyphId(null);
      setIsExportOpen(false);
      setView('dashboard');
    }
  };

  const handleAddGlyph = (data: NewGlyphData) => {
    if (!activeProject) return;
    const glyph = store.addGlyph(activeProject.id, data);
    setSelectedGlyphId(glyph.id);
  };

  const handleEditGlyph = (glyphId: string, meta: GlyphMeta) => {
    if (!activeProject) return;
    store.updateGlyph(activeProject.id, glyphId, (g) => applyGlyphMeta(g, meta));
  };

  const handleDeleteGlyph = (glyphId: string) => {
    if (!activeProject) return;
    store.removeGlyph(activeProject.id, glyphId);
    if (selectedGlyphId === glyphId) setSelectedGlyphId(null);
  };

  const handleDeleteGlyphs = (ids: string[]) => {
    if (!activeProject) return;
    store.removeGlyphs(activeProject.id, ids);
    if (selectedGlyphId && ids.includes(selectedGlyphId)) setSelectedGlyphId(null);
  };

  const handleDuplicateGlyph = (glyphId: string) => {
    if (!activeProject) return;
    const copy = duplicateGlyph(activeProject.glyphs, glyphId);
    if (copy) store.addGlyphs(activeProject.id, [copy]);
  };

  const handleAddPreset = (items: NewGlyphData[]) => {
    if (!activeProject) return;
    store.addGlyphs(activeProject.id, items.map(createGlyph));
  };

  const handleEnterStudio = (glyphId?: string) => {
    if (glyphId) setSelectedGlyphId(glyphId);
    setView('studio');
  };

  const handleSaveMetrics = (updates: { metrics: FontMetrics }) => {
    if (!activeProject) return;
    store.updateProject(activeProject.id, updates);
  };

  if (!store.ready) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-paper p-6 text-center text-sm text-ink-soft">
        {store.problem === 'load' ? (
          <>
            <p className="max-w-sm" role="alert">{t('تعذّرت قراءة مشاريعك. لم يُحذف أو يُغيَّر شيء. أغلق التبويبات الأخرى ثم أعد المحاولة.')}</p>
            <Button variant="primary" onClick={() => window.location.reload()}>{t('إعادة المحاولة')}</Button>
          </>
        ) : (
          t('جارٍ تحميل مشاريعك')
        )}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-paper text-ink antialiased flex flex-col">
      <SaveBanner
        failed={store.problem === 'save'}
        broken={store.broken}
        copied={store.copied}
        projects={projects}
        onRetry={() => void store.retrySave()}
        onDismissCopied={store.dismissCopied}
      />
      {screen === 'dashboard' && (
        <div className="flex-1 mx-auto w-full max-w-[1680px] px-2.5 py-3 sm:px-4 sm:py-6 md:px-8 animate-view-fade">
          <ProjectsDashboard
            projects={projects}
            onOpenProject={handleOpenProject}
            onCreateProject={handleCreateProject}
            onUpdateProject={(id, patch) => store.updateProject(id, patch)}
            onDuplicateProject={store.duplicateProject}
            onDeleteProject={handleDeleteProject}
            onImportProject={store.importProject}
          />
        </div>
      )}

      {screen === 'overview' && activeProject && (
        <div className="flex-1 mx-auto w-full max-w-[1680px] px-2.5 py-3 sm:px-4 sm:py-6 md:px-8 animate-view-fade">
          <FontScreen
            project={activeProject}
            onBackToProjects={() => setView('dashboard')}
            onEnterStudio={handleEnterStudio}
            onOpenKitchen={(sec) => {
              setKitchenSection(sec);
              setView('kitchen');
            }}
            onOpenExport={() => setIsExportOpen(true)}
            onAddNewGlyph={handleAddGlyph}
            onAddPreset={handleAddPreset}
            onCreateAndOpen={(data) => handleEnterStudio(store.addGlyph(activeProject.id, data).id)}
            onRestoreGlyphs={(items, relink) => store.restoreGlyphs(activeProject.id, items, relink)}
            onUpdateProject={(patch) => store.updateProject(activeProject.id, patch)}
            onApplySvgBatch={(adds, replaces) => {
              store.addGlyphs(
                activeProject.id,
                adds.map((a) => ({ ...createGlyph({ ...a.data, advanceWidth: a.advanceWidth }), contours: a.contours }))
              );
              replaces.forEach((r) =>
                store.updateGlyph(activeProject.id, r.id, (g) => ({ ...g, contours: r.contours, advanceWidth: r.advanceWidth }))
              );
            }}
            onSetGlyphSvg={(id, contours, advanceWidth) =>
              store.updateGlyph(activeProject.id, id, (g) => ({ ...g, contours, advanceWidth }))
            }
            onEditGlyph={handleEditGlyph}
            onDeleteGlyph={handleDeleteGlyph}
            onDeleteGlyphs={handleDeleteGlyphs}
            onDuplicateGlyph={handleDuplicateGlyph}
            onAddDerived={(glyphs) => store.addGlyphs(activeProject.id, glyphs)}
            otherProjects={projects.filter((p) => p.id !== activeProject.id)}
            onCopyToProject={(targetId, ids, replace) =>
              store.copyGlyphsToProject(targetId, glyphsForCopy(activeProject, ids), replace)
            }
          />
        </div>
      )}

      {screen === 'kitchen' && activeProject && (
        <div className="flex-1 mx-auto w-full max-w-[1680px] px-2.5 py-3 sm:px-4 sm:py-6 md:px-8 animate-view-fade">
          <KitchenPage
            key={activeProject.id}
            project={activeProject}
            initial={kitchenSection}
            onClose={() => setView('overview')}
            onUpdateProject={(patch) => store.updateProject(activeProject.id, patch)}
            onSaveMetrics={handleSaveMetrics}
            onUpdateInfo={(patch) => store.updateProject(activeProject.id, patch)}
            onAddGlyphs={handleAddPreset}
            onOpenGlyph={handleEnterStudio}
          />
        </div>
      )}

      {screen === 'studio' && activeProject && activeGlyph && (
        <Suspense fallback={<div className="grid min-h-screen place-items-center text-sm text-ink-soft">{t('جارٍ التحميل...')}</div>}>
        <StudioScreen
          project={activeProject}
          glyph={activeGlyph}
          onSelectGlyph={setSelectedGlyphId}
          onUpdateGlyph={(updater) => store.updateGlyph(activeProject.id, activeGlyph.id, updater)}
          onUpdateProject={(patch) => store.updateProject(activeProject.id, patch)}
          onBack={() => setView('overview')}
        />
        </Suspense>
      )}

      {/* تُركَّب النوافذ فقط عند فتحها حتى تبدأ كل مرة بقيم المشروع الحالية */}
      {isExportOpen && activeProject && (
        <ExportModal
          isOpen
          onClose={() => setIsExportOpen(false)}
          project={activeProject}
        />
      )}
    </div>
  );
}
