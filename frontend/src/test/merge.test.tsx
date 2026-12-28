import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { components } from '../api/types';
import MergeReview from '../features/imports/MergeReview';
import UndoReview from '../features/imports/UndoReview';
import { selectCustomOption } from './selectHelper';

type ChapterDraft = components['schemas']['ChapterDraft'];
type ImportStatus = components['schemas']['ImportStatus'];
type MergeOperationSummary = components['schemas']['MergeOperationSummary'];
type MergePreview = components['schemas']['MergePreview'];
type UndoPreview = components['schemas']['UndoPreview'];

const BANK_ID = '11111111-1111-1111-1111-111111111111';
const IMPORT_ID = '66666666-6666-6666-6666-666666666666';
const PREVIEW_ID = '77777777-7777-7777-7777-777777777777';
const OP_ID = '88888888-8888-8888-8888-888888888888';
const Q1 = '33333333-3333-3333-3333-333333333331';
const Q2 = '33333333-3333-3333-3333-333333333332';
const Q3 = '33333333-3333-3333-3333-333333333333';
const CHOICE_1 = '44444444-4444-4444-4444-444444444441';

const CHAPTERS: ChapterDraft[] = [
  { id: '22222222-2222-2222-2222-222222222221', title: 'Chương 1', order: 1 },
];

