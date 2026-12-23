import { expect, test, type Page } from '@playwright/test';
import { registerTestOwner, resetDb } from './helpers';

test.beforeEach(async () => resetDb());

async function assertMergeLayout(page: Page, fallback: boolean) {
  const answer = page.locator('#merge-import-id');
  const scope = page.locator('#merge-scope-chapter');
  const preview = page.getByRole('button', { name: 'Xem trước ghép đáp án' });
  for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    const boxes = await Promise.all([answer, scope, preview].map(control => control.boundingBox()));
    expect(boxes.every(Boolean)).toBe(true);
    const [a, s, p] = boxes.map(box => box!);
    if (width === 1440) {
      expect(Math.abs(a.y + a.height - s.y - s.height)).toBeLessThan(2);
      expect(Math.abs(a.y + a.height - p.y - p.height)).toBeLessThan(2);
      expect(s.x).toBeGreaterThan(a.x + a.width);
    } else {
      expect(s.y).toBeGreaterThanOrEqual(a.y + a.height);
      expect(p.y).toBeGreaterThanOrEqual(s.y + s.height);
    }
    if (fallback) {
      const help = page.getByText('Chưa có tệp đáp án nào hoàn tất.', { exact: false });
      await expect(help).toBeVisible();
      const h = (await help.boundingBox())!;
      expect(h.y).toBeGreaterThanOrEqual(p.y + p.height);
      expect(await help.evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true);
    }
    await preview.scrollIntoViewIfNeeded();
    await expect(preview).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
}

test('merge controls align with fallback guidance and with a completed answer file', async ({ page }) => {
  await registerTestOwner(page);
  const created = await page.request.post('/api/v1/banks', { data: { title: 'Synthetic merge layout' } });
  expect(created.ok()).toBe(true);
  const bank = await created.json();
  await page.goto(`/banks/${bank.id}`);
  await page.getByRole('tab', { name: 'Nhập & Ghép đáp án' }).click();
  await page.getByRole('tab', { name: 'Ghép đáp án', exact: true }).click();
  await expect(page.locator('#merge-import-id')).toHaveJSProperty('tagName', 'INPUT');
  await assertMergeLayout(page, true);

  await page.getByRole('tab', { name: 'Nhập thêm tệp' }).click();
  await page.getByLabel('Vai trò tài liệu').selectOption('answer_key');
  await page.getByLabel('Chọn tệp tải lên').setInputFiles({ name: 'synthetic-answers.txt', mimeType: 'text/plain', buffer: Buffer.from('ĐÁP ÁN\n1. B') });
  await page.getByRole('button', { name: 'Tải lên và xử lý' }).click();
  await expect(page.getByText('Hoàn tất', { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('link', { name: 'Mở bộ câu hỏi' }).click();
  await page.getByRole('tab', { name: 'Nhập & Ghép đáp án' }).click();
  await page.getByRole('tab', { name: 'Ghép đáp án', exact: true }).click();
  await expect(page.locator('#merge-import-id')).toHaveJSProperty('tagName', 'SELECT');
  await assertMergeLayout(page, false);
});

test('bank confirmation stays below main actions and cancel, pending, retry and target deletion remain safe', async ({ page }) => {
  await registerTestOwner(page);
  const banks = [];
  for (const title of ['Synthetic deletion target', 'Synthetic retained bank']) {
    const response = await page.request.post('/api/v1/banks', { data: { title } });
    expect(response.ok()).toBe(true);
    banks.push(await response.json());
  }
  await page.goto('/banks');
  const card = page.locator('li').filter({ has: page.getByRole('link', { name: banks[0].title, exact: true }) });
  let deleteRequests = 0;
  let releaseFailure!: () => void;
  const failure = new Promise<void>(resolve => { releaseFailure = resolve; });
  await page.route(`**/api/v1/banks/${banks[0].id}`, async route => {
    if (route.request().method() !== 'DELETE') return route.continue();
    deleteRequests++;
    if (deleteRequests === 1) {
      await failure;
      return route.fulfill({ status: 500, json: { code: 'synthetic_failure', message: 'Synthetic deletion failed', details: null } });
    }
    return route.continue();
  });
  await card.getByRole('button', { name: 'Xóa', exact: true }).click();
  const warning = card.getByText('Xóa toàn bộ câu hỏi và file nguồn', { exact: false });
  for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    const w = (await warning.boundingBox())!;
    for (const name of ['Mở rà soát', 'Đề thi']) {
      const link = card.getByRole('link', { name, exact: true });
      const l = (await link.boundingBox())!;
      expect(w.y).toBeGreaterThanOrEqual(l.y + l.height);
    }
    const c = (await card.boundingBox())!;
    expect(w.x - c.x).toBeLessThan(30);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    for (const name of ['Mở rà soát', 'Đề thi']) {
      const link = card.getByRole('link', { name, exact: true });
      await link.scrollIntoViewIfNeeded();
      await expect(link).toBeInViewport();
    }
  }
  await card.getByRole('button', { name: 'Hủy', exact: true }).click();
  expect(deleteRequests).toBe(0);
  await expect(warning).toHaveCount(0);
  await card.getByRole('button', { name: 'Xóa', exact: true }).click();
  await card.getByRole('button', { name: 'Xác nhận xóa', exact: true }).click();
  await expect(card.getByRole('button', { name: 'Đang xóa...' })).toBeDisabled();
  await expect(card.getByRole('button', { name: 'Hủy', exact: true })).toBeDisabled();
  releaseFailure();
  await expect(page.getByRole('alert')).toContainText('Synthetic deletion failed');
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Xác nhận xóa', exact: true }).click();
  await expect(card).toHaveCount(0);
  expect(deleteRequests).toBe(2);
  await expect(page.getByRole('link', { name: banks[1].title, exact: true })).toBeVisible();
  expect((await page.request.get(`/api/v1/banks/${banks[0].id}`)).status()).toBe(404);
  expect((await page.request.get(`/api/v1/banks/${banks[1].id}`)).status()).toBe(200);
});
