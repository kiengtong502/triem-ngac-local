import { useEffect, useState, type CSSProperties } from 'react';
import { Link, useParams } from 'react-router';
import { api, ApiError } from '../../api/client';
import type { components } from '../../api/types';
import QuestionImages, { ownerImageUrl } from '../../components/QuestionImages';
import { useOptionalAuth } from '../auth/AuthContext';
import {
  filterNonInlineImages,
  sanitizeInlineImageTokens,
  sanitizeUnmatchedInlineRuns,
} from '../library/inlineImages';
import { TextRuns } from '../library/TextRuns';

type Analytics = components['schemas']['ExamAnalyticsResponse'];

const percent = (value: number) => `${(value * 100).toFixed(1)}%`;

/** Thanh tỷ lệ thuần CSS: độ dài lấy từ biến --rate (0–100), không animate. */
function RateBar({ value, tone = 'accent' }: { value: number; tone?: 'accent' | 'ok' }) {
  const rate = Math.max(0, Math.min(100, value * 100));
  return (
    <span className="bar" aria-hidden="true">
      <span className={`bar-fill bar-${tone}`} style={{ '--rate': rate } as CSSProperties} />
    </span>
  );
}

export default function ExamAnalytics() {
  const { examId } = useParams();
  const auth = useOptionalAuth();
  const isLocalMode = auth?.authMode === 'local';
  const [includeCreator, setIncludeCreator] = useState(true);
  const effectiveIncludeCreator = isLocalMode ? true : includeCreator;
  const [data, setData] = useState<Analytics | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setData(null);
    setError('');
    api<Analytics>(`/api/v1/exams/${examId}/analytics?include_creator=${effectiveIncludeCreator}`)
      .then((value) => {
        if (active) setData(value);
      })
      .catch((reason: unknown) => {
        if (active) {
          setError(reason instanceof ApiError ? reason.message : 'Không thể tải thống kê.');
        }
      });
    return () => {
      active = false;
    };
  }, [examId, effectiveIncludeCreator]);

  return (
    <div className="stack analytics">
      <div className="page-head">
        <div>
          <h1>Thống kê đề</h1>
          {data && (
            <p className="muted" style={{ margin: 0 }}>
              {data.exam_title}
            </p>
          )}
        </div>
        <div className="actions">
          <Link className="btn" to={`/exams/${examId}`}>
            Chi tiết đề
          </Link>
        </div>
      </div>

      {!isLocalMode && (
        <label className="checkbox">
          <input
            type="checkbox"
            checked={includeCreator}
            onChange={(event) => setIncludeCreator(event.target.checked)}
          />
          <span>Bao gồm lượt tự làm của người tạo đề</span>
        </label>
      )}

      {error && (
        <p role="alert" className="notice error">
          {error}
        </p>
      )}

      {!data && !error && (
        <div className="surface" role="status" aria-label="Đang tải thống kê">
          <div className="loading-line" />
          <div className="loading-line" />
          <p className="muted" style={{ margin: 0 }}>
            Đang tải thống kê…
          </p>
        </div>
      )}

      {data && (
        <>
          <div className="metric-strip">
            <div>
              <strong>{data.completed_attempts}</strong>
              <span>Lượt hoàn thành</span>
            </div>
            <div>
              <strong>{data.average_score ?? '—'}</strong>
              <span>Điểm trung bình</span>
            </div>
            <div>
              <strong>
                {data.highest_score ?? '—'} / {data.lowest_score ?? '—'}
              </strong>
              <span>Cao nhất / Thấp nhất</span>
            </div>
            <div>
              <strong>
                {data.average_duration_seconds != null ? `${data.average_duration_seconds} giây` : '—'}
              </strong>
              <span>Thời gian trung bình</span>
            </div>
          </div>

          <section className="surface stack-sm">
            <h2>Lượt làm</h2>
            <p className="field-hint tabular" style={{ margin: 0 }}>
              <span>Tổng lượt: {data.total_attempts}</span> · Hoàn thành:{' '}
              {data.completed_attempts} · Đang làm: {data.in_progress_attempts}
            </p>
            <div className="table-wrap analytics-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Người làm</th>
                    <th>Trạng thái</th>
                    <th>Điểm</th>
                    <th>Thời gian</th>
                    <th>Chi tiết</th>
                  </tr>
                </thead>
                <tbody>
                  {data.attempts.map((a) => (
                    <tr key={a.id}>
                      <td>
                        {a.taker_label}
                        {a.is_creator_attempt && !isLocalMode ? ' (Người tạo đề)' : ''}
                      </td>
                      <td>
                        <span
                          className={`badge ${a.state === 'in_progress' ? 'badge-warn' : 'badge-ok'}`}
                        >
                          {a.state === 'in_progress'
                            ? 'Đang làm'
                            : a.state === 'expired_submitted'
                              ? 'Hết giờ'
                              : 'Đã nộp'}
                        </span>
                      </td>
                      <td className="tabular">{a.score ?? '—'}</td>
                      <td className="tabular">{a.duration_seconds} giây</td>
                      <td>
                        <Link to={`/attempts/${a.id}${a.state === 'in_progress' ? '' : '/result'}`}>
                          Xem chi tiết
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!data.attempts.length && (
              <p className="muted" style={{ margin: 0 }}>
                Chưa có lượt làm.
              </p>
            )}
          </section>

          <section className="surface stack-sm">
            <h2>Thống kê theo chương</h2>
            <div className="table-wrap analytics-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Chương</th>
                    <th>Số lượt gặp</th>
                    <th>Đúng</th>
                    <th>Sai</th>
                    <th>Chưa trả lời</th>
                    <th>Tỷ lệ đúng</th>
                  </tr>
                </thead>
                <tbody>
                  {data.chapter_stats.map((c) => (
                    <tr key={c.chapter_id ?? 'none'}>
                      <td>{c.chapter_title}</td>
                      <td className="tabular">{c.seen_count}</td>
                      <td className="tabular">{c.correct_count}</td>
                      <td className="tabular">{c.wrong_count}</td>
                      <td className="tabular">{c.unanswered_count}</td>
                      <td>
                        <span className="rate-cell">
                          <RateBar value={c.correct_rate} />
                          <span className="tabular">{percent(c.correct_rate)}</span>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="surface stack-sm">
            <h2>Thống kê theo câu</h2>
            <p className="field-hint" style={{ margin: 0 }}>
              Tính trên số lượt có câu hỏi này.
            </p>
            <div className="table-wrap analytics-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Câu hỏi</th>
                    <th>Chương</th>
                    <th>Số lượt gặp</th>
                    <th>Đúng / Sai / Chưa trả lời</th>
                    <th>Tỷ lệ đúng</th>
                    <th>Phân bố lựa chọn</th>
                  </tr>
                </thead>
                <tbody>
                  {data.question_stats.map((q) => {
                    const hasStemRuns = Boolean(q.stem && q.stem.length > 0);
                    const safeStemRuns = hasStemRuns
                      ? sanitizeUnmatchedInlineRuns(q.stem, q.stem_images)
                      : [];
                    return (
                      <tr key={q.question_id}>
                        <td className="analytics-question-cell">
                          <div>
                            Câu #{q.source_number ?? '—'}:{' '}
                            {hasStemRuns ? (
                              <TextRuns
                                runs={safeStemRuns}
                                images={q.stem_images}
                                imageUrl={ownerImageUrl}
                              />
                            ) : (
                              sanitizeInlineImageTokens(q.stem_preview, q.stem_images)
                            )}
                          </div>
                          <QuestionImages
                            images={filterNonInlineImages(q.stem_images, q.stem)}
                            imageUrl={ownerImageUrl}
                          />
                        </td>
                        <td>{q.chapter_title}</td>
                        <td className="tabular">{q.seen_count}</td>
                        <td className="tabular">
                          {q.correct_count} / {q.wrong_count} / {q.unanswered_count}
                        </td>
                        <td>
                          <span className="rate-cell">
                            <RateBar value={q.correct_rate} />
                            <span className="tabular">{percent(q.correct_rate)}</span>
                          </span>
                        </td>
                        <td>
                          <ul className="distribution">
                            {q.choice_distribution.map((c) => {
                              const hasChoiceRuns = Boolean(c.content && c.content.length > 0);
                              const safeChoiceRuns = hasChoiceRuns
                                ? sanitizeUnmatchedInlineRuns(c.content, c.images)
                                : [];
                              return (
                                <li key={c.choice_id} className="tabular">
                                  <span className="distribution-choice-line">
                                    {c.label}.{' '}
                                    {hasChoiceRuns ? (
                                      <TextRuns
                                        runs={safeChoiceRuns}
                                        images={c.images}
                                        imageUrl={ownerImageUrl}
                                      />
                                    ) : (
                                      sanitizeInlineImageTokens(c.content_preview, c.images)
                                    )}
                                    {c.is_correct ? ' (Đáp án đúng)' : ''}: {c.selected_count}
                                  </span>
                                  <QuestionImages
                                    images={filterNonInlineImages(c.images, c.content)}
                                    imageUrl={ownerImageUrl}
                                  />
                                  <RateBar
                                    value={q.seen_count > 0 ? c.selected_count / q.seen_count : 0}
                                    tone={c.is_correct ? 'ok' : 'accent'}
                                  />
                                </li>
                              );
                            })}
                          </ul>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
