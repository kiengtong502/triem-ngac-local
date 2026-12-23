import type { components } from '../../api/types';

export const RESTART_CONFIRMATION =
  'Bắt đầu vòng ôn mới? Câu cũ sẽ xuất hiện lại; lịch sử và giới hạn lượt vẫn giữ nguyên.';

export default function DrawProgress({
  progress,
}: {
  progress: components['schemas']['NonRepeatingProgress'];
}) {
  const total = Math.max(1, progress.pool_total);
  const percent = Math.min(100, Math.max(0, Math.round((progress.seen_count / total) * 100)));

  return (
    <div className="draw-progress" role="status" aria-live="polite">
      <div className="draw-progress-head">
        <span className="muted tabular" style={{ margin: 0 }}>
          {progress.repeat_wrong_in_round
            ? `Vòng ôn ${progress.round_number} · Đã làm đúng ${progress.seen_count} / ${progress.pool_total} câu`
            : `Vòng ôn ${progress.round_number} · Đã gặp ${progress.seen_count}/${progress.pool_total} câu`}
        </span>
        <span className="mono tabular" style={{ fontSize: 12, color: 'var(--text-2)' }}>
          {percent}%
        </span>
      </div>
      <div className="draw-progress-bar" aria-hidden="true">
        <span style={{ width: `${percent}%` }} />
      </div>
      {progress.remaining_count === 0 && !progress.has_active_attempt ? (
        <p style={{ margin: 0 }}>Bạn đã hoàn thành toàn bộ câu hỏi.</p>
      ) : (
        <p className="tabular" style={{ margin: 0 }}>
          {progress.repeat_wrong_in_round
            ? `Còn ${progress.remaining_count} câu cần ôn · Lượt tiếp theo: ${progress.next_attempt_count} câu`
            : `Còn ${progress.remaining_count} câu mới · Lượt tiếp theo: ${progress.next_attempt_count} câu`}
        </p>
      )}
      {progress.has_active_attempt && progress.remaining_count === 0 && (
        <p className="field-hint" style={{ margin: 0 }}>
          Hoàn thành lượt đang làm trước khi mở vòng ôn mới.
        </p>
      )}
    </div>
  );
}
