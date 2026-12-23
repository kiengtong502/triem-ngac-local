import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { getStackInfo, registerTestOwner, resetDb } from './helpers';

test.beforeEach(async () => resetDb());

async function createQuestion(page: Page) {
  await registerTestOwner(page);
  let bank = await (await page.request.post('/api/v1/banks', { data: { title: 'Kho sơ đồ' } })).json();
  bank = await (await page.request.post(`/api/v1/banks/${bank.id}/chapters`, { data: { bank_revision: bank.revision, title: 'Sơ đồ' } })).json();
  const choices = ['One', 'Two'].map(text => ({ id: crypto.randomUUID(), content: [{ text }] }));
  const question = { id: crypto.randomUUID(), chapter_id: bank.chapters[0].id, stem: [{ text: 'Original question' }], choices, correct_choice_id: choices[0].id };
  const response = await page.request.post(`/api/v1/banks/${bank.id}/questions`, { data: { bank_revision: bank.revision, question } });
  expect(response.ok()).toBeTruthy();
  await page.goto(`/banks/${bank.id}`);
  await page.getByRole('button', { name: 'Sửa Câu 1', exact: true }).click();
  await expect(page.getByLabel('Nội dung câu hỏi')).toHaveValue('Original question');
  return { bank, question: await response.json() };
}

