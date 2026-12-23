import { expect, test } from '@playwright/test';
import { registerTestOwner, resetDb } from './helpers';

test.beforeEach(async () => {
  await resetDb();
});

async function seedBankWithOneQuestion(
  page: import('@playwright/test').Page,
  bankTitle: string,
): Promise<void> {
  await registerTestOwner(page);
  await page.goto('/banks');
  await expect(page.getByLabel('Tên bộ câu hỏi mới')).toBeEnabled();

  await page.getByLabel('Tên bộ câu hỏi mới').fill(bankTitle);
  await page.getByRole('button', { name: 'Tạo bộ câu hỏi' }).click();
  await page.getByRole('link', { name: bankTitle }).click();
  await expect(page).toHaveURL(/\/banks\//);
  await expect(page.getByLabel('Tên bộ câu hỏi')).toHaveValue(bankTitle);

  await page.getByRole('button', { name: 'Quản lý chương' }).click();

  await page.getByLabel('Thêm chương mới').fill('Chương 1');
  await page.getByRole('button', { name: 'Thêm chương' }).click();
  await expect(page.getByRole('button', { name: /Chương 1/ })).toBeVisible();

  await page.getByRole('button', { name: 'Thêm câu hỏi mới' }).click();
  await expect(page.getByLabel('Nội dung câu hỏi')).toHaveValue('Câu hỏi mới');
  await page.getByLabel('Nội dung câu hỏi').fill('2 + 3 bằng mấy?');
  await page.getByLabel('Nội dung lựa chọn 1').fill('5');
  await page.getByLabel('Nội dung lựa chọn 2').fill('6');
  await page.getByLabel('Đáp án đúng lựa chọn 1').check();
  await page.getByLabel('Lời giải').fill('Tổng của 2 và 3 là 5.');
  await page.getByRole('button', { name: 'Lưu nháp' }).click();
  await expect(page.getByText('Đã lưu', { exact: true })).toBeVisible();
}

test('chế độ kiểm tra: tự lưu, reload giữ nguyên lượt & đáp án, ẩn điểm người làm nhưng hiện ở góc nhìn chủ đề, chặn hết lượt', async ({
  page,
}) => {
  await seedBankWithOneQuestion(page, 'Kho E2E Kiểm tra');

  // Tạo đề chế độ Kiểm tra, đảo lựa chọn, max_attempts=1, tắt show_score
  await page.getByRole('link', { name: 'Tạo đề / Danh sách đề' }).click();
  await page.getByRole('button', { name: 'Tạo đề mới' }).click();
  await page.getByLabel('Tiêu đề đề').fill('Đề Kiểm tra 1 lượt');
  await page.getByLabel('Chế độ làm bài').selectOption('exam');
  await page.getByLabel('Giới hạn số lượt').fill('1');
  await page.getByLabel('Đảo thứ tự lựa chọn').check();
  await page.getByLabel('Hiện điểm sau nộp').uncheck();
  await page.getByRole('button', { name: 'Lưu nháp' }).click();
  await expect(page).toHaveURL(/\/exams\//);
  const examUrl = page.url();

  // Công bố đề v1
  await page.getByRole('button', { name: 'Công bố đề' }).click();
  await expect(page.getByText('Đã công bố v1')).toBeVisible();

  // Bắt đầu lượt làm
  await page.getByRole('button', { name: 'Bắt đầu / Tiếp tục làm bài' }).click();
  await expect(page).toHaveURL(/\/attempts\/[^/]+$/);
  const attemptUrl = page.url();

  // Focus Mode stays usable in both themes and at desktop/phone widths.
  await expect(page.getByRole('region', { name: 'Câu 1', exact: true })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Thanh điều hướng' })).toHaveCount(0);
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ['light', 'dark']) {
      // Make an explicit choice: the initial system default need not be stored.
      await page.getByRole('button', { name: /Chuyển sang giao diện/ }).click();
      if (await page.locator('html').getAttribute('data-theme') !== theme) {
        await page.getByRole('button', { name: /Chuyển sang giao diện/ }).click();
      }
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      expect(await page.evaluate(() => localStorage.getItem('triem-ngac-theme'))).toBe(theme);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await page.locator('.attempt-choice').first().evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(48);
      await page.screenshot({ path: `../tmp/screenshots/focus-${theme}-${width}.png`, fullPage: true });
    }
    if (width === 375) {
      await page.getByRole('button', { name: 'Danh sách câu', exact: true }).click();
      const drawer = page.getByRole('dialog', { name: 'Danh sách câu hỏi' });
      await drawer.getByRole('button', { name: 'Đi tới câu 1 (chưa chọn)' }).click();
      const question = page.getByRole('region', { name: 'Câu 1', exact: true });
      await expect(question).toBeFocused();
      const questionTop = await question.evaluate(el => el.getBoundingClientRect().top);
      const topbarBottom = await page.locator('.focus-topbar').evaluate(el => el.getBoundingClientRect().bottom);
      expect(questionTop).toBeGreaterThanOrEqual(topbarBottom);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  // Không hiện nút Kiểm tra câu này trong chế độ kiểm tra
  await expect(page.getByRole('button', { name: 'Kiểm tra câu này' })).toHaveCount(0);

  // Đánh số câu 1-based (không hiện Câu 0)
  await expect(page.getByText('Câu 1', { exact: true })).toBeVisible();
  await expect(page.getByText('Câu 0', { exact: true })).toHaveCount(0);

  // Chọn đáp án "5" (có thể ở nhãn A hoặc B do shuffle_choices=true)
  const correctRadio = page.getByRole('radio', { name: /^[A-Z]\.\s*5$/ });
  await correctRadio.check();
  await expect(page.getByText('Đã lưu', { exact: true })).toBeVisible();

  // Reload trang: xác nhận tiếp tục đúng lượt cũ với lựa chọn còn nguyên
  await page.reload();
  await expect(page).toHaveURL(attemptUrl);
  await expect(page.getByRole('radio', { name: /^[A-Z]\.\s*5$/ })).toBeChecked();

  // Nộp bài -> sang trang kết quả
  await page.getByRole('button', { name: 'Nộp bài' }).click();
  await expect(page).toHaveURL(/\/attempts\/[^/]+\/result$/);

  // Góc nhìn người làm: không hiện điểm, vẫn đánh số Câu 1
  await expect(page.getByText('Câu 1', { exact: true })).toBeVisible();
  await expect(page.getByText('Câu 0', { exact: true })).toHaveCount(0);
  await expect(page.getByTestId('result-score')).toHaveCount(0);
  await expect(page.getByText(/ẩn điểm/i)).toBeVisible();

  // Chuyển sang góc nhìn chủ đề: thấy đủ điểm 10/10 và đúng/sai
  await page.getByRole('tab', { name: 'Xem góc nhìn chủ đề' }).click();
  await expect(page.getByTestId('result-score')).toContainText('10/10');
  await expect(page.getByText('Đúng: 1')).toBeVisible();

  // Quay lại trang đề thử bắt đầu lượt mới -> bị chặn hết lượt (attempt_limit_reached)
  await page.goto(examUrl);
  await page.getByRole('button', { name: 'Bắt đầu / Tiếp tục làm bài' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page).toHaveURL(examUrl);
});

test('chế độ luyện tập: kiểm tra từng câu nhận phản hồi đúng/sai và giải thích', async ({
  page,
}) => {
  await seedBankWithOneQuestion(page, 'Kho E2E Luyện tập');

  await page.getByRole('link', { name: 'Tạo đề / Danh sách đề' }).click();
  await page.getByRole('button', { name: 'Tạo đề mới' }).click();
  await page.getByLabel('Tiêu đề đề').fill('Đề Luyện tập nhanh');
  await page.getByLabel('Chế độ làm bài').selectOption('practice');
  await page.getByRole('button', { name: 'Lưu nháp' }).click();
  await expect(page).toHaveURL(/\/exams\//);

  await page.getByRole('button', { name: 'Công bố đề' }).click();
  await expect(page.getByText('Đã công bố v1')).toBeVisible();

  await page.getByRole('button', { name: 'Bắt đầu / Tiếp tục làm bài' }).click();
  await expect(page).toHaveURL(/\/attempts\/[^/]+$/);

  // Chọn đáp án đúng và bấm Kiểm tra câu này
  await page.getByRole('radio', { name: /^[A-Z]\.\s*5$/ }).check();
  await expect(page.getByText('Đã lưu', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Kiểm tra câu này' }).click();
  await expect(page.getByText('Đúng', { exact: true })).toBeVisible();
  await expect(page.getByText('Tổng của 2 và 3 là 5.')).toBeVisible();
});
