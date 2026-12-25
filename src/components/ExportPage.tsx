import React, { useMemo, useState } from 'react';
import { AlertTriangle, Download } from 'lucide-react';
import { type FontProject } from '../types/font';
import { downloadBlob } from '../utils/download';
import { type BuildNotes, buildFontBuffer, checkProject, fontFileName, toWoff2 } from '../utils/fontBuild';
import { t } from '../i18n';
import { Button } from './ui/Button';

export const ExportPage: React.FC<{ project: FontProject }> = ({ project }) => {
  const [building, setBuilding] = useState(false);
  const [done, setDone] = useState(false);
  const [buildError, setBuildError] = useState<string | null>(null);
  const [buildWarnings, setBuildWarnings] = useState<string[]>([]);
  const report = useMemo(() => checkProject(project), [project]);
  const [format, setFormat] = useState<'otf' | 'woff2'>('otf');
  const fileName = useMemo(() => {
    const base = fontFileName(project);
    return format === 'woff2' ? base.replace(/\.otf$/i, '.woff2') : base;
  }, [project, format]);

  const downloadFont = async () => {
    setBuilding(true);
    setBuildError(null);
    setBuildWarnings([]);
    setDone(false);
    try {
      const notes: BuildNotes = { warnings: [] };
      const buf = await buildFontBuffer(project, notes);
      if (format === 'woff2') {
        const w = await toWoff2(buf);
        downloadBlob(new Blob([w as BlobPart], { type: 'font/woff2' }), fileName);
      } else {
        downloadBlob(new Blob([buf], { type: 'font/otf' }), fileName);
      }
      setBuildWarnings(notes.warnings);
      setDone(true);
    } catch {
      setBuildError(t('تعذّر بناء ملف الخط. راجع المحارف وحاول من جديد.'));
    } finally {
      setBuilding(false);
    }
  };

  const hasErrors = report.errors.length > 0;

  return (
    <div className="space-y-4">
      <h2 className="text-base">{t('تصدير الخط')}</h2>
        <div className="grid grid-cols-2 gap-2" role="group" aria-label={t('صيغة التصدير')}>
          {([
            ['otf', 'OTF', t('للتثبيت والبرامج')],
            ['woff2', 'WOFF2', t('لمواقع الويب')],
          ] as const).map(([id, label, hint]) => (
            <button
              key={id}
              type="button"
              aria-pressed={format === id}
              onClick={() => setFormat(id)}
              className={`flex flex-col items-center gap-0.5 rounded-2xl border py-2.5 transition-colors ${
                format === id ? 'border-ink bg-ink text-paper' : 'border-ink/25 hover:bg-sand/30'
              }`}
            >
              <span dir="ltr" className="font-mono text-sm">{label}</span>
              <span className="text-[11px] opacity-70">{hint}</span>
            </button>
          ))}
        </div>

        {/* تنبيهات وأخطاء الفحص */}
        {(hasErrors || report.warnings.length > 0 || buildError || buildWarnings.length > 0) && (
          <div role="alert" className="space-y-2 rounded-2xl border border-ink/20 bg-paper p-3.5 text-xs leading-relaxed">
            {[...report.errors, ...(buildError ? [buildError] : [])].map((msg) => (
              <p key={msg} className="flex items-start gap-2 text-rose-700">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 stroke-[1.5]" />
                <span>{msg}</span>
              </p>
            ))}
            {[...buildWarnings, ...report.warnings].map((msg) => (
              <p key={msg} className="flex items-start gap-2 text-ink-soft">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-ink/40" />
                <span>{msg}</span>
              </p>
            ))}
          </div>
        )}

        <Button variant="primary" className="h-14 w-full justify-center text-base" disabled={building || hasErrors} onClick={downloadFont}>
          <Download className="h-4 w-4 stroke-[1.5]" />
          <span>{building ? t('جارٍ بناء الخط...') : t('تنزيل الملف')}</span>
        </Button>
        <p dir="ltr" className="truncate text-center font-mono text-xs text-ink-soft">{fileName}</p>
        {done && !building && (
          <p role="status" className="text-center text-sm">{t('تم تنزيل الملف.')}</p>
        )}
    </div>
  );
};
