import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { components } from '../api/types';
import SourcePanel from '../features/library/SourcePanel';

type SourceDocumentSummary = components['schemas']['SourceDocumentSummary'];
type SourceRef = components['schemas']['SourceRef'];

const DOC_QUESTIONS_ID = '55555555-5555-5555-5555-555555555511';
const DOC_ANSWERS_ID = '55555555-5555-5555-5555-555555555522';
const DOC_DOCX_ID = '55555555-5555-5555-5555-555555555533';

const pdfSources: SourceDocumentSummary[] = [
  {
    id: DOC_QUESTIONS_ID,
    filename: 'de-thi.pdf',
    role: 'questions',
    kind: 'pdf',
    sha256: 'aaa',
    size_bytes: 2048,
    page_count: 15,
  },
  {
    id: DOC_ANSWERS_ID,
    filename: 'dap-an.pdf',
    role: 'answer_key',
    kind: 'pdf',
    sha256: 'bbb',
    size_bytes: 1024,
    page_count: 5,
  },
];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SourcePanel answer jump bar', () => {
  test('hiện 2 nút Câu hỏi / Đáp án khi đáp án ở trang khác, chuyển trang qua lại và reset khi đổi câu', () => {
    const q1Refs: SourceRef[] = [{ document_id: DOC_QUESTIONS_ID, block_ids: ['q1'], page: 2, bbox: null }];
    const q1AnswerRefs: SourceRef[] = [{ document_id: DOC_QUESTIONS_ID, block_ids: ['a1'], page: 12, bbox: null }];

    const { rerender } = render(
      <SourcePanel sources={pdfSources} activeSourceRefs={q1Refs} answerSourceRefs={q1AnswerRefs} />,
    );

    const questionBtn = screen.getByRole('button', { name: 'Câu hỏi (Trang 2)' });
    const answerBtn = screen.getByRole('button', { name: 'Đáp án (Trang 12)' });

    expect(questionBtn).toHaveAttribute('aria-pressed', 'true');
    expect(answerBtn).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByAltText('Trang 2 của de-thi.pdf')).toBeInTheDocument();

    fireEvent.click(answerBtn);
    expect(questionBtn).toHaveAttribute('aria-pressed', 'false');
    expect(answerBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByAltText('Trang 12 của de-thi.pdf')).toBeInTheDocument();

    fireEvent.click(questionBtn);
    expect(questionBtn).toHaveAttribute('aria-pressed', 'true');
    expect(answerBtn).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByAltText('Trang 2 của de-thi.pdf')).toBeInTheDocument();

    // Đang xem Đáp án rồi chuyển sang câu hỏi mới -> tự reset về Câu hỏi và trang câu mới
    fireEvent.click(answerBtn);
    expect(answerBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByAltText('Trang 12 của de-thi.pdf')).toBeInTheDocument();

    rerender(
      <SourcePanel
        sources={pdfSources}
        activeSourceRefs={[{ document_id: DOC_QUESTIONS_ID, block_ids: ['q2'], page: 4, bbox: null }]}
        answerSourceRefs={[{ document_id: DOC_QUESTIONS_ID, block_ids: ['a2'], page: 13, bbox: null }]}
      />,
    );

    expect(screen.getByRole('button', { name: 'Câu hỏi (Trang 4)' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Đáp án (Trang 13)' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByAltText('Trang 4 của de-thi.pdf')).toBeInTheDocument();
  });

  test('chuyển sang tệp đáp án riêng khi answerSourceRefs thuộc document_id khác', () => {
    render(
      <SourcePanel
        sources={pdfSources}
        activeSourceRefs={[{ document_id: DOC_QUESTIONS_ID, block_ids: ['q1'], page: 3, bbox: null }]}
        answerSourceRefs={[{ document_id: DOC_ANSWERS_ID, block_ids: ['a1'], page: 2, bbox: null }]}
      />,
    );

    expect(screen.getByAltText('Trang 3 của de-thi.pdf')).toBeInTheDocument();
    const answerBtn = screen.getByRole('button', { name: 'Đáp án (Trang 2)' });
    expect(answerBtn).toHaveAttribute('title', 'dap-an.pdf');

    fireEvent.click(answerBtn);
    expect(screen.getByRole('combobox', { name: 'Tệp nguồn' })).toHaveAttribute('value', DOC_ANSWERS_ID);
    expect(screen.getByAltText('Trang 2 của dap-an.pdf')).toBeInTheDocument();
  });

  test('KHÔNG hiện thanh chuyển nhanh khi đáp án nằm cùng tệp và cùng trang với câu hỏi', () => {
    render(
      <SourcePanel
        sources={pdfSources}
        activeSourceRefs={[{ document_id: DOC_QUESTIONS_ID, block_ids: ['q1'], page: 2, bbox: null }]}
        answerSourceRefs={[{ document_id: DOC_QUESTIONS_ID, block_ids: ['a1'], page: 2, bbox: null }]}
      />,
    );

    expect(screen.queryByRole('group', { name: 'Chuyển nhanh vị trí nguồn' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Câu hỏi/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Đáp án/ })).not.toBeInTheDocument();
  });

  test('highlight đúng block câu hỏi / đáp án với tệp DOCX không có page', async () => {
    const docxSources: SourceDocumentSummary[] = [
      {
        id: DOC_DOCX_ID,
        filename: 'de-va-dap-an.docx',
        role: 'questions',
        kind: 'docx',
        sha256: 'ccc',
        size_bytes: 2048,
        page_count: null,
      },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            items: [
              {
                id: 'blk-q1',
                order: 1,
                kind: 'paragraph',
                runs: [{ text: 'Câu 1: Nội dung câu hỏi' }],
                source: { document_id: DOC_DOCX_ID, block_ids: ['blk-q1'], page: null, bbox: null },
              },
              {
                id: 'blk-a1',
                order: 20,
                kind: 'table_row',
                runs: [{ text: '1 - B' }],
                source: { document_id: DOC_DOCX_ID, block_ids: ['blk-a1'], page: null, bbox: null },
              },
            ],
            total: 2,
          }),
          { status: 200 },
        ),
      ),
    );

    render(
      <SourcePanel
        sources={docxSources}
        activeSourceRefs={[{ document_id: DOC_DOCX_ID, block_ids: ['blk-q1'], page: null, bbox: null }]}
        answerSourceRefs={[{ document_id: DOC_DOCX_ID, block_ids: ['blk-a1'], page: null, bbox: null }]}
      />,
    );

    const qBlockText = await screen.findByText('Câu 1: Nội dung câu hỏi');
    const aBlockText = screen.getByText('1 - B');
    expect(qBlockText.closest('.source-block')).toHaveClass('highlighted');
    expect(aBlockText.closest('.source-block')).not.toHaveClass('highlighted');

    fireEvent.click(screen.getByRole('button', { name: 'Đáp án' }));
    await waitFor(() => {
      expect(aBlockText.closest('.source-block')).toHaveClass('highlighted');
      expect(qBlockText.closest('.source-block')).not.toHaveClass('highlighted');
    });
  });

  test('đặt khối Tệp nguồn phía trên .source-jump-bar và render .seg-indicator theo nút đang chọn', () => {
    render(
      <SourcePanel
        sources={pdfSources}
        activeSourceRefs={[{ document_id: DOC_QUESTIONS_ID, block_ids: ['q1'], page: 2, bbox: null }]}
        answerSourceRefs={[{ document_id: DOC_QUESTIONS_ID, block_ids: ['a1'], page: 12, bbox: null }]}
      />,
    );

    const sourceLabel = screen.getByText('Tệp nguồn');
    const sourceField = sourceLabel.closest('.field');
    const jumpBar = screen.getByRole('group', { name: 'Chuyển nhanh vị trí nguồn' });

    expect(sourceField).not.toBeNull();
    expect(sourceField!.compareDocumentPosition(jumpBar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const questionBtn = screen.getByRole('button', { name: 'Câu hỏi (Trang 2)' });
    const answerBtn = screen.getByRole('button', { name: 'Đáp án (Trang 12)' });

    expect(jumpBar.querySelectorAll('.seg-indicator')).toHaveLength(1);
    expect(questionBtn.querySelector('.seg-indicator')).not.toBeNull();
    expect(answerBtn.querySelector('.seg-indicator')).toBeNull();

    fireEvent.click(answerBtn);
    expect(jumpBar.querySelectorAll('.seg-indicator')).toHaveLength(1);
    expect(answerBtn.querySelector('.seg-indicator')).not.toBeNull();
    expect(questionBtn.querySelector('.seg-indicator')).toBeNull();
  });

  test('giữ aspect-ratio của .source-page-frame khi chuyển trang cùng PDF và reset khi đổi tệp PDF', () => {
    const parseAspectRatio = (raw: string): number => {
      const [w, h = 1] = raw.split('/').map((part) => Number(part.trim()));
      return w / h;
    };
    const defaultRatio = 210 / 297;
    const { container, rerender } = render(
      <SourcePanel
        sources={pdfSources}
        activeSourceRefs={[{ document_id: DOC_QUESTIONS_ID, block_ids: ['q1'], page: 1, bbox: null }]}
      />,
    );

    const frame = container.querySelector<HTMLElement>('.source-page-frame');
    expect(frame).not.toBeNull();
    expect(parseAspectRatio(frame!.style.aspectRatio)).toBeCloseTo(defaultRatio, 4);

    const page1Img = screen.getByAltText('Trang 1 của de-thi.pdf');
    Object.defineProperty(page1Img, 'naturalWidth', { value: 1200, configurable: true });
    Object.defineProperty(page1Img, 'naturalHeight', { value: 800, configurable: true });
    fireEvent.load(page1Img);

    expect(parseAspectRatio(frame!.style.aspectRatio)).toBeCloseTo(1.5, 4);

    // Chuyển sang trang khác cùng tệp PDF -> khung giữ nguyên aspect-ratio thật
    fireEvent.click(screen.getByRole('button', { name: 'Trang 2' }));
    expect(screen.getByAltText('Trang 2 của de-thi.pdf')).toBeInTheDocument();
    expect(container.querySelector<HTMLElement>('.source-page-frame')).toBe(frame);
    expect(parseAspectRatio(frame!.style.aspectRatio)).toBeCloseTo(1.5, 4);

    // Đổi sang tệp PDF khác -> reset về tỉ lệ mặc định A4
    rerender(
      <SourcePanel
        sources={pdfSources}
        activeSourceRefs={[{ document_id: DOC_ANSWERS_ID, block_ids: ['a1'], page: 1, bbox: null }]}
      />,
    );
    expect(screen.getByAltText('Trang 1 của dap-an.pdf')).toBeInTheDocument();
    expect(
      parseAspectRatio(container.querySelector<HTMLElement>('.source-page-frame')!.style.aspectRatio),
    ).toBeCloseTo(defaultRatio, 4);
  });

  test('cập nhật động nhãn Câu hỏi / Đáp án khi lật trang qua các chương và trang bảng đáp án', async () => {
    const BANK_ID = '99999999-9999-9999-9999-999999999901';
    const longPdfSources: SourceDocumentSummary[] = [
      {
        id: DOC_QUESTIONS_ID,
        filename: 'giao-trinh.pdf',
        role: 'questions',
        kind: 'pdf',
        sha256: 'ddd',
        size_bytes: 4096,
        page_count: 120,
      },
    ];

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(`/api/v1/banks/${BANK_ID}/source-page-links`)) {
        return new Response(
          JSON.stringify({
            page_to_answer: {
              [`${DOC_QUESTIONS_ID}:21`]: {
                document_id: DOC_QUESTIONS_ID,
                block_ids: ['a21'],
                page: 51,
                bbox: null,
              },
              [`${DOC_QUESTIONS_ID}:22`]: {
                document_id: DOC_QUESTIONS_ID,
                block_ids: ['a22'],
                page: 51,
                bbox: null,
              },
              [`${DOC_QUESTIONS_ID}:53`]: {
                document_id: DOC_QUESTIONS_ID,
                block_ids: ['a53'],
                page: 113,
                bbox: null,
              },
            },
            answer_pages: [
              `${DOC_QUESTIONS_ID}:51`,
              `${DOC_QUESTIONS_ID}:113`,
              `${DOC_QUESTIONS_ID}:114`,
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <SourcePanel
        bankId={BANK_ID}
        bankRevision={1}
        sources={longPdfSources}
        activeSourceRefs={[{ document_id: DOC_QUESTIONS_ID, block_ids: ['q21'], page: 21, bbox: null }]}
        answerSourceRefs={[{ document_id: DOC_QUESTIONS_ID, block_ids: ['a21'], page: 51, bbox: null }]}
      />,
    );

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining(`/api/v1/banks/${BANK_ID}/source-page-links`),
        expect.anything(),
      );
    });

    expect(screen.getByRole('button', { name: 'Câu hỏi (Trang 21)' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Đáp án (Trang 51)' })).toHaveAttribute('aria-pressed', 'false');

    // Lật sang Trang 22 -> cập nhật Câu hỏi (Trang 22), giữ Đáp án (Trang 51)
    fireEvent.click(screen.getByRole('button', { name: 'Trang 22' }));
    expect(screen.getByAltText('Trang 22 của giao-trinh.pdf')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Câu hỏi (Trang 22)' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Đáp án (Trang 51)' })).toHaveAttribute('aria-pressed', 'false');

    // Lật dần sang Trang 53 (Chương 2) -> cập nhật Câu hỏi (Trang 53) và tự đổi Đáp án (Trang 113)
    const nextBtn = screen.getByRole('button', { name: 'Trang sau' });
    for (let p = 22; p < 53; p += 1) {
      fireEvent.click(nextBtn);
    }
    expect(screen.getByAltText('Trang 53 của giao-trinh.pdf')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Câu hỏi (Trang 53)' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Đáp án (Trang 113)' })).toHaveAttribute('aria-pressed', 'false');

    // Bấm Đáp án (Trang 113) -> nhảy sang Trang 113
    fireEvent.click(screen.getByRole('button', { name: 'Đáp án (Trang 113)' }));
    expect(screen.getByAltText('Trang 113 của giao-trinh.pdf')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Đáp án (Trang 113)' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Câu hỏi (Trang 53)' })).toHaveAttribute('aria-pressed', 'false');

    // Lật tiếp sang Trang 114 (trang tiếp của bảng đáp án) -> cập nhật Đáp án (Trang 114), giữ Câu hỏi (Trang 53)
    fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    expect(screen.getByAltText('Trang 114 của giao-trinh.pdf')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Đáp án (Trang 114)' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Câu hỏi (Trang 53)' })).toHaveAttribute('aria-pressed', 'false');

    // Bấm Câu hỏi (Trang 53) -> quay lại Trang 53
    fireEvent.click(screen.getByRole('button', { name: 'Câu hỏi (Trang 53)' }));
    expect(screen.getByAltText('Trang 53 của giao-trinh.pdf')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Câu hỏi (Trang 53)' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Đáp án (Trang 114)' })).toHaveAttribute('aria-pressed', 'false');
  });
});
