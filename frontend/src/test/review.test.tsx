import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { components } from '../api/types';
import ReviewWorkspace, { parseQuestionNumberQuery } from '../features/library/ReviewWorkspace';
import CleanPreview from '../features/library/CleanPreview';
import BankList from '../features/library/BankList';
import SourcePanel from '../features/library/SourcePanel';
import { selectCustomOption } from './selectHelper';

type BankDetail = components['schemas']['BankDetail'];
type QuestionPage = components['schemas']['QuestionPage'];
type QuestionDraft = components['schemas']['QuestionDraft'];
type CleanQuestion = components['schemas']['CleanQuestion'];
type SourceBlockPage = components['schemas']['SourceBlockPage'];

const BANK_ID = '11111111-1111-1111-1111-111111111111';
const CHAPTER_1 = '22222222-2222-2222-2222-222222222221';
const CHAPTER_2 = '22222222-2222-2222-2222-222222222222';
const QUESTION_ID = '33333333-3333-3333-3333-333333333333';
const CHOICE_A = '44444444-4444-4444-4444-444444444441';
const CHOICE_B = '44444444-4444-4444-4444-444444444442';
const CHOICE_C = '44444444-4444-4444-4444-444444444443';
const SOURCE_ID = '55555555-5555-5555-5555-555555555555';

function makeBank(): BankDetail {
  return {
    id: BANK_ID,
    title: 'Đề Giải tích 1',
    revision: 3,
    question_count: 1,
    issue_count: 0,
    created_at: '2026-12-15T00:00:00Z',
    chapters: [
      { id: CHAPTER_1, title: 'Chương 1: Giới hạn', order: 1 },
      { id: CHAPTER_2, title: 'Chương 2: Đạo hàm', order: 2 },
    ],
    sources: [
      {
        id: SOURCE_ID,
        filename: 'de-giai-tich.docx',
        role: 'questions',
        kind: 'docx',
        sha256: 'abc',
        size_bytes: 1024,
        page_count: null,
      },
    ],
  };
}

function makeQuestion(): QuestionDraft {
  return {
    id: QUESTION_ID,
    chapter_id: CHAPTER_1,
    source_number: '1',
    stem: [{ text: 'Tính giới hạn của 1/n khi n tiến tới vô cùng', bold: false, underline: false }],
    choices: [
      { id: CHOICE_A, content: [{ text: '0', bold: false, underline: false }], source_refs: [] },
      { id: CHOICE_B, content: [{ text: '1', bold: false, underline: false }], source_refs: [] },
      { id: CHOICE_C, content: [{ text: 'Vô cùng', bold: false, underline: false }], source_refs: [] },
    ],
    choice_format_decisions: {},
    correct_choice_id: CHOICE_A,
    explanation: [{ text: 'Khi n lớn dần thì 1/n tiến về 0', bold: false, underline: false }],
    source_refs: [{ document_id: SOURCE_ID, block_ids: ['blk-1'], page: null, bbox: null }],
    answer_evidence: [],
    issues: [],
    revision: 2,
  };
}

function makeCleanPreview(xss = false): CleanQuestion {
  return {
    id: QUESTION_ID,
    stem: [
      {
        text: xss ? '<script>alert(1)</script> Câu hỏi sạch' : 'Tính giới hạn của 1/n khi n tiến tới vô cùng',
        bold: false,
        underline: false,
      },
    ],
    choices: [
      { id: CHOICE_A, content: [{ text: '0', bold: false, underline: false }] },
      { id: CHOICE_B, content: [{ text: '1', bold: false, underline: false }] },
    ],
    issues: [],
  };
}

function makeSourceBlocks(xss = false): SourceBlockPage {
  return {
    items: [
      {
        id: 'blk-1',
        order: 1,
        kind: 'paragraph',
        runs: [
          {
            text: xss ? '<script>alert(1)</script> Nội dung nguồn gốc' : 'Câu 1. Tính giới hạn...',
            bold: false,
            underline: false,
          },
        ],
        source: { document_id: SOURCE_ID, block_ids: ['blk-1'], page: null, bbox: null },
      },
    ],
    total: 1,
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderOperationWorkspace(failOperation = false) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST' || init?.method === 'PATCH') return new Response(JSON.stringify({ code: 'revision_conflict', message: 'Dữ liệu đã thay đổi. Vui lòng tải lại và thử lại.' }), { status: failOperation ? 409 : 400 });
    if (url.endsWith(`/banks/${BANK_ID}`)) return new Response(JSON.stringify(makeBank()));
    if (url.includes(`/banks/${BANK_ID}/questions`)) return new Response(JSON.stringify({items:[makeQuestion()], total:1}));
    if (url.endsWith('/preview')) return new Response(JSON.stringify(makeCleanPreview()));
    return new Response(JSON.stringify(makeSourceBlocks()));
  }));
  render(<MemoryRouter initialEntries={[`/banks/${BANK_ID}`]}><Routes><Route path="/banks/:bankId" element={<ReviewWorkspace />} /></Routes></MemoryRouter>);
}

test('source drawer enters and contains focus, inerts background, and restores focus on close', async () => {
  renderOperationWorkspace();
  const trigger = await screen.findByRole('button', { name: 'Đối chiếu nguồn' });
  expect(screen.getByRole('link', { name: 'Tạo đề thi' })).toHaveAttribute('href', `/banks/${BANK_ID}/exams`);
  trigger.focus();
  fireEvent.click(trigger);
  const drawer = screen.getByRole('dialog', { name: 'Đối chiếu nguồn gốc' });
  expect(drawer).toHaveAttribute('aria-modal', 'true');
  expect(drawer.contains(document.activeElement)).toBe(true);
  expect(trigger.closest('[inert]')).not.toBeNull();
  const first = within(drawer).getByRole('button', { name: 'Đóng' });
  const last = within(drawer).getByRole('combobox', { name: 'Tệp nguồn' });
  last.focus();
  fireEvent.keyDown(document, { key: 'Tab' });
  expect(first).toHaveFocus();
  fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
  expect(last).toHaveFocus();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(trigger).toHaveFocus();
  expect(trigger.closest('[inert]')).toBeNull();
  fireEvent.click(trigger);
  const reopenedDrawer = screen.getByRole('dialog', { name: 'Đối chiếu nguồn gốc' });
  expect(within(reopenedDrawer).queryByRole('button', { name: 'Đóng nguồn gốc' })).not.toBeInTheDocument();
  fireEvent.click(within(reopenedDrawer).getByRole('button', { name: 'Đóng' }));
  expect(trigger).toHaveFocus();
});

test('merge/split button and menu item are removed from ReviewWorkspace', async () => {
  renderOperationWorkspace(true);
  const moreBtn = await screen.findByRole('button', { name: /^Thêm$/ });
  expect(screen.queryByRole('button', { name: 'Gộp / tách câu hỏi' })).not.toBeInTheDocument();
  fireEvent.click(moreBtn);
  const menu = screen.getByRole('menu', { name: 'Thao tác bộ câu hỏi' });
  expect(within(menu).queryByRole('menuitem', { name: 'Gộp / tách câu hỏi' })).not.toBeInTheDocument();
  expect(within(menu).queryByRole('menuitem', { name: /Ảnh từ tài liệu|Đóng khay ảnh/ })).not.toBeInTheDocument();
  expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent?.trim())).toEqual([
    'Đổi tên bộ',
    'Quản lý chương',
    'Mở tài liệu gốc',
    'Xóa bộ câu hỏi',
  ]);
});

