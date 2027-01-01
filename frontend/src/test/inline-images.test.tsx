import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { components } from '../api/types';
import QuestionImages, { attemptImageUrl, ownerImageUrl } from '../components/QuestionImages';
import CleanPreview from '../features/library/CleanPreview';
import {
  buildInlineImageLabels,
  filterNonInlineImages,
  fromDisplayInlineTokens,
  mapDisplayOffsetToCanonical,
  removeInlineImageTokens,
  toDisplayInlineTokens,
} from '../features/library/inlineImages';
import QuestionEditor from '../features/library/QuestionEditor';
import { TextRuns } from '../features/library/TextRuns';

type QuestionDraft = components['schemas']['QuestionDraft'];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('TextRuns renders inline image tokens with clamped scale, KaTeX coexistence, and zoom modal', () => {
  const images = [
    { asset_id: 'math-1', alt: 'Công thức toán học' },
    { asset_id: 'math-2', alt: 'Phân số nhỏ' },
    { asset_id: 'math-3', alt: 'Phân số lớn' },
  ];
  const { container } = render(
    <div>
      <TextRuns
        runs={[
          {
            text: 'Rút gọn A = [[img:math-1]] với [[img:math-2|30]] và [[img:math-3|260]] cùng $x > 1$.',
            bold: false,
            underline: false,
          },
        ]}
        images={images}
        imageUrl={ownerImageUrl}
      />
    </div>,
  );

  expect(container.textContent).not.toContain('[[img:');
  expect(container.textContent).toContain('Rút gọn A =');
  expect(container.textContent).toContain('với');
  expect(container.querySelector('.math-inline .katex')).toBeTruthy();

  const img1 = screen.getByAltText('Công thức toán học');
  const img2 = screen.getByAltText('Phân số nhỏ');
  const img3 = screen.getByAltText('Phân số lớn');
  expect(img1.getAttribute('src')).toBe('/api/v1/images/math-1');
  expect(img1.closest('.inline-question-image')).toHaveStyle('--inline-img-scale: 1');
  expect(img2.closest('.inline-question-image')).toHaveStyle('--inline-img-scale: 0.5');
  expect(img3.closest('.inline-question-image')).toHaveStyle('--inline-img-scale: 2');

  // Clicking inline image opens zoom modal without bubbling to outer clickable wrapper.
  fireEvent.click(screen.getByRole('button', { name: 'Xem lớn: Công thức toán học' }));
  const dialog = screen.getByRole('dialog');
  expect(within(dialog).getByAltText('Công thức toán học')).toHaveClass('question-image-large');
});

test('inline images are not duplicated in QuestionImages while regular illustrations remain below', () => {
  const stemRuns = [
    { text: 'Biểu thức A = [[img:math-stem]] với x > 1.', bold: false, underline: false },
  ];
  const stemImages = [
    { asset_id: 'math-stem', alt: 'Công thức toán học' },
    { asset_id: 'diagram-1', alt: 'Hình minh họa câu 1' },
  ];

  const { container } = render(
    <div>
      <TextRuns runs={stemRuns} images={stemImages} imageUrl={attemptImageUrl('att-1', 'item-1')} />
      <QuestionImages
        images={filterNonInlineImages(stemImages, stemRuns)}
        imageUrl={attemptImageUrl('att-1', 'item-1')}
      />
    </div>,
  );

  expect(screen.getAllByAltText('Công thức toán học')).toHaveLength(1);
  expect(screen.getAllByAltText('Hình minh họa câu 1')).toHaveLength(1);
  expect(container.querySelectorAll('.inline-question-image img')).toHaveLength(1);
  expect(container.querySelectorAll('.question-images img')).toHaveLength(1);
  expect(screen.getByAltText('Công thức toán học').getAttribute('src')).toBe(
    '/api/v1/attempts/att-1/items/item-1/images/math-stem',
  );
});

