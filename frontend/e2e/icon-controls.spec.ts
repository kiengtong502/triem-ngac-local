import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { getStackInfo, registerTestOwner, resetDb } from './helpers';

test.beforeEach(async () => resetDb());

async function seed(page: Page) {
  await registerTestOwner(page);
  let bank = await (await page.request.post('/api/v1/banks', { data: { title: 'Synthetic icon controls' } })).json();
  bank = await (await page.request.post(`/api/v1/banks/${bank.id}/chapters`, { data: { title: 'Controls', bank_revision: bank.revision } })).json();
  const choices = ['Yes', 'No'].map(text => ({ id: crypto.randomUUID(), content: [{ text }] }));
  const question = await (await page.request.post(`/api/v1/banks/${bank.id}/questions`, { data: { bank_revision: bank.revision,
    question: { id: crypto.randomUUID(), chapter_id: bank.chapters[0].id, stem: [{ text: 'Control geometry' }], choices, correct_choice_id: choices[0].id },
  } })).json();
  await page.goto(`/banks/${bank.id}`);
  await page.getByRole('button', { name: 'Sửa Câu 1', exact: true }).click();
  await expect(page.getByLabel('Nội dung câu hỏi')).toHaveValue('Control geometry');
  return { bank, question };
}

async function square(button: Locator) {
  await button.scrollIntoViewIfNeeded();
  const geometry = await button.evaluate(node => {
    const box = node.getBoundingClientRect(), svg = node.querySelector('svg')!.getBoundingClientRect(), style = getComputedStyle(node);
    return { width: box.width, height: box.height, minWidth: parseFloat(style.minWidth), minHeight: parseFloat(style.minHeight),
      padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
      dx: svg.x + svg.width / 2 - box.x - box.width / 2, dy: svg.y + svg.height / 2 - box.y - box.height / 2 };
  });
  expect(Math.abs(geometry.width - geometry.height)).toBeLessThan(0.5);
  expect(geometry.minWidth).toBe(geometry.minHeight);
  expect(new Set(geometry.padding).size).toBe(1);
  expect(Math.abs(geometry.dx)).toBeLessThan(0.5);
  expect(Math.abs(geometry.dy)).toBeLessThan(0.5);
  return geometry.width;
}

