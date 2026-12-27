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
