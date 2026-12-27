import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, expect, test, vi } from 'vitest';
import type { components } from '../api/types';
import AttemptResult from '../features/attempts/AttemptResult';
import AttemptRunner from '../features/attempts/AttemptRunner';
import { AuthProvider } from '../features/auth/AuthContext';
import { isCompactChoiceGrid } from '../features/attempts/choiceLayout';

type AttemptSessionView = components['schemas']['AttemptSessionView'];
type AttemptItemView = components['schemas']['AttemptItemView'];
type AttemptResultView = components['schemas']['AttemptResultView'];

const EXAM_ID = '33333333-3333-3333-3333-333333333333';
const VERSION_ID = '44444444-4444-4444-4444-444444444444';
const ATTEMPT_ID = '55555555-5555-5555-5555-555555555555';
const ITEM_1 = '66666666-6666-6666-6666-666666666661';
const CHOICE_A = '77777777-7777-7777-7777-777777777771';
const CHOICE_B = '77777777-7777-7777-7777-777777777772';

function makeSession(overrides: Partial<AttemptSessionView> = {}): AttemptSessionView {
  const now = new Date('2026-12-07T10:00:00Z');
  const expires = new Date('2026-12-07T10:05:00Z');
  return {
    id: ATTEMPT_ID,
    exam_id: EXAM_ID,
    exam_version_id: VERSION_ID,
    exam_title: 'Đề kiểm tra thử',
    mode: 'practice',
    state: 'in_progress',
    resumed: false,
    started_at: now.toISOString(),
    expires_at: expires.toISOString(),
    server_now: now.toISOString(),
    submitted_at: null,
    show_score: true,
    show_correct_answers: true,
    show_explanation: true,
    items: [
      {
        id: ITEM_1,
        order: 0,
        stem: [{ text: '2 + 2 bằng mấy?', bold: false, underline: false }],
        choices: [
          { id: CHOICE_A, label: 'A', content: [{ text: '3', bold: false, underline: false }] },
          { id: CHOICE_B, label: 'B', content: [{ text: '4', bold: false, underline: false }] },
        ],
        selected_choice_id: null,
        shuffle_locked: false,
        checked: false,
        is_correct: null,
        correct_choice_id: null,
        explanation: null,
      },
    ],
    ...overrides,
  };
}

function makeResult(creatorView: boolean): AttemptResultView {
  return {
    id: ATTEMPT_ID,
    exam_id: EXAM_ID,
    exam_title: 'Đề kiểm tra thử',
    mode: 'exam',
    state: 'submitted',
    started_at: '2026-12-07T10:00:00Z',
    submitted_at: '2026-12-07T10:02:00Z',
    duration_seconds: 120,
    total_questions: 1,
    show_score: creatorView,
    score: creatorView ? 10 : null,
    correct_count: creatorView ? 1 : null,
    wrong_count: creatorView ? 0 : null,
    unanswered_count: creatorView ? 0 : null,
    items: [
      {
        id: ITEM_1,
        order: 0,
        stem: [{ text: '2 + 2 bằng mấy?', bold: false, underline: false }],
        choices: [
          { id: CHOICE_A, label: 'A', content: [{ text: '3', bold: false, underline: false }] },
          { id: CHOICE_B, label: 'B', content: [{ text: '4', bold: false, underline: false }] },
        ],
        selected_choice_id: CHOICE_B,
        shuffle_locked: false,
        checked: false,
        is_correct: creatorView ? true : null,
        correct_choice_id: creatorView ? CHOICE_B : null,
        explanation: creatorView
          ? [{ text: 'Vì 2 cộng 2 bằng 4.', bold: false, underline: false }]
          : null,
      },
    ],
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('question drawer jumps to the chosen question without restoring focus to its trigger', async () => {
  const session = makeSession({ expires_at: null });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(session))));
  render(<MemoryRouter initialEntries={[`/attempts/${ATTEMPT_ID}`]}><Routes>
    <Route path="/attempts/:attemptId" element={<AttemptRunner />} />
  </Routes></MemoryRouter>);
  const trigger = await screen.findByRole('button', { name: 'Danh sách câu' });
  trigger.focus();
  fireEvent.click(trigger);
  const drawer = screen.getByRole('dialog', { name: 'Danh sách câu hỏi' });
  fireEvent.click(within(drawer).getByRole('button', { name: 'Đi tới câu 1 (chưa chọn)' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Câu 1' })).toHaveFocus();

  trigger.focus();
  fireEvent.click(trigger);
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(trigger).toHaveFocus();
});

test.each([false, true])('rapid A then B serializes server writes and ignores stale failure=%s before submitting', async failFirst => {
  const session = makeSession({ mode: 'exam', expires_at: null });
  const writes: components['schemas']['SaveAnswerRequest'][] = [];
  const resolveWrites: ((response: Response) => void)[] = [];
  let serverChoice: string | null = null;
  let submittedChoice: string | null = null;
  let submits = 0;
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === `/api/v1/attempts/${ATTEMPT_ID}`) return new Response(JSON.stringify(session));
    if (path.endsWith(`/answers/${ITEM_1}`)) {
      const body: components['schemas']['SaveAnswerRequest'] = JSON.parse(String(init?.body));
      writes.push(body);
      const response = await new Promise<Response>(resolve => { resolveWrites.push(resolve); });
      if (response.ok) serverChoice = body.selected_choice_id ?? null;
      return response;
    }
    if (path.endsWith('/submit')) {
      submits += 1; submittedChoice = serverChoice;
      return new Response(JSON.stringify(makeResult(false)));
    }
    throw new Error(`Unexpected request: ${path}`);
  }));
  render(<MemoryRouter initialEntries={[`/attempts/${ATTEMPT_ID}`]}><Routes>
    <Route path="/attempts/:attemptId" element={<AttemptRunner />} />
    <Route path="/attempts/:attemptId/result" element={<p>Đã nộp lượt</p>} />
  </Routes></MemoryRouter>);
  fireEvent.click(await screen.findByRole('radio', { name: /A\. 3/i }));
  await waitFor(() => expect(writes).toHaveLength(1));
  fireEvent.click(screen.getByRole('radio', { name: /B\. 4/i }));
  expect(screen.getByRole('radio', { name: /B\. 4/i })).toBeChecked();
  expect(writes).toEqual([{ selected_choice_id: CHOICE_A }]);
  await act(async () => resolveWrites[0](failFirst
    ? new Response(JSON.stringify({ code: 'save_failed', message: 'Lỗi lưu cũ.' }), { status: 500 })
    : new Response(JSON.stringify({ ...session.items[0], selected_choice_id: CHOICE_A }))));
  await waitFor(() => expect(writes).toEqual([{ selected_choice_id: CHOICE_A }, { selected_choice_id: CHOICE_B }]));
  expect(screen.getByRole('radio', { name: /B\. 4/i })).toBeChecked();
  expect(screen.queryByText('Lỗi lưu cũ.')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Nộp bài' }));
  expect(submits).toBe(0);
  await act(async () => resolveWrites[1](new Response(JSON.stringify({ ...session.items[0], selected_choice_id: CHOICE_B }))));
  expect(await screen.findByText('Đã nộp lượt')).toBeInTheDocument();
  expect(submits).toBe(1);
  expect(submittedChoice).toBe(CHOICE_B);
  expect(serverChoice).toBe(CHOICE_B);
});

