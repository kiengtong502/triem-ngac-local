import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import ImportedImageReview from '../features/imports/ImportedImageReview';
import ReviewWorkspace from '../features/library/ReviewWorkspace';
import { MemoryRouter } from 'react-router';
import { selectCustomOption } from './selectHelper';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const candidate = { id: 'candidate', document_id: 'doc', source_key: 'body/p1', asset_id: 'asset', locator: {},
  state: 'pending', revision: 1, suggestions: [], applied_targets: [], error_code: null };
const page = { items: [candidate, { ...candidate, id: 'blocked', source_key: 'body/p2', state: 'blocked', asset_id: null, error_code: 'invalid_image' }],
  total: 2, counts: { pending: 1, blocked: 1 }, discovery: { state: 'partial' }, bank_revision: 3, document_id: 'doc', source_kind: 'docx' };
const question = { id: 'q', source_number: '7', revision: 2, stem: [], choices: [{ id: 'choice', content: [] }] };
function setup(fail: boolean | 'network' = false, dirty = false) {
  const posts: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(init.body));
      if (fail === 'network') throw new TypeError('offline');
      return new Response(JSON.stringify(fail ? { code: 'stale_revision', message: 'Dữ liệu thay đổi' } : { bank_revision: 4, question_revisions: { q: 3 } }), { status: fail ? 409 : 200 });
    }
    return new Response(JSON.stringify(String(url).includes('/questions') ? { items: [question], total: 1 } : page));
  }));
  render(<ImportedImageReview bankId="bank" importId="job" dirty={dirty} />);
  return posts;
}

test('shows_pending_and_blocked_candidates_after_reload', async () => {
  setup();
  expect(await screen.findByText('Ảnh không hợp lệ hoặc bị hỏng')).toBeVisible();
  expect(screen.getByText(/Quét một phần/)).toBeVisible();
  expect(screen.getByRole('img', { name: 'Ảnh chờ kiểm tra body/p1' })).toHaveAttribute('src', '/api/v1/images/asset');
  expect(screen.getAllByText('Bỏ qua')).toHaveLength(2);
});

test('requires_explicit_target_and_allows_blank_alt', async () => {
  const posts = setup();
  await screen.findByLabelText('Mô tả ảnh');
  const apply = screen.getByRole('button', { name: 'Xác nhận gắn ảnh' });
  expect(apply).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Mô tả ảnh'), { target: { value: 'Đồ thị' } });
  expect(apply).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Mô tả ảnh'), { target: { value: '' } });
  selectCustomOption(screen.getByLabelText('Câu hỏi đích'), 'Câu 7');
  selectCustomOption(screen.getByLabelText('Vị trí gắn'), 'Lựa chọn A');
  fireEvent.click(screen.getByRole('button', { name: 'Thêm đích' }));
  expect(apply).toBeEnabled();
  fireEvent.click(apply);
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].actions[0].targets).toEqual([{ question_id: 'q', question_revision: 2, choice_id: 'choice', position: null }]);
  expect(posts[0].actions[0].alt).toBe('');
});

test('sends_alt_when_provided', async () => {
  const posts = setup();
  await screen.findByLabelText('Mô tả ảnh');
  fireEvent.change(screen.getByLabelText('Mô tả ảnh'), { target: { value: 'Đồ thị' } });
  selectCustomOption(screen.getByLabelText('Câu hỏi đích'), 'Câu 7');
  selectCustomOption(screen.getByLabelText('Vị trí gắn'), 'Lựa chọn A');
  fireEvent.click(screen.getByRole('button', { name: 'Thêm đích' }));
  fireEvent.click(screen.getByRole('button', { name: 'Xác nhận gắn ảnh' }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].actions[0].targets).toEqual([{ question_id: 'q', question_revision: 2, choice_id: 'choice', position: null }]);
  expect(posts[0].actions[0].alt).toBe('Đồ thị');
});

test.each([true, 'network'] as const)('keeps_edits_on_409_and_network_error (%s)', async (failure) => {
  const posts = setup(failure);
  await screen.findByLabelText('Mô tả ảnh');
  fireEvent.change(screen.getByLabelText('Mô tả ảnh'), { target: { value: 'Đồ thị chưa mất' } });
  selectCustomOption(screen.getByLabelText('Câu hỏi đích'), 'Câu 7');
  fireEvent.click(screen.getByRole('button', { name: 'Thêm đích' }));
  fireEvent.click(screen.getByRole('button', { name: 'Xác nhận gắn ảnh' }));
  await screen.findByRole('alert');
  expect(screen.getByLabelText('Mô tả ảnh')).toHaveValue('Đồ thị chưa mất');
  fireEvent.click(screen.getByRole('button', { name: 'Xác nhận gắn ảnh' }));
  await waitFor(() => expect(posts).toHaveLength(2));
  expect(posts[0].request_id).toBe(posts[1].request_id);
});

test('does_not_remount_dirty_question_editor', async () => {
  setup(false, true);
  await screen.findByLabelText('Mô tả ảnh');
  expect(screen.getByText(/Lưu hoặc hủy/)).toBeVisible();
  screen.getAllByRole('button', { name: 'Bỏ qua' }).forEach(b => expect(b).toBeDisabled());
});

