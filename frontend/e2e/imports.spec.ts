import path from 'node:path';
import { expect, test } from '@playwright/test';
import { getStackInfo, registerTestOwner, resetDb } from './helpers';

test.beforeEach(async () => {
  await resetDb();
});

test('nhập PDF mẫu tự tạo, sửa tên bộ + đáp án + giải thích, lưu và giữ nguyên sau reload', async ({ page }) => {
  await registerTestOwner(page);
  const { fixturesDir } = await getStackInfo();
  const pdfPath = path.join(fixturesDir, 'mixed.pdf');

  await page.goto('/import');
  await expect(page.getByLabel('Chọn tệp tải lên')).toBeEnabled();

  await page.getByLabel('Chọn tệp tải lên').setInputFiles(pdfPath);
  await page.getByRole('button', { name: 'Tải lên và xử lý' }).click();

  await expect(page).toHaveURL(/\/imports\//);
  await expect(page.getByText('Hoàn tất', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/Đã nhập: \d+ câu/)).toBeVisible();

  await page.getByRole('link', { name: 'Mở bộ câu hỏi' }).click();
  await expect(page).toHaveURL(/\/banks\//);

  const bankTitleInput = page.getByRole('textbox', { name: 'Tên bộ câu hỏi' });
  await expect(bankTitleInput).toBeVisible();
  await bankTitleInput.fill('Bộ câu hỏi đã sửa');
  await page.getByRole('button', { name: 'Lưu tên bộ' }).click();
  await expect(page.getByText('Đã lưu tên bộ')).toBeVisible();

  // Sửa đáp án và lời giải của câu hỏi đầu tiên
  const radioChoice2 = page.getByRole('radio', { name: 'Đáp án đúng lựa chọn 2' });
  await radioChoice2.check();

  const explanationBox = page.getByLabel('Lời giải');
  await explanationBox.fill('Lời giải đã được biên tập trong kiểm thử E2E.');

  await page.getByRole('button', { name: 'Lưu nháp' }).click();
  await expect(page.getByText('Đã lưu', { exact: true })).toBeVisible();

  // Reload trang và kiểm chứng toàn bộ thay đổi còn nguyên trong PostgreSQL
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Tên bộ câu hỏi' })).toHaveValue('Bộ câu hỏi đã sửa');
  await expect(page.getByRole('radio', { name: 'Đáp án đúng lựa chọn 2' })).toBeChecked();
  await expect(page.getByLabel('Lời giải')).toHaveValue('Lời giải đã được biên tập trong kiểm thử E2E.');

  // SourcePanel hiển thị ảnh trang PDF thật
  await page.getByRole('button', { name: 'Mở nguồn gốc' }).click();
  const sourceRegion = page.getByRole('complementary', { name: 'Đối chiếu nguồn gốc' });
  const pageImg = sourceRegion.locator('img.source-page-img');
  await expect(pageImg).toBeVisible();
  await expect
    .poll(async () => pageImg.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0))
    .toBe(true);

  await page.getByRole('dialog', { name: 'Đối chiếu nguồn gốc' }).getByRole('button', { name: 'Đóng nguồn gốc' }).click();

  // CleanPreview hiển thị đề bài + lựa chọn nhưng không lộ lời giải/đáp án
  const cleanPreview = page.getByRole('region', { name: 'Bản xem sạch câu hỏi' });
  await expect(cleanPreview).toBeVisible();
  await expect(cleanPreview).not.toContainText('Lời giải đã được biên tập trong kiểm thử E2E.');
});
