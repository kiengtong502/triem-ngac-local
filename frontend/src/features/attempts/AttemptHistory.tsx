import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, ApiError } from '../../api/client';
import type { components } from '../../api/types';

type AttemptSummary = components['schemas']['AttemptSummary'];

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('vi-VN');
}

function stateLabel(state: AttemptSummary['state']): { text: string; badgeClass: string } {
  if (state === 'in_progress') return { text: 'Đang làm', badgeClass: 'badge-warn' };
  if (state === 'expired_submitted') return { text: 'Hết giờ tự nộp', badgeClass: 'badge-err' };
  return { text: 'Đã nộp', badgeClass: 'badge-ok' };
}

export default function AttemptHistory({ examId }: { examId: string }) {
  const [attempts, setAttempts] = useState<AttemptSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAttempts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api<AttemptSummary[]>(`/api/v1/exams/${examId}/attempts`);
      setAttempts(data);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Không thể tải lịch sử lượt làm.');
    } finally {
      setLoading(false);
    }
  }, [examId]);

  useEffect(() => {
    void loadAttempts();
  }, [loadAttempts]);

  return (
    <section className="surface stack-sm" aria-label="Lịch sử lượt làm">
      <div className="section-head" style={{ margin: 0 }}>
        <h2>Lịch sử lượt làm ({attempts.length})</h2>
        <button type="button" className="btn btn-sm" onClick={() => void loadAttempts()}>
          <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
          Làm mới
        </button>
      </div>

      {error && (
        <div role="alert" className="notice error">
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <p className="muted" style={{ margin: 0 }}>
          Đang tải lịch sử lượt làm…
        </p>
      ) : attempts.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          Chưa có lượt làm nào cho đề này.
        </p>
      ) : (
        <div className="table-wrap">
          <table className="history-table">
            <thead>
              <tr>
                <th>Lượt</th>
                <th>Trạng thái</th>
                <th>Bắt đầu</th>
                <th>Nộp bài</th>
                <th>Điểm</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {attempts.map((attempt, index) => {
                const badge = stateLabel(attempt.state);
                return (
                  <tr key={attempt.id}>
                    <td className="tabular">
                      #{attempts.length - index}
                      {attempt.draw_round != null && <span> · Vòng {attempt.draw_round}</span>}
                    </td>
                    <td>
                      <span className={`badge ${badge.badgeClass}`}>{badge.text}</span>
                    </td>
                    <td className="tabular">{formatDateTime(attempt.started_at)}</td>
                    <td className="tabular">{formatDateTime(attempt.submitted_at)}</td>
                    <td className="tabular">
                      {attempt.state === 'in_progress'
                        ? '—'
                        : attempt.show_score && attempt.score !== null
                          ? `${attempt.score}/10 (${attempt.correct_count ?? 0}/${attempt.total_questions})`
                          : 'Ẩn điểm'}
                    </td>
                    <td>
                      {attempt.state === 'in_progress' ? (
                        <Link to={`/attempts/${attempt.id}`} className="btn btn-sm btn-primary">
                          Tiếp tục
                        </Link>
                      ) : (
                        <Link to={`/attempts/${attempt.id}/result`} className="btn btn-sm">
                          Xem kết quả
                        </Link>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