test('opening_and_closing_tray_preserves_actual_dirty_editor_node', async () => {
  const q = { ...question, chapter_id: 'chapter', stem: [{ text: 'Original' }], choices: [{ id: 'choice', content: [{ text: 'A' }] }] };
  const bank = { id: 'bank', title: 'Bank', revision: 3, question_count: 1, issue_count: 0, chapters: [{ id: 'chapter', title: 'One', order: 0 }], sources: [] };
  const fetcher = vi.fn(async (url: string) => new Response(JSON.stringify(
    url.endsWith('/imports') ? [{ id: 'job', filename: 'source.docx' }] : url.includes('/images?') ? page :
    url.includes('/questions?') ? { items: [q], total: 1 } : url.includes('/preview') ? { ...q, issues: [] } : bank)));
  vi.stubGlobal('fetch', fetcher);
  render(<MemoryRouter><ReviewWorkspace bankId="bank" /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Sửa Câu 7' }));
  const drawer = screen.getByRole('dialog');
  const editor = await within(drawer).findByLabelText('Nội dung câu hỏi');
  fireEvent.change(editor, { target: { value: 'Unsaved content' } });
  fireEvent.click(within(drawer).getByRole('button', { name: 'Ảnh từ tài liệu' }));
  await within(drawer).findByLabelText('Mô tả ảnh');
  expect(within(drawer).getByLabelText('Nội dung câu hỏi')).toBe(editor);
  expect(editor).toHaveValue('Unsaved content');
  fireEvent.click(within(drawer).getByRole('button', { name: 'Đóng khay ảnh' }));
  expect(within(drawer).getByLabelText('Nội dung câu hỏi')).toBe(editor);
  expect(editor).toHaveValue('Unsaved content');
  expect(fetcher.mock.calls.filter(([url]) => url.includes('/questions?'))).toHaveLength(2); // editor and independent target picker
});

test('shows_page_region_and_truncated_discovery_warnings_without_candidates', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('/questions') ? { items: [], total: 0 } : {
    ...page, items: [], total: 0, discovery: { state: 'partial', issues: [
      { code: 'pdf_vector_complexity_limit', page: 12 },
      { code: 'unreadable_image', message: 'Cần chọn vùng thủ công', locator: { page: 10, bbox: [1, 2, 30, 40], block_ids: ['p10-b3'] } },
    ], additional_issues: 7 },
  }))));
  render(<ImportedImageReview bankId="bank" importId="job" />);
  expect(await screen.findByText('Trang PDF có quá nhiều nét vẽ phức tạp')).toBeVisible();
  expect(screen.getByText('Trang 12')).toBeVisible();
  expect(screen.getByText('Trang 10')).toBeVisible();
  expect(screen.getByText(/1, 2, 30, 40/)).toBeVisible();
  expect(screen.getByText(/p10-b3/)).toBeVisible();
  expect(screen.getByText(/7 cảnh báo khác/)).toBeVisible();
});

test('thumbnail_opens_inplace_modal_and_returns_focus_without_blank_link', async () => {
  setup();
  const trigger = await screen.findByRole('button', { name: 'Xem lớn: Ảnh chờ kiểm tra body/p1' });
  expect(document.querySelector('a[target="_blank"]')).toBeNull();
  fireEvent.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: 'Ảnh nguồn body/p1' });
  expect(dialog.querySelector('img.question-image-large')).toHaveAttribute('src', '/api/v1/images/asset');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(trigger).toHaveFocus();
});

test('renders_two_separate_pagination_rows_without_spacer', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      new Response(
        JSON.stringify(
          url.includes('/questions')
            ? { items: [question], total: 1200 }
            : { ...page, total: 25 },
        ),
      ),
    ),
  );
  const { container } = render(<ImportedImageReview bankId="bank" importId="job" />);
  await screen.findByText(/Ảnh 1–/);

  const bar = container.querySelector('.image-review-pagination-bar');
  expect(bar).not.toBeNull();
  expect(bar!.querySelector('.image-review-pagination-spacer')).toBeNull();

  const rows = bar!.querySelectorAll('.image-review-pagination-row');
  expect(rows).toHaveLength(2);
  expect(rows[0]).toHaveTextContent(/Ảnh 1–/);
  expect(within(rows[0] as HTMLElement).getByRole('navigation', { name: 'Phân trang ảnh tài liệu' })).toBeInTheDocument();
  expect(rows[1]).toHaveTextContent(/Câu hỏi đích: 1–/);
  expect(within(rows[1] as HTMLElement).getByRole('navigation', { name: 'Phân trang câu hỏi đích' })).toBeInTheDocument();
});

test('reload_button_shows_spinning_loading_then_done_feedback', async () => {
  vi.useFakeTimers();
  try {
    let resolveReload: ((value: Response) => void) | null = null;
    let imageCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (String(url).includes('/questions')) {
          return Promise.resolve(new Response(JSON.stringify({ items: [question], total: 1 })));
        }
        imageCalls += 1;
        if (imageCalls === 2) {
          return new Promise<Response>((resolve) => {
            resolveReload = resolve;
          });
        }
        return Promise.resolve(new Response(JSON.stringify(page)));
      }),
    );

    const { act } = await import('@testing-library/react');
    render(<ImportedImageReview bankId="bank" importId="job" />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const reloadBtn = screen.getByRole('button', { name: 'Tải lại' });
    fireEvent.click(reloadBtn);

    expect(reloadBtn).toHaveTextContent('Đang tải…');
    expect(reloadBtn.querySelector('.reload-icon-spin')).not.toBeNull();

    await act(async () => {
      resolveReload?.(new Response(JSON.stringify(page)));
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });

    expect(reloadBtn).toHaveTextContent('Đã tải lại');
    expect(reloadBtn.querySelector('.reload-icon-spin')).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });

    expect(reloadBtn).toHaveTextContent('Tải lại');
  } finally {
    vi.useRealTimers();
  }
});
