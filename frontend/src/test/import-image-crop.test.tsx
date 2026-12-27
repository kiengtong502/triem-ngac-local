import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, expect, test, vi } from 'vitest';
import ImportedImageReview from '../features/imports/ImportedImageReview';
import JobStatus from '../features/imports/JobStatus';
import PdfRegionPicker from '../features/imports/PdfRegionPicker';
import ReviewWorkspace from '../features/library/ReviewWorkspace';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
test('manual crop bounds and network retry preserve coordinates and request id', async () => {
  const requests: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
    requests.push(JSON.parse(init.body));
    throw new TypeError('offline');
  }));
  render(<PdfRegionPicker importId="job" documentId="doc" pages={[{ page: 1, width: 400, height: 500 }]} disabled={false} onCreated={vi.fn()} />);
  fireEvent.click(screen.getByText('Chọn vùng hình trên PDF'));
  const button = screen.getByRole('button', { name: 'Đưa vùng hình vào khay' });
  expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Phải (pt)'), { target: { value: '401' } });
  fireEvent.change(screen.getByLabelText('Dưới (pt)'), { target: { value: '100' } });
  expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Phải (pt)'), { target: { value: '100' } });
  fireEvent.click(button);
  await screen.findByRole('alert');
  expect(screen.getByLabelText('Phải (pt)')).toHaveValue(100);
  fireEvent.click(button);
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(requests[0]).toEqual(requests[1]);
  expect(requests[0].bbox).toEqual([0, 0, 100, 100]);
  expect(screen.getByRole('img')).toHaveAttribute('src', '/api/v1/sources/doc/pages/1.png');
});

