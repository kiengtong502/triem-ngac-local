import { useLayoutEffect, useRef, type RefObject } from 'react';

interface PillRect {
  left: number;
  width: number;
}

export interface HorizontalPaginationPillOptions {
  activeSelector?: string;
  pillSelector?: string;
  animateSlots?: boolean;
}

const DEFAULT_ACTIVE_SELECTOR = "button[aria-current='page']";
const DEFAULT_PILL_SELECTOR = '.pagination-active-bg';
const SLIDE_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';

function measureRect(el: HTMLElement, nav: HTMLElement): PillRect {
  const rect = el.getBoundingClientRect();
  const navRect = nav.getBoundingClientRect();
  if (rect.width > 0) {
    return { left: rect.left - navRect.left, width: rect.width };
  }
  return { left: el.offsetLeft, width: el.offsetWidth };
}

function measurePaginationSlots(nav: HTMLElement, activeBtn: HTMLElement) {
  const children = Array.from(nav.children).filter(
    (child): child is HTMLElement => child instanceof HTMLElement,
  );
  const activeIdx = children.indexOf(activeBtn);
  const lastIdx = children.length - 1;
  const slots = new Map<string, PillRect>();
  const elements = new Map<string, HTMLElement>();

  children.forEach((el, idx) => {
    let key: string | null = null;
    if (el.classList.contains('dots')) {
      key = activeIdx !== -1 && idx < activeIdx ? 'dots:left' : 'dots:right';
    } else if (el.tagName === 'BUTTON') {
      if (idx === 0) {
        key = 'nav:prev';
      } else if (idx === lastIdx) {
        key = 'nav:next';
      } else {
        const text = el.textContent?.trim() ?? '';
        if (text) key = `page:${text}`;
      }
    }
    if (!key) return;
    slots.set(key, measureRect(el, nav));
    elements.set(key, el);
  });

  return { slots, elements };
}

function cancelAnimations(el: HTMLElement | null | undefined) {
  el?.getAnimations?.().forEach((animation) => animation.cancel());
}

export function useHorizontalPaginationPill(
  navRef: RefObject<HTMLElement | null>,
  activeKey: string | number,
  prefersReduced: boolean,
  options?: HorizontalPaginationPillOptions,
): void {
  const activeSelector = options?.activeSelector ?? DEFAULT_ACTIVE_SELECTOR;
  const pillSelector = options?.pillSelector ?? DEFAULT_PILL_SELECTOR;
  const animateSlots = options?.animateSlots ?? !options?.activeSelector;
  const prevRef = useRef<PillRect | null>(null);
  const prevSlotsRef = useRef<Map<string, PillRect>>(new Map());
  const prevKeyRef = useRef<string | number | null>(null);

  useLayoutEffect(() => {
    const nav = navRef.current;
    const activeBtn = nav?.querySelector<HTMLElement>(activeSelector) ?? null;
    if (!nav || !activeBtn) {
      prevRef.current = null;
      prevSlotsRef.current = new Map();
      prevKeyRef.current = null;
      return;
    }

    const pill = activeBtn.querySelector<HTMLElement>(pillSelector);
    const prev = prevRef.current;
    const prevSlots = prevSlotsRef.current;
    const prevKey = prevKeyRef.current;
    const keyChanged = prevKey !== null && prevKey !== activeKey;

    // Cancel any in-flight animations before reading container-relative rects so FLIP measures resting layout.
    if (keyChanged && !prefersReduced) {
      if (animateSlots) {
        Array.from(nav.children).forEach((child) => {
          if (child instanceof HTMLElement) cancelAnimations(child);
        });
      }
      cancelAnimations(pill);
    }

    const { left, width } = measureRect(activeBtn, nav);
    const measured = animateSlots ? measurePaginationSlots(nav, activeBtn) : null;
    const nextNum = Number(activeKey);
    const prevNum = prevKey !== null ? Number(prevKey) : NaN;
    const dir =
      Number.isFinite(nextNum) && Number.isFinite(prevNum) ? (nextNum >= prevNum ? 1 : -1) : 1;

    let activeButtonFlipDx = 0;

    if (measured && keyChanged && prevSlots.size > 0 && !prefersReduced) {
      measured.slots.forEach((rect, slotKey) => {
        const el = measured.elements.get(slotKey);
        if (!el || typeof el.animate !== 'function') return;
        const prevRect = prevSlots.get(slotKey);

        if (prevRect) {
          const slotDx = prevRect.left - rect.left;
          if (Math.abs(slotDx) > 0.5) {
            try {
              el.animate(
                [{ transform: `translateX(${slotDx}px)` }, { transform: 'translateX(0)' }],
                { duration: 240, easing: SLIDE_EASING },
              );
              if (el === activeBtn) {
                activeButtonFlipDx = slotDx;
              }
            } catch {
              // Ignore environments without Web Animations API support (e.g., jsdom).
            }
          }
        } else {
          try {
            el.animate(
              [
                { opacity: 0, transform: `translateX(${dir * 8}px) scale(0.86)` },
                { opacity: 1, transform: 'translateX(0) scale(1)' },
              ],
              { duration: 220, easing: SLIDE_EASING },
            );
          } catch {
            // Ignore environments without Web Animations API support (e.g., jsdom).
          }
        }
      });
    }

    if (prev && pill && !prefersReduced && typeof pill.animate === 'function') {
      const dx = prev.left - left - activeButtonFlipDx;
      const scaleX = prev.width / Math.max(1, width);
      if (Math.abs(dx) > 0.5 || Math.abs(scaleX - 1) > 0.01) {
        try {
          pill.animate(
            [
              { transform: `translateX(${dx}px) scaleX(${scaleX})` },
              { transform: 'translateX(0) scaleX(1)' },
            ],
            { duration: 240, easing: SLIDE_EASING },
          );
        } catch {
          // Ignore environments without Web Animations API support (e.g., jsdom).
        }
      }
    }

    prevRef.current = { left, width };
    prevSlotsRef.current = measured ? measured.slots : new Map();
    prevKeyRef.current = activeKey;
  }, [navRef, activeKey, prefersReduced, activeSelector, pillSelector, animateSlots]);

  useLayoutEffect(() => {
    if (prevRef.current) return;
    const nav = navRef.current;
    const activeBtn = nav?.querySelector<HTMLElement>(activeSelector);
    if (nav && activeBtn) {
      prevRef.current = measureRect(activeBtn, nav);
      prevKeyRef.current = activeKey;
      if (animateSlots) {
        prevSlotsRef.current = measurePaginationSlots(nav, activeBtn).slots;
      }
    }
  });
}