const SAMPLE_PREVIEW: MergePreview = {
  id: PREVIEW_ID,
  bank_revision: 5,
  rows: [
    {
      entry_id: 'e1',
      status: 'ambiguous',
      candidate_question_ids: [Q1, Q2],
      proposed_choice_id: CHOICE_1,
      explanation: [{ text: 'Giải thích 1', bold: false, underline: false }],
      conflicts: [],
      source_number: '1',
      proposed_answer_label: 'A',
      question_preview: null,
    },
    {
      entry_id: 'e2',
      status: 'conflict',
      candidate_question_ids: [Q3],
      proposed_choice_id: CHOICE_1,
      explanation: [{ text: 'Giải thích mới', bold: false, underline: false }],
      conflicts: ['correct_choice_id', 'explanation'],
      source_number: '2',
      proposed_answer_label: 'B',
      question_preview: 'Tính đạo hàm của hàm số f(x) = x^2 tại x = 1',
    },
    {
      entry_id: 'e3',
      status: 'unmatched',
      candidate_question_ids: [],
      proposed_choice_id: null,
      explanation: [],
      conflicts: [],
      source_number: null,
      proposed_answer_label: null,
      question_preview: null,
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('MergeReview', () => {
  test('mặc định gửi scope_chapter_id: null, bắt chọn đích cho ambiguous, xác nhận cho conflict và hỗ trợ skip', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(`/api/v1/banks/${BANK_ID}/imports?role=answer_key`)) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.endsWith(`/api/v1/banks/${BANK_ID}/merge-preview`)) {
        return new Response(JSON.stringify(SAMPLE_PREVIEW), { status: 200 });
      }
      if (url.endsWith(`/api/v1/banks/${BANK_ID}/merge`)) {
        return new Response(JSON.stringify({ operation_id: OP_ID, revision: 6 }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<MergeReview bankId={BANK_ID} bankRevision={5} chapters={CHAPTERS} initialImportId={IMPORT_ID} />);

    fireEvent.click(screen.getByRole('button', { name: 'Xem trước ghép đáp án' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/v1/banks/${BANK_ID}/merge-preview`,
        expect.objectContaining({ method: 'POST' }),
      );
    });

    const previewCall = fetchMock.mock.calls.find(([url]) =>
      String(url).endsWith(`/api/v1/banks/${BANK_ID}/merge-preview`),
    );
    const previewBody = JSON.parse(String(previewCall?.[1]?.body));
    expect(previewBody).toEqual({
      import_id: IMPORT_ID,
      scope_chapter_id: null,
    });

    // Chưa chọn câu đích cho ambiguous và chưa tick xác nhận cho conflict -> không cho apply
    const applyBtn = await screen.findByRole('button', { name: 'Áp dụng ghép' });
    fireEvent.click(applyBtn);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).endsWith(`/api/v1/banks/${BANK_ID}/merge`)),
    ).toHaveLength(0);

    // Kiểm tra tiêu đề trực quan, dòng trích ngắn đề bài và bỏ sạch dấu #
    expect(screen.getByText('Câu 1 → Đáp án A')).toBeInTheDocument();
    expect(screen.getByText('Câu 2 → Đáp án B')).toBeInTheDocument();
    expect(screen.getByText('Đáp án 3')).toBeInTheDocument();
    expect(screen.getByText('Tính đạo hàm của hàm số f(x) = x^2 tại x = 1')).toBeInTheDocument();
    expect(screen.getAllByText('Tùy chọn ghép')).toHaveLength(3);
    expect(screen.getByText('Câu hỏi đích')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('#');

    // Chọn đích cho dòng ambiguous (e1)
    const targetSelect = screen.getByLabelText(/Câu hỏi đích cho câu 1/i);
    selectCustomOption(targetSelect, 'Câu gợi ý 2');

    // Đánh dấu bỏ qua cho e3 (mặc định đã là skip, xác nhận vẫn giữ skip)
    const actionSelectE3 = screen.getByLabelText(/Tùy chọn ghép cho câu 3/i);
    expect(actionSelectE3).toHaveAttribute('value', 'skip');
    expect(actionSelectE3).toHaveClass('merge-action-select');
    const previewBoxE3 = actionSelectE3.closest('.preview-box');
    expect(previewBoxE3?.querySelector('.merge-row-head .badge')).toHaveTextContent('Không khớp');
    expect(actionSelectE3.closest('.merge-row-action')).toBeInTheDocument();

    // Xác nhận ghi đè cho dòng conflict (e2)
    fireEvent.click(screen.getByLabelText(/Ghi đè đáp án đúng \(câu 2\)/i));
    fireEvent.click(screen.getByLabelText(/Ghi đè lời giải \(câu 2\)/i));

    fireEvent.click(applyBtn);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/v1/banks/${BANK_ID}/merge`,
        expect.objectContaining({ method: 'POST' }),
      );
    });

    const mergeCall = fetchMock.mock.calls.find(([url]) =>
      String(url).endsWith(`/api/v1/banks/${BANK_ID}/merge`),
    );
    const mergeBody = JSON.parse(String(mergeCall?.[1]?.body));
    expect(mergeBody.preview_id).toBe(PREVIEW_ID);
    expect(mergeBody.bank_revision).toBe(5);
    expect(mergeBody.resolutions).toEqual([
      {
        entry_id: 'e1',
        question_id: Q2,
        action: 'apply',
        replace_answer: false,
        replace_explanation: false,
      },
      {
        entry_id: 'e2',
        question_id: Q3,
        action: 'apply',
        replace_answer: true,
        replace_explanation: true,
      },
      {
        entry_id: 'e3',
        question_id: null,
        action: 'skip',
        replace_answer: false,
        replace_explanation: false,
      },
    ]);
  });

  test('tải dropdown tệp đáp án từ API, lọc tiến trình hoàn tất và hỗ trợ initialImportId', async () => {
    const OLD_ID = '66666666-6666-6666-6666-666666666601';
    const NEW_ID = '66666666-6666-6666-6666-666666666602';
    const FAILED_ID = '66666666-6666-6666-6666-666666666603';
    const imports: ImportStatus[] = [
      {
        id: NEW_ID,
        bank_id: BANK_ID,
        role: 'answer_key',
        filename: 'dap-an-moi.pdf',
        state: 'succeeded',
        processed_units: 2,
        total_units: 2,
        imported_count: 0,
        answer_entry_count: 20,
        issue_count: 0,
        error_code: null,
      },
      {
        id: OLD_ID,
        bank_id: BANK_ID,
        role: 'answer_key',
        filename: 'dap-an-cu.txt',
        state: 'partial',
        processed_units: 1,
        total_units: 2,
        imported_count: 0,
        answer_entry_count: 8,
        issue_count: 1,
        error_code: null,
      },
      {
        id: FAILED_ID,
        bank_id: BANK_ID,
        role: 'answer_key',
        filename: 'dap-an-loi.pdf',
        state: 'failed',
        processed_units: 0,
        total_units: 2,
        imported_count: 0,
        answer_entry_count: 0,
        issue_count: 1,
        error_code: 'pdf_corrupted',
      },
    ];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(`/api/v1/banks/${BANK_ID}/imports?role=answer_key`)) {
        return new Response(JSON.stringify(imports), { status: 200 });
      }
      if (url.endsWith(`/api/v1/banks/${BANK_ID}/merge-preview`)) {
        return new Response(JSON.stringify(SAMPLE_PREVIEW), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { rerender } = render(<MergeReview bankId={BANK_ID} bankRevision={5} chapters={CHAPTERS} />);

    const select = await screen.findByRole('combobox', { name: /Tệp đáp án/i });
    expect(select).toHaveAttribute('value', NEW_ID);
    fireEvent.click(select);
    expect(screen.getByRole('option', { name: /dap-an-moi\.pdf \(20 đáp án\)/i })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /dap-an-cu\.txt \(8 đáp án, hoàn tất một phần\)/i })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /dap-an-loi\.pdf/i })).not.toBeInTheDocument();
    fireEvent.keyDown(select, { key: 'Escape' });

    rerender(<MergeReview bankId={BANK_ID} bankRevision={5} chapters={CHAPTERS} initialImportId={OLD_ID} />);
    await waitFor(() => {
      expect(select).toHaveAttribute('value', OLD_ID);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Xem trước ghép đáp án' }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) =>
        String(url).endsWith(`/api/v1/banks/${BANK_ID}/merge-preview`),
      );
      expect(call).toBeDefined();
      expect(JSON.parse(String(call?.[1]?.body))).toEqual({
        import_id: OLD_ID,
        scope_chapter_id: null,
      });
    });
  });

  test('hiển thị trạng thái trống sạch khi chưa có tệp đáp án riêng', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify([]), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(
      <MergeReview bankId={BANK_ID} bankRevision={5} chapters={CHAPTERS} />,
    );

    expect(await screen.findByText(/Chưa có tệp đáp án riêng nào\./i)).toBeInTheDocument();
    expect(screen.getByText('Nhập thêm tệp')).toBeInTheDocument();
    expect(container.querySelector('#merge-import-id')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Nhập mã thủ công/i })).not.toBeInTheDocument();
  });
});

