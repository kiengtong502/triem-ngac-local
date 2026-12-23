import { expect, test } from '@playwright/test';

// Browser UI contract only. Routes are synthetic; this does not exercise PostgreSQL/import worker.
for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
  test(`image review ${width}px ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.addInitScript(theme => localStorage.setItem('triem-ngac-theme', theme), theme);
    const candidate = { id: 'candidate', document_id: 'doc', asset_id: 'asset', source_key: 'body/paragraph/image',
      locator: {}, state: 'pending', revision: 1, suggestions: [], error_code: null, applied_targets: [] };
    let state = 'pending';
    await page.route('**/api/v1/**', async route => {
      const url = new URL(route.request().url());
      let body: unknown;
      if (url.pathname === '/api/v1/auth/me') body = { id: 'owner', email: 'owner@example.test', display_name: 'Owner', created_at: '2026-01-01' };
      else if (url.pathname === '/api/v1/health') body = { status: 'ok', database: 'ok' };
      else if (url.pathname.endsWith('/image-resolutions')) {
        expect(route.request().method()).toBe('POST');
        state = 'applied';
        body = { bank_revision: 4, question_revisions: { q: 2 } };
      } else if (url.pathname.endsWith('/images')) body = { items: [{ ...candidate, state }], total: 1,
        counts: { [state]: 1 }, discovery: { state: 'complete' }, bank_revision: 3, source_kind: 'docx', document_id: 'doc' };
      else if (url.pathname.includes('/questions')) body = { items: [{ id: 'q', source_number: '1', revision: 1,
        stem: [], choices: [{ id: 'choice', content: [] }] }], total: 1 };
      else if (url.pathname.includes('/images/asset')) {
        await route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jA1sAAAAASUVORK5CYII=', 'base64') });
        return;
      } else body = { id: 'job', bank_id: 'bank', role: 'questions', filename: 'Synthetic.docx', state: 'succeeded',
        processed_units: 1, total_units: 1, imported_count: 1, issue_count: 0, error_code: null };
      await route.fulfill({ json: body });
    });
    await page.goto('/imports/job');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await page.getByRole('button', { name: 'Ảnh từ tài liệu', exact: true }).click();
    const description = page.getByLabel('Mô tả ảnh', { exact: true });
    await expect(description).toBeVisible();
    await expect.poll(() => page.getByRole('article').locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await description.focus();
    await expect(description).toBeFocused();
    await description.fill('Diagram description');
    await page.getByLabel('Câu hỏi đích', { exact: true }).selectOption('q');
    await page.getByRole('button', { name: 'Thêm đích' }).click();
    await page.getByRole('button', { name: 'Xác nhận gắn ảnh' }).click();
    await expect(page.getByRole('article').getByText('Đã gắn', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.reload();
    await page.getByRole('button', { name: 'Ảnh từ tài liệu', exact: true }).click();
    await expect(page.getByRole('article').getByText('Đã gắn', { exact: true })).toBeVisible();
  });
}
