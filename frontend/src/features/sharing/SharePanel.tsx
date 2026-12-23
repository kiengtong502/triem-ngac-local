import { Copy, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../api/client';
import type { components } from '../../api/types';

export default function SharePanel({ examId }: { examId: string }) {
  const [link, setLink] = useState<components['schemas']['ShareLinkView'] | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  const endpoint = `/api/v1/exams/${encodeURIComponent(examId)}/share-link`;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setLink(null);
    api<components['schemas']['ShareLinkView'] | null>(endpoint)
      .then((value) => {
        if (active) setLink(value);
      })
      .catch((reason: unknown) => {
        if (active) {
          setError(reason instanceof ApiError ? reason.message : 'Không thể tải link chia sẻ.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [endpoint, reload]);

  async function change(kind: 'create' | 'toggle' | 'rotate') {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const body:
        | components['schemas']['CreateShareLinkRequest']
        | components['schemas']['ToggleShareLinkRequest'] =
        kind === 'toggle' ? { is_active: !link?.is_active } : { rotate: kind === 'rotate' };
      setLink(
        await api<components['schemas']['ShareLinkView']>(endpoint, {
          method: kind === 'toggle' ? 'PATCH' : 'POST',
          body: JSON.stringify(body),
        }),
      );
    } catch (reason: unknown) {
      setError(
        reason instanceof ApiError
          ? reason.message
          : 'Không thể cập nhật link chia sẻ. Vui lòng thử lại.',
      );
    } finally {
      setBusy(false);
    }
  }

  const url = link ? `${window.location.origin}/s/${encodeURIComponent(link.token)}` : '';

  async function copy() {
    setNotice('');
    setError('');
    try {
      await navigator.clipboard.writeText(url);
      setNotice('Đã sao chép link.');
    } catch {
      setError('Không thể sao chép. Vui lòng chọn và sao chép link bên dưới.');
    }
  }

  return (
    <section className="surface stack" aria-label="Chia sẻ đề">
      <div className="section-head" style={{ margin: 0 }}>
        <h2>Link mở đề</h2>
        {link && (
          <span className={`badge ${link.is_active ? 'badge-ok' : 'badge-warn'}`}>
            {link.is_active ? 'Link đang bật' : 'Link đang tắt'}
          </span>
        )}
      </div>

      {loading ? (
        <p role="status" className="muted" style={{ margin: 0 }}>
          Đang tải link chia sẻ…
        </p>
      ) : (
        <>
          {link ? (
            <>
              <div className="field">
                <label htmlFor="share-url">Link chia sẻ</label>
                <input
                  className="input share-url mono"
                  id="share-url"
                  value={url}
                  readOnly
                />
              </div>
              <div className="actions">
                <button
                  className="btn btn-primary"
                  type="button"
                  onClick={copy}
                  disabled={busy}
                >
                  <Copy size={16} strokeWidth={1.75} aria-hidden="true" />
                  Sao chép link
                </button>
                <button
                  className="btn"
                  type="button"
                  onClick={() => void change('toggle')}
                  disabled={busy}
                >
                  {link.is_active ? 'Tắt link' : 'Bật link'}
                </button>
                <button
                  className="btn"
                  type="button"
                  onClick={() => void change('rotate')}
                  disabled={busy}
                >
                  <RefreshCw size={16} strokeWidth={1.75} aria-hidden="true" />
                  Đổi link
                </button>
              </div>
              <p className="field-hint" style={{ margin: 0 }}>
                Đổi link sẽ vô hiệu hóa link cũ.
              </p>
            </>
          ) : (
            !error && (
              <div className="stack-sm">
                <p className="muted" style={{ margin: 0 }}>
                  Chưa có link chia sẻ.
                </p>
                <div className="actions">
                  <button
                    className="btn btn-primary"
                    type="button"
                    disabled={busy}
                    onClick={() => void change('create')}
                  >
                    Tạo link chia sẻ
                  </button>
                </div>
              </div>
            )
          )}
          {busy && (
            <p role="status" className="field-hint" style={{ margin: 0 }}>
              Đang cập nhật link…
            </p>
          )}
          {notice && (
            <p role="status" className="notice success" style={{ margin: 0 }}>
              {notice}
            </p>
          )}
        </>
      )}

      {error && (
        <div className="stack-sm">
          <p role="alert" className="notice error" style={{ margin: 0 }}>
            {error}
          </p>
          {!link && (
            <div className="actions">
              <button className="btn" type="button" onClick={() => setReload((value) => value + 1)}>
                Thử lại
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
