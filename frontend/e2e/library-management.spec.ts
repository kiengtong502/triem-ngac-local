import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { getStackInfo, registerTestOwner, resetDb } from './helpers';

test.beforeEach(async () => resetDb());

async function seed(page: Page, count = 3) {
  await registerTestOwner(page);
  let bank = await (await page.request.post('/api/v1/banks', { data: { title: 'Library structure synthetic' } })).json();
  for (const title of ['Source', 'Target']) bank = await (await page.request.post(`/api/v1/banks/${bank.id}/chapters`, { data: { bank_revision: bank.revision, title } })).json();
  const questions = [];
  for (let index = 0; index < count; index++) {
    const choices = ['Yes', 'No'].map(text => ({ id: crypto.randomUUID(), content: [{ text }] }));
    const response = await page.request.post(`/api/v1/banks/${bank.id}/questions`, { data: { bank_revision: bank.revision,
      question: { id: crypto.randomUUID(), chapter_id: bank.chapters[0].id, source_number: String(index+1), stem: [{ text: `Synthetic ${index+1}` }], choices, correct_choice_id: choices[0].id } } });
    expect(response.ok()).toBeTruthy(); questions.push(await response.json()); bank.revision++;
  }
  return { bank, questions };
}

test('insert, move across page 50, delete and transfer chapter with explicit confirmation', async ({ page }) => {
  test.setTimeout(180_000);
  const { bank, questions } = await seed(page, 52);
  await page.goto(`/banks/${bank.id}?questionId=${questions[49].id}`);
  await expect(page.getByLabel('Nội dung câu hỏi')).toHaveValue('Synthetic 50');
  await expect(page.getByRole('heading', { level: 2, name: 'Chỉnh sửa Câu 50' })).toBeVisible();
  await page.getByRole('button', { name: 'Chèn câu sau', exact: true }).click();
  await expect(page.getByLabel('Nội dung câu hỏi')).toHaveValue('Câu hỏi mới');
  await expect(page.getByRole('heading', { level: 2, name: 'Chỉnh sửa Câu 51' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 3, name: 'Chỉnh sửa Câu 51' })).toBeVisible();
  const pagination = page.getByRole('navigation', { name: 'Phân trang câu hỏi' });
  await expect(pagination.getByRole('button', { name: 'Trang 2', exact: true })).toHaveAttribute('aria-current', 'page');
  const shiftedCard = page.locator(`[data-question="${questions[50].id}"]`);
  await expect(shiftedCard.locator('.q-num')).toHaveText('Câu 52');
  await expect(shiftedCard.locator('.q-source')).toHaveText('Số trong tài liệu: 51');
  await page.getByLabel('Nội dung câu hỏi').fill('Inserted in middle');
  await page.getByRole('button', { name: 'Lưu nháp', exact: true }).click();
  await expect(page.getByText('Đã lưu', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Đưa câu lên', exact: true }).click();
  await expect(pagination.getByRole('button', { name: 'Trang 1', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByLabel('Nội dung câu hỏi')).toHaveValue('Inserted in middle');
  await expect(page.getByRole('heading', { level: 2, name: 'Chỉnh sửa Câu 50' })).toBeVisible();
  await page.getByRole('button', { name: 'Đưa câu xuống', exact: true }).click();
  await expect(pagination.getByRole('button', { name: 'Trang 2', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { level: 2, name: 'Chỉnh sửa Câu 51' })).toBeVisible();
  await page.getByRole('button', { name: 'Xóa câu', exact: true }).click();
  await page.getByRole('dialog', { name: 'Xóa câu hỏi', exact: true }).getByRole('button', { name: 'Hủy', exact: true }).click();
  await expect(page.getByLabel('Nội dung câu hỏi')).toHaveValue('Inserted in middle');
  await page.getByRole('button', { name: 'Xóa câu', exact: true }).click();
  await page.getByRole('button', { name: 'Xác nhận xóa câu', exact: true }).click();
  await expect(page.getByLabel('Nội dung câu hỏi')).toHaveValue('Synthetic 51');
  await expect(page.getByRole('heading', { level: 2, name: 'Chỉnh sửa Câu 51' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Đóng', exact: true }).click();
  await page.getByRole('button', { name: 'Thêm', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Quản lý chương', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Quản lý chương', exact: true });
  await dialog.getByRole('button', { name: 'Xóa chương Source', exact: true }).click();
  await expect(dialog.getByText('Chương “Source” có 52 câu hỏi.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Xác nhận xóa chương', exact: true })).toBeDisabled();
  await dialog.getByLabel('Chuyển câu sang chương khác rồi xóa chương', { exact: true }).check();
  await dialog.getByLabel('Chương nhận câu hỏi', { exact: true }).selectOption(bank.chapters[1].id);
  await dialog.getByRole('button', { name: 'Xác nhận xóa chương', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Xóa chương Source', exact: true })).toHaveCount(0);
  const moved = await (await page.request.get(`/api/v1/banks/${bank.id}/questions?chapter_id=${bank.chapters[1].id}&limit=100`)).json();
  expect(moved.items.map((q: { id: string }) => q.id)).toEqual(questions.map(q => q.id));
  expect(moved.items[49].source_number).toBe('50');
  expect(moved.items[49].choices.map((c: { id: string }) => c.id)).toEqual(questions[49].choices.map((c: { id: string }) => c.id));
  await dialog.getByRole('button', { name: 'Xóa chương Target', exact: true }).click();
  await expect(dialog.getByLabel('Chuyển câu sang chương khác rồi xóa chương', { exact: true })).toBeDisabled();
  await dialog.getByLabel('Xóa chương và toàn bộ câu trong chương', { exact: true }).check();
  await dialog.getByRole('button', { name: 'Xác nhận xóa chương', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Kho chưa có chương', { exact: false })).toBeVisible();
  expect((await (await page.request.get(`/api/v1/banks/${bank.id}`)).json()).question_count).toBe(0);
});

test('compact images and published attempt survive deleting image source and chapter', async ({ page }) => {
  test.setTimeout(120_000);
  const { bank, questions } = await seed(page, 1);
  await page.goto(`/banks/${bank.id}`);
  await page.getByRole('button', { name: 'Sửa Câu 1', exact: true }).click();
  const group = page.getByRole('group', { name: 'Ảnh câu hỏi', exact: true });
  await expect(group.getByRole('button', { name: 'Thêm ảnh câu hỏi', exact: true })).toBeVisible();
  const { fixturesDir } = await getStackInfo();
  const chooser = page.waitForEvent('filechooser');
  await group.getByRole('button', { name: 'Thêm ảnh câu hỏi', exact: true }).focus();
  await page.keyboard.press('Enter');
  await (await chooser).setFiles(path.join(fixturesDir, 'diagram-0.png'));
  await expect(group.getByLabel('Mô tả ảnh 1')).toBeFocused();
  await expect(group.getByRole('button', { name: 'Thu gọn ảnh câu hỏi', exact: true })).toBeDisabled();
  await group.getByLabel('Mô tả ảnh 1').fill('Synthetic saved diagram');
  await page.getByRole('button', { name: 'Lưu nháp', exact: true }).click();
  await expect(page.getByText('Đã lưu', { exact: true })).toBeVisible();
  await group.getByRole('button', { name: 'Thu gọn ảnh câu hỏi', exact: true }).click();
  await expect(group.getByLabel('Mô tả ảnh 1')).toHaveCount(0);
  await expect(group.locator('.image-editor-thumbnail')).toBeVisible();
  const exam = await (await page.request.post(`/api/v1/banks/${bank.id}/exams`, { data: { title: 'Immutable structure', scope_kind: 'chapter', scope_chapter_id: bank.chapters[0].id, settings: { mode: 'exam' } } })).json();
  expect((await page.request.post(`/api/v1/exams/${exam.id}/publish`, { data: { revision: exam.revision } })).ok()).toBeTruthy();
  const attempt = await (await page.request.post(`/api/v1/exams/${exam.id}/attempts`)).json();
  const item = attempt.items[0];
  const imageUrl = `/api/v1/attempts/${attempt.id}/items/${item.id}/images/${item.stem_images[0].asset_id}`;
  const bytes = await (await page.request.get(imageUrl)).body();
  await page.getByRole('button', { name: 'Xóa câu', exact: true }).click();
  await page.getByRole('button', { name: 'Xác nhận xóa câu', exact: true }).click();
  await expect(page.getByLabel('Nội dung câu hỏi')).toHaveCount(0);
  await page.getByRole('button', { name: 'Thêm', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Quản lý chương', exact: true }).click();
  await page.getByRole('button', { name: 'Xóa chương Source', exact: true }).click();
  await page.getByRole('button', { name: 'Xác nhận xóa chương', exact: true }).click();
  expect((await (await page.request.get(imageUrl)).body()).equals(bytes)).toBe(true);
  expect((await page.request.put(`/api/v1/attempts/${attempt.id}/answers/${item.id}`, { data: { selected_choice_id: questions[0].correct_choice_id } })).ok()).toBeTruthy();
  expect((await (await page.request.post(`/api/v1/attempts/${attempt.id}/submit`)).json()).correct_count).toBe(1);
  await page.goto(`/attempts/${attempt.id}/result`);
  await expect(page.getByAltText('Synthetic saved diagram')).toBeVisible();
  expect((await (await page.request.post(`/api/v1/exams/${exam.id}/validate`)).json()).valid).toBe(false);
});
