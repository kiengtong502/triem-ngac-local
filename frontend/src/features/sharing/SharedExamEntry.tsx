import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, ApiError } from '../../api/client';
import type { components } from '../../api/types';
import { useAuth } from '../auth/AuthContext';
import DrawProgress, { RESTART_CONFIRMATION } from '../attempts/DrawProgress';

type SharedExamInfo = components['schemas']['SharedExamInfo'];
type AttemptSessionView = components['schemas']['AttemptSessionView'];
type StartSharedAttemptRequest = components['schemas']['StartSharedAttemptRequest'];

export default function SharedExamEntry() {
  const { token = '' } = useParams();
  const auth = useAuth();
  const navigate = useNavigate();
  const [info, setInfo] = useState<SharedExamInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const endpoint = `/api/v1/shared/${encodeURIComponent(token)}`;

  function message(reason: unknown) {
    if (reason instanceof ApiError && reason.status === 404) {
      return 'Link không hợp lệ, đã tắt hoặc đã được thay thế.';
    }
    if (reason instanceof ApiError && reason.status === 409) {
      return 'Không thể mở lượt làm. Bạn có thể đã hết lượt hoặc đề không còn khả dụng.';
    }
    return reason instanceof ApiError
      ? reason.message
      : 'Không thể tải đề chia sẻ. Vui lòng thử lại.';
  }

  useEffect(() => {
    let active = true;
    setInfo(null);
    setLoading(true);
    setError('');
    if (auth.loading) return () => { active = false; };
    api<SharedExamInfo>(endpoint)
      .then((value) => {
        if (active) setInfo(value);
      })
      .catch((reason: unknown) => {
        if (active) setError(message(reason));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [endpoint, auth.loading, auth.user?.id, reload]);

  useEffect(() => {
    setName('');
  }, [endpoint, auth.user?.id]);

  async function start(event: FormEvent) {
    event.preventDefault();
    if (!info || starting) return;
    setError('');
    if (info.access_mode === 'name_required' && !name.trim()) {
      setError('Vui lòng nhập tên người làm.');
      return;
    }
    const restart = info.draw_progress?.remaining_count === 0 && !info.has_active_attempt;
    if (
      restart &&
      (!info.draw_progress?.can_start_new_round || !window.confirm(RESTART_CONFIRMATION))
    ) {
      return;
    }
    setStarting(true);
    try {
      const body: StartSharedAttemptRequest =
        info.access_mode === 'name_required' ? { taker_display_name: name.trim() } : {};
      if (restart) body.restart_after_round = info.draw_progress!.round_number;
      const session = await api<AttemptSessionView>(`${endpoint}/attempts`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      await navigate(`/attempts/${session.id}`, {
        state: { returnTo: `/s/${encodeURIComponent(token)}`, initialSession: session },
      });
    } catch (reason: unknown) {
      setError(message(reason));
      if (info.draw_progress) {
        try {
          setInfo(await api<SharedExamInfo>(endpoint));
        } catch {
          setInfo(null);
        }
      }
    } finally {
      setStarting(false);
    }
  }

  if (loading) {
    return (
      <div className="focused-entry">
        <div className="surface" role="status" aria-label="Đang tải đề chia sẻ">
          <div className="loading-line" />
          <div className="loading-line" />
          <p className="muted" style={{ margin: 0 }}>
            Đang tải đề chia sẻ…
          </p>
        </div>
      </div>
    );
  }

  const loginRequired = info?.access_mode === 'login_required' && !info.is_authenticated;
  const exhausted =
    info && !info.has_active_attempt && info.max_attempts != null && info.used_attempts >= info.max_attempts;

  return (
    <div className="focused-entry stack">
      {info && (
        <>
          <div className="page-head" style={{ marginBottom: 0 }}>
            <div>
              <h1>{info.exam_title}</h1>
              <p className="muted">Xem thông tin đề trước khi bắt đầu.</p>
            </div>
          </div>

          <section className="surface stack" aria-label="Thông tin đề chia sẻ">
            <div className="stat-row">
              <div className="stat-box">
                <div className="stat-num tabular">{info.total_questions}</div>
                <div className="stat-lbl">Câu hỏi</div>
              </div>
              <div className="stat-box">
                <div className="stat-num tabular">
                  {info.duration_minutes != null ? `${info.duration_minutes}′` : '∞'}
                </div>
                <div className="stat-lbl">
                  {info.duration_minutes != null ? 'Thời gian làm bài' : 'Không giới hạn giờ'}
                </div>
              </div>
              <div className="stat-box">
                <div className="stat-num">{info.mode === 'exam' ? 'Thi thử' : 'Tự ôn'}</div>
                <div className="stat-lbl">
                  {info.draw_progress
                    ? `Vòng ôn ${info.draw_progress.round_number}`
                    : 'Chế độ làm bài'}
                </div>
              </div>
            </div>

            <div className="notice">
              <span>
                {info.mode === 'exam' ? 'Thi thử · chấm sau khi nộp.' : 'Tự ôn tập · kiểm tra từng câu.'}{' '}
                Kết quả: {info.show_score ? 'hiện điểm' : 'ẩn điểm'},{' '}
                {info.show_correct_answers ? 'hiện đáp án' : 'ẩn đáp án'},{' '}
                {info.show_explanation ? 'hiện giải thích' : 'ẩn giải thích'}.
              </span>
              {info.max_attempts != null && (
                <span className="tabular" style={{ display: 'block', marginTop: 4 }}>
                  Đã dùng {info.used_attempts}/{info.max_attempts} lượt.
                </span>
              )}
            </div>

            {info.draw_progress && <DrawProgress progress={info.draw_progress} />}

            {loginRequired ? (
              <div className="stack-sm">
                <p className="muted" style={{ margin: 0 }}>
                  Đề yêu cầu đăng nhập tài khoản trước khi bắt đầu.
                </p>
                <div className="actions">
                  <Link
                    className="btn btn-primary"
                    to={`/login?returnTo=${encodeURIComponent(`/s/${encodeURIComponent(token)}`)}`}
                  >
                    Đăng nhập để làm bài
                  </Link>
                </div>
              </div>
            ) : (
              <form className="stack" onSubmit={start}>
                {info.access_mode === 'login_required' && info.current_user_name && (
                  <p className="muted" style={{ margin: 0 }}>
                    Đang đăng nhập: <strong>{info.current_user_name}</strong>
                  </p>
                )}

                {info.access_mode !== 'login_required' && (
                  <p className="muted" style={{ margin: 0 }}>
                    {info.access_mode === 'anonymous'
                      ? 'Làm bài ẩn danh, không cần nhập tên. Giới hạn lượt tính theo trình duyệt này.'
                      : 'Giới hạn lượt tính theo trình duyệt này.'}
                  </p>
                )}

                {info.access_mode === 'name_required' && (
                  <div className="field">
                    <label htmlFor="taker-name">Tên người làm</label>
                    <input
                      className="input"
                      id="taker-name"
                      value={name}
                      maxLength={200}
                      disabled={starting}
                      onChange={(event) => setName(event.target.value)}
                    />
                  </div>
                )}

                {exhausted ? (
                  <p role="status" className="notice warn" style={{ margin: 0 }}>
                    Bạn đã dùng hết lượt làm bài.
                  </p>
                ) : info.draw_progress?.remaining_count === 0 &&
                  !info.has_active_attempt &&
                  !info.draw_progress.can_start_new_round ? null : (
                  <div className="actions">
                    <button className="btn btn-primary" type="submit" disabled={starting}>
                      {starting
                        ? 'Đang mở lượt…'
                        : info.has_active_attempt
                          ? 'Tiếp tục làm bài'
                          : info.draw_progress?.remaining_count === 0
                            ? 'Bắt đầu vòng ôn mới'
                            : 'Bắt đầu làm bài'}
                    </button>
                  </div>
                )}
              </form>
            )}
          </section>
        </>
      )}

      {error && (
        <div role="alert" className="notice error">
          <span>{error}</span>
        </div>
      )}

      {!info && (
        <div className="actions">
          <button className="btn" type="button" onClick={() => setReload((value) => value + 1)}>
            Thử lại
          </button>
        </div>
      )}
    </div>
  );
}
