import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { TextRuns } from '../features/library/TextRuns';
afterEach(cleanup);
test.each(['#000000', '#404028', '#333333'])('inherits dark neutral %s', (color) => {
  const { container } = render(<TextRuns runs={[{ text: 'Text', color, bold: true, underline: true }]} />);
  const span = container.querySelector('span')!;
  expect(span.style.color).toBe('');
  expect(span.style.fontWeight).toBe('600');
  expect(span.style.textDecoration).toBe('underline');
  expect(span.textContent).toBe('Text');
});
test.each(['#DC2626', '#414141', '#402727'])('preserves non-neutral or brighter %s', (color) => {
  const { container } = render(<TextRuns runs={[{ text: 'Text', color, bold: false, underline: false }]} />);
  expect(container.querySelector('span')!.style.color).not.toBe('');
});
test('ignores white highlight and keeps colored highlight', () => {
  const { container } = render(<TextRuns runs={[{ text: 'White', bold: false, underline: false, highlight: '#FFFFFF' }, { text: 'Yellow', bold: false, underline: false, highlight: '#FFFF00' }]} />);
  const spans = container.querySelectorAll('span');
  expect(spans[0].style.backgroundColor).toBe('');
  expect(spans[1].style.backgroundColor).not.toBe('');
});

test('sets contrasting text color automatically on light and dark highlights', () => {
  const { container } = render(
    <TextRuns
      runs={[
        { text: 'LightHex', bold: false, underline: false, highlight: '#FFFF00' },
        { text: 'LightShortHex', bold: false, underline: false, highlight: '#ff0' },
        { text: 'LightNamed', bold: false, underline: false, highlight: 'yellow' },
        { text: 'DarkHex', bold: false, underline: false, highlight: '#1e293b' },
        { text: 'ExplicitColor', bold: false, underline: false, highlight: '#FFFF00', color: '#DC2626' },
      ]}
    />,
  );
  const spans = container.querySelectorAll('span');
  expect(spans[0].style.color).toBe('rgb(15, 23, 42)');
  expect(spans[0].style.borderRadius).toBe('3px');
  expect(spans[0].style.padding).toBe('0px 3px');
  expect(spans[1].style.color).toBe('rgb(15, 23, 42)');
  expect(spans[2].style.color).toBe('rgb(15, 23, 42)');
  expect(spans[3].style.color).toBe('rgb(248, 250, 252)');
  expect(spans[4].style.color).toBe('rgb(220, 38, 38)');
});

test('renders italic, bold + italic, and does not coalesce italic with normal runs', () => {
  const { container } = render(
    <TextRuns
      runs={[
        { text: 'Normal ', bold: false, underline: false },
        { text: 'Italic', bold: false, underline: false, italic: true },
        { text: ' BoldItalic', bold: true, underline: false, italic: true },
        { text: ' End', bold: false, underline: false, italic: false },
      ]}
    />,
  );
  const spans = container.querySelectorAll('span');
  expect(spans).toHaveLength(4);
  expect(spans[0].textContent).toBe('Normal ');
  expect(spans[0].style.fontStyle).toBe('');
  expect(spans[1].textContent).toBe('Italic');
  expect(spans[1].style.fontStyle).toBe('italic');
  expect(spans[1].style.fontWeight).toBe('');
  expect(spans[2].textContent).toBe(' BoldItalic');
  expect(spans[2].style.fontWeight).toBe('600');
  expect(spans[2].style.fontStyle).toBe('italic');
  expect(spans[3].textContent).toBe(' End');
  expect(spans[3].style.fontStyle).toBe('');
});

