import { expect, test } from '@playwright/test';
import { registerTestOwner, resetDb } from './helpers';

test.beforeEach(async () => resetDb());

test('public homepage remains available without API or auth responses', async ({ page }) => {
  await page.route('**/api/v1/**', route => route.abort());
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Tạo đề trắc nghiệm từ tài liệu của bạn' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Bắt đầu tạo đề' })).toBeVisible();
  await expect(page.getByText('Đã kết nối cơ sở dữ liệu.')).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Đến nội dung chính' })).toBeFocused();
  await expect(page.getByRole('link', { name: 'Đến nội dung chính' })).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('banner').getByRole('link', { name: 'TRIẾM NGẶC' })).toBeFocused();
});

test('guest CTA retains import through registration and login protects banks', async ({ page }) => {
  await page.goto('/banks');
  await expect(page).toHaveURL(/\/login\?returnTo=%2Fbanks$/);
  await page.goto('/');
  await page.getByRole('link', { name: 'Bắt đầu tạo đề' }).click();
  await expect(page).toHaveURL(/\/login\?returnTo=%2Fimport$/);
  await page.getByRole('link', { name: 'Chưa có tài khoản? Đăng ký' }).click();
  await page.getByLabel('Tên hiển thị').fill('Người thử trang chủ');
  await page.getByLabel('Email').fill(`home-${crypto.randomUUID()}@example.test`);
  await page.getByLabel('Mật khẩu').fill('e2e-password-123');
  await page.getByRole('button', { name: 'Đăng ký', exact: true }).click();
  await expect(page).toHaveURL(/\/import$/);
  await expect(page.getByRole('heading', { name: 'Nhập tài liệu', exact: true })).toBeVisible();
});

test('homepage adapts to both themes and account states at desktop, tablet and phone widths', async ({ page }) => {
  for (const signedIn of [false, true]) {
    if (signedIn) {
      await page.setViewportSize({ width: 1440, height: 960 });
      await registerTestOwner(page);
      await expect(page).toHaveURL(/\/banks$/);
    }
    for (const width of [1440, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 960 });
      for (const theme of ['light', 'dark']) {
        await page.goto('/');
        await page.evaluate(value => localStorage.setItem('triem-ngac-theme', value), theme);
        await page.reload();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        if (width < 1200) await page.getByRole('button', { name: 'Mở menu điều hướng' }).click();
        await expect(page.getByRole('link', { name: signedIn ? 'Kho câu hỏi' : 'Đăng nhập', exact: true }).filter({ visible: true })).toBeVisible();
        if (width < 1200) await page.keyboard.press('Escape');
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.getByRole('link', { name: 'Xem hướng dẫn nhập tài liệu', exact: true }).click();
        await expect(page.getByRole('heading', { name: 'Chuẩn bị tài liệu để nhập' })).toBeInViewport();
      }
    }
  }
  await page.goto('/');
  await page.getByRole('button', { name: /Chuyển sang giao diện/ }).click();
  const theme = await page.locator('html').getAttribute('data-theme');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme!);
  const favicon = await page.request.get('/favicon.svg');
  expect(favicon.ok()).toBe(true);
  expect(favicon.headers()['content-type']).toContain('image/svg+xml');
});
