import { expect, test } from '@playwright/test';
import { interruptJob, registerTestOwner, resetDb, restartBackend, startWorker, stopWorker } from './helpers';

test.beforeEach(async () => {
  await resetDb();
});

test('lỗi xung đột revision (409) giữ nguyên draft đang sửa và không hiển thị Đã lưu', async ({ page }) => {
  await registerTestOwner(page);
  const sampleText = 'Câu 1. Câu hỏi kiểm thử xung đột?\nA. Một\nB. Hai\n';

  await page.goto('/import');
  await expect(page.getByLabel('Chọn tệp tải lên')).toBeEnabled();

  await page.getByLabel('Chọn tệp tải lên').setInputFiles({
    name: 'conflict.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(sampleText, 'utf-8'),
  });
  await page.getByRole('button', { name: 'Tải lên và xử lý' }).click();
  await expect(page.getByText('Hoàn tất', { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('link', { name: 'Mở bộ câu hỏi' }).click();
  await expect(page).toHaveURL(/\/banks\//);
  const bankId = page.url().split('/banks/')[1];

  // Lấy thông tin câu hỏi hiện tại rồi cập nhật trực tiếp qua API để tăng revision (gây stale revision 409)
  const listRes = await page.request.get(`/api/v1/banks/${bankId}/questions`);
  const listData = await listRes.json();
  const question = listData.items[0];
  const updateRes = await page.request.put(`/api/v1/questions/${question.id}`, {
    data: {
      revision: question.revision,
      question: {
        ...question,
        explanation: [{ text: 'Cập nhật từ phiên khác', bold: false, italic: false, underline: false }],
      },
    },
  });
  expect(updateRes.status()).toBe(200);

  // Trên UI vẫn đang giữ revision cũ -> người dùng sửa nháp và bấm Lưu nháp -> API trả 409
  const draftStem = 'Nội dung nháp chưa lưu phải được giữ nguyên';
  await page.getByLabel('Nội dung câu hỏi').fill(draftStem);
  await page.getByRole('button', { name: 'Lưu nháp' }).click();

  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByText('Đã lưu', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Nội dung câu hỏi')).toHaveValue(draftStem);
});

test('độ bền sau khi khởi động lại API + Worker và khôi phục job bị ngắt (interrupted)', async ({ page }) => {
  await registerTestOwner(page);
  const sampleText = [
    'Chương 1: Bền vững',
    'Câu 1. Câu hỏi kiểm thử độ bền?',
    'A. Phương án A',
    'B. Phương án B',
  ].join('\n');

  await page.goto('/import');
  await expect(page.getByLabel('Chọn tệp tải lên')).toBeEnabled();

  await page.getByLabel('Chọn tệp tải lên').setInputFiles({
    name: 'durable.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(sampleText, 'utf-8'),
  });
  await page.getByRole('button', { name: 'Tải lên và xử lý' }).click();
  await expect(page.getByText('Hoàn tất', { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('link', { name: 'Mở bộ câu hỏi' }).click();
  const bankId = page.url().split('/banks/')[1];

  await page.getByRole('textbox', { name: 'Tên bộ câu hỏi' }).fill('Bộ bền vững sau restart');
  await page.getByRole('button', { name: 'Lưu tên bộ' }).click();
  await expect(page.getByText('Đã lưu tên bộ')).toBeVisible();

  // Khởi động lại toàn bộ API và Worker thật
  await restartBackend();

  await page.reload();
  await expect(page.getByRole('button', { name: 'Lưu tên bộ' })).toBeEnabled();
  await expect(page.getByRole('textbox', { name: 'Tên bộ câu hỏi' })).toHaveValue('Bộ bền vững sau restart');
  await expect(page.getByRole('button', { name: /Câu hỏi kiểm thử độ bền/ })).toBeVisible();

  // Kiểm chứng job bị ngắt (interrupted) vẫn giữ nguồn gốc và cho phép thử lại hoàn tất
  await stopWorker();
  try {
    await page.goto('/import');
    await page.getByLabel('Chọn tệp tải lên').setInputFiles({
      name: 'interrupted.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Câu 1. Câu hỏi khôi phục?\nA. Một\nB. Hai\n', 'utf-8'),
    });
    await page.getByRole('button', { name: 'Tải lên và xử lý' }).click();
    await expect(page).toHaveURL(/\/imports\//);
    const interruptedJobId = page.url().split('/imports/')[1];

    await interruptJob(interruptedJobId);
    await page.reload();
    await expect(page.getByText('Bị gián đoạn')).toBeVisible();

    await startWorker();
    await page.getByRole('button', { name: 'Thử lại nhập' }).click();
    await expect(page.getByText('Hoàn tất', { exact: true })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('link', { name: 'Mở bộ câu hỏi' }).click();
    await expect(page.getByRole('button', { name: /Câu hỏi khôi phục/ })).toBeVisible();
  } finally {
    await startWorker();
  }
});