test('renders markdown table with surrounding text, alignments, and escaped pipes', () => {
  const md = [
    'Cho bảng số liệu sau:',
    '| Năm | Giá trị | Ghi chú |',
    '| :--- | :---: | ---: |',
    '| 2020 | 10 | A \\| B |',
    '| 2021 | 20 | C |',
    'Tính tổng giá trị.',
  ].join('\n');
  const { container } = render(<TextRuns runs={[{ text: md, bold: false, underline: false }]} />);

  const wrap = container.querySelector('.q-table-wrap');
  expect(wrap).not.toBeNull();
  const table = wrap!.querySelector('table.q-table');
  expect(table).not.toBeNull();

  const headers = Array.from(table!.querySelectorAll<HTMLTableCellElement>('thead th'));
  expect(headers.map((th) => th.textContent)).toEqual(['Năm', 'Giá trị', 'Ghi chú']);
  expect(headers[0].style.textAlign).toBe('left');
  expect(headers[1].style.textAlign).toBe('center');
  expect(headers[2].style.textAlign).toBe('right');

  const bodyRows = Array.from(table!.querySelectorAll('tbody tr'));
  expect(bodyRows).toHaveLength(2);
  expect(Array.from(bodyRows[0].querySelectorAll('td')).map((td) => td.textContent)).toEqual([
    '2020',
    '10',
    'A | B',
  ]);
  expect(Array.from(bodyRows[1].querySelectorAll('td')).map((td) => td.textContent)).toEqual([
    '2021',
    '20',
    'C',
  ]);

  expect(container.textContent).toContain('Cho bảng số liệu sau:');
  expect(container.textContent).toContain('Tính tổng giá trị.');
});

test('preserves inline formatting, math, and inline images inside markdown table cells', () => {
  const assetId = 'asset-1';
  const { container } = render(
    <TextRuns
      runs={[
        { text: '| ', bold: false, underline: false },
        { text: 'Năm', bold: true, underline: false },
        { text: ' | ', bold: false, underline: false },
        { text: 'Biểu thức', bold: false, italic: true, underline: true, color: '#DC2626' },
        { text: ' | Ảnh |\n| --- | --- | --- |\n| ', bold: false, underline: false },
        { text: '2025', bold: false, underline: false, highlight: '#FFFF00' },
        { text: ' | $x^2 + 1$ | [[img:asset-1]] |', bold: false, underline: false },
      ]}
      images={[
        {
          asset_id: assetId,
          width: 120,
          height: 80,
          mime_type: 'image/png',
          alt: 'Sơ đồ',
        } as Parameters<typeof TextRuns>[0]['images'] extends Array<infer T> | null | undefined
          ? T
          : never,
      ]}
      imageUrl={(id) => `/img/${id}.png`}
    />,
  );

  const ths = container.querySelectorAll('thead th');
  expect(ths).toHaveLength(3);
  const boldSpan = ths[0].querySelector('span')!;
  expect(boldSpan.textContent).toBe('Năm');
  expect(boldSpan.style.fontWeight).toBe('600');

  const styledSpan = ths[1].querySelector('span')!;
  expect(styledSpan.textContent).toBe('Biểu thức');
  expect(styledSpan.style.fontStyle).toBe('italic');
  expect(styledSpan.style.textDecoration).toBe('underline');
  expect(styledSpan.style.color).not.toBe('');

  const tds = container.querySelectorAll('tbody td');
  expect(tds).toHaveLength(3);
  const highlightSpan = tds[0].querySelector('span')!;
  expect(highlightSpan.textContent).toBe('2025');
  expect(highlightSpan.style.backgroundColor).not.toBe('');
  expect(tds[1].querySelector('.math-inline .katex')).not.toBeNull();
  const img = tds[2].querySelector('img');
  expect(img).not.toBeNull();
  expect(img!.getAttribute('src')).toBe('/img/asset-1.png');
});

test('does not turn ordinary pipe text into a table', () => {
  const { container } = render(
    <TextRuns runs={[{ text: 'Tính giá trị của |x| = 5', bold: false, underline: false }]} />,
  );
  expect(container.querySelector('table')).toBeNull();
  expect(container.textContent).toBe('Tính giá trị của |x| = 5');
});
