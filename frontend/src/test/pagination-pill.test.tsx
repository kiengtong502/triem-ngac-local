import { useLayoutEffect, useRef } from 'react';
import { render, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useHorizontalPaginationPill } from '../lib/useHorizontalPaginationPill';

interface AnimateCall {
  target: HTMLElement;
  label: string;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions | undefined;
}

const GAP = 4;
const BTN_WIDTH = 40;
const DOTS_WIDTH = 24;

function computeSlotLayout(slots: Array<number | '…'>): {
  widths: number[];
  lefts: number[];
} {
  const items = ['prev', ...slots, 'next'];
  const widths = items.map((item) => (item === '…' ? DOTS_WIDTH : BTN_WIDTH));
  const lefts: number[] = [];
  let cursor = 0;
  for (const w of widths) {
    lefts.push(cursor);
    cursor += w + GAP;
  }
  return { widths, lefts };
}

function PaginationHarness({
  page,
  slots,
  prefersReduced = false,
  mounted = true,
}: {
  page: number;
  slots: Array<number | '…'>;
  prefersReduced?: boolean;
  mounted?: boolean;
}) {
  const navRef = useRef<HTMLElement>(null);
  useHorizontalPaginationPill(navRef, page, prefersReduced);

  // Keep layout coordinates deterministic before the hook's effect runs on updates
  // by assigning offsetLeft/offsetWidth via a ref callback.
  const { widths, lefts } = computeSlotLayout(slots);

  const setMetric = (el: HTMLElement | null, left: number, width: number) => {
    if (!el) return;
    Object.defineProperty(el, 'offsetLeft', { configurable: true, value: left });
    Object.defineProperty(el, 'offsetWidth', { configurable: true, value: width });
  };

  if (!mounted) return null;

  return (
    <nav ref={navRef} className="pagination" aria-label="Phân trang">
      <button
        type="button"
        aria-label="Trang trước"
        ref={(el) => setMetric(el, lefts[0], widths[0])}
      >
        &lt;
      </button>
      {slots.map((slot, idx) =>
        slot === '…' ? (
          <span
            key={`dots-${idx}`}
            className="dots"
            aria-hidden="true"
            ref={(el) => setMetric(el, lefts[idx + 1], widths[idx + 1])}
          >
            …
          </span>
        ) : (
          <button
            key={slot}
            type="button"
            aria-current={slot === page ? 'page' : undefined}
            aria-label={`Trang ${slot}`}
            ref={(el) => setMetric(el, lefts[idx + 1], widths[idx + 1])}
          >
            {slot === page && <span className="pagination-active-bg" aria-hidden="true" />}
            <span className="pagination-label">{slot}</span>
          </button>
        ),
      )}
      <button
        type="button"
        aria-label="Trang sau"
        ref={(el) => setMetric(el, lefts[lefts.length - 1], widths[widths.length - 1])}
      >
        &gt;
      </button>
    </nav>
  );
}

function TabBarHarness({
  activeTab,
  prefersReduced = false,
}: {
  activeTab: string;
  prefersReduced?: boolean;
}) {
  const navRef = useRef<HTMLElement>(null);
  useHorizontalPaginationPill(navRef, activeTab, prefersReduced, {
    activeSelector: "button[aria-selected='true']",
    pillSelector: '.seg-indicator',
  });

  const tabs = [
    { id: 'a', label: 'A', left: 0, width: 80 },
    { id: 'b', label: 'B', left: 84, width: 100 },
  ];

  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    Array.from(nav.children).forEach((child, idx) => {
      const tab = tabs[idx];
      if (!tab) return;
      Object.defineProperty(child, 'offsetLeft', { configurable: true, value: tab.left });
      Object.defineProperty(child, 'offsetWidth', { configurable: true, value: tab.width });
    });
  });

  const setMetric = (el: HTMLElement | null, left: number, width: number) => {
    if (!el) return;
    Object.defineProperty(el, 'offsetLeft', { configurable: true, value: left });
    Object.defineProperty(el, 'offsetWidth', { configurable: true, value: width });
  };

  return (
    <nav ref={navRef} role="tablist" aria-label="Tabs">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={activeTab === tab.id}
          aria-label={`Tab ${tab.label}`}
          ref={(el) => setMetric(el, tab.left, tab.width)}
        >
          {activeTab === tab.id && <span className="seg-indicator" aria-hidden="true" />}
          <span>{tab.label}</span>
        </button>
      ))}
    </nav>
  );
}

