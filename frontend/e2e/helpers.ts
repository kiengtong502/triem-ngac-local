import { expect, type Page } from '@playwright/test';

const CONTROL_URL = `http://127.0.0.1:${process.env.E2E_CONTROL_PORT ?? 8009}`;

export async function registerTestOwner(page: Page): Promise<void> {
  const email = `e2e-${crypto.randomUUID()}@example.test`;
  await page.goto('/register');
  await page.getByLabel('Tên hiển thị').fill('Chủ đề E2E');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Mật khẩu', { exact: true }).fill('e2e-password-123');
  await page.getByRole('button', { name: 'Đăng ký' }).click();
  await expect(page.getByRole('complementary', { name: 'Điều hướng chính' })).toContainText('Chủ đề E2E');
}

export async function getStackInfo(): Promise<{ fixturesDir: string; dataDir: string; apiPort: number }> {
  const res = await fetch(`${CONTROL_URL}/info`);
  if (!res.ok) throw new Error(`Failed to get stack info: ${res.status}`);
  return res.json();
}

export async function resetDb(): Promise<void> {
  const res = await fetch(`${CONTROL_URL}/reset-db`, { method: 'POST' });
  if (!res.ok) throw new Error(`Failed to reset DB: ${res.status}`);
}

export async function restartBackend(): Promise<void> {
  const res = await fetch(`${CONTROL_URL}/restart-backend`, { method: 'POST' });
  if (!res.ok) throw new Error(`Failed to restart backend: ${res.status}`);
}

export async function stopWorker(): Promise<void> {
  const res = await fetch(`${CONTROL_URL}/stop-worker`, { method: 'POST' });
  if (!res.ok) throw new Error(`Failed to stop worker: ${res.status}`);
}

export async function startWorker(): Promise<void> {
  const res = await fetch(`${CONTROL_URL}/start-worker`, { method: 'POST' });
  if (!res.ok) throw new Error(`Failed to start worker: ${res.status}`);
}

export async function interruptJob(jobId: string): Promise<void> {
  const res = await fetch(`${CONTROL_URL}/interrupt-job/${jobId}`, { method: 'POST' });
  if (!res.ok) throw new Error(`Failed to interrupt job: ${res.status}`);
}
