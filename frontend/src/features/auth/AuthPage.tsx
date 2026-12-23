import { Eye, EyeOff } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { ApiError } from '../../api/client';
import type { components } from '../../api/types';
import { useAuth } from './AuthContext';

function safeReturn(value: string | null): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u0020]/.test(value)) return '/banks';
  try {
    const url = new URL(value, window.location.origin);
    if (url.origin !== window.location.origin || ['/login', '/register'].includes(url.pathname)) return '/banks';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '/banks';
  }
}

function passwordStrength(value: string): number {
  if (!value) return 0;
  return Math.min(
    4,
    (value.length >= 8 ? 1 : 0) +
      (value.length >= 12 ? 1 : 0) +
      (/\d/.test(value) ? 1 : 0) +
      (/[^\p{L}\d]/u.test(value) ? 1 : 0),
  );
}

export default function AuthPage(): React.JSX.Element {
  const auth = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const registering = location.pathname === '/register';
  const destination = safeReturn(new URLSearchParams(location.search).get('returnTo'));

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setError('');
    setShowPassword(false);
  }, [registering]);

  const strength = passwordStrength(password);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setError('');
    if (!email.trim() || !password || (registering && !name.trim())) {
      setError('Vui lòng nhập đầy đủ thông tin.');
      return;
    }
    if (registering && (password.length < 8 || password.length > 1024)) {
      setError('Mật khẩu cần từ 8 đến 1024 ký tự.');
      return;
    }

    setSubmitting(true);
    try {
      const credentials: components['schemas']['LoginRequest'] = { email: email.trim(), password };
      if (registering) {
        const body: components['schemas']['RegisterRequest'] = { ...credentials, display_name: name.trim() };
        await auth.register(body);
      } else {
        await auth.login(credentials);
      }
      await navigate(destination, { replace: true });
    } catch (reason: unknown) {
      setError(reason instanceof ApiError ? reason.message : 'Không thể đăng nhập hoặc đăng ký. Vui lòng thử lại.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="auth-wrap" aria-labelledby="auth-heading">
      <p className="eyebrow">TRIẾM NGẶC · TÀI KHOẢN</p>
      <h1 id="auth-heading">{registering ? 'Đăng ký' : 'Đăng nhập'}</h1>
      <p className="muted">
        {registering
          ? 'Tạo tài khoản để lưu kho câu hỏi và theo dõi lượt làm của bạn.'
          : 'Đăng nhập để tiếp tục quản lý kho câu hỏi và đề thi.'}
      </p>

      {auth.loading ? (
        <p role="status" className="muted">
          Đang kiểm tra tài khoản…
        </p>
      ) : (
        <form id="auth-form" className={`auth-form ${registering ? 'u404' : 'u403'}`} onSubmit={submit}>
          {registering && (
            <div className="float-field">
              <input
                id="auth-name"
                name="display_name"
                type="text"
                placeholder=" "
                autoComplete="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                disabled={submitting}
              />
              <label htmlFor="auth-name">Tên hiển thị</label>
            </div>
          )}

          <div className="float-field">
            <input
              id="auth-email"
              name="email"
              type="email"
              placeholder=" "
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
              disabled={submitting}
            />
            <label htmlFor="auth-email">Email</label>
          </div>

          <div className="float-field">
            <input
              id="auth-password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              placeholder=" "
              autoComplete={registering ? 'new-password' : 'current-password'}
              minLength={registering ? 8 : undefined}
              maxLength={registering ? 1024 : undefined}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
              disabled={submitting}
            />
            <label htmlFor="auth-password">Mật khẩu</label>
            <button
              type="button"
              className="eye"
              aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
              aria-pressed={showPassword}
              disabled={submitting}
              onClick={() => setShowPassword((prev) => !prev)}
            >
              {showPassword ? (
                <EyeOff size={18} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Eye size={18} strokeWidth={1.75} aria-hidden="true" />
              )}
            </button>
          </div>

          {registering && (
            <>
              <div className="password-meter" aria-hidden="true">
                {[0, 1, 2, 3].map((step) => (
                  <i key={step} className={step < strength ? 'on' : undefined} />
                ))}
              </div>
              <p className="password-hint" id="password-hint">
                {password.length >= 8 ? '✓ Đủ độ dài tối thiểu (8–1024 ký tự)' : 'Dùng từ 8 đến 1024 ký tự.'} Số và
                ký hiệu chỉ là gợi ý tăng độ mạnh, không bắt buộc.
              </p>
            </>
          )}

          {error && (
            <p role="alert" className="error-inline">
              {error}
            </p>
          )}
          {auth.error && (
            <p role="alert" className="error-inline">
              {auth.error}
            </p>
          )}
          {submitting && (
            <p role="status" className="muted">
              Đang gửi thông tin…
            </p>
          )}

          <div className="auth-submit">
            <button className={`btn btn-primary${submitting ? ' busy' : ''}`} type="submit" disabled={submitting}>
              {submitting ? (
                <>
                  <span className="spinner" aria-hidden="true" />
                  <span className="sr-only">Đang gửi thông tin…</span>
                </>
              ) : registering ? (
                'Đăng ký'
              ) : (
                'Đăng nhập'
              )}
            </button>
          </div>
        </form>
      )}

      <p className="muted" style={{ textAlign: 'center', fontSize: 13 }}>
        {registering ? 'Đã có tài khoản?' : 'Chưa có tài khoản?'}{' '}
        <Link
          className="auth-switch"
          to={`${registering ? '/login' : '/register'}?returnTo=${encodeURIComponent(destination)}`}
        >
          {registering ? 'Đăng nhập' : 'Đăng ký'}
        </Link>
      </p>
    </section>
  );
}
