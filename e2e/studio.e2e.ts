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
  await openGlyph(page, 'beh');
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
  await openGlyph(page, 'alef');
  await drawPolygon(page, [[0.4, 0.2], [0.6, 0.2], [0.6, 0.7], [0.4, 0.7]]);
  await page.getByRole('button', { name: 'الرجوع إلى المشروع' }).click();
  await openGlyph(page, 'beh');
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
  await openGlyph(page, 'beh');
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
  await drag(at(0.2, 0.3), at(0.45, 0.45));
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

test('Alt + سحب من نقطة عادية بأداة التحديد يُخرج مقبضين (منحنى)، وبدون Alt تتحرك النقطة بلا منحنى', async () => {
  const { page, context, errors } = await freshPage();
  await createProject(page);
  await addGlyph(page, 'ب', 'beh', 'U+0628');
  await openGlyph(page, 'beh');
  await drawPolygon(page, [[0.3, 0.3], [0.7, 0.3], [0.7, 0.7], [0.3, 0.7]]);
  await page.getByRole('button', { name: /^تحديد/ }).click();
  const box = (await page.getByLabel(/^لوحة رسم المحرف/).boundingBox())!;
  const at = (x: number, y: number) => ({ x: box.x + box.width * x, y: box.y + box.height * y });
  const drag = async (a: { x: number; y: number }, b: { x: number; y: number }, alt: boolean) => {
    if (alt) await page.keyboard.down('Alt');
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
    await page.mouse.move(b.x, b.y, { steps: 4 });
    await page.mouse.up();
    if (alt) await page.keyboard.up('Alt');
  };
  const curved = async () => {
    await page.getByRole('button', { name: 'الرجوع إلى المشروع' }).click();
    const g = parse(await exportFont(page)).charToGlyph('ب');
    await page.keyboard.press('Escape');
    return g.path.commands.some((c) => c.type === 'Q' || c.type === 'C');
  };
  // سحب عادي: تتحرك النقطة والشكل يبقى مضلعاً
  await drag(at(0.7, 0.3), at(0.75, 0.25), false);
  assert.equal(await curved(), false, 'السحب بلا Alt لا يصنع منحنى');
  await context.close();

  const s2 = await freshPage();
  const p2 = s2.page;
  await createProject(p2);
  await addGlyph(p2, 'ب', 'beh', 'U+0628');
  await openGlyph(p2, 'beh');
  // Alt أثناء الرسم: بلا التصاق، فتقع النقطة تحت المؤشر تماماً مهما كان مقياس اللوحة
  await p2.keyboard.down('Alt');
  await drawPolygon(p2, [[0.3, 0.3], [0.7, 0.3], [0.7, 0.7], [0.3, 0.7]]);
  await p2.keyboard.up('Alt');
  await p2.getByRole('button', { name: /^تحديد/ }).click();
  const b2 = (await p2.getByLabel(/^لوحة رسم المحرف/).boundingBox())!;
  const pt = (x: number, y: number) => ({ x: b2.x + b2.width * x, y: b2.y + b2.height * y });
  await p2.keyboard.down('Alt');
  const a = pt(0.7, 0.3), b = pt(0.85, 0.3);
  await p2.mouse.move(a.x, a.y);
  await p2.mouse.down();
  await p2.mouse.move((a.x + b.x) / 2, a.y, { steps: 4 });
  await p2.mouse.move(b.x, b.y, { steps: 4 });
  await p2.mouse.up();
  await p2.keyboard.up('Alt');
  await p2.getByRole('button', { name: 'الرجوع إلى المشروع' }).click();
  const g = parse(await exportFont(p2)).charToGlyph('ب');
  assert.ok(g.path.commands.some((c) => c.type === 'Q' || c.type === 'C'), 'Alt + سحب أخرج مقبضين فصار منحنى');
  assert.deepEqual([...errors, ...s2.errors], []);
  await s2.context.close();
});

