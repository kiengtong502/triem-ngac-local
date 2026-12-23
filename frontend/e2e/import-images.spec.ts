import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { getStackInfo, registerTestOwner, resetDb } from './helpers';

test.beforeEach(async () => { await resetDb(); });

async function candidateCard(page: Page, sourceKey: string) {
  const card = page.getByRole('article', { name: `Ảnh nguồn ${sourceKey}`, exact: true });
  await expect(page.getByRole('article').first()).toBeVisible();
  for (let i = 0; i < 50 && await card.count() === 0; i++) {
    const previousFirst = await page.getByRole('article').first().getAttribute('aria-label');
    const next = page.getByRole('button', { name: 'Ảnh tiếp', exact: true });
    await expect(next).toBeEnabled();
    await next.click();
    await expect(page.getByRole('article').first()).not.toHaveAttribute('aria-label', previousFirst!);
  }
  await expect(card).toBeVisible();
  return card;
}

test('import DOCX then review images', async ({ page }) => {
  await registerTestOwner(page);
  const { fixturesDir } = await getStackInfo();
  await page.goto('/import');
  await page.getByLabel('Chọn tệp tải lên').setInputFiles(path.join(fixturesDir, 'image-questions.docx'));
  await page.getByRole('button', { name: 'Tải lên và xử lý' }).click();
  await expect(page.getByText('Hoàn tất', { exact: true })).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.stat-box', { hasText: 'Câu hỏi đã nhập' }).locator('.stat-num')).toHaveText('12');
  await page.getByRole('button', { name: /^Ảnh từ tài liệu/ }).click();
  const job = page.url().split('/imports/')[1];
  const status = await (await page.request.get(`/api/v1/imports/${job}`)).json();
  const qs = (await (await page.request.get(`/api/v1/banks/${status.bank_id}/questions`)).json()).items;
  expect(qs).toHaveLength(12);
  expect(qs[0].stem_images.length).toBeGreaterThan(0);
  expect(qs[2].choices.every((c: any) => c.content.every((r: any) => !r.text.trim()) && c.images.length === 1)).toBe(true);
  const inventory = await (await page.request.get(`/api/v1/imports/${job}/images?limit=100`)).json();
  expect(inventory.items.filter((c: any) => c.state === 'applied').length).toBeGreaterThanOrEqual(8);
  const selected = inventory.items.find((c: any) => c.state === 'pending');
  expect(selected).toBeTruthy();
  const first = await candidateCard(page, selected.source_key);
  const thumbBtn = first.getByRole('button', { name: `Xem lớn: Ảnh chờ rà ${selected.source_key}`, exact: true });
  await expect(first.locator('a[target="_blank"]')).toHaveCount(0);
  await thumbBtn.click();
  await expect(page.getByRole('dialog').locator('img.question-image-large')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(thumbBtn).toBeFocused();
  await first.getByLabel('Mô tả ảnh', { exact: true }).fill('Hình ghép hai hình');
  await first.getByLabel('Câu hỏi đích').selectOption(qs[0].id);
  await first.getByLabel('Vị trí gắn').selectOption(qs[0].choices[0].id);
  await first.getByRole('button', { name: 'Thêm đích' }).click();
  await first.getByLabel('Câu hỏi đích').selectOption(qs[1].id);
  await first.getByRole('button', { name: 'Thêm đích' }).click();
  await first.getByRole('button', { name: 'Xác nhận gắn ảnh' }).click();
  await expect(first.getByText('Đã gắn', { exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: /^Ảnh từ tài liệu/ }).click();
  const after = (await (await page.request.get(`/api/v1/banks/${status.bank_id}/questions`)).json()).items;
  expect(after[0].choices[0].images.at(-1).alt).toBe('Hình ghép hai hình');
  expect(after[1].stem_images.at(-1).asset_id).toBe(after[0].choices[0].images.at(-1).asset_id);
  const ignored = inventory.items.find((c: any) => c.id !== selected.id && c.state === 'pending');
  if (ignored) {
    const pending = await candidateCard(page, ignored.source_key);
    await pending.getByRole('button', { name: 'Bỏ qua', exact: true }).click();
    await expect(pending.getByText('Đã bỏ qua', { exact: true })).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: /^Ảnh từ tài liệu/ }).click();
    await expect((await candidateCard(page, ignored.source_key)).getByText('Đã bỏ qua', { exact: true })).toBeVisible();
  }
  const reloaded = await (await page.request.get(`/api/v1/imports/${job}/images?limit=100`)).json();
  if (ignored) expect(reloaded.items.find((c: any) => c.id === ignored.id).state).toBe('ignored');
  expect(reloaded.items.find((c: any) => c.id === selected.id).state).toBe('applied');
});

