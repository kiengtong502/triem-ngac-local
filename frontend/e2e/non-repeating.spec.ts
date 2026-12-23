import { expect, test, type Page } from '@playwright/test';
import { registerTestOwner, resetDb } from './helpers';

test.beforeEach(async () => resetDb());

async function seed(page: Page, access_mode = 'login_required', max_attempts: number | null = null, size = 23, count = 10) {
  await registerTestOwner(page);
  let bank = await (await page.request.post('/api/v1/banks', { data: { title: 'Kho vòng ôn E2E' } })).json();
  bank = await (await page.request.post(`/api/v1/banks/${bank.id}/chapters`, { data: { bank_revision: bank.revision, title: 'Chương vòng ôn' } })).json();
  const identities = new Map<string, string>();
  for (let i = 1; i <= size; i += 1) {
    const id = crypto.randomUUID();
    const choices = ['Đúng', 'Sai'].map(text => ({ id: crypto.randomUUID(), content: [{ text }] }));
    identities.set(choices[0].id, id);
    const response = await page.request.post(`/api/v1/banks/${bank.id}/questions`, { data: {
      bank_revision: bank.revision, question: { id, chapter_id: bank.chapters[0].id, source_number: String(i),
        stem: [{ text: `Câu ôn tập tổng hợp ${i}?` }], choices, correct_choice_id: choices[0].id, explanation: [] },
    } });
    expect(response.ok()).toBeTruthy();
    bank = await (await page.request.get(`/api/v1/banks/${bank.id}`)).json();
  }
  const exam = await (await page.request.post(`/api/v1/banks/${bank.id}/exams`, { data: {
    title: 'Đề không lặp E2E', scope_kind: 'mixed', total_questions: count,
    allocations: [{ chapter_id: bank.chapters[0].id, count }], draw_mode: 'non_repeating',
    settings: { access_mode, mode: 'exam', max_attempts },
  } })).json();
  await page.goto(`/exams/${exam.id}`);
  await expect(page.getByLabel('Cách bốc câu')).toHaveValue('non_repeating');
  await page.getByRole('button', { name: 'Công bố đề', exact: true }).click();
  await expect(page.getByText(/Đã công bố đề thành công/)).toBeVisible();
  const shared = await (await page.request.post(`/api/v1/exams/${exam.id}/share-link`, { data: {} })).json();
  return { examId: exam.id as string, sharePath: `/s/${shared.token}`, identities, bankId: bank.id as string };
}

async function draw(page: Page, identities: Map<string, string>, count: number, name: string, round = 1) {
  const responsePromise = page.waitForResponse(r => r.url().endsWith('/attempts') && r.request().method() === 'POST');
  await page.getByRole('button', { name, exact: true }).click();
  const response = await responsePromise;
  expect(response.ok()).toBeTruthy();
  const attempt = await response.json();
  expect(attempt.draw_round).toBe(round);
  expect(attempt.items).toHaveLength(count);
  const ids = new Set<string>(attempt.items.map((item: { choices: { id: string }[] }) => identities.get(item.choices[0].id)!));
  expect(ids.size).toBe(count);
  expect([...ids].every(Boolean)).toBeTruthy();
  await expect(page.getByRole('button', { name: 'Nộp bài', exact: true })).toBeVisible();
  page.once('dialog', dialog => { expect(dialog.message()).toMatch(/câu chưa chọn đáp án/); return dialog.accept(); });
  await page.getByRole('button', { name: 'Nộp bài', exact: true }).click();
  await expect(page).toHaveURL(/\/result$/);
  await expect(page.getByText(new RegExp(`Tổng ${count} câu`))).toBeVisible();
  await expect(page.getByText(/Vòng ôn/)).toBeVisible();
  return ids;
}