test('failed latest answer blocks grading until an explicit retry succeeds', async () => {
  const session = makeSession({ expires_at: null });
  let fail = true;
  let checks = 0;
  let submits = 0;
  const fetchMock = vi.fn().mockImplementation(async (path: string) => {
    if (path === `/api/v1/attempts/${ATTEMPT_ID}`) return new Response(JSON.stringify(session));
    if (path.endsWith(`/answers/${ITEM_1}`)) return fail
      ? new Response(JSON.stringify({ code: 'save_failed', message: 'Lưu thất bại.' }), { status: 500 })
      : new Response(JSON.stringify({ ...session.items[0], selected_choice_id: CHOICE_B }));
    if (path.endsWith('/check')) { checks += 1; return new Response(JSON.stringify({ ...session.items[0], selected_choice_id: CHOICE_B, checked: true })); }
    if (path.endsWith('/submit')) { submits += 1; return new Response(JSON.stringify(makeResult(false))); }
    throw new Error(`Unexpected request: ${path}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<MemoryRouter initialEntries={[`/attempts/${ATTEMPT_ID}`]}><Routes><Route path="/attempts/:attemptId" element={<AttemptRunner />} /></Routes></MemoryRouter>);
  fireEvent.click(await screen.findByRole('radio', { name: /B\. 4/i }));
  await screen.findByText('Lỗi lưu');
  fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra câu này' }));
  fireEvent.click(screen.getByRole('button', { name: 'Nộp bài' }));
  await act(async () => {});
  expect(checks).toBe(0);
  expect(submits).toBe(0);
  fail = false;
  fireEvent.click(screen.getByRole('button', { name: 'Thử lưu lại' }));
  expect(await screen.findByText('Đã lưu')).toBeInTheDocument();
  expect(screen.queryByText('Lưu thất bại.')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra câu này' }));
  await waitFor(() => expect(checks).toBe(1));
});

test.each([false, true])('route change/unmount=%s ignores an old save and drops its obsolete queued choice', async unmount => {
  const oldSession = makeSession({ expires_at: null });
  const nextSession = makeSession({ id: 'next-attempt', expires_at: null, exam_title: 'Lượt mới' });
  let finishOld!: (response: Response) => void;
  const writes: string[] = [];
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      writes.push(path);
      return new Promise<Response>(resolve => { finishOld = resolve; });
    }
    return new Response(JSON.stringify(path.endsWith('/next-attempt') ? nextSession : oldSession));
  }));
  const view = render(<MemoryRouter initialEntries={[`/attempts/${ATTEMPT_ID}`]}>
    <Link to="/attempts/next-attempt">Mở lượt mới</Link>
    <Routes><Route path="/attempts/:attemptId" element={<AttemptRunner />} /></Routes>
  </MemoryRouter>);
  fireEvent.click(await screen.findByRole('radio', { name: /A\. 3/i }));
  await waitFor(() => expect(writes).toHaveLength(1));
  fireEvent.click(screen.getByRole('radio', { name: /B\. 4/i }));
  if (unmount) {
    view.unmount();
    await act(async () => finishOld(new Response(JSON.stringify({ ...oldSession.items[0], selected_choice_id: CHOICE_A }))));
    expect(writes).toEqual([`/api/v1/attempts/${ATTEMPT_ID}/answers/${ITEM_1}`]);
    return;
  }
  fireEvent.click(screen.getByRole('link', { name: 'Mở lượt mới' }));
  await screen.findByRole('heading', { name: 'Lượt mới' });
  await act(async () => finishOld(new Response(JSON.stringify({ ...oldSession.items[0], selected_choice_id: CHOICE_A }))));
  expect(writes).toEqual([`/api/v1/attempts/${ATTEMPT_ID}/answers/${ITEM_1}`]);
  expect(screen.getByRole('radio', { name: /A\. 3/i })).not.toBeChecked();
  expect(screen.getByRole('radio', { name: /B\. 4/i })).not.toBeChecked();
  expect(screen.queryByText('Đã lưu')).not.toBeInTheDocument();
});

test('changing result id resets creator mode before fetching the next result', async () => {
  const requested: string[] = [];
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path: string) => {
    requested.push(path);
    if (path === `/api/v1/exams/${EXAM_ID}/attempts`) {
      const metadata: components['schemas']['AttemptSummary'] = {
        id: ATTEMPT_ID, exam_id: EXAM_ID, exam_version_id: VERSION_ID, state: 'submitted', is_creator_attempt: true,
        started_at: '2026-12-07T10:00:00Z', expires_at: null, submitted_at: null, total_questions: 1, show_score: true, score: 10, correct_count: 1,
      };
      return new Response(JSON.stringify([metadata]));
    }
    return new Response(JSON.stringify({ ...makeResult(path.endsWith('/creator-result')), id: path.includes('/next-result/') ? 'next-result' : ATTEMPT_ID }));
  }));
  render(<MemoryRouter initialEntries={[`/attempts/${ATTEMPT_ID}/result`]}>
    <Link to="/attempts/next-result/result">Mở kết quả khác</Link>
    <Routes><Route path="/attempts/:attemptId/result" element={<AttemptResult />} /></Routes>
  </MemoryRouter>);
  fireEvent.click(await screen.findByRole('tab', { name: 'Góc nhìn người tạo đề' }));
  await screen.findByTestId('result-score');
  fireEvent.click(screen.getByRole('link', { name: 'Mở kết quả khác' }));
  await waitFor(() => expect(requested).toContain('/api/v1/attempts/next-result/result'));
  expect(requested).not.toContain('/api/v1/attempts/next-result/creator-result');
  expect(screen.queryByTestId('result-score')).not.toBeInTheDocument();
});

test('AttemptRunner tự lưu đáp án với trạng thái Đang lưu / Đã lưu / Lỗi và cho phép kiểm tra câu ở chế độ luyện tập', async () => {
  const session = makeSession({ mode: 'practice', expires_at: null });
  let resolveSave!: (res: Response) => void;
  let saveCallCount = 0;

  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation((input: string, init?: RequestInit) => {
      if (input === `/api/v1/attempts/${ATTEMPT_ID}` && (!init?.method || init.method === 'GET')) {
        return Promise.resolve(new Response(JSON.stringify(session)));
      }
      if (input === `/api/v1/attempts/${ATTEMPT_ID}/answers/${ITEM_1}` && init?.method === 'PUT') {
        saveCallCount += 1;
        if (saveCallCount === 1) {
          return new Promise<Response>((resolve) => {
            resolveSave = resolve;
          });
        }
        if (saveCallCount > 2) return Promise.resolve(new Response(JSON.stringify({ ...session.items[0], selected_choice_id: CHOICE_A })));
        return Promise.resolve(
          new Response(
            JSON.stringify({ code: 'save_failed', message: 'Lỗi máy chủ khi lưu.', details: null }),
            { status: 500 },
          ),
        );
      }
      if (input === `/api/v1/attempts/${ATTEMPT_ID}/items/${ITEM_1}/check` && init?.method === 'POST') {
        const checkedItem: AttemptItemView = {
          ...session.items[0],
          selected_choice_id: CHOICE_A,
          checked: true,
          is_correct: false,
          correct_choice_id: CHOICE_B,
          explanation: [{ text: 'Vì 2 cộng 2 bằng 4.', bold: false, underline: false }],
        };
        return Promise.resolve(new Response(JSON.stringify(checkedItem)));
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 404 }));
    }),
  );

  render(
    <MemoryRouter initialEntries={[`/attempts/${ATTEMPT_ID}`]}>
      <Routes>
        <Route path="/attempts/:attemptId" element={<AttemptRunner />} />
      </Routes>
    </MemoryRouter>,
  );

  expect(await screen.findByText('2 + 2 bằng mấy?')).toBeInTheDocument();
  expect(screen.getByText('Câu 1')).toBeInTheDocument();
  expect(screen.queryByText('Câu 0')).not.toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Câu 1' })).toBeInTheDocument();
  expect(screen.getByRole('radiogroup', { name: 'Các lựa chọn câu 1' })).toBeInTheDocument();
  expect(document.querySelectorAll('.attempt-choice-content')).toHaveLength(2);
  expect(screen.getByRole('button', { name: /Kiểm tra câu này/i })).toBeInTheDocument();

  const q1 = screen.getByRole('region', { name: 'Câu 1' });
  const choiceBRadio = screen.getByRole('radio', { name: /B\. 4/i });
  fireEvent.click(choiceBRadio);
  expect(within(q1).getByText(/Đang lưu/i)).toBeInTheDocument();

  resolveSave(
    new Response(
      JSON.stringify({
        ...session.items[0],
        selected_choice_id: CHOICE_B,
      } satisfies AttemptItemView),
    ),
  );
  expect(await within(q1).findByText(/Đã lưu/i)).toBeInTheDocument();

  // Trigger a second click that fails to verify Error state
  fireEvent.click(screen.getByRole('radio', { name: /A\. 3/i }));
  expect(await screen.findByText('Lỗi lưu')).toBeInTheDocument();

  // Check practice item
  fireEvent.click(screen.getByRole('button', { name: /Kiểm tra câu này/i }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Vui lòng thử lưu lại');
  expect(screen.queryByText(/Vì 2 cộng 2 bằng 4\./i)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Thử lưu lại' }));
  expect(await screen.findByText('Đã lưu')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Kiểm tra câu này/i }));
  expect(await screen.findByText(/Vì 2 cộng 2 bằng 4\./i)).toBeInTheDocument();
});

test('AttemptRunner chế độ kiểm tra không hiện nút kiểm tra câu và hiển thị đồng hồ từ expires_at không reset khi remount', async () => {
  const session = makeSession({
    mode: 'exam',
    server_now: '2026-12-07T10:02:00Z',
    expires_at: '2026-12-07T10:05:00Z',
  });

  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation((input: string) => {
      if (input === `/api/v1/attempts/${ATTEMPT_ID}`) {
        return Promise.resolve(new Response(JSON.stringify(session)));
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 404 }));
    }),
  );

  const { unmount } = render(
    <MemoryRouter initialEntries={[`/attempts/${ATTEMPT_ID}`]}>
      <Routes>
        <Route path="/attempts/:attemptId" element={<AttemptRunner />} />
      </Routes>
    </MemoryRouter>,
  );

  expect(await screen.findByText('2 + 2 bằng mấy?')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Kiểm tra câu này/i })).not.toBeInTheDocument();
  expect(screen.getByTestId('attempt-timer')).toHaveTextContent('03:00');

  // Remount with updated server_now closer to expires_at -> timer reflects remaining time, never resets to 05:00
  unmount();
  const resumedSession = makeSession({
    mode: 'exam',
    resumed: true,
    server_now: '2026-12-07T10:03:30Z',
    expires_at: '2026-12-07T10:05:00Z',
  });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation((input: string) => {
      if (input === `/api/v1/attempts/${ATTEMPT_ID}`) {
        return Promise.resolve(new Response(JSON.stringify(resumedSession)));
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 404 }));
    }),
  );

  render(
    <MemoryRouter initialEntries={[`/attempts/${ATTEMPT_ID}`]}>
      <Routes>
        <Route path="/attempts/:attemptId" element={<AttemptRunner />} />
      </Routes>
    </MemoryRouter>,
  );

  expect(await screen.findByTestId('attempt-timer')).toHaveTextContent('01:30');
});

test.each([401, 403])('ordinary taker result hides owner navigation when owner metadata returns %s', async status => {
  const fetchMock = vi.fn().mockImplementation(async (path: string) => {
    if (path === `/api/v1/attempts/${ATTEMPT_ID}/result`) return new Response(JSON.stringify(makeResult(false)));
    if (path === `/api/v1/exams/${EXAM_ID}/attempts`) return new Response('{}', { status });
    throw new Error(`Unexpected request: ${path}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<MemoryRouter initialEntries={[{ pathname: `/attempts/${ATTEMPT_ID}/result`, state: { returnTo: '/s/entry-token', isCreator: true } }]}>
    <Routes><Route path="/attempts/:attemptId/result" element={<AttemptResult />} /></Routes>
  </MemoryRouter>);
  await screen.findByText('Đề kiểm tra thử');
  expect(screen.queryByRole('tablist', { name: 'Góc nhìn kết quả' })).not.toBeInTheDocument();
  expect(screen.queryByRole('tab', { name: /Góc nhìn người làm/i })).not.toBeInTheDocument();
  expect(screen.queryByRole('tab', { name: /Góc nhìn người tạo đề/i })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Quay lại trang đề' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Quay lại đề chia sẻ' })).toHaveAttribute('href', '/s/entry-token');
  expect(screen.queryByTestId('result-score')).not.toBeInTheDocument();
  expect(fetchMock.mock.calls.some(([path]) => path.endsWith('/creator-result'))).toBe(false);
});

