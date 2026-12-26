import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import MyAttempts from '../features/sharing/MyAttempts';
import type { components } from '../api/types';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function show() { render(<MemoryRouter><MyAttempts /></MemoryRouter>); }
it('shows loading followed by an empty personal history', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('[]')));
  show();
  expect(screen.getByRole('status')).toHaveTextContent('Đang tải');
  expect(await screen.findByText('Bạn chưa có lượt làm nào.')).toBeInTheDocument();
});
it('links actual attempt ids even without a valid share token and hides private scores', async () => {
  const active: components['schemas']['MyAttemptSummary'] = {
    id: 'active-id', exam_id: 'exam-id', exam_title: 'Đề đang làm', share_token: null,
    mode: 'practice', state: 'in_progress', started_at: '2026-12-09T00:00:00Z',
    submitted_at: null, show_score: false, score: null, total_questions: 10,
  };
  const rows: components['schemas']['MyAttemptSummary'][] = [active,
    { ...active, id: 'hidden-id', exam_title: 'Đề ẩn điểm', state: 'submitted', score: 9.123 },
    { ...active, id: 'visible-id', exam_title: 'Đề có điểm', state: 'submitted', show_score: true, score: 8 },
    { ...active, id: 'null-id', exam_title: 'Đề chưa có điểm', state: 'expired_submitted', show_score: true },
  ];
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(rows)));
  vi.stubGlobal('fetch', fetchMock);
  show();
  expect(await screen.findByRole('link', { name: 'Tiếp tục làm bài' })).toHaveAttribute('href', '/attempts/active-id');
  expect(screen.getAllByRole('link', { name: 'Xem kết quả' }).map(link => link.getAttribute('href'))).toEqual(['/attempts/hidden-id/result', '/attempts/visible-id/result', '/attempts/null-id/result']);
  expect(screen.queryByText(/9\.123/)).not.toBeInTheDocument();
  expect(screen.getByText('Điểm: 8')).toBeInTheDocument();
  expect(screen.getByText('Hết giờ')).toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledWith('/api/v1/my/attempts', expect.objectContaining({ credentials: 'include' }));
});
it('groups attempts by exam_id and displays attempt count and highest visible score', async () => {
  const base: components['schemas']['MyAttemptSummary'] = {
    id: 'a1', exam_id: 'exam-a', exam_title: 'Đề Giải tích 1', share_token: null,
    mode: 'practice', state: 'submitted', started_at: '2026-12-10T01:00:00Z',
    submitted_at: '2026-12-10T01:20:00Z', show_score: true, score: 5.71, total_questions: 14,
  };
  const rows: components['schemas']['MyAttemptSummary'][] = [
    base,
    { ...base, id: 'a2', started_at: '2026-12-09T01:00:00Z', submitted_at: '2026-12-09T01:15:00Z', score: 4.5 },
    { ...base, id: 'a3', started_at: '2026-12-08T01:00:00Z', submitted_at: '2026-12-08T01:10:00Z', show_score: false, score: 9.5 },
    { ...base, id: 'b1', exam_id: 'exam-b', exam_title: 'Đề Đại số tuyến tính', state: 'in_progress', submitted_at: null, show_score: false, score: null },
  ];
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(rows))));
  show();
  const headings = await screen.findAllByRole('heading', { level: 2 });
  expect(headings.map((h) => h.textContent)).toEqual(['Đề Giải tích 1', 'Đề Đại số tuyến tính']);
  expect(screen.getByText('3 lượt')).toBeInTheDocument();
  expect(screen.getByText('Cao nhất: 5.71')).toBeInTheDocument();
  expect(screen.queryByText(/9\.5/)).not.toBeInTheDocument();
  expect(screen.getByText('1 lượt')).toBeInTheDocument();
});
it('shows a meaningful API error', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 'unavailable', message: 'Không thể tải lịch sử.' }), { status: 503 })));
  show();
  expect(await screen.findByRole('alert')).toHaveTextContent('Không thể tải lịch sử.');
});
