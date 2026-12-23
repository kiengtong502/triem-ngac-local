import { expect, test } from '@playwright/test';
import { registerTestOwner, resetDb } from './helpers';

test.beforeEach(async () => resetDb());

test('exam owner sees attempt analytics, filters own attempt, and another account cannot access it', async ({ page, browser }) => {
  await registerTestOwner(page);
  await page.goto('/banks');
  await expect(page.getByLabel('Tên bộ câu hỏi mới')).toBeEnabled();

  await page.getByLabel('Tên bộ câu hỏi mới').fill('Kho E2E thống kê');
  await page.getByRole('button', { name: 'Tạo bộ câu hỏi' }).click();
  await page.getByRole('link', { name: 'Kho E2E thống kê' }).click();
  await page.getByRole('button', { name: 'Quản lý chương' }).click();
  await page.getByLabel('Thêm chương mới').fill('Chương thống kê');
  await page.getByRole('button', { name: 'Thêm chương' }).click();
  await page.getByRole('button', { name: /Chương thống kê/ }).click();
  await page.getByRole('button', { name: 'Thêm câu hỏi mới' }).click();
  await page.getByLabel('Nội dung câu hỏi').fill('Thủ đô Việt Nam là gì?');
  await page.getByLabel('Nội dung lựa chọn 1').fill('Hà Nội');
  await page.getByLabel('Nội dung lựa chọn 2').fill('Huế');
  await page.getByLabel('Đáp án đúng lựa chọn 1').check();
  await page.getByRole('button', { name: 'Lưu nháp' }).click();
  await expect(page.getByText('Đã lưu', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Tạo đề / Danh sách đề' }).click();
  await page.getByRole('button', { name: 'Tạo đề mới' }).click();
  await page.getByLabel('Tiêu đề đề').fill('Đề thống kê E2E');
  await page.getByLabel('Quyền truy cập', { exact: true }).selectOption('name_required');
  await page.getByRole('button', { name: 'Lưu nháp' }).click();
  await page.getByRole('button', { name: 'Công bố đề' }).click();
  await expect(page.getByText(/Đã công bố đề thành công/)).toBeVisible();
  await page.getByRole('tab', { name: 'Chia sẻ link' }).click();
  await page.getByRole('button', { name: 'Tạo link chia sẻ' }).click();
  const shareUrl = await page.getByLabel('Link chia sẻ').inputValue();
  const examUrl = page.url();
  const analyticsUrl = `${examUrl}/analytics`;

  // The owner completes one attempt; the share-link guest completes another.
  await page.getByRole('button', { name: 'Bắt đầu / Tiếp tục làm bài' }).click();
  await page.getByRole('radio', { name: /^[A-Z]\.\s*Hà Nội$/ }).check();
  await page.getByRole('button', { name: 'Nộp bài' }).click();
  await expect(page).toHaveURL(/\/result$/);

  const guest = await browser.newContext();
  const guestPage = await guest.newPage();
  await guestPage.goto(shareUrl);
  await guestPage.getByLabel('Tên người làm').fill('Lan');
  await guestPage.getByRole('button', { name: 'Bắt đầu làm bài' }).click();
  await guestPage.getByRole('radio', { name: /^[A-Z]\.\s*Hà Nội$/ }).check();
  await guestPage.getByRole('button', { name: 'Nộp bài' }).click();
  await expect(guestPage).toHaveURL(/\/result$/);
  await guest.close();

  await page.goto(analyticsUrl);
  await expect(page.getByRole('heading', { name: 'Thống kê đề' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Thống kê theo chương' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Thống kê theo câu' })).toBeVisible();
  await expect(page.getByText('Hoàn thành: 2')).toBeVisible();
  await expect(page.getByRole('cell', { name: /Lan/ })).toBeVisible();
  await expect(page.getByRole('cell', { name: /Chủ đề/ })).toBeVisible();
  const questionRow = page.getByRole('row').filter({ hasText: 'Thủ đô Việt Nam là gì' });
  await expect(questionRow.locator('td').nth(2)).toHaveText('2');
  await expect(questionRow.locator('td').last()).toContainText(/Hà Nội.*2/);
  const chapterRow = page.getByRole('row').filter({ hasText: 'Chương thống kê' });
  await expect(chapterRow.locator('td').nth(1)).toHaveText('2');

  await page.getByRole('checkbox', { name: 'Bao gồm lượt tự làm của chủ đề' }).uncheck();
  await expect(page.getByText('Hoàn thành: 1')).toBeVisible();
  await expect(page.getByRole('cell', { name: /Lan/ })).toBeVisible();
  await expect(page.getByRole('cell', { name: /Chủ đề/ })).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.analytics-scroll').first()).toBeVisible();
  await expect(page.locator('body')).toHaveJSProperty('scrollWidth', await page.locator('body').evaluate(el => el.clientWidth));

  const accountB = await browser.newContext();
  const bPage = await accountB.newPage();
  await bPage.goto('/register');
  await bPage.getByLabel('Tên hiển thị').fill('Tài khoản B');
  await bPage.getByLabel('Email').fill(`e2e-b-${crypto.randomUUID()}@example.test`);
  await bPage.getByLabel('Mật khẩu').fill('e2e-password-123');
  await bPage.getByRole('button', { name: 'Đăng ký' }).click();
  await expect(bPage.getByRole('navigation', { name: 'Tài khoản' })).toContainText('Tài khoản B');
  const examId = new URL(examUrl).pathname.split('/').at(-1);
  const denied = bPage.waitForResponse(response => response.url().endsWith(`/api/v1/exams/${examId}/analytics?include_creator=true`) && response.status() === 404);
  await bPage.goto(analyticsUrl);
  await denied;
  await expect(bPage.getByRole('alert')).toBeVisible();
  await expect(bPage.getByText('Thống kê theo câu')).toHaveCount(0);
  await accountB.close();
});