test('direct guest result has a public fallback instead of an inaccessible creator exam link', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path: string) => path.endsWith('/result')
    ? new Response(JSON.stringify(makeResult(false))) : new Response('{}', { status: 401 })));
  render(<MemoryRouter initialEntries={[`/attempts/${ATTEMPT_ID}/result`]}><Routes>
    <Route path="/attempts/:attemptId/result" element={<AttemptResult />} />
  </Routes></MemoryRouter>);
  await screen.findByText('Đề kiểm tra thử');
  expect(screen.queryByRole('link', { name: 'Quay lại trang đề' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Đăng nhập' })).toHaveAttribute('href', '/login');
});

test('shared guest runner preserves its public return destination after submission', async () => {
  const session = makeSession({ expires_at: null, items: [] });
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path: string) => {
    if (path === `/api/v1/attempts/${ATTEMPT_ID}`) return new Response(JSON.stringify(session));
    if (path.endsWith('/submit') || path.endsWith('/result')) return new Response(JSON.stringify(makeResult(false)));
    return new Response('{}', { status: 401 });
  }));
  render(<MemoryRouter initialEntries={[{ pathname: `/attempts/${ATTEMPT_ID}`, state: { returnTo: '/s/entry-token' } }]}><Routes>
    <Route path="/attempts/:attemptId" element={<AttemptRunner />} />
    <Route path="/attempts/:attemptId/result" element={<AttemptResult />} />
  </Routes></MemoryRouter>);
  expect(await screen.findByRole('link', { name: 'Quay lại' })).toHaveAttribute('href', '/s/entry-token');
  fireEvent.click(screen.getByRole('button', { name: 'Nộp bài' }));
  expect(await screen.findByRole('link', { name: 'Quay lại đề chia sẻ' })).toHaveAttribute('href', '/s/entry-token');
  expect(screen.queryByRole('tab', { name: 'Góc nhìn người tạo đề' })).not.toBeInTheDocument();
});

