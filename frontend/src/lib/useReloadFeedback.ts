import { useCallback, useEffect, useRef, useState } from 'react';

export type ReloadPhase = 'idle' | 'loading' | 'done';

const MIN_SPIN_MS = 380;
const DONE_HOLD_MS = 1500;

export function useReloadFeedback() {
  const [phase, setPhase] = useState<ReloadPhase>('idle');
  const startRef = useRef<number | null>(null);
  const doneTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimers = useCallback(() => {
    if (doneTimerRef.current !== null) {
      clearTimeout(doneTimerRef.current);
      doneTimerRef.current = null;
    }
    if (resetTimerRef.current !== null) {
      clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const start = useCallback(() => {
    clearTimers();
    startRef.current = Date.now();
    setPhase('loading');
  }, [clearTimers]);

  const finish = useCallback(
    (succeeded = true) => {
      if (startRef.current === null) return;
      const elapsed = Date.now() - startRef.current;
      const remaining = Math.max(0, MIN_SPIN_MS - elapsed);
      startRef.current = null;
      clearTimers();

      if (!succeeded) {
        if (remaining > 0) {
          resetTimerRef.current = setTimeout(() => {
            resetTimerRef.current = null;
            setPhase('idle');
          }, remaining);
        } else {
          setPhase('idle');
        }
        return;
      }

      const enterDone = () => {
        setPhase('done');
        resetTimerRef.current = setTimeout(() => {
          resetTimerRef.current = null;
          setPhase('idle');
        }, DONE_HOLD_MS);
      };

      if (remaining > 0) {
        doneTimerRef.current = setTimeout(() => {
          doneTimerRef.current = null;
          enterDone();
        }, remaining);
      } else {
        enterDone();
      }
    },
    [clearTimers],
  );

  const label =
    phase === 'loading' ? 'Đang tải…' : phase === 'done' ? 'Đã tải lại' : 'Tải lại';

  return { phase, label, isReloading: phase === 'loading', start, finish };
}
