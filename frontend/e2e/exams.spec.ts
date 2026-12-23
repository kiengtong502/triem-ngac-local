import { expect, test } from '@playwright/test';
import { registerTestOwner, resetDb } from './helpers';

test.beforeEach(async () => {
  await resetDb();
});

test('tạo đề chứa câu thiếu đáp án -> bị chặn công bố -> mở câu sửa đáp án -> quay lại công bố v1', async ({
  page,
}) => {
  await registerTestOwner(page);
  await page.goto('/banks');
  await expect(page.getByLabel('Tên bộ câu hỏi mới')).toBeEnabled();

  // Tạo bộ câu hỏi mới
  await page.getByLabel('Tên bộ câu hỏi mới').fill('Kho E2E Kiểm tra công bố');
  await page.getByRole('button', { name: 'Tạo bộ câu hỏi' }).click();
  await page.getByRole('link', { name: 'Kho E2E Kiểm tra công bố' }).click();
  await expect(page).toHaveURL(/\/banks\//);
  await expect(page.getByLabel('Tên bộ câu hỏi')).toHaveValue('Kho E2E Kiểm tra công bố');

  // Tạo chương đầu tiên rồi thêm 1 câu hỏi thủ công (mặc định chưa có đáp án đúng)
  await page.getByRole('button', { name: 'Quản lý chương' }).click();
  await page.getByLabel('Thêm chương mới').fill('Chương 1');
  await page.getByRole('button', { name: 'Thêm chương' }).click();
  await expect(page.getByRole('button', { name: /Chương 1/ })).toBeVisible();

  await page.getByRole('button', { name: 'Thêm câu hỏi mới' }).click();
  await expect(page.getByLabel('Nội dung câu hỏi')).toHaveValue('Câu hỏi mới');
  await page.getByLabel('Nội dung câu hỏi').fill('Thủ đô của Việt Nam là gì?');
  await page.getByLabel('Nội dung lựa chọn 1').fill('Hà Nội');
  await page.getByLabel('Nội dung lựa chọn 2').fill('Đà Nẵng');
  await page.getByRole('button', { name: 'Lưu nháp' }).click();
  await expect(page.getByText('Đã lưu', { exact: true })).toBeVisible();

  // Mở danh sách đề và tạo đề nháp
  await page.getByRole('link', { name: 'Tạo đề / Danh sách đề' }).click();
  await expect(page).toHaveURL(/\/banks\/.+\/exams$/);

  await page.getByRole('button', { name: 'Tạo đề mới' }).click();
  await page.getByLabel('Tiêu đề đề').fill('Đề Địa lý cơ bản');
  await page.getByRole('button', { name: 'Lưu nháp' }).click();
  await expect(page).toHaveURL(/\/exams\//);
  const examUrl = page.url();
  await expect(page.getByText('Bản nháp')).toBeVisible();

  // Bấm Công bố đề -> bị chặn với danh sách lỗi và nút Mở câu để sửa
  await page.getByRole('button', { name: 'Công bố đề' }).click();
  await expect(page.getByRole('alert')).toContainText('Đề còn lỗi cần sửa trước khi công bố');
  const fixLink = page.getByRole('link', { name: 'Mở câu để sửa' }).first();
  await expect(fixLink).toBeVisible();

  // Nhảy thẳng về câu hỏi cần sửa
  await fixLink.click();
  await expect(page).toHaveURL(/\/banks\/.+\?questionId=/);
  await expect(page.getByLabel('Nội dung câu hỏi')).toHaveValue('Thủ đô của Việt Nam là gì?');

  // Bổ sung đáp án đúng (Hà Nội) và lưu
  await page.getByLabel('Đáp án đúng lựa chọn 1').check();
  await page.getByRole('button', { name: 'Lưu nháp' }).click();
  await expect(page.getByText('Đã lưu', { exact: true })).toBeVisible();

  // Quay lại trang đề và công bố thành công v1
  await page.goto(examUrl);
  await page.getByRole('button', { name: 'Công bố đề' }).click();
  await expect(page.getByText('Đã công bố v1')).toBeVisible();
});
