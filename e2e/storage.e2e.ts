import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { URL, addGlyph, createProject, freshPage, startApp, stopApp } from './harness';

before(startApp);
after(stopApp);

/** أسماء المشاريع المحفوظة فعلاً وعدد محارف كل منها. */
const stored = (page: Page): Promise<string[]> =>
  page.evaluate(
    () =>
      new Promise<string[]>((resolve) => {
        const open = indexedDB.open('font-studio');
        open.onsuccess = () => {
          const req = open.result.transaction('kv').objectStore('kv').getAll(IDBKeyRange.bound('project:', 'project:\uffff'));
          req.onsuccess = () => resolve((req.result as Array<{ project: { name: string; glyphs: unknown[] } }>).map((r) => `${r.project.name}:${r.project.glyphs.length}`).sort());
        };
      })
  );

async function createFromDashboard(page: Page, name: string): Promise<void> {
  await page.getByTitle('مشروع خط جديد').click();
  await page.getByPlaceholder('مثال: خط الياقوت').fill(name);
  await page.getByRole('button', { name: 'بدء المشروع' }).click();
}

test('تبويبان: تبويب قديم لا يمحو ما أضافه الآخر', async () => {
  const { page, context, errors } = await freshPage();
  await createProject(page, 'الأول');
  await page.waitForTimeout(900);
  const second = await context.newPage();
  await second.goto(URL);
  await second.getByText('الأول').first().waitFor();
  await addGlyph(page, 'ب', 'beh', 'U+0628');
  await page.waitForTimeout(900);
  await createFromDashboard(second, 'الثاني');
  await second.waitForTimeout(900);
  assert.deepEqual(await stored(second), ['الأول:1', 'الثاني:0']);
  assert.deepEqual(errors, []);
  await context.close();
});

test('فشل الحفظ يظهر تنبيهاً مع تنزيل نسخة احتياطية', async () => {
  const { page, context } = await freshPage();
  await page.getByTitle(/استيراد خط/).first().waitFor();
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
  });
  await createProject(page, 'معلّق');
  await page.getByRole('alert').getByText('لم يُحفظ عملك').waitFor();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'تنزيل نسخة احتياطية' }).click()]);
  assert.ok(download.suggestedFilename().includes('backup'));
  await context.close();
});

test('فشل القراءة: لا قائمة فارغة ولا كتابة، والبيانات تعود', async () => {
  const { page, context } = await freshPage();
  await createProject(page, 'محفوظ');
  await page.waitForTimeout(900);
  const broken = await context.newPage();
  await broken.addInitScript(() => {
    IDBObjectStore.prototype.getAll = () => {
      throw new DOMException('boom', 'UnknownError');
    };
  });
  await broken.goto(URL);
  await broken.getByRole('alert').getByText('تعذّرت قراءة مشاريعك').waitFor();
  await broken.close();
  await page.reload();
  await page.getByText('محفوظ').first().waitFor();
  assert.deepEqual(await stored(page), ['محفوظ:0']);
  await context.close();
});

test('الترحيل من التخزين القديم: المشاريع تظهر كما هي والقديم يبقى', async () => {
  const { page, context, errors } = await freshPage();
  await page.getByTitle(/استيراد خط/).first().waitFor();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const open = indexedDB.open('font-studio');
        open.onsuccess = () => {
          const tx = open.result.transaction('kv', 'readwrite');
          const os = tx.objectStore('kv');
          os.clear();
          const metrics = { upm: 1000, ascender: 800, descender: -200, capHeight: 700, xHeight: 500, baseline: 0 };
          os.put([{ id: 'old1', name: 'قديم', designer: '', version: '1.0', description: '', createdAt: '2026-01-01', updatedAt: '2026-01-01', metrics, glyphs: [], features: [] }], 'projects');
          tx.oncomplete = () => resolve();
        };
      })
  );
  await page.reload();
  await page.getByText('قديم').first().waitFor();
  assert.deepEqual(await stored(page), ['قديم:0']);
  assert.deepEqual(errors, []);
  await context.close();
});
