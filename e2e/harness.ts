/**
 * أدوات اختبارات الواجهة: تشغّل خادم Vite على منفذ ثابت وتفتح Chromium بواجهة عربية.
 * الشرح والمتطلبات في e2e/README.md. تُشغَّل بـ npm run test:e2e وليست جزءاً من npm test.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';

const PORT = 3199;
export const URL = `http://127.0.0.1:${PORT}`;

let server: ChildProcess | null = null;
let browser: Browser | null = null;

export async function startApp(): Promise<void> {
  server = spawn('npx', ['vite', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(URL)).ok) break;
    } catch { /* الخادم لم يبدأ بعد */ }
    await new Promise((r) => setTimeout(r, 300));
    if (i === 99) throw new Error('تعذّر تشغيل خادم Vite');
  }
  browser = await chromium.launch();
}

export async function stopApp(): Promise<void> {
  await browser?.close();
  server?.kill('SIGTERM');
}

/** صفحة نظيفة (تخزين محلي فارغ) بالواجهة العربية، وأي خطأ غير ملتقَط في الصفحة يُجمع ليفشل به الاختبار. */
export async function freshPage(): Promise<{ page: Page; context: BrowserContext; errors: string[] }> {
  const context = await browser!.newContext({ locale: 'ar', acceptDownloads: true, viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL);
  return { page, context, errors };
}

export async function createProject(page: Page, name = 'اختبار'): Promise<void> {
  await page.getByRole('button', { name: 'خط جديد' }).click();
  await page.getByPlaceholder('مثال: خط الياقوت').fill(name);
  await page.getByPlaceholder('المصمم').fill('م');
  await page.getByRole('button', { name: 'بدء المشروع' }).click();
  await page.getByRole('tablist').waitFor();
}

/** يضيف محرفاً من نافذة المحرف المخصص. ما له خانة في الشبكة يظهر فيها. */
export async function addGlyph(page: Page, char: string, name: string, unicode: string): Promise<void> {
  await page.getByRole('button', { name: 'المزيد' }).click();
  await page.getByText('محرف مخصص').click();
  await page.getByPlaceholder('مثال: ف').fill(char);
  await page.getByPlaceholder('feh').fill(name);
  await page.getByPlaceholder('U+0641').fill(unicode);
  await page.getByRole('button', { name: 'إضافة', exact: true }).click();
}

/** يفتح خانة عربية في المحرر. */
export async function openGlyph(page: Page, name: string): Promise<void> {
  await page.getByTestId(`slot-${name}.isol`).click();
  await page.getByRole('button', { name: 'فتح المحرر' }).click();
  await page.getByLabel(/^لوحة رسم المحرف/).waitFor();
}

/** يرسم مسارًا مغلقاً بالقلم: نقرة لكل رأس ثم نقرة على الأول للإغلاق. */
export async function drawPolygon(page: Page, pts: Array<[number, number]>): Promise<void> {
  await page.getByRole('button', { name: /^قلم/ }).click();
  const box = (await page.getByLabel(/^لوحة رسم المحرف/).boundingBox())!;
  const at = ([x, y]: [number, number]) => page.mouse.click(box.x + box.width * x, box.y + box.height * y);
  for (const p of pts) await at(p);
  await at(pts[0]);
}

/** يضغط «تصدير الخط» ويعيد بايتات الملف الناتج. */
export async function exportFont(page: Page): Promise<Buffer> {
  await page.getByRole('button', { name: 'تصدير الخط' }).first().click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'تنزيل الملف' }).click(),
  ]);
  const { readFile } = await import('node:fs/promises');
  const bytes = await readFile((await download.path())!);
  await page.getByRole('button', { name: 'الحروف', exact: true }).click();
  return bytes;
}