test('AttemptResult ẩn điểm khi show_score=false ở góc nhìn người làm và cho chuyển sang góc nhìn chủ đề', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation((input: string) => {
      if (input === `/api/v1/attempts/${ATTEMPT_ID}/result`) {
        return Promise.resolve(new Response(JSON.stringify(makeResult(false))));
      }
      if (input === `/api/v1/attempts/${ATTEMPT_ID}/creator-result`) {
        return Promise.resolve(new Response(JSON.stringify(makeResult(true))));
      }
      if (input === `/api/v1/exams/${EXAM_ID}/attempts`) {
        const metadata: components['schemas']['AttemptSummary'] = {
          id: ATTEMPT_ID, exam_id: EXAM_ID, exam_version_id: VERSION_ID, state: 'submitted',
          is_creator_attempt: true, started_at: '2026-12-07T10:00:00Z', expires_at: null,
          submitted_at: '2026-12-07T10:02:00Z', total_questions: 1, show_score: true, score: 10, correct_count: 1,
        };
        return Promise.resolve(new Response(JSON.stringify([metadata])));
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 404 }));
    }),
  );

  render(
    <MemoryRouter initialEntries={[`/attempts/${ATTEMPT_ID}/result`]}>
      <Routes>
        <Route path="/attempts/:attemptId/result" element={<AttemptResult />} />
      </Routes>
    </MemoryRouter>,
  );

  expect(await screen.findByText(/Đề kiểm tra thử/i)).toBeInTheDocument();
  expect(screen.getByText('Câu 1')).toBeInTheDocument();
  expect(screen.queryByText('Câu 0')).not.toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Kết quả câu 1' })).toBeInTheDocument();
  expect(document.querySelectorAll('.attempt-choice-content')).toHaveLength(2);
  expect(screen.queryByTestId('result-score')).not.toBeInTheDocument();
  expect(screen.getByText(/ẩn điểm/i)).toBeInTheDocument();

  const creatorTab = await screen.findByRole('tab', { name: /Góc nhìn người tạo đề/i });
  expect(screen.getByRole('tab', { name: /Góc nhìn người làm/i })).toBeInTheDocument();
  fireEvent.click(creatorTab);

  await waitFor(() => {
    expect(screen.getByTestId('result-score')).toHaveTextContent('10');
  });
  expect(screen.getByText(/Vì 2 cộng 2 bằng 4\./i)).toBeInTheDocument();
});