test('CleanPreview renders inline-only choice without (Trống) and without duplicating images', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        id: 'q1',
        stem: [{ text: 'Rút gọn A = [[img:stem-math]] với x > 1.', bold: false, underline: false }],
        stem_images: [{ asset_id: 'stem-math', alt: 'Công thức toán học' }],
        choices: [
          {
            id: 'c1',
            content: [{ text: '3x + 1', bold: false, underline: false }],
            images: [],
          },
          {
            id: 'c2',
            content: [{ text: '[[img:choice-math|125]]', bold: false, underline: false }],
            images: [{ asset_id: 'choice-math', alt: 'Phân số D' }],
          },
        ],
        issues: [],
      }),
    ),
  );

  const { container } = render(<CleanPreview questionId="q1" />);
  await screen.findByAltText('Phân số D');

  expect(container.textContent).not.toContain('[[img:');
  expect(container.textContent).not.toContain('(Trống)');
  expect(screen.getAllByAltText('Công thức toán học')).toHaveLength(1);
  expect(screen.getAllByAltText('Phân số D')).toHaveLength(1);
  expect(container.querySelectorAll('.question-images')).toHaveLength(0);
  expect(screen.getByAltText('Phân số D').closest('.inline-question-image')).toHaveStyle(
    '--inline-img-scale: 1.25',
  );
});

test('toDisplayInlineTokens and fromDisplayInlineTokens map formula and image labels safely without touching LaTeX or orphan tokens', () => {
  const images = [
    { asset_id: '11111111-1111-1111-1111-111111111111', alt: 'Công thức toán học' },
    { asset_id: '22222222-2222-2222-2222-222222222222', alt: 'Đồ thị hàm số' },
    { asset_id: '33333333-3333-3333-3333-333333333333', alt: '  Công thức toán học  ' },
  ];

  expect(buildInlineImageLabels(images).map((l) => [l.badge, l.token])).toEqual([
    ['img 1', '[[img 1]]'],
    ['img 2', '[[img 2]]'],
    ['img 3', '[[img 3]]'],
  ]);

  const canonical =
    'Cho [[img:11111111-1111-1111-1111-111111111111|140]], hình [[img:22222222-2222-2222-2222-222222222222]], công thức [[img:33333333-3333-3333-3333-333333333333|100]], cũ [[img:orphan-id|120]] với $x^2 + 1$ và $$\\int_0^1 x\\,dx$$.';

  const { displayText, scales } = toDisplayInlineTokens(canonical, images);
  expect(displayText).toBe(
    'Cho [[img 1]], hình [[img 2]], công thức [[img 3]], cũ [[img:orphan-id|120]] với $x^2 + 1$ và $$\\int_0^1 x\\,dx$$.',
  );
  expect(displayText).not.toContain('11111111-1111-1111-1111-111111111111');
  expect(displayText).not.toContain('|140');
  expect(displayText).not.toContain('|100');
  expect(scales).toEqual({
    '11111111-1111-1111-1111-111111111111': 140,
    '22222222-2222-2222-2222-222222222222': 100,
    '33333333-3333-3333-3333-333333333333': 100,
  });

  // Round-trip restores |140 and drops default |100 while keeping LaTeX and orphan token.
  expect(fromDisplayInlineTokens(displayText, images, scales)).toBe(
    'Cho [[img:11111111-1111-1111-1111-111111111111|140]], hình [[img:22222222-2222-2222-2222-222222222222]], công thức [[img:33333333-3333-3333-3333-333333333333]], cũ [[img:orphan-id|120]] với $x^2 + 1$ và $$\\int_0^1 x\\,dx$$.',
  );

  // Case-insensitive manual typing (img plus legacy biểu thức / công thức / ảnh) and unmatched/canonical tokens.
  const typed =
    'Xem [[IMG 1]], [[Biểu thức 1]], [[Công thức 2]], [[ẢNH 1]], cũ [[img:11111111-1111-1111-1111-111111111111|120]], [[img 99]] và [[ảnh 99]]';
  expect(fromDisplayInlineTokens(typed, images, scales)).toBe(
    'Xem [[img:11111111-1111-1111-1111-111111111111|140]], [[img:11111111-1111-1111-1111-111111111111|140]], [[img:33333333-3333-3333-3333-333333333333]], [[img:22222222-2222-2222-2222-222222222222]], cũ [[img:11111111-1111-1111-1111-111111111111|120]], [[img 99]] và [[ảnh 99]]',
  );

  // Cursor mapping after a shortened display token points past the canonical UUID token.
  const shortCanonical = 'A [[img:11111111-1111-1111-1111-111111111111|140]] B';
  const shortDisplay = toDisplayInlineTokens(shortCanonical, images).displayText;
  expect(shortDisplay).toBe('A [[img 1]] B');
  expect(mapDisplayOffsetToCanonical(shortCanonical, images, shortDisplay.indexOf('B'))).toBe(
    shortCanonical.indexOf('B'),
  );
  expect(
    mapDisplayOffsetToCanonical(shortCanonical, images, shortDisplay.indexOf('[[img') + 4),
  ).toBe(shortCanonical.indexOf(' B'));

  // Removal cleans canonical token and both new/legacy display tokens.
  expect(
    removeInlineImageTokens(
      'Tính [[img 1]] với [[IMG 01]] và [[img:11111111-1111-1111-1111-111111111111|140]] x > 1.',
      '11111111-1111-1111-1111-111111111111',
      '[[img 1]]',
    ),
  ).toBe('Tính với và x > 1.');
  expect(
    removeInlineImageTokens(
      'Tính [[biểu thức 1]] với [[img:11111111-1111-1111-1111-111111111111|140]] x > 1.',
      '11111111-1111-1111-1111-111111111111',
      '[[biểu thức 1]]',
    ),
  ).toBe('Tính với x > 1.');
  // Canonical token with colon is not removed when removing display token [[img 1]] for a different asset.
  expect(
    removeInlineImageTokens(
      'Giữ [[img:11111111-1111-1111-1111-111111111111|140]] và [[img:orphan-id|120]], xóa [[img 1]].',
      'other-asset-id',
      '[[img 1]]',
    ),
  ).toBe('Giữ [[img:11111111-1111-1111-1111-111111111111|140]] và [[img:orphan-id|120]], xóa.');
});

