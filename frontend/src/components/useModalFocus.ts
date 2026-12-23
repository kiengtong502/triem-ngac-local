import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** Shared keyboard and background isolation for dialogs and responsive drawers. */
export default function useModalFocus(ref: RefObject<HTMLElement | null>, open: boolean, onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const panel = ref.current;
    if (!open || !panel) return;
    const previous = document.activeElement as HTMLElement | null;
    const isolated: HTMLElement[] = [];
    // Isolate siblings at every ancestor, including admin chrome outside the page.
    for (let branch: HTMLElement | null = panel; branch && branch !== document.body; branch = branch.parentElement) {
      for (const sibling of Array.from(branch.parentElement?.children ?? [])) {
        if (!(sibling instanceof HTMLElement) || sibling === branch || sibling.hasAttribute('inert') || sibling.hasAttribute('data-modal-backdrop')) continue;
        sibling.setAttribute('inert', '');
        isolated.push(sibling);
      }
    }
    const items = () => Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(element =>
      !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
      getComputedStyle(element).display !== 'none' && getComputedStyle(element).visibility !== 'hidden');
    const isTopDialog = () => {
      const dialogs = document.querySelectorAll('[role="dialog"]');
      return !dialogs.length || dialogs[dialogs.length - 1] === panel;
    };
    const enter = () => (items().find(element => element.matches('input, select, textarea')) ?? items()[0] ?? panel).focus();
    enter();
    function onFocus(event: FocusEvent) {
      if (!isTopDialog()) return;
      if (!panel!.contains(event.target as Node)) enter();
    }
    function onKey(event: KeyboardEvent) {
      if (!isTopDialog()) return;
      if (event.key === 'Escape') { event.preventDefault(); close.current(); return; }
      if (event.key !== 'Tab') return;
      const targets = items();
      const first = targets[0];
      const last = targets[targets.length - 1];
      if (!first) { event.preventDefault(); panel!.focus(); }
      else if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocus);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', onFocus);
      isolated.forEach(element => element.removeAttribute('inert'));
      if (previous?.isConnected) previous.focus();
    };
  }, [open, ref]);
}
