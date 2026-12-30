import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, expect, test, vi } from 'vitest';
import type { components } from '../api/types';
import { LOCAL_USER_EMAIL } from '../api/system';
import { AuthProvider } from '../features/auth/AuthContext';
import ExamBuilder from '../features/exams/ExamBuilder';
import ExamList from '../features/exams/ExamList';
import ExamValidationPanel from '../features/exams/ExamValidationPanel';
import { selectCustomOption } from './selectHelper';

type BankDetail = components['schemas']['BankDetail'];
type ExamDetail = components['schemas']['ExamDetail'];
type ExamSummary = components['schemas']['ExamSummary'];

const BANK_ID = '11111111-1111-1111-1111-111111111111';
const CH1_ID = '22222222-2222-2222-2222-222222222221';
const CH2_ID = '22222222-2222-2222-2222-222222222222';
const CH3_ID = '22222222-2222-2222-2222-222222222223';
const EXAM_ID = '33333333-3333-3333-3333-333333333333';
const QUESTION_ID = '44444444-4444-4444-4444-444444444444';

function makeBank(): BankDetail {
  return {
    id: BANK_ID,
    title: 'Kho Triết học',
    revision: 1,
    question_count: 15,
    issue_count: 1,
    created_at: '2026-12-15T00:00:00Z',
    chapters: [
      { id: CH1_ID, title: 'Chương 1', order: 1, question_count: 5 },
      { id: CH2_ID, title: 'Chương 2', order: 2, question_count: 6 },
      { id: CH3_ID, title: 'Chương 3', order: 3, question_count: 4 },
    ],
    sources: [],
  };
}

