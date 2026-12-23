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

function sessionFetch(signedIn: boolean) {
  const user: components['schemas']['UserView'] = {
    id: '6edac386-a366-481e-8b55-5d055d337ea8',
    email: 'an@example.com',
    display_name: 'An',
    created_at: '2026-12-09T00:00:00Z',
  };
  const fetchMock = vi.fn().mockImplementation(async (path: string) => {
    if (path === '/api/v1/health') return new Response(JSON.stringify({ status: 'ok', database: 'ok' }));
    if (path === '/api/v1/auth/me')
      return signedIn
        ? new Response(JSON.stringify(user))
        : new Response(JSON.stringify({ code: 'unauthorized', message: 'Chưa đăng nhập' }), { status: 401 });
    if (path === '/api/v1/auth/logout') return new Response(null, { status: 204 });
    if (path === '/api/v1/banks') return new Response(JSON.stringify([]));
    throw new Error(`Unexpected request: ${path}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

it.each(['/banks', '/import', '/banks/bank-id', '/banks/bank-id/exams', '/exams/exam-id', '/imports/job-id', '/my-attempts'])(
  'redirects a guest from creator page %s to login with a return destination',
  async (path) => {
    const fetchMock = sessionFetch(false);
    renderApp(path);
    expect(await screen.findByRole('heading', { name: 'Đăng nhập' })).toBeInTheDocument();
    const destination = screen.getByTestId('location').textContent ?? '';
    expect(destination.split('?')[0]).toBe('/login');
    expect(new URLSearchParams(destination.split('?')[1]).get('returnTo')).toBe(path);
    expect(screen.getByRole('link', { name: 'Đăng ký' })).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/v1/banks')).toBe(false);
  },
);

it('shows the signed-in account in rail/popover, history navigation and logout that clears access', async () => {
  const fetchMock = sessionFetch(true);
  renderApp();
  const rail = await screen.findByRole('complementary', { name: 'Điều hướng chính' });
  expect(within(rail).getByText('An')).toBeInTheDocument();
  expect(within(rail).getByRole('link', { name: 'Lịch sử' })).toHaveAttribute('href', '/my-attempts');

  const header = document.getElementById('context-header') as HTMLElement;
  fireEvent.click(within(header).getByRole('button', { name: 'Mở menu tài khoản' }));
  const popover = screen.getByRole('menu', { name: 'Tài khoản' });
  expect(popover).toHaveTextContent('an@example.com');
  fireEvent.click(within(popover).getByRole('menuitem', { name: 'Đăng xuất' }));

  expect(await screen.findByRole('heading', { name: 'Đăng nhập' })).toBeInTheDocument();
  expect(screen.queryByText('an@example.com')).not.toBeInTheDocument();
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/auth/logout',
      expect.objectContaining({ method: 'POST', credentials: 'include' }),
    ),
  );
});

it('account popover manages keyboard focus, Escape and restores trigger', async () => {
  sessionFetch(true);
  renderApp();
  await screen.findByText('An');

  const header = document.getElementById('context-header') as HTMLElement;
  const trigger = within(header).getByRole('button', { name: 'Mở menu tài khoản' });
  trigger.focus();
  fireEvent.click(trigger);

  const menu = screen.getByRole('menu', { name: 'Tài khoản' });
  const logoutItem = within(menu).getByRole('menuitem', { name: 'Đăng xuất' });
  expect(logoutItem).toHaveFocus();

  fireEvent.keyDown(menu, { key: 'Escape' });
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  await waitFor(() => expect(trigger).toHaveFocus());
});