async function visibleImages(page: Page, scope = page.locator('body')) {
  const images = scope.locator('.question-images img');
  await expect(images.first()).toBeVisible();
  expect(await images.count()).toBeGreaterThan(0);
  for (const image of await images.all()) {
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0);
    const src = await image.getAttribute('src');
    expect((await page.request.get(src!)).status()).toBe(200);
    expect(await image.evaluate((node: HTMLImageElement) => Math.abs(node.clientWidth / node.clientHeight - node.naturalWidth / node.naturalHeight))).toBeLessThan(0.03);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

test('manual images survive clean preview, shuffle, guest result and source deletion', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const { bank, question } = await createQuestion(page);
  const { fixturesDir } = await getStackInfo();
  const file = path.join(fixturesDir, 'diagram-0.png');
  const texts = ['Question diagram', 'First choice diagram', 'Second choice diagram'];
  for (const [index, name] of ['Ảnh câu hỏi', 'Ảnh lựa chọn 1', 'Ảnh lựa chọn 2'].entries()) {
    const group = page.getByRole('group', { name, exact: true });
    await group.getByLabel('Thêm ảnh', { exact: true }).setInputFiles(file);
    await expect(group.getByText('Đã tải ảnh')).toBeVisible();
    await group.getByLabel('Mô tả ảnh 1').fill(texts[index]);
  }
  await page.getByLabel('Nội dung câu hỏi').fill('');
  await page.getByLabel('Nội dung lựa chọn 1', { exact: true }).fill('');
  // Upload never saves unrelated text.
  expect((await (await page.request.get(`/api/v1/questions/${question.id}`)).json()).stem[0].text).toBe('Original question');
  await page.getByRole('button', { name: 'Lưu nháp' }).click();
  await expect(page.getByText('Đã lưu', { exact: true })).toBeVisible();
  const preview = page.getByRole('region', { name: 'Bản xem sạch câu hỏi' });
  await expect(preview.locator('img')).toHaveCount(3);
  await visibleImages(page, preview);
  const saved = await (await page.request.get(`/api/v1/questions/${question.id}`)).json();

  for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width, height: 850 });
    await page.evaluate(value => { localStorage.setItem('triem-ngac-theme', value); document.documentElement.dataset.theme = value; }, theme);
    await visibleImages(page);
    await page.getByRole('dialog').getByRole('button', { name: 'Xem lớn: First choice diagram', exact: true }).first().click();
    const modal = page.getByRole('dialog', { name: 'First choice diagram' });
    await expect(modal.locator('img')).toBeVisible();
    await expect.poll(() => modal.locator('img').evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(800);
    await page.keyboard.press('Escape');
  }
  const exam = await (await page.request.post(`/api/v1/banks/${bank.id}/exams`, { data: {
    title: 'Đề sơ đồ', scope_kind: 'whole_bank', settings: { mode: 'exam', shuffle_choices: true, access_mode: 'anonymous' },
  } })).json();
  expect((await page.request.post(`/api/v1/exams/${exam.id}/publish`, { data: { revision: exam.revision } })).ok()).toBeTruthy();
  const shared = await (await page.request.post(`/api/v1/exams/${exam.id}/share-link`, { data: {} })).json();
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const stranger = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  try {
    const guest = await context.newPage();
    await guest.goto(`/s/${shared.token}`);
    const started = guest.waitForResponse(r => r.url().endsWith('/attempts') && r.request().method() === 'POST');
    await guest.getByRole('button', { name: 'Bắt đầu làm bài', exact: true }).click();
    const attempt = await (await started).json();
    const item = attempt.items[0];
    expect(item.correct_choice_id).toBeNull();
    const url = `/api/v1/attempts/${attempt.id}/items/${item.id}/images/${saved.stem_images[0].asset_id}`;
    expect((await guest.request.get(url)).status()).toBe(200);
    expect((await page.request.get(url)).status()).toBe(200);
    expect((await stranger.request.get(url)).status()).toBe(401);
    expect((await guest.request.get(`/api/v1/images/${saved.stem_images[0].asset_id}`)).status()).toBe(401);
    expect((await guest.request.get(url.replace(saved.stem_images[0].asset_id, crypto.randomUUID()))).status()).toBe(404);
    const chosen = item.choices.findIndex((choice: { id: string }) => choice.id === question.correct_choice_id);
    for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
      await guest.setViewportSize({ width, height: 850 });
      await guest.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      await visibleImages(guest);
      await expect(guest.getByRole('button', { name: 'Nộp bài', exact: true })).toBeVisible();
      await expect(guest.locator('.site-header')).toHaveCount(0);
    }
    const keycapLocator = guest.locator('.attempt-choice').nth(chosen).locator('.keycap');
    await keycapLocator.scrollIntoViewIfNeeded();
    const keycap = await keycapLocator.boundingBox();
    await guest.mouse.click(keycap!.x + keycap!.width / 2, keycap!.y + keycap!.height / 2);
    await guest.getByRole('button', { name: 'Xem lớn: First choice diagram', exact: true }).click();
    await guest.keyboard.press('Escape');
    await expect(guest.locator('.attempt-choice input[type=radio]').nth(chosen)).toBeChecked();
    await guest.getByRole('button', { name: 'Nộp bài', exact: true }).click();
    await expect(guest).toHaveURL(/\/result$/);
    await visibleImages(guest);
    expect((await (await guest.request.get(`/api/v1/attempts/${attempt.id}/result`)).json()).correct_count).toBe(1);
    // Removing the live refs and then deleting the source question keeps issued bytes and old version.
    saved.stem_images = []; saved.choices.forEach((c: { images: unknown[] }) => { c.images = []; });
    saved.stem = [{ text: 'Changed source' }]; saved.choices[0].content = [{ text: 'Changed choice' }];
    expect((await page.request.put(`/api/v1/questions/${question.id}`, { data: { revision: saved.revision, question: saved } })).ok()).toBeTruthy();
    const current = await (await page.request.get(`/api/v1/banks/${bank.id}`)).json();
    expect((await page.request.post(`/api/v1/banks/${bank.id}/restructure`, { data: { bank_revision: current.revision, question_ids: [question.id], source_block_ids: [], replacements: [] } })).ok()).toBeTruthy();
    await guest.reload(); await visibleImages(guest);
    expect((await guest.request.get(url)).status()).toBe(200);
    await page.request.patch(`/api/v1/exams/${exam.id}/share-link`, { data: { is_active: false } });
    expect((await guest.request.get(url)).status()).toBe(200);
    const oldVersionAttempt = await (await page.request.post(`/api/v1/exams/${exam.id}/attempts`)).json();
    expect(oldVersionAttempt.items[0].stem_images[0].asset_id).toBe(item.stem_images[0].asset_id);
  } finally { await context.close(); await stranger.close(); }
});

