import { Lock, RotateCcw } from 'lucide-react';
import { LayoutGroup, motion, useReducedMotion } from 'motion/react';
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { api, ApiError } from '../../api/client';
import type { components } from '../../api/types';
import QuestionImages, { attemptImageUrl } from '../../components/QuestionImages';
import { useOptionalAuth } from '../auth/AuthContext';
import { buildInlineImagesFromRuns, filterNonInlineImages } from '../library/inlineImages';
import { TextRuns } from '../library/TextRuns';
import { isCompactChoiceGrid } from './choiceLayout';
import { returnDestination } from './returnDestination';

const TAB_EASE = [0.22, 1, 0.36, 1] as const;

type AttemptResultView = components['schemas']['AttemptResultView'];
type AttemptSessionView = components['schemas']['AttemptSessionView'];

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins === 0) return `${secs} giây`;
  return `${mins} phút ${secs} giây`;
}

function returnLabel(destination: string): string {
  if (destination === '/my-attempts') return 'Lượt làm của tôi';
  if (/^\/banks\/[A-Za-z0-9-]+\/exams$/.test(destination)) return 'Quay lại danh sách đề';
  if (/^\/exams\/[A-Za-z0-9-]+$/.test(destination)) return 'Quay lại trang đề';
  return 'Quay lại đề chia sẻ';
}

export default function AttemptResult() {
  const { attemptId } = useParams();
  return <AttemptResultSession key={attemptId} />;
}

