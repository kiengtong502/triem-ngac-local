/* Lucian UX/UI Prompt #219 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#219 */
import { useEffect, useState, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';

export const THEME_STORAGE_KEY = 'triem-ngac-theme';
export type Theme = 'light' | 'dark';
export const THEME_CHANGED = 'triem-ngac-theme-changed';

export function getCurrentTheme(): Theme {
  const attr = document.documentElement.getAttribute('data-theme');
  if (attr === 'dark' || attr === 'light') return attr;
  const prefersDark = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
  return prefersDark ? 'dark' : 'light';
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function applyTheme(next: Theme) {
  document.documentElement.setAttribute('data-theme', next);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    /* bỏ qua khi storage bị chặn */
  }
  window.dispatchEvent(new Event(THEME_CHANGED));
}

export function toggleTheme(triggerEl?: HTMLElement | null): Theme {
  const next: Theme = getCurrentTheme() === 'dark' ? 'light' : 'dark';
  const doc = document as Document & {
    startViewTransition?: (callback: () => void) => { ready: Promise<void> };
  };

  if (prefersReducedMotion() || typeof doc.startViewTransition !== 'function' || !triggerEl) {
    applyTheme(next);
    return next;
  }

  const rect = triggerEl.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const transition = doc.startViewTransition(() => {
    flushSync(() => applyTheme(next));
  });
  transition.ready
    .then(() => {
      const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        {
          duration: 700,
          easing: 'cubic-bezier(0.65, 0, 0.35, 1)',
          pseudoElement: '::view-transition-new(root)',
        } as KeyframeAnimationOptions,
      );
    })
    .catch(() => undefined);
  return next;
}

export function useTheme(): Theme {
  const [theme, setTheme] = useState<Theme>(getCurrentTheme);

  useEffect(() => {
    const sync = () => setTheme(getCurrentTheme());
    window.addEventListener(THEME_CHANGED, sync);
    return () => window.removeEventListener(THEME_CHANGED, sync);
  }, []);

  return theme;
}

export function SunIcon({ className }: { className?: string }) {
  return (
    <svg className={className} data-theme-icon="sun" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="3" fill="currentColor" />
      <g stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
        <path d="M8 1.5v1.4M8 13.1v1.4M1.5 8h1.4M13.1 8h1.4M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1" />
      </g>
    </svg>
  );
}

export function MoonIcon({ className }: { className?: string }) {
  return (
    <svg className={className} data-theme-icon="moon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M13.5 9.8A5.6 5.6 0 0 1 6.2 2.5a5.6 5.6 0 1 0 7.3 7.3z" fill="currentColor" />
    </svg>
  );
}

export default function ThemeToggle({ className = '', id }: { className?: string; id?: string }) {
  const theme = useTheme();
  const dark = theme === 'dark';

  function handleToggle(event: MouseEvent<HTMLButtonElement>) {
    toggleTheme(event.currentTarget);
  }

  return (
    <button
      id={id}
      type="button"
      className={`u219-tg ${className}`.trim()}
      data-action="theme"
      aria-label={dark ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'}
      aria-pressed={dark}
      title={dark ? 'Giao diện sáng' : 'Giao diện tối'}
      onClick={handleToggle}
    >
      <SunIcon className="u219-sun" />
      <MoonIcon className="u219-moon" />
    </button>
  );
}