test('PdfRegionPicker updates selection box live during pointerMove and releases pointer capture', () => {
  const { container } = render(
    <PdfRegionPicker
      importId="job"
      documentId="doc"
      pages={[{ page: 1, width: 400, height: 500 }]}
      disabled={false}
      onCreated={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByText('Chọn vùng hình trên PDF'));
  const stage = container.querySelector('.pdf-region-page') as HTMLDivElement;
  expect(stage).toBeTruthy();

  vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 400,
    height: 500,
    right: 400,
    bottom: 500,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  const setCapture = vi.fn();
  const hasCapture = vi.fn(() => true);
  const releaseCapture = vi.fn();
  Object.defineProperty(stage, 'setPointerCapture', { value: setCapture, configurable: true });
  Object.defineProperty(stage, 'hasPointerCapture', { value: hasCapture, configurable: true });
  Object.defineProperty(stage, 'releasePointerCapture', { value: releaseCapture, configurable: true });

  fireEvent.pointerDown(stage, { clientX: 40, clientY: 50, pointerId: 7 });
  expect(setCapture).toHaveBeenCalledWith(7);
  expect(container.querySelector('.pdf-region-selection')).toBeNull();

  // Live preview while dragging before pointerUp
  fireEvent.pointerMove(stage, { clientX: 200, clientY: 250, pointerId: 7 });
  const selection = container.querySelector('.pdf-region-selection') as HTMLDivElement;
  expect(selection).toBeTruthy();
  expect(selection.style.left).toBe('10%');
  expect(selection.style.top).toBe('10%');
  expect(selection.style.width).toBe('40%');
  expect(selection.style.height).toBe('40%');
  expect(screen.getByLabelText('Trái (pt)')).toHaveValue(40);
  expect(screen.getByLabelText('Trên (pt)')).toHaveValue(50);
  expect(screen.getByLabelText('Phải (pt)')).toHaveValue(200);
  expect(screen.getByLabelText('Dưới (pt)')).toHaveValue(250);

  // Release clamps out-of-bounds pointer and releases capture
  fireEvent.pointerUp(stage, { clientX: 480, clientY: 600, pointerId: 7 });
  expect(screen.getByLabelText('Phải (pt)')).toHaveValue(400);
  expect(screen.getByLabelText('Dưới (pt)')).toHaveValue(500);
  expect(hasCapture).toHaveBeenCalledWith(7);
  expect(releaseCapture).toHaveBeenCalledWith(7);

  // Moving after pointerUp should not change bbox
  fireEvent.pointerMove(stage, { clientX: 100, clientY: 100, pointerId: 7 });
  expect(screen.getByLabelText('Phải (pt)')).toHaveValue(400);
  expect(screen.getByLabelText('Dưới (pt)')).toHaveValue(500);
});

test('complex math discovery warning displays Vietnamese text without raw code/UUID and opens PdfRegionPicker at target page', async () => {
  const docId = '55555555-5555-5555-5555-555555555555';
  const importId = '66666666-6666-6666-6666-666666666666';
  const bankId = '11111111-1111-1111-1111-111111111111';
  const cropPosts: any[] = [];

  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith(`/api/v1/imports/${importId}/image-crops`) && init?.method === 'POST') {
      cropPosts.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ id: 'cand-1', state: 'pending' }), { status: 200 });
    }
    if (url.includes('/questions')) {
      return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200 });
    }
    return new Response(
      JSON.stringify({
        items: [],
        total: 0,
        counts: {},
        bank_revision: 1,
        document_id: docId,
        source_kind: 'pdf',
        discovery: {
          state: 'complete',
          pages: [
            { page: 1, width: 600, height: 800 },
            { page: 2, width: 600, height: 800 },
          ],
          issues: [
            {
              code: 'pdf_complex_math_suspected',
              message: 'Nghi có công thức toán học khó đọc từ PDF — hãy kiểm tra hoặc cắt vùng ảnh.',
              locator: { page: 2, bbox: [34, 60, 210, 120], block_ids: ['p2-b3'] },
            },
          ],
        },
      }),
      { status: 200 },
    );
  }));

  render(<ImportedImageReview bankId={bankId} importId={importId} />);

  expect(
    await screen.findByText('Nghi có công thức toán học khó đọc từ PDF — hãy kiểm tra hoặc cắt vùng ảnh.'),
  ).toBeVisible();
  expect(screen.getByText('Trang 2')).toBeVisible();
  expect(document.body.textContent).not.toContain('pdf_complex_math_suspected');
  expect(document.body.textContent).not.toContain(docId);
  expect(document.body.textContent).not.toContain(importId);
  expect(document.body.textContent).not.toContain('p2-b3');

  fireEvent.click(screen.getByRole('button', { name: 'Mở cắt vùng ảnh trang 2' }));

  expect(screen.getByRole('img', { name: 'Trang PDF 2 để chọn vùng hình' })).toHaveAttribute(
    'src',
    `/api/v1/sources/${docId}/pages/2.png`,
  );
  expect(screen.getByLabelText('Trái (pt)')).toHaveValue(34);
  expect(screen.getByLabelText('Trên (pt)')).toHaveValue(60);
  expect(screen.getByLabelText('Phải (pt)')).toHaveValue(210);
  expect(screen.getByLabelText('Dưới (pt)')).toHaveValue(120);

  fireEvent.click(screen.getByRole('button', { name: 'Đưa vùng hình vào khay' }));
  await waitFor(() => expect(cropPosts).toHaveLength(1));
  expect(cropPosts[0].page).toBe(2);
  expect(cropPosts[0].bbox).toEqual([34, 60, 210, 120]);
  expect(typeof cropPosts[0].request_id).toBe('string');
});

