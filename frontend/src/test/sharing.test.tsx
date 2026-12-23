import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import SharePanel from '../features/sharing/SharePanel';
import type { components } from '../api/types';
import { Link, MemoryRouter, Route, Routes } from 'react-router';
import { AuthProvider, useAuth } from '../features/auth/AuthContext';
import SharedExamEntry from '../features/sharing/SharedExamEntry';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const link: components['schemas']['ShareLinkView'] = {
  id: 'link-id', exam_id: 'exam-id', token: 'first-token', is_active: true,
  access_mode: 'anonymous', created_at: '2026-12-09T00:00:00Z', revoked_at: null,
};
const sharedInfo: components['schemas']['SharedExamInfo'] = {
  token: 'entry-token', exam_title: 'Đề chia sẻ', mode: 'exam', access_mode: 'anonymous',
  duration_minutes: 15, max_attempts: 2, total_questions: 10, show_score: false,
  show_correct_answers: false, show_explanation: false, is_authenticated: false,
  current_user_name: null, has_active_attempt: false, used_attempts: 0,
};
const drawProgress: components['schemas']['NonRepeatingProgress'] = {
  round_number: 1, pool_total: 48, seen_count: 40, remaining_count: 8,
  next_attempt_count: 8, has_active_attempt: false, can_start_new_round: false,
};

it('shows the short next attempt from server progress and preserves the guest name', async () => {
  const fetchMock = entryFetch({ ...sharedInfo, access_mode: 'name_required', draw_progress: drawProgress });
  renderEntry();
  expect(await screen.findByText(/Còn 8 câu mới · Lượt tiếp theo: 8 câu/)).toBeVisible();
  fireEvent.change(screen.getByLabelText('Tên người làm'), { target: { value: ' An ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu làm bài' }));
  await screen.findByText('Lượt làm từ máy chủ');
  expect(fetchMock.mock.calls.find(([p]) => p.endsWith('/attempts'))?.[1].body).toBe('{"taker_display_name":"An"}');
});

it('confirms explicit restart, disables duplicate clicks while pending and sends the observed round', async () => {
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  let release!: (r: Response) => void;
  const fetchMock = entryFetch({ ...sharedInfo, max_attempts: null,
    draw_progress: { ...drawProgress, remaining_count: 0, next_attempt_count: 0, can_start_new_round: true } });
  fetchMock.mockImplementation(async (path: string) => {
    if (path.endsWith('/me')) return new Response('{}', { status: 401 });
    if (path.endsWith('/attempts')) return new Promise<Response>(resolve => { release = resolve; });
    return new Response(JSON.stringify({ ...sharedInfo, max_attempts: null,
      draw_progress: { ...drawProgress, remaining_count: 0, next_attempt_count: 0, can_start_new_round: true } }));
  });
  renderEntry();
  expect(await screen.findByText('Bạn đã hoàn thành toàn bộ câu hỏi.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu vòng ôn mới' }));
  expect(window.confirm).toHaveBeenCalledWith(expect.stringMatching(/lịch sử.*giới hạn lượt/i));
  expect(screen.getByRole('button', { name: 'Đang mở lượt…' })).toBeDisabled();
  expect(fetchMock.mock.calls.find(([p]) => p.endsWith('/attempts'))?.[1].body).toBe('{"restart_after_round":1}');
  await act(async () => release(new Response(JSON.stringify({ id: 'returned-attempt' }))));
  await screen.findByText('Lượt làm từ máy chủ');
});

it('blocks a new round when the existing attempt limit has been reached', async () => {
  entryFetch({ ...sharedInfo, used_attempts: 2,
    draw_progress: { ...drawProgress, remaining_count: 0, next_attempt_count: 0, can_start_new_round: false } });
  renderEntry();
  await screen.findByText('Bạn đã dùng hết lượt làm bài.');
  expect(screen.queryByRole('button', { name: 'Bắt đầu vòng ôn mới' })).not.toBeInTheDocument();
});

