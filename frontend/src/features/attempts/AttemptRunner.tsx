import { LayoutGrid } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { api, ApiError } from '../../api/client';
import type { components } from '../../api/types';
import { FocusShell } from '../../components/AppShell';
import Modal from '../../components/Modal';
import QuestionImages, { attemptImageUrl } from '../../components/QuestionImages';
import { useOptionalAuth } from '../auth/AuthContext';
import { buildInlineImagesFromRuns, filterNonInlineImages } from '../library/inlineImages';
import { TextRuns } from '../library/TextRuns';
import { isCompactChoiceGrid } from './choiceLayout';
import { returnDestination } from './returnDestination';

type AttemptItemView = components['schemas']['AttemptItemView'];
type AttemptResultView = components['schemas']['AttemptResultView'];
type AttemptSessionView = components['schemas']['AttemptSessionView'];
type SaveAnswerRequest = components['schemas']['SaveAnswerRequest'];

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

function focusQuestion(questionNumber: number) {
  const target = document.getElementById(`question-${questionNumber}`);
  target?.scrollIntoView?.({ block: 'start' });
  target?.focus({ preventScroll: true });
}

function formatRemaining(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  return `${pad(minutes)}:${pad(seconds)}`;
}

function computeRemainingMs(data: AttemptSessionView): number | null {
  if (!data.expires_at) return null;
  const expiresMs = Date.parse(data.expires_at);
  const serverNowMs = Date.parse(data.server_now);
  return Math.max(0, expiresMs - serverNowMs);
}

function extractInitialSession(state: unknown, attemptId: string): AttemptSessionView | null {
  if (!state || typeof state !== 'object' || !('initialSession' in state)) return null;
  const candidate = (state as { initialSession?: unknown }).initialSession;
  if (!candidate || typeof candidate !== 'object') return null;
  const session = candidate as Partial<AttemptSessionView>;
  if (session.id !== attemptId || !Array.isArray(session.items)) return null;
  return session as AttemptSessionView;
}

export default function AttemptRunner() {
  const { attemptId } = useParams();
  return <AttemptRunnerSession key={attemptId} />;
}