test('ReviewWorkspace shows Vietnamese math warning on question and opens PdfRegionPicker at right page without breaking editor', async () => {
  const bankId = '11111111-1111-1111-1111-111111111111';
  const chapterId = '22222222-2222-2222-2222-222222222221';
  const questionId = '33333333-3333-3333-3333-333333333333';
  const choiceA = '44444444-4444-4444-4444-444444444441';
  const choiceB = '44444444-4444-4444-4444-444444444442';
  const docId = '55555555-5555-5555-5555-555555555555';
  const importId = '66666666-6666-6666-6666-666666666666';
  const cropPosts: any[] = [];

  const question = {
    id: questionId,
    chapter_id: chapterId,
    source_number: '1',
    stem: [{ text: 'Tính biểu thức $x^2 + 1$', bold: false, underline: false }],
    choices: [
      { id: choiceA, content: [{ text: '1', bold: false, underline: false }], source_refs: [] },
      { id: choiceB, content: [{ text: '2', bold: false, underline: false }], source_refs: [] },
    ],
    choice_format_decisions: {},
    correct_choice_id: choiceA,
    explanation: [],
    source_refs: [{ document_id: docId, block_ids: ['p2-b1'], page: 2, bbox: [40, 80, 200, 120] }],
    answer_evidence: [],
    issues: [
      {
        code: 'pdf_complex_math_suspected',
        message: 'Nghi có công thức toán học khó đọc từ PDF — hãy kiểm tra hoặc cắt vùng ảnh.',
        question_id: questionId,
        source_refs: [{ document_id: docId, block_ids: ['p2-b1'], page: 2, bbox: [40, 80, 200, 120] }],
      },
    ],
    revision: 1,
  };

  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith(`/api/v1/imports/${importId}/image-crops`) && init?.method === 'POST') {
      cropPosts.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ id: 'cand-1', state: 'pending' }), { status: 200 });
    }
    if (url.endsWith(`/api/v1/banks/${bankId}`)) {
      return new Response(
        JSON.stringify({
          id: bankId,
          title: 'Đề Toán PDF',
          revision: 1,
          question_count: 1,
          issue_count: 1,
          created_at: '2026-12-20T00:00:00Z',
          chapters: [{ id: chapterId, title: 'Chương 1', order: 1 }],
          sources: [
            {
              id: docId,
              filename: 'de-toan.pdf',
              role: 'questions',
              kind: 'pdf',
              sha256: 'abc',
              size_bytes: 2048,
              page_count: 2,
              image_discovery: { state: 'complete', issues: [] },
            },
          ],
        }),
        { status: 200 },
      );
    }
    if (url.endsWith(`/api/v1/banks/${bankId}/imports`)) {
      return new Response(
        JSON.stringify([
          {
            id: importId,
            bank_id: bankId,
            role: 'questions',
            filename: 'de-toan.pdf',
            state: 'succeeded',
            processed_units: 2,
            total_units: 2,
            imported_count: 1,
            answer_entry_count: 0,
            issue_count: 1,
            error_code: null,
            image_counts: {},
            image_discovery: {
              state: 'complete',
              issues: [
                {
                  code: 'pdf_complex_math_suspected',
                  message: 'Nghi có công thức toán học khó đọc từ PDF — hãy kiểm tra hoặc cắt vùng ảnh.',
                  locator: { page: 2, bbox: [40, 80, 200, 120], block_ids: ['p2-b1'] },
                },
              ],
            },
          },
        ]),
        { status: 200 },
      );
    }
    if (url.includes(`/api/v1/imports/${importId}/images`)) {
      return new Response(
        JSON.stringify({
          items: [],
          total: 0,
          counts: {},
          bank_revision: 1,
          document_id: docId,
          source_kind: 'pdf',
          discovery: {
            state: 'complete',
            pages: [
              { page: 1, width: 600, height: 800 },
              { page: 2, width: 600, height: 800 },
            ],
            issues: [
              {
                code: 'pdf_complex_math_suspected',
                message: 'Nghi có công thức toán học khó đọc từ PDF — hãy kiểm tra hoặc cắt vùng ảnh.',
                locator: { page: 2, bbox: [40, 80, 200, 120], block_ids: ['p2-b1'] },
              },
            ],
          },
        }),
        { status: 200 },
      );
    }
    if (url.includes(`/api/v1/banks/${bankId}/questions`)) {
      return new Response(JSON.stringify({ items: [question], total: 1 }), { status: 200 });
    }
    if (url.endsWith(`/api/v1/questions/${questionId}/preview`)) {
      return new Response(
        JSON.stringify({
          id: questionId,
          stem: question.stem,
          choices: question.choices,
          issues: [],
        }),
        { status: 200 },
      );
    }
    if (url.endsWith(`/api/v1/questions/${questionId}/position`)) {
      return new Response(JSON.stringify({ index: 0, total: 1, previous_id: null, next_id: null }), {
        status: 200,
      });
    }
    return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200 });
  }));

  render(
    <MemoryRouter initialEntries={[`/banks/${bankId}`]}>
      <Routes>
        <Route path="/banks/:bankId" element={<ReviewWorkspace />} />
      </Routes>
    </MemoryRouter>,
  );

  expect(await screen.findByText('Nghi có công thức toán khó đọc')).toBeVisible();
  expect(document.body.textContent).not.toContain('pdf_complex_math_suspected');
  expect(document.body.textContent).not.toContain(questionId);
  expect(document.body.textContent).not.toContain(docId);

  fireEvent.click(screen.getByRole('button', { name: 'Sửa Câu 1' }));
  const drawer = await screen.findByRole('dialog');
  expect(
    within(drawer).getByText(/Nghi có công thức toán học khó đọc từ PDF/),
  ).toBeVisible();
  expect(within(drawer).getByLabelText('Nội dung câu hỏi')).toBeVisible();

  fireEvent.click(within(drawer).getByRole('button', { name: 'Mở cắt vùng ảnh trang 2' }));
  const pageImg = await within(drawer).findByRole('img', { name: 'Trang PDF 2 để chọn vùng hình' });
  expect(pageImg).toHaveAttribute('src', `/api/v1/sources/${docId}/pages/2.png`);

  fireEvent.click(within(drawer).getByRole('button', { name: 'Đưa vùng hình vào khay' }));
  await waitFor(() => expect(cropPosts).toHaveLength(1));
  expect(cropPosts[0].page).toBe(2);
  expect(cropPosts[0].bbox).toEqual([40, 80, 200, 120]);
});

