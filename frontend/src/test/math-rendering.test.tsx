import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { parseMathSegments } from '../features/library/mathParser';
import { plainTextToRuns, runsToPlainText, TextRuns } from '../features/library/TextRuns';

afterEach(cleanup);

describe('parseMathSegments', () => {
  test('splits inline and display math with mixed text', () => {
    const segments = parseMathSegments('Tính $\\frac{a}{b}$ và $$\\int_0^1 x^2\\,dx$$ xong.');
    expect(segments).toEqual([
      { type: 'text', value: 'Tính ' },
      { type: 'math', value: '\\frac{a}{b}', displayMode: false },
      { type: 'text', value: ' và ' },
      { type: 'math', value: '\\int_0^1 x^2\\,dx', displayMode: true },
      { type: 'text', value: ' xong.' },
    ]);
  });

  test('supports \\(...\\) inline and multiline \\[...\\] display math', () => {
    const segments = parseMathSegments(
      'Cho \\(\\sum_{i=1}^n i\\) và \\[\n\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}\n\\]',
    );
    expect(segments).toEqual([
      { type: 'text', value: 'Cho ' },
      { type: 'math', value: '\\sum_{i=1}^n i', displayMode: false },
      { type: 'text', value: ' và ' },
      { type: 'math', value: '\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}', displayMode: true },
    ]);
  });

  test('does not mistake escaped dollars or currency values for math', () => {
    expect(parseMathSegments('Giá \\$100')).toEqual([{ type: 'text', value: 'Giá $100' }]);
    expect(parseMathSegments('Giá $100')).toEqual([{ type: 'text', value: 'Giá $100' }]);
    expect(parseMathSegments('$5 và $10')).toEqual([{ type: 'text', value: '$5 và $10' }]);
    expect(parseMathSegments('$5-$10')).toEqual([{ type: 'text', value: '$5-$10' }]);
    expect(parseMathSegments('$ x $ và $x $')).toEqual([{ type: 'text', value: '$ x $ và $x $' }]);
    expect(parseMathSegments('Giá $5 và $10, biết $x=1$.')).toEqual([
      { type: 'text', value: 'Giá $5 và $10, biết ' },
      { type: 'math', value: 'x=1', displayMode: false },
      { type: 'text', value: '.' },
    ]);
  });

  test('keeps unclosed delimiters as plain text without throwing', () => {
    expect(parseMathSegments('Chưa đóng $\\frac{a}{b')).toEqual([
      { type: 'text', value: 'Chưa đóng $\\frac{a}{b' },
    ]);
    expect(parseMathSegments('Chưa đóng $$\\int_0^1 x')).toEqual([
      { type: 'text', value: 'Chưa đóng $$\\int_0^1 x' },
    ]);
    expect(parseMathSegments('Chưa đóng \\[x^2')).toEqual([
      { type: 'text', value: 'Chưa đóng \\[x^2' },
    ]);
    expect(parseMathSegments('Chưa đóng \\(x^2')).toEqual([
      { type: 'text', value: 'Chưa đóng \\(x^2' },
    ]);
  });
});

describe('TextRuns KaTeX rendering', () => {
  test('renders fractions, integrals, sums, roots, and matrices via KaTeX', () => {
    const { container } = render(
      <TextRuns
        runs={[
          {
            text:
              'Inline $\\frac{a}{b} + \\sqrt{x}$ và $$\\int_0^1 \\sum_{i=1}^n \\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix} dx$$',
            bold: false,
            underline: false,
          },
        ]}
      />,
    );

    const inlineMath = container.querySelectorAll('.math-inline');
    const displayMath = container.querySelectorAll('.math-display');
    expect(inlineMath).toHaveLength(1);
    expect(displayMath).toHaveLength(1);
    expect(inlineMath[0].querySelector('.katex')).not.toBeNull();
    expect(inlineMath[0].querySelector('.mfrac')).not.toBeNull();
    expect(inlineMath[0].querySelector('.sqrt')).not.toBeNull();
    expect(displayMath[0].querySelector('.katex-display')).not.toBeNull();
    expect(displayMath[0].querySelector('.mtable')).not.toBeNull();
  });

  test('renders \\(...\\) inline and \\[...\\] display delimiters', () => {
    const { container } = render(
      <TextRuns
        runs={[
          {
            text: 'Khi \\(x^2 + y^2\\) thì \\[\\frac{1}{2}\\]',
            bold: false,
            underline: false,
          },
        ]}
      />,
    );

    expect(container.querySelectorAll('.math-inline .katex')).toHaveLength(1);
    expect(container.querySelectorAll('.math-display .katex-display')).toHaveLength(1);
  });

  test('does not render escaped \\$100 or currency $5 và $10 as math', () => {
    const { container } = render(
      <TextRuns
        runs={[
          {
            text: 'Giá \\$100 giảm từ $5 và $10.',
            bold: false,
            underline: false,
          },
        ]}
      />,
    );

    expect(container.querySelector('.math-inline')).toBeNull();
    expect(container.querySelector('.math-display')).toBeNull();
    expect(container.textContent).toBe('Giá $100 giảm từ $5 và $10.');
  });

  test('handles unclosed math and invalid LaTeX syntax without throwing', () => {
    const { container } = render(
      <TextRuns
        runs={[
          {
            text: 'Lỗi $\\frac{1$ và chưa đóng $\\sqrt{x',
            bold: false,
            underline: false,
          },
        ]}
      />,
    );

    expect(container.textContent).toContain('chưa đóng $\\sqrt{x');
    expect(container.querySelector('.katex-error')).not.toBeNull();
  });

  test('preserves bold/underline formatting on surrounding runs and coalesces split math runs', () => {
    const { container } = render(
      <TextRuns
        runs={[
          { text: 'Chú ý: ', bold: true, underline: true },
          { text: 'Tính $\\frac{a}', bold: false, underline: false },
          { text: '{b}$ nhé.', bold: false, underline: false },
        ]}
      />,
    );

    const firstSpan = container.querySelector('span')!;
    expect(firstSpan.textContent).toBe('Chú ý: ');
    expect(firstSpan.style.fontWeight).toBe('600');
    expect(firstSpan.style.textDecoration).toBe('underline');

    const inlineMath = container.querySelectorAll('.math-inline');
    expect(inlineMath).toHaveLength(1);
    expect(inlineMath[0].querySelector('.mfrac')).not.toBeNull();
    expect(container.textContent).toContain('nhé.');
  });

  test('keeps runsToPlainText and plainTextToRuns intact', () => {
    const runs = plainTextToRuns('$\\frac{1}{2}$');
    expect(runs).toEqual([{ text: '$\\frac{1}{2}$', bold: false, underline: false }]);
    expect(runsToPlainText(runs)).toBe('$\\frac{1}{2}$');
    expect(runsToPlainText(null)).toBe('');
  });
});
