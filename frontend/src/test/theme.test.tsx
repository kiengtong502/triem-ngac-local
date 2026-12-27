import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import ThemeToggle, { getCurrentTheme } from '../components/ThemeToggle';

beforeEach(() => {
  localStorage.clear();
  document.documentElement.setAttribute('data-theme', 'light');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('nút giao diện lưu lựa chọn sáng/tối vào localStorage và data-theme', () => {
  render(<ThemeToggle />);
  const toDark = screen.getByRole('button', { name: 'Chuyển sang giao diện tối' });
  expect(toDark).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(toDark);
  expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  expect(localStorage.getItem('triem-ngac-theme')).toBe('dark');
  const toLight = screen.getByRole('button', { name: 'Chuyển sang giao diện sáng' });
  expect(toLight).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(toLight);
  expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  expect(localStorage.getItem('triem-ngac-theme')).toBe('light');
});

test('simultaneously mounted theme controls share state and the next action', () => {
  render(
    <>
      <ThemeToggle />
      <ThemeToggle />
    </>,
  );
  fireEvent.click(screen.getAllByRole('button', { name: 'Chuyển sang giao diện tối' })[0]);
  expect(screen.getAllByRole('button', { name: 'Chuyển sang giao diện sáng' })).toHaveLength(2);
  fireEvent.click(screen.getAllByRole('button', { name: 'Chuyển sang giao diện sáng' })[1]);
  expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  expect(localStorage.getItem('triem-ngac-theme')).toBe('light');
  expect(screen.getAllByRole('button', { name: 'Chuyển sang giao diện tối' })).toHaveLength(2);
});

test('dùng cấu trúc #219 (.u219-tg với .u219-sun/.u219-moon) và circular-reveal View Transition 700ms', async () => {
  const animateMock = vi.fn();
  Object.defineProperty(document.documentElement, 'animate', {
    configurable: true,
    value: animateMock,
  });
  const startViewTransition = vi.fn((cb: () => void) => {
    cb();
    return { ready: Promise.resolve() };
  });
  Object.defineProperty(document, 'startViewTransition', {
    configurable: true,
    value: startViewTransition,
  });

  render(<ThemeToggle />);
  const btn = screen.getByRole('button', { name: 'Chuyển sang giao diện tối' });
  expect(btn).toHaveClass('u219-tg');
  expect(btn.querySelector('svg.u219-sun')).toBeInTheDocument();
  expect(btn.querySelector('svg.u219-moon')).toBeInTheDocument();

  vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue({
    left: 100,
    top: 20,
    width: 40,
    height: 40,
    right: 140,
    bottom: 60,
    x: 100,
    y: 20,
    toJSON: () => ({}),
  });

  fireEvent.click(btn);
  expect(startViewTransition).toHaveBeenCalledTimes(1);
  expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  await waitFor(() => expect(animateMock).toHaveBeenCalledTimes(1));

  const [keyframes, options] = animateMock.mock.calls[0];
  expect(keyframes.clipPath[0]).toBe('circle(0px at 120px 40px)');
  expect(keyframes.clipPath[1]).toMatch(/^circle\(.+px at 120px 40px\)$/);
  expect(options).toMatchObject({
    duration: 700,
    easing: 'cubic-bezier(0.65, 0, 0.35, 1)',
    pseudoElement: '::view-transition-new(root)',
  });

  delete (document as { startViewTransition?: unknown }).startViewTransition;
});

test('mặc định giao diện sáng khi chưa đặt data-theme kể cả prefers-color-scheme: dark', () => {
  document.documentElement.removeAttribute('data-theme');
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-color-scheme: dark)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );

  expect(getCurrentTheme()).toBe('light');
  render(<ThemeToggle />);
  expect(screen.getByRole('button', { name: 'Chuyển sang giao diện tối' })).toHaveAttribute('aria-pressed', 'false');
});

test('fallback đổi theme tức thì khi bật prefers-reduced-motion', () => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
  const startViewTransition = vi.fn();
  Object.defineProperty(document, 'startViewTransition', {
    configurable: true,
    value: startViewTransition,
  });

  render(<ThemeToggle />);
  const btn = screen.getByRole('button', { name: 'Chuyển sang giao diện tối' });
  fireEvent.click(btn);
  expect(startViewTransition).not.toHaveBeenCalled();
  expect(document.documentElement).toHaveAttribute('data-theme', 'dark');

  delete (document as { startViewTransition?: unknown }).startViewTransition;
});