test('FocusShell hides rail/bottom-nav and clicking choice image opens Modal without selecting radio', async () => {
  const session = makeSession({
    expires_at: null,
    items: [
      {
        id: ITEM_1,
        order: 0,
        stem: [{ text: 'Chọn hình đúng?', bold: false, underline: false }],
        choices: [
          {
            id: CHOICE_A,
            label: 'A',
            content: [{ text: 'Hình A', bold: false, underline: false }],
            images: [{ asset_id: 'img-1', alt: 'Ảnh lựa chọn A' }],
          },
          {
            id: CHOICE_B,
            label: 'B',
            content: [{ text: 'Hình B', bold: false, underline: false }],
          },
        ],
        selected_choice_id: null,
        shuffle_locked: false,
        checked: false,
        is_correct: null,
        correct_choice_id: null,
        explanation: null,
      },
    ],
  });

  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(session)));
  vi.stubGlobal('fetch', fetchMock);

  const { container } = render(
    <MemoryRouter initialEntries={[`/attempts/${ATTEMPT_ID}`]}>
      <Routes>
        <Route path="/attempts/:attemptId" element={<AttemptRunner />} />
      </Routes>
    </MemoryRouter>,
  );

  await screen.findByText('Chọn hình đúng?');
  expect(container.querySelector('.focus-shell')).toBeInTheDocument();
  expect(container.querySelector('.rail')).toBeNull();
  expect(container.querySelector('.bottom-nav')).toBeNull();
  expect(container.querySelector('#focus-actions.focus-actions')).toBeInTheDocument();
  expect(container.querySelector('.attempt-grid')).toBeInTheDocument();

  const imgBtn = screen.getByRole('button', { name: 'Xem lớn: Ảnh lựa chọn A' });
  fireEvent.click(imgBtn);

  expect(screen.getByRole('dialog', { name: 'Ảnh lựa chọn A' })).toBeInTheDocument();
  expect(screen.getByRole('radio', { name: /A\.\s*Hình A/i })).not.toBeChecked();
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
});

test('AttemptResult hides retry-wrong button when can_retry_wrong is false or retry_wrong_count is 0', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path === `/api/v1/attempts/${ATTEMPT_ID}/result`) {
        return new Response(
          JSON.stringify({
            ...makeResult(true),
            can_retry_wrong: false,
            retry_wrong_count: 0,
          }),
        );
      }
      return new Response('{}', { status: 401 });
    }),
  );

  render(
    <MemoryRouter initialEntries={[`/attempts/${ATTEMPT_ID}/result`]}>
      <Routes>
        <Route path="/attempts/:attemptId/result" element={<AttemptResult />} />
      </Routes>
    </MemoryRouter>,
  );

  await screen.findByText('Đề kiểm tra thử');
  expect(screen.queryByRole('button', { name: /Làm lại .* câu sai/i })).not.toBeInTheDocument();
});