test('chapter creation and edit failures are actionable inside the chapter dialog', async () => {
  renderOperationWorkspace(true);
  const moreBtn = await screen.findByRole('button', { name: /^Thêm$/ });
  expect(moreBtn).toHaveAttribute('aria-expanded', 'false');
  expect(moreBtn.querySelector('.chevron')).toBeInTheDocument();
  fireEvent.click(moreBtn);
  expect(moreBtn).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(screen.getByRole('menuitem', { name: 'Quản lý chương' }));
  let dialog = screen.getByRole('dialog', { name: 'Quản lý chương' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm chương' }));
  expect(within(dialog).getByRole('alert')).toHaveTextContent('Vui lòng nhập tên chương');
  expect(within(dialog).getByRole('alert')).toHaveFocus();
  fireEvent.change(within(dialog).getByLabelText('Thêm chương mới'), { target: { value: 'Chương mới' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm chương' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Dữ liệu đã thay đổi');
  fireEvent.click(within(dialog).getAllByRole('button', { name: 'Sửa' })[0]);
  expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu chương' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Dữ liệu đã thay đổi');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Đóng' }));
  fireEvent.click(screen.getByRole('button', { name: /^Thêm$/ }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Quản lý chương' }));
  dialog = screen.getByRole('dialog', { name: 'Quản lý chương' });
  expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
});

test('CleanPreview labels clean and legacy choices once, preserving author initials and styles', async () => {
  const preview = makeCleanPreview();
  preview.choices = ['A. C. Mác', 'V.I. Lênin', 'C. Mác', '(D) Ph. Ăngghen'].map((text, i) => ({
    id: `choice-${i}`, content: [{ text: text.slice(0, 1), bold: false, underline: false },
      { text: text.slice(1), bold: true, underline: false }],
  }));
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(preview))));
  const { container } = render(<CleanPreview questionId={QUESTION_ID} />);
  await screen.findByText('Đề bài:');
  const choices = container.querySelectorAll('li');
  expect(Array.from(choices, (li) => li.textContent)).toEqual([
    'A. C. Mác', 'B. V.I. Lênin', 'C. C. Mác', 'D. Ph. Ăngghen',
  ]);
  expect(choices[0].querySelector('span[style]')).toHaveTextContent('C. Mác');
  expect(choices[0].querySelector('span[style]')).toHaveStyle({ fontWeight: 600 });
  expect(container.querySelector('ol')).toHaveClass('clean-choices');
});

test('BankList requires confirmation, allows cancellation and removes bank after 204', async () => {
  const bank = makeBank();
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
    init?.method === 'DELETE' ? new Response(null, { status: 204 }) : new Response(JSON.stringify([bank])));
  vi.stubGlobal('fetch', fetchMock);
  render(<MemoryRouter><BankList /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: `Xóa bộ câu hỏi ${bank.title}` }));
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(0);
  let dialog = screen.getByRole('dialog', { name: 'Xóa bộ câu hỏi?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Hủy' }));
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: `Xóa bộ câu hỏi ${bank.title}` }));
  dialog = screen.getByRole('dialog', { name: 'Xóa bộ câu hỏi?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Xác nhận xóa' }));
  await waitFor(() => expect(screen.queryByText(bank.title)).not.toBeInTheDocument());
  expect(fetchMock.mock.calls.find(([, init]) => init?.method === 'DELETE')?.[0]).toBe(`/api/v1/banks/${BANK_ID}`);
});

test('BankList keeps bank and shows API error when deletion fails', async () => {
  const bank = makeBank();
  vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
    init?.method === 'DELETE'
      ? new Response(JSON.stringify({ code: 'delete_failed', message: 'Không thể xóa bộ này.', details: null }), { status: 500 })
      : new Response(JSON.stringify([bank]))));
  render(<MemoryRouter><BankList /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: `Xóa bộ câu hỏi ${bank.title}` }));
  const dialog = screen.getByRole('dialog', { name: 'Xóa bộ câu hỏi?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Xác nhận xóa' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Không thể xóa bộ này.');
  expect(screen.getByRole('link', { name: bank.title })).toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: 'Xác nhận xóa' })).toBeEnabled();
});