test('owner draws 10/10/3, explicitly starts round two and retains history', async ({ page }) => {
  const { examId, identities } = await seed(page);
  const seen = new Set<string>();
  for (const count of [10, 10, 3]) {
    await expect(page.getByText(new RegExp(`Lượt tiếp theo: ${count} câu`))).toBeVisible();
    const ids = await draw(page, identities, count, 'Bắt đầu / Tiếp tục làm bài');
    expect([...ids].some(id => seen.has(id))).toBe(false);
    ids.forEach(id => seen.add(id));
    await page.getByRole('link', { name: 'Quay lại trang đề' }).click();
  }
  expect(seen.size).toBe(23);
  await expect(page.getByText('Bạn đã hoàn thành toàn bộ câu hỏi.')).toBeVisible();
  await page.getByRole('tab', { name: 'Lịch sử & Thống kê' }).click();
  await expect(page.getByRole('heading', { name: 'Lịch sử lượt làm (3)' })).toBeVisible();
  await expect(page.locator('.history-table tbody tr')).toHaveCount(3);
  page.once('dialog', dialog => { expect(dialog.message()).toMatch(/lịch sử.*giới hạn lượt/); return dialog.accept(); });
  await draw(page, identities, 10, 'Bắt đầu vòng ôn mới', 2);
  const history = await (await page.request.get(`/api/v1/exams/${examId}/attempts`)).json();
  expect(history).toHaveLength(4);
  expect(history.filter((a: { draw_round: number }) => a.draw_round === 1)).toHaveLength(3);
});

test('login taker has independent progress and keeps shared return navigation', async ({ page, browser }) => {
  const { sharePath, identities } = await seed(page);
  await draw(page, identities, 10, 'Bắt đầu / Tiếp tục làm bài');
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const taker = await context.newPage();
  try {
    await taker.goto(sharePath);
    await expect(taker.getByRole('link', { name: 'Đăng nhập để làm bài' })).toHaveAttribute('href', /returnTo=/);
    await registerTestOwner(taker);
    await taker.goto(sharePath);
    await expect(taker.getByText(/Còn 23 câu mới/)).toBeVisible();
    await draw(taker, identities, 10, 'Bắt đầu làm bài');
    await taker.getByRole('link', { name: 'Quay lại đề chia sẻ' }).click();
    await expect(taker.getByText(/Còn 13 câu mới/)).toBeVisible();
    await taker.goto('/my-attempts');
    await expect(taker.getByText('Vòng ôn 1', { exact: true })).toBeVisible();
  } finally { await context.close(); }
});

test('browser name changes keep 10/10/3 progress and limit blocks a new round', async ({ page, browser }) => {
  const { sharePath, identities } = await seed(page, 'name_required', 3);
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const guest = await context.newPage();
  const seen = new Set<string>();
  try {
    await guest.goto(sharePath);
    for (const [index, count] of [10, 10, 3].entries()) {
      await guest.getByLabel('Tên người làm').fill(`Tên ${index + 1}`);
      const ids = await draw(guest, identities, count, 'Bắt đầu làm bài');
      expect([...ids].some(id => seen.has(id))).toBe(false);
      ids.forEach(id => seen.add(id));
      await guest.getByRole('link', { name: 'Quay lại đề chia sẻ' }).click();
    }
    expect(seen.size).toBe(23);
    await expect(guest.getByText('Bạn đã dùng hết lượt làm bài.')).toBeVisible();
    await expect(guest.getByRole('button', { name: 'Bắt đầu vòng ôn mới' })).toHaveCount(0);
  } finally { await context.close(); }
});

for (const colorScheme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
  test(`non-repeating controls fit builder, share and attempt (${width}, ${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    const { sharePath } = await seed(page, 'anonymous', null, 3, 2);
    await page.setViewportSize({ width, height: 700 });
    await expect(page.getByText(/Còn 3 câu mới/)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `../tmp/screenshots/non-repeat-builder-${width}-${colorScheme}.png`, fullPage: true });
    await page.goto(sharePath);
    await expect(page.getByText(/Lượt tiếp theo: 2 câu/)).toBeVisible();
    await expect(page.locator('.site-header')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `../tmp/screenshots/non-repeat-share-${width}-${colorScheme}.png`, fullPage: true });
    await page.getByRole('button', { name: 'Bắt đầu làm bài', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Nộp bài', exact: true })).toBeVisible();
    await expect(page.locator('.site-header')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `../tmp/screenshots/non-repeat-attempt-${width}-${colorScheme}.png`, fullPage: true });
  });
}