test('AttemptResult retries wrong questions, shows loading state, and navigates to the new attempt', async () => {
  let resolveRetry!: (res: Response) => void;
  const fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === `/api/v1/attempts/${ATTEMPT_ID}/result`) {
      return new Response(
        JSON.stringify({
          ...makeResult(true),
          wrong_count: 2,
          unanswered_count: 1,
          can_retry_wrong: true,
          retry_wrong_count: 3,
        }),
      );
    }
    if (path === `/api/v1/attempts/${ATTEMPT_ID}/retry-wrong` && init?.method === 'POST') {
      return new Promise<Response>((resolve) => {
        resolveRetry = resolve;
      });
    }
    return new Response('{}', { status: 401 });
  });
  vi.stubGlobal('fetch', fetchMock);

  render(
    <MemoryRouter initialEntries={[`/attempts/${ATTEMPT_ID}/result`]}>
      <Routes>
        <Route path="/attempts/:attemptId/result" element={<AttemptResult />} />
        <Route path="/attempts/retry-attempt-id" element={<p>Đã mở lượt làm lại</p>} />
      </Routes>
    </MemoryRouter>,
  );

  const retryBtn = await screen.findByRole('button', { name: 'Làm lại 3 câu sai' });
  fireEvent.click(retryBtn);

  expect(screen.getByRole('button', { name: 'Đang tạo lượt ôn…' })).toBeDisabled();
  await act(async () => {
    resolveRetry(new Response(JSON.stringify(makeSession({ id: 'retry-attempt-id' }))));
  });

  expect(await screen.findByText('Đã mở lượt làm lại')).toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledWith(
    `/api/v1/attempts/${ATTEMPT_ID}/retry-wrong`,
    expect.objectContaining({ method: 'POST' }),
  );
});

test('AttemptResult displays ApiError alert when retry-wrong is blocked', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path === `/api/v1/attempts/${ATTEMPT_ID}/result`) {
        return new Response(
          JSON.stringify({
            ...makeResult(true),
            can_retry_wrong: true,
            retry_wrong_count: 2,
          }),
        );
      }
      if (path === `/api/v1/attempts/${ATTEMPT_ID}/retry-wrong` && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            code: 'active_attempt_exists',
            message: 'Bạn đang có lượt làm bài chưa hoàn thành.',
          }),
          { status: 409 },
        );
      }
      return new Response('{}', { status: 401 });
    }),
  );

  render(
    <MemoryRouter initialEntries={[`/attempts/${ATTEMPT_ID}/result`]}>
      <Routes>
        <Route path="/attempts/:attemptId/result" element={<AttemptResult />} />
      </Routes>
    </MemoryRouter>,
  );

  fireEvent.click(await screen.findByRole('button', { name: 'Làm lại 2 câu sai' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Bạn đang có lượt làm bài chưa hoàn thành.',
  );
  expect(screen.getByRole('button', { name: 'Làm lại 2 câu sai' })).toBeEnabled();
});

test('AttemptRunner does not render Khóa đảo lựa chọn badge even when item.shuffle_locked is true', async () => {
  const base = makeSession({ expires_at: null });
  const session = makeSession({
    expires_at: null,
    items: [{ ...base.items[0], shuffle_locked: true }],
  });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(session))));

  render(
    <MemoryRouter initialEntries={[`/attempts/${ATTEMPT_ID}`]}>
      <Routes>
        <Route path="/attempts/:attemptId" element={<AttemptRunner />} />
      </Routes>
    </MemoryRouter>,
  );

  expect(await screen.findByText('2 + 2 bằng mấy?')).toBeInTheDocument();
  expect(screen.queryByText('Khóa đảo lựa chọn')).not.toBeInTheDocument();
});

test.each([false, true])(
  'AttemptRunner initializes from initialSession (resumed=%s) without redundant GET',
  async (resumed) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const session = makeSession({
      resumed,
      server_now: '2026-12-07T10:00:00Z',
      expires_at: '2026-12-07T10:02:00Z',
    });

    render(
      <MemoryRouter
        initialEntries={[
          { pathname: `/attempts/${ATTEMPT_ID}`, state: { initialSession: session } },
        ]}
      >
        <Routes>
          <Route path="/attempts/:attemptId" element={<AttemptRunner />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('2 + 2 bằng mấy?')).toBeInTheDocument();
    expect(screen.getByTestId('attempt-timer')).toHaveTextContent('02:00');
    expect(fetchMock).not.toHaveBeenCalled();
    if (resumed) {
      expect(screen.getByText('Đang tiếp tục lượt cũ')).toBeInTheDocument();
    } else {
      expect(screen.queryByText('Đang tiếp tục lượt cũ')).not.toBeInTheDocument();
    }
  },
);

