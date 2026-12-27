import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';

interface UsePaginationAnchorOptions {
  navRef: RefObject<HTMLElement | null>;
  dataKey: string | number;
  resetKey: string | number;
}

interface PendingAnchor {
  beforeTop: number;
  fromDataKey: string | number;
}

function safeScrollBy(deltaY: number): void {
  if (typeof window === 'undefined' || typeof window.scrollBy !== 'function') return;
  try {
    window.scrollBy({ top: deltaY, behavior: 'instant' as ScrollBehavior });
  } catch {
    try {
      window.scrollBy(0, deltaY);
    } catch {
      // Ignore environments without scroll support (e.g., jsdom).
    }
  }
}

export function usePaginationAnchor({
  navRef,
  dataKey,
  resetKey,
}: UsePaginationAnchorOptions) {
  const pendingRef = useRef<PendingAnchor | null>(null);
  const latestDataKeyRef = useRef<string | number>(dataKey);
  const prevResetKeyRef = useRef<string | number>(resetKey);

  latestDataKeyRef.current = dataKey;

  const captureAnchor = useCallback(() => {
    const navEl = navRef.current;
    if (!navEl) return;
    pendingRef.current = {
      beforeTop: navEl.getBoundingClientRect().top,
      fromDataKey: latestDataKeyRef.current,
    };
  }, [navRef]);

  useLayoutEffect(() => {
    if (prevResetKeyRef.current === resetKey) return;
    prevResetKeyRef.current = resetKey;
    pendingRef.current = null;
  }, [resetKey]);

  useLayoutEffect(() => {
    const pending = pendingRef.current;
    if (!pending || pending.fromDataKey === dataKey) return;
    pendingRef.current = null;

    const navEl = navRef.current;
    if (!navEl) return;

    const delta = navEl.getBoundingClientRect().top - pending.beforeTop;
    if (Math.abs(delta) > 0.5) {
      safeScrollBy(delta);
    }
  }, [dataKey, navRef]);

  return { captureAnchor };
}
