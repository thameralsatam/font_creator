import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import opentype from 'opentype.js';
import { addGlyph, createProject, drawPolygon, exportFont, freshPage, openGlyph, startApp, stopApp } from './harness';

before(startApp);
after(stopApp);

const parse = (b: Buffer) => opentype.parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

test('رسم محرف بالقلم ثم تصدير الخط: المحرف في الملف برمزه وبرسم غير فارغ', async () => {
  const { page, context, errors } = await freshPage();
  await createProject(page);
  await addGlyph(page, 'ب', 'beh', 'U+0628');
  await openGlyph(page, 0);
  await drawPolygon(page, [[0.3, 0.3], [0.7, 0.3], [0.7, 0.6], [0.3, 0.6]]);
  await page.getByRole('button', { name: 'الرجوع إلى المشروع' }).click();
  const font = parse(await exportFont(page));
  const g = font.charToGlyph('ب');
  assert.ok(g.index > 0, 'المحرف مصدَّر برمزه U+0628');
  const bb = g.getBoundingBox();
  assert.ok(bb.x2 - bb.x1 > 50 && bb.y2 - bb.y1 > 50, 'الرسم غير فارغ: ' + JSON.stringify(bb));
  assert.deepEqual(errors, []);
  await context.close();
});

test('مكوّن على محرف: يُضاف ثم يُتراجع عنه ويُعاد، ويُصدَّر رسمه في الملف', async () => {
  const { page, context, errors } = await freshPage();
  await createProject(page);
  await addGlyph(page, 'ا', 'alef', 'U+0627');
  await addGlyph(page, 'ب', 'beh', 'U+0628');
  await openGlyph(page, 0);
  await drawPolygon(page, [[0.4, 0.2], [0.6, 0.2], [0.6, 0.7], [0.4, 0.7]]);
  await page.getByRole('button', { name: 'الرجوع إلى المشروع' }).click();
  await openGlyph(page, 1);
  // القائمة قد تبقى مفتوحة بعد الفعل وقد تُغلق، فنفتحها إن لزم لنعدّ الصفوف ثم نغلقها
  const menu = page.getByRole('button', { name: 'المكوّنات', exact: true });
  const count = async () => {
    if (!(await page.getByTestId('components-menu').isVisible())) await menu.click();
    const n = await page.getByTestId('component-row').count();
    await page.keyboard.press('Escape');
    return n;
  };
  await menu.click();
  await page.getByTestId('component-candidates').getByText('alef').click();
  assert.equal(await count(), 1, 'المكوّن أُضيف');
  await page.getByRole('button', { name: /^تراجع/ }).click();
  assert.equal(await count(), 0, 'التراجع أزال المكوّن');
  await page.getByRole('button', { name: /^إعادة/ }).click();
  assert.equal(await count(), 1, 'الإعادة أعادته');
  await page.getByRole('button', { name: 'الرجوع إلى المشروع' }).click();
  const font = parse(await exportFont(page));
  const beh = font.charToGlyph('ب');
  const bb = beh.getBoundingBox();
  assert.ok(bb.x2 - bb.x1 > 50 && bb.y2 - bb.y1 > 50, 'beh يحمل رسم alef عبر المكوّن: ' + JSON.stringify(bb));
  assert.deepEqual(errors, []);
  await context.close();
});

test('استيراد خط احترافي ثم تصدير بلا تعديل: عدد المحارف ورمز الباء وعرضها محفوظة', async () => {
  const { page, context, errors } = await freshPage();
  await page.locator('input[type="file"]').first().setInputFiles('test-fixtures/dejavu-subset.ttf');
  await page.getByRole('button', { name: 'حسناً' }).click({ timeout: 30000 });
  await page.getByText('FixtureDejaVuSubset').first().click();
  const src = parse(await (await import('node:fs/promises')).readFile('test-fixtures/dejavu-subset.ttf'));
  const font = parse(await exportFont(page));
  assert.equal(font.glyphs.length, src.glyphs.length, 'عدد المحارف');
  assert.equal(font.charToGlyph('ب').advanceWidth, src.charToGlyph('ب').advanceWidth, 'عرض الباء');
  assert.equal(font.charToGlyph('A').advanceWidth, src.charToGlyph('A').advanceWidth, 'عرض A');
  assert.ok(font.tables.gsub && font.tables.gpos, 'جداول GSUB وGPOS باقية');
  assert.deepEqual(errors, []);
  await context.close();
});

test('أداة الأشكال: مستطيل ودائرة (Shift) بالسحب، تراجع وإعادة، ثم تصدير بمسارين بالأبعاد المرسومة', async () => {
  const { page, context, errors } = await freshPage();
  await createProject(page);
  await addGlyph(page, 'ب', 'beh', 'U+0628');
  await openGlyph(page, 0);
  const canvas = page.getByLabel(/^لوحة رسم المحرف/);
  const box = (await canvas.boundingBox())!;
  const at = (x: number, y: number) => ({ x: box.x + box.width * x, y: box.y + box.height * y });
  const drag = async (a: { x: number; y: number }, b: { x: number; y: number }, shift = false) => {
    if (shift) await page.keyboard.down('Shift');
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
    await page.mouse.move(b.x, b.y, { steps: 4 });
    await page.mouse.up();
    if (shift) await page.keyboard.up('Shift');
  };
  // U يفتح المستطيل
  await page.getByRole('button', { name: /^قلم/ }).click();
  await page.keyboard.press('u');
  await drag(at(0.2, 0.3), at(0.45, 0.6));
  // U ثانية تبدّل إلى البيضوي؛ Shift يجعل الشكل دائرة رغم سحب غير مربع
  await page.keyboard.press('u');
  await drag(at(0.55, 0.3), at(0.85, 0.45), true);
  // تراجع عن الدائرة ثم إعادتها
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+Shift+z');
  await page.getByRole('button', { name: 'الرجوع إلى المشروع' }).click();
  const font = parse(await exportFont(page));
  const g = font.charToGlyph('ب');
  const cmds = g.path.commands; // بوحدات الخط بلا تحجيم
  const contours: Array<Array<{ x: number; y: number }>> = [];
  for (const c of cmds) {
    if (c.type === 'M') contours.push([]);
    for (const k of ['', '1', '2'] as const) {
      const x = (c as unknown as Record<string, number>)['x' + k];
      const y = (c as unknown as Record<string, number>)['y' + k];
      if (typeof x === 'number' && typeof y === 'number') contours[contours.length - 1]?.push({ x, y });
    }
  }
  assert.equal(contours.length, 2, 'مساران: المستطيل والدائرة');
  const dims = contours.map((pts) => {
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  });
  const [rect, circle] = dims;
  assert.ok(rect.w > 50 && rect.h > 50 && Math.abs(rect.w - rect.h) > 5, 'المستطيل غير مربع: ' + JSON.stringify(rect));
  assert.ok(circle.w > 50 && Math.abs(circle.w - circle.h) <= 2, 'Shift جعل الشكل دائرة: ' + JSON.stringify(circle));
  assert.ok(cmds.some((c) => c.type === 'Q' || c.type === 'C'), 'للدائرة منحنيات');
  assert.deepEqual(errors, []);
  await context.close();
});