test('isCompactChoiceGrid returns true for >= 2 short plain choices and false for long, multiline, image, or block math choices', () => {
  const shortChoices = [
    { content: [{ text: '  x = 1  ', bold: false, underline: false }] },
    { content: [{ text: 'x = 2', bold: false, underline: false }] },
    { content: [{ text: 'x = 3', bold: false, underline: false }] },
    { content: [{ text: 'a'.repeat(45), bold: false, underline: false }] },
  ];
  expect(isCompactChoiceGrid(shortChoices)).toBe(true);
  expect(isCompactChoiceGrid([shortChoices[0]])).toBe(false);
  expect(
    isCompactChoiceGrid([
      shortChoices[0],
      { content: [{ text: 'a'.repeat(46), bold: false, underline: false }] },
    ]),
  ).toBe(false);
  expect(
    isCompactChoiceGrid([
      shortChoices[0],
      { content: [{ text: 'dòng 1\ndòng 2', bold: false, underline: false }] },
    ]),
  ).toBe(false);
  expect(
    isCompactChoiceGrid([
      shortChoices[0],
      {
        content: [{ text: 'Hình A', bold: false, underline: false }],
        images: [{ asset_id: 'img-1', alt: 'Ảnh A' }],
      },
    ]),
  ).toBe(false);
  expect(
    isCompactChoiceGrid([
      shortChoices[0],
      { content: [{ text: '$$\\frac{1}{2}$$', bold: false, underline: false }] },
    ]),
  ).toBe(false);
  expect(
    isCompactChoiceGrid([
      shortChoices[0],
      { content: [{ text: '\\begin{pmatrix}1 & 0\\end{pmatrix}', bold: false, underline: false }] },
    ]),
  ).toBe(false);
});

test('AttemptRunner and AttemptResult apply .choice-list-grid and .choice-key for compact choices and 1-column .stack-sm for long choices', async () => {
  const compactChoices = [
    { id: CHOICE_A, label: 'A', content: [{ text: '3', bold: false, underline: false }] },
    { id: CHOICE_B, label: 'B', content: [{ text: '4', bold: false, underline: false }] },
  ];
  const longChoices = [
    {
      id: '77777777-7777-7777-7777-777777777773',
      label: 'A',
      content: [{ text: 'Phương án rất dài vượt quá 45 ký tự để kiểm tra xếp 1 cột dọc', bold: false, underline: false }],
    },
    {
      id: '77777777-7777-7777-7777-777777777774',
      label: 'B',
      content: [{ text: 'Ngắn', bold: false, underline: false }],
    },
  ];

  const session = makeSession({
    expires_at: null,
    items: [
      { ...makeSession().items[0], id: ITEM_1, order: 0, choices: compactChoices },
      { ...makeSession().items[0], id: '66666666-6666-6666-6666-666666666662', order: 1, choices: longChoices },
    ],
  });

  const runnerRender = render(
    <MemoryRouter initialEntries={[{ pathname: `/attempts/${ATTEMPT_ID}`, state: { initialSession: session } }]}>
      <Routes>
        <Route path="/attempts/:attemptId" element={<AttemptRunner />} />
      </Routes>
    </MemoryRouter>,
  );

  const runnerQ1Group = await screen.findByRole('radiogroup', { name: 'Các lựa chọn câu 1' });
  const runnerQ2Group = screen.getByRole('radiogroup', { name: 'Các lựa chọn câu 2' });
  expect(runnerQ1Group).toHaveClass('choice-list-grid');
  expect(runnerQ2Group).toHaveClass('stack-sm');
  expect(runnerQ2Group).not.toHaveClass('choice-list-grid');
  expect(runnerQ1Group.querySelectorAll('.choice-key')).toHaveLength(2);
  runnerRender.unmount();

  const resultView: AttemptResultView = {
    ...makeResult(true),
    total_questions: 2,
    items: [
      { ...makeResult(true).items[0], id: ITEM_1, order: 0, choices: compactChoices },
      {
        ...makeResult(true).items[0],
        id: '66666666-6666-6666-6666-666666666662',
        order: 1,
        choices: longChoices,
        selected_choice_id: longChoices[0].id,
        correct_choice_id: longChoices[1].id,
        is_correct: false,
      },
    ],
  };

  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path === `/api/v1/attempts/${ATTEMPT_ID}/result`) {
        return new Response(JSON.stringify(resultView));
      }
      return new Response('{}', { status: 401 });
    }),
  );

  render(
    <MemoryRouter initialEntries={[`/attempts/${ATTEMPT_ID}/result`]}>
      <Routes>
        <Route path="/attempts/:attemptId/result" element={<AttemptResult />} />
      </Routes>
    </MemoryRouter>,
  );

  const resultQ1 = await screen.findByRole('region', { name: 'Kết quả câu 1' });
  const resultQ2 = screen.getByRole('region', { name: 'Kết quả câu 2' });
  expect(resultQ1.querySelector('ul')).toHaveClass('clean-choices', 'choice-list-grid');
  expect(resultQ2.querySelector('ul')).toHaveClass('clean-choices', 'stack-sm');
  expect(resultQ2.querySelector('ul')).not.toHaveClass('choice-list-grid');
  expect(resultQ1.querySelectorAll('.choice-key')).toHaveLength(2);
});