test('manual PDF crop becomes pending before explicit apply', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await registerTestOwner(page);
  const { fixturesDir } = await getStackInfo();
  await page.goto('/import');
  await page.getByLabel('Chọn tệp tải lên').setInputFiles(path.join(fixturesDir, 'image-questions.pdf'));
  await page.getByRole('button', { name: 'Tải lên và xử lý' }).click();
  await expect(page.getByText('Hoàn tất', { exact: true })).toBeVisible({ timeout: 30000 });
  await page.getByRole('button', { name: /^Ảnh từ tài liệu/ }).click();
  const job = page.url().split('/imports/')[1];
  const status = await (await page.request.get(`/api/v1/imports/${job}`)).json();
  const qs = (await (await page.request.get(`/api/v1/banks/${status.bank_id}/questions`)).json()).items;
  const refsBeforeCrop = qs.map((q: any) => ({ id: q.id, stem: q.stem_images,
    choices: q.choices.map((c: any) => ({ id: c.id, images: c.images })) }));
  await page.getByText('Chọn vùng hình trên PDF', { exact: true }).click();
  const preview = page.getByRole('img', { name: 'Trang PDF 1 để chọn vùng hình', exact: true });
  await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await preview.scrollIntoViewIfNeeded();
  const box = await preview.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width * 80 / 400, box!.y + box!.height * 110 / 500);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width * 240 / 400, box!.y + box!.height * 210 / 500, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('.pdf-region-selection')).toBeVisible();
  const coordinates = await Promise.all(['Trái (pt)', 'Trên (pt)', 'Phải (pt)', 'Dưới (pt)'].map(label =>
    page.getByLabel(label, { exact: true }).inputValue().then(Number)));
  expect(coordinates).toEqual([80, 110, 240, 210]);
  const response = page.waitForResponse(r => r.url().includes('/image-crops') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Đưa vùng hình vào khay' }).click();
  const cropResponse = await response;
  expect(cropResponse.status()).toBe(200);
  const crop = await cropResponse.json();
  expect(crop.state).toBe('pending');
  expect(crop.applied_targets).toEqual([]);
  expect(crop.asset_id).toBeTruthy();
  expect(crop.locator.page).toBe(1);
  expect(crop.locator.bbox).toEqual(coordinates);
  const afterCrop = (await (await page.request.get(`/api/v1/banks/${status.bank_id}/questions`)).json()).items;
  expect(afterCrop.map((q: any) => ({ id: q.id, stem: q.stem_images,
    choices: q.choices.map((c: any) => ({ id: c.id, images: c.images })) }))).toEqual(refsBeforeCrop);
  await page.reload();
  await page.getByRole('button', { name: /^Ảnh từ tài liệu/ }).click();
  const card = await candidateCard(page, crop.source_key);
  await card.getByLabel('Mô tả ảnh', { exact: true }).fill('Selected diagram');
  await card.getByLabel('Câu hỏi đích').selectOption(qs[0].id);
  const choiceId = qs[0].choices[0].id;
  await card.getByLabel('Vị trí gắn').selectOption(choiceId);
  await card.getByRole('button', { name: 'Thêm đích' }).click();
  await card.getByRole('button', { name: 'Xác nhận gắn ảnh' }).click();
  await expect(card.getByText('Đã gắn', { exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: /^Ảnh từ tài liệu/ }).click();
  const savedCard = await candidateCard(page, crop.source_key);
  await expect(savedCard.getByText('Đã gắn', { exact: true })).toBeVisible();
  await expect(savedCard.locator('img')).toHaveAttribute('src', `/api/v1/images/${crop.asset_id}`);
  await expect.poll(() => savedCard.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  const after = await (await page.request.get(`/api/v1/questions/${qs[0].id}`)).json();
  expect(after.stem_images).toEqual(qs[0].stem_images);
  expect(after.choices.find((c: any) => c.id === choiceId).images).toEqual([
    ...qs[0].choices[0].images, { asset_id: crop.asset_id, alt: 'Selected diagram' }]);
  for (const choice of qs[0].choices.filter((c: any) => c.id !== choiceId)) {
    expect(after.choices.find((c: any) => c.id === choice.id).images).toEqual(choice.images);
  }
  const saved = await (await page.request.get(`/api/v1/imports/${job}/images?limit=100`)).json();
  expect(saved.items.find((c: any) => c.id === crop.id).state).toBe('applied');
});