test('QuestionEditor hides UUID and scale in textarea, matches ImageEditor badges 1-1, and renders live preview', () => {
  const formulaId = 'aaaaaaaa-bbbb-cccc-dddd-111111111111';
  const diagramId = 'aaaaaaaa-bbbb-cccc-dddd-222222222222';
  const question: QuestionDraft = {
    id: 'q-hide-uuid',
    chapter_id: 'ch-1',
    stem: [
      {
        text: `Tính A = [[img:${formulaId}|140]] với hình [[img:${diagramId}]] và $x > 1$.`,
        bold: false,
        underline: false,
      },
    ],
    stem_images: [
      { asset_id: formulaId, alt: 'Công thức toán học' },
      { asset_id: diagramId, alt: 'Đồ thị hàm số' },
    ],
    choices: [],
    revision: 1,
  };

  render(
    <QuestionEditor
      bankId="bank-1"
      question={question}
      chapters={[{ id: 'ch-1', title: 'Chương 1', order: 0 }]}
      onSaved={vi.fn()}
    />,
  );

  const stemTextarea = screen.getByLabelText('Nội dung câu hỏi') as HTMLTextAreaElement;
  expect(stemTextarea).toHaveValue('Tính A = [[img 1]] với hình [[img 2]] và $x > 1$.');
  expect(screen.queryByText(/Hỗ trợ LaTeX:/)).not.toBeInTheDocument();
  expect(stemTextarea.value).not.toContain(formulaId);
  expect(stemTextarea.value).not.toContain(diagramId);
  expect(stemTextarea.value).not.toContain('[[img:');
  expect(stemTextarea.value).not.toContain('|140');

  const stemGroup = screen.getByRole('group', { name: 'Ảnh câu hỏi' });
  fireEvent.click(within(stemGroup).getByRole('button', { name: 'Chỉnh sửa ảnh câu hỏi' }));
  expect(within(stemGroup).getByText('img 1')).toBeVisible();
  expect(within(stemGroup).getByText('img 2')).toBeVisible();

  const preview = screen.getByRole('region', { name: 'Xem trước câu hỏi' });
  expect(preview.textContent).not.toContain('[[img:');
  expect(preview.textContent).not.toContain('[[img 1]]');
  expect(preview.querySelector('.math-inline .katex')).toBeTruthy();
  expect(
    within(preview).getByAltText('Công thức toán học').closest('.inline-question-image'),
  ).toHaveStyle('--inline-img-scale: 1.4');
  expect(
    within(preview).getByAltText('Đồ thị hàm số').closest('.inline-question-image'),
  ).toHaveStyle('--inline-img-scale: 1');
});