test('AttemptRunner and AttemptResult hide Đăng nhập in local authMode and render inline explanation math & sliding tab pill', async () => {
  const session = makeSession({ expires_at: null });
  const expAssetId = 'aaaaaaaa-1111-2222-3333-444444444444';
  const resultWithMathExp: AttemptResultView = {
    ...makeResult(true),
    items: [
      {
        ...makeResult(true).items[0],
        explanation: [{ text: `Biến đổi [[img:${expAssetId}]] = 4.`, bold: false, underline: false }],
      },
    ],
  };

  let ownerAttemptsStatus = 403;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path === '/api/v1/auth/me') {
        return new Response(
          JSON.stringify({ id: 'local-u', email: 'local@triemngac.local', display_name: 'Cục bộ' }),
        );
      }
      if (path === `/api/v1/attempts/${ATTEMPT_ID}`) {
        return new Response(JSON.stringify(session));
      }
      if (path === `/api/v1/attempts/${ATTEMPT_ID}/result` || path === `/api/v1/attempts/${ATTEMPT_ID}/creator-result`) {
        return new Response(JSON.stringify(resultWithMathExp));
      }
      if (path === `/api/v1/exams/${EXAM_ID}/attempts`) {
        if (ownerAttemptsStatus !== 200) return new Response('{}', { status: ownerAttemptsStatus });
        const metadata: components['schemas']['AttemptSummary'] = {
          id: ATTEMPT_ID, exam_id: EXAM_ID, exam_version_id: VERSION_ID, state: 'submitted',
          is_creator_attempt: true, started_at: '2026-12-07T10:00:00Z', expires_at: null,
          submitted_at: '2026-12-07T10:02:00Z', total_questions: 1, show_score: true, score: 10, correct_count: 1,
        };
        return new Response(JSON.stringify([metadata]));
      }
      return new Response('{}', { status: 404 });
    }),
  );

  const runnerView = render(
    <AuthProvider>
      <MemoryRouter initialEntries={[`/attempts/${ATTEMPT_ID}`]}>
        <Routes>
          <Route path="/attempts/:attemptId" element={<AttemptRunner />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );

  expect(await screen.findByRole('link', { name: 'Quay lại' })).toHaveAttribute('href', `/exams/${EXAM_ID}`);
  expect(screen.queryByRole('link', { name: 'Đăng nhập' })).not.toBeInTheDocument();
  runnerView.unmount();

  const nonOwnerResultView = render(
    <AuthProvider>
      <MemoryRouter initialEntries={[`/attempts/${ATTEMPT_ID}/result`]}>
        <Routes>
          <Route path="/attempts/:attemptId/result" element={<AttemptResult />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );

  expect(await screen.findByRole('link', { name: 'Kho câu hỏi' })).toHaveAttribute('href', '/banks');
  expect(screen.queryByRole('link', { name: 'Đăng nhập' })).not.toBeInTheDocument();
  const expImg = screen.getByAltText('Công thức toán học');
  expect(expImg).toHaveAttribute('src', `/api/v1/attempts/${ATTEMPT_ID}/items/${ITEM_1}/images/${expAssetId}`);
  nonOwnerResultView.unmount();

  ownerAttemptsStatus = 200;
  render(
    <AuthProvider>
      <MemoryRouter initialEntries={[`/attempts/${ATTEMPT_ID}/result`]}>
        <Routes>
          <Route path="/attempts/:attemptId/result" element={<AttemptResult />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );

  const takerTab = await screen.findByRole('tab', { name: 'Góc nhìn người làm' });
  const creatorTab = screen.getByRole('tab', { name: 'Góc nhìn người tạo đề' });
  expect(takerTab.querySelector('.seg-indicator-pill')).toBeInTheDocument();
  fireEvent.click(creatorTab);
  await waitFor(() => expect(creatorTab.querySelector('.seg-indicator-pill')).toBeInTheDocument());
});

test.each([
  { returnTo: `/exams/${EXAM_ID}`, resultLabel: 'Quay lại trang đề' },
  { returnTo: '/banks/11111111-1111-1111-1111-111111111111/exams', resultLabel: 'Quay lại danh sách đề' },
  { returnTo: '/my-attempts', resultLabel: 'Lượt làm của tôi' },
])('AttemptRunner and AttemptResult preserve returnTo=$returnTo with contextual back label', async ({ returnTo, resultLabel }) => {
  const session = makeSession({ expires_at: null, items: [] });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path === `/api/v1/attempts/${ATTEMPT_ID}`) return new Response(JSON.stringify(session));
      if (path.endsWith('/submit') || path.endsWith('/result')) return new Response(JSON.stringify(makeResult(true)));
      if (path === `/api/v1/exams/${EXAM_ID}/attempts`) {
        const metadata: components['schemas']['AttemptSummary'] = {
          id: ATTEMPT_ID, exam_id: EXAM_ID, exam_version_id: VERSION_ID, state: 'submitted',
          is_creator_attempt: true, started_at: '2026-12-07T10:00:00Z', expires_at: null,
          submitted_at: '2026-12-07T10:02:00Z', total_questions: 1, show_score: true, score: 10, correct_count: 1,
        };
        return new Response(JSON.stringify([metadata]));
      }
      return new Response('{}', { status: 404 });
    }),
  );

  render(
    <MemoryRouter initialEntries={[{ pathname: `/attempts/${ATTEMPT_ID}`, state: { returnTo } }]}>
      <Routes>
        <Route path="/attempts/:attemptId" element={<AttemptRunner />} />
        <Route path="/attempts/:attemptId/result" element={<AttemptResult />} />
      </Routes>
    </MemoryRouter>,
  );

  expect(await screen.findByRole('link', { name: 'Quay lại' })).toHaveAttribute('href', returnTo);
  fireEvent.click(screen.getByRole('button', { name: 'Nộp bài' }));
  expect(await screen.findByRole('link', { name: resultLabel })).toHaveAttribute('href', returnTo);
});
