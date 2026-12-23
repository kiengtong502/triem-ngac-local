import { expect, test } from '@playwright/test';
import { registerTestOwner, resetDb } from './helpers';

test.beforeEach(async () => resetDb());

test('polish 9 points: shell width, BrandMark center, header alignment, rail/bottom nav, accordion, sort #317, ExamBuilder 2-col alignment', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await registerTestOwner(page);

  // Create two banks with distinct timestamps & names to verify Sort #317
  const firstRes = await page.request.post('/api/v1/banks', { data: { title: 'Anpha Bank' } });
  expect(firstRes.ok()).toBeTruthy();
  const firstBank = await firstRes.json();
  await page.waitForTimeout(50);
  const secondRes = await page.request.post('/api/v1/banks', { data: { title: 'Zeta Bank' } });
  expect(secondRes.ok()).toBeTruthy();

  await page.goto('/banks');
  await expect(page.getByRole('link', { name: 'Anpha Bank' })).toBeVisible();

  // 1 & 4. Expanded shell width & Context Header alignment with .page (<= 1px)
  const shellMetrics = await page.evaluate(() => {
    const header = document.getElementById('context-header')!.getBoundingClientRect();
    const crumbs = document.querySelector('#context-header .crumbs')!.getBoundingClientRect();
    const tools = document.querySelector('#context-header .header-tools')!.getBoundingClientRect();
    const pageEl = document.querySelector('main.page')!.getBoundingClientRect();
    const pageInner = document.querySelector('main.page > section')!.getBoundingClientRect();
    return {
      pageWidth: pageEl.width,
      leftDiff: Math.abs(crumbs.left - pageInner.left),
      rightDiff: Math.abs(tools.right - pageInner.right),
      headerWidth: header.width,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  expect(shellMetrics.pageWidth).toBeGreaterThan(1170);
  expect(shellMetrics.leftDiff).toBeLessThanOrEqual(1);
  expect(shellMetrics.rightDiff).toBeLessThanOrEqual(1);
  expect(shellMetrics.overflow).toBeLessThanOrEqual(0);

  // 2. BrandMark in Rail #040 centered on 50px axis in both open & collapsed states (<= 0.5px)
  const checkRailBrandCenter = async () => {
    const delta = await page.evaluate(() => {
      const mark = document.querySelector('aside.rail .rail-brand svg.brand-mark')!.getBoundingClientRect();
      const slot = document.querySelector('aside.rail .rail-links .rail-icon-slot')!.getBoundingClientRect();
      return Math.abs(mark.left + mark.width / 2 - (slot.left + slot.width / 2));
    });
    expect(delta).toBeLessThanOrEqual(0.5);
  };
  await checkRailBrandCenter();
  await page.getByRole('button', { name: 'Thu thanh điều hướng' }).click();
  await page.waitForTimeout(300);
  await checkRailBrandCenter();
  await page.getByRole('button', { name: 'Mở thanh điều hướng' }).click();
  await page.waitForTimeout(300);

  // 5. Rail #040: Create button hover/expanded rounded box & Trang chủ highlight transition
  const createRailBtn = page.locator('aside.rail').getByRole('button', { name: 'Tạo đề' });
  await createRailBtn.click();
  await expect(createRailBtn).toHaveAttribute('aria-expanded', 'true');
  expect(await createRailBtn.evaluate((el) => getComputedStyle(el).borderRadius)).toBe('14px');
  await page.keyboard.press('Escape');

  await page.locator('aside.rail').getByRole('navigation', { name: 'Không gian quản lý' }).getByRole('link', { name: 'Trang chủ', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.waitForTimeout(300);
  const homeHighlightY = await page.evaluate(() => {
    const hl = document.querySelector('aside.rail .rail-highlight')!;
    return getComputedStyle(hl).transform;
  });
  expect(homeHighlightY).toContain('0');
  await expect(page.locator('footer svg.brand-mark')).toBeVisible();

  // 8. Sort #317 Mới nhất <-> Cũ nhất & Tên A–Z <-> Tên Z–A
  await page.goto('/banks');
  await expect(page.getByText(/chưa có ngày tạo/i)).toHaveCount(0);
  const createdSortBtn = page.getByRole('button', { name: 'Mới nhất' });
  await createdSortBtn.click();
  await expect(createdSortBtn).toHaveAttribute('data-sort-dir', 'desc');
  const newestOrder = await page.locator('#bank-collection .bank-name').allTextContents();
  expect(newestOrder).toEqual(['Zeta Bank', 'Anpha Bank']);

  await createdSortBtn.click();
  await expect(page.getByRole('button', { name: 'Cũ nhất' })).toHaveAttribute('data-sort-dir', 'asc');
  const oldestOrder = await page.locator('#bank-collection .bank-name').allTextContents();
  expect(oldestOrder).toEqual(['Anpha Bank', 'Zeta Bank']);

  const nameSortBtn = page.getByRole('button', { name: 'Tên A–Z' });
  await nameSortBtn.click();
  const azOrder = await page.locator('#bank-collection .bank-name').allTextContents();
  expect(azOrder).toEqual(['Anpha Bank', 'Zeta Bank']);
  await nameSortBtn.click();
  await expect(page.getByRole('button', { name: 'Tên Z–A' })).toHaveAttribute('data-sort-dir', 'desc');
  const zaOrder = await page.locator('#bank-collection .bank-name').allTextContents();
  expect(zaOrder).toEqual(['Zeta Bank', 'Anpha Bank']);

  // 7 & 9. ExamBuilder Drawer: smooth accordion + 2-column top alignment (<= 1px)
  await page.goto(`/banks/${firstBank.id}/exams`);
  await page.getByRole('button', { name: 'Tạo đề mới' }).click();
  const drawer = page.getByRole('dialog', { name: 'Tạo đề mới' });
  const advBtn = drawer.getByRole('button', { name: 'Tùy chỉnh nâng cao' });
  await expect(advBtn).toHaveAttribute('aria-expanded', 'false');
  await advBtn.click();
  await expect(advBtn).toHaveAttribute('aria-expanded', 'true');
  await page.waitForTimeout(250);

  const pairs: Array<[string, string]> = [
    ['Phạm vi đề', 'Cách bốc câu'],
    ['Chế độ làm bài', 'Quyền truy cập'],
    ['Giới hạn số lượt', 'Thời lượng (phút)'],
  ];
  for (const [leftLabel, rightLabel] of pairs) {
    const leftField = drawer.getByLabel(leftLabel).locator('..');
    const rightField = drawer.getByLabel(rightLabel).locator('..');
    const leftBox = (await leftField.boundingBox())!;
    const rightBox = (await rightField.boundingBox())!;
    expect(Math.abs(leftBox.y - rightBox.y)).toBeLessThanOrEqual(1);
  }
  await page.keyboard.press('Escape');

  // 7. ImportForm smooth accordion
  await page.goto('/import');
  const limitsBtn = page.getByRole('button', { name: 'Giới hạn và định dạng hỗ trợ' });
  await expect(limitsBtn).toHaveAttribute('aria-expanded', 'false');
  await limitsBtn.click();
  await expect(limitsBtn).toHaveAttribute('aria-expanded', 'true');

  // Responsive overflow checks: 1440 / 768 / 390 + mobile bottom bar #041
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/banks');
    await expect(page.getByRole('link', { name: 'Anpha Bank' })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  }

  // Mobile #041 bottom nav active & aria-expanded states
  const bottomNav = page.locator('nav.bottom-nav');
  await expect(bottomNav).toBeVisible();
  const bottomCreate = bottomNav.getByRole('button', { name: 'Tạo đề' });
  await bottomCreate.click();
  await expect(bottomCreate).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await bottomNav.getByRole('link', { name: 'Trang chủ' }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.waitForTimeout(300);
  const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(mobileOverflow).toBeLessThanOrEqual(0);
});
