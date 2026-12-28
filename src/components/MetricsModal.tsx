import { scaleUpm } from '../utils/scaleUpm';
import React, { useState } from 'react';
import { AlertCircle, Sliders } from 'lucide-react';
import { type FontMetrics, type FontProject } from '../types/font';
import { validateMetrics } from '../utils/fontLogic';
import { t } from '../i18n';
import { Button } from './ui/Button';
import { Modal, ModalActions } from './ui/Modal';

interface MetricsModalProps {
  isOpen: boolean;
  onClose: () => void;
  project: FontProject;
  onSave: (updates: Partial<FontProject>) => void;
}

const FIELDS: Array<{ key: keyof FontMetrics; label: string }> = [
  { key: 'ascender', label: t('الصاعد') },
  { key: 'capHeight', label: t('ارتفاع الحروف الكبيرة') },
  { key: 'xHeight', label: t('ارتفاع الحروف الصغيرة') },
  { key: 'descender', label: t('الهابط') },
  { key: 'upm', label: t('حجم مربع الخط') },
];

export const MetricsModal: React.FC<MetricsModalProps> = ({ onClose, project, onSave }) => {
  // نحتفظ بالقيم نصاً أثناء الكتابة حتى لا يتحول الحقل الفارغ إلى صفر
  const [draft, setDraft] = useState<Record<Exclude<keyof FontMetrics, 'lineGap'>, string>>({
    upm: String(project.metrics.upm),
    ascender: String(project.metrics.ascender),
    capHeight: String(project.metrics.capHeight),
    xHeight: String(project.metrics.xHeight),
    descender: String(project.metrics.descender),
  });

  const parsed: FontMetrics = {
    upm: Number(draft.upm),
    ascender: Number(draft.ascender),
    capHeight: Number(draft.capHeight),
    xHeight: Number(draft.xHeight),
    descender: Number(draft.descender),
    ...(project.metrics.lineGap ? { lineGap: project.metrics.lineGap } : {}),
  };

  const hasBadNumber = Object.values(parsed).some(
    (v) => !Number.isFinite(v) || !Number.isInteger(v)
  );
  const validation = validateMetrics(parsed);
  const errors = hasBadNumber
    ? [t('كل المقاييس يجب أن تكون أعداداً صحيحة.')]
    : validation.errors;
  const canSave = !hasBadNumber && validation.isValid;

  // خط محفوظ بجداوله الأصلية لا يُحجَّم: جداوله بوحدات الأصل
  const rescale = canSave && parsed.upm !== project.metrics.upm && !project.source;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSave) return;
    onSave(rescale ? scaleUpm(project, parsed) : { metrics: parsed });
    onClose();
  };

  return (
    <Modal
      title={t('مقاييس الخط')}
      subtitle={t('الأبعاد الرأسية لمربع الخط')}
      icon={<Sliders className="h-4 w-4 stroke-[1.5]" />}
      size="lg"
      onClose={onClose}
    >
      <form onSubmit={submit} className="space-y-5">
        <div className="flex flex-col gap-2">
          {FIELDS.map(({ key, label }) => (
            <label key={key} htmlFor={`m-${key}`} className="flex items-center justify-between gap-3 text-sm">
              <span>{label}</span>
              <input
                id={`m-${key}`}
                inputMode="numeric"
                dir="ltr"
                value={draft[key]}
                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                className="field w-28 text-center font-mono"
              />
            </label>
          ))}
        </div>

        {rescale && <p className="text-xs text-ink-soft">{t('سيُكبَّر الرسم والعروض والمسافات بالنسبة نفسها.')}</p>}

        {errors.length > 0 && (
          <div role="alert" className="space-y-1 rounded-2xl border border-ink/20 bg-sand/30 p-3 text-xs">
            <div className="flex items-center gap-1.5">
              <AlertCircle className="h-3.5 w-3.5 stroke-[1.5]" />
              <span>{t('يرجى مراجعة تناسق المقاييس:')}</span>
            </div>
            <ul className="list-inside list-disc space-y-0.5 text-[11px]">
              {errors.map((err) => (
                <li key={err}>{err}</li>
              ))}
            </ul>
          </div>
        )}

        <ModalActions>
          <Button type="submit" variant="primary" disabled={!canSave}>
            {t('حفظ')}
          </Button>
        </ModalActions>
      </form>
    </Modal>
  );
};