test('failed upload retries and save network error keeps text and image draft', async ({ page }) => {
  await createQuestion(page);
  const { fixturesDir } = await getStackInfo();
  await page.getByLabel('Nội dung câu hỏi').fill('Unsaved text survives');
  await page.route('**/banks/*/images', route => route.abort('failed'));
  const group = page.getByRole('group', { name: 'Ảnh câu hỏi', exact: true });
  await group.getByLabel('Thêm ảnh', { exact: true }).setInputFiles(path.join(fixturesDir, 'diagram-0.png'));
  await expect(group.getByRole('alert')).toBeVisible();
  await page.unroute('**/banks/*/images');
  await group.getByRole('button', { name: 'Thử tải lại' }).click();
  await expect(group.getByText('Đã tải ảnh')).toBeVisible();
  await group.getByLabel('Mô tả ảnh 1').fill('Draft diagram');
  await page.route('**/questions/*', route => route.request().method() === 'PUT' ? route.abort('failed') : route.continue());
  await page.getByRole('button', { name: 'Lưu nháp' }).click();
  await expect(page.getByRole('alert')).toContainText('Không thể kết nối');
  await expect(page.getByLabel('Nội dung câu hỏi')).toHaveValue('Unsaved text survives');
  await expect(group.getByLabel('Mô tả ảnh 1')).toHaveValue('Draft diagram');
  await visibleImages(page, group);
});

test('text-only restructure dialog blocks image originals and preserves server refs and dirty editor draft', async ({ page }) => {
  test.setTimeout(90_000);
  const { bank, question } = await createQuestion(page);
  const { fixturesDir } = await getStackInfo();
  for (const name of ['Ảnh câu hỏi', 'Ảnh lựa chọn 1']) {
    const group = page.getByRole('group', { name, exact: true });
    await group.getByLabel('Thêm ảnh', { exact: true }).setInputFiles(path.join(fixturesDir, 'diagram-0.png'));
    await expect(group.getByText('Đã tải ảnh')).toBeVisible();
    await group.getByLabel('Mô tả ảnh 1').fill(`${name} được giữ nguyên`);
  }
  await page.getByLabel('Nội dung lựa chọn 1', { exact: true }).fill('');
  await page.getByRole('button', { name: 'Lưu nháp' }).click();
  await expect(page.getByText('Đã lưu', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const before = await (await page.request.get(`/api/v1/questions/${question.id}`)).json();
  const bankBefore = await (await page.request.get(`/api/v1/banks/${bank.id}`)).json();
  const destructiveRequests: string[] = [];
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/restructure')) destructiveRequests.push(request.url()); });
  for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width, height: 850 });
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await page.getByRole('button', { name: 'Gộp / tách câu hỏi' }).click();
    const dialog = page.getByRole('dialog', { name: 'Gộp / tách câu hỏi' });
    await dialog.getByRole('button', { name: 'Xác nhận gộp / tách' }).click();
    await expect(dialog.getByRole('alert')).toContainText('câu hỏi có ảnh');
    await expect(dialog.getByRole('alert')).toBeFocused();
    expect(destructiveRequests).toHaveLength(0);
    expect(await (await page.request.get(`/api/v1/questions/${question.id}`)).json()).toEqual(before);
    expect(await (await page.request.get(`/api/v1/banks/${bank.id}`)).json()).toEqual(bankBefore);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await dialog.getByRole('button', { name: 'Hủy' }).click();
    await visibleImages(page);
  }
  await page.getByRole('button', { name: 'Sửa Câu 1', exact: true }).click();
  await page.getByLabel('Nội dung câu hỏi').fill('Chỉnh sửa bình thường sau khi hủy');
  await page.getByRole('button', { name: 'Lưu nháp' }).click();
  await expect(page.getByText('Đã lưu', { exact: true })).toBeVisible();
  const after = await (await page.request.get(`/api/v1/questions/${question.id}`)).json();
  expect(after.stem_images).toEqual(before.stem_images);
  expect(after.choices).toEqual(before.choices);
  expect(after.revision).toBe(before.revision + 1);
  expect(after.stem[0].text).toBe('Chỉnh sửa bình thường sau khi hủy');
});
