import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, test, vi } from 'vitest';
import ReviewWorkspace from '../features/library/ReviewWorkspace';
import { selectCustomOption } from './selectHelper';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setup() {
  const chapter = { id: 'chapter', title: 'One', order: 0 };
  let bank = {
    id: 'bank',
    title: 'Library',
    revision: 3,
    question_count: 2,
    issue_count: 0,
    chapters: [chapter, { id: 'other', title: 'Two', order: 1 }],
    sources: [],
  };
  let questions = ['a', 'b'].map((id) => ({
    id,
    chapter_id: 'chapter',
    stem: [{ text: id }],
    choices: [],
    revision: 1,
  }));
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'DELETE') {
      questions = questions.filter((q) => !url.includes(`/questions/${q.id}?`));
      bank = { ...bank, revision: bank.revision + 1, question_count: questions.length };
      return Response.json(bank);
    }
    if (init?.method === 'POST') {
      return Response.json(
        { code: 'stale_revision', message: 'Dữ liệu đã thay đổi.' },
        { status: 409 },
      );
    }
    if (url.endsWith('/banks/bank')) return Response.json(bank);
    if (url.includes('/banks/bank/questions')) {
      return Response.json({ items: questions, total: questions.length });
    }
    const q = questions.find((item) => url.includes(`/questions/${item.id}`));
    if (url.endsWith('/position')) {
      const i = questions.indexOf(q!);
      return Response.json({
        index: i,
        total: questions.length,
        previous_id: questions[i - 1]?.id ?? null,
        next_id: questions[i + 1]?.id ?? null,
      });
    }
    if (url.endsWith('/preview')) return Response.json({ ...q, issues: [] });
    return Response.json(q ?? {});
  });
  vi.stubGlobal('fetch', fetcher);
  render(
    <MemoryRouter>
      <ReviewWorkspace bankId="bank" />
    </MemoryRouter>,
  );
  return fetcher;
}