test('QuestionEditor inserts short label at cursor, adjusts scale without exposing |scale, saves canonical PUT payload, and cleans label on remove', async () => {
  const stemId1 = 'stem-uuid-1111';
  const stemId2 = 'stem-uuid-2222';
  const choiceId1 = 'choice-uuid-1111';
  let savedPayload: any;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url, init) => {
      if (init?.method === 'PUT') {
        savedPayload = JSON.parse(String(init.body));
        return Response.json({ ...savedPayload.question, revision: savedPayload.revision + 1 });
      }
      return Response.json({});
    }),
  );

  const question: QuestionDraft = {
    id: 'q-edit',
    chapter_id: 'ch-1',
    stem: [{ text: `Cho [[img:${stemId1}|140]] và B = với x > 1.`, bold: false, underline: false }],
    stem_images: [
      { asset_id: stemId1, alt: 'Công thức toán học' },
      { asset_id: stemId2, alt: 'Hình minh họa' },
    ],
    choices: [
      {
        id: 'choice-d',
        content: [{ text: `[[img:${choiceId1}]]`, bold: false, underline: false }],
        images: [{ asset_id: choiceId1, alt: 'Công thức toán học' }],
        source_refs: [],
      },
    ],
    revision: 1,
  };

  render(
    <QuestionEditor
      bankId="bank-1"
      question={question}
      chapters={[{ id: 'ch-1', title: 'Chương 1', order: 0 }]}
      onSaved={vi.fn()}
    />,
  );

  const stemTextarea = screen.getByLabelText('Nội dung câu hỏi') as HTMLTextAreaElement;
  const expectedBeforeInsert = 'Cho [[img 1]] và B = với x > 1.';
  expect(stemTextarea).toHaveValue(expectedBeforeInsert);

  // Place cursor right after "B = " in display coordinates (after the shortened [[img 1]] token).
  const cursorPos = expectedBeforeInsert.indexOf('với');
  stemTextarea.setSelectionRange(cursorPos, cursorPos);

  const stemGroup = screen.getByRole('group', { name: 'Ảnh câu hỏi' });
  fireEvent.click(within(stemGroup).getByRole('button', { name: 'Chỉnh sửa ảnh câu hỏi' }));
  fireEvent.click(within(stemGroup).getByRole('button', { name: 'Chèn ảnh 2 giữa câu' }));

  expect(stemTextarea).toHaveValue('Cho [[img 1]] và B = [[img 2]] với x > 1.');
  expect(stemTextarea.value).not.toContain('[[img:');
  expect(stemTextarea.value).not.toContain('|140');

  // Adjust scale via preset button "Lớn" (140%) and via slider (80%) without exposing |scale.
  fireEvent.click(within(stemGroup).getByRole('button', { name: 'Lớn (140%) cho ảnh 2' }));
  expect(stemTextarea).toHaveValue('Cho [[img 1]] và B = [[img 2]] với x > 1.');
  expect(within(stemGroup).getAllByText('Kích thước: 140%')).toHaveLength(2);

  const preview = screen.getByRole('region', { name: 'Xem trước câu hỏi' });
  expect(
    within(preview).getByAltText('Hình minh họa').closest('.inline-question-image'),
  ).toHaveStyle('--inline-img-scale: 1.4');

  const slider = within(stemGroup).getByLabelText('Kích thước hiển thị ảnh 2');
  fireEvent.change(slider, { target: { value: '80' } });
  expect(stemTextarea).toHaveValue('Cho [[img 1]] và B = [[img 2]] với x > 1.');
  expect(stemTextarea.value).not.toContain('|80');
  expect(
    within(preview).getByAltText('Hình minh họa').closest('.inline-question-image'),
  ).toHaveStyle('--inline-img-scale: 0.8');

  // Typing still preserves canonical tokens and scales.
  fireEvent.change(stemTextarea, {
    target: { value: 'Cho [[img 1]] và B = [[img 2]] với x > 2.' },
  });

  // Choice displays short label and keeps canonical scale on preset click.
  const choiceInput = screen.getByLabelText('Nội dung lựa chọn 1') as HTMLInputElement;
  expect(choiceInput).toHaveValue('[[img 1]]');
  const choiceGroup = screen.getByRole('group', { name: 'Ảnh lựa chọn 1' });
  fireEvent.click(within(choiceGroup).getByRole('button', { name: 'Chỉnh sửa ảnh lựa chọn 1' }));
  expect(within(choiceGroup).getByText('img 1')).toBeVisible();
  fireEvent.click(within(choiceGroup).getByRole('button', { name: 'Nhỏ (75%) cho ảnh 1' }));
  expect(choiceInput).toHaveValue('[[img 1]]');
  expect(choiceInput.value).not.toContain('|75');

  const choicePreview = screen.getByRole('region', { name: 'Xem trước lựa chọn 1' });
  expect(
    within(choicePreview).getByAltText('Công thức toán học').closest('.inline-question-image'),
  ).toHaveStyle('--inline-img-scale: 0.75');

  // Saving sends canonical [[img:<uuid>|<scale>]] payload to backend.
  fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
  await waitFor(() => expect(savedPayload).toBeDefined());
  expect(savedPayload.question.stem[0].text).toBe(
    `Cho [[img:${stemId1}|140]] và B = [[img:${stemId2}|80]] với x > 2.`,
  );
  expect(savedPayload.question.choices[0].content[0].text).toBe(`[[img:${choiceId1}|75]]`);

  // Removing image cleans its short label and renumbers remaining images consecutively.
  fireEvent.click(within(stemGroup).getByRole('button', { name: 'Gỡ ảnh 1' }));
  expect(stemTextarea).toHaveValue('Cho và B = [[img 1]] với x > 2.');
  expect(stemTextarea.value).not.toContain('[[img 2]]');
  expect(stemTextarea.value).not.toContain(stemId1);

  fireEvent.click(within(choiceGroup).getByRole('button', { name: 'Gỡ ảnh 1' }));
  expect(choiceInput).toHaveValue('');

  fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
  await waitFor(() => expect(savedPayload.revision).toBe(2));
  expect(savedPayload.question.stem[0].text).toBe(`Cho và B = [[img:${stemId2}|80]] với x > 2.`);
  expect(savedPayload.question.choices[0].content).toEqual([]);
});

