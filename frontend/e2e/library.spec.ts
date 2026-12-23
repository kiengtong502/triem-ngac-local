import path from 'node:path';
import { expect, test } from '@playwright/test';
import { getStackInfo, registerTestOwner, resetDb } from './helpers';

test.beforeEach(async () => {
  await resetDb();
});

test('tạo câu thủ công, gộp/tách câu, kiểm tra desktop/mobile và điều hướng bàn phím', async ({ page }) => {
  await registerTestOwner(page);
  const { fixturesDir } = await getStackInfo();
  const pdfPath = path.join(fixturesDir, 'mixed.pdf');

  await page.goto('/import');
  await expect(page.getByLabel('Chọn tệp tải lên')).toBeEnabled();

  await page.getByLabel('Chọn tệp tải lên').setInputFiles(pdfPath);
  await page.getByRole('button', { name: 'Tải lên và xử lý' }).click();
  await expect(page.getByText('Hoàn tất', { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('link', { name: 'Mở bộ câu hỏi' }).click();
  await expect(page).toHaveURL(/\/banks\//);

  // Tạo câu hỏi thủ công
  await page.getByRole('button', { name: 'Thêm câu hỏi mới' }).click();
  await expect(page.getByLabel('Nội dung câu hỏi')).toHaveValue('Câu hỏi mới');

  await page.getByLabel('Nội dung câu hỏi').fill('Câu thủ công để kiểm thử tách');
  await page.getByRole('button', { name: 'Lưu nháp' }).click();
  await expect(page.getByText('Đã lưu', { exact: true })).toBeVisible();

  // Gộp / tách câu hỏi (tách 1 câu thành 2 câu)
  await page.getByRole('button', { name: 'Gộp / tách câu hỏi' }).click();
  await expect(page.getByRole('heading', { name: 'Gộp / tách câu hỏi' })).toBeVisible();

  await page.getByRole('button', { name: 'Thêm câu tách mới' }).click();
  const stemTextareas = page.locator('textarea[id^="restructure-stem-"]');
  await expect(stemTextareas).toHaveCount(2);
  await stemTextareas.nth(0).fill('Câu sau khi tách phần 1');
  await stemTextareas.nth(1).fill('Câu sau khi tách phần 2');

  await page.getByRole('button', { name: 'Xác nhận gộp / tách' }).click();
  await expect(page.getByRole('heading', { name: 'Gộp / tách câu hỏi' })).toBeHidden();
  await expect(page.getByRole('button', { name: /Câu sau khi tách phần 1/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Câu sau khi tách phần 2/ })).toBeVisible();

  // Kiểm tra focus bàn phím trên thanh tab và ô tên bộ
  const bankTitleInput = page.getByRole('textbox', { name: 'Tên bộ câu hỏi' });
  await bankTitleInput.focus();
  await expect(bankTitleInput).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Lưu tên bộ' })).toBeFocused();

  // Kiểm tra bố cục mobile: ngăn nguồn mở riêng khi bấm nút
  await page.setViewportSize({ width: 375, height: 844 });
  await page.getByRole('button', { name: 'Chuyển sang giao diện tối' }).first().click();
  const menuTrigger = page.getByRole('button', { name: 'Mở menu điều hướng' });
  await menuTrigger.click();
  const menu = page.getByRole('dialog', { name: 'Thanh điều hướng' });
  await expect(menu).toHaveAttribute('aria-modal', 'true');
  const menuFirst = menu.getByRole('link', { name: 'Triếm Ngặc' });
  const menuLast = menu.getByRole('button', { name: 'Chuyển sang giao diện sáng' });
  await menuLast.focus();
  await page.keyboard.press('Tab');
  await expect(menuFirst).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(menuLast).toBeFocused();
  await menuLast.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(menu.getByRole('button', { name: 'Chuyển sang giao diện tối' })).toBeVisible();
  expect(await page.locator('.app-main').evaluate(el => el.hasAttribute('inert'))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(menuTrigger).toBeFocused();
  await expect(page.getByRole('button', { name: 'Chuyển sang giao diện tối' }).first()).toBeVisible();
  const openSourceBtn = page.getByRole('button', { name: 'Mở nguồn gốc' });
  await expect(openSourceBtn).toBeVisible();
  const sourcePane = page.locator('.source-pane');
  await expect(sourcePane).not.toHaveClass(/\bopen\b/);

  await openSourceBtn.click();
  await expect(sourcePane).toHaveClass(/\bopen\b/);
  const sourceDialog = page.getByRole('dialog', { name: 'Đối chiếu nguồn gốc' });
  await expect(sourceDialog).toHaveAttribute('aria-modal', 'true');
  await expect(sourceDialog.getByRole('combobox', { name: 'Tệp nguồn' })).toBeFocused();
  expect(await page.locator('.workspace-topbar').evaluate(el => el.hasAttribute('inert'))).toBe(true);
  const sourceFirst = sourceDialog.getByRole('button', { name: 'Đóng nguồn gốc' });
  const sourceLast = sourceDialog.getByRole('button', { name: 'Trang sau' });
  await sourceLast.focus();
  await page.keyboard.press('Tab');
  await expect(sourceFirst).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(sourceLast).toBeFocused();
  await sourcePane.getByRole('button', { name: 'Đóng nguồn gốc' }).click();
  await expect(sourcePane).not.toHaveClass(/\bopen\b/);
  await expect(openSourceBtn).toBeFocused();
});