describe('useHorizontalPaginationPill slot motion', () => {
  let animateCalls: AnimateCall[] = [];
  let cancelSpy: ReturnType<typeof vi.fn>;
  let originalAnimate: typeof HTMLElement.prototype.animate;
  let originalGetAnimations: typeof HTMLElement.prototype.getAnimations;

  beforeEach(() => {
    animateCalls = [];
    cancelSpy = vi.fn();
    originalAnimate = HTMLElement.prototype.animate;
    originalGetAnimations = HTMLElement.prototype.getAnimations;

    HTMLElement.prototype.animate = function (
      this: HTMLElement,
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
      options?: number | KeyframeAnimationOptions,
    ) {
      const label =
        this.className && this.className.includes('pagination-active-bg')
          ? 'pill'
          : this.className && this.className.includes('seg-indicator')
            ? 'seg-pill'
            : this.classList.contains('dots')
              ? 'dots'
              : this.getAttribute('aria-label') || this.textContent?.trim() || this.tagName;
      animateCalls.push({
        target: this,
        label,
        keyframes: Array.isArray(keyframes) ? keyframes : [],
        options: typeof options === 'number' ? { duration: options } : options,
      });
      return { cancel: cancelSpy } as unknown as Animation;
    };

    HTMLElement.prototype.getAnimations = function () {
      return [{ cancel: cancelSpy } as unknown as Animation];
    };
  });

  afterEach(() => {
    cleanup();
    HTMLElement.prototype.animate = originalAnimate;
    HTMLElement.prototype.getAnimations = originalGetAnimations;
  });

  it('animates shifted slots, new slots, and compensates active pill offset across 1 -> 2 -> 3 -> 4', () => {
    // Page 1: < [1] 2 … 21 >
    const slots1: Array<number | '…'> = [1, 2, '…', 21];
    const { rerender } = render(<PaginationHarness page={1} slots={slots1} />);
    expect(animateCalls).toHaveLength(0);

    // 1 -> 2: < 1 [2] 3 … 21 >
    const slots2: Array<number | '…'> = [1, 2, 3, '…', 21];
    rerender(<PaginationHarness page={2} slots={slots2} />);

    // Slot 3 is new -> opacity + scale entrance with dir=+1
    const enter3 = animateCalls.find((c) => c.label === 'Trang 3');
    expect(enter3).toBeDefined();
    expect(enter3!.keyframes[0]).toEqual({
      opacity: 0,
      transform: 'translateX(8px) scale(0.86)',
    });
    expect(enter3!.keyframes[1]).toEqual({
      opacity: 1,
      transform: 'translateX(0) scale(1)',
    });
    expect(enter3!.options?.duration).toBe(220);

    // …, 21, and > shifted right by BTN_WIDTH + GAP = 44 -> FLIP from translateX(-44px)
    const moveDots = animateCalls.find((c) => c.label === 'dots');
    expect(moveDots).toBeDefined();
    expect(moveDots!.keyframes[0]).toEqual({ transform: 'translateX(-44px)' });
    expect(moveDots!.keyframes[1]).toEqual({ transform: 'translateX(0)' });
    expect(moveDots!.options?.duration).toBe(240);

    const move21 = animateCalls.find((c) => c.label === 'Trang 21');
    expect(move21?.keyframes[0]).toEqual({ transform: 'translateX(-44px)' });

    const moveNext = animateCalls.find((c) => c.label === 'Trang sau');
    expect(moveNext?.keyframes[0]).toEqual({ transform: 'translateX(-44px)' });

    // Pill moved from 1 (left 44) to 2 (left 88), button 2 did not move (flipDx=0) -> dx = -44
    const pill1to2 = animateCalls.find((c) => c.label === 'pill');
    expect(pill1to2?.keyframes[0]).toEqual({ transform: 'translateX(-44px) scaleX(1)' });
    expect(cancelSpy).toHaveBeenCalled();

    // 2 -> 3: < 1 2 [3] 4 … 21 >
    animateCalls = [];
    const slots3: Array<number | '…'> = [1, 2, 3, 4, '…', 21];
    rerender(<PaginationHarness page={3} slots={slots3} />);

    const enter4 = animateCalls.find((c) => c.label === 'Trang 4');
    expect(enter4?.keyframes[0]).toEqual({
      opacity: 0,
      transform: 'translateX(8px) scale(0.86)',
    });
    expect(animateCalls.find((c) => c.label === 'Trang 21')?.keyframes[0]).toEqual({
      transform: 'translateX(-44px)',
    });
    expect(animateCalls.find((c) => c.label === 'pill')?.keyframes[0]).toEqual({
      transform: 'translateX(-44px) scaleX(1)',
    });

    // 3 -> 4: < 1 … 3 [4] 5 … 21 >
    // On page 3: prev(0) 1(44) 2(88) 3(132) 4(176) …(220,w24) 21(248) next(292)
    // On page 4: prev(0) 1(44) …(88,w24) 3(116) 4(160) 5(204) …(248,w24) 21(276) next(320)
    // So active button 4 shifted left by 16px (prev 176 -> new 160, flipDx = +16)
    // And pill dx must compensate: (prevActive 132 - newActive 160) - flipDx(16) = -44
    animateCalls = [];
    const slots4: Array<number | '…'> = [1, '…', 3, 4, 5, '…', 21];
    rerender(<PaginationHarness page={4} slots={slots4} />);

    const moveActive4 = animateCalls.find((c) => c.label === 'Trang 4');
    expect(moveActive4?.keyframes[0]).toEqual({ transform: 'translateX(16px)' });

    const pill3to4 = animateCalls.find((c) => c.label === 'pill');
    expect(pill3to4?.keyframes[0]).toEqual({ transform: 'translateX(-44px) scaleX(1)' });

    // New slots on page 4: dots:left and 5
    const enterLeftDots = animateCalls.find((c) => c.label === 'dots');
    expect(enterLeftDots?.keyframes[0]).toEqual({
      opacity: 0,
      transform: 'translateX(8px) scale(0.86)',
    });
    const enter5 = animateCalls.find((c) => c.label === 'Trang 5');
    expect(enter5?.keyframes[0]).toEqual({
      opacity: 0,
      transform: 'translateX(8px) scale(0.86)',
    });

    // Backward transition 4 -> 3 uses dir = -1 for newly appearing slot 2
    animateCalls = [];
    rerender(<PaginationHarness page={3} slots={slots3} />);
    const enter2 = animateCalls.find((c) => c.label === 'Trang 2');
    expect(enter2?.keyframes[0]).toEqual({
      opacity: 0,
      transform: 'translateX(-8px) scale(0.86)',
    });
    // Pill 4(160) -> 3(132), button 3 flipped from 116 to 132 (flipDx = -16), pillDx = (160-132)-(-16) = +44
    expect(animateCalls.find((c) => c.label === 'pill')?.keyframes[0]).toEqual({
      transform: 'translateX(44px) scaleX(1)',
    });
  });

  it('uses activeButtonFlipDx = 0 when newly active button is a newly appeared slot', () => {
    const { rerender } = render(<PaginationHarness page={1} slots={[1, 2, '…', 21]} />);
    expect(animateCalls).toHaveLength(0);

    // Jump directly to page 10: prev(0) 1(44) …(88,w24) 9(116) 10(160) 11(204) …(248,w24) 21(276) next(320)
    rerender(<PaginationHarness page={10} slots={[1, '…', 9, 10, 11, '…', 21]} />);

    // Page 10 was not in previous render -> flipDx = 0 -> pillDx = 44 - 160 = -116
    const pill = animateCalls.find((c) => c.label === 'pill');
    expect(pill?.keyframes[0]).toEqual({ transform: 'translateX(-116px) scaleX(1)' });
  });

  it('captures initial slot rects when nav mounts asynchronously after fetch', () => {
    const { rerender } = render(
      <PaginationHarness page={1} slots={[1, 2, '…', 21]} mounted={false} />,
    );
    expect(animateCalls).toHaveLength(0);

    // Mount nav with same activeKey = 1
    rerender(<PaginationHarness page={1} slots={[1, 2, '…', 21]} mounted />);
    expect(animateCalls).toHaveLength(0);

    // First click 1 -> 2 must animate both slots and pill
    rerender(<PaginationHarness page={2} slots={[1, 2, 3, '…', 21]} mounted />);
    expect(animateCalls.find((c) => c.label === 'Trang 3')).toBeDefined();
    expect(animateCalls.find((c) => c.label === 'Trang 21')).toBeDefined();
    expect(animateCalls.find((c) => c.label === 'pill')).toBeDefined();
  });

  it('does not call animate when prefersReduced is true', () => {
    const { rerender } = render(
      <PaginationHarness page={1} slots={[1, 2, '…', 21]} prefersReduced />,
    );
    rerender(<PaginationHarness page={2} slots={[1, 2, 3, '…', 21]} prefersReduced />);
    expect(animateCalls).toHaveLength(0);

    // Re-enabling motion on the same page should not replay the previous jump
    rerender(<PaginationHarness page={2} slots={[1, 2, 3, '…', 21]} prefersReduced={false} />);
    expect(animateCalls).toHaveLength(0);
  });

  it('only slides the pill and does not animate slots for custom activeSelector tab bars', () => {
    const { rerender } = render(<TabBarHarness activeTab="a" />);
    expect(animateCalls).toHaveLength(0);

    rerender(<TabBarHarness activeTab="b" />);
    expect(animateCalls).toHaveLength(1);
    expect(animateCalls[0].label).toBe('seg-pill');
    expect(animateCalls[0].keyframes[0]).toEqual({ transform: 'translateX(-84px) scaleX(0.8)' });
  });

  it('uses getBoundingClientRect when nav shifts horizontally (e.g. right-aligned bar resizing)', () => {
    function RightAlignedHarness({
      page,
      slots,
      navLeft,
    }: {
      page: number;
      slots: Array<number | '…'>;
      navLeft: number;
    }) {
      const navRef = useRef<HTMLElement>(null);
      useHorizontalPaginationPill(navRef, page, false);
      const { widths, lefts } = computeSlotLayout(slots);

      const setMetric = (el: HTMLElement | null, offsetLeft: number, width: number) => {
        if (!el) return;
        // offsetLeft stays constant relative to <nav>, while viewport rect.left shifts with navLeft.
        Object.defineProperty(el, 'offsetLeft', { configurable: true, value: offsetLeft });
        Object.defineProperty(el, 'offsetWidth', { configurable: true, value: width });
        Object.defineProperty(el, 'getBoundingClientRect', {
          configurable: true,
          value: () => ({
            left: navLeft + offsetLeft,
            right: navLeft + offsetLeft + width,
            top: 0,
            bottom: 40,
            width,
            height: 40,
            x: navLeft + offsetLeft,
            y: 0,
            toJSON: () => ({}),
          }),
        });
      };

      return (
        <nav ref={navRef} className="pagination" aria-label="Phân trang căn phải">
          <button
            type="button"
            aria-label="Trang trước"
            ref={(el) => setMetric(el, lefts[0], widths[0])}
          >
            &lt;
          </button>
          {slots.map((slot, idx) =>
            slot === '…' ? (
              <span
                key={`dots-${idx}`}
                className="dots"
                aria-hidden="true"
                ref={(el) => setMetric(el, lefts[idx + 1], widths[idx + 1])}
              >
                …
              </span>
            ) : (
              <button
                key={slot}
                type="button"
                aria-current={slot === page ? 'page' : undefined}
                aria-label={`Trang ${slot}`}
                ref={(el) => setMetric(el, lefts[idx + 1], widths[idx + 1])}
              >
                {slot === page && <span className="pagination-active-bg" aria-hidden="true" />}
                <span className="pagination-label">{slot}</span>
              </button>
            ),
          )}
          <button
            type="button"
            aria-label="Trang sau"
            ref={(el) => setMetric(el, lefts[lefts.length - 1], widths[widths.length - 1])}
          >
            &gt;
          </button>
        </nav>
      );
    }

    // Page 1: right-aligned nav starts at x=240 (< 1 2 … 21 >)
    const { rerender } = render(
      <RightAlignedHarness page={1} slots={[1, 2, '…', 21]} navLeft={240} />,
    );
    expect(animateCalls).toHaveLength(0);

    // Page 2: slot 3 inserted -> right-aligned nav widens by 44px so navLeft shifts to 196
    // <, 1, 2 all keep identical offsetLeft inside <nav>, yet shift left by 44px in viewport space.
    rerender(<RightAlignedHarness page={2} slots={[1, 2, 3, '…', 21]} navLeft={196} />);

    expect(animateCalls.find((c) => c.label === 'Trang trước')?.keyframes[0]).toEqual({
      transform: 'translateX(44px)',
    });
    expect(animateCalls.find((c) => c.label === 'Trang 1')?.keyframes[0]).toEqual({
      transform: 'translateX(44px)',
    });
    expect(animateCalls.find((c) => c.label === 'Trang 2')?.keyframes[0]).toEqual({
      transform: 'translateX(44px)',
    });
    // Right-side slots stay anchored in viewport space (no shift)
    expect(animateCalls.find((c) => c.label === 'Trang 21')).toBeUndefined();
    expect(animateCalls.find((c) => c.label === 'Trang sau')).toBeUndefined();
    // Pill compensates activeButtonFlipDx=+44: (284 - 284) - 44 = -44
    expect(animateCalls.find((c) => c.label === 'pill')?.keyframes[0]).toEqual({
      transform: 'translateX(-44px) scaleX(1)',
    });
  });

  it('falls back to offsetLeft and offsetWidth when getBoundingClientRect width is 0', () => {
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = () =>
      ({
        left: 999,
        right: 999,
        top: 0,
        bottom: 0,
        width: 0,
        height: 0,
        x: 999,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    try {
      const { rerender } = render(<PaginationHarness page={1} slots={[1, 2, '…', 21]} />);
      rerender(<PaginationHarness page={2} slots={[1, 2, 3, '…', 21]} />);
      expect(animateCalls.find((c) => c.label === 'Trang 21')?.keyframes[0]).toEqual({
        transform: 'translateX(-44px)',
      });
      expect(animateCalls.find((c) => c.label === 'pill')?.keyframes[0]).toEqual({
        transform: 'translateX(-44px) scaleX(1)',
      });
    } finally {
      HTMLElement.prototype.getBoundingClientRect = originalRect;
    }
  });

  it('ignores container viewport translation (e.g. drawer slide-in) by measuring relative to nav', () => {
    function DrawerTranslatedHarness({
      page,
      slots,
      drawerLeft,
    }: {
      page: number;
      slots: Array<number | '…'>;
      drawerLeft: number;
    }) {
      const navRef = useRef<HTMLElement>(null);
      useHorizontalPaginationPill(navRef, page, false);
      const { widths, lefts } = computeSlotLayout(slots);

      const setRect = (el: HTMLElement | null, left: number, width: number) => {
        if (!el) return;
        Object.defineProperty(el, 'getBoundingClientRect', {
          configurable: true,
          value: () => ({
            left,
            right: left + width,
            top: 0,
            bottom: 40,
            width,
            height: 40,
            x: left,
            y: 0,
            toJSON: () => ({}),
          }),
        });
      };

      const totalWidth = lefts[lefts.length - 1] + widths[widths.length - 1];

      return (
        <nav
          ref={(el) => {
            navRef.current = el;
            setRect(el, drawerLeft, totalWidth);
          }}
          className="pagination"
          aria-label="Phân trang trong drawer"
        >
          <button
            type="button"
            aria-label="Trang trước"
            ref={(el) => setRect(el, drawerLeft + lefts[0], widths[0])}
          >
            &lt;
          </button>
          {slots.map((slot, idx) =>
            slot === '…' ? (
              <span
                key={`dots-${idx}`}
                className="dots"
                aria-hidden="true"
                ref={(el) => setRect(el, drawerLeft + lefts[idx + 1], widths[idx + 1])}
              >
                …
              </span>
            ) : (
              <button
                key={slot}
                type="button"
                aria-current={slot === page ? 'page' : undefined}
                aria-label={`Trang ${slot}`}
                ref={(el) => setRect(el, drawerLeft + lefts[idx + 1], widths[idx + 1])}
              >
                {slot === page && <span className="pagination-active-bg" aria-hidden="true" />}
                <span className="pagination-label">{slot}</span>
              </button>
            ),
          )}
          <button
            type="button"
            aria-label="Trang sau"
            ref={(el) =>
              setRect(el, drawerLeft + lefts[lefts.length - 1], widths[widths.length - 1])
            }
          >
            &gt;
          </button>
        </nav>
      );
    }

    const fixedSlots: Array<number | '…'> = [1, 2, 3, 4, 5, '…', 24];
    // Mount mid-animation while drawer is still shifted right at x=640
    const { rerender } = render(
      <DrawerTranslatedHarness page={1} slots={fixedSlots} drawerLeft={640} />,
    );
    expect(animateCalls).toHaveLength(0);

    // Drawer finishes sliding to x=400 and user clicks page 2
    rerender(<DrawerTranslatedHarness page={2} slots={fixedSlots} drawerLeft={400} />);

    // Unchanged slots must NOT animate from viewport delta (+240px)
    expect(animateCalls.find((c) => c.label === 'Trang 1')).toBeUndefined();
    expect(animateCalls.find((c) => c.label === 'Trang 24')).toBeUndefined();
    // Pill slides purely by 1 button step (-44px), unaffected by drawer translation
    expect(animateCalls.find((c) => c.label === 'pill')?.keyframes[0]).toEqual({
      transform: 'translateX(-44px) scaleX(1)',
    });
  });
});
