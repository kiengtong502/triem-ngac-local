import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { components } from '../api/types';
import ImportForm from '../features/imports/ImportForm';
import JobStatus from '../features/imports/JobStatus';
import { selectCustomOption } from './selectHelper';

type BankSummary = components['schemas']['BankSummary'];
type ImportStatus = components['schemas']['ImportStatus'];

const BANK_ID = '11111111-1111-1111-1111-111111111111';
const JOB_Q_ID = 'aaaa1111-1111-1111-1111-111111111111';
const JOB_A_ID = 'bbbb2222-2222-2222-2222-222222222222';

const SAMPLE_BANKS: BankSummary[] = [
  {
    id: BANK_ID,
    title: 'Ngân hàng Vật lý',
    revision: 1,
    question_count: 10,
    issue_count: 0,
    created_at: '2026-12-15T00:00:00Z',
  },
];

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('ImportForm', () => {
  test('hiển thị giới hạn tệp, khối tệp đáp án thu gọn giữ tệp khi đóng, và ẩn khi vai trò là Đáp án riêng', () => {
    render(
      <MemoryRouter>
        <ImportForm banks={SAMPLE_BANKS} />
      </MemoryRouter>,
    );

    expect(screen.getByText(/50 MiB\./)).toBeInTheDocument();
    expect(screen.getByText(/500 trang/)).toBeInTheDocument();
    expect(screen.getByText(/100 MiB/)).toBeInTheDocument();

    const roleTrigger = screen.getByLabelText('Vai trò tài liệu');
    fireEvent.click(roleTrigger);
    expect(
      screen.getByRole('option', { name: 'Tệp đề (có thể kèm đáp án)' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: 'Tệp đáp án riêng (ghép bổ sung)' }),
    ).toBeInTheDocument();
    fireEvent.keyDown(roleTrigger, { key: 'Escape' });

    // Khối accordion "Giới hạn và định dạng hỗ trợ" đóng/mở với aria-expanded & aria-controls
    const limitsToggle = screen.getByRole('button', { name: 'Giới hạn và định dạng hỗ trợ' });
    expect(limitsToggle).toHaveAttribute('aria-expanded', 'false');
    const limitsPanel = document.getElementById(limitsToggle.getAttribute('aria-controls')!);
    expect(limitsPanel).toHaveAttribute('inert');
    fireEvent.click(limitsToggle);
    expect(limitsToggle).toHaveAttribute('aria-expanded', 'true');
    expect(limitsPanel).not.toHaveAttribute('inert');
    expect(limitsPanel).toHaveClass('open');

    // Khối tùy chọn mặc định thu gọn (AccordionSection), mở ra chọn tệp đáp án rồi thu gọn lại vẫn giữ tệp
    const toggle = screen.getByRole('button', { name: /Có tệp đáp án riêng\?/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const answerPanel = document.getElementById(toggle.getAttribute('aria-controls')!);
    expect(answerPanel).toHaveAttribute('inert');
    expect(answerPanel).toHaveClass('accordion-panel');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(answerPanel).not.toHaveAttribute('inert');
    expect(answerPanel).toHaveClass('open');

    const answerFile = new File(['1. A'], 'dapan.txt', { type: 'text/plain' });
    fireEvent.change(screen.getByLabelText('Tệp đáp án đi kèm (tùy chọn)'), {
      target: { files: [answerFile] },
    });
    expect(screen.getByText('dapan.txt')).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(answerPanel).toHaveAttribute('inert');
    expect(screen.getByText('Đã chọn tệp')).toBeInTheDocument();

    // Đổi sang Đáp án riêng -> ẩn khối tùy chọn và bắt buộc chọn bộ đích
    const roleSelect = screen.getByLabelText('Vai trò tài liệu');
    selectCustomOption(roleSelect, 'Tệp đáp án riêng (ghép bổ sung)');
    expect(screen.queryByRole('button', { name: /Có tệp đáp án riêng\?/i })).not.toBeInTheDocument();

    const bankSelect = screen.getByLabelText('Bộ câu hỏi đích');
    expect(bankSelect).toHaveAttribute('aria-required', 'true');
    fireEvent.click(bankSelect);
    expect(screen.queryByRole('option', { name: /Tạo bộ câu hỏi mới/i })).not.toBeInTheDocument();
  });

  test('upload hai tệp liên tiếp: gửi tệp đề trước, nhận bank_id rồi gửi tệp đáp án', async () => {
    const sentForms: Array<{ role: string; bankId: string | null; requestId: string }> = [];
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const fd = init?.body as FormData;
      const role = String(fd.get('role'));
      const bankId = fd.get('bank_id') ? String(fd.get('bank_id')) : null;
      const requestId = String(fd.get('request_id'));
      sentForms.push({ role, bankId, requestId });

      const status: ImportStatus = {
        id: role === 'questions' ? JOB_Q_ID : JOB_A_ID,
        bank_id: BANK_ID,
        role: role === 'answer_key' ? 'answer_key' : 'questions',
        filename: role === 'questions' ? 'de.txt' : 'dapan.txt',
        state: 'queued',
        processed_units: 0,
        total_units: null,
        imported_count: 0,
        answer_entry_count: 0,
        issue_count: 0,
        error_code: null,
      };
      return new Response(JSON.stringify(status), { status: 202 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const onStarted = vi.fn();
    render(
      <MemoryRouter>
        <ImportForm banks={SAMPLE_BANKS} onImportStarted={onStarted} />
      </MemoryRouter>,
    );

    const questionFile = new File(['Câu 1: 1+1=?'], 'de.txt', { type: 'text/plain' });
    const answerFile = new File(['1. A'], 'dapan.txt', { type: 'text/plain' });

    fireEvent.change(screen.getByLabelText('Chọn tệp tải lên'), {
      target: { files: [questionFile] },
    });
    fireEvent.click(screen.getByRole('button', { name: /Có tệp đáp án riêng\?/i }));
    fireEvent.change(screen.getByLabelText('Tệp đáp án đi kèm (tùy chọn)'), {
      target: { files: [answerFile] },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Tải lên và xử lý' }));

    await waitFor(() => {
      expect(sentForms).toHaveLength(2);
    });

    expect(sentForms[0].role).toBe('questions');
    expect(sentForms[1].role).toBe('answer_key');
    expect(sentForms[1].bankId).toBe(BANK_ID);
    expect(sentForms[0].requestId).not.toBe(sentForms[1].requestId);
    expect(onStarted).toHaveBeenCalled();
  });
});

describe('JobStatus', () => {
  test('poll mỗi 2 giây, ẩn tiến độ/UUID sau khi hoàn tất và vẫn mở được bộ câu hỏi', async () => {
    vi.useFakeTimers();
    let calls = 0;

    const fetchMock = vi.fn(async () => {
      calls += 1;
      const status: ImportStatus =
        calls === 1
          ? {
              id: JOB_Q_ID,
              bank_id: BANK_ID,
              role: 'questions',
              filename: 'de.txt',
              state: 'running',
              processed_units: 1,
              total_units: 5,
              imported_count: 1,
              answer_entry_count: 0,
              issue_count: 0,
              error_code: null,
            }
          : {
              id: JOB_Q_ID,
              bank_id: BANK_ID,
              role: 'questions',
              filename: 'de.txt',
              state: 'partial',
              processed_units: 5,
              total_units: 5,
              imported_count: 4,
              answer_entry_count: 0,
              issue_count: 1,
              error_code: null,
            };
      return new Response(JSON.stringify(status), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={[`/imports/${JOB_Q_ID}`]}>
        <Routes>
          <Route path="/imports/:jobId" element={<JobStatus />} />
        </Routes>
      </MemoryRouter>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(calls).toBe(1);
    expect(screen.getByText(/Đang xử lý/i)).toBeInTheDocument();
    expect(screen.getByText(/Tiến độ: 1 \/ 5 đơn vị/)).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(calls).toBe(2);
    expect(screen.getByText(/Hoàn tất một phần/i)).toBeInTheDocument();
    expect(screen.queryByText(/Tiến độ:/)).not.toBeInTheDocument();
    expect(screen.queryByText(JOB_Q_ID)).not.toBeInTheDocument();

    const openLink = screen.getByRole('link', { name: 'Mở bộ câu hỏi ngay' });
    expect(openLink).toHaveAttribute('href', `/banks/${BANK_ID}`);
    expect(screen.getByRole('link', { name: 'Về danh sách bộ câu hỏi' })).toHaveAttribute('href', '/banks');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(calls).toBe(2);
  });

  test('dừng poll ngay khi unmount', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      const status: ImportStatus = {
        id: JOB_Q_ID,
        bank_id: BANK_ID,
        role: 'questions',
        filename: 'de.txt',
        state: 'running',
        processed_units: 0,
        total_units: 10,
        imported_count: 0,
        answer_entry_count: 0,
        issue_count: 0,
        error_code: null,
      };
      return new Response(JSON.stringify(status), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { unmount } = render(
      <MemoryRouter initialEntries={[`/imports/${JOB_Q_ID}`]}>
        <Routes>
          <Route path="/imports/:jobId" element={<JobStatus />} />
        </Routes>
      </MemoryRouter>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(calls).toBe(1);

    unmount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(calls).toBe(1);
  });

  test('hiển thị số đáp án đã đọc, nút Mở ghép đáp án cho tệp answer_key và chỉ hiện nút cắt vùng khi PDF 0 ảnh không cảnh báo', async () => {
    const fetchMock = vi.fn(async () => {
      const status: ImportStatus = {
        id: JOB_A_ID,
        bank_id: BANK_ID,
        role: 'answer_key',
        filename: 'dap-an-chuong-1.pdf',
        state: 'succeeded',
        processed_units: 3,
        total_units: 3,
        imported_count: 0,
        answer_entry_count: 15,
        issue_count: 0,
        error_code: null,
        image_counts: { applied: 0, pending: 0, blocked: 0, ignored: 0 },
        image_discovery: { state: 'done', issues: [] },
      };
      return new Response(JSON.stringify(status), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={[`/imports/${JOB_A_ID}`]}>
        <Routes>
          <Route path="/imports/:jobId" element={<JobStatus />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('dap-an-chuong-1.pdf')).toBeInTheDocument();
    expect(screen.getByText('15')).toBeInTheDocument();
    expect(screen.getByText('Đáp án đã đọc')).toBeInTheDocument();
    expect(screen.getByText('Tệp đáp án tách riêng')).toBeInTheDocument();
    expect(screen.queryByText('Câu hỏi đã nhập')).not.toBeInTheDocument();

    const mergeLink = screen.getByRole('link', { name: 'Mở ghép đáp án' });
    expect(mergeLink).toHaveAttribute('href', `/banks/${BANK_ID}?tab=merge&importId=${JOB_A_ID}`);

    const bankLink = screen.getByRole('link', { name: 'Mở bộ câu hỏi ngay' });
    expect(bankLink).toHaveAttribute('href', `/banks/${BANK_ID}`);

    expect(screen.queryByRole('button', { name: /Ảnh từ tài liệu/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cắt vùng ảnh thủ công từ PDF' })).toBeInTheDocument();
  });

  test('hiển thị 3 ô số liệu lớn và ẩn khối Ảnh từ tài liệu khi DOCX 0 ảnh không cảnh báo', async () => {
    const fetchMock = vi.fn(async () => {
      const status: ImportStatus = {
        id: JOB_A_ID,
        bank_id: BANK_ID,
        role: 'questions',
        filename: 'de-co-dap-an.docx',
        state: 'succeeded',
        processed_units: 1,
        total_units: 1,
        imported_count: 12,
        answer_entry_count: 10,
        issue_count: 0,
        error_code: null,
        image_counts: { applied: 0, pending: 0, blocked: 0, ignored: 0 },
        image_discovery: { state: 'done', issues: [] },
      };
      return new Response(JSON.stringify(status), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={[`/imports/${JOB_A_ID}`]}>
        <Routes>
          <Route path="/imports/:jobId" element={<JobStatus />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('de-co-dap-an.docx')).toBeInTheDocument();
    expect(screen.getByText('Câu hỏi đã nhập')).toBeInTheDocument();
    expect(screen.getByText('Đáp án đã đọc/ghép')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
    expect(screen.getByText('10')).toBeInTheDocument();
    expect(screen.getByText('0 / 0')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Mở bộ câu hỏi ngay' })).toHaveAttribute(
      'href',
      `/banks/${BANK_ID}`,
    );
    expect(screen.getByRole('link', { name: 'Mở ghép đáp án' })).toHaveAttribute(
      'href',
      `/banks/${BANK_ID}?tab=merge&importId=${JOB_A_ID}`,
    );
    expect(screen.queryByRole('button', { name: /Ảnh từ tài liệu/ })).not.toBeInTheDocument();
  });

  test('hiển thị inline_answer_count khi answer_entry_count bằng 0 và không hiện nút Mở ghép đáp án', async () => {
    const fetchMock = vi.fn(async () => {
      const status: ImportStatus = {
        id: JOB_Q_ID,
        bank_id: BANK_ID,
        role: 'questions',
        filename: 'de-inline-dap-an.docx',
        state: 'succeeded',
        processed_units: 1,
        total_units: 1,
        imported_count: 20,
        answer_entry_count: 0,
        inline_answer_count: 18,
        issue_count: 0,
        error_code: null,
        image_counts: { applied: 0, pending: 0, blocked: 0, ignored: 0 },
        image_discovery: { state: 'done', issues: [] },
      };
      return new Response(JSON.stringify(status), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={[`/imports/${JOB_Q_ID}`]}>
        <Routes>
          <Route path="/imports/:jobId" element={<JobStatus />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('de-inline-dap-an.docx')).toBeInTheDocument();
    expect(screen.getByText('20')).toBeInTheDocument();
    expect(screen.getByText('18')).toBeInTheDocument();
    expect(screen.getByText('Đáp án đã đọc/ghép')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Mở ghép đáp án' })).not.toBeInTheDocument();
  });
});