function makeExam(overrides: Partial<ExamDetail> = {}): ExamDetail {
  return {
    id: EXAM_ID,
    bank_id: BANK_ID,
    access_mode: 'login_required',
    title: 'Đề nháp 1',
    status: 'draft',
    scope_kind: 'whole_bank',
    draw_mode: 'fixed',
    mode: 'practice',
    published_version: null,
    revision: 1,
    attempt_count: 0,
    scope_chapter_id: null,
    total_questions: null,
    allocations: [],
    settings: {
      access_mode: 'login_required',
      mode: 'practice',
      show_score: true,
      show_correct_answers: true,
      show_explanation: true,
      max_attempts: null,
      duration_minutes: null,
      shuffle_questions: false,
      shuffle_choices: false,
    },
    latest_validation: null,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('saves and publishes non-repeating mode with its existing scope controls', async () => {
  let exam = makeExam();
  const fetchMock = vi.fn().mockImplementation(async (path: string, init?: RequestInit) => {
    if (path.endsWith('/draw-progress')) return new Response('null');
    if (path.endsWith(`/banks/${BANK_ID}`)) return new Response(JSON.stringify(makeBank()));
    if (path.endsWith('/publish')) return new Response(JSON.stringify({ ...exam, status: 'published', published_version: 1 }));
    if (init?.method === 'PATCH') exam = { ...exam, ...JSON.parse(init.body as string) };
    return new Response(JSON.stringify(exam));
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<MemoryRouter initialEntries={[`/exams/${EXAM_ID}`]}><Routes><Route path="/exams/:examId" element={<ExamBuilder />} /></Routes></MemoryRouter>);
  selectCustomOption(await screen.findByLabelText('Cách bốc câu'), 'Không lặp câu giữa các lượt');
  expect(screen.getByRole('checkbox', { name: /Giữ lại câu sai\/bỏ trống/i })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Công bố đề' }));
  await screen.findByText(/Đã công bố đề thành công/);
  expect(JSON.parse(fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')![1].body as string).draw_mode).toBe('non_repeating');
});

test('owner progress loading and retry block start until refreshed, then show the short next draw', async () => {
  let fail = true;
  const exam = makeExam({ draw_mode: 'non_repeating', status: 'published', published_version: 1 });
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path: string) => {
    if (path.endsWith('/draw-progress')) return fail ? new Response('{}', { status: 503 }) : new Response(JSON.stringify({ round_number: 1, pool_total: 48, seen_count: 40, remaining_count: 8, next_attempt_count: 8, has_active_attempt: false, can_start_new_round: false }));
    return new Response(JSON.stringify(path.includes('/banks/') ? makeBank() : exam));
  }));
  render(<MemoryRouter initialEntries={[`/exams/${EXAM_ID}`]}><Routes><Route path="/exams/:examId" element={<ExamBuilder />} /></Routes></MemoryRouter>);
  await screen.findByRole('button', { name: 'Thử lại tiến độ' });
  expect(screen.getByRole('button', { name: 'Bắt đầu làm bài' })).toBeDisabled();
  fail = false;
  fireEvent.click(await screen.findByRole('button', { name: 'Thử lại tiến độ' }));
  expect(await screen.findByText(/Còn 8 câu mới · Lượt tiếp theo: 8 câu/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Bắt đầu làm bài' })).toBeEnabled();
});

test('owner waits for pending progress and resumes an active attempt before exhaustion', async () => {
  let release!: (response: Response) => void;
  const exam = makeExam({ draw_mode: 'non_repeating', status: 'published', published_version: 1 });
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path: string) => {
    if (path.endsWith('/draw-progress')) return new Promise<Response>(resolve => { release = resolve; });
    return new Response(JSON.stringify(path.includes('/banks/') ? makeBank() : exam));
  }));
  render(<MemoryRouter initialEntries={[`/exams/${EXAM_ID}`]}><Routes><Route path="/exams/:examId" element={<ExamBuilder />} /></Routes></MemoryRouter>);
  expect(await screen.findByText('Đang tải tiến độ ôn…')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Bắt đầu làm bài' })).toBeDisabled();
  await act(async () => release(new Response(JSON.stringify({ round_number: 1, pool_total: 23, seen_count: 23, remaining_count: 0, next_attempt_count: 0, has_active_attempt: true, can_start_new_round: false }))));
  expect(screen.getByRole('button', { name: 'Tiếp tục làm bài' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Bắt đầu vòng ôn mới' })).not.toBeInTheDocument();
});

test('saves and reloads access mode, shows only 2 streamlined tabs with sliding pill indicator', async () => {
  let exam = makeExam();
  const fetchMock = vi.fn().mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === `/api/v1/banks/${BANK_ID}`) return new Response(JSON.stringify(makeBank()));
    if (path === `/api/v1/exams/${EXAM_ID}/attempts`) return new Response('[]');
    if (path === `/api/v1/exams/${EXAM_ID}/publish`) {
      exam = { ...exam, status: 'published', published_version: 1 };
      return new Response(JSON.stringify(exam));
    }
    if (path === `/api/v1/exams/${EXAM_ID}`) {
      if (init?.method === 'PATCH') {
        const body: components['schemas']['UpdateExamRequest'] = JSON.parse(String(init.body));
        exam = { ...exam, settings: body.settings!, access_mode: body.settings!.access_mode, revision: exam.revision + 1 };
      }
      return new Response(JSON.stringify(exam));
    }
    throw new Error(`Unexpected request: ${path}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  function Builder() { return <MemoryRouter initialEntries={[`/exams/${EXAM_ID}`]}><Routes><Route path="/exams/:examId" element={<ExamBuilder />} /></Routes></MemoryRouter>; }
  const view = render(<Builder />);
  const accessSelect = await screen.findByLabelText('Quyền truy cập');
  expect(accessSelect).toHaveAttribute('value', 'login_required');
  fireEvent.click(accessSelect);
  expect(screen.getByRole('option', { name: 'Yêu cầu nhập tên' })).toBeInTheDocument();
  fireEvent.keyDown(accessSelect, { key: 'Escape' });

  const tablist = screen.getByRole('tablist', { name: 'Các phần của đề' });
  const tabs = within(tablist).getAllByRole('tab');
  expect(tabs.map((tab) => tab.textContent)).toEqual(['Cấu hình đề', 'Lịch sử & Thống kê']);
  expect(within(tablist).queryByRole('tab', { name: 'Chia sẻ link' })).not.toBeInTheDocument();
  expect(within(tablist).queryByRole('link', { name: 'Phân tích' })).not.toBeInTheDocument();
  expect(tabs[0].querySelector('.seg-indicator-pill')).toBeInTheDocument();

  selectCustomOption(screen.getByLabelText('Quyền truy cập'), 'Ẩn danh');
  fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
  await screen.findByText('Đã lưu bản nháp đề.');
  expect(exam.settings.access_mode).toBe('anonymous');
  view.unmount();
  render(<Builder />);
  expect(await screen.findByLabelText('Quyền truy cập')).toHaveAttribute('value', 'anonymous');
  fireEvent.click(screen.getByRole('button', { name: 'Công bố đề' }));
  await screen.findByText('Đã công bố đề thành công (phiên bản v1).');

  const historyTab = screen.getByRole('tab', { name: 'Lịch sử & Thống kê' });
  fireEvent.click(historyTab);
  expect(historyTab.querySelector('.seg-indicator-pill')).toBeInTheDocument();
  expect(await screen.findByRole('link', { name: 'Xem thống kê' })).toHaveAttribute('href', `/exams/${EXAM_ID}/analytics`);
});

test('đề trộn tính và hiển thị số câu thực tế từng chương sau làm tròn largest-remainder', async () => {
  const bank = makeBank();
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation((input: string) => {
      if (input === `/api/v1/banks/${BANK_ID}`) {
        return Promise.resolve(new Response(JSON.stringify(bank)));
      }
      if (input === `/api/v1/banks/${BANK_ID}/exams`) {
        return Promise.resolve(new Response(JSON.stringify([] satisfies ExamSummary[])));
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 404 }));
    }),
  );

  render(
    <MemoryRouter initialEntries={[`/banks/${BANK_ID}/exams`]}>
      <Routes>
        <Route path="/banks/:bankId/exams" element={<ExamList />} />
      </Routes>
    </MemoryRouter>,
  );

  fireEvent.click(await screen.findByRole('button', { name: /Tạo đề mới/i }));

  selectCustomOption(screen.getByLabelText(/Phạm vi đề/i), 'Đề trộn');
  fireEvent.change(screen.getByLabelText(/Tổng số câu/i), { target: { value: '10' } });
  selectCustomOption(screen.getByLabelText(/Cách phân bổ/i), 'Tỷ lệ %');

  fireEvent.change(screen.getByLabelText(/Tỷ lệ Chương 1/i), { target: { value: '33.34' } });
  fireEvent.change(screen.getByLabelText(/Tỷ lệ Chương 2/i), { target: { value: '33.33' } });
  fireEvent.change(screen.getByLabelText(/Tỷ lệ Chương 3/i), { target: { value: '33.33' } });

  expect(screen.getByTestId(`resolved-count-${CH1_ID}`)).toHaveTextContent('4 / 5 câu');
  expect(screen.getByTestId(`resolved-count-${CH2_ID}`)).toHaveTextContent('3 / 6 câu');
  expect(screen.getByTestId(`resolved-count-${CH3_ID}`)).toHaveTextContent('3 / 4 câu');
});

test('cảnh báo rõ khi bật Hiện giải thích nhưng tắt Hiện đáp án đúng', async () => {
  const bank = makeBank();
  const exam = makeExam();
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation((input: string) => {
      if (input === `/api/v1/exams/${EXAM_ID}`) {
        return Promise.resolve(new Response(JSON.stringify(exam)));
      }
      if (input === `/api/v1/banks/${BANK_ID}`) {
        return Promise.resolve(new Response(JSON.stringify(bank)));
      }
      if (input === `/api/v1/exams/${EXAM_ID}/attempts`) {
        return Promise.resolve(new Response(JSON.stringify([])));
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 404 }));
    }),
  );

  render(
    <MemoryRouter initialEntries={[`/exams/${EXAM_ID}`]}>
      <Routes>
        <Route path="/exams/:examId" element={<ExamBuilder />} />
      </Routes>
    </MemoryRouter>,
  );

  const showAnswerCheckbox = await screen.findByLabelText(/Hiện đáp án đúng/i);
  expect(screen.queryByText(/tiết lộ đáp án/i)).not.toBeInTheDocument();

  fireEvent.click(showAnswerCheckbox);
  expect(await screen.findByText(/tiết lộ đáp án/i)).toBeInTheDocument();
});

test('khi công bố bị chặn 422 hiển thị ExamValidationPanel với nút Mở câu để sửa trỏ đúng questionId', async () => {
  const bank = makeBank();
  const exam = makeExam();
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation((input: string, init?: RequestInit) => {
      if (input === `/api/v1/exams/${EXAM_ID}` && (!init?.method || init.method === 'GET' || init.method === 'PATCH')) {
        return Promise.resolve(new Response(JSON.stringify(exam)));
      }
      if (input === `/api/v1/banks/${BANK_ID}`) {
        return Promise.resolve(new Response(JSON.stringify(bank)));
      }
      if (input === `/api/v1/exams/${EXAM_ID}/attempts`) {
        return Promise.resolve(new Response(JSON.stringify([])));
      }
      if (input === `/api/v1/exams/${EXAM_ID}/publish` && init?.method === 'POST') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              code: 'exam_validation_failed',
              message: 'Đề còn lỗi cần sửa trước khi công bố.',
              details: {
                blocking_issues: [
                  {
                    code: 'missing_answer',
                    message: 'Câu hỏi chưa có đáp án đúng.',
                    question_id: QUESTION_ID,
                    chapter_id: CH1_ID,
                  },
                ],
                warnings: [
                  {
                    code: 'choice_shuffle_locked',
                    message: 'Câu hỏi bị khóa đảo lựa chọn.',
                    question_id: QUESTION_ID,
                    reason: 'Lựa chọn tham chiếu chữ cái A/B/C/D',
                  },
                ],
              },
            }),
            { status: 422 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 404 }));
    }),
  );

  render(
    <MemoryRouter initialEntries={[`/exams/${EXAM_ID}`]}>
      <Routes>
        <Route path="/exams/:examId" element={<ExamBuilder />} />
      </Routes>
    </MemoryRouter>,
  );

  fireEvent.click(await screen.findByRole('button', { name: /Công bố đề/i }));

  expect(await screen.findByText(/Câu hỏi chưa có đáp án đúng/i)).toBeInTheDocument();
  const fixLink = screen.getByRole('link', { name: /Mở câu để sửa/i });
  expect(fixLink).toHaveAttribute(
    'href',
    `/banks/${BANK_ID}?questionId=${QUESTION_ID}&returnTo=${encodeURIComponent(`/exams/${EXAM_ID}?revalidate=1`)}`,
  );
  expect(screen.getByText(/Lựa chọn tham chiếu chữ cái A\/B\/C\/D/i)).toBeInTheDocument();
  await waitFor(() => {
    expect(screen.getByRole('alert')).toHaveTextContent('Đề còn lỗi cần sửa trước khi công bố.');
  });
});


test('sole chapter allocation synchronizes count and percentage', () => {
  const bank = makeBank(); bank.chapters = bank.chapters.slice(0, 1);
  const { container: c } = render(<MemoryRouter><ExamBuilder bankId={BANK_ID} bank={bank} /></MemoryRouter>);
  selectCustomOption(c.querySelector('#exam-scope-kind') as HTMLElement, 'Đề trộn');
  expect(c.querySelector('tbody input')).toHaveValue(null);
  fireEvent.change(c.querySelector('#exam-total-questions')!, { target: { value: '7' } });
  expect(c.querySelector('tbody input')).toHaveValue(7);
  selectCustomOption(c.querySelector('#exam-allocation-mode') as HTMLElement, 'Tỷ lệ %');
  expect(c.querySelector('tbody input')).toHaveValue(100);
});
for (const action of ['validate', 'publish']) for (const fails of [false, true]) {
  test(`${action} saves current changes first, save fails=${fails}`, async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
      if (path.endsWith('/attempts')) return new Response('[]');
      if (path.includes('/banks/')) return new Response(JSON.stringify(makeBank()));
      if (init?.method === 'PATCH') {
        calls.push('save');
        expect(JSON.parse(String(init.body))).toMatchObject({ title: 'Changed', revision: 1 });
        return fails ? new Response('{}', { status: 500 }) : new Response(JSON.stringify(makeExam({ revision: 2 })));
      }
      if (path.endsWith(`/${action}`)) {
        calls.push(action);
        expect(JSON.parse(String(init?.body))).toEqual({ revision: 2 });
        return new Response(JSON.stringify(action === 'validate' ? { valid: true, blocking_issues: [], warnings: [] } : makeExam()));
      }
      return new Response(JSON.stringify(makeExam()));
    }));
    const { container: c } = render(<MemoryRouter initialEntries={[`/exams/${EXAM_ID}`]}><Routes><Route path="/exams/:examId" element={<ExamBuilder />} /></Routes></MemoryRouter>);
    await waitFor(() => expect(c.querySelector('#exam-title')).toBeInTheDocument());
    fireEvent.change(c.querySelector('#exam-title')!, { target: { value: 'Changed' } });
    fireEvent.click(screen.getByRole('button', { name: action === 'validate' ? 'Kiểm tra đề' : 'Công bố đề' }));
    await waitFor(() => expect(calls).toEqual(fails ? ['save'] : ['save', action]));
    if (fails) await screen.findByRole('alert');
  });
}

test('ExamList opens Slide-Over Drawer for create/edit with presets, collapsible advanced details, and delete modal', async () => {
  const bank = makeBank();
  const initialExam: ExamSummary = {
    id: EXAM_ID,
    bank_id: BANK_ID,
    title: 'Đề mẫu 1',
    status: 'draft',
    scope_kind: 'whole_bank',
    draw_mode: 'non_repeating',
    mode: 'practice',
    published_version: null,
    revision: 1,
    attempt_count: 0,
  };
  let examsList: ExamSummary[] = [initialExam];
  const fullExam = makeExam({
    title: 'Đề mẫu 1',
    draw_mode: 'non_repeating',
    settings: {
      access_mode: 'login_required',
      mode: 'practice',
      show_score: true,
      show_correct_answers: true,
      show_explanation: true,
      max_attempts: null,
      duration_minutes: null,
      shuffle_questions: false,
      shuffle_choices: false,
    },
  });

  const fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === `/api/v1/banks/${BANK_ID}`) return new Response(JSON.stringify(bank));
    if (path === `/api/v1/banks/${BANK_ID}/exams` && (!init?.method || init.method === 'GET')) {
      return new Response(JSON.stringify(examsList));
    }
    if (path === `/api/v1/banks/${BANK_ID}/exams` && init?.method === 'POST') {
      const payload = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ ...fullExam, ...payload, id: 'created-exam-id' }));
    }
    if (path === `/api/v1/exams/${EXAM_ID}` && (!init?.method || init.method === 'GET')) {
      return new Response(JSON.stringify(fullExam));
    }
    if (path === `/api/v1/exams/${EXAM_ID}` && init?.method === 'DELETE') {
      examsList = [];
      return new Response(null, { status: 204 });
    }
    return new Response('{}', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);

  render(
    <MemoryRouter initialEntries={[`/banks/${BANK_ID}/exams`]}>
      <Routes>
        <Route path="/banks/:bankId/exams" element={<ExamList />} />
        <Route path="/exams/:examId" element={<p>Đã chuyển trang đề</p>} />
      </Routes>
    </MemoryRouter>,
  );

  await screen.findByRole('link', { name: 'Đề mẫu 1' });
  expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 2, name: 'Đề mẫu 1' })).toBeInTheDocument();

  // Header only has 1 primary button "Tạo đề mới"
  expect(screen.getAllByRole('button', { name: 'Tạo đề mới' })).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Tạo đề mới' }));

  const modal = screen.getByRole('dialog', { name: 'Tạo đề mới' });
  expect(modal).toHaveClass('modal-editor');
  expect(modal.closest('.modal-drawer')).toBeNull();
  expect(modal.closest('.modal-dialog')).toBeInTheDocument();

  // All configuration fields are rendered expanded by default on create (no accordion or preset bar)
  expect(within(modal).queryByRole('button', { name: 'Tùy chỉnh nâng cao' })).not.toBeInTheDocument();
  expect(within(modal).queryByRole('heading', { name: 'Chọn nhanh chế độ' })).not.toBeInTheDocument();
  expect(within(modal).getByLabelText('Phạm vi đề')).toBeVisible();

  // Configure timed exam fields directly and verify payload on save
  selectCustomOption(within(modal).getByLabelText('Cách bốc câu'), 'Bốc mới mỗi lượt');
  selectCustomOption(within(modal).getByLabelText('Chế độ làm bài'), 'Chấm sau khi nộp');
  fireEvent.change(within(modal).getByLabelText('Thời lượng (phút)'), { target: { value: '30' } });
  fireEvent.click(within(modal).getByLabelText('Đảo thứ tự câu hỏi'));
  fireEvent.click(within(modal).getByLabelText('Đảo thứ tự lựa chọn'));
  fireEvent.change(within(modal).getByLabelText('Tiêu đề đề'), { target: { value: 'Đề thi thử 30p' } });
  fireEvent.click(within(modal).getByRole('button', { name: 'Lưu nháp' }));

  await screen.findByText('Đã chuyển trang đề');
  const postCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
  expect(JSON.parse(String(postCall![1]!.body))).toMatchObject({
    title: 'Đề thi thử 30p',
    draw_mode: 'per_attempt',
    settings: {
      mode: 'exam',
      duration_minutes: 30,
      shuffle_questions: true,
      shuffle_choices: true,
      show_score: true,
    },
  });
});

test('ExamList deletes exam via confirmation modal and opens centered edit modal with unsaved warning', async () => {
  const bank = makeBank();
  const initialExam: ExamSummary = {
    id: EXAM_ID,
    bank_id: BANK_ID,
    title: 'Đề cần sửa',
    status: 'draft',
    scope_kind: 'whole_bank',
    draw_mode: 'fixed',
    mode: 'practice',
    published_version: null,
    revision: 1,
    attempt_count: 0,
  };
  let examsList: ExamSummary[] = [initialExam];
  const fullExam = makeExam({ title: 'Đề cần sửa', draw_mode: 'fixed' });

  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path === `/api/v1/banks/${BANK_ID}`) return new Response(JSON.stringify(bank));
      if (path === `/api/v1/banks/${BANK_ID}/exams`) return new Response(JSON.stringify(examsList));
      if (path === `/api/v1/exams/${EXAM_ID}` && init?.method === 'DELETE') {
        examsList = [];
        return new Response(null, { status: 204 });
      }
      if (path === `/api/v1/exams/${EXAM_ID}`) return new Response(JSON.stringify(fullExam));
      return new Response('{}', { status: 404 });
    }),
  );

  render(
    <MemoryRouter initialEntries={[`/banks/${BANK_ID}/exams`]}>
      <Routes>
        <Route path="/banks/:bankId/exams" element={<ExamList />} />
      </Routes>
    </MemoryRouter>,
  );

  await screen.findByRole('link', { name: 'Đề cần sửa' });
  fireEvent.click(screen.getByRole('button', { name: 'Chỉnh sửa' }));
  const editModal = await screen.findByRole('dialog', { name: /Chỉnh sửa · Đề cần sửa/ });
  expect(editModal).toHaveClass('modal-editor');
  expect(editModal.closest('.modal-drawer')).toBeNull();
  expect(editModal.closest('.modal-dialog')).toBeInTheDocument();
  // Configuration fields are always visible in edit modal (no accordion)
  await waitFor(() => {
    expect(within(editModal).getByLabelText('Cách bốc câu')).toBeVisible();
  });
  expect(within(editModal).queryByRole('button', { name: 'Tùy chỉnh nâng cao' })).not.toBeInTheDocument();
  // Unmodified modal closes directly without confirmation
  fireEvent.click(within(editModal).getByRole('button', { name: 'Hủy' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

  // Reopen, edit title, verify Esc prompts unsaved changes warning
  fireEvent.click(screen.getByRole('button', { name: 'Chỉnh sửa' }));
  const dirtyModal = await screen.findByRole('dialog', { name: /Chỉnh sửa · Đề cần sửa/ });
  const titleInput = await within(dirtyModal).findByDisplayValue('Đề cần sửa');
  fireEvent.change(titleInput, { target: { value: 'Đề đã sửa nháp' } });
  expect(within(dirtyModal).getByText('Chưa lưu')).toBeInTheDocument();

  const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(confirmSpy).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('dialog', { name: /Chỉnh sửa · Đề cần sửa/ })).toBeInTheDocument();

  fireEvent.keyDown(document, { key: 'Escape' });
  expect(confirmSpy).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  confirmSpy.mockRestore();

  fireEvent.click(screen.getByRole('button', { name: 'Xóa đề Đề cần sửa' }));
  const confirmModal = screen.getByRole('dialog', { name: 'Xóa đề thi?' });
  fireEvent.click(within(confirmModal).getByRole('button', { name: 'Xác nhận xóa' }));
  await screen.findByText('Chưa có đề nào');
});

test('ExamBuilder maintains sequential heading levels standalone (h1 -> h2) and in drawer (h2 -> h3)', async () => {
  const bank = makeBank();
  const exam = makeExam({ title: 'Đề kiểm tra heading' });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path === `/api/v1/banks/${BANK_ID}`) return new Response(JSON.stringify(bank));
      if (path === `/api/v1/exams/${EXAM_ID}`) return new Response(JSON.stringify(exam));
      if (path === `/api/v1/exams/${EXAM_ID}/attempts`) return new Response('[]');
      return new Response('{}', { status: 404 });
    }),
  );

  const view = render(
    <MemoryRouter initialEntries={[`/exams/${EXAM_ID}`]}>
      <Routes>
        <Route path="/exams/:examId" element={<ExamBuilder />} />
      </Routes>
    </MemoryRouter>,
  );

  expect(await screen.findByRole('heading', { level: 1, name: 'Đề kiểm tra heading' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 2, name: 'Đảo thứ tự & Hiển thị kết quả' })).toBeInTheDocument();
  selectCustomOption(screen.getByLabelText('Phạm vi đề'), 'Đề trộn');
  expect(screen.getByRole('heading', { level: 2, name: 'Phân bổ đề trộn' })).toBeInTheDocument();

  view.unmount();

  render(
    <MemoryRouter>
      <ExamBuilder bankId={BANK_ID} bank={bank} inDrawer />
    </MemoryRouter>,
  );
  expect(screen.getByRole('heading', { level: 3, name: 'Đảo thứ tự & Hiển thị kết quả' })).toBeInTheDocument();
});

test('ExamBuilder manages repeat_wrong_in_round across presets, non_repeating checkbox, and non-non_repeating modes', async () => {
  const bank = makeBank();
  const createdPayloads: components['schemas']['CreateExamRequest'][] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path === `/api/v1/banks/${BANK_ID}/exams` && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as components['schemas']['CreateExamRequest'];
        createdPayloads.push(body);
        return new Response(JSON.stringify(makeExam({ id: 'new-exam-id', draw_mode: body.draw_mode, settings: body.settings })));
      }
      return new Response('{}', { status: 404 });
    }),
  );

  render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<ExamBuilder bankId={BANK_ID} bank={bank} />} />
        <Route path="/exams/:examId" element={<p>Đã tạo đề</p>} />
      </Routes>
    </MemoryRouter>,
  );

  // Default drawMode "non_repeating" renders repeat_wrong_in_round checked directly without accordion
  const repeatCheckbox = screen.getByLabelText(/Giữ lại câu sai\/bỏ trống trong vòng ôn/i);
  expect(repeatCheckbox).toBeChecked();

  // Switching drawMode to per_attempt hides checkbox
  selectCustomOption(screen.getByLabelText('Cách bốc câu'), 'Bốc mới mỗi lượt');
  expect(screen.queryByLabelText(/Giữ lại câu sai\/bỏ trống trong vòng ôn/i)).not.toBeInTheDocument();

  // Switching back to non_repeating restores checkbox as checked
  selectCustomOption(screen.getByLabelText('Cách bốc câu'), 'Không lặp câu giữa các lượt');
  const restoredCheckbox = screen.getByLabelText(/Giữ lại câu sai\/bỏ trống trong vòng ôn/i);
  expect(restoredCheckbox).toBeChecked();

  // Unchecking and re-checking checkbox works before save
  fireEvent.click(restoredCheckbox);
  expect(restoredCheckbox).not.toBeChecked();

  // Re-check and save
  fireEvent.click(restoredCheckbox);
  expect(restoredCheckbox).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));

  await screen.findByText('Đã tạo đề');
  expect(createdPayloads).toHaveLength(1);
  expect(createdPayloads[0].draw_mode).toBe('non_repeating');
  expect(createdPayloads[0].settings?.repeat_wrong_in_round).toBe(true);
});

test('ExamBuilder loads existing repeat_wrong_in_round and forces false when saving fixed mode', async () => {
  const bank = makeBank();
  const exam = makeExam({
    draw_mode: 'non_repeating',
    settings: {
      access_mode: 'login_required',
      mode: 'practice',
      show_score: true,
      show_correct_answers: true,
      show_explanation: true,
      max_attempts: null,
      duration_minutes: null,
      shuffle_questions: false,
      shuffle_choices: false,
      repeat_wrong_in_round: true,
    },
  });
  let patchPayload: components['schemas']['UpdateExamRequest'] | null = null;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path === `/api/v1/banks/${BANK_ID}`) return new Response(JSON.stringify(bank));
      if (path === `/api/v1/exams/${EXAM_ID}/attempts`) return new Response('[]');
      if (path === `/api/v1/exams/${EXAM_ID}` && init?.method === 'PATCH') {
        patchPayload = JSON.parse(String(init.body)) as components['schemas']['UpdateExamRequest'];
        return new Response(JSON.stringify({ ...exam, draw_mode: patchPayload.draw_mode!, settings: patchPayload.settings!, revision: 2 }));
      }
      if (path === `/api/v1/exams/${EXAM_ID}`) return new Response(JSON.stringify(exam));
      return new Response('{}', { status: 404 });
    }),
  );

  render(
    <MemoryRouter initialEntries={[`/exams/${EXAM_ID}`]}>
      <Routes>
        <Route path="/exams/:examId" element={<ExamBuilder />} />
      </Routes>
    </MemoryRouter>,
  );

  const checkbox = await screen.findByLabelText(/Giữ lại câu sai\/bỏ trống trong vòng ôn/i);
  expect(checkbox).toBeChecked();

  selectCustomOption(screen.getByLabelText('Cách bốc câu'), 'Cố định 1 bộ');
  expect(screen.queryByLabelText(/Giữ lại câu sai\/bỏ trống trong vòng ôn/i)).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
  await screen.findByText('Đã lưu bản nháp đề.');
  expect(patchPayload!.draw_mode).toBe('fixed');
  expect(patchPayload!.settings!.repeat_wrong_in_round).toBe(false);
});

test('DrawProgress displays correct-answer progress labels when repeat_wrong_in_round is true', async () => {
  const exam = makeExam({ draw_mode: 'non_repeating', status: 'published', published_version: 1 });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path.endsWith('/draw-progress')) {
        return new Response(
          JSON.stringify({
            round_number: 2,
            pool_total: 20,
            seen_count: 12,
            remaining_count: 8,
            next_attempt_count: 8,
            has_active_attempt: false,
            can_start_new_round: false,
            repeat_wrong_in_round: true,
          } satisfies components['schemas']['NonRepeatingProgress']),
        );
      }
      return new Response(JSON.stringify(path.includes('/banks/') ? makeBank() : exam));
    }),
  );

  render(
    <MemoryRouter initialEntries={[`/exams/${EXAM_ID}`]}>
      <Routes>
        <Route path="/exams/:examId" element={<ExamBuilder />} />
      </Routes>
    </MemoryRouter>,
  );

  expect(await screen.findByText('Vòng ôn 2 · Đã làm đúng 12 / 20 câu')).toBeVisible();
  expect(screen.getByText('Còn 8 câu cần ôn · Lượt tiếp theo: 8 câu')).toBeVisible();
  expect(screen.queryByText(/Đã gặp/)).not.toBeInTheDocument();
});

test('local mode hides Quyền truy cập, uses 3-column grid, keeps access_mode payload, and history table keeps action button on one line', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const savedPayloads: components['schemas']['UpdateExamRequest'][] = [];
  let exam = makeExam();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path === '/api/v1/auth/me') {
        return new Response(
          JSON.stringify({ id: 'local-user', email: LOCAL_USER_EMAIL, display_name: 'Người dùng cục bộ' }),
        );
      }
      if (path === `/api/v1/banks/${BANK_ID}`) return new Response(JSON.stringify(makeBank()));
      if (path === `/api/v1/exams/${EXAM_ID}/attempts`) {
        return new Response(
          JSON.stringify([
            {
              id: 'attempt-1',
              exam_id: EXAM_ID,
              state: 'submitted',
              started_at: '2026-12-24T01:00:00Z',
              submitted_at: '2026-12-24T01:10:00Z',
              score: 9,
              correct_count: 9,
              total_questions: 10,
              show_score: true,
              draw_round: 1,
            },
          ]),
        );
      }
      if (path === `/api/v1/exams/${EXAM_ID}`) {
        if (init?.method === 'PATCH') {
          savedPayloads.push(JSON.parse(String(init.body)));
          exam = { ...exam, revision: exam.revision + 1 };
        }
        return new Response(JSON.stringify(exam));
      }
      throw new Error(`Unexpected request: ${path}`);
    }),
  );

  const { container } = render(
    <AuthProvider>
      <MemoryRouter initialEntries={[`/exams/${EXAM_ID}`]}>
        <Routes>
          <Route path="/exams/:examId" element={<ExamBuilder />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );

  await screen.findByLabelText('Chế độ làm bài');
  await waitFor(() => {
    expect(screen.queryByLabelText('Quyền truy cập')).not.toBeInTheDocument();
  });
  expect(container.querySelector('.exam-form-grid.exam-form-grid-3')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
  await screen.findByText('Đã lưu bản nháp đề.');
  expect(savedPayloads[0]?.settings?.access_mode).toBe('login_required');

  fireEvent.click(screen.getByRole('tab', { name: 'Lịch sử & Thống kê' }));
  const resultLink = await screen.findByRole('link', { name: 'Xem kết quả' });
  expect(resultLink.closest('table')).toHaveClass('history-table');

  const css = readFileSync(resolve(__dirname, '../styles.css'), 'utf-8');
  const historyBtnRule = css.match(/\.table-wrap table\.history-table td \.badge,\s*\.table-wrap table\.history-table td \.btn\s*\{([^}]+)\}/);
  expect(historyBtnRule?.[1]).toContain('white-space: nowrap;');
  const grid3Rule = css.match(/\.exam-form-grid-3\s*\{([^}]+)\}/);
  expect(grid3Rule?.[1]).toContain('repeat(3, minmax(0, 1fr))');
});

test('ExamList syncs Tiếp tục làm bài label from has_active_attempt and passes bank exams returnTo', async () => {
  const bank = makeBank();
  const secondExamId = '33333333-3333-3333-3333-333333333334';
  const attemptSession: components['schemas']['AttemptSessionView'] = {
    id: '55555555-5555-5555-5555-555555555555',
    exam_id: EXAM_ID,
    exam_version_id: '44444444-4444-4444-4444-444444444444',
    exam_title: 'Đề đang làm dở',
    mode: 'practice',
    state: 'in_progress',
    resumed: true,
    started_at: '2026-12-27T10:00:00Z',
    expires_at: null,
    server_now: '2026-12-27T10:01:00Z',
    submitted_at: null,
    show_score: true,
    show_correct_answers: true,
    show_explanation: true,
    items: [],
  };
  const list: ExamSummary[] = [
    {
      id: EXAM_ID,
      bank_id: BANK_ID,
      title: 'Đề đang làm dở',
      status: 'published',
      scope_kind: 'whole_bank',
      draw_mode: 'fixed',
      mode: 'practice',
      published_version: 1,
      revision: 1,
      attempt_count: 1,
      has_active_attempt: true,
    },
    {
      id: secondExamId,
      bank_id: BANK_ID,
      title: 'Đề chưa làm',
      status: 'published',
      scope_kind: 'whole_bank',
      draw_mode: 'per_attempt',
      mode: 'exam',
      published_version: 1,
      revision: 1,
      attempt_count: 0,
      has_active_attempt: false,
    },
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path === `/api/v1/banks/${BANK_ID}`) return new Response(JSON.stringify(bank));
      if (path === `/api/v1/banks/${BANK_ID}/exams`) return new Response(JSON.stringify(list));
      if (path === `/api/v1/exams/${EXAM_ID}/attempts` && init?.method === 'POST') {
        return new Response(JSON.stringify(attemptSession), { status: 201 });
      }
      return new Response('{}', { status: 404 });
    }),
  );

  function AttemptDestinationProbe() {
    const loc = useLocation();
    return <p data-testid="return-to">{(loc.state as { returnTo?: string } | null)?.returnTo ?? ''}</p>;
  }

  render(
    <MemoryRouter initialEntries={[`/banks/${BANK_ID}/exams`]}>
      <Routes>
        <Route path="/banks/:bankId/exams" element={<ExamList />} />
        <Route path="/attempts/:attemptId" element={<AttemptDestinationProbe />} />
      </Routes>
    </MemoryRouter>,
  );

  const resumeBtn = await screen.findByRole('button', { name: 'Tiếp tục làm bài' });
  expect(screen.getByRole('button', { name: 'Bắt đầu làm bài' })).toBeInTheDocument();
  fireEvent.click(resumeBtn);
  expect(await screen.findByTestId('return-to')).toHaveTextContent(`/banks/${BANK_ID}/exams`);
});

test('ExamBuilder shows Tiếp tục làm bài for fresh draw_mode when exam.has_active_attempt is true and passes exam returnTo', async () => {
  const bank = makeBank();
  const exam = makeExam({
    status: 'published',
    published_version: 1,
    draw_mode: 'fixed',
    has_active_attempt: true,
  });
  const attemptSession: components['schemas']['AttemptSessionView'] = {
    id: '55555555-5555-5555-5555-555555555556',
    exam_id: EXAM_ID,
    exam_version_id: '44444444-4444-4444-4444-444444444444',
    exam_title: exam.title,
    mode: 'practice',
    state: 'in_progress',
    resumed: true,
    started_at: '2026-12-27T10:00:00Z',
    expires_at: null,
    server_now: '2026-12-27T10:01:00Z',
    submitted_at: null,
    show_score: true,
    show_correct_answers: true,
    show_explanation: true,
    items: [],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path === `/api/v1/banks/${BANK_ID}`) return new Response(JSON.stringify(bank));
      if (path === `/api/v1/exams/${EXAM_ID}`) return new Response(JSON.stringify(exam));
      if (path === `/api/v1/exams/${EXAM_ID}/attempts` && init?.method === 'POST') {
        return new Response(JSON.stringify(attemptSession), { status: 201 });
      }
      if (path === `/api/v1/exams/${EXAM_ID}/attempts`) return new Response('[]');
      return new Response('{}', { status: 404 });
    }),
  );

  function AttemptDestinationProbe() {
    const loc = useLocation();
    return <p data-testid="return-to">{(loc.state as { returnTo?: string } | null)?.returnTo ?? ''}</p>;
  }

  render(
    <MemoryRouter initialEntries={[`/exams/${EXAM_ID}`]}>
      <Routes>
        <Route path="/exams/:examId" element={<ExamBuilder />} />
        <Route path="/attempts/:attemptId" element={<AttemptDestinationProbe />} />
      </Routes>
    </MemoryRouter>,
  );

  const resumeBtn = await screen.findByRole('button', { name: 'Tiếp tục làm bài' });
  fireEvent.click(resumeBtn);
  expect(await screen.findByTestId('return-to')).toHaveTextContent(`/exams/${EXAM_ID}`);
});

test('ExamBuilder displays bank/chapter question counts and warns when mixed counts exceed availability', async () => {
  const bank = makeBank();
  render(
    <MemoryRouter>
      <ExamBuilder bankId={BANK_ID} bank={bank} />
    </MemoryRouter>,
  );

  expect(screen.getByText('Kho nguồn: 15 câu hỏi · 3 chương')).toBeInTheDocument();

  const scopeSelect = screen.getByLabelText('Phạm vi đề');
  fireEvent.click(scopeSelect);
  expect(screen.getByRole('option', { name: 'Cả bộ câu hỏi (15 câu)' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('option', { name: 'Theo chương' }));

  const chapterSelect = screen.getByLabelText('Chọn chương');
  fireEvent.click(chapterSelect);
  expect(screen.getByRole('option', { name: '1. Chương 1 (5 câu)' })).toBeInTheDocument();
  expect(screen.getByRole('option', { name: '2. Chương 2 (6 câu)' })).toBeInTheDocument();
  expect(screen.getByRole('option', { name: '3. Chương 3 (4 câu)' })).toBeInTheDocument();
  fireEvent.keyDown(chapterSelect, { key: 'Escape' });

  selectCustomOption(scopeSelect, 'Đề trộn');
  const totalInput = screen.getByLabelText('Tổng số câu');
  expect(totalInput).toHaveAttribute('max', '15');
  expect(screen.getByText('Tối đa 15 câu trong kho')).toBeInTheDocument();
  expect(screen.getByText('Hiện có 5 câu')).toBeInTheDocument();
  expect(screen.getByText('Hiện có 6 câu')).toBeInTheDocument();
  expect(screen.getByText('Hiện có 4 câu')).toBeInTheDocument();

  const ch1Input = screen.getByLabelText('Số câu Chương 1');
  expect(ch1Input).toHaveAttribute('max', '5');

  fireEvent.change(totalInput, { target: { value: '20' } });
  expect(screen.getByText('Vượt quá số câu hiện có trong kho (15 câu).')).toBeInTheDocument();

  fireEvent.change(ch1Input, { target: { value: '7' } });
  const ch1Resolved = screen.getByTestId(`resolved-count-${CH1_ID}`);
  expect(ch1Resolved).toHaveTextContent('7 / 5 câu');
  expect(ch1Resolved).toHaveTextContent('vượt quá số câu hiện có');
  expect(ch1Resolved.style.color).toBe('var(--danger)');
});

test('ExamValidationPanel không gắn returnTo không hợp lệ hoặc trùng /banks/:bankId', () => {
  const report = {
    blocking_issues: [
      {
        code: 'missing_answer',
        message: 'Chưa có đáp án đúng.',
        question_id: QUESTION_ID,
        chapter_id: CH1_ID,
      },
    ],
    warnings: [],
  };
  for (const invalidTarget of ['//evil.example', 'https://evil.example', `/banks/${BANK_ID}`]) {
    const { unmount } = render(
      <MemoryRouter initialEntries={[`/exams/${EXAM_ID}`]}>
        <ExamValidationPanel bankId={BANK_ID} report={report} returnTo={invalidTarget} />
      </MemoryRouter>,
    );
    const fixLink = screen.getByRole('link', { name: /Mở câu để sửa/i });
    expect(fixLink).toHaveAttribute('href', `/banks/${BANK_ID}?questionId=${QUESTION_ID}`);
    unmount();
  }
});

test('ExamBuilder mở với ?revalidate=1 tự gọi /validate, cập nhật báo cáo và xóa revalidate khỏi URL', async () => {
  const bank = makeBank();
  const exam = {
    ...makeExam(),
    latest_validation: {
      valid: false,
      blocking_issues: [
        {
          code: 'missing_answer',
          message: 'Câu hỏi chưa có đáp án đúng.',
          question_id: QUESTION_ID,
          chapter_id: CH1_ID,
        },
      ],
      warnings: [],
    },
  };
  let validateCalls = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation((input: string, init?: RequestInit) => {
      if (input === `/api/v1/exams/${EXAM_ID}` && (!init?.method || init.method === 'GET')) {
        return Promise.resolve(new Response(JSON.stringify(exam)));
      }
      if (input === `/api/v1/banks/${BANK_ID}`) {
        return Promise.resolve(new Response(JSON.stringify(bank)));
      }
      if (input === `/api/v1/exams/${EXAM_ID}/attempts`) {
        return Promise.resolve(new Response(JSON.stringify([])));
      }
      if (input === `/api/v1/exams/${EXAM_ID}/validate` && init?.method === 'POST') {
        validateCalls += 1;
        return Promise.resolve(
          new Response(JSON.stringify({ valid: true, blocking_issues: [], warnings: [] })),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 404 }));
    }),
  );

  function LocationProbe() {
    const loc = useLocation();
    return <div data-testid="loc-search">{loc.search}</div>;
  }

  render(
    <MemoryRouter initialEntries={[`/exams/${EXAM_ID}?revalidate=1`]}>
      <Routes>
        <Route
          path="/exams/:examId"
          element={
            <>
              <ExamBuilder />
              <LocationProbe />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );

  expect(await screen.findByText('Đề hợp lệ, không có lỗi chặn công bố.')).toBeInTheDocument();
  expect(validateCalls).toBe(1);
  await waitFor(() => {
    expect(screen.getByTestId('loc-search')).toHaveTextContent('');
  });
});
