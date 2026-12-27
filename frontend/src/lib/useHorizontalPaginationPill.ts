import { useLayoutEffect, useRef, type RefObject } from 'react';

interface PillRect {
  left: number;
  width: number;
}

export interface HorizontalPaginationPillOptions {
  activeSelector?: string;
  pillSelector?: string;
}

const DEFAULT_ACTIVE_SELECTOR = "button[aria-current='page']";
const DEFAULT_PILL_SELECTOR = '.pagination-active-bg';

export function useHorizontalPaginationPill(
  navRef: RefObject<HTMLElement | null>,
  activeKey: string | number,
  prefersReduced: boolean,
  options?: HorizontalPaginationPillOptions,
): void {
  const activeSelector = options?.activeSelector ?? DEFAULT_ACTIVE_SELECTOR;
  const pillSelector = options?.pillSelector ?? DEFAULT_PILL_SELECTOR;
  const prevRef = useRef<PillRect | null>(null);

  useLayoutEffect(() => {
    const nav = navRef.current;
    const activeBtn = nav?.querySelector<HTMLElement>(activeSelector) ?? null;
    if (!activeBtn) {
      prevRef.current = null;
      return;
    }

    const left = activeBtn.offsetLeft;
    const width = activeBtn.offsetWidth;
    const pill = activeBtn.querySelector<HTMLElement>(pillSelector);
    const prev = prevRef.current;

    if (prev && pill && !prefersReduced && typeof pill.animate === 'function') {
      const dx = prev.left - left;
      const scaleX = prev.width / Math.max(1, width);
      pill.getAnimations?.().forEach((animation) => animation.cancel());
      if (Math.abs(dx) > 0.5 || Math.abs(scaleX - 1) > 0.01) {
        try {
          pill.animate(
            [
              { transform: `translateX(${dx}px) scaleX(${scaleX})` },
              { transform: 'translateX(0) scaleX(1)' },
            ],
            { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
          );
        } catch {
          // Ignore environments without Web Animations API support (e.g., jsdom).
        }
      }
    }

    prevRef.current = { left, width };
  }, [navRef, activeKey, prefersReduced, activeSelector, pillSelector]);

  useLayoutEffect(() => {
    if (prevRef.current) return;
    const activeBtn = navRef.current?.querySelector<HTMLElement>(activeSelector);
    if (activeBtn) {
      prevRef.current = { left: activeBtn.offsetLeft, width: activeBtn.offsetWidth };
    }
  });
}
