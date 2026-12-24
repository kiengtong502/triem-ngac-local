import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router';
import App, { resetHealthGateForTests } from '../App';
import type { components } from '../api/types';

beforeEach(() => {
  resetHealthGateForTests();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetHealthGateForTests();
});

function Location() {
  const location = useLocation();
  return (
    <output data-testid="location">
      {location.pathname}
      {location.search}
    </output>
  );
}

function renderApp(path = '/banks') {
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <Location />
    </MemoryRouter>,
  );
}

function sessionFetch(mode: 'guest' | 'signed-in' | 'local') {
  const user: components['schemas']['UserView'] =
    mode === 'local'
      ? {
          id: '11111111-1111-4111-8111-111111111111',
          email: 'local@triemngac.local',
          display_name: 'Cục bộ',
          created_at: '2026-12-09T00:00:00Z',
        }
      : {
          id: '6edac386-a366-481e-8b55-5d055d337ea8',
          email: 'an@example.com',
          display_name: 'An',
          created_at: '2026-12-09T00:00:00Z',
        };
  const fetchMock = vi.fn().mockImplementation(async (path: string) => {
    if (path === '/api/v1/health') return new Response(JSON.stringify({ status: 'ok', database: 'ok' }));
    if (path === '/api/v1/auth/me')
      return mode !== 'guest'
        ? new Response(JSON.stringify(user))
        : new Response(JSON.stringify({ code: 'unauthorized', message: 'Chưa đăng nhập' }), { status: 401 });
    if (path === '/api/v1/system/storage') {
      return new Response(
        JSON.stringify({
          auth_mode: mode === 'local' ? 'local' : 'multi_user',
          database_dialect: 'sqlite',
          database_file_name: 'triem_ngac.db',
          database_size_bytes: 65536,
          banks_count: 1,
          questions_count: 10,
          exams_count: 2,
          attempts_count: 3,
          status: 'ok',
        }),
      );
    }
    if (path === '/api/v1/banks') return new Response(JSON.stringify([]));
    throw new Error(`Unexpected request: ${path}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

it.each(['/banks', '/import', '/banks/bank-id', '/banks/bank-id/exams', '/exams/exam-id', '/imports/job-id', '/my-attempts'])(
  'redirects a guest from creator page %s to login with a return destination in multi_user mode',
  async (path) => {
    const fetchMock = sessionFetch('guest');
    renderApp(path);
    expect(await screen.findByRole('heading', { name: 'Đăng nhập' })).toBeInTheDocument();
    const destination = screen.getByTestId('location').textContent ?? '';
    expect(destination.split('?')[0]).toBe('/login');
    expect(new URLSearchParams(destination.split('?')[1]).get('returnTo')).toBe(path);
    expect(screen.getByRole('link', { name: 'Đăng ký' })).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/v1/banks')).toBe(false);
  },
);

it.each(['/login', '/register'])('redirects %s to /banks in local mode', async (path) => {
  sessionFetch('local');
  renderApp(path);
  expect(await screen.findByRole('heading', { name: 'Kho câu hỏi' })).toBeInTheDocument();
  expect(screen.getByTestId('location')).toHaveTextContent('/banks');
});

it('shows retry button when auth check fails with network error and recovers on retry', async () => {
  let attempts = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path === '/api/v1/health') return new Response(JSON.stringify({ status: 'ok', database: 'ok' }));
      if (path === '/api/v1/auth/me') {
        attempts += 1;
        if (attempts === 1) throw new TypeError('Failed to fetch');
        return new Response(
          JSON.stringify({
            id: '11111111-1111-4111-8111-111111111111',
            email: 'local@triemngac.local',
            display_name: 'Cục bộ',
            created_at: '2026-12-09T00:00:00Z',
          }),
        );
      }
      if (path === '/api/v1/banks') return new Response(JSON.stringify([]));
      throw new Error(`Unexpected request: ${path}`);
    }),
  );

  renderApp('/banks');
  expect(await screen.findByRole('alert')).toHaveTextContent('Không thể kiểm tra tài khoản');
  fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
  expect(await screen.findByRole('heading', { name: 'Kho câu hỏi' })).toBeInTheDocument();
  expect(attempts).toBe(2);
});

it('shows Data & Settings trigger in rail/popover, history navigation and keyboard Escape focus restore', async () => {
  sessionFetch('local');
  renderApp('/banks');
  const rail = await screen.findByRole('complementary', { name: 'Điều hướng chính' });
  expect(within(rail).getByText('SQLite · Cục bộ')).toBeInTheDocument();
  expect(within(rail).getByRole('link', { name: 'Lịch sử' })).toHaveAttribute('href', '/my-attempts');

  const trigger = within(rail).getByRole('button', { name: /Dữ liệu & Cài đặt/ });
  trigger.focus();
  fireEvent.click(trigger);

  const menu = screen.getByRole('menu', { name: 'Dữ liệu & Cài đặt' });
  expect(await within(menu).findByText('64,0 KB')).toBeInTheDocument();
  const backupItem = within(menu).getByRole('menuitem', { name: /Tải bản sao dữ liệu/ });
  expect(backupItem).toHaveFocus();

  fireEvent.keyDown(menu, { key: 'Escape' });
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  await waitFor(() => expect(trigger).toHaveFocus());
});