it('refreshes server progress after exhaustion conflicts without losing the guest name', async () => {
  let refreshed = false;
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path: string) => {
    if (path.endsWith('/me')) return new Response('{}', { status: 401 });
    if (path.endsWith('/attempts')) { refreshed = true; return new Response(JSON.stringify({ code: 'question_pool_exhausted', message: 'Bạn đã hoàn thành toàn bộ câu hỏi.' }), { status: 409 }); }
    return new Response(JSON.stringify({ ...sharedInfo, max_attempts: null, access_mode: 'name_required',
      draw_progress: refreshed ? { ...drawProgress, remaining_count: 0, next_attempt_count: 0, can_start_new_round: true } : drawProgress }));
  }));
  renderEntry();
  fireEvent.change(await screen.findByLabelText('Tên người làm'), { target: { value: 'An' } });
  fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu làm bài' }));
  expect(await screen.findByRole('button', { name: 'Bắt đầu vòng ôn mới' })).toBeEnabled();
  expect(screen.getByLabelText('Tên người làm')).toHaveValue('An');
});
function entryFetch(info: components['schemas']['SharedExamInfo']) {
  const fetchMock = vi.fn().mockImplementation(async (path: string) => {
    if (path === '/api/v1/auth/me') return new Response('{}', { status: 401 });
    if (path === '/api/v1/shared/entry-token') return new Response(JSON.stringify(info));
    if (path === '/api/v1/shared/entry-token/attempts') return new Response(JSON.stringify({ id: 'returned-attempt', resumed: info.has_active_attempt }));
    throw new Error(`Unexpected request: ${path}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
function renderEntry() {
  render(<MemoryRouter initialEntries={['/s/entry-token']}><AuthProvider><Routes>
    <Route path="/s/:token" element={<SharedExamEntry />} />
    <Route path="/attempts/returned-attempt" element={<p>Lượt làm từ máy chủ</p>} />
  </Routes></AuthProvider></MemoryRouter>);
}
it('requires login with a return destination for login_required shared entry', async () => {
  const fetchMock = entryFetch({ ...sharedInfo, access_mode: 'login_required' });
  renderEntry();
  const login = await screen.findByRole('link', { name: 'Đăng nhập để làm bài' });
  const url = new URL(login.getAttribute('href')!, window.location.origin);
  expect(url.pathname).toBe('/login');
  expect(url.searchParams.get('returnTo')).toBe('/s/entry-token');
  expect(screen.queryByRole('button', { name: 'Bắt đầu làm bài' })).not.toBeInTheDocument();
  expect(fetchMock.mock.calls.some(([path]) => path.endsWith('/attempts'))).toBe(false);
});
it('requires a nonblank name and explains browser limits before starting', async () => {
  const fetchMock = entryFetch({ ...sharedInfo, access_mode: 'name_required' });
  renderEntry();
  const input = await screen.findByLabelText('Tên người làm');
  expect(screen.getByText(/giới hạn lượt.*trình duyệt/i)).toBeInTheDocument();
  fireEvent.change(input, { target: { value: '   ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu làm bài' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Vui lòng nhập tên');
  expect(fetchMock.mock.calls.some(([path]) => path.endsWith('/attempts'))).toBe(false);
  fireEvent.change(input, { target: { value: ' An ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu làm bài' }));
  expect(await screen.findByText('Lượt làm từ máy chủ')).toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledWith('/api/v1/shared/entry-token/attempts', expect.objectContaining({ method: 'POST', credentials: 'include', body: JSON.stringify({ taker_display_name: 'An' }) }));
});
it('resumes an anonymous shared attempt through the server without asking for a name', async () => {
  const fetchMock = entryFetch({ ...sharedInfo, has_active_attempt: true, used_attempts: 2 });
  renderEntry();
  fireEvent.click(await screen.findByRole('button', { name: 'Tiếp tục làm bài' }));
  expect(await screen.findByText('Lượt làm từ máy chủ')).toBeInTheDocument();
  expect(screen.queryByLabelText('Tên người làm')).not.toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledWith('/api/v1/shared/entry-token/attempts', expect.objectContaining({ method: 'POST', credentials: 'include', body: '{}' }));
});
it('shows invalid or revoked token errors without offering start', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 404 })));
  renderEntry();
  expect(await screen.findByRole('alert')).toHaveTextContent('Link không hợp lệ, đã tắt hoặc đã được thay thế.');
  expect(screen.queryByRole('button', { name: 'Bắt đầu làm bài' })).not.toBeInTheDocument();
});
it('shows a server quota conflict after an anonymous fresh start', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path: string) => {
    if (path.endsWith('/me')) return new Response('{}', { status: 401 });
    if (path.endsWith('/attempts')) return new Response('{}', { status: 409 });
    return new Response(JSON.stringify(sharedInfo));
  }));
  renderEntry();
  fireEvent.click(await screen.findByRole('button', { name: 'Bắt đầu làm bài' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Bạn có thể đã hết lượt');
  expect(screen.getByRole('button', { name: 'Bắt đầu làm bài' })).toBeEnabled();
});
it('refreshes token metadata and isolates a late previous-token response', async () => {
  let finishOld!: (response: Response) => void;
  const fetchMock = vi.fn().mockImplementation(async (path: string) => {
    if (path.endsWith('/me')) return new Response('{}', { status: 401 });
    if (path.endsWith('/entry-token')) return new Promise<Response>(resolve => { finishOld = resolve; });
    return new Response(JSON.stringify({ ...sharedInfo, token: 'next-token', exam_title: 'Đề mới' }));
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<MemoryRouter initialEntries={['/s/entry-token']}><AuthProvider>
    <Link to="/s/next-token">Mở link khác</Link><Routes><Route path="/s/:token" element={<SharedExamEntry />} /></Routes>
  </AuthProvider></MemoryRouter>);
  await waitFor(() => expect(finishOld).toBeDefined());
  fireEvent.click(screen.getByRole('link', { name: 'Mở link khác' }));
  await screen.findByRole('heading', { name: 'Đề mới' });
  await act(async () => finishOld(new Response(JSON.stringify(sharedInfo))));
  expect(screen.getByRole('heading', { name: 'Đề mới' })).toBeInTheDocument();
  expect(screen.queryByText('Đề chia sẻ')).not.toBeInTheDocument();
});
it('refreshes shared metadata after authentication changes', async () => {
  let signedIn = false;
  const user: components['schemas']['UserView'] = { id: 'user-id', email: 'an@example.com', display_name: 'An', created_at: '2026-12-09T00:00:00Z' };
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path: string) => {
    if (path.endsWith('/me')) return new Response('{}', { status: 401 });
    if (path.endsWith('/login')) { signedIn = true; return new Response(JSON.stringify(user)); }
    return new Response(JSON.stringify({ ...sharedInfo, access_mode: 'login_required', is_authenticated: signedIn }));
  }));
  function Login() { const auth = useAuth(); return <button onClick={() => auth.login({ email: user.email, password: 'test-password' })}>Đổi phiên đăng nhập</button>; }
  render(<MemoryRouter initialEntries={['/s/entry-token']}><AuthProvider><Login /><Routes><Route path="/s/:token" element={<SharedExamEntry />} /></Routes></AuthProvider></MemoryRouter>);
  await screen.findByRole('link', { name: 'Đăng nhập để làm bài' });
  fireEvent.click(screen.getByRole('button', { name: 'Đổi phiên đăng nhập' }));
  expect(await screen.findByRole('button', { name: 'Bắt đầu làm bài' })).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Đăng nhập để làm bài' })).not.toBeInTheDocument();
});
it('creates an absent link, copies its public URL, disables it and rotates the token', async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response('null'))
    .mockResolvedValueOnce(new Response(JSON.stringify(link)))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ...link, is_active: false })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ...link, token: 'new-token' })));
  vi.stubGlobal('fetch', fetchMock);
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  render(<SharePanel examId="exam-id" />);
  expect(screen.getByRole('status')).toHaveTextContent('Đang tải');
  fireEvent.click(await screen.findByRole('button', { name: 'Tạo link chia sẻ' }));
  expect(await screen.findByText('Link đang bật')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Sao chép link' }));
  expect(await screen.findByText('Đã sao chép link.')).toBeInTheDocument();
  expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/s/first-token`);
  fireEvent.click(screen.getByRole('button', { name: 'Tắt link' }));
  expect(await screen.findByText('Link đang tắt')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Đổi link' }));
  expect(await screen.findByDisplayValue(`${window.location.origin}/s/new-token`)).toBeInTheDocument();
  expect(fetchMock.mock.calls.map(([, init]) => [init.method ?? 'GET', init.body])).toEqual([
    ['GET', undefined], ['POST', JSON.stringify({ rotate: false })], ['PATCH', JSON.stringify({ is_active: false })], ['POST', JSON.stringify({ rotate: true })],
  ]);
});
it('loads an existing disabled link and keeps it visible when enabling fails', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ ...link, is_active: false })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'unavailable', message: 'Không thể bật link.' }), { status: 503 })));
  render(<SharePanel examId="exam-id" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Bật link' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Không thể bật link.');
  expect(screen.getByText('Link đang tắt')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Bật link' })).toBeEnabled();
});