test('question edges, stale move preserves draft, delete cancel and select next', async () => {
  const fetcher = setup();
  fireEvent.click(await screen.findByRole('button', { name: 'Sửa Câu 1' }));
  await screen.findByLabelText('Nội dung câu hỏi');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Đưa câu lên' })).toBeDisabled());
  expect(screen.getByRole('button', { name: 'Đưa câu xuống' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Đưa câu xuống' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Dữ liệu đã thay đổi.');

  fireEvent.click(screen.getByRole('button', { name: 'Xóa câu' }));
  const dialog = screen.getByRole('dialog', { name: 'Xóa câu hỏi' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Hủy' }));
  expect(fetcher.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);

  fireEvent.click(screen.getByRole('button', { name: 'Xóa câu' }));
  fireEvent.click(
    within(screen.getByRole('dialog', { name: 'Xóa câu hỏi' })).getByRole('button', {
      name: 'Xác nhận xóa câu',
    }),
  );
  await waitFor(() => expect(screen.getByLabelText('Nội dung câu hỏi')).toHaveValue('b'));
});

test('chapter controls replace numeric order; deletion requires explicit action and target', async () => {
  setup();
  fireEvent.click(await screen.findByRole('button', { name: /^Thêm$/ }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Quản lý chương' }));
  const dialog = screen.getByRole('dialog', { name: 'Quản lý chương' });
  fireEvent.click(within(dialog).getAllByRole('button', { name: /^Sửa$/ })[0]);
  expect(within(dialog).queryByRole('spinbutton')).not.toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: 'Đưa chương One lên' })).toBeDisabled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Xóa chương One' }));
  await within(dialog).findByText('Chương “One” có 2 câu hỏi.');
  expect(within(dialog).getByRole('button', { name: 'Xác nhận xóa chương' })).toBeDisabled();
  fireEvent.click(within(dialog).getByLabelText('Chuyển câu sang chương khác rồi xóa chương'));
  expect(within(dialog).getByRole('button', { name: 'Xác nhận xóa chương' })).toBeDisabled();
  selectCustomOption(within(dialog).getByLabelText('Chương nhận câu hỏi'), 'Two');
  expect(within(dialog).getByRole('button', { name: 'Xác nhận xóa chương' })).toBeEnabled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Hủy xóa chương' }));
  expect(within(dialog).queryByText('Chương “One” có 2 câu hỏi.')).not.toBeInTheDocument();
});

test('cancelled dirty warning preserves text and prevents destructive selection or insertion', async () => {
  const fetcher = setup();
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  fireEvent.click(await screen.findByRole('button', { name: 'Sửa Câu 1' }));
  fireEvent.change(await screen.findByLabelText('Nội dung câu hỏi'), {
    target: { value: 'Unsaved draft' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Chèn câu sau' }));
  expect(confirm).toHaveBeenCalled();
  expect(fetcher.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  expect(screen.getByLabelText('Nội dung câu hỏi')).toHaveValue('Unsaved draft');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Xóa câu' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Xóa câu' }));
  expect(screen.queryByRole('dialog', { name: 'Xóa câu hỏi' })).not.toBeInTheDocument();
});

test('displays source_number and preserves original labels after move', async () => {
  const chapter = { id: 'chapter', title: 'One', order: 0 };
  const bank = {
    id: 'bank',
    title: 'Library',
    revision: 3,
    question_count: 2,
    issue_count: 0,
    created_at: '2026-12-15T00:00:00Z',
    chapters: [chapter],
    sources: [],
  };
  let questions = [
    {
      id: 'q6',
      chapter_id: 'chapter',
      source_number: '6',
      bank_position: 6,
      stem: [{ text: 'Câu gốc 6' }],
      choices: [],
      revision: 1,
    },
    {
      id: 'q7',
      chapter_id: 'chapter',
      source_number: '7',
      bank_position: 7,
      stem: [{ text: 'Câu gốc 7' }],
      choices: [],
      revision: 1,
    },
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/questions/q7/move') && init?.method === 'POST') {
        questions = [
          { ...questions[1], bank_position: 6 },
          { ...questions[0], bank_position: 7 },
        ];
        bank.revision += 1;
        return Response.json(bank);
      }
      if (url.endsWith('/banks/bank')) return Response.json(bank);
      if (url.includes('/banks/bank/questions')) {
        return Response.json({ items: questions, total: questions.length });
      }
      const q = questions.find((item) => url.includes(`/questions/${item.id}`));
      if (url.endsWith('/position')) {
        const i = questions.indexOf(q!);
        return Response.json({
          index: i,
          total: questions.length,
          previous_id: questions[i - 1]?.id ?? null,
          next_id: questions[i + 1]?.id ?? null,
        });
      }
      if (url.endsWith('/preview')) return Response.json({ ...q, issues: [] });
      return Response.json(q ?? {});
    }),
  );

  render(
    <MemoryRouter>
      <ReviewWorkspace bankId="bank" />
    </MemoryRouter>,
  );

  await screen.findByRole('button', { name: 'Sửa Câu 7' });
  expect(screen.queryByText(/Số trong tài liệu/)).not.toBeInTheDocument();
  expect(document.querySelector('.q-source')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Sửa Câu 7' }));
  const drawer = screen.getByRole('dialog');
  expect(drawer).toHaveClass('modal-editor');
  expect(drawer.closest('.modal-dialog')).toBeInTheDocument();
  expect(drawer.closest('.modal-drawer')).toBeNull();
  expect(within(drawer).getByRole('button', { name: 'Hủy' })).toBeInTheDocument();
  expect(within(drawer).getByRole('button', { name: 'Lưu nháp' })).toBeInTheDocument();
  expect(within(drawer).getByRole('heading', { level: 2, name: 'Chỉnh sửa Câu 7' })).toBeInTheDocument();
  expect(within(drawer).getByRole('heading', { level: 3, name: 'Chỉnh sửa Câu 7' })).toBeInTheDocument();

  await waitFor(() => expect(within(drawer).getByRole('button', { name: 'Đưa câu lên' })).toBeEnabled());
  fireEvent.click(within(drawer).getByRole('button', { name: 'Đưa câu lên' }));

  await waitFor(() => {
    const cards = document.querySelectorAll('.q-doc-card');
    expect(cards[0]).toHaveTextContent('Câu gốc 7');
    expect(cards[1]).toHaveTextContent('Câu gốc 6');
  });
  // Card and drawer labels preserve source_number (7 and 6) after reordering
  expect(within(drawer).getByRole('heading', { level: 2, name: 'Chỉnh sửa Câu 7' })).toBeInTheDocument();
  expect(within(drawer).getByRole('heading', { level: 3, name: 'Chỉnh sửa Câu 7' })).toBeInTheDocument();
  const cards = document.querySelectorAll('.q-doc-card');
  expect(cards[0].querySelector('.q-num')).toHaveTextContent('Câu 7');
  expect(cards[0]).toHaveTextContent('Câu gốc 7');
  expect(cards[0].querySelector('.q-source')).toBeNull();
  expect(cards[1].querySelector('.q-num')).toHaveTextContent('Câu 6');
  expect(cards[1]).toHaveTextContent('Câu gốc 6');
  expect(cards[1].querySelector('.q-source')).toBeNull();
});

test('quick-delete button on question card deletes without opening drawer and renumbers continuously', async () => {
  const chapter = { id: 'chapter', title: 'One', order: 0 };
  let bank = {
    id: 'bank',
    title: 'Library',
    revision: 3,
    question_count: 51,
    issue_count: 0,
    created_at: '2026-12-15T00:00:00Z',
    chapters: [chapter],
    sources: [],
  };
  let allQuestions = Array.from({ length: 51 }, (_, idx) => ({
    id: `q-${idx + 1}`,
    chapter_id: 'chapter',
    bank_position: idx + 1,
    source_number: null,
    stem: [{ text: `Đề bài ${idx + 1}` }],
    choices: [],
    revision: 1,
  }));

  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'DELETE') {
      allQuestions = allQuestions
        .filter((q) => !url.includes(`/questions/${q.id}?`))
        .map((q, idx) => ({ ...q, bank_position: idx + 1 }));
      bank = { ...bank, revision: bank.revision + 1, question_count: allQuestions.length };
      return Response.json(bank);
    }
    if (url.endsWith('/banks/bank')) return Response.json(bank);
    if (url.includes('/banks/bank/questions')) {
      const parsed = new URL(url, 'http://localhost');
      const offset = Number(parsed.searchParams.get('offset') ?? '0');
      const limit = Number(parsed.searchParams.get('limit') ?? '50');
      return Response.json({
        items: allQuestions.slice(offset, offset + limit),
        total: allQuestions.length,
      });
    }
    const q = allQuestions.find((item) => url.includes(`/questions/${item.id}`));
    if (url.endsWith('/position')) {
      const i = allQuestions.indexOf(q!);
      return Response.json({
        index: i,
        total: allQuestions.length,
        previous_id: allQuestions[i - 1]?.id ?? null,
        next_id: allQuestions[i + 1]?.id ?? null,
      });
    }
    return Response.json(q ?? {});
  });
  vi.stubGlobal('fetch', fetcher);

  render(
    <MemoryRouter>
      <ReviewWorkspace bankId="bank" />
    </MemoryRouter>,
  );

  // Page 1 shows Câu 1..50; each .q-doc-actions groups Sửa and Xóa buttons
  const firstEditBtn = await screen.findByRole('button', { name: 'Sửa Câu 1' });
  const firstDeleteBtn = screen.getByRole('button', { name: 'Xóa Câu 1' });
  expect(firstDeleteBtn).toHaveAttribute('title', 'Xóa Câu 1');
  expect(firstEditBtn.closest('.q-doc-actions')).toContainElement(firstDeleteBtn);

  // Go to page 2 (only Câu 51) and delete it via quick-delete button
  fireEvent.click(screen.getByRole('button', { name: 'Trang 2' }));
  const delete51Btn = await screen.findByRole('button', { name: 'Xóa Câu 51' });
  fireEvent.click(delete51Btn);

  // Confirm modal opens; Drawer is NOT open
  const dialog = screen.getByRole('dialog', { name: 'Xóa câu hỏi' });
  expect(screen.queryByRole('heading', { name: /^Chỉnh sửa/ })).not.toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Xác nhận xóa câu' }));

  // Automatically steps back to page 1 (50 questions left), Drawer remains closed
  await screen.findByRole('button', { name: 'Sửa Câu 50' });
  expect(screen.queryByRole('heading', { name: /^Chỉnh sửa/ })).not.toBeInTheDocument();

  // Delete Câu 1 on page 1 -> list renumbers continuously Câu 1..49 without opening Drawer
  fireEvent.click(screen.getByRole('button', { name: 'Xóa Câu 1' }));
  const dialog2 = screen.getByRole('dialog', { name: 'Xóa câu hỏi' });
  expect(dialog2).toHaveTextContent('Xóa Câu 1:');
  fireEvent.click(within(dialog2).getByRole('button', { name: 'Xác nhận xóa câu' }));

  await waitFor(() => expect(screen.queryByText('Đề bài 1')).not.toBeInTheDocument());
  expect(screen.queryByRole('heading', { name: /^Chỉnh sửa/ })).not.toBeInTheDocument();
  const cards = document.querySelectorAll('.q-doc-card');
  expect(cards).toHaveLength(49);
  expect(cards[0].querySelector('.q-num')).toHaveTextContent('Câu 1');
  expect(cards[0]).toHaveTextContent('Đề bài 2');
  expect(cards[48].querySelector('.q-num')).toHaveTextContent('Câu 49');
});
