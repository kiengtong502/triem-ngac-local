import { fireEvent, screen } from '@testing-library/react';

export function selectCustomOption(trigger: HTMLElement, optionName: string | RegExp) {
  fireEvent.click(trigger);
  const options = screen.getAllByRole('option');
  const match = options.find((el) => {
    const text = el.textContent?.trim() ?? '';
    return typeof optionName === 'string' ? text === optionName : optionName.test(text);
  });
  if (!match) {
    throw new Error(
      `Option "${String(optionName)}" not found among: ${options.map((o) => o.textContent).join(', ')}`,
    );
  }
  fireEvent.click(match);
}
