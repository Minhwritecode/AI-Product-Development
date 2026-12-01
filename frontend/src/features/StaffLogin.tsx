import { type FormEvent, useEffect, useRef, useState } from 'react';
import { LuminexLogo } from '../components/LuminexLogo';
import { ApiRequestError } from '../lib/api';
import { api } from '../lib/client';

function loginError(status?: number): string {
  if (status === 401) return 'Email hoặc mật khẩu chưa đúng.';

  if (status === 422) return 'Kiểm tra lại định dạng email và mật khẩu.';

  if (status === 429) return 'Bạn đã thử nhiều lần. Vui lòng đợi một lúc rồi thử lại.';

  return 'Chưa kết nối được với hệ thống. Kiểm tra mạng rồi thử lại.';
}

export function StaffLogin({ message, onLogin }: { message: string; onLogin: (token: string) => void }) {
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const errorRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setLoading(true);
    setError('');

    try {
      const { token } = await api.login(String(fields.get('email')).trim(), String(fields.get('password')));
      onLogin(token);
    } catch (caught) {
      setError(loginError(caught instanceof ApiRequestError ? caught.status : undefined));
    } finally {
      setLoading(false);
    }
  }

  return <main className="auth-page">
    <section className="auth-card" aria-labelledby="login-title">
      <LuminexLogo size={40} variant="horizontal" />
      <h1 id="login-title">Đăng nhập nhân viên</h1>
      <p className="auth-intro">Dùng tài khoản do quản lý cấp để mở không gian làm việc ở chi nhánh của bạn.</p>
      {message && <p className="auth-feedback" role="status">{message}</p>}
      <form onSubmit={submit} className="login-form" aria-busy={loading}>
        <label htmlFor="staff-email">Email công việc</label>
        <input id="staff-email" name="email" type="email" autoComplete="username" inputMode="email"
          autoCapitalize="none" spellCheck={false} required />
        <div className="auth-password-label">
          <label htmlFor="staff-password">Mật khẩu</label>
          <button type="button" className="auth-password-toggle" onClick={() => setPasswordVisible(!passwordVisible)}>
            {passwordVisible ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
          </button>
        </div>
        <input id="staff-password" name="password" type={passwordVisible ? 'text' : 'password'}
          autoComplete="current-password" required />
        {error && <p className="form-error" role="alert" ref={errorRef} tabIndex={-1}>{error}</p>}
        <button className="button button-primary button-wide" disabled={loading}>
          {loading ? 'Đang xác thực…' : 'Đăng nhập'}
        </button>
      </form>
      <p className="auth-help">Cần hỗ trợ tài khoản? Liên hệ quản lý chi nhánh.</p>
    </section>
  </main>;
}