function AttemptRunnerSession() {
  const { attemptId = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const auth = useOptionalAuth();
  const isLocalMode = auth?.authMode === 'local';
  const returnTo = returnDestination(location.state);
  const backTo = returnTo ?? (isLocalMode ? '/banks' : '/login');
  const backLabel = returnTo ? 'Quay lại' : isLocalMode ? 'Kho câu hỏi' : 'Đăng nhập';
  const showBackLink = Boolean(returnTo) || isLocalMode || !auth?.loading;
  const [initialSession] = useState<AttemptSessionView | null>(() =>
    extractInitialSession(location.state, attemptId),
  );
  const initialLocationRef = useRef({
    pathname: location.pathname,
    search: location.search,
    state: location.state,
  });
  const initialAppliedRef = useRef(false);

  const [session, setSession] = useState<AttemptSessionView | null>(() =>
    initialSession && initialSession.state === 'in_progress' ? initialSession : null,
  );
  const [loading, setLoading] = useState<boolean>(() => !initialSession);
  const [error, setError] = useState<string | null>(null);
  const [saveStates, setSaveStates] = useState<Record<string, SaveState>>({});
  const [checkingItemId, setCheckingItemId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);
  const [navOpen, setNavOpen] = useState(false);
  const queuedJump = useRef<number | null>(null);

  useEffect(() => {
    if (!navOpen && queuedJump.current !== null) {
      focusQuestion(queuedJump.current);
      queuedJump.current = null;
    }
  }, [navOpen]);

  const deadlineLocalMsRef = useRef<number | null>(null);
  const autoSubmittedRef = useRef(false);
  const answerWrites = useRef(new Map<string, Promise<void>>());
  const answerSequences = useRef(new Map<string, number>());
  const failedAnswers = useRef(new Set<string>());
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const submitAndRedirect = useCallback(async () => {
    if (!attemptId || autoSubmittedRef.current) return;
    autoSubmittedRef.current = true;
    setSubmitting(true);
    await Promise.all(answerWrites.current.values());
    if (!active.current) return;
    if (
      failedAnswers.current.size &&
      (deadlineLocalMsRef.current === null || Date.now() < deadlineLocalMsRef.current)
    ) {
      setError('Có đáp án chưa lưu. Vui lòng thử lưu lại trước khi nộp bài.');
      autoSubmittedRef.current = false;
      setSubmitting(false);
      return;
    }
    try {
      await api<AttemptResultView>(`/api/v1/attempts/${attemptId}/submit`, {
        method: 'POST',
      });
    } catch {
      // Even if already finalized by server, redirect to result page.
    } finally {
      if (active.current) {
        navigate(`/attempts/${attemptId}/result`, { replace: true, state: { returnTo } });
      }
    }
  }, [attemptId, navigate, returnTo]);

  useEffect(() => {
    if (!attemptId) return;
    if (initialSession) {
      if (initialSession.state !== 'in_progress') {
        navigate(`/attempts/${attemptId}/result`, { replace: true, state: { returnTo } });
        return;
      }
      if (!initialAppliedRef.current) {
        initialAppliedRef.current = true;
        const remainingMs = computeRemainingMs(initialSession);
        if (remainingMs !== null) {
          deadlineLocalMsRef.current = Date.now() + remainingMs;
          setRemainingSeconds(Math.ceil(remainingMs / 1000));
        } else {
          deadlineLocalMsRef.current = null;
          setRemainingSeconds(null);
        }
        setLoading(false);
        const rawState = initialLocationRef.current.state;
        if (rawState && typeof rawState === 'object' && 'initialSession' in rawState) {
          const { initialSession: _dropped, ...rest } = rawState as Record<string, unknown>;
          navigate(`${initialLocationRef.current.pathname}${initialLocationRef.current.search}`, {
            replace: true,
            state: Object.keys(rest).length > 0 ? rest : null,
          });
        }
      }
      return;
    }

    let mounted = true;
    setLoading(true);
    setError(null);
    autoSubmittedRef.current = false;

    api<AttemptSessionView>(`/api/v1/attempts/${attemptId}`)
      .then((data) => {
        if (!mounted) return;
        if (data.state !== 'in_progress') {
          navigate(`/attempts/${attemptId}/result`, { replace: true, state: { returnTo } });
          return;
        }
        setSession(data);
        const remainingMs = computeRemainingMs(data);
        if (remainingMs !== null) {
          deadlineLocalMsRef.current = Date.now() + remainingMs;
          setRemainingSeconds(Math.ceil(remainingMs / 1000));
        } else {
          deadlineLocalMsRef.current = null;
          setRemainingSeconds(null);
        }
      })
      .catch((err: unknown) => {
        if (!mounted) return;
        setError(err instanceof ApiError ? err.message : 'Không thể tải phiên làm bài.');
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, [attemptId, initialSession, navigate, returnTo]);

  useEffect(() => {
    if (!session || !session.expires_at || deadlineLocalMsRef.current === null) return;

    const tick = () => {
      const deadline = deadlineLocalMsRef.current;
      if (deadline === null) return;
      const secs = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setRemainingSeconds(secs);
      if (secs <= 0 && !autoSubmittedRef.current) {
        void submitAndRedirect();
      }
    };

    const interval = window.setInterval(tick, 1000);
    return () => window.clearInterval(interval);
  }, [session, submitAndRedirect]);

  async function handleSelectChoice(item: AttemptItemView, choiceId: string) {
    if (
      !session ||
      item.checked ||
      submitting ||
      autoSubmittedRef.current ||
      checkingItemId === item.id
    ) {
      return;
    }
    const sequence = (answerSequences.current.get(item.id) ?? 0) + 1;
    answerSequences.current.set(item.id, sequence);
    failedAnswers.current.delete(item.id);
    setError(null);
    setSession((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((it) =>
              it.id === item.id ? { ...it, selected_choice_id: choiceId } : it,
            ),
          }
        : prev,
    );
    setSaveStates((prev) => ({ ...prev, [item.id]: 'saving' }));

    const save = async () => {
      if (!active.current) return;
      try {
        const payload: SaveAnswerRequest = { selected_choice_id: choiceId };
        const updated = await api<AttemptItemView>(
          `/api/v1/attempts/${session.id}/answers/${item.id}`,
          {
            method: 'PUT',
            body: JSON.stringify(payload),
          },
        );
        if (!active.current || answerSequences.current.get(item.id) !== sequence) return;
        failedAnswers.current.delete(item.id);
        setSession((prev) =>
          prev
            ? {
                ...prev,
                items: prev.items.map((it) => (it.id === updated.id ? updated : it)),
              }
            : prev,
        );
        setSaveStates((prev) => ({ ...prev, [item.id]: 'saved' }));
      } catch (err: unknown) {
        if (!active.current || answerSequences.current.get(item.id) !== sequence) return;
        if (err instanceof ApiError && err.code === 'attempt_expired') {
          setError('Đã hết thời gian làm bài. Hệ thống đã tự động nộp bài.');
          navigate(`/attempts/${session.id}/result`, { replace: true, state: { returnTo } });
          return;
        }
        setSaveStates((prev) => ({ ...prev, [item.id]: 'error' }));
        failedAnswers.current.add(item.id);
        setError(err instanceof ApiError ? err.message : 'Lỗi lưu đáp án.');
      }
    };

    // A response guard protects the UI; serial writes also protect server state.
    const previous = answerWrites.current.get(item.id);
    const pending = previous ? previous.then(save) : save();
    answerWrites.current.set(item.id, pending);
    await pending;
    if (answerWrites.current.get(item.id) === pending) answerWrites.current.delete(item.id);
  }

  async function handleCheckItem(item: AttemptItemView) {
    if (!session || session.mode !== 'practice' || item.checked || submitting) return;
    setError(null);
    setCheckingItemId(item.id);
    try {
      await answerWrites.current.get(item.id);
      if (!active.current) return;
      if (failedAnswers.current.has(item.id)) {
        setError('Đáp án chưa lưu. Vui lòng thử lưu lại trước khi kiểm tra.');
        return;
      }
      const updated = await api<AttemptItemView>(
        `/api/v1/attempts/${session.id}/items/${item.id}/check`,
        { method: 'POST' },
      );
      if (!active.current) return;
      setSession((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((it) => (it.id === updated.id ? updated : it)),
            }
          : prev,
      );
    } catch (err: unknown) {
      if (!active.current) return;
      if (err instanceof ApiError && err.code === 'attempt_expired') {
        setError('Đã hết thời gian làm bài. Hệ thống đã tự động nộp bài.');
        navigate(`/attempts/${session.id}/result`, { replace: true, state: { returnTo } });
        return;
      }
      setError(err instanceof ApiError ? err.message : 'Không thể kiểm tra câu này.');
    } finally {
      if (active.current) setCheckingItemId(null);
    }
  }

  async function handleManualSubmit() {
    if (!session || submitting) return;
    const unanswered = session.items.filter((it) => !it.selected_choice_id).length;
    if (
      unanswered > 0 &&
      typeof window !== 'undefined' &&
      !window.confirm(`Còn ${unanswered} câu chưa chọn đáp án. Bạn có chắc muốn nộp bài?`)
    ) {
      return;
    }
    await submitAndRedirect();
  }

  if (loading) {
    return (
      <FocusShell
        headerTask={
          <div className="attempt-title">
            <strong>Phiên làm bài</strong>
          </div>
        }
      >
        <div className="surface" role="status" aria-label="Đang tải phiên làm bài">
          <div className="loading-line" />
          <div className="loading-line" />
          <p className="muted" style={{ margin: 0 }}>
            Đang tải phiên làm bài…
          </p>
        </div>
      </FocusShell>
    );
  }

  if (!session) {
    return (
      <FocusShell
        headerTask={
          <div className="attempt-title">
            <strong>Phiên làm bài</strong>
          </div>
        }
      >
        <div className="surface stack">
          {error && (
            <div role="alert" className="notice error">
              <span>{error}</span>
            </div>
          )}
          {showBackLink && (
            <div className="actions">
              <Link to={backTo} className="btn focus-back">
                {backLabel}
              </Link>
            </div>
          )}
        </div>
      </FocusShell>
    );
  }

  const answeredCount = session.items.filter((it) => it.selected_choice_id !== null).length;
  const stateValues = Object.values(saveStates);
  const overallSaveStatus = stateValues.includes('error')
    ? 'Có câu chưa lưu được'
    : stateValues.includes('saving')
      ? 'Đang lưu…'
      : stateValues.includes('saved')
        ? 'Đã lưu'
        : session.mode === 'practice'
          ? 'Tự ôn tập'
          : 'Thi thử';

  function jumpTo(questionNumber: number) {
    if (navOpen) {
      // Move focus after the modal releases background inertness.
      queuedJump.current = questionNumber;
      setNavOpen(false);
    } else {
      focusQuestion(questionNumber);
    }
  }

  const questionNav = (
    <ol className="number-grid">
      {session.items.map((item, index) => {
        const state = item.checked
          ? item.is_correct === true
            ? 'correct'
            : item.is_correct === false
              ? 'wrong'
              : 'answered'
          : item.selected_choice_id
            ? 'answered'
            : 'empty';
        const stateText = {
          correct: 'đúng',
          wrong: 'sai',
          answered: 'đã chọn',
          empty: 'chưa chọn',
        }[state];
        return (
          <li key={item.id}>
            <button
              type="button"
              className={`qnav-${state}`}
              aria-label={`Đi tới câu ${index + 1} (${stateText})`}
              onClick={() => jumpTo(index + 1)}
            >
              {index + 1}
            </button>
          </li>
        );
      })}
    </ol>
  );

  const navLegend = (
    <p className="qnav-legend" style={{ margin: 0 }}>
      <span>
        <i className="qnav-dot qnav-answered" aria-hidden="true" />
        Đã chọn
      </span>
      <span>
        <i className="qnav-dot qnav-correct" aria-hidden="true" />
        Đúng
      </span>
      <span>
        <i className="qnav-dot qnav-wrong" aria-hidden="true" />
        Sai
      </span>
    </p>
  );

  return (
    <FocusShell
      headerTask={
        <div className="attempt-title">
          <strong>{session.exam_title}</strong>
          <small id="save-status">
            {session.mode === 'practice' ? 'Tự ôn tập' : 'Thi thử'} ·{' '}
            {overallSaveStatus}
          </small>
        </div>
      }
      focusActions={
        <>
          <div className="actions">
            {remainingSeconds !== null ? (
              <span
                className={`timer tabular${remainingSeconds <= 60 ? ' danger' : ''}`}
                data-testid="attempt-timer"
                aria-live="off"
              >
                Còn lại: {formatRemaining(remainingSeconds)}
              </span>
            ) : (
              <span className="timer tabular">Không giới hạn</span>
            )}
            <span className="focus-progress mono tabular">
              Đã trả lời {answeredCount}/{session.items.length} câu
            </span>
          </div>
          <div className="actions">
            <button
              type="button"
              className="btn focus-nav-trigger"
              aria-haspopup="dialog"
              aria-expanded={navOpen}
              onClick={() => setNavOpen(true)}
            >
              <LayoutGrid size={16} strokeWidth={1.75} aria-hidden="true" />
              Danh sách câu
            </button>
            {showBackLink && (
              <Link className="btn focus-back" to={backTo}>
                {backLabel}
              </Link>
            )}
            <button
              type="button"
              className="btn btn-primary"
              disabled={submitting}
              onClick={() => void handleManualSubmit()}
            >
              {submitting ? 'Đang nộp bài…' : 'Nộp bài'}
            </button>
          </div>
        </>
      }
    >
      <h1 className="sr-only">{session.exam_title}</h1>

      <div className="stack">
        {session.resumed && (
          <div>
            <span className="badge badge-warn">Đang tiếp tục lượt cũ</span>
          </div>
        )}

        {error && (
          <div role="alert" className="notice error">
            <span>{error}</span>
          </div>
        )}

        <div className="attempt-grid">
          <div className="q-stream">
            {session.items.map((item, index) => {
              const questionNumber = index + 1;
              const saveState = saveStates[item.id] ?? 'idle';
              return (
                <section
                  key={item.id}
                  id={`question-${questionNumber}`}
                  tabIndex={-1}
                  className="q-doc-card question-card stack-sm"
                  aria-label={`Câu ${questionNumber}`}
                >
                  <div className="q-doc-top">
                    <div className="actions">
                      <strong className="tabular">Câu {questionNumber}</strong>
                      {item.checked && item.is_correct === true && (
                        <span className="badge badge-ok">Đúng</span>
                      )}
                      {item.checked && item.is_correct === false && (
                        <span className="badge badge-err">Sai</span>
                      )}
                    </div>

                    <div className="actions">
                      {saveState === 'saving' && <span className="field-hint">Đang lưu…</span>}
                      {saveState === 'saved' && <span className="badge badge-ok">Đã lưu</span>}
                      {saveState === 'error' && (
                        <>
                          <span className="badge badge-err">Lỗi lưu</span>
                          <button
                            className="btn btn-sm"
                            type="button"
                            disabled={submitting || checkingItemId === item.id}
                            onClick={() =>
                              item.selected_choice_id &&
                              void handleSelectChoice(item, item.selected_choice_id)
                            }
                          >
                            Thử lưu lại
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="attempt-stem">
                    <TextRuns
                      runs={item.stem}
                      images={item.stem_images}
                      imageUrl={attemptImageUrl(session.id, item.id)}
                      emptyText={item.stem_images?.length ? undefined : '(Chưa có nội dung câu hỏi)'}
                    />
                    <QuestionImages
                      images={filterNonInlineImages(item.stem_images, item.stem)}
                      imageUrl={attemptImageUrl(session.id, item.id)}
                    />
                  </div>

                  <div
                    className={isCompactChoiceGrid(item.choices) ? 'choice-list-grid' : 'stack-sm'}
                    role="radiogroup"
                    aria-label={`Các lựa chọn câu ${questionNumber}`}
                  >
                    {item.choices.map((choice) => {
                      const isSelected = item.selected_choice_id === choice.id;
                      const isCorrect =
                        item.correct_choice_id != null && choice.id === item.correct_choice_id;
                      const isWrong = isSelected && item.checked && item.is_correct === false;
                      const choiceClass = [
                        'attempt-choice',
                        isSelected ? 'selected' : '',
                        isCorrect ? 'correct' : '',
                        isWrong ? 'wrong' : '',
                      ]
                        .filter(Boolean)
                        .join(' ');
                      return (
                        <label key={choice.id} className={choiceClass}>
                          <input
                            type="radio"
                            className="choice-input"
                            name={`item-${item.id}`}
                            checked={isSelected}
                            disabled={item.checked || submitting || checkingItemId === item.id}
                            onChange={() => void handleSelectChoice(item, choice.id)}
                          />
                          <span className="choice-key" aria-hidden="true">
                            {choice.label}
                          </span>
                          <span className="sr-only">{choice.label}.</span>{' '}
                          <span className="attempt-choice-content">
                            <TextRuns
                              runs={choice.content}
                              images={choice.images}
                              imageUrl={attemptImageUrl(session.id, item.id)}
                            />
                            <QuestionImages
                              images={filterNonInlineImages(choice.images, choice.content)}
                              imageUrl={attemptImageUrl(session.id, item.id)}
                            />
                          </span>
                          {isCorrect && <span className="badge badge-ok">Đáp án đúng</span>}
                        </label>
                      );
                    })}
                  </div>

                  {session.mode === 'practice' && !item.checked && (
                    <div className="actions">
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={
                          !item.selected_choice_id ||
                          checkingItemId === item.id ||
                          saveState === 'saving' ||
                          submitting
                        }
                        onClick={() => void handleCheckItem(item)}
                      >
                        {checkingItemId === item.id ? 'Đang kiểm tra…' : 'Kiểm tra câu này'}
                      </button>
                    </div>
                  )}

                  {item.checked && item.explanation && item.explanation.length > 0 && (
                    <div className="attempt-explanation stack-sm">
                      <strong>Giải thích</strong>
                      <div>
                        <TextRuns
                          runs={item.explanation}
                          images={buildInlineImagesFromRuns(item.explanation)}
                          imageUrl={attemptImageUrl(session.id, item.id)}
                        />
                      </div>
                    </div>
                  )}
                </section>
              );
            })}
          </div>

          <aside className="attempt-nav" aria-label="Điều hướng câu hỏi">
            <strong>Đi tới câu</strong>
            {questionNav}
            <p className="field-hint tabular" style={{ margin: 0 }}>
              Đã chọn {answeredCount}/{session.items.length} câu
            </p>
            {navLegend}
          </aside>
        </div>
      </div>

      {navOpen && (
        <Modal title="Danh sách câu hỏi" variant="drawer" onClose={() => setNavOpen(false)}>
          {questionNav}
          <p className="field-hint tabular" style={{ margin: 0 }}>
            Đã chọn {answeredCount}/{session.items.length} câu
          </p>
          {navLegend}
        </Modal>
      )}
    </FocusShell>
  );
}