describe('UndoReview', () => {
  test('hiển thị rõ before/after/current và cho chọn keep_current hoặc restore_before', async () => {
    const undoPreview: UndoPreview = {
      operation_id: OP_ID,
      bank_revision: 6,
      items: [
        {
          question_id: Q1,
          field: 'correct_choice_id',
          before: 'choice-old',
          after: 'choice-merged',
          current: 'choice-edited-later',
          conflict: true,
        },
      ],
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(`/api/v1/merge-operations/${OP_ID}/undo-preview`)) {
        return new Response(JSON.stringify(undoPreview), { status: 200 });
      }
      if (url.endsWith(`/api/v1/merge-operations/${OP_ID}/undo`)) {
        return new Response(JSON.stringify({ revision: 7 }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<UndoReview bankRevision={6} initialOperationId={OP_ID} />);

    const previewBtn = screen.getByRole('button', { name: 'Xem trước hoàn tác' });
    expect(previewBtn).toHaveClass('undo-lookup-submit');
    expect(previewBtn.closest('form')).toHaveClass('undo-lookup-row');

    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const css = readFileSync(resolve(__dirname, '../styles.css'), 'utf-8');
    const submitRule = css.match(/\.undo-lookup-submit\s*\{([^}]+)\}/);
    expect(submitRule?.[1]).toContain('height: 44px;');

    fireEvent.click(previewBtn);

    expect(await screen.findByText('choice-old')).toBeInTheDocument();
    expect(screen.getByText('choice-merged')).toBeInTheDocument();
    expect(screen.getByText('choice-edited-later')).toBeInTheDocument();

    const resolutionSelect = screen.getByLabelText(/Cách xử lý xung đột/i);
    selectCustomOption(resolutionSelect, 'Giữ bản hiện tại');

    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận hoàn tác' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/v1/merge-operations/${OP_ID}/undo`,
        expect.objectContaining({ method: 'POST' }),
      );
    });

    const undoBody = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    expect(undoBody).toEqual({
      bank_revision: 6,
      resolutions: [
        {
          question_id: Q1,
          field: 'correct_choice_id',
          action: 'keep_current',
        },
      ],
    });
  });

  test('hiển thị trạng thái trống sạch khi chưa có thao tác ghép gần đây', () => {
    const { container } = render(<UndoReview bankRevision={6} />);

    expect(screen.getByText('Chưa có thao tác ghép đáp án nào gần đây.')).toBeInTheDocument();
    expect(container.querySelector('#undo-operation-id')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Nhập mã thủ công/i })).not.toBeInTheDocument();
  });

  test('tự tải danh sách lần ghép từ API khi mở lại, ưu tiên lần có thay đổi, hiển thị nhãn thân thiện và tải lại sau hoàn tác', async () => {
    const OP_EMPTY = '88888888-8888-8888-8888-888888888801';
    const OP_REAL = '88888888-8888-8888-8888-888888888802';
    let remainingOps: MergeOperationSummary[] = [
      {
        id: OP_EMPTY,
        created_at: '2026-12-28T06:00:00Z',
        changed_count: 0,
        undone_at: null,
      },
      {
        id: OP_REAL,
        created_at: '2026-12-28T05:30:00Z',
        changed_count: 2,
        undone_at: null,
      },
    ];

    const undoPreview: UndoPreview = {
      operation_id: OP_REAL,
      bank_revision: 6,
      items: [
        {
          question_id: Q1,
          field: 'correct_choice_id',
          before: null,
          after: CHOICE_1,
          current: CHOICE_1,
          conflict: false,
          question_label: 'Câu 3',
          before_label: '(trống)',
          after_label: 'B. Hà Nội',
          current_label: 'B. Hà Nội',
        },
      ],
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(`/api/v1/banks/${BANK_ID}/merge-operations`)) {
        return new Response(JSON.stringify(remainingOps), { status: 200 });
      }
      if (url.endsWith(`/api/v1/merge-operations/${OP_REAL}/undo-preview`)) {
        return new Response(JSON.stringify(undoPreview), { status: 200 });
      }
      if (url.endsWith(`/api/v1/merge-operations/${OP_REAL}/undo`)) {
        remainingOps = [];
        return new Response(JSON.stringify({ revision: 7 }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<UndoReview bankId={BANK_ID} bankRevision={6} />);

    const opSelect = await screen.findByRole('combobox', { name: /Lần ghép đáp án/i });
    expect(opSelect).toHaveAttribute('value', OP_REAL);

    fireEvent.click(screen.getByRole('button', { name: 'Xem trước hoàn tác' }));

    expect(await screen.findByText('Câu 3')).toBeInTheDocument();
    expect(screen.getAllByText('B. Hà Nội')).toHaveLength(2);
    expect(screen.getByText('(trống)')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(CHOICE_1);
    expect(document.body.textContent).not.toContain('#');

    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận hoàn tác' }));

    expect(await screen.findByText(/Đã hoàn tác \(phiên bản bộ câu hỏi: 7\)\./i)).toBeInTheDocument();
    expect(await screen.findByText('Chưa có thao tác ghép đáp án nào gần đây.')).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(([url]) =>
        String(url).endsWith(`/api/v1/banks/${BANK_ID}/merge-operations`),
      ),
    ).toHaveLength(2);
  });

  test('không render bảng trống và không hiện nút Xác nhận hoàn tác khi preview.items rỗng', async () => {
    const OP_EMPTY = '88888888-8888-8888-8888-888888888809';
    const ops: MergeOperationSummary[] = [
      {
        id: OP_EMPTY,
        created_at: '2026-12-28T06:10:00Z',
        changed_count: 0,
        undone_at: null,
      },
    ];
    const emptyPreview: UndoPreview = {
      operation_id: OP_EMPTY,
      bank_revision: 6,
      items: [],
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(`/api/v1/banks/${BANK_ID}/merge-operations`)) {
        return new Response(JSON.stringify(ops), { status: 200 });
      }
      if (url.endsWith(`/api/v1/merge-operations/${OP_EMPTY}/undo-preview`)) {
        return new Response(JSON.stringify(emptyPreview), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<UndoReview bankId={BANK_ID} bankRevision={6} />);

    const previewBtn = await screen.findByRole('button', { name: 'Xem trước hoàn tác' });
    fireEvent.click(previewBtn);

    expect(
      await screen.findByText('Lần ghép này không có thay đổi nào cần hoàn tác.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Xác nhận hoàn tác' })).not.toBeInTheDocument();
  });
});