describe('ReviewWorkspace & QuestionEditor', () => {
  test('sửa tên bộ câu hỏi, thêm/bớt lựa chọn, sửa đáp án, giải thích và chuyển chương', async () => {
    const bank = makeBank();
    const question = makeQuestion();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (url.endsWith(`/api/v1/banks/${BANK_ID}`) && method === 'GET') {
        return new Response(JSON.stringify(bank), { status: 200 });
      }
      if (url.endsWith(`/api/v1/banks/${BANK_ID}`) && method === 'PATCH') {
        const body = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ ...bank, title: body.title, revision: bank.revision + 1 }), {
          status: 200,
        });
      }
      if (url.includes(`/api/v1/banks/${BANK_ID}/questions`) && method === 'GET') {
        const page: QuestionPage = { items: [question], total: 1 };
        return new Response(JSON.stringify(page), { status: 200 });
      }
      if (url.endsWith(`/api/v1/questions/${QUESTION_ID}/preview`)) {
        return new Response(JSON.stringify(makeCleanPreview()), { status: 200 });
      }
      if (url.includes(`/api/v1/sources/${SOURCE_ID}/blocks`)) {
        return new Response(JSON.stringify(makeSourceBlocks()), { status: 200 });
      }
      if (url.endsWith(`/api/v1/questions/${QUESTION_ID}`) && method === 'PUT') {
        const body = JSON.parse(String(init?.body));
        Object.assign(question, { ...body.question, revision: body.revision + 1 });
        return new Response(JSON.stringify({ ...body.question, revision: body.revision + 1 }), { status: 200 });
      }
      if (url.endsWith(`/api/v1/questions/${QUESTION_ID}/position`)) return Response.json({ index: 0, total: 1, previous_id: null, next_id: null });
      return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={[`/banks/${BANK_ID}`]}>
        <Routes>
          <Route path="/banks/:bankId" element={<ReviewWorkspace />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /^Thêm$/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đổi tên bộ' }));
    const renameDialog = screen.getByRole('dialog', { name: 'Đổi tên bộ câu hỏi' });
    const bankTitleInput = within(renameDialog).getByLabelText('Tên bộ câu hỏi');
    expect(bankTitleInput).toHaveValue('Đề Giải tích 1');

    fireEvent.change(bankTitleInput, { target: { value: 'Đề Giải tích 1 (đã sửa)' } });
    fireEvent.click(within(renameDialog).getByRole('button', { name: 'Lưu tên bộ' }));

    await waitFor(() => {
      const patchCall = fetchMock.mock.calls.find(
        ([u, i]) => String(u).endsWith(`/api/v1/banks/${BANK_ID}`) && i?.method === 'PATCH',
      );
      expect(patchCall).toBeDefined();
      expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual({
        title: 'Đề Giải tích 1 (đã sửa)',
        revision: 3,
      });
    });

    // Mở drawer sửa câu hỏi, chuyển chương, thêm và bớt lựa chọn, sửa lời giải, đổi đáp án đúng
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa Câu 1' }));
    const chapterSelect = await screen.findByLabelText('Chương');
    selectCustomOption(chapterSelect, 'Chương 2: Đạo hàm');

    fireEvent.click(screen.getByRole('button', { name: 'Thêm lựa chọn' }));
    const choiceInputsAfterAdd = screen.getAllByLabelText(/Nội dung lựa chọn/i);
    expect(choiceInputsAfterAdd).toHaveLength(4);
    fireEvent.change(choiceInputsAfterAdd[3], { target: { value: 'Không tồn tại' } });

    const removeButtons = screen.getAllByRole('button', { name: /Xóa lựa chọn/i });
    fireEvent.click(removeButtons[2]);
    expect(screen.getAllByLabelText(/Nội dung lựa chọn/i)).toHaveLength(3);

    const correctRadios = screen.getAllByRole('radio', { name: /Đáp án đúng/i });
    fireEvent.click(correctRadios[1]);

    const explanationInput = screen.getByLabelText('Lời giải');
    fireEvent.change(explanationInput, { target: { value: 'Lời giải mới chi tiết' } });

    expect(screen.getByText('Chưa lưu')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));

    expect(await screen.findByText('Đã lưu')).toBeInTheDocument();
    const putCall = fetchMock.mock.calls.find(
      ([u, i]) => String(u).endsWith(`/api/v1/questions/${QUESTION_ID}`) && i?.method === 'PUT',
    );
    expect(putCall).toBeDefined();
    const sent = JSON.parse(String(putCall?.[1]?.body));
    expect(sent.revision).toBe(2);
    expect(sent.question.chapter_id).toBe(CHAPTER_2);
    expect(sent.question.choices).toHaveLength(3);
    expect(sent.question.correct_choice_id).toBe(CHOICE_B);
    expect(sent.question.explanation[0].text).toBe('Lời giải mới chi tiết');
  });

  test('original immediate change-to-save schedule: giữ nguyên draft và không báo Đã lưu khi gặp lỗi 409 hoặc mất mạng', async () => {
    const bank = makeBank();
    const question = makeQuestion();
    let putCount = 0;
    const submittedStems: QuestionDraft["stem"][] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith(`/api/v1/banks/${BANK_ID}`)) {
        return new Response(JSON.stringify(bank), { status: 200 });
      }
      if (url.includes(`/api/v1/banks/${BANK_ID}/questions`)) {
        return new Response(JSON.stringify({ items: [question], total: 1 }), { status: 200 });
      }
      if (url.endsWith(`/api/v1/questions/${QUESTION_ID}/preview`)) {
        return new Response(JSON.stringify(makeCleanPreview()), { status: 200 });
      }
      if (url.includes(`/api/v1/sources/${SOURCE_ID}/blocks`)) {
        return new Response(JSON.stringify(makeSourceBlocks()), { status: 200 });
      }
      if (url.endsWith(`/api/v1/questions/${QUESTION_ID}`) && method === 'PUT') {
        submittedStems.push((JSON.parse(String(init?.body)) as { question: QuestionDraft }).question.stem);
        putCount += 1;
        if (putCount === 1) {
          return new Response(
            JSON.stringify({
              code: 'revision_conflict',
              message: 'Phiên bản câu hỏi đã thay đổi trên máy chủ. Vui lòng tải lại.',
              details: null,
            }),
            { status: 409 },
          );
        }
        throw new TypeError('Failed to fetch');
      }
      return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={[`/banks/${BANK_ID}`]}>
        <Routes>
          <Route path="/banks/:bankId" element={<ReviewWorkspace />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Sửa Câu 1' }));
    const stemInput = await screen.findByLabelText('Nội dung câu hỏi');
    fireEvent.change(stemInput, { target: { value: 'Tiêu đề đang sửa' } });

    // Lần 1: lỗi 409
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Phiên bản câu hỏi đã thay đổi');
    expect(submittedStems).toHaveLength(putCount);
    expect(submittedStems[putCount - 1]).toEqual([{ text: 'Tiêu đề đang sửa', bold: false, underline: false }]);
    expect(screen.getByDisplayValue('Tiêu đề đang sửa')).toBeInTheDocument();
    expect(screen.queryByText('Đã lưu')).not.toBeInTheDocument();

    // Lần 2: mất mạng
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Không thể kết nối máy chủ');
    expect(submittedStems).toHaveLength(putCount);
    expect(submittedStems[putCount - 1]).toEqual([{ text: 'Tiêu đề đang sửa', bold: false, underline: false }]);
    expect(screen.getByDisplayValue('Tiêu đề đang sửa')).toBeInTheDocument();
    expect(screen.queryByText('Đã lưu')).not.toBeInTheDocument();
  });

  test.each(['baseline', 'refresh', 'initial'])('giữ nguyên draft và không báo Đã lưu khi gặp lỗi 409 hoặc mất mạng', async (schedule) => {
    const pendingRefresh = schedule === 'refresh';
    const bank = makeBank();
    const question = makeQuestion();
    let putCount = 0;
    let listCount = 0;
    let releaseList!: () => void;
    const pendingList = new Promise<void>((resolve) => { releaseList = resolve; });
    let expectedStem: QuestionDraft["stem"];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith(`/api/v1/banks/${BANK_ID}`)) {
        return new Response(JSON.stringify(bank), { status: 200 });
      }
      if (url.includes(`/api/v1/banks/${BANK_ID}/questions`)) {
        listCount += 1;
        if (schedule === 'initial' && listCount === 1) await pendingList;
        if (pendingRefresh && listCount === 2) await pendingList;
        return new Response(JSON.stringify({ items: [question], total: 1 }), { status: 200 });
      }
      if (url.endsWith(`/api/v1/questions/${QUESTION_ID}/preview`)) {
        return new Response(JSON.stringify(makeCleanPreview()), { status: 200 });
      }
      if (url.includes(`/api/v1/sources/${SOURCE_ID}/blocks`)) {
        return new Response(JSON.stringify(makeSourceBlocks()), { status: 200 });
      }
      if (url.endsWith(`/api/v1/questions/${QUESTION_ID}`) && method === 'PUT') {
        const sent = JSON.parse(String(init?.body)) as { question: QuestionDraft };
        expect(sent.question.stem).toEqual(expectedStem);
        putCount += 1;
        if (putCount === 1) {
          return new Response(
            JSON.stringify({
              code: 'revision_conflict',
              message: 'Phiên bản câu hỏi đã thay đổi trên máy chủ. Vui lòng tải lại.',
              details: null,
            }),
            { status: 409 },
          );
        }
        throw new TypeError('Failed to fetch');
      }
      return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={[`/banks/${BANK_ID}`]}>
        <Routes>
          <Route path="/banks/:bankId" element={<ReviewWorkspace />} />
        </Routes>
      </MemoryRouter>,
    );

    if (schedule === 'initial') {
      await waitFor(() => expect(listCount).toBe(1));
      expect(document.getElementById('editor-stem')).toBeNull();
      await act(async () => { releaseList(); });
    }
    if (pendingRefresh) {
      await screen.findByRole('button', { name: 'Sửa Câu 1' });
      selectCustomOption(screen.getByLabelText('Lọc theo chương'), /Chương 1/);
      await waitFor(() => expect(listCount).toBe(2));
    }
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa Câu 1' }));
    const stemInput = await screen.findByLabelText('Nội dung câu hỏi');
    fireEvent.change(stemInput, { target: { value: 'Tiêu đề đang sửa' } });
    expectedStem = [{ text: 'Tiêu đề đang sửa', bold: false, underline: false }];
    expect(stemInput).toHaveValue('Tiêu đề đang sửa');
    await Promise.resolve();
    expect(stemInput).toHaveValue('Tiêu đề đang sửa');

    // Lần 1: lỗi 409
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    if (pendingRefresh) {
      await act(async () => { releaseList(); });
    }
    expect(await screen.findByRole('alert')).toHaveTextContent('Phiên bản câu hỏi đã thay đổi');
    expect(screen.getByDisplayValue('Tiêu đề đang sửa')).toBeInTheDocument();
    expect(screen.queryByText('Đã lưu')).not.toBeInTheDocument();

    // Lần 2: mất mạng
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Không thể kết nối máy chủ');
    expect(screen.getByDisplayValue('Tiêu đề đang sửa')).toBeInTheDocument();
    expect(screen.queryByText('Đã lưu')).not.toBeInTheDocument();
  });

  test('escape nội dung <script>alert(1)</script> từ nguồn và bản xem sạch', async () => {
    const bank = makeBank();
    const question = makeQuestion();

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(`/api/v1/banks/${BANK_ID}`)) {
        return new Response(JSON.stringify(bank), { status: 200 });
      }
      if (url.includes(`/api/v1/banks/${BANK_ID}/questions`)) {
        return new Response(JSON.stringify({ items: [question], total: 1 }), { status: 200 });
      }
      if (url.endsWith(`/api/v1/questions/${QUESTION_ID}/preview`)) {
        return new Response(JSON.stringify(makeCleanPreview(true)), { status: 200 });
      }
      if (url.includes(`/api/v1/sources/${SOURCE_ID}/blocks`)) {
        return new Response(JSON.stringify(makeSourceBlocks(true)), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(
      <MemoryRouter initialEntries={[`/banks/${BANK_ID}`]}>
        <Routes>
          <Route path="/banks/:bankId" element={<ReviewWorkspace />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Sửa Câu 1' }));
    expect(await screen.findByText(/<script>alert\(1\)<\/script> Câu hỏi sạch/)).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Đối chiếu nguồn' }));
    expect(await screen.findByText(/<script>alert\(1\)<\/script> Nội dung nguồn gốc/)).toBeInTheDocument();
    expect(container.querySelector('script')).toBeNull();
  });

  test('đọc query params ?tab=merge&importId=... và vẫn cho chuyển tab thủ công', async () => {
    const IMPORT_ID = '66666666-6666-6666-6666-666666666666';
    const bank = makeBank();
    const question = makeQuestion();

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(`/api/v1/banks/${BANK_ID}`)) {
        return new Response(JSON.stringify(bank), { status: 200 });
      }
      if (url.includes(`/api/v1/banks/${BANK_ID}/questions`)) {
        return new Response(JSON.stringify({ items: [question], total: 1 }), { status: 200 });
      }
      if (url.endsWith(`/api/v1/banks/${BANK_ID}/imports?role=answer_key`)) {
        return new Response(
          JSON.stringify([
            {
              id: IMPORT_ID,
              bank_id: BANK_ID,
              role: 'answer_key',
              filename: 'dap-an.pdf',
              state: 'succeeded',
              processed_units: 1,
              total_units: 1,
              imported_count: 0,
              answer_entry_count: 10,
              issue_count: 0,
              error_code: null,
            },
          ]),
          { status: 200 },
        );
      }
      if (url.endsWith(`/api/v1/questions/${QUESTION_ID}/preview`)) {
        return new Response(JSON.stringify(makeCleanPreview()), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={[`/banks/${BANK_ID}?tab=merge&importId=${IMPORT_ID}`]}>
        <Routes>
          <Route path="/banks/:bankId" element={<ReviewWorkspace />} />
        </Routes>
      </MemoryRouter>,
    );

    const flowTab = await screen.findByRole('tab', { name: 'Nhập & Ghép đáp án' });
    expect(flowTab).toHaveAttribute('aria-selected', 'true');
    const stepTablist = await screen.findByRole('tablist', { name: 'Các bước nhập và ghép đáp án' });
    const mergeTab = await screen.findByRole('tab', { name: 'Ghép đáp án' });
    expect(mergeTab).toHaveAttribute('aria-selected', 'true');
    const select = await screen.findByRole('combobox', { name: /Tệp đáp án/i });
    expect(select).toHaveAttribute('value', IMPORT_ID);

    fireEvent.click(screen.getByRole('tab', { name: 'Hoàn tác ghép' }));
    expect(screen.getByRole('tablist', { name: 'Các bước nhập và ghép đáp án' })).toBe(stepTablist);
    expect(screen.getByRole('tab', { name: 'Hoàn tác ghép' })).toHaveAttribute('aria-selected', 'true');

    const editorTab = screen.getByRole('tab', { name: 'Câu hỏi' });
    fireEvent.click(editorTab);
    await waitFor(() => {
      expect(editorTab).toHaveAttribute('aria-selected', 'true');
      expect(flowTab).toHaveAttribute('aria-selected', 'false');
    });
  });

  test('renders non-empty explanation inline on question cards with KaTeX + inline image and hides block when empty', async () => {
    const expAssetId = '99999999-aaaa-bbbb-cccc-dddddddddddd';
    const qWithExp: QuestionDraft = {
      ...makeQuestion(),
      id: 'q-with-exp',
      explanation: [
        { text: `Áp dụng [[img:${expAssetId}]] với $n \\to \\infty$.`, bold: false, underline: false },
      ],
    };
    const qWithoutExp: QuestionDraft = {
      ...makeQuestion(),
      id: 'q-without-exp',
      source_number: '2',
      stem: [{ text: 'Câu hỏi chưa có lời giải', bold: false, underline: false }],
      explanation: [{ text: '   ', bold: false, underline: false }],
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith(`/api/v1/banks/${BANK_ID}`)) {
          return new Response(JSON.stringify(makeBank()), { status: 200 });
        }
        if (url.includes(`/api/v1/banks/${BANK_ID}/questions`)) {
          return new Response(JSON.stringify({ items: [qWithExp, qWithoutExp], total: 2 }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200 });
      }),
    );

    render(
      <MemoryRouter initialEntries={[`/banks/${BANK_ID}`]}>
        <Routes>
          <Route path="/banks/:bankId" element={<ReviewWorkspace />} />
        </Routes>
      </MemoryRouter>,
    );

    const cardWithExp = (await screen.findByText(/Tính giới hạn/)).closest('article')!;
    expect(within(cardWithExp).getByText('Lời giải:')).toBeVisible();
    expect(cardWithExp.textContent).not.toContain('[[img:');
    expect(cardWithExp.querySelector('.q-doc-explanation .math-inline .katex')).toBeTruthy();
    expect(within(cardWithExp).getByAltText('Công thức toán học')).toHaveAttribute(
      'src',
      `/api/v1/images/${expAssetId}`,
    );

    const cardWithoutExp = screen.getByText('Câu hỏi chưa có lời giải').closest('article')!;
    expect(within(cardWithoutExp).queryByText('Lời giải:')).not.toBeInTheDocument();
  });

  test('parseQuestionNumberQuery parses Vietnamese number formats and rejects non-number queries', () => {
    expect(parseQuestionNumberQuery('12')).toBe(12);
    expect(parseQuestionNumberQuery('Câu 113')).toBe(113);
    expect(parseQuestionNumberQuery('câu 7')).toBe(7);
    expect(parseQuestionNumberQuery('#42')).toBe(42);
    expect(parseQuestionNumberQuery('  99  ')).toBe(99);
    expect(parseQuestionNumberQuery('0')).toBeNull();
    expect(parseQuestionNumberQuery('-3')).toBeNull();
    expect(parseQuestionNumberQuery('Câu 12a')).toBeNull();
    expect(parseQuestionNumberQuery('giới hạn')).toBeNull();
    expect(parseQuestionNumberQuery('')).toBeNull();
  });

  test('jumping by question number navigates to target page, keeps full page context, and highlights card', async () => {
    const total = 120;
    const allQuestions: QuestionDraft[] = Array.from({ length: total }, (_, idx) => {
      const pos = idx + 1;
      const stemText =
        pos === 5
          ? 'Tính cạnh AB = 12 cm trong tam giác vuông'
          : `Nội dung câu hỏi số ${pos}`;
      return {
        ...makeQuestion(),
        id: `q-${pos}`,
        source_number: String(pos),
        bank_position: pos,
        stem: [{ text: stemText, bold: false, underline: false }],
      };
    });
    const bank = { ...makeBank(), question_count: total };
    const scrollSpy = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollSpy,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        if (url.pathname.endsWith(`/api/v1/banks/${BANK_ID}`)) {
          return new Response(JSON.stringify(bank), { status: 200 });
        }
        if (url.pathname.endsWith(`/api/v1/banks/${BANK_ID}/questions`)) {
          const offsetParam = Number(url.searchParams.get('offset') ?? '0');
          const limitParam = Number(url.searchParams.get('limit') ?? '50');
          return new Response(
            JSON.stringify({
              items: allQuestions.slice(offsetParam, offsetParam + limitParam),
              total,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200 });
      }),
    );

    render(
      <MemoryRouter initialEntries={[`/banks/${BANK_ID}`]}>
        <Routes>
          <Route path="/banks/:bankId" element={<ReviewWorkspace />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByText('Nội dung câu hỏi số 1');
    const searchInput = screen.getByLabelText('Tìm câu hỏi trong bộ');
    expect(searchInput).toHaveAttribute('placeholder', 'Tìm nội dung hoặc số câu…');

    // Gõ "12" hiện cả mục nhảy tới Câu 12 lẫn câu chứa số "12" trong nội dung (Câu 5)
    fireEvent.change(searchInput, { target: { value: '12' } });
    const listbox = await screen.findByRole('listbox', { name: 'Gợi ý câu hỏi' });
    expect(within(listbox).getByText('Đi tới Câu 12 · Trang 1')).toBeInTheDocument();
    expect(await within(listbox).findByText('Câu 5 · Trang 1')).toBeInTheDocument();

    // Gõ "Câu 113" + Enter nhảy sang Trang 3 (offset = 100), giữ trọn 20 câu và highlight Câu 113
    fireEvent.change(searchInput, { target: { value: 'Câu 113' } });
    expect(within(listbox).getByText('Đi tới Câu 113 · Trang 3')).toBeInTheDocument();
    fireEvent.keyDown(searchInput, { key: 'Enter' });

    const targetCardText = await screen.findByText('Nội dung câu hỏi số 113');
    const targetCard = targetCardText.closest('article')!;
    expect(searchInput).toHaveValue('');
    expect(screen.getByText('Nội dung câu hỏi số 101')).toBeInTheDocument();
    expect(screen.getByText('Nội dung câu hỏi số 120')).toBeInTheDocument();
    await waitFor(() => {
      expect(targetCard).toHaveClass('q-doc-card-highlight');
    });
    expect(scrollSpy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
  });

  test('searching keyword on later page lazy-fetches all pages and jumps cleanly without isolating', async () => {
    const total = 120;
    const allQuestions: QuestionDraft[] = Array.from({ length: total }, (_, idx) => {
      const pos = idx + 1;
      const stemText =
        pos === 75
          ? 'Tính đạo hàm riêng của hàm nhiều biến tại gốc tọa độ'
          : `Câu luyện tập số ${pos}`;
      return {
        ...makeQuestion(),
        id: `q-${pos}`,
        source_number: String(pos),
        bank_position: pos,
        stem: [{ text: stemText, bold: false, underline: false }],
      };
    });
    const bank = { ...makeBank(), question_count: total };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname.endsWith(`/api/v1/banks/${BANK_ID}`)) {
        return new Response(JSON.stringify(bank), { status: 200 });
      }
      if (url.pathname.endsWith(`/api/v1/banks/${BANK_ID}/questions`)) {
        const offsetParam = Number(url.searchParams.get('offset') ?? '0');
        const limitParam = Number(url.searchParams.get('limit') ?? '50');
        return new Response(
          JSON.stringify({
            items: allQuestions.slice(offsetParam, offsetParam + limitParam),
            total,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={[`/banks/${BANK_ID}`]}>
        <Routes>
          <Route path="/banks/:bankId" element={<ReviewWorkspace />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByText('Câu luyện tập số 1');
    const searchInput = screen.getByLabelText('Tìm câu hỏi trong bộ');
    fireEvent.change(searchInput, { target: { value: 'đạo hàm riêng' } });

    const option = await screen.findByRole('option', { name: /Câu 75 · Trang 2/ });
    expect(option).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(([u]) => String(u).includes('offset=0&limit=100')),
    ).toBe(true);
    expect(
      fetchMock.mock.calls.some(([u]) => String(u).includes('offset=100&limit=100')),
    ).toBe(true);

    fireEvent.click(option);

    const card75 = (
      await screen.findByText('Tính đạo hàm riêng của hàm nhiều biến tại gốc tọa độ')
    ).closest('article')!;
    expect(searchInput).toHaveValue('');
    expect(screen.getByText('Câu luyện tập số 51')).toBeInTheDocument();
    expect(screen.getByText('Câu luyện tập số 100')).toBeInTheDocument();
    await waitFor(() => {
      expect(card75).toHaveClass('q-doc-card-highlight');
    });
  });

  test('SourcePanel giữ nguyên tệp nguồn thứ 2 người dùng chọn dù activeSourceRefs đang trỏ về tệp 1', () => {
    const doc1Id = '55555555-5555-5555-5555-555555555501';
    const doc2Id = '55555555-5555-5555-5555-555555555502';
    const sources: BankDetail['sources'] = [
      {
        id: doc1Id,
        filename: '08A_de-khong-kem-dap-an.pdf',
        role: 'questions',
        kind: 'pdf',
        sha256: 'aaa',
        size_bytes: 2048,
        page_count: 3,
      },
      {
        id: doc2Id,
        filename: '08B_dap-an-tach-rieng.pdf',
        role: 'answer_key',
        kind: 'pdf',
        sha256: 'bbb',
        size_bytes: 1024,
        page_count: 2,
      },
    ];
    const initialRefs = [{ document_id: doc1Id, block_ids: ['blk-1'], page: 2, bbox: null }];

    const { rerender } = render(<SourcePanel sources={sources} activeSourceRefs={initialRefs} />);

    const sourceSelect = screen.getByRole('combobox', { name: 'Tệp nguồn' });
    expect(sourceSelect).toHaveAttribute('value', doc1Id);
    expect(screen.getByAltText('Trang 2 của 08A_de-khong-kem-dap-an.pdf')).toBeInTheDocument();

    selectCustomOption(sourceSelect, '08B_dap-an-tach-rieng.pdf (PDF)');

    expect(sourceSelect).toHaveAttribute('value', doc2Id);
    expect(screen.getByAltText('Trang 1 của 08B_dap-an-tach-rieng.pdf')).toBeInTheDocument();

    // Rerender với mảng activeSourceRefs mới nhưng vẫn cùng document_id & page cũ -> không nhảy ngược về tệp 1
    rerender(
      <SourcePanel
        sources={[...sources]}
        activeSourceRefs={[{ document_id: doc1Id, block_ids: ['blk-1'], page: 2, bbox: null }]}
      />,
    );
    expect(sourceSelect).toHaveAttribute('value', doc2Id);
    expect(screen.getByAltText('Trang 1 của 08B_dap-an-tach-rieng.pdf')).toBeInTheDocument();

    // Khi bấm Đối chiếu nguồn ở câu khác (page thay đổi) -> đồng bộ lại theo ref mới
    rerender(
      <SourcePanel
        sources={sources}
        activeSourceRefs={[{ document_id: doc1Id, block_ids: ['blk-2'], page: 3, bbox: null }]}
      />,
    );
    expect(sourceSelect).toHaveAttribute('value', doc1Id);
    expect(screen.getByAltText('Trang 3 của 08A_de-khong-kem-dap-an.pdf')).toBeInTheDocument();
  });

  test('phân trang câu hỏi rút gọn với dấu ba chấm khi có nhiều trang', async () => {
    const bank = { ...makeBank(), question_count: 1200 };
    const question = makeQuestion();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith(`/api/v1/banks/${BANK_ID}`)) {
          return new Response(JSON.stringify(bank), { status: 200 });
        }
        if (url.includes('/questions?')) {
          const parsed = new URL(url, 'http://localhost');
          const offset = Number(parsed.searchParams.get('offset') ?? '0');
          return new Response(
            JSON.stringify({ items: [question], total: 1200, offset, limit: 50 }),
            { status: 200 },
          );
        }
        if (url.includes('/preview')) {
          return new Response(JSON.stringify(makeCleanPreview()), { status: 200 });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }),
    );

    render(
      <MemoryRouter>
        <ReviewWorkspace bankId={BANK_ID} />
      </MemoryRouter>,
    );

    const nav = await screen.findByRole('navigation', { name: 'Phân trang câu hỏi' });
    expect(within(nav).getByRole('button', { name: 'Trang 1' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('button', { name: 'Trang 2' })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: 'Trang 5' })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: 'Trang 24' })).toBeInTheDocument();
    expect(within(nav).queryByRole('button', { name: 'Trang 6' })).not.toBeInTheDocument();
    expect(nav.querySelectorAll('span.dots')).toHaveLength(1);

    fireEvent.click(within(nav).getByRole('button', { name: 'Trang 24' }));
    await waitFor(() =>
      expect(within(nav).getByRole('button', { name: 'Trang 24' })).toHaveAttribute('aria-current', 'page'),
    );
    expect(within(nav).getByRole('button', { name: 'Trang 20' })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: 'Trang 23' })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: 'Trang 1' })).toBeInTheDocument();
    expect(within(nav).queryByRole('button', { name: 'Trang 2' })).not.toBeInTheDocument();
    expect(nav.querySelectorAll('span.dots')).toHaveLength(1);
  });

  test('mở câu hỏi từ returnTo hiện nút Quay lại đề thi và tự điều hướng về sau khi lưu', async () => {
    const bank = makeBank();
    const question = makeQuestion();
    const returnTo = '/exams/exam-return-1?revalidate=1';
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith(`/api/v1/banks/${BANK_ID}`) && method === 'GET') {
        return new Response(JSON.stringify(bank), { status: 200 });
      }
      if (url.includes(`/api/v1/banks/${BANK_ID}/questions`) && method === 'GET') {
        return new Response(JSON.stringify({ items: [question], total: 1 }), { status: 200 });
      }
      if (url.endsWith(`/api/v1/questions/${QUESTION_ID}/preview`)) {
        return new Response(JSON.stringify(makeCleanPreview()), { status: 200 });
      }
      if (url.endsWith(`/api/v1/questions/${QUESTION_ID}/position`)) {
        return Response.json({ index: 0, total: 1, previous_id: null, next_id: null });
      }
      if (url.endsWith(`/api/v1/questions/${QUESTION_ID}`) && method === 'PUT') {
        const body = JSON.parse(String(init?.body));
        return new Response(
          JSON.stringify({ ...body.question, revision: body.revision + 1 }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    function ExamStub() {
      const loc = useLocation();
      return <div data-testid="returned-url">{loc.pathname + loc.search}</div>;
    }

    render(
      <MemoryRouter
        initialEntries={[
          `/banks/${BANK_ID}?questionId=${QUESTION_ID}&returnTo=${encodeURIComponent(returnTo)}`,
        ]}
      >
        <Routes>
          <Route path="/banks/:bankId" element={<ReviewWorkspace />} />
          <Route path="/exams/:examId" element={<ExamStub />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('button', { name: 'Quay lại đề thi' })).toBeInTheDocument();
    const explanationInput = await screen.findByLabelText('Lời giải');
    fireEvent.change(explanationInput, { target: { value: 'Đã sửa từ kiểm tra đề' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));

    expect(await screen.findByTestId('returned-url')).toHaveTextContent(returnTo);
  });

  test('bỏ qua returnTo không an toàn (//evil.example) trong ReviewWorkspace', async () => {
    const bank = makeBank();
    const question = makeQuestion();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith(`/api/v1/banks/${BANK_ID}`)) {
          return new Response(JSON.stringify(bank), { status: 200 });
        }
        if (url.includes(`/api/v1/banks/${BANK_ID}/questions`)) {
          return new Response(JSON.stringify({ items: [question], total: 1 }), { status: 200 });
        }
        if (url.endsWith(`/api/v1/questions/${QUESTION_ID}/preview`)) {
          return new Response(JSON.stringify(makeCleanPreview()), { status: 200 });
        }
        if (url.endsWith(`/api/v1/questions/${QUESTION_ID}/position`)) {
          return Response.json({ index: 0, total: 1, previous_id: null, next_id: null });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }),
    );

    render(
      <MemoryRouter
        initialEntries={[
          `/banks/${BANK_ID}?questionId=${QUESTION_ID}&returnTo=${encodeURIComponent('//evil.example')}`,
        ]}
      >
        <Routes>
          <Route path="/banks/:bankId" element={<ReviewWorkspace />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByLabelText('Lời giải')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Quay lại đề thi' })).not.toBeInTheDocument();
  });

  test('ưu tiên source_number, fallback bank_position, hiện nhãn chương khi xem tất cả chương và tìm kiếm theo cả hai số', async () => {
    const q1: QuestionDraft = {
      ...makeQuestion(),
      id: 'q-ch1-1',
      chapter_id: CHAPTER_1,
      source_number: '1',
      bank_position: 1,
      stem: [{ text: 'Câu đầu chương giới hạn', bold: false, underline: false }],
    };
    const q2: QuestionDraft = {
      ...makeQuestion(),
      id: 'q-ch2-1',
      chapter_id: CHAPTER_2,
      source_number: '1',
      bank_position: 2,
      stem: [{ text: 'Câu đầu chương đạo hàm', bold: false, underline: false }],
    };
    const q3: QuestionDraft = {
      ...makeQuestion(),
      id: 'q-ch2-manual',
      chapter_id: CHAPTER_2,
      source_number: '   ',
      bank_position: 3,
      stem: [{ text: 'Câu tạo thủ công không có số gốc', bold: false, underline: false }],
    };
    const bank: BankDetail = {
      ...makeBank(),
      question_count: 3,
    };
    const allItems = [q1, q2, q3];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        if (url.pathname.endsWith(`/api/v1/banks/${BANK_ID}`)) {
          return new Response(JSON.stringify(bank), { status: 200 });
        }
        if (url.pathname.endsWith(`/api/v1/banks/${BANK_ID}/questions`)) {
          const ch = url.searchParams.get('chapter_id');
          const filtered = ch ? allItems.filter((item) => item.chapter_id === ch) : allItems;
          return new Response(JSON.stringify({ items: filtered, total: filtered.length }), {
            status: 200,
          });
        }
        if (url.pathname.endsWith('/preview')) {
          return new Response(JSON.stringify(makeCleanPreview()), { status: 200 });
        }
        if (url.pathname.endsWith('/position')) {
          return Response.json({ index: 1, total: 3, previous_id: q1.id, next_id: q3.id });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }),
    );

    render(
      <MemoryRouter initialEntries={[`/banks/${BANK_ID}`]}>
        <Routes>
          <Route path="/banks/:bankId" element={<ReviewWorkspace />} />
        </Routes>
      </MemoryRouter>,
    );

    const card1 = (await screen.findByText('Câu đầu chương giới hạn')).closest('article')!;
    const card2 = screen.getByText('Câu đầu chương đạo hàm').closest('article')!;
    const card3 = screen.getByText('Câu tạo thủ công không có số gốc').closest('article')!;

    // Q1: source_number === bank_position -> vẫn hiện nhãn chương đồng đều ở view Tất cả chương
    expect(within(card1).getByText('Câu 1')).toBeInTheDocument();
    const ch1Badge = card1.querySelector('.q-num-chapter');
    expect(ch1Badge).not.toBeNull();
    expect(ch1Badge).toHaveTextContent('Chương 1: Giới hạn');
    expect(ch1Badge).toHaveAttribute('title', 'Chương 1: Giới hạn');

    // Q2: source_number '1' !== bank_position 2 trong view Tất cả chương -> hiện nhãn chương kèm tooltip #2
    expect(within(card2).getByText('Câu 1')).toBeInTheDocument();
    const chBadge = card2.querySelector('.q-num-chapter');
    expect(chBadge).not.toBeNull();
    expect(chBadge).toHaveTextContent('Chương 2: Đạo hàm');
    expect(chBadge).toHaveAttribute('title', '#2');

    // Q3: source_number rỗng sau trim -> fallback bank_position 3, vẫn hiện nhãn chương đồng đều
    expect(within(card3).getByText('Câu 3')).toBeInTheDocument();
    const ch3Badge = card3.querySelector('.q-num-chapter');
    expect(ch3Badge).not.toBeNull();
    expect(ch3Badge).toHaveTextContent('Chương 2: Đạo hàm');
    expect(ch3Badge).toHaveAttribute('title', 'Chương 2: Đạo hàm');

    // Ngăn kéo sửa Q2 hiển thị Chỉnh sửa Câu 1 (theo source_number)
    fireEvent.click(within(card2).getByRole('button', { name: 'Sửa Câu 1' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByText('Chỉnh sửa Câu 1').length).toBeGreaterThanOrEqual(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hủy' }));

    // Hộp thoại xóa Q2 hiển thị Xóa Câu 1:
    fireEvent.click(within(card2).getByRole('button', { name: 'Xóa Câu 1' }));
    const deleteDialog = await screen.findByRole('dialog', { name: 'Xóa câu hỏi' });
    expect(within(deleteDialog).getByText(/Xóa Câu 1:/)).toBeInTheDocument();
    fireEvent.click(within(deleteDialog).getByRole('button', { name: 'Hủy' }));

    // Tìm số "1" khớp cả hai câu có source_number='1'
    const searchInput = screen.getByLabelText('Tìm câu hỏi trong bộ');
    fireEvent.change(searchInput, { target: { value: '1' } });
    const listbox = await screen.findByRole('listbox', { name: 'Gợi ý câu hỏi' });
    expect(within(listbox).getByText('Đi tới Câu 1 · Trang 1')).toBeInTheDocument();
    expect(
      within(listbox).getByText('Đi tới Câu 1 (#2 · Chương 2: Đạo hàm) · Trang 1'),
    ).toBeInTheDocument();

    // Tìm số "2" khớp bank_position=2 của Q2
    fireEvent.change(searchInput, { target: { value: '2' } });
    expect(
      within(listbox).getByText('Đi tới Câu 1 (#2 · Chương 2: Đạo hàm) · Trang 1'),
    ).toBeInTheDocument();

    // Lọc theo Chương 2: ẩn nhãn chương phụ và ưu tiên source_number='1' trong chương
    fireEvent.keyDown(searchInput, { key: 'Escape' });
    await selectCustomOption(
      screen.getByRole('combobox', { name: 'Lọc theo chương' }),
      '2. Chương 2: Đạo hàm',
    );
    const filteredCard2 = (await screen.findByText('Câu đầu chương đạo hàm')).closest('article')!;
    const filteredCard3 = screen
      .getByText('Câu tạo thủ công không có số gốc')
      .closest('article')!;
    expect(filteredCard2.querySelector('.q-num-chapter')).toBeNull();
    expect(filteredCard3.querySelector('.q-num-chapter')).toBeNull();
    fireEvent.change(searchInput, { target: { value: '1' } });
    const chListbox = await screen.findByRole('listbox', { name: 'Gợi ý câu hỏi' });
    const chOptions = within(chListbox).getAllByRole('option');
    expect(chOptions[0]).toHaveTextContent('Đi tới Câu 1 · Trang 1');
    expect(chOptions[0]).toHaveTextContent('Câu đầu chương đạo hàm');
  });

  test('syncs ?issue=__any__ query param, header issue pill toggle, and #issue-filter dropdown', async () => {
    const bank: BankDetail = {
      ...makeBank(),
      question_count: 3,
      issue_count: 2,
    };
    const qClean: QuestionDraft = {
      ...makeQuestion(),
      id: 'q-clean',
      source_number: '1',
      bank_position: 1,
      stem: [{ text: 'Câu sạch hoàn chỉnh', bold: false, underline: false }],
      issues: [],
    };
    const qMissing: QuestionDraft = {
      ...makeQuestion(),
      id: 'q-missing',
      source_number: '2',
      bank_position: 2,
      stem: [{ text: 'Câu chưa có đáp án', bold: false, underline: false }],
      correct_choice_id: null,
      issues: [{ code: 'missing_answer', message: 'Question has no answer', question_id: 'q-missing' }],
    };
    const qFormat: QuestionDraft = {
      ...makeQuestion(),
      id: 'q-format',
      source_number: '3',
      bank_position: 3,
      stem: [{ text: 'Câu cần kiểm tra định dạng', bold: false, underline: false }],
      issues: [{ code: 'format_review', message: 'Check format', question_id: 'q-format' }],
    };
    const allQuestions = [qClean, qMissing, qFormat];
    const requestedIssueCodes: Array<string | null> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        if (url.pathname.endsWith(`/api/v1/banks/${BANK_ID}`)) {
          return new Response(JSON.stringify(bank), { status: 200 });
        }
        if (url.pathname.endsWith(`/api/v1/banks/${BANK_ID}/questions`)) {
          const issueCode = url.searchParams.get('issue_code');
          requestedIssueCodes.push(issueCode);
          const filtered =
            issueCode === '__any__'
              ? allQuestions.filter((q) => (q.issues ?? []).length > 0)
              : issueCode
                ? allQuestions.filter((q) => (q.issues ?? []).some((i) => i.code === issueCode))
                : allQuestions;
          return new Response(JSON.stringify({ items: filtered, total: filtered.length }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200 });
      }),
    );

    function LocationProbe() {
      const location = useLocation();
      return <output data-testid="location-search">{location.search}</output>;
    }

    render(
      <MemoryRouter initialEntries={[`/banks/${BANK_ID}?issue=__any__`]}>
        <Routes>
          <Route
            path="/banks/:bankId"
            element={
              <>
                <ReviewWorkspace />
                <LocationProbe />
              </>
            }
          />
        </Routes>
      </MemoryRouter>,
    );

    // 1) Initial load with ?issue=__any__ fetches issue_code=__any__, shows only issue questions,
    // syncs #issue-filter and activates header pill.
    expect(await screen.findByText('Câu chưa có đáp án')).toBeInTheDocument();
    expect(screen.getByText('Câu cần kiểm tra định dạng')).toBeInTheDocument();
    expect(screen.queryByText('Câu sạch hoàn chỉnh')).not.toBeInTheDocument();
    expect(requestedIssueCodes).toContain('__any__');

    const issueSelect = screen.getByRole('combobox', { name: 'Lọc theo lỗi cần kiểm tra' });
    expect(issueSelect).toHaveTextContent('Tất cả câu cần kiểm tra');

    const headerPill = screen.getByRole('button', { name: '2 câu cần kiểm tra' });
    expect(headerPill).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('location-search')).toHaveTextContent('?issue=__any__');
    // No duplicate plain-text issue count in header
    expect(screen.getAllByText(/2 câu cần kiểm tra/)).toHaveLength(1);

    // 2) Clicking header pill while active clears filter and removes ?issue param
    fireEvent.click(headerPill);
    expect(await screen.findByText('Câu sạch hoàn chỉnh')).toBeInTheDocument();
    expect(headerPill).toHaveAttribute('aria-pressed', 'false');
    expect(issueSelect).toHaveTextContent('Tất cả câu hỏi');
    expect(screen.getByTestId('location-search')).toHaveTextContent('');

    // 3) Switch to another tab, then click header pill -> switches back to questions tab and filters __any__
    fireEvent.click(screen.getByRole('tab', { name: 'Nhập & Ghép đáp án' }));
    expect(screen.getByRole('tab', { name: 'Nhập & Ghép đáp án' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(headerPill);
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'Câu hỏi' })).toHaveAttribute('aria-selected', 'true');
      expect(headerPill).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('location-search')).toHaveTextContent('?issue=__any__');
    });
    expect(screen.queryByText('Câu sạch hoàn chỉnh')).not.toBeInTheDocument();

    // 4) Selecting via #issue-filter updates query param and sends issue_code=__any__ / cleared
    await selectCustomOption(
      screen.getByRole('combobox', { name: 'Lọc theo lỗi cần kiểm tra' }),
      'Tất cả câu hỏi',
    );
    expect(await screen.findByText('Câu sạch hoàn chỉnh')).toBeInTheDocument();
    expect(screen.getByTestId('location-search')).toHaveTextContent('');

    await selectCustomOption(
      screen.getByRole('combobox', { name: 'Lọc theo lỗi cần kiểm tra' }),
      'Tất cả câu cần kiểm tra',
    );
    await waitFor(() => {
      expect(screen.getByTestId('location-search')).toHaveTextContent('?issue=__any__');
      expect(headerPill).toHaveAttribute('aria-pressed', 'true');
    });
    expect(screen.queryByText('Câu sạch hoàn chỉnh')).not.toBeInTheDocument();
  });

  test('supports __answered__ filter via #issue-filter dropdown and direct ?issue=__answered__ URL', async () => {
    const bank: BankDetail = {
      ...makeBank(),
      question_count: 3,
      issue_count: 2,
    };
    const qClean: QuestionDraft = {
      ...makeQuestion(),
      id: 'q-clean',
      source_number: '1',
      bank_position: 1,
      stem: [{ text: 'Câu sạch đã có đáp án', bold: false, underline: false }],
      issues: [],
    };
    const qMissing: QuestionDraft = {
      ...makeQuestion(),
      id: 'q-missing',
      source_number: '2',
      bank_position: 2,
      stem: [{ text: 'Câu chưa có đáp án', bold: false, underline: false }],
      correct_choice_id: null,
      issues: [{ code: 'missing_answer', message: 'Question has no answer', question_id: 'q-missing' }],
    };
    const qFormatAnswered: QuestionDraft = {
      ...makeQuestion(),
      id: 'q-format-answered',
      source_number: '3',
      bank_position: 3,
      stem: [{ text: 'Câu có đáp án cần kiểm tra định dạng', bold: false, underline: false }],
      issues: [{ code: 'format_review', message: 'Check format', question_id: 'q-format-answered' }],
    };
    const allQuestions = [qClean, qMissing, qFormatAnswered];
    const requestedIssueCodes: Array<string | null> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        if (url.pathname.endsWith(`/api/v1/banks/${BANK_ID}`)) {
          return new Response(JSON.stringify(bank), { status: 200 });
        }
        if (url.pathname.endsWith(`/api/v1/banks/${BANK_ID}/questions`)) {
          const issueCode = url.searchParams.get('issue_code');
          requestedIssueCodes.push(issueCode);
          const filtered =
            issueCode === '__answered__'
              ? allQuestions.filter((q) => q.correct_choice_id != null)
              : issueCode === '__any__'
                ? allQuestions.filter((q) => (q.issues ?? []).length > 0)
                : issueCode
                  ? allQuestions.filter((q) => (q.issues ?? []).some((i) => i.code === issueCode))
                  : allQuestions;
          return new Response(JSON.stringify({ items: filtered, total: filtered.length }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200 });
      }),
    );

    function LocationProbe() {
      const location = useLocation();
      return <output data-testid="location-search">{location.search}</output>;
    }

    // 1) Direct navigation to ?issue=__answered__
    const { unmount } = render(
      <MemoryRouter initialEntries={[`/banks/${BANK_ID}?issue=__answered__`]}>
        <Routes>
          <Route
            path="/banks/:bankId"
            element={
              <>
                <ReviewWorkspace />
                <LocationProbe />
              </>
            }
          />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Câu sạch đã có đáp án')).toBeInTheDocument();
    expect(screen.getByText('Câu có đáp án cần kiểm tra định dạng')).toBeInTheDocument();
    expect(screen.queryByText('Câu chưa có đáp án')).not.toBeInTheDocument();
    expect(requestedIssueCodes).toContain('__answered__');
    expect(screen.getByRole('combobox', { name: 'Lọc theo lỗi cần kiểm tra' })).toHaveTextContent(
      'Đã có đáp án',
    );
    expect(screen.getByTestId('location-search')).toHaveTextContent('?issue=__answered__');
    expect(screen.getByRole('button', { name: '2 câu cần kiểm tra' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    unmount();
    requestedIssueCodes.length = 0;

    // 2) Selecting "Đã có đáp án" from unfiltered view syncs URL and sends issue_code=__answered__
    render(
      <MemoryRouter initialEntries={[`/banks/${BANK_ID}`]}>
        <Routes>
          <Route
            path="/banks/:bankId"
            element={
              <>
                <ReviewWorkspace />
                <LocationProbe />
              </>
            }
          />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Câu chưa có đáp án')).toBeInTheDocument();
    await selectCustomOption(
      screen.getByRole('combobox', { name: 'Lọc theo lỗi cần kiểm tra' }),
      'Đã có đáp án',
    );

    await waitFor(() => {
      expect(screen.getByTestId('location-search')).toHaveTextContent('?issue=__answered__');
      expect(requestedIssueCodes).toContain('__answered__');
      expect(screen.queryByText('Câu chưa có đáp án')).not.toBeInTheDocument();
    });
    expect(screen.getByText('Câu sạch đã có đáp án')).toBeInTheDocument();
    expect(screen.getByText('Câu có đáp án cần kiểm tra định dạng')).toBeInTheDocument();
  });

  test('passes answer_source_refs when opening source drawer from a question card', async () => {
    const pdfSourceId = '55555555-5555-5555-5555-555555555599';
    const bank: BankDetail = {
      ...makeBank(),
      question_count: 1,
      issue_count: 0,
      sources: [
        {
          id: pdfSourceId,
          filename: 'de-va-dap-an.pdf',
          role: 'questions',
          kind: 'pdf',
          sha256: 'pdf-sha',
          size_bytes: 4096,
          page_count: 15,
        },
      ],
    };
    const question: QuestionDraft = {
      ...makeQuestion(),
      source_number: '12',
      source_refs: [{ document_id: pdfSourceId, page: 5, block_ids: [] }],
      answer_source_refs: [{ document_id: pdfSourceId, page: 13, block_ids: [] }],
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        if (url.pathname.endsWith(`/api/v1/banks/${BANK_ID}`)) {
          return new Response(JSON.stringify(bank), { status: 200 });
        }
        if (url.pathname.endsWith(`/api/v1/banks/${BANK_ID}/questions`)) {
          return new Response(JSON.stringify({ items: [question], total: 1 }), { status: 200 });
        }
        return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200 });
      }),
    );

    render(
      <MemoryRouter initialEntries={[`/banks/${BANK_ID}`]}>
        <Routes>
          <Route path="/banks/:bankId" element={<ReviewWorkspace />} />
        </Routes>
      </MemoryRouter>,
    );

    const card = (await screen.findByText('Tính giới hạn của 1/n khi n tiến tới vô cùng')).closest(
      'article',
    )!;
    fireEvent.click(within(card).getByRole('button', { name: 'Đối chiếu nguồn' }));

    const drawer = await screen.findByRole('dialog', { name: 'Đối chiếu nguồn gốc' });
    const questionBtn = within(drawer).getByRole('button', { name: 'Câu hỏi (Trang 5)' });
    const answerBtn = within(drawer).getByRole('button', { name: 'Đáp án (Trang 13)' });

    expect(questionBtn).toHaveAttribute('aria-pressed', 'true');
    expect(answerBtn).toHaveAttribute('aria-pressed', 'false');
    expect(within(drawer).getByAltText('Trang 5 của de-va-dap-an.pdf')).toHaveAttribute(
      'src',
      expect.stringContaining(`/api/v1/sources/${pdfSourceId}/pages/5.png`),
    );

    fireEvent.click(answerBtn);
    expect(questionBtn).toHaveAttribute('aria-pressed', 'false');
    expect(answerBtn).toHaveAttribute('aria-pressed', 'true');
    expect(within(drawer).getByAltText('Trang 13 của de-va-dap-an.pdf')).toHaveAttribute(
      'src',
      expect.stringContaining(`/api/v1/sources/${pdfSourceId}/pages/13.png`),
    );
  });
});
