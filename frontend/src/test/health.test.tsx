import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import App, { resetHealthGateForTests } from '../App';
import { MemoryRouter } from 'react-router';

beforeEach(() => {
  resetHealthGateForTests();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetHealthGateForTests();
});

test('giữ loading gate rồi mở form đăng nhập mà không báo kết nối thành công', async () => {
  let finishHealth: (response: Response) => void = () => {};
  const pendingHealth = new Promise<Response>(resolve => { finishHealth = resolve; });
  vi.stubGlobal('fetch', vi.fn((path: string) => path === '/api/v1/auth/me'
    ? Promise.resolve(new Response('{}', { status: 401 })) : pendingHealth));
  render(<MemoryRouter initialEntries={['/login']}><App /></MemoryRouter>);
  expect(screen.getByRole('status')).toHaveTextContent('Đang kiểm tra kết nối…');
  expect(screen.queryByLabelText('Email')).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledWith('/api/v1/health', expect.anything());
  await act(async () => finishHealth(new Response(JSON.stringify({ status: 'ok', database: 'ok' }))));
  expect(await screen.findByLabelText('Email')).toBeEnabled();
  expect(screen.queryByText('Đã kết nối cơ sở dữ liệu.')).not.toBeInTheDocument();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('hiển thị lỗi 503 tiếng Việt và thử lại kết nối', async () => {
  const healthFetch = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({
      code: 'database_unavailable',
      message: 'Không thể kết nối cơ sở dữ liệu. Vui lòng thử lại.',
      details: null,
    }), { status: 503 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'ok', database: 'ok' })));
  vi.stubGlobal('fetch', vi.fn((path: string) => {
    if (path === '/api/v1/auth/me') return Promise.resolve(new Response(JSON.stringify({ id: 'u', display_name: 'An' })));
    if (path === '/api/v1/health') return healthFetch();
    return Promise.resolve(new Response('[]'));
  }));
  render(<MemoryRouter initialEntries={['/banks']}><App /></MemoryRouter>);
  expect(await screen.findByRole('alert')).toHaveTextContent('Không thể kết nối cơ sở dữ liệu');
  expect(healthFetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith('/api/v1/health', expect.anything());
  expect(screen.queryByRole('button', { name: 'Tạo bộ trống' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
  expect(await screen.findByRole('button', { name: 'Tạo bộ trống' })).toBeEnabled();
  expect(screen.getByRole('heading', { name: 'Kho câu hỏi' })).toBeInTheDocument();
  expect(healthFetch).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Thử lại' })).not.toBeInTheDocument();
  expect(screen.queryByText('Đã kết nối cơ sở dữ liệu.')).not.toBeInTheDocument();
  expect(screen.getByText('TRIẾM NGẶC')).toBeInTheDocument();
});

test('hiển thị lỗi mạng tiếng Việt', async () => {
  vi.stubGlobal('fetch', vi.fn((path: string) => path === '/api/v1/auth/me'
    ? Promise.resolve(new Response('{}', { status: 401 })) : Promise.reject(new TypeError('Failed to fetch'))));
  render(<MemoryRouter initialEntries={['/banks']}><App /></MemoryRouter>);
  expect(await screen.findByRole('alert')).toHaveTextContent('Không thể kết nối máy chủ');
  expect(screen.getByRole('button', { name: 'Thử lại' })).toBeEnabled();
});
