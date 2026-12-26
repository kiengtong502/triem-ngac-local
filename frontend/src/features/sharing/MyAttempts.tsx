import { History } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, ApiError } from '../../api/client';
import type { components } from '../../api/types';

export default function MyAttempts() {
  const [rows, setRows] = useState<components['schemas']['MyAttemptSummary'][]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    api<components['schemas']['MyAttemptSummary'][]>('/api/v1/my/attempts')
      .then((value) => {
        if (active) setRows(value);
      })
      .catch((reason: unknown) => {
        if (active) {
          setError(
            reason instanceof ApiError ? reason.message : 'Không thể tải lịch sử. Vui lòng thử lại.',
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reload]);

  const inProgressCount = rows.filter((row) => row.state === 'in_progress').length;
  const completedCount = rows.length - inProgressCount;

  const groups: Array<{
    key: string;
    title: string;
    items: components['schemas']['MyAttemptSummary'][];
    maxScore: number | null;
  }> = [];
  const groupMap = new Map<string, (typeof groups)[number]>();
  for (const row of rows) {
    const key = row.exam_id || row.exam_title;
    let group = groupMap.get(key);
    if (!group) {
      group = { key, title: row.exam_title, items: [], maxScore: null };
      groupMap.set(key, group);
      groups.push(group);
    }
    group.items.push(row);
    if (row.state !== 'in_progress' && row.show_score && row.score != null) {
      group.maxScore = group.maxScore == null ? row.score : Math.max(group.maxScore, row.score);
    }
  }

  return (
    <section className="stack" aria-label="Lượt làm của tôi">
      <div className="page-head">
        <div>
          <h1>Lượt làm của tôi</h1>
        </div>
      </div>

      {loading ? (
        <div className="surface" role="status" aria-label="Đang tải lịch sử lượt làm">
          <div className="loading-line" />
          <div className="loading-line" />
          <p className="muted" style={{ margin: 0 }}>
            Đang tải lịch sử lượt làm…
          </p>
        </div>
      ) : error ? (
        <div className="surface stack-sm">
          <p role="alert" className="notice error" style={{ margin: 0 }}>
            {error}
          </p>
          <div className="actions">
            <button
              className="btn"
              type="button"
              onClick={() => setReload((value) => value + 1)}
            >
              Thử lại
            </button>
          </div>
        </div>
      ) : rows.length === 0 ? (
        <div className="surface empty">
          <History size={36} strokeWidth={1.75} aria-hidden="true" />
          <h2>Bạn chưa có lượt làm nào.</h2>
          <p className="muted">
            Mở một đề trong kho câu hỏi hoặc qua link chia sẻ để bắt đầu.
          </p>
          <div className="actions" style={{ justifyContent: 'center' }}>
            <Link to="/banks" className="btn btn-primary">
              Mở kho câu hỏi
            </Link>
          </div>
        </div>
      ) : (
        <>
          <div className="metric-strip metric-strip-3">
            <div>
              <strong>{rows.length}</strong>
              <span>Tổng số lượt</span>
            </div>
            <div>
              <strong>{inProgressCount}</strong>
              <span>Đang làm</span>
            </div>
            <div>
              <strong>{completedCount}</strong>
              <span>Đã hoàn thành</span>
            </div>
          </div>

          {groups.map((group) => (
            <div key={group.key} className="surface attempt-group">
              <div className="attempt-group-head">
                <h2>{group.title}</h2>
                <div className="attempt-group-meta muted tabular">
                  <span>{group.items.length} lượt</span>
                  {group.maxScore != null && <span>Cao nhất: {group.maxScore}</span>}
                </div>
              </div>
              <ul className="attempt-list">
                {group.items.map((row) => {
                  const stateBadge =
                    row.state === 'in_progress'
                      ? 'badge-warn'
                      : row.state === 'expired_submitted'
                        ? 'badge-warn'
                        : 'badge-ok';
                  const stateText =
                    row.state === 'in_progress'
                      ? 'Đang làm'
                      : row.state === 'expired_submitted'
                        ? 'Hết giờ'
                        : 'Đã nộp';

                  return (
                    <li key={row.id} className="attempt-row">
                      <div className="attempt-row-main stack-sm">
                        <div className="actions">
                          <span className={`badge ${stateBadge}`}>{stateText}</span>
                          {row.draw_round != null && (
                            <span className="badge tabular">Vòng ôn {row.draw_round}</span>
                          )}
                        </div>
                        <p className="muted tabular attempt-row-meta" style={{ margin: 0 }}>
                          <span className="attempt-meta-summary">
                            {row.mode === 'exam' ? 'Kiểm tra' : 'Luyện tập'} · {row.total_questions}{' '}
                            câu
                          </span>
                          <span className="attempt-meta-sep" aria-hidden="true">
                            {' '}
                            ·{' '}
                          </span>
                          <span className="attempt-meta-time">
                            Bắt đầu:{' '}
                            <time dateTime={row.started_at}>
                              {new Date(row.started_at).toLocaleString('vi-VN')}
                            </time>
                          </span>
                          {row.submitted_at && (
                            <>
                              <span className="attempt-meta-sep" aria-hidden="true">
                                {' '}
                                ·{' '}
                              </span>
                              <span className="attempt-meta-time">
                                Kết thúc:{' '}
                                <time dateTime={row.submitted_at}>
                                  {new Date(row.submitted_at).toLocaleString('vi-VN')}
                                </time>
                              </span>
                            </>
                          )}
                        </p>
                      </div>

                      <div className="attempt-row-actions">
                        {row.state !== 'in_progress' && row.show_score && row.score != null && (
                          <span className="attempt-row-score tabular">Điểm: {row.score}</span>
                        )}
                        <Link
                          className={`btn btn-sm${row.state === 'in_progress' ? ' btn-primary' : ''}`}
                          to={`/attempts/${encodeURIComponent(row.id)}${row.state === 'in_progress' ? '' : '/result'}`}
                          state={{ returnTo: '/my-attempts' }}
                        >
                          {row.state === 'in_progress' ? 'Tiếp tục làm bài' : 'Xem kết quả'}
                        </Link>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </>
      )}
    </section>
  );
}
