import { shownName } from '../utils/searchNames';
import React, { useMemo } from 'react';
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight } from 'lucide-react';
import { isRtl, t } from '../i18n';
import { type FontProject, type NewGlyphData } from '../types/font';
import { addMarkAnchors } from '../utils/autoAnchors';
import { checkProject } from '../utils/fontBuild';
import { resolveInfo } from '../utils/fontInfo';
import { FontInfoModal, type InfoPatch } from './FontInfoModal';
import { MetricsModal } from './MetricsModal';
import { FeaturesModal } from './FeaturesModal';
import { CascadeModal } from './CascadeModal';
import { FontPreview } from './FontTestPanel';
import { ExportPage } from './ExportPage';
import { Button } from './ui/Button';
import { ModalEmbed } from './ui/Modal';

export type SettingsPage = 'home' | 'info' | 'metrics' | 'features' | 'cascade' | 'preview' | 'export';

interface Props {
  project: FontProject;
  onUpdateProject: (patch: Partial<FontProject>) => void;
  onSaveMetrics: (updates: Partial<FontProject>) => void;
  onUpdateInfo: (patch: InfoPatch) => void;
  onAddGlyphs: (items: NewGlyphData[]) => void;
  onOpenGlyph: (id: string) => void;
  page: SettingsPage;
  onPage: (page: SettingsPage) => void;
}

const Back = isRtl() ? ArrowRight : ArrowLeft;
const Next = isRtl() ? ChevronLeft : ChevronRight;

const Home: React.FC<Props & { open: (p: SettingsPage) => void }> = ({ project, open, onUpdateProject, onOpenGlyph }) => {
  const byName = useMemo(() => new Map(project.glyphs.map((g) => [shownName(g.name), g])), [project.glyphs]);
  // الأسماء المذكورة في التنبيه تصير أزراراً تفتح الحرف
  const named = (msg: string) => [...new Set(msg.slice(msg.indexOf(':') + 1).split(/[،,]/).flatMap((p) => byName.get(p.trim().replace(/\.$/, '').split(/\. /)[0]) ?? []))].slice(0, 12);
  // يظهر فقط حين يكون في الخط علامة مرسومة وتنقص نقاطٌ
  const anchors = useMemo(() => (project.glyphs.some((g) => g.category === 'diacritic') ? addMarkAnchors(project) : null), [project]);
  const report = useMemo(() => checkProject(project), [project]);
  const issues = [...report.errors, ...report.warnings];
  const rows: Array<{ id: SettingsPage; label: string; value?: string }> = [
    { id: 'info', label: t('معلومات الخط'), value: resolveInfo(project).family },
    { id: 'metrics', label: t('المقاييس') },
    { id: 'features', label: t('وصل الحروف والميزات'), value: t('تلقائي') },
    { id: 'preview', label: t('تجربة الخط') },
    { id: 'cascade', label: t('إزاحة الحروف اللاحقة'), value: project.cascades?.length ? String(project.cascades.length) : undefined },
  ];
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-3">
      <div className="overflow-hidden rounded-2xl bg-surface">
        {rows.map((r) => (
          <button key={r.id} type="button" onClick={() => open(r.id)} className="flex min-h-14 w-full items-center gap-3 border-b border-ink/5 px-4 text-start text-sm last:border-0 hover:bg-sand/20">
            <span className="flex-1">{r.label}</span>
            {r.value && <span className="max-w-40 truncate text-ink-soft">{r.value}</span>}
            <Next className="h-4 w-4 stroke-[1.5] text-ink-soft" />
          </button>
        ))}
      </div>

      <section className="flex flex-col gap-2 rounded-2xl bg-surface p-4">
        <h2 className="text-sm">{t('فحص الخط')}</h2>
        {!!anchors?.added && (
          <Button className="self-start" onClick={() => onUpdateProject({ glyphs: anchors.glyphs })}>
            {t('أضف نقاط التشكيل الناقصة ({n})', { n: anchors.added })}
          </Button>
        )}
        {issues.length === 0 ? (
          <p className="text-sm text-ink-soft">{t('لا ملاحظات.')}</p>
        ) : (
          <ul className="flex max-h-72 flex-col gap-1.5 overflow-y-auto">
            {issues.map((msg, i) => (
              <li key={msg} className={`rounded-xl px-3 py-2 text-xs leading-6 ${i < report.errors.length ? 'bg-rose-100 text-rose-800' : 'bg-sand/30'}`}>
                {msg}
                {named(msg).map((g) => (
                  <button key={g.id} type="button" onClick={() => onOpenGlyph(g.id)} className="ms-1 rounded-lg border border-ink/20 bg-surface px-2 text-ink">
                    {shownName(g.name)}
                  </button>
                ))}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
};

/** قسم «الخط»: قائمة ثابتة، وكل بند يفتح صفحته في المكان نفسه. */
export const FontSettingsView: React.FC<Props> = (props) => {
  const { project } = props;
  const { page, onPage } = props;
  const home = () => onPage('home');
  if (page === 'home') return <Home {...props} open={onPage} />;

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-3">
      <Button variant="quiet" className="self-start" onClick={home}>
        <Back className="h-4 w-4 stroke-[1.5]" />
        <span>{t('رجوع')}</span>
      </Button>
      <div className="rounded-2xl bg-surface p-4">
        <ModalEmbed>
          {page === 'info' && <FontInfoModal project={project} onSave={props.onUpdateInfo} onClose={home} />}
          {page === 'metrics' && <MetricsModal isOpen project={project} onSave={props.onSaveMetrics} onClose={home} />}
          {page === 'features' && (
            <FeaturesModal
              project={project}
              onAddGlyphs={props.onAddGlyphs}
              onOpenGlyph={props.onOpenGlyph}
              onSaveCustomFea={(patch) => props.onUpdateProject(patch)}
              onSetOriginal={(use) => project.source && props.onUpdateProject({ source: { ...project.source, useOriginal: use } })}
              onClose={home}
            />
          )}
          {page === 'export' && <ExportPage project={project} />}
          {page === 'cascade' && <CascadeModal project={project} onSave={(cascades) => props.onUpdateProject({ cascades })} onClose={home} />}
          {page === 'preview' && <FontPreview project={project} auto initialText="الخط العربي جميل" /* i18n-keep */ />}
        </ModalEmbed>
      </div>
    </div>
  );
};
