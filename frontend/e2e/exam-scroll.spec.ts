import { expect, test, type Page } from '@playwright/test';
import { registerTestOwner, resetDb } from './helpers';

test.beforeEach(async () => resetDb());

async function scrollDocument(page: Page) {
  await page.locator(':focus').evaluateAll(elements => elements.forEach(el => (el as HTMLElement).blur()));
  await page.mouse.move(10, 500);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.locator('.site-header')).not.toHaveClass(/is-hidden/);
  await page.mouse.wheel(0, 1000);
  await expect(page.locator('.site-header')).toHaveClass(/is-hidden/);
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(64);
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [1440, 390]) {
    test(`exam create/edit and workspace tools scroll without floating gaps (${width}, ${colorScheme})`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 600 });
      await page.emulateMedia({ colorScheme });
      await registerTestOwner(page);
      await page.setViewportSize({ width, height: 600 });
      await page.goto('/import');
      const content = Array.from({ length: 65 }, (_, i) => `Câu ${i + 1}. Nội dung kiểm tra cuộn ${i + 1}?\nA. Đúng\nB. Sai\nĐáp án: A\nGiải thích: Đối chiếu nguồn.\n`).join('\n');
      await page.getByLabel('Chọn tệp tải lên').setInputFiles({ name: 'scroll.txt', mimeType: 'text/plain', buffer: Buffer.from(`Chương 1: Kiểm tra cuộn\n\n${content}`) });
      await page.getByRole('button', { name: 'Tải lên và xử lý' }).click();
      await expect(page.getByText('Hoàn tất', { exact: true })).toBeVisible({ timeout: 30_000 });
      await page.getByRole('link', { name: 'Mở bộ câu hỏi' }).click();
      await expect(page.getByLabel('Nội dung câu hỏi')).toBeVisible();
      const bankUrl = page.url();
      await page.getByRole('link', { name: 'Tạo đề / Danh sách đề' }).click();
      await page.getByRole('button', { name: 'Tạo đề mới' }).click();
      await expect(page.getByLabel('Tiêu đề đề')).toBeVisible();
      await page.getByLabel('Phạm vi đề', { exact: true }).selectOption('mixed');
      await page.screenshot({ path: `../tmp/screenshots/exam-create-${width}-${colorScheme}.png` });
      await scrollDocument(page);
      await expect(page.getByRole('heading', { name: 'Tạo đề mới', exact: true })).not.toBeInViewport();
      await page.mouse.wheel(0, -24);
      await expect(page.locator('.site-header')).not.toHaveClass(/is-hidden/);
      expect(await page.evaluate(() => scrollY)).toBeGreaterThan(64);
      if (width === 390) {
        await page.getByRole('button', { name: 'Mở menu điều hướng' }).click();
        await expect(page.getByRole('dialog', { name: 'Thanh điều hướng' })).toBeInViewport();
        await page.keyboard.press('Escape');
      }
      await page.getByLabel('Tiêu đề đề').fill('Đề kiểm tra cuộn');
      await page.getByRole('button', { name: 'Lưu nháp', exact: true }).click();
      await expect(page).toHaveURL(/\/exams\//);
      await expect(page.locator('.exam-head')).toBeVisible();
      await scrollDocument(page);
      await expect(page.locator('.exam-head')).not.toBeInViewport();
      await expect(page.getByRole('group', { name: 'Thao tác đề' })).not.toBeInViewport();
      await page.mouse.wheel(0, -24);
      await expect(page.locator('.site-header')).not.toHaveClass(/is-hidden/);
      expect(await page.evaluate(() => scrollY)).toBeGreaterThan(64);
      await expect.poll(() => page.locator('.site-header').evaluate(el => el.getBoundingClientRect().top)).toBe(0);
      await page.screenshot({ path: `../tmp/screenshots/exam-edit-${width}-${colorScheme}.png` });

      await page.goto(bankUrl);
      await expect(page.getByLabel('Nội dung câu hỏi')).toBeVisible();
      const header = page.locator('.site-header');
      const list = page.locator('.workspace-list');
      if (width === 1440) {
        await scrollDocument(page);
        await expect.poll(() => list.evaluate(el => el.getBoundingClientRect().top)).toBeLessThanOrEqual(17);
        await expect.poll(() => header.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(1);
        await page.screenshot({ path: `../tmp/screenshots/workspace-hidden-${colorScheme}.png` });
        await page.mouse.wheel(0, -24);
        await expect(header).not.toHaveClass(/is-hidden/);
        await expect.poll(async () => (await list.boundingBox())!.y - (await header.boundingBox())!.height).toBeGreaterThanOrEqual(15);
        await expect(page.getByRole('button', { name: 'Quản lý chương' })).toBeInViewport();
        expect(await list.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(585);
        await page.screenshot({ path: `../tmp/screenshots/workspace-shown-${colorScheme}.png` });
        const documentY = await page.evaluate(() => scrollY);
        await list.hover();
        await page.mouse.wheel(0, 300);
        await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(100);
        expect(await page.evaluate(() => scrollY)).toBe(documentY);
        await expect(header).not.toHaveClass(/is-hidden/);
      }
      await page.getByRole('button', { name: 'Mở nguồn gốc' }).click();
      const source = page.locator('.source-pane');
      await source.hover();
      const documentY = await page.evaluate(() => scrollY);
      await page.mouse.wheel(0, 400);
      await expect.poll(() => source.evaluate(el => el.scrollTop)).toBeGreaterThan(100);
      expect(await page.evaluate(() => scrollY)).toBe(documentY);
      await expect(header).not.toHaveClass(/is-hidden/);
      await page.screenshot({ path: `../tmp/screenshots/workspace-source-${width}-${colorScheme}.png` });
      await page.keyboard.press('Escape');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
  }
}
