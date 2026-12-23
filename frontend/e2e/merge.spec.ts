import { expect, test } from '@playwright/test';
import { registerTestOwner, resetDb } from './helpers';

test.beforeEach(async () => {
  await resetDb();
});

test('ghép file đáp án riêng có 2 chương trùng Câu 1 (ambiguous), chọn câu đích, apply và undo an toàn', async ({ page }) => {
  await registerTestOwner(page);
  const twoChapterQuestions = [
    'Chương 1: Khởi đầu',
    'Câu 1. Nội dung câu 1 chương 1?',
    'A. Đáp án A1',
    'B. Đáp án B1',
    '',
    'Chương 2: Tiếp theo',
    'Câu 1. Nội dung câu 1 chương 2?',
    'A. Đáp án A2',
    'B. Đáp án B2',
  ].join('\n');

  const answerKeyText = [
    'ĐÁP ÁN',
    '1. B',
  ].join('\n');

  await page.goto('/import');
  await expect(page.getByLabel('Chọn tệp tải lên')).toBeEnabled();

  // 1. Nhập tệp câu hỏi có 2 chương trùng "Câu 1"
  await page.getByLabel('Chọn tệp tải lên').setInputFiles({
    name: 'two_chapters.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(twoChapterQuestions, 'utf-8'),
  });
  await page.getByRole('button', { name: 'Tải lên và xử lý' }).click();
  await expect(page.getByText('Hoàn tất', { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('link', { name: 'Mở bộ câu hỏi' }).click();
  await expect(page).toHaveURL(/\/banks\//);
  const bankId = page.url().split('/banks/')[1];

  // 2. Nhập thêm tệp đáp án riêng vào cùng bộ câu hỏi
  await page.getByRole('tab', { name: 'Nhập & Ghép đáp án' }).click();
  await page.getByRole('tab', { name: 'Nhập thêm tệp' }).click();
  await page.getByLabel('Vai trò tài liệu').selectOption('answer_key');
  await page.getByLabel('Chọn tệp tải lên').setInputFiles({
    name: 'answers.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(answerKeyText, 'utf-8'),
  });
  await page.getByRole('button', { name: 'Tải lên và xử lý' }).click();

  await expect(page).toHaveURL(/\/imports\//);
  const answerJobId = page.url().split('/imports/')[1];
  await expect(page.getByText('Hoàn tất', { exact: true })).toBeVisible({ timeout: 30_000 });

  await page.getByRole('link', { name: 'Mở bộ câu hỏi' }).click();
  await expect(page).toHaveURL(new RegExp(`/banks/${bankId}$`));

  // 3. Mở tab Ghép đáp án, xem trước và thấy trạng thái ambiguous ("Cần chọn câu đích")
  await page.getByRole('tab', { name: 'Nhập & Ghép đáp án' }).click();
  await page.getByRole('tab', { name: 'Ghép đáp án', exact: true }).click();
  const answerImport = page.getByLabel('Tệp đáp án', { exact: true });
  await expect(answerImport).toBeVisible();
  await answerImport.selectOption(answerJobId);
  await page.getByRole('button', { name: 'Xem trước ghép đáp án' }).click();

  await expect(page.getByText('Cần chọn câu đích')).toBeVisible();

  const targetSelect = page.locator('select[id^="merge-target-"]').first();
  await expect(targetSelect).toBeVisible();
  const options = await targetSelect.locator('option').evaluateAll((els) =>
    els.map((el) => (el as HTMLOptionElement).value).filter(Boolean),
  );
  expect(options.length).toBe(2);
  const chosenQuestionId = options[0];
  await targetSelect.selectOption(chosenQuestionId);

  // 4. Áp dụng ghép
  await page.getByRole('button', { name: 'Áp dụng ghép' }).click();
  await expect(page.getByText(/Đã áp dụng ghép đáp án/)).toBeVisible();

  // Xác nhận câu đích đã nhận đáp án đúng qua API thật
  const afterMergeRes = await page.request.get(`/api/v1/banks/${bankId}/questions`);
  expect(afterMergeRes.ok()).toBe(true);
  const afterMergeData = await afterMergeRes.json();
  const mergedQuestion = afterMergeData.items.find((q: { id: string }) => q.id === chosenQuestionId);
  expect(mergedQuestion.correct_choice_id).not.toBeNull();

  // 5. Mở tab Hoàn tác ghép, xem trước diff và xác nhận undo
  await page.getByRole('tab', { name: 'Hoàn tác ghép' }).click();
  await page.getByRole('button', { name: 'Xem trước hoàn tác' }).click();
  await expect(page.getByText('Đáp án đúng')).toBeVisible();

  await page.getByRole('button', { name: 'Xác nhận hoàn tác' }).click();
  await expect(page.getByText(/Đã hoàn tác thành công/)).toBeVisible();

  // Xác nhận đáp án của câu đích đã phục hồi về null
  const afterUndoRes = await page.request.get(`/api/v1/banks/${bankId}/questions`);
  expect(afterUndoRes.ok()).toBe(true);
  const afterUndoData = await afterUndoRes.json();
  const restoredQuestion = afterUndoData.items.find((q: { id: string }) => q.id === chosenQuestionId);
  expect(restoredQuestion.correct_choice_id).toBeNull();
});