function AttemptResultSession() {
  const { attemptId = '' } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const auth = useOptionalAuth();
  const isLocalMode = auth?.authMode === 'local';
  const reducedMotion = useReducedMotion();
  const segTransition = {
    duration: reducedMotion ? 0 : 0.22,
    ease: TAB_EASE,
  };
  const returnTo = returnDestination(location.state);
  const [ownerAttemptId, setOwnerAttemptId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'taker' | 'creator'>('taker');
  const [result, setResult] = useState<AttemptResultView | null>(null);
  const [loading, setLoading] = useState(true);
  const [retryingWrong, setRetryingWrong] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setOwnerAttemptId(null);
    if (result?.id !== attemptId) return;
    api<components['schemas']['AttemptSummary'][]>(`/api/v1/exams/${result.exam_id}/attempts`)
      .then((rows) => {
        if (
          active &&
          rows.some((row) => row.id === attemptId && row.exam_id === result.exam_id)
        ) {
          setOwnerAttemptId(attemptId);
        }
      })
      .catch(() => {
        /* Owner-only metadata is unavailable to ordinary takers. */
      });
    return () => {
      active = false;
    };
  }, [attemptId, result?.id, result?.exam_id]);

  const isOwner = ownerAttemptId === attemptId;

  useEffect(() => {
    if (!attemptId) return;
    let active = true;
    setLoading(true);
    setError(null);
    const endpoint =
      viewMode === 'creator'
        ? `/api/v1/attempts/${attemptId}/creator-result`
        : `/api/v1/attempts/${attemptId}/result`;

    api<AttemptResultView>(endpoint)
      .then((data) => {
        if (active) setResult(data);
      })
      .catch((err: unknown) => {
        if (active) {
          setError(err instanceof ApiError ? err.message : 'Không thể tải kết quả lượt làm.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [attemptId, viewMode]);

  const retryWrongCount = result?.retry_wrong_count ?? 0;
  const canRetryWrong = Boolean(result?.can_retry_wrong) && retryWrongCount > 0;

  async function handleRetryWrong() {
    if (!result || retryingWrong) return;
    setError(null);
    setRetryingWrong(true);
    try {
      const nextSession = await api<AttemptSessionView>(
        `/api/v1/attempts/${result.id}/retry-wrong`,
        { method: 'POST' },
      );
      navigate(`/attempts/${nextSession.id}`, {
        state: returnTo
          ? { returnTo, initialSession: nextSession }
          : { initialSession: nextSession },
      });
    } catch (err: unknown) {
      setError(
        err instanceof ApiError ? err.message : 'Không thể tạo lượt làm lại các câu sai.',
      );
    } finally {
      setRetryingWrong(false);
    }
  }

  if (loading && !result) {
    return (
      <div className="surface result-wrap" role="status" aria-label="Đang tải kết quả">
        <div className="loading-line" />
        <div className="loading-line" />
        <p className="muted" style={{ margin: 0 }}>
          Đang tải kết quả…
        </p>
      </div>
    );
  }

  return (
    <div className="stack result-wrap">
      <div className="page-head">
        <div className="stack-sm">
          <div className="actions">
            <h1>{result?.exam_title ?? 'Kết quả làm bài'}</h1>
            {result && (
              <span
                className={`badge ${result.state === 'expired_submitted' ? 'badge-warn' : 'badge-ok'}`}
              >
                {result.state === 'expired_submitted' ? 'Hết giờ tự nộp' : 'Đã nộp'}
              </span>
            )}
          </div>
          {result && (
            <p className="muted tabular" style={{ margin: 0 }}>
              {result.mode === 'practice' ? 'Luyện tập' : 'Kiểm tra'} · Tổng {result.total_questions}{' '}
              câu · Thời gian làm: {formatDuration(result.duration_seconds)}
              {result.draw_round != null && ` · Vòng ôn ${result.draw_round}`}
            </p>
          )}
        </div>

        <div className="actions">
          {canRetryWrong && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={retryingWrong}
              onClick={() => void handleRetryWrong()}
            >
              <RotateCcw size={16} strokeWidth={1.75} aria-hidden="true" />
              {retryingWrong ? 'Đang tạo lượt ôn…' : `Làm lại ${retryWrongCount} câu sai`}
            </button>
          )}
          {returnTo ? (
            <Link
              className={canRetryWrong ? 'btn' : 'btn btn-primary'}
              to={returnTo}
            >
              {returnLabel(returnTo)}
            </Link>
          ) : result && isOwner ? (
            <Link
              to={`/exams/${result.exam_id}`}
              className={canRetryWrong ? 'btn' : 'btn btn-primary'}
            >
              Quay lại trang đề
            </Link>
          ) : isLocalMode ? (
            <Link className={canRetryWrong ? 'btn' : 'btn btn-primary'} to="/banks">
              Kho câu hỏi
            </Link>
          ) : !auth?.loading ? (
            <Link className="btn" to="/login">
              Đăng nhập
            </Link>
          ) : null}
        </div>
      </div>

      {isOwner && (
        <LayoutGroup id="attempt-result-view-tabs">
          <nav className="bank-tabs" role="tablist" aria-label="Góc nhìn kết quả">
            <button
              type="button"
              role="tab"
              className="seg-btn"
              aria-selected={viewMode === 'taker'}
              onClick={() => setViewMode('taker')}
            >
              {viewMode === 'taker' && (
                <motion.span
                  layoutId="attempt-result-view-pill"
                  className="seg-indicator seg-indicator-pill"
                  transition={segTransition}
                  aria-hidden="true"
                />
              )}
              <span className="seg-label">Góc nhìn người làm</span>
            </button>
            <button
              type="button"
              role="tab"
              className="seg-btn"
              aria-selected={viewMode === 'creator'}
              onClick={() => setViewMode('creator')}
            >
              {viewMode === 'creator' && (
                <motion.span
                  layoutId="attempt-result-view-pill"
                  className="seg-indicator seg-indicator-pill"
                  transition={segTransition}
                  aria-hidden="true"
                />
              )}
              <span className="seg-label">Góc nhìn người tạo đề</span>
            </button>
          </nav>
        </LayoutGroup>
      )}

      {error && (
        <div role="alert" className="notice error">
          <span>{error}</span>
        </div>
      )}

      {result && (
        <>
          <section aria-label="Tóm tắt kết quả">
            {result.show_score && result.score !== null ? (
              <div className="result-summary stack">
                <div>
                  <span className="badge badge-ok">Kết quả bài làm</span>
                  <strong className="result-score tabular" data-testid="result-score">
                    Điểm: {result.score}/10
                  </strong>
                </div>
                <div className="metric-strip metric-strip-3">
                  <div>
                    <strong>{result.correct_count ?? 0}</strong>
                    <span>Đúng</span>
                  </div>
                  <div>
                    <strong>{result.wrong_count ?? 0}</strong>
                    <span>Sai</span>
                  </div>
                  <div>
                    <strong>{result.unanswered_count ?? 0}</strong>
                    <span>Bỏ trống</span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="result-hidden">
                <Lock size={36} strokeWidth={1.75} aria-hidden="true" />
                <h2 style={{ margin: '8px 0 4px' }}>Đề này đang ẩn điểm.</h2>
                <p className="muted" style={{ margin: 0 }}>
                  Người tạo đề không bật hiển thị điểm cho lượt làm này.
                </p>
              </div>
            )}
          </section>

          <div className="q-stream">
            {result.items.map((item, index) => {
              const questionNumber = index + 1;
              return (
                <section
                  key={item.id}
                  className="q-doc-card question-card stack-sm"
                  aria-label={`Kết quả câu ${questionNumber}`}
                >
                  <div className="q-doc-top">
                    <strong className="tabular">Câu {questionNumber}</strong>
                    <div className="actions">
                      {item.selected_choice_id === null && (
                        <span className="badge badge-warn">Bỏ trống</span>
                      )}
                      {item.is_correct === true && <span className="badge badge-ok">Đúng</span>}
                      {item.is_correct === false && item.selected_choice_id !== null && (
                        <span className="badge badge-err">Sai</span>
                      )}
                    </div>
                  </div>

                  <div className="attempt-stem">
                    <TextRuns
                      runs={item.stem}
                      images={item.stem_images}
                      imageUrl={attemptImageUrl(result.id, item.id)}
                    />
                    <QuestionImages
                      images={filterNonInlineImages(item.stem_images, item.stem)}
                      imageUrl={attemptImageUrl(result.id, item.id)}
                    />
                  </div>

                  <ul
                    className={
                      isCompactChoiceGrid(item.choices)
                        ? 'clean-choices choice-list-grid'
                        : 'clean-choices stack-sm'
                    }
                  >
                    {item.choices.map((choice) => {
                      const isSelected = item.selected_choice_id === choice.id;
                      const isCorrect =
                        item.correct_choice_id != null && choice.id === item.correct_choice_id;
                      const isWrong = isSelected && item.is_correct === false;
                      const choiceClass = [
                        'attempt-choice',
                        isSelected ? 'selected' : '',
                        isCorrect ? 'correct' : '',
                        isWrong ? 'wrong' : '',
                      ]
                        .filter(Boolean)
                        .join(' ');
                      return (
                        <li key={choice.id} className={choiceClass}>
                          <span className="choice-key" aria-hidden="true">
                            {choice.label}
                          </span>
                          <span className="sr-only">{choice.label}.</span>{' '}
                          <span className="attempt-choice-content">
                            <TextRuns
                              runs={choice.content}
                              images={choice.images}
                              imageUrl={attemptImageUrl(result.id, item.id)}
                            />
                            <QuestionImages
                              images={filterNonInlineImages(choice.images, choice.content)}
                              imageUrl={attemptImageUrl(result.id, item.id)}
                            />
                          </span>
                          {(isSelected || isCorrect) && (
                            <span className="actions">
                              {isSelected && <span className="badge">Bạn chọn</span>}
                              {isCorrect && !isSelected && <span className="badge badge-ok">Đáp án đúng</span>}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>

                  {item.explanation && item.explanation.length > 0 && (
                    <div className="attempt-explanation stack-sm">
                      <strong>Giải thích</strong>
                      <div>
                        <TextRuns
                          runs={item.explanation}
                          images={buildInlineImagesFromRuns(item.explanation)}
                          imageUrl={attemptImageUrl(result.id, item.id)}
                        />
                      </div>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