test('JobStatus displays Vietnamese complex math hint and image tray button for PDF with zero auto images', async () => {
  const bankId = '11111111-1111-1111-1111-111111111111';
  const jobId = '77777777-7777-7777-7777-777777777777';

  vi.stubGlobal('fetch', vi.fn(async () =>
    new Response(
      JSON.stringify({
        id: jobId,
        bank_id: bankId,
        role: 'questions',
        filename: 'de-toan.pdf',
        state: 'succeeded',
        processed_units: 2,
        total_units: 2,
        imported_count: 5,
        answer_entry_count: 0,
        issue_count: 1,
        error_code: null,
        image_counts: {},
        image_discovery: {
          state: 'complete',
          pages: [{ page: 1, width: 600, height: 800 }],
          issues: [
            {
              code: 'pdf_complex_math_suspected',
              message: 'Nghi có công thức toán học khó đọc từ PDF — hãy kiểm tra hoặc cắt vùng ảnh.',
              locator: { page: 1, bbox: [30, 50, 180, 90], block_ids: ['p1-b1'] },
            },
          ],
        },
      }),
      { status: 200 },
    ),
  ));

  render(
    <MemoryRouter initialEntries={[`/imports/${jobId}`]}>
      <Routes>
        <Route path="/imports/:jobId" element={<JobStatus />} />
      </Routes>
    </MemoryRouter>,
  );

  expect(
    await screen.findByText(/Nghi có công thức toán học khó đọc từ PDF — mở mục Ảnh từ tài liệu/),
  ).toBeVisible();
  expect(screen.getByRole('button', { name: /Ảnh từ tài liệu/ })).toBeVisible();
  expect(document.body.textContent).not.toContain('pdf_complex_math_suspected');
  expect(document.body.textContent).not.toContain(jobId);
});

