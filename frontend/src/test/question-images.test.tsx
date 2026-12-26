import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import QuestionEditor from '../features/library/QuestionEditor';
import QuestionImages, { attemptImageUrl, hasDisplayCaption } from '../components/QuestionImages';
import type { components } from '../api/types';

const q: components['schemas']['QuestionDraft'] = {
  id: 'question', chapter_id: 'chapter', stem: [{ text: 'Original stem', bold: false, underline: false }],
  choices: [{ id: 'choice', content: [{ text: 'Original choice', bold: false, underline: false }] }], revision: 2,
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function setup() {
  const saved = vi.fn();
  render(<QuestionEditor bankId="bank" question={q} chapters={[{ id: 'chapter', title: 'Chapter', order: 0 }]} onSaved={saved} />);
  return saved;
}

test('upload FormData only, edit alt and text, reorder/remove refs; 409 retains complete draft', async () => {
  let number = 0;
  let put: any;
  const fetcher = vi.fn(async (_url, init) => {
    if (init?.method === 'PUT') {
      put = JSON.parse(init.body);
      return new Response(JSON.stringify({ code: 'stale_revision', message: 'Revision conflict' }), { status: 409 });
    }
    return new Response(JSON.stringify({ id: `asset-${++number}`, width: 20, height: 10, media_type: 'image/png', size_bytes: 80 }), { status: 201 });
  });
  vi.stubGlobal('fetch', fetcher);
  setup();
  fireEvent.change(screen.getByLabelText('Nội dung câu hỏi'), { target: { value: 'Unsaved stem' } });
  const group = screen.getByRole('group', { name: 'Ảnh câu hỏi' });
  const input = within(group).getByLabelText('Thêm ảnh');
  fireEvent.change(input, { target: { files: [new File(['png'], 'private-answer.png', { type: 'image/png' })] } });
  await screen.findByText('Đã tải ảnh');
  expect(fetcher.mock.calls[0][1].body).toBeInstanceOf(FormData);
  expect(fetcher.mock.calls).toHaveLength(1);
  expect(screen.getByLabelText('Nội dung câu hỏi')).toHaveValue('Unsaved stem');
  fireEvent.change(within(group).getByLabelText('Mô tả ảnh 1'), { target: { value: 'First diagram' } });
  fireEvent.change(input, { target: { files: [new File(['png'], 'second.png')] } });
  await waitFor(() => expect(within(group).getAllByRole('textbox')).toHaveLength(2));
  fireEvent.change(within(group).getByLabelText('Mô tả ảnh 2'), { target: { value: 'Second diagram' } });
  fireEvent.click(within(group).getByRole('button', { name: 'Đưa ảnh 2 lên' }));
  expect(within(group).getByLabelText('Mô tả ảnh 1')).toHaveValue('Second diagram');
  fireEvent.change(screen.getByLabelText('Nội dung lựa chọn 1'), { target: { value: 'Unsaved choice' } });
  fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
  await screen.findByText('Revision conflict');
  expect(put.question.stem_images.map((r: any) => r.asset_id)).toEqual(['asset-2', 'asset-1']);
  expect(put.question.choices[0].content[0].text).toBe('Unsaved choice');
  expect(put.revision).toBe(2);
  expect(JSON.stringify(put)).not.toContain('base64');
  expect(within(group).getByLabelText('Mô tả ảnh 1')).toHaveValue('Second diagram');
  fireEvent.click(within(group).getByRole('button', { name: 'Gỡ ảnh 1' }));
  expect(within(group).getByLabelText('Mô tả ảnh 1')).toHaveValue('First diagram');
});

test('upload error retries without saving unrelated text; blank alt saves default; network retains refs', async () => {
  let failed = true;
  let putBody: any;
  const fetcher = vi.fn(async (_url, init) => {
    if (init?.method === 'PUT') {
      putBody = JSON.parse(init.body);
      throw new TypeError('offline');
    }
    if (failed) { failed = false; throw new TypeError('offline'); }
    return new Response(JSON.stringify({ id: 'asset', width: 20, height: 10, media_type: 'image/png', size_bytes: 80 }), { status: 201 });
  });
  vi.stubGlobal('fetch', fetcher);
  setup();
  const group = screen.getByRole('group', { name: 'Ảnh lựa chọn 1' });
  fireEvent.change(within(group).getByLabelText('Thêm ảnh'), { target: { files: [new File(['png'], 'a.png')] } });
  await within(group).findByRole('alert');
  fireEvent.click(within(group).getByRole('button', { name: 'Thử tải lại' }));
  await within(group).findByText('Đã tải ảnh');
  fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
  await waitFor(() => expect(fetcher.mock.calls).toHaveLength(3));
  expect(putBody.question.choices[0].images[0].alt).toBe('Hình lựa chọn A');
  fireEvent.change(within(group).getByLabelText('Mô tả ảnh 1'), { target: { value: 'Choice diagram' } });
  fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
  await screen.findAllByText(/Không thể kết nối/);
  expect(within(group).getByLabelText('Mô tả ảnh 1')).toHaveValue('Choice diagram');
});

test('failed image stays visible with retry and never changes selected choice or falls back to owner URL', () => {
  render(<><input type="radio" aria-label="Choice" defaultChecked />
    <QuestionImages images={[{ asset_id: 'asset', alt: 'Diagram' }]} imageUrl={attemptImageUrl('attempt', 'item')} /></>);
  const image = screen.getByAltText('Diagram');
  expect(image.getAttribute('src')).toBe('/api/v1/attempts/attempt/items/item/images/asset');
  fireEvent.error(image);
  expect(screen.getByRole('alert')).toHaveTextContent('Không tải được ảnh: Diagram');
  fireEvent.click(screen.getByRole('button', { name: 'Thử tải ảnh lại' }));
  expect(screen.getByAltText('Diagram').getAttribute('src')).toBe('/api/v1/attempts/attempt/items/item/images/asset?retry=1');
  expect(screen.getByRole('radio')).toBeChecked();
});

test('empty image editors use labelled picker buttons; existing images collapse without dirtying', () => {
  const dirty = vi.fn();
  render(<QuestionEditor bankId="bank" question={{ ...q, stem_images: [{ asset_id: 'asset', alt: 'Diagram' }] }}
    chapters={[{ id: 'chapter', title: 'Chapter', order: 0 }]} onSaved={vi.fn()} onDirtyChange={dirty} />);
  const stem = screen.getByRole('group', { name: 'Ảnh câu hỏi' });
  expect(within(stem).queryByLabelText('Mô tả ảnh 1')).not.toBeInTheDocument();
  expect(within(stem).getByText('1 ảnh')).toBeVisible();
  const edit = within(stem).getByRole('button', { name: 'Chỉnh sửa ảnh câu hỏi' });
  const controls = edit.getAttribute('aria-controls');
  expect(edit).toHaveTextContent('Chỉnh sửa ảnh');
  fireEvent.click(edit);
  expect(within(stem).getByRole('button', { name: 'Thu gọn ảnh câu hỏi' })).toHaveTextContent('Thu gọn ảnh');
  expect(edit).toHaveAttribute('aria-expanded', 'true');
  expect(edit).toHaveAttribute('aria-controls', controls);
  expect(within(stem).getByLabelText('Mô tả ảnh 1')).toBeVisible();
  fireEvent.click(edit);
  expect(within(stem).getByRole('button', { name: 'Chỉnh sửa ảnh câu hỏi' })).toHaveTextContent('Chỉnh sửa ảnh');
  expect(edit).toHaveAttribute('aria-expanded', 'false');
  expect(dirty).toHaveBeenLastCalledWith(false);
  expect(screen.getByRole('button', { name: 'Thêm ảnh lựa chọn 1' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Thêm ảnh lựa chọn 1' })).not.toHaveTextContent('Thêm ảnh');
  expect(screen.queryByText(/PNG, JPEG/)).not.toBeInTheDocument();
});

test('invalid alt (>500 chars) opens and focuses, cannot collapse; question navigation ignores late upload', async () => {
  let resolve!: (value: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(r => { resolve = r; })));
  const props = { bankId: 'bank', chapters: [{ id: 'chapter', title: 'Chapter', order: 0 }], onSaved: vi.fn() };
  const view = render(<QuestionEditor {...props} question={{ ...q, stem_images: [{ asset_id: 'asset', alt: 'a'.repeat(501) }] }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
  await waitFor(() => expect(screen.getByLabelText('Mô tả ảnh 1')).toHaveFocus());
  expect(screen.getByRole('button', { name: 'Thu gọn ảnh câu hỏi' })).toBeDisabled();
  fireEvent.change(within(screen.getByRole('group', { name: 'Ảnh câu hỏi' })).getByLabelText('Thêm ảnh'), { target: { files: [new File(['png'], 'a.png')] } });
  view.rerender(<QuestionEditor {...props} question={{ ...q, id: 'other' }} />);
  resolve(new Response(JSON.stringify({ id: 'late' }), { status: 201 }));
  await waitFor(() => expect(screen.queryByText('Đã tải ảnh')).not.toBeInTheDocument());
  expect(screen.queryByLabelText('Mô tả ảnh 1')).not.toBeInTheDocument();
});

test('blank alt saves successfully with hidden default alt for stem and choices', async () => {
  let putBody: any;
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
    putBody = JSON.parse(init.body);
    return Response.json({ ...putBody.question, revision: 3 }, { status: 200 });
  }));
  const saved = vi.fn();
  render(
    <QuestionEditor
      bankId="bank"
      question={{
        ...q,
        stem_images: [{ asset_id: 'stem-asset', alt: '   ' }],
        choices: [
          { id: 'c1', content: [{ text: 'A', bold: false, underline: false }], images: [{ asset_id: 'c1-asset', alt: '' }] },
          { id: 'c2', content: [{ text: 'B', bold: false, underline: false }], images: [{ asset_id: 'c2-asset', alt: ' ' }] },
        ],
      }}
      chapters={[{ id: 'chapter', title: 'Chapter', order: 0 }]}
      onSaved={saved}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(putBody.question.stem_images[0].alt).toBe('Hình minh họa');
  expect(putBody.question.choices[0].images[0].alt).toBe('Hình lựa chọn A');
  expect(putBody.question.choices[1].images[0].alt).toBe('Hình lựa chọn B');
});

test('pending upload keeps expanded state and collapse label synchronized and disabled', async () => {
  let resolve!: (value: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(r => { resolve = r; })));
  render(<QuestionEditor bankId="bank" question={{ ...q, stem_images: [{ asset_id: 'asset', alt: 'Saved diagram' }] }}
    chapters={[{ id: 'chapter', title: 'Chapter', order: 0 }]} onSaved={vi.fn()} />);
  const stem = screen.getByRole('group', { name: 'Ảnh câu hỏi' });
  fireEvent.change(within(stem).getByLabelText('Thêm ảnh'), { target: { files: [new File(['png'], 'a.png')] } });
  const collapse = within(stem).getByRole('button', { name: 'Thu gọn ảnh câu hỏi' });
  expect(collapse).toBeDisabled();
  expect(collapse).toHaveAttribute('aria-expanded', 'true');
  resolve(Response.json({ id: 'new' }, { status: 201 }));
  await waitFor(() => expect(within(stem).getByText('Đã tải ảnh')).toBeVisible());
  expect(within(stem).getByLabelText('Mô tả ảnh 2')).toBeVisible();
  expect(collapse).toBeEnabled();
});

test('two image uploads keep save disabled until both complete', async () => {
  const resolvers: ((value: Response) => void)[] = [];
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(r => { resolvers.push(r); })));
  setup();
  for (const title of ['Ảnh câu hỏi', 'Ảnh lựa chọn 1']) {
    fireEvent.change(within(screen.getByRole('group', { name: title })).getByLabelText('Thêm ảnh'),
      { target: { files: [new File(['png'], 'a.png')] } });
  }
  resolvers[0](new Response(JSON.stringify({ id: 'first' }), { status: 201 }));
  await screen.findByText('Đã tải ảnh');
  expect(screen.getByRole('button', { name: 'Lưu nháp' })).toBeDisabled();
  resolvers[1](new Response(JSON.stringify({ id: 'second' }), { status: 201 }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Lưu nháp' })).toBeEnabled());
});

test('removing a choice during upload clears its pending state and ignores late response', async () => {
  let resolve!: (value: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(r => { resolve = r; })));
  setup();
  fireEvent.change(within(screen.getByRole('group', { name: 'Ảnh lựa chọn 1' })).getByLabelText('Thêm ảnh'),
    { target: { files: [new File(['png'], 'a.png')] } });
  expect(screen.getByRole('button', { name: 'Lưu nháp' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Xóa lựa chọn 1' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Lưu nháp' })).toBeEnabled());
  resolve(Response.json({ id: 'late' }, { status: 201 }));
  await waitFor(() => expect(screen.queryByText('Đã tải ảnh')).not.toBeInTheDocument());
});

