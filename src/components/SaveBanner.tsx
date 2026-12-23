import React, { useState } from 'react';
import { type FontProject } from '../types/font';
import { t } from '../i18n';
import { Button } from './ui/Button';
import { downloadBackup } from './StorageModal';

interface Props {
  failed: boolean;
  broken: number;
  copied: string[];
  projects: FontProject[];
  onRetry: () => void;
  onDismissCopied: () => void;
}

/** تنبيهات الحفظ: تظهر فوق كل الشاشات ولا تظهر حين يسير كل شيء. */
export const SaveBanner: React.FC<Props> = ({ failed, broken, copied, projects, onRetry, onDismissCopied }) => {
  const [hideBroken, setHideBroken] = useState(false);
  if (!failed && !copied.length && (!broken || hideBroken)) return null;
  return (
    <div className="fixed inset-x-2 top-2 z-[100] mx-auto flex max-w-xl flex-col gap-2 text-sm">
      {failed && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-2xl border border-red-700 bg-surface p-3 shadow-lg">
          <p className="min-w-full font-medium text-red-700">{t('لم يُحفظ عملك. لا تغلق الصفحة، ونزّل نسخة احتياطية الآن.')}</p>
          <Button variant="primary" onClick={() => downloadBackup(projects)}>{t('تنزيل نسخة احتياطية')}</Button>
          <Button onClick={onRetry}>{t('إعادة المحاولة')}</Button>
        </div>
      )}
      {copied.length > 0 && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-2xl border border-ink/30 bg-surface p-3 shadow-lg">
          <p className="min-w-full">{t('المشروع عُدّل في تبويب آخر. حُفظت تعديلاتك هنا في: {name}', { name: copied.join('، ') })}</p>
          <Button onClick={onDismissCopied}>{t('حسناً')}</Button>
        </div>
      )}
      {broken > 0 && !hideBroken && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-2xl border border-ink/30 bg-surface p-3 shadow-lg">
          <p className="min-w-full">{t('مشاريع تالفة لم تُعرض: {n}. بقيت محفوظة ولم تُحذف.', { n: broken })}</p>
          <Button onClick={() => setHideBroken(true)}>{t('حسناً')}</Button>
        </div>
      )}
    </div>
  );
};
