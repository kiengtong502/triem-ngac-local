import { expect, test } from '@playwright/test';
import { registerTestOwner, resetDb } from './helpers';

test.beforeEach(async () => resetDb());

for (const colorScheme of ['light', 'dark'] as const) test(`logout network failure stays visible in mobile dialog and desktop, with retry (${colorScheme})`, async ({ page }) => {
  await page.emulateMedia({ colorScheme });
  await registerTestOwner(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const trigger = page.getByRole('button', { name: 'Mở menu điều hướng' });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Thanh điều hướng' });
  let releaseFailure: () => void = () => {};
  const pendingFailure = new Promise<void>(resolve => { releaseFailure = resolve; });
  await page.route('**/api/v1/auth/logout', async route => { await pendingFailure; await route.abort('failed'); });
  await dialog.getByRole('button', { name: 'Đăng xuất', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Đang đăng xuất…' })).toBeDisabled();
  releaseFailure();
  const alert = dialog.getByRole('alert');
  await expect(alert).toHaveText('Không thể kết nối máy chủ. Vui lòng thử lại.');
  await expect(page.getByRole('alert')).toHaveCount(1);
  await expect(alert).toBeInViewport();
  expect(await alert.evaluate(el => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  })).toBe(true);
  await expect(dialog.getByRole('button', { name: 'Đăng xuất', exact: true })).toBeEnabled();
  await page.screenshot({ path: `../tmp/screenshots/logout-failure-mobile-${colorScheme}.png` });
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(dialog.getByRole('alert')).toHaveCount(1);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(dialog).toHaveCount(0);
  const desktopAlert = page.getByRole('banner').getByRole('alert');
  await expect(desktopAlert).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(1);
  await page.screenshot({ path: `../tmp/screenshots/logout-failure-desktop-${colorScheme}.png` });
  await page.unroute('**/api/v1/auth/logout');
  await page.getByRole('button', { name: 'Đăng xuất', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Đăng nhập', exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('long document scroll hides down, reveals on a short upward movement and navigates', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const header = page.locator('.site-header');
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(1800);
  await page.mouse.move(1000, 700);
  await page.mouse.wheel(0, 700);
  await expect(header).toHaveClass(/is-hidden/);
  await page.mouse.wheel(0, -24);
  await expect(header).not.toHaveClass(/is-hidden/);
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(64);
  await header.getByRole('link', { name: 'Nhập tài liệu' }).click();
  await expect(page).toHaveURL(/\/login\?returnTo=%2Fimport$/);
  await expect(header).not.toHaveClass(/is-hidden/);
  await expect(page.getByRole('contentinfo')).toHaveCount(0);
});

test('keyboard focus reveals hidden header without returning to the top', async ({ page }) => {
  await page.goto('/');
  await page.mouse.move(1000, 700);
  await page.mouse.wheel(0, 700);
  const header = page.locator('.site-header');
  await expect(header).toHaveClass(/is-hidden/);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Đến nội dung chính' })).toBeFocused();
  await page.keyboard.press('Tab');
  const brand = header.getByRole('link', { name: 'TRIẾM NGẶC' });
  await expect(brand).toBeFocused();
  await expect(header).not.toHaveClass(/is-hidden/);
  await expect(brand).toBeInViewport();
  expect(await brand.evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(0);
  await page.mouse.wheel(0, 100);
  await expect(header).not.toHaveClass(/is-hidden/);
});

test('mobile modal locks visibility, contains focus, closes on Escape and route change', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const header = page.locator('.site-header');
  const trigger = page.getByRole('button', { name: 'Mở menu điều hướng' });
  await trigger.click();
  const menu = page.getByRole('dialog', { name: 'Thanh điều hướng' });
  await expect(menu).toBeVisible();
  await expect(header).toHaveCSS('transition-property', 'none');
  await page.screenshot({ path: '../tmp/screenshots/header-mobile-reduced-motion.png' });
  await expect(page.getByRole('main')).toHaveAttribute('inert', '');
  await menu.getByRole('button', { name: /Chuyển sang giao diện/ }).focus();
  await page.keyboard.press('Tab');
  await expect(menu.getByRole('link', { name: 'TRIẾM NGẶC' })).toBeFocused();
  await page.mouse.wheel(0, 500);
  await expect(header).not.toHaveClass(/is-hidden/);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await menu.getByRole('link', { name: 'Nhập tài liệu' }).click();
  await expect(page).toHaveURL(/\/login\?returnTo=%2Fimport$/);
  await expect(menu).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('long imported fixture keeps chapter/source scrolling local and editor tools reachable', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await registerTestOwner(page);
  await page.goto('/import');
  const content = Array.from({ length: 65 }, (_, i) => `Câu ${i + 1}. Câu hỏi kiểm thử ${i + 1}: kiểm tra tài liệu và đối chiếu nguồn?\nA. Đọc tài liệu\nB. Bỏ qua\nĐáp án: A\nGiải thích: Đọc và đối chiếu nội dung gốc.\n`).join('\n');
  await page.getByLabel('Chọn tệp tải lên').setInputFiles({ name: 'long-header-fixture.txt', mimeType: 'text/plain', buffer: Buffer.from(`Chương 1: Kiểm thử cuộn\n\n${content}`) });
  await page.getByRole('button', { name: 'Tải lên và xử lý' }).click();
  await expect(page.getByText('Hoàn tất', { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('link', { name: 'Mở bộ câu hỏi' }).click();
  await expect(page.getByLabel('Nội dung câu hỏi')).toBeVisible();
  const header = page.locator('.site-header');
  const list = page.locator('.workspace-list');
  // Loading an editor may focus its textarea and scroll the document first.
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(header).not.toHaveClass(/is-hidden/);
  await page.mouse.move(800, 500);
  await list.hover();
  // Locator hover brings this tall pane into view by scrolling the document.
  await page.evaluate(() => window.scrollBy(0, -24));
  await expect(header).not.toHaveClass(/is-hidden/);
  const documentY = await page.evaluate(() => scrollY);
  await page.mouse.wheel(0, 400);
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(100);
  expect(await page.evaluate(() => scrollY)).toBe(documentY);
  await expect(header).not.toHaveClass(/is-hidden/);
  expect(await list.evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(await header.evaluate(el => el.getBoundingClientRect().bottom));
  await page.getByRole('button', { name: 'Mở nguồn gốc' }).click();
  const source = page.locator('.source-pane');
  await expect(source).toHaveClass(/open/);
  await source.hover();
  await page.mouse.wheel(0, 600);
  await expect.poll(() => source.evaluate(el => el.scrollTop)).toBeGreaterThan(100);
  await expect(header).not.toHaveClass(/is-hidden/);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Mở nguồn gốc' })).toBeFocused();
  await page.getByLabel('Nội dung câu hỏi').fill('Nội dung đã đối chiếu và sửa');
  await page.getByRole('button', { name: 'Lưu nháp' }).click();
  await expect(page.getByText('Đã lưu', { exact: true })).toBeVisible();
  await expect(page.getByRole('contentinfo')).toHaveCount(0);
});
