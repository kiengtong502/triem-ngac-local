import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { api } from '../api/client';
import type { components } from '../api/types';
import { AuthProvider, useAuth } from '../features/auth/AuthContext';
import AuthPage from '../features/auth/AuthPage';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Account() {
  const auth = useAuth();
  return <p>{auth.loading ? 'loading' : auth.user?.display_name ?? 'guest'}</p>;
}

function Destination() {
  const location = useLocation();
  return (
    <p>
      Destination reached: {location.pathname}
      {location.search}
      {location.hash}
    </p>
  );
}

it('includes session credentials on authentication requests', async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  await api('/api/v1/auth/me');
  expect(fetchMock).toHaveBeenCalledWith('/api/v1/auth/me', expect.objectContaining({ credentials: 'include' }));
});

it('loads the current account', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: 'u', email: 'a@b.co', display_name: 'An' }))));
  render(
    <AuthProvider>
      <Account />
    </AuthProvider>,
  );
  expect(await screen.findByText('An')).toBeInTheDocument();
});

it('renders floating labels, vertically centered password eye toggle and strength meter on register', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 401 })));
  render(
    <MemoryRouter initialEntries={['/register']}>
      <AuthProvider>
        <Routes>
          <Route path="/register" element={<AuthPage />} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );

  const passwordInput = await screen.findByLabelText('Mật khẩu');
  expect(passwordInput).toHaveAttribute('type', 'password');
  expect(passwordInput).toHaveAttribute('placeholder', ' ');
  expect(passwordInput.closest('.float-field')).not.toBeNull();

  const eyeBtn = screen.getByRole('button', { name: 'Hiện mật khẩu' });
  expect(eyeBtn).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(eyeBtn);
  expect(passwordInput).toHaveAttribute('type', 'text');
  expect(screen.getByRole('button', { name: 'Ẩn mật khẩu' })).toHaveAttribute('aria-pressed', 'true');

  expect(document.querySelectorAll('.password-meter i')).toHaveLength(4);
  expect(screen.getByText(/Dùng từ 8 đến 1024 ký tự\./)).toBeInTheDocument();

  fireEvent.change(passwordInput, { target: { value: 'StrongPass1!' } });
  expect(document.querySelectorAll('.password-meter i.on')).toHaveLength(4);
  expect(screen.getByText(/Đủ độ dài tối thiểu \(8–1024 ký tự\)/)).toBeInTheDocument();
});

it.each(['https://example.com/private', '//example.com/private', '/\\example.com', '/login', '/register', '/\n/private'])(
  'registers and rejects unsafe return destination %s',
  async (returnTo) => {
    const user: components['schemas']['UserView'] = {
      id: 'user-id',
      email: 'an@example.com',
      display_name: 'An',
      created_at: '2026-12-09T00:00:00Z',
    };
    const fetchMock = vi.fn().mockImplementation(async (path: string) =>
      path.endsWith('/me') ? new Response('{}', { status: 401 }) : new Response(JSON.stringify(user)),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(
      <MemoryRouter initialEntries={[`/register?returnTo=${encodeURIComponent(returnTo)}`]}>
        <AuthProvider>
          <Routes>
            <Route path="/register" element={<AuthPage />} />
            <Route path="/banks" element={<Account />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );
    fireEvent.change(await screen.findByLabelText('Tên hiển thị'), { target: { value: ' An ' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: user.email } });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'test-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng ký' }));
    expect(await screen.findByText('An')).toBeInTheDocument();
    const body: components['schemas']['RegisterRequest'] = {
      email: user.email,
      password: 'test-password',
      display_name: 'An',
    };
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/auth/register',
      expect.objectContaining({ method: 'POST', body: JSON.stringify(body) }),
    );
  },
);

it.each([
  ['/login', '', '/banks'],
  ['/register', '', '/banks'],
  ['/login', '/import', '/import'],
  ['/register', '/import', '/import'],
  ['/login', 'https://example.com/private', '/banks'],
  ['/login', '//example.com/private', '/banks'],
  ['/register', '/s/shared-token?mode=study#start', '/s/shared-token?mode=study#start'],
])('returns from %s with destination %s to %s', async (route, returnTo, destination) => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      path.endsWith('/me')
        ? new Response('{}', { status: 401 })
        : new Response(JSON.stringify({ id: 'u', email: 'an@example.test', display_name: 'An' })),
    ),
  );
  render(
    <MemoryRouter initialEntries={[`${route}?returnTo=${encodeURIComponent(returnTo)}`]}>
      <AuthProvider>
        <Routes>
          <Route path={route} element={<AuthPage />} />
          <Route path={destination.split('?')[0]} element={<Destination />} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
  if (route === '/register') fireEvent.change(await screen.findByLabelText('Tên hiển thị'), { target: { value: 'An' } });
  fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'an@example.test' } });
  fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'test-password' } });
  fireEvent.click(screen.getByRole('button', { name: route === '/register' ? 'Đăng ký' : 'Đăng nhập' }));
  expect(await screen.findByText(`Destination reached: ${destination}`)).toBeInTheDocument();
});

it('submits login credentials and returns to the shared exam with the account loaded', async () => {
  const credentials: components['schemas']['LoginRequest'] = { email: 'an@example.com', password: 'test-password' };
  const user: components['schemas']['UserView'] = {
    id: '6edac386-a366-481e-8b55-5d055d337ea8',
    email: credentials.email,
    display_name: 'An',
    created_at: '2026-12-09T00:00:00Z',
  };
  const fetchMock = vi.fn().mockImplementation(async (path: string) => {
    if (path === '/api/v1/auth/me')
      return new Response(JSON.stringify({ code: 'unauthorized', message: 'Chưa đăng nhập' }), { status: 401 });
    if (path === '/api/v1/auth/login') return new Response(JSON.stringify(user), { status: 200 });
    throw new Error(`Unexpected request: ${path}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <MemoryRouter initialEntries={['/login?returnTo=%2Fs%2Fshared-token']}>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<AuthPage />} />
          <Route
            path="/s/shared-token"
            element={
              <>
                <p>Đề được chia sẻ</p>
                <Account />
              </>
            }
          />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
  fireEvent.change(await screen.findByLabelText('Email'), { target: { value: credentials.email } });
  fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: credentials.password } });
  fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
  expect(await screen.findByText('Đề được chia sẻ')).toBeInTheDocument();
  expect(screen.getByText('An')).toBeInTheDocument();
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/auth/login',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        body: JSON.stringify(credentials),
      }),
    ),
  );
});
