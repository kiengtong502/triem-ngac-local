import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, expect, test, vi } from 'vitest';
import type { components } from '../api/types';
import ReviewWorkspace from '../features/library/ReviewWorkspace';

type Question = components['schemas']['QuestionDraft'];
const ref = { asset_id: 'image-asset', alt: 'Sơ đồ được giữ nguyên' };
const run = (text: string) => ({ text, bold: false, underline: false });
function question(id = 'text', number = '1'): Question {
  return { id, chapter_id: 'chapter', source_number: number, stem: [run(`Câu chữ ${number}`)],
    choices: [{ id: `${id}-a`, content: [run('One')] }, { id: `${id}-b`, content: [run('Two')] }],
    correct_choice_id: `${id}-a`, revision: 2 };
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function setup(originals: Question[], direct?: Question) {
  const requests: any[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/restructure') && init?.method === 'POST') {
      requests.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ revision: 4, question_ids: [] }));
    }
    if (url.endsWith('/banks/bank')) return new Response(JSON.stringify({ id: 'bank', title: 'Kho', revision: 3,
      question_count: originals.length, issue_count: 0, chapters: [{ id: 'chapter', title: 'Chương', order: 0 }], sources: [] }));
    if (url.includes('/banks/bank/questions')) return new Response(JSON.stringify({ items: originals, total: originals.length }));
    if (direct && url.endsWith(`/questions/${direct.id}`)) return new Response(JSON.stringify(direct));
    const q = [...originals, ...(direct ? [direct] : [])].find(q => url.includes(`/questions/${q.id}/preview`));
    if (q) return new Response(JSON.stringify({ id: q.id, stem: q.stem, stem_images: q.stem_images, choices: q.choices, issues: [] }));
    return new Response(JSON.stringify({ items: [], total: 0 }));
  });
  vi.stubGlobal('fetch', fetcher);
  render(<MemoryRouter initialEntries={[`/banks/bank${direct ? `?questionId=${direct.id}` : ''}`]}>
    <Routes><Route path="/banks/:bankId" element={<ReviewWorkspace />} /></Routes>
  </MemoryRouter>);
  return requests;
}

for (const kind of ['stem', 'choice', 'image-only choice'] as const) {
  test(`image ${kind} question remains editable and restructure button is absent`, async () => {
    const q = question();
    if (kind === 'stem') { q.stem = []; q.stem_images = [ref]; }
    else { q.choices[0].images = [ref]; if (kind === 'image-only choice') q.choices[0].content = []; }
    const before = structuredClone(q);
    const requests = setup([q]);
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa Câu 1' }));
    const stem = await screen.findByLabelText('Nội dung câu hỏi');
    fireEvent.change(stem, { target: { value: 'Bản nháp chưa lưu' } });
    expect(screen.queryByRole('button', { name: 'Gộp / tách câu hỏi' })).not.toBeInTheDocument();
    expect(requests).toHaveLength(0);
    expect(q).toEqual(before);
    expect(screen.getByLabelText('Nội dung câu hỏi')).toHaveValue('Bản nháp chưa lưu');
    const group = screen.getByRole('group', { name: kind === 'stem' ? 'Ảnh câu hỏi' : 'Ảnh lựa chọn 1' });
    fireEvent.click(within(group).getByRole('button', { name: /Chỉnh sửa ảnh/ }));
    expect(within(group).getByLabelText('Mô tả ảnh 1')).toHaveValue(ref.alt);
    expect(within(group).getByAltText(ref.alt)).toHaveAttribute('src', `/api/v1/images/${ref.asset_id}`);
    if (kind === 'image-only choice') expect(screen.getByLabelText('Nội dung lựa chọn 1')).toHaveValue('');
    const editor = screen.getByRole('region', { name: 'Trình biên tập câu hỏi' });
    expect(within(editor).getByRole('heading', { level: 3, name: 'Chỉnh sửa Câu 1' })).toBeInTheDocument();
    expect(screen.getByText('Chưa lưu')).toBeInTheDocument();
    expect(screen.queryByText('Phiên bản 2')).not.toBeInTheDocument();
  });
}

test('secondary menu does not expose restructure action when bank has mixed text and image questions', async () => {
  const text = question(), image = question('image', '2');
  image.choices[0].images = [ref]; image.choices[0].content = [];
  const before = structuredClone(image);
  const requests = setup([text, image]);
  const moreBtn = await screen.findByRole('button', { name: /^Thêm$/ });
  expect(screen.queryByRole('button', { name: 'Gộp / tách câu hỏi' })).not.toBeInTheDocument();
  fireEvent.click(moreBtn);
  expect(screen.queryByRole('menuitem', { name: 'Gộp / tách câu hỏi' })).not.toBeInTheDocument();
  expect(requests).toHaveLength(0);
  expect(image).toEqual(before);
});

test('deep-linked image original outside the current question page loads without restructure action', async () => {
  const direct = question('direct', '51'); direct.stem_images = [ref];
  const requests = setup([question()], direct);
  await waitFor(() => expect(screen.getByLabelText('Nội dung câu hỏi')).toHaveValue('Câu chữ 51'));
  expect(screen.queryByRole('button', { name: 'Gộp / tách câu hỏi' })).not.toBeInTheDocument();
  expect(requests).toHaveLength(0);
});