test('light theme inline math image CSS strips box border/shadow/padding while dark theme keeps white card', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const css = readFileSync(resolve(__dirname, '../styles.css'), 'utf-8');

  const btnRule = css.match(/\.inline-question-image-btn\s*\{([^}]+)\}/);
  expect(btnRule).toBeTruthy();
  expect(btnRule![1]).toContain('padding: 0;');
  expect(btnRule![1]).toContain('background: transparent;');
  expect(btnRule![1]).toContain('border: 1px solid transparent;');
  expect(btnRule![1]).toContain('box-shadow: none;');

  const imgRule = css.match(/\.inline-question-image img\s*\{([^}]+)\}/);
  expect(imgRule).toBeTruthy();
  expect(imgRule![1]).toContain('border: 0;');
  expect(imgRule![1]).toContain('background: transparent;');
  expect(imgRule![1]).toContain('mix-blend-mode: multiply;');

  const darkBtnRule = css.match(/\[data-theme='dark'\] \.inline-question-image-btn[\s\S]*?\{([^}]+)\}/);
  expect(darkBtnRule).toBeTruthy();
  expect(darkBtnRule![1]).toContain('background: #FFFFFF;');

  const darkImgRule = css.match(/\[data-theme='dark'\] \.inline-question-image img[\s\S]*?\{([^}]+)\}/);
  expect(darkImgRule).toBeTruthy();
  expect(darkImgRule![1]).toContain('background: #FFFFFF;');
  expect(darkImgRule![1]).toContain('mix-blend-mode: normal;');
});