test('خانة فارغة: فتح شكل «أول» ينشئ محرفه برمزه ويعود المستخدم إلى الخانة نفسها', async () => {
  const { page, context, errors } = await freshPage();
  await createProject(page);
  await page.getByTestId('slot-beh.isol').click();
  await page.getByTestId('form-initial').click();
  await page.getByTestId('form-initial').click();
  await page.getByLabel(/^لوحة رسم المحرف/).waitFor();
  await page.getByRole('button', { name: 'الرجوع إلى المشروع' }).click();
  await page.getByTestId('slot-panel').getByText('beh.init').waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test('الأقسام الثلاثة: ضبط مسافة بين حرفين يبقى بعد التنقل، وحفظ المقاييس يعود إلى قائمة الخط', async () => {
  const { page, context, errors } = await freshPage();
  await createProject(page);
  await addGlyph(page, 'ا', 'alef.isol', 'U+0627');
  await addGlyph(page, 'ب', 'beh.isol', 'U+0628');
  await page.getByRole('button', { name: 'المسافات' }).click();
  await page.getByLabel('نص التجربة').fill('اب');
  await page.getByRole('button', { name: 'زيادة' }).last().click();
  await page.getByRole('button', { name: 'الحروف' }).click();
  await page.getByRole('button', { name: 'المسافات' }).click();
  await page.getByText('الأزواج المضبوطة (1)').waitFor();
  await page.getByRole('button', { name: 'الخط', exact: true }).click();
  await page.getByRole('button', { name: /^المقاييس/ }).click();
  await page.getByRole('button', { name: 'حفظ', exact: true }).click();
  await page.getByText('فحص الخط').waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test('على الهاتف: أقسام الأسفل تبقى ظاهرة في أسفل الشاشة مع التمرير', async () => {
  const { page, context, errors } = await freshPage();
  await page.setViewportSize({ width: 390, height: 700 });
  await createProject(page);
  const nav = page.locator('nav').filter({ hasText: 'المسافات' });
  const bottom = async () => {
    const box = (await nav.boundingBox())!;
    return Math.round(box.y + box.height);
  };
  await page.waitForTimeout(500);
  assert.equal(await bottom(), 700);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(500);
  assert.ok((await page.evaluate(() => window.scrollY)) > 0);
  assert.equal(await bottom(), 700);
  assert.deepEqual(errors, []);
  await context.close();
});

test('المحرر: التنقل بالسابق والتالي، والتراجع يبقى لكل حرف', async () => {
  const { page, context, errors } = await freshPage();
  await createProject(page);
  await addGlyph(page, 'ا', 'alef', 'U+0627');
  await addGlyph(page, 'ب', 'beh', 'U+0628');
  await openGlyph(page, 'beh');
  await drawPolygon(page, [[0.3, 0.4], [0.6, 0.4], [0.45, 0.6]]);
  const undo = page.getByRole('button', { name: /^تراجع/ });
  await page.getByRole('button', { name: 'الحرف السابق' }).click();
  await page.getByLabel('لوحة رسم المحرف alef').waitFor();
  assert.equal(await undo.isDisabled(), true);
  await page.getByRole('button', { name: 'الحرف التالي' }).click();
  await page.getByLabel(/^لوحة رسم المحرف beh/).waitFor();
  assert.equal(await undo.isDisabled(), false);
  assert.deepEqual(errors, []);
  await context.close();
});

test('الشبكة صارمة: الرسم ثم سحب الشكل من داخله يُبقي كل النقاط على التقاطعات', async () => {
  const { page, context, errors } = await freshPage();
  await createProject(page);
  await openGlyph(page, 'beh');
  await drawPolygon(page, [[0.4, 0.4], [0.6, 0.4], [0.5, 0.6]]);
  await page.getByRole('button', { name: /^تحديد/ }).click();
  const box = (await page.getByLabel(/^لوحة رسم المحرف/).boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.46);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5 + 137, box.y + box.height * 0.46 + 73, { steps: 6 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'الرجوع إلى المشروع' }).click();
  const g = parse(await exportFont(page)).charToGlyph('ب');
  const points = g.path.commands.flatMap((c) => ('x' in c ? [[c.x, c.y]] : []));
  assert.ok(points.length >= 3);
  assert.deepEqual(points.filter(([x, y]) => x % 50 !== 0 || y % 50 !== 0), []);
  assert.deepEqual(errors, []);
  await context.close();
});