test('PdfRegionPicker preserves manual page and bbox when pages array reference changes with same target nonce', () => {
  const initialPages = [
    { page: 1, width: 600, height: 800 },
    { page: 2, width: 600, height: 800 },
  ];
  const target = { page: 2, bbox: [30, 50, 180, 90] as [number, number, number, number], nonce: 101 };

  const { rerender } = render(
    <PdfRegionPicker
      importId="job"
      documentId="doc"
      pages={initialPages}
      disabled={false}
      target={target}
      onCreated={vi.fn()}
    />,
  );

  expect(screen.getByRole('button', { name: 'Trang PDF 2' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  expect(screen.getByLabelText('Trái (pt)')).toHaveValue(30);

  fireEvent.click(screen.getByRole('button', { name: 'Trang PDF 1' }));
  fireEvent.change(screen.getByLabelText('Trái (pt)'), { target: { value: '12' } });
  fireEvent.change(screen.getByLabelText('Trên (pt)'), { target: { value: '24' } });
  fireEvent.change(screen.getByLabelText('Phải (pt)'), { target: { value: '120' } });
  fireEvent.change(screen.getByLabelText('Dưới (pt)'), { target: { value: '140' } });

  rerender(
    <PdfRegionPicker
      importId="job"
      documentId="doc"
      pages={[
        { page: 1, width: 600, height: 800 },
        { page: 2, width: 600, height: 800 },
      ]}
      disabled={false}
      target={{ page: 2, bbox: [30, 50, 180, 90], nonce: 101 }}
      onCreated={vi.fn()}
    />,
  );

  expect(screen.getByRole('button', { name: 'Trang PDF 1' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  expect(screen.getByRole('img', { name: 'Trang PDF 1 để chọn vùng hình' })).toHaveAttribute(
    'src',
    '/api/v1/sources/doc/pages/1.png',
  );
  expect(screen.getByLabelText('Trái (pt)')).toHaveValue(12);
  expect(screen.getByLabelText('Trên (pt)')).toHaveValue(24);
  expect(screen.getByLabelText('Phải (pt)')).toHaveValue(120);
  expect(screen.getByLabelText('Dưới (pt)')).toHaveValue(140);
});

test('PdfRegionPicker zoom controls scale page and keep pointer selection accurate', () => {
  const { container } = render(
    <PdfRegionPicker
      importId="job"
      documentId="doc"
      pages={[{ page: 1, width: 400, height: 500 }]}
      disabled={false}
      onCreated={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByText('Chọn vùng hình trên PDF'));

  const zoomOut = screen.getByRole('button', { name: 'Thu nhỏ trang PDF' });
  const zoomIn = screen.getByRole('button', { name: 'Phóng to trang PDF' });
  const reset = screen.getByRole('button', { name: 'Vừa khung' });
  const toolbar = container.querySelector('.pdf-region-toolbar') as HTMLDivElement;
  const zoomGroup = screen.getByRole('group', { name: 'Thu phóng trang PDF' });
  const stage = container.querySelector('.pdf-region-page') as HTMLDivElement;

  expect(Array.from(zoomGroup.children).map((el) => el.textContent?.trim())).toEqual(['+', '100%', '−']);
  expect(Array.from(toolbar.children).map((el) => el.className)).toEqual([
    'pdf-region-zoom',
    'muted tabular pdf-region-page-single',
    'btn btn-sm pdf-region-fit',
  ]);
  expect(zoomOut).toBeDisabled();
  expect(reset).toBeDisabled();
  expect(screen.getByText('100%')).toBeInTheDocument();

  // Zoom in to 150%
  fireEvent.click(zoomIn);
  fireEvent.click(zoomIn);
  expect(screen.getByText('150%')).toBeInTheDocument();
  expect(zoomOut).toBeEnabled();
  expect(reset).toBeEnabled();
  expect(stage.style.width).toBe('150%');
  expect(stage.style.maxWidth).toBe('none');

  // Pointer selection at 150% (600x750 rendered rect for 400x500pt page)
  vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 600,
    height: 750,
    right: 600,
    bottom: 750,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  fireEvent.pointerDown(stage, { clientX: 60, clientY: 75, pointerId: 1 });
  fireEvent.pointerMove(stage, { clientX: 300, clientY: 375, pointerId: 1 });
  fireEvent.pointerUp(stage, { clientX: 300, clientY: 375, pointerId: 1 });

  expect(screen.getByLabelText('Trái (pt)')).toHaveValue(40);
  expect(screen.getByLabelText('Trên (pt)')).toHaveValue(50);
  expect(screen.getByLabelText('Phải (pt)')).toHaveValue(200);
  expect(screen.getByLabelText('Dưới (pt)')).toHaveValue(250);

  // Reset zoom back to 100%
  fireEvent.click(reset);
  expect(screen.getByText('100%')).toBeInTheDocument();
  expect(zoomOut).toBeDisabled();
  expect(reset).toBeDisabled();
});

test('PdfRegionPicker right-click drag pans viewport without modifying bbox and prevents context menu', () => {
  const { container } = render(
    <PdfRegionPicker
      importId="job"
      documentId="doc"
      pages={[{ page: 1, width: 400, height: 500 }]}
      disabled={false}
      onCreated={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByText('Chọn vùng hình trên PDF'));

  const viewport = container.querySelector('.pdf-region-viewport') as HTMLDivElement;
  const stage = container.querySelector('.pdf-region-page') as HTMLDivElement;
  viewport.scrollLeft = 50;
  viewport.scrollTop = 60;

  vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 400,
    height: 500,
    right: 400,
    bottom: 500,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  const setCapture = vi.fn();
  const hasCapture = vi.fn(() => true);
  const releaseCapture = vi.fn();
  Object.defineProperty(stage, 'setPointerCapture', { value: setCapture, configurable: true });
  Object.defineProperty(stage, 'hasPointerCapture', { value: hasCapture, configurable: true });
  Object.defineProperty(stage, 'releasePointerCapture', { value: releaseCapture, configurable: true });

  // Establish an initial bbox with left-click
  fireEvent.change(screen.getByLabelText('Trái (pt)'), { target: { value: '20' } });
  fireEvent.change(screen.getByLabelText('Trên (pt)'), { target: { value: '30' } });
  fireEvent.change(screen.getByLabelText('Phải (pt)'), { target: { value: '120' } });
  fireEvent.change(screen.getByLabelText('Dưới (pt)'), { target: { value: '130' } });

  // Right-click context menu must be prevented
  const contextMenuNotPrevented = fireEvent.contextMenu(stage);
  expect(contextMenuNotPrevented).toBe(false);

  // Right-click drag pans viewport and toggles is-panning
  fireEvent.pointerDown(stage, { pointerType: 'mouse', button: 2, clientX: 200, clientY: 220, pointerId: 10 });
  expect(stage).toHaveClass('is-panning');
  expect(setCapture).toHaveBeenCalledWith(10);

  fireEvent.pointerMove(stage, { pointerType: 'mouse', button: 2, clientX: 160, clientY: 190, pointerId: 10 });
  expect(viewport.scrollLeft).toBe(90);
  expect(viewport.scrollTop).toBe(90);

  // bbox stays unchanged
  expect(screen.getByLabelText('Trái (pt)')).toHaveValue(20);
  expect(screen.getByLabelText('Trên (pt)')).toHaveValue(30);
  expect(screen.getByLabelText('Phải (pt)')).toHaveValue(120);
  expect(screen.getByLabelText('Dưới (pt)')).toHaveValue(130);

  fireEvent.pointerUp(stage, { pointerType: 'mouse', button: 2, clientX: 160, clientY: 190, pointerId: 10 });
  expect(stage).not.toHaveClass('is-panning');
  expect(releaseCapture).toHaveBeenCalledWith(10);

  // Moving after pointerUp does not keep panning
  fireEvent.pointerMove(stage, { pointerType: 'mouse', button: 2, clientX: 100, clientY: 100, pointerId: 10 });
  expect(viewport.scrollLeft).toBe(90);
  expect(viewport.scrollTop).toBe(90);
});

test('PdfRegionPicker two-finger touch cancels selection, pinches to zoom, pans viewport, and avoids stray box on lift', () => {
  const { container } = render(
    <PdfRegionPicker
      importId="job"
      documentId="doc"
      pages={[{ page: 1, width: 400, height: 500 }]}
      disabled={false}
      onCreated={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByText('Chọn vùng hình trên PDF'));

  const viewport = container.querySelector('.pdf-region-viewport') as HTMLDivElement;
  const stage = container.querySelector('.pdf-region-page') as HTMLDivElement;
  viewport.scrollLeft = 40;
  viewport.scrollTop = 50;

  vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 400,
    height: 500,
    right: 400,
    bottom: 500,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });

  // Start with a valid bbox
  fireEvent.change(screen.getByLabelText('Trái (pt)'), { target: { value: '10' } });
  fireEvent.change(screen.getByLabelText('Trên (pt)'), { target: { value: '20' } });
  fireEvent.change(screen.getByLabelText('Phải (pt)'), { target: { value: '100' } });
  fireEvent.change(screen.getByLabelText('Dưới (pt)'), { target: { value: '120' } });

  // First finger touches down and begins selecting
  fireEvent.pointerDown(stage, { pointerType: 'touch', clientX: 100, clientY: 100, pointerId: 1 });
  fireEvent.pointerMove(stage, { pointerType: 'touch', clientX: 150, clientY: 150, pointerId: 1 });
  expect(screen.getByLabelText('Trái (pt)')).toHaveValue(100);
  expect(screen.getByLabelText('Phải (pt)')).toHaveValue(150);

  // Second finger touches down (distance = 100, midpoint = (200, 150)) -> cancels selection & restores bbox
  fireEvent.pointerDown(stage, { pointerType: 'touch', clientX: 250, clientY: 150, pointerId: 2 });
  expect(stage).toHaveClass('is-panning');
  expect(screen.getByLabelText('Trái (pt)')).toHaveValue(10);
  expect(screen.getByLabelText('Trên (pt)')).toHaveValue(20);
  expect(screen.getByLabelText('Phải (pt)')).toHaveValue(100);
  expect(screen.getByLabelText('Dưới (pt)')).toHaveValue(120);

  // Spread fingers to 150px distance (1.5x zoom -> 150%) and shift midpoint by (-20, -10)
  // Finger 1: (150, 150) -> (105, 140), Finger 2: (250, 150) -> (255, 140)
  // New midpoint: (180, 140), delta = (-20, -10) -> scrollLeft = 60, scrollTop = 60
  fireEvent.pointerMove(stage, { pointerType: 'touch', clientX: 105, clientY: 140, pointerId: 1 });
  fireEvent.pointerMove(stage, { pointerType: 'touch', clientX: 255, clientY: 140, pointerId: 2 });

  expect(screen.getByText('150%')).toBeInTheDocument();
  expect(stage.style.width).toBe('150%');
  expect(viewport.scrollLeft).toBe(60);
  expect(viewport.scrollTop).toBe(60);

  // Lift one finger -> exits panning, moving remaining finger must NOT draw a stray bbox
  fireEvent.pointerUp(stage, { pointerType: 'touch', clientX: 255, clientY: 140, pointerId: 2 });
  expect(stage).not.toHaveClass('is-panning');
  fireEvent.pointerMove(stage, { pointerType: 'touch', clientX: 300, clientY: 300, pointerId: 1 });
  expect(screen.getByLabelText('Trái (pt)')).toHaveValue(10);
  expect(screen.getByLabelText('Trên (pt)')).toHaveValue(20);
  expect(screen.getByLabelText('Phải (pt)')).toHaveValue(100);
  expect(screen.getByLabelText('Dưới (pt)')).toHaveValue(120);

  // Lift final finger
  fireEvent.pointerUp(stage, { pointerType: 'touch', clientX: 300, clientY: 300, pointerId: 1 });
});

test('ReviewWorkspace "Đã kiểm tra" button removes pdf_complex_math_suspected via PUT and hides warning banner', async () => {
  const bankId = '11111111-1111-1111-1111-111111111111';
  const chapterId = '22222222-2222-2222-2222-222222222221';
  const questionId = '33333333-3333-3333-3333-333333333333';
  const choiceA = '44444444-4444-4444-4444-444444444441';
  const choiceB = '44444444-4444-4444-4444-444444444442';
  const docId = '55555555-5555-5555-5555-555555555555';
  const putPayloads: any[] = [];
  let issueCount = 1;

  const question = {
    id: questionId,
    chapter_id: chapterId,
    source_number: '1',
    stem: [{ text: 'Tính tích phân', bold: false, underline: false }],
    choices: [
      { id: choiceA, content: [{ text: '1', bold: false, underline: false }], source_refs: [] },
      { id: choiceB, content: [{ text: '2', bold: false, underline: false }], source_refs: [] },
    ],
    choice_format_decisions: {},
    correct_choice_id: choiceA,
    explanation: [],
    source_refs: [{ document_id: docId, block_ids: ['p2-b1'], page: 2, bbox: [40, 80, 200, 120] }],
    answer_evidence: [],
    issues: [
      {
        code: 'pdf_complex_math_suspected',
        message: 'Nghi có công thức toán học khó đọc từ PDF — hãy kiểm tra hoặc cắt vùng ảnh.',
        question_id: questionId,
        source_refs: [{ document_id: docId, block_ids: ['p2-b1'], page: 2, bbox: [40, 80, 200, 120] }],
      },
    ],
    revision: 1,
  };

  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith(`/api/v1/questions/${questionId}`) && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body));
      putPayloads.push(body);
      issueCount = body.question.issues.length;
      return new Response(
        JSON.stringify({ ...body.question, revision: body.revision + 1 }),
        { status: 200 },
      );
    }
    if (url.endsWith(`/api/v1/banks/${bankId}`)) {
      return new Response(
        JSON.stringify({
          id: bankId,
          title: 'Đề Toán PDF',
          revision: 1,
          question_count: 1,
          issue_count: issueCount,
          created_at: '2026-12-20T00:00:00Z',
          chapters: [{ id: chapterId, title: 'Chương 1', order: 1 }],
          sources: [],
        }),
        { status: 200 },
      );
    }
    if (url.endsWith(`/api/v1/banks/${bankId}/imports`)) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (url.includes(`/api/v1/banks/${bankId}/questions`)) {
      return new Response(JSON.stringify({ items: [question], total: 1 }), { status: 200 });
    }
    if (url.endsWith(`/api/v1/questions/${questionId}/preview`)) {
      return new Response(
        JSON.stringify({ id: questionId, stem: question.stem, choices: question.choices, issues: [] }),
        { status: 200 },
      );
    }
    if (url.endsWith(`/api/v1/questions/${questionId}/position`)) {
      return new Response(
        JSON.stringify({ index: 0, total: 1, previous_id: null, next_id: null }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200 });
  }));

  render(
    <MemoryRouter initialEntries={[`/banks/${bankId}`]}>
      <Routes>
        <Route path="/banks/:bankId" element={<ReviewWorkspace />} />
      </Routes>
    </MemoryRouter>,
  );

  fireEvent.click(await screen.findByRole('button', { name: 'Sửa Câu 1' }));
  const drawer = await screen.findByRole('dialog');
  expect(
    within(drawer).getByText(/Nghi có công thức toán học khó đọc từ PDF/),
  ).toBeVisible();

  fireEvent.click(within(drawer).getByRole('button', { name: 'Đã kiểm tra' }));

  await waitFor(() => expect(putPayloads).toHaveLength(1));
  expect(putPayloads[0].revision).toBe(1);
  expect(putPayloads[0].question.issues).toEqual([]);

  await waitFor(() =>
    expect(
      within(drawer).queryByText(/Nghi có công thức toán học khó đọc từ PDF/),
    ).not.toBeInTheDocument(),
  );
  expect(document.body.textContent).not.toContain('pdf_complex_math_suspected');
});

test('ImportedImageReview shows Vietnamese hint for auto-attached math_expression suggestions without raw codes', async () => {
  const bankId = '11111111-1111-1111-1111-111111111111';
  const importId = '66666666-6666-6666-6666-666666666666';
  const docId = '55555555-5555-5555-5555-555555555555';
  const q1 = '33333333-3333-3333-3333-333333333331';
  const choiceA = '44444444-4444-4444-4444-444444444441';
  const asset1 = '77777777-7777-7777-7777-777777777771';
  const asset2 = '77777777-7777-7777-7777-777777777772';

  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/questions')) {
      return new Response(JSON.stringify({
        items: [{ id: q1, source_number: '1', revision: 2, stem: [], choices: [{ id: choiceA, content: [] }] }],
        total: 1,
      }), { status: 200 });
    }
    return new Response(JSON.stringify({
      items: [
        {
          id: 'cand-stem',
          source_key: 'p1:math:0',
          source_order: 0,
          document_id: docId,
          asset_id: asset1,
          locator: { page: 1, part: 'math_expression', alt_hint: 'Công thức toán học' },
          suggestions: [{ source_key: 'p1:math:0', targets: [{ question_id: q1, choice_id: null }], reason: 'math_expression_stem' }],
          state: 'applied',
          revision: 1,
          error_code: null,
          applied_targets: [{ question_id: q1, choice_id: null }],
        },
        {
          id: 'cand-choice',
          source_key: 'p1:math:1',
          source_order: 1,
          document_id: docId,
          asset_id: asset2,
          locator: { page: 1, part: 'math_expression', alt_hint: 'Công thức toán học' },
          suggestions: [{ source_key: 'p1:math:1', targets: [{ question_id: q1, choice_id: choiceA }], reason: 'math_expression_choice' }],
          state: 'applied',
          revision: 1,
          error_code: null,
          applied_targets: [{ question_id: q1, choice_id: choiceA }],
        },
      ],
      total: 2,
      counts: { applied: 2 },
      discovery: { state: 'complete', pages: [{ page: 1, width: 600, height: 800 }], issues: [] },
      bank_revision: 2,
      document_id: docId,
      source_kind: 'pdf',
    }), { status: 200 });
  }));

  render(<ImportedImageReview bankId={bankId} importId={importId} />);
  expect(await screen.findByText(/Câu 1 → Đề bài \(công thức trong đề bài\)/)).toBeVisible();
  expect(screen.getByText(/Câu 1 → Lựa chọn A \(công thức trong lựa chọn\)/)).toBeVisible();
  expect(document.body.textContent).not.toContain('math_expression_stem');
  expect(document.body.textContent).not.toContain('math_expression_choice');
  expect(document.body.textContent).not.toContain(q1);
  expect(document.body.textContent).not.toContain(docId);
});

test('QuestionImages marks math formula images with compact class', async () => {
  const { default: QuestionImages, ownerImageUrl } = await import('../components/QuestionImages');
  const { container } = render(
    <QuestionImages
      images={[
        { asset_id: 'a1', alt: 'Công thức toán học' },
        { asset_id: 'a2', alt: 'Hình minh họa câu 1' },
      ]}
      imageUrl={ownerImageUrl}
    />,
  );
  const items = container.querySelectorAll('.question-image');
  expect(items).toHaveLength(2);
  expect(items[0]).toHaveClass('question-image-math');
  expect(items[1]).not.toHaveClass('question-image-math');
});