test('actual icon controls are square and centered, while icon plus text keeps its width', async ({ page }) => {
  test.setTimeout(120_000);
  await seed(page);
  for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await square(page.getByRole('button', { name: /Chuyển sang giao diện/ }).first());
    const editBtn = page.getByRole('button', { name: 'Sửa Câu 1', exact: true });
    if (!(await page.getByRole('dialog').count())) {
      await editBtn.click();
    }
    const add = page.getByRole('button', { name: 'Thêm ảnh lựa chọn 1', exact: true });
    const size = await square(add);
    expect(size).toBe(40);
    const remove = page.getByRole('button', { name: 'Xóa lựa chọn 1', exact: true });
    if (width === 390) expect(await square(remove)).toBe(size);
    else { const box = (await remove.boundingBox())!; expect(box.width).toBeGreaterThan(box.height); }
    const normal = (await page.getByRole('button', { name: 'Thêm ảnh câu hỏi', exact: true }).boundingBox())!;
    expect(normal.width).toBeGreaterThan(normal.height);
    // Close QuestionEditor drawer to test Quản lý chương modal and mobile bottom-nav popover
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: 'Thêm', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Quản lý chương', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Quản lý chương', exact: true });
    expect(await square(dialog.getByRole('button', { name: 'Đóng', exact: true }))).toBe(34);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    if (width === 390) {
      const bottomNav = page.locator('nav.bottom-nav');
      const accountBtn = bottomNav.getByRole('button', { name: 'Tài khoản', exact: true });
      await accountBtn.click();
      await expect(page.getByRole('menu', { name: 'Tài khoản' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(accountBtn).toBeFocused();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test('choice upload occupies the choice grid and preserves its picker through image disclosure', async ({ page }, info) => {
  test.setTimeout(120_000);
  const { question } = await seed(page);
  const group = page.getByRole('group', { name: 'Ảnh lựa chọn 1', exact: true });
  const add = group.getByRole('button', { name: 'Thêm ảnh lựa chọn 1', exact: true });
  const input = page.getByLabel('Nội dung lựa chọn 1', { exact: true });
  const remove = page.getByRole('button', { name: 'Xóa lựa chọn 1', exact: true });
  for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    const boxes = await Promise.all([input, add, remove].map(locator => locator.boundingBox()));
    const [field, upload, deletion] = boxes.map(box => box!);
    expect(field.width).toBeGreaterThan(80);
    expect([upload.width, upload.height, deletion.height]).toEqual([field.height, field.height, field.height]);
    expect(Math.abs(field.y + field.height / 2 - upload.y - upload.height / 2)).toBeLessThan(1);
    expect(Math.abs(field.y + field.height / 2 - deletion.y - deletion.height / 2)).toBeLessThan(1);
    expect(upload.x).toBeGreaterThan(field.x + field.width);
    expect(deletion.x).toBeGreaterThan(upload.x + upload.width);
    expect(Math.abs(upload.x - field.x - field.width - (deletion.x - upload.x - upload.width))).toBeLessThan(1);
    console.log('CHOICE_CONTROL_RECTS', JSON.stringify({ width, theme, inputHeight: field.height, add: [upload.width, upload.height], deleteHeight: deletion.height,
      gaps: [upload.x - field.x - field.width, deletion.x - upload.x - upload.width] }));
    expect(await group.evaluate(node => getComputedStyle(node).position)).not.toBe('absolute');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await input.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`empty-choice-${width}-${theme}.png`) });
  }
  const picker = await group.locator('input[type=file]').elementHandle();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let uploads = 0;
  await page.route('**/banks/*/images', async route => { uploads++; await gate; await route.continue(); });
  const { fixturesDir } = await getStackInfo();
  const chooser = page.waitForEvent('filechooser');
  await add.focus(); await page.keyboard.press('Enter');
  await (await chooser).setFiles(path.join(fixturesDir, 'diagram-0.png'));
  await expect(group.getByText('Đang tải ảnh…')).toBeVisible();
  expect(await group.locator('input[type=file]').evaluate((node, original) => node === original, picker)).toBe(true);
  release();
  const alt = group.getByLabel('Mô tả ảnh 1');
  await expect(alt).toBeFocused();
  await expect(group.getByRole('button', { name: 'Thu gọn ảnh lựa chọn 1', exact: true })).toBeDisabled();
  await alt.fill('Synthetic choice image');
  await page.getByRole('button', { name: 'Lưu nháp', exact: true }).click();
  await expect(page.getByText('Đã lưu', { exact: true })).toBeVisible();
  const saved = await (await page.request.get(`/api/v1/questions/${question.id}`)).json();
  for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    expect(await square(add)).toBe((await group.getByRole('button', { name: 'Thu gọn ảnh lựa chọn 1', exact: true }).boundingBox())!.height);
    await group.getByRole('button', { name: 'Thu gọn ảnh lựa chọn 1', exact: true }).click();
    const thumbnail = group.locator('.image-editor-thumbnail');
    await expect(thumbnail).toBeVisible();
    const box = (await thumbnail.boundingBox())!;
    expect([box.width, box.height]).toEqual([48, 40]);
    expect(await square(add)).toBe((await group.getByRole('button', { name: 'Chỉnh sửa ảnh lựa chọn 1', exact: true }).boundingBox())!.height);
    expect((await group.boundingBox())!.y).toBeGreaterThan((await input.boundingBox())!.y + (await input.boundingBox())!.height);
    await group.getByRole('button', { name: 'Chỉnh sửa ảnh lựa chọn 1', exact: true }).click();
    await group.getByRole('button', { name: 'Xem lớn: Synthetic choice image', exact: true }).click();
    const modal = page.getByRole('dialog', { name: 'Synthetic choice image', exact: true });
    await square(modal.getByRole('button', { name: 'Đóng', exact: true }));
    await expect.poll(() => modal.locator('img').evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    await expect(group.getByRole('button', { name: 'Xem lớn: Synthetic choice image', exact: true })).toBeFocused();
    expect(await group.locator('input[type=file]').evaluate((node, original) => node === original, picker)).toBe(true);
    expect(await group.locator('input[type=file]').count()).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await group.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`expanded-choice-${width}-${theme}.png`) });
  }
  expect(uploads).toBe(1);
  expect((await (await page.request.get(`/api/v1/questions/${question.id}`)).json()).choices[0].images).toEqual(saved.choices[0].images);
  await expect(page.getByText('Chưa lưu', { exact: true })).toHaveCount(0);
});