test('QuestionImages shows figcaption for specific captions and hides it for generic defaults and math', () => {
  expect(hasDisplayCaption('Hình 1')).toBe(true);
  expect(hasDisplayCaption('Hình 2')).toBe(true);
  expect(hasDisplayCaption('Đồ thị hàm số y = x^2')).toBe(true);
  expect(hasDisplayCaption('')).toBe(false);
  expect(hasDisplayCaption('   ')).toBe(false);
  expect(hasDisplayCaption('Hình minh họa')).toBe(false);
  expect(hasDisplayCaption('Hình minh họa câu 1')).toBe(false);
  expect(hasDisplayCaption('Hình lựa chọn A')).toBe(false);
  expect(hasDisplayCaption('Công thức toán học')).toBe(false);

  const { container } = render(
    <QuestionImages
      images={[
        { asset_id: 'a1', alt: 'Hình 1' },
        { asset_id: 'a2', alt: 'Hình 2' },
        { asset_id: 'a3', alt: 'Hình minh họa câu 1' },
        { asset_id: 'a4', alt: 'Hình lựa chọn A' },
        { asset_id: 'a5', alt: 'Công thức toán học' },
      ]}
      imageUrl={attemptImageUrl('attempt', 'item')}
    />,
  );

  const captions = Array.from(container.querySelectorAll('figcaption.question-image-caption')).map((el) => el.textContent);
  expect(captions).toEqual(['Hình 1', 'Hình 2']);
  expect(container.querySelectorAll('figure.question-image')).toHaveLength(2);
  expect(container.querySelectorAll('div.question-image')).toHaveLength(3);
});