test('QuestionEditor hides UUID in explanation, shows reference badges + live preview, and saves canonical tokens', async () => {
  const expFormulaId = 'eeeeeeee-1111-2222-3333-444444444444';
  const sharedDiagramId = 'eeeeeeee-1111-2222-3333-555555555555';
  let savedPayload: any;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url, init) => {
      if (init?.method === 'PUT') {
        savedPayload = JSON.parse(String(init.body));
        return Response.json({ ...savedPayload.question, revision: savedPayload.revision + 1 });
      }
      return Response.json({});
    }),
  );

  const question: QuestionDraft = {
    id: 'q-exp-inline',
    chapter_id: 'ch-1',
    stem: [{ text: 'Tìm giá trị của $x$.', bold: false, underline: false }],
    stem_images: [{ asset_id: sharedDiagramId, alt: 'Đồ thị hàm số' }],
    choices: [],
    explanation: [
      {
        text: `Ta có [[img:${expFormulaId}|125]] và xem [[img:${sharedDiagramId}]] với $x > 0$.`,
        bold: false,
        underline: false,
      },
    ],
    revision: 1,
  };

  render(
    <QuestionEditor
      bankId="bank-1"
      question={question}
      chapters={[{ id: 'ch-1', title: 'Chương 1', order: 0 }]}
      onSaved={vi.fn()}
    />,
  );

  const explanationTextarea = screen.getByLabelText('Lời giải') as HTMLTextAreaElement;
  expect(explanationTextarea).toHaveValue(
    'Ta có [[img 1]] và xem [[img 2]] với $x > 0$.',
  );
  expect(explanationTextarea.value).not.toContain(expFormulaId);
  expect(explanationTextarea.value).not.toContain(sharedDiagramId);
  expect(explanationTextarea.value).not.toContain('[[img:');
  expect(explanationTextarea.value).not.toContain('|125');

  const legend = screen.getByRole('group', { name: 'Đối chiếu ảnh trong lời giải' });
  expect(within(legend).getByText('img 1')).toBeVisible();
  expect(within(legend).getByText('img 2')).toBeVisible();

  const preview = screen.getByRole('region', { name: 'Xem trước lời giải' });
  expect(preview.textContent).not.toContain('[[img:');
  expect(preview.textContent).not.toContain('[[img 1]]');
  expect(preview.querySelector('.math-inline .katex')).toBeTruthy();
  expect(
    within(preview).getByAltText('Công thức toán học').closest('.inline-question-image'),
  ).toHaveStyle('--inline-img-scale: 1.25');
  expect(
    within(preview).getByAltText('Đồ thị hàm số').closest('.inline-question-image'),
  ).toHaveStyle('--inline-img-scale: 1');

  // Editing text preserves canonical tokens and scale on PUT.
  fireEvent.change(explanationTextarea, {
    target: { value: 'Ta có [[img 1]] và xem [[img 2]] với $x > 2$.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
  await waitFor(() => expect(savedPayload).toBeDefined());
  expect(savedPayload.question.explanation[0].text).toBe(
    `Ta có [[img:${expFormulaId}|125]] và xem [[img:${sharedDiagramId}]] với $x > 2$.`,
  );
});

test('QuestionEditor supports uploading, resizing (50%-200% + presets), and removing explanation images without mutating stem_images or choices', async () => {
  const expFormulaId = 'eeeeeeee-1111-2222-3333-444444444444';
  const sharedDiagramId = 'eeeeeeee-1111-2222-3333-555555555555';
  const uploadedExpId = 'eeeeeeee-1111-2222-3333-666666666666';
  let savedPayload: any;

  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' && url.includes('/api/v1/banks/bank-1/images')) {
      return Response.json(
        { id: uploadedExpId, media_type: 'image/png', width: 80, height: 32, size_bytes: 512 },
        { status: 201 },
      );
    }
    if (init?.method === 'PUT') {
      savedPayload = JSON.parse(String(init.body));
      return Response.json({ ...savedPayload.question, revision: savedPayload.revision + 1 });
    }
    return Response.json({});
  });
  vi.stubGlobal('fetch', fetcher);

  const question: QuestionDraft = {
    id: 'q-exp-controls',
    chapter_id: 'ch-1',
    stem: [{ text: 'Tìm giá trị của $x$.', bold: false, underline: false }],
    stem_images: [{ asset_id: sharedDiagramId, alt: 'Đồ thị hàm số' }],
    choices: [
      { id: 'c1', content: [{ text: 'A', bold: false, underline: false }], images: [], source_refs: [] },
    ],
    explanation: [
      {
        text: `Ta có [[img:${expFormulaId}|125]] và xem [[img:${sharedDiagramId}]].`,
        bold: false,
        underline: false,
      },
    ],
    revision: 1,
  };

  render(
    <QuestionEditor
      bankId="bank-1"
      question={question}
      chapters={[{ id: 'ch-1', title: 'Chương 1', order: 0 }]}
      onSaved={vi.fn()}
    />,
  );

  const explanationTextarea = screen.getByLabelText('Lời giải') as HTMLTextAreaElement;
  const expGroup = screen.getByRole('group', { name: 'Ảnh lời giải' });

  // Open Ảnh lời giải and resize existing PDF-cropped formula via preset "Lớn" (140%) & slider (85%).
  fireEvent.click(within(expGroup).getByRole('button', { name: 'Chỉnh sửa ảnh lời giải' }));
  expect(within(expGroup).getByText('img 1')).toBeVisible();
  expect(within(expGroup).getByText('img 2')).toBeVisible();

  fireEvent.click(within(expGroup).getByRole('button', { name: 'Lớn (140%) cho ảnh 1' }));
  expect(explanationTextarea).toHaveValue('Ta có [[img 1]] và xem [[img 2]].');
  const preview = screen.getByRole('region', { name: 'Xem trước lời giải' });
  expect(
    within(preview).getByAltText('Công thức toán học').closest('.inline-question-image'),
  ).toHaveStyle('--inline-img-scale: 1.4');

  const slider = within(expGroup).getByLabelText('Kích thước hiển thị ảnh 1');
  fireEvent.change(slider, { target: { value: '85' } });
  expect(
    within(preview).getByAltText('Công thức toán học').closest('.inline-question-image'),
  ).toHaveStyle('--inline-img-scale: 0.85');

  // Upload a new image directly into Lời giải: inserts inline token at end without touching stem_images/choices.
  const fileInput = within(expGroup).getByLabelText('Thêm ảnh');
  fireEvent.change(fileInput, {
    target: { files: [new File(['png'], 'solution.png', { type: 'image/png' })] },
  });
  await within(expGroup).findByText('Đã tải ảnh');
  expect(explanationTextarea).toHaveValue('Ta có [[img 1]] và xem [[img 2]]. [[img 3]]');
  expect(explanationTextarea.value).not.toContain(uploadedExpId);

  // Resize newly uploaded explanation image with "Nhỏ" (75%) preset.
  fireEvent.click(within(expGroup).getByRole('button', { name: 'Nhỏ (75%) cho ảnh 3' }));
  const uploadedPreviewImg = preview.querySelector(
    `[data-inline-image-id="${uploadedExpId}"]`,
  ) as HTMLElement;
  expect(uploadedPreviewImg).toHaveStyle('--inline-img-scale: 0.75');

  // Save verifies canonical [[img:<id>|<scale>]] in explanation and untouched stem_images/choices.
  fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
  await waitFor(() => expect(savedPayload).toBeDefined());
  expect(savedPayload.question.explanation[0].text).toBe(
    `Ta có [[img:${expFormulaId}|85]] và xem [[img:${sharedDiagramId}]]. [[img:${uploadedExpId}|75]]`,
  );
  expect(savedPayload.question.stem_images).toEqual([
    { asset_id: sharedDiagramId, alt: 'Đồ thị hàm số' },
  ]);
  expect(savedPayload.question.choices[0].images).toEqual([]);

  // Remove the first PDF formula image from Lời giải and save again.
  fireEvent.click(within(expGroup).getByRole('button', { name: 'Gỡ ảnh 1' }));
  expect(explanationTextarea).toHaveValue('Ta có và xem [[img 1]]. [[img 2]]');
  expect(preview.querySelector(`[data-inline-image-id="${expFormulaId}"]`)).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
  await waitFor(() => expect(savedPayload.revision).toBe(2));
  expect(savedPayload.question.explanation[0].text).toBe(
    `Ta có và xem [[img:${sharedDiagramId}]]. [[img:${uploadedExpId}|75]]`,
  );
  expect(savedPayload.question.stem_images).toEqual([
    { asset_id: sharedDiagramId, alt: 'Đồ thị hàm số' },
  ]);
});
