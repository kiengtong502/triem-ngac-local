import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import App, { resetHealthGateForTests } from '../App';
import { UpdateNotice, getUpdateDismissStorageKey } from '../components/UpdateNotice';
import type { UpdateCheckResponse } from '../api/types';

const UPDATE_AVAILABLE: UpdateCheckResponse = {
  current_version: '0.1.0',
  latest_version: '0.1.1',
  update_available: true,
  release_url: 'https://github.com/kiengtong502/triem-ngac-local/releases/tag/v0.1.1',
  installer_url:
    'https://github.com/kiengtong502/triem-ngac-local/releases/download/v0.1.1/TriemNgac-Setup-0.1.1.exe',
  checked_offline: false,
};

const UP_TO_DATE: UpdateCheckResponse = {
  current_version: '0.1.0',
  latest_version: '0.1.0',
  update_available: false,
  release_url: 'https://github.com/kiengtong502/triem-ngac-local/releases/tag/v0.1.0',
  installer_url: null,
  checked_offline: false,
};

const OFFLINE_RESPONSE: UpdateCheckResponse = {
  current_version: '0.1.0',
  latest_version: null,
  update_available: false,
  release_url: null,
  installer_url: null,
  checked_offline: true,
};

function stubAppFetch(handler: (url: string) => Promise<Response> | Response) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/health')) return new Response(JSON.stringify({ status: 'ok', database: 'ok' }));
    if (url.endsWith('/auth/me')) {
      return new Response(
        JSON.stringify({
          id: 'local-u',
          email: 'local@triemngac.local',
          display_name: 'Cục bộ',
          created_at: '2026-12-09T00:00:00Z',
        }),
      );
    }
    if (url.endsWith('/system/storage')) {
      return new Response(
        JSON.stringify({
          auth_mode: 'local',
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
    return handler(url);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  resetHealthGateForTests();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  resetHealthGateForTests();
});

it('shows floating UpdateNotice when update is available and persists dismissal in sessionStorage', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(UPDATE_AVAILABLE))));

  render(<UpdateNotice />);

  const notice = await screen.findByRole('status', { name: 'Thông báo cập nhật phiên bản' });
  expect(notice).toHaveClass('update-notice');
  expect(within(notice).getByText('Đã có Triếm Ngặc v0.1.1')).toBeInTheDocument();
  expect(within(notice).getByText('Phiên bản hiện tại: v0.1.0')).toBeInTheDocument();

  const downloadLink = within(notice).getByRole('link', { name: 'Tải bản mới' });
  expect(downloadLink).toHaveAttribute('href', UPDATE_AVAILABLE.installer_url);
  expect(downloadLink).toHaveAttribute('target', '_blank');
  expect(downloadLink).toHaveAttribute('rel', 'noopener noreferrer');

  const detailLink = within(notice).getByRole('link', { name: 'Chi tiết' });
  expect(detailLink).toHaveAttribute('href', UPDATE_AVAILABLE.release_url);
  expect(detailLink).toHaveAttribute('target', '_blank');
  expect(detailLink).toHaveAttribute('rel', 'noopener noreferrer');

  fireEvent.click(within(notice).getByRole('button', { name: 'Để sau' }));
  expect(screen.queryByRole('status', { name: 'Thông báo cập nhật phiên bản' })).not.toBeInTheDocument();
  expect(sessionStorage.getItem(getUpdateDismissStorageKey('0.1.1'))).toBe('1');
});

it('hides UpdateNotice when close button is clicked or version was already dismissed in session', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(UPDATE_AVAILABLE))));

  const { unmount } = render(<UpdateNotice />);
  const notice = await screen.findByRole('status', { name: 'Thông báo cập nhật phiên bản' });
  fireEvent.click(within(notice).getByRole('button', { name: 'Đóng thông báo cập nhật' }));
  expect(screen.queryByRole('status', { name: 'Thông báo cập nhật phiên bản' })).not.toBeInTheDocument();
  expect(sessionStorage.getItem('triem_ngac_update_dismissed_0.1.1')).toBe('1');
  unmount();

  render(<UpdateNotice />);
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('status', { name: 'Thông báo cập nhật phiên bản' })).not.toBeInTheDocument();
});

it.each([
  ['up to date', async () => new Response(JSON.stringify(UP_TO_DATE))],
  ['offline response', async () => new Response(JSON.stringify(OFFLINE_RESPONSE))],
  ['http 500', async () => new Response('error', { status: 500 })],
  ['network error', async () => Promise.reject(new TypeError('Failed to fetch'))],
])('stays silent and renders nothing for %s', async (_label, mockImpl) => {
  const fetchMock = vi.fn(mockImpl);
  vi.stubGlobal('fetch', fetchMock);

  render(<UpdateNotice />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('status', { name: 'Thông báo cập nhật phiên bản' })).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('handles manual update check in Data & Settings popover (available/reopen, up-to-date, offline)', async () => {
  let forceMode: 'available' | 'up-to-date' | 'offline' = 'available';
  const fetchMock = stubAppFetch(async (url) => {
    if (url.includes('/system/update-check')) {
      if (url.includes('force=true')) {
        if (forceMode === 'offline') {
          throw new TypeError('Failed to fetch');
        }
        return new Response(JSON.stringify(forceMode === 'available' ? UPDATE_AVAILABLE : UP_TO_DATE));
      }
      return new Response(JSON.stringify(UPDATE_AVAILABLE));
    }
    return new Response('[]');
  });

  render(
    <MemoryRouter initialEntries={['/']}>
      <App />
    </MemoryRouter>,
  );

  // Toast appears on initial load; dismiss it for the session
  const initialNotice = await screen.findByRole('status', { name: 'Thông báo cập nhật phiên bản' });
  fireEvent.click(within(initialNotice).getByRole('button', { name: 'Để sau' }));
  expect(sessionStorage.getItem('triem_ngac_update_dismissed_0.1.1')).toBe('1');
  expect(screen.queryByRole('status', { name: 'Thông báo cập nhật phiên bản' })).not.toBeInTheDocument();

  // Open Data & Settings popover and click "Kiểm tra cập nhật"
  const rail = document.querySelector('aside.rail') as HTMLElement;
  fireEvent.click(within(rail).getByRole('button', { name: /Dữ liệu & Cài đặt/ }));
  const menu = screen.getByRole('menu', { name: 'Dữ liệu & Cài đặt' });
  const checkBtn = within(menu).getByRole('menuitem', { name: /Kiểm tra cập nhật/ });
  expect(checkBtn).toHaveTextContent('Phiên bản v0.1.0');

  // 1. Force check returns new version -> clears dismiss key, reopens toast, shows status
  fireEvent.click(checkBtn);
  expect(await within(menu).findByText('Có bản mới v0.1.1')).toBeInTheDocument();
  expect(sessionStorage.getItem('triem_ngac_update_dismissed_0.1.1')).toBeNull();
  expect(screen.getByRole('status', { name: 'Thông báo cập nhật phiên bản' })).toBeInTheDocument();
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/v1/system/update-check?force=true'))).toBe(
    true,
  );

  // 2. Force check returns up-to-date
  forceMode = 'up-to-date';
  fireEvent.click(checkBtn);
  expect(await within(menu).findByText('Đang dùng bản mới nhất')).toBeInTheDocument();

  // 3. Force check fails offline
  forceMode = 'offline';
  fireEvent.click(checkBtn);
  expect(await within(menu).findByText('Không có kết nối mạng')).toBeInTheDocument();
});
