import { type FormEvent, useEffect, useRef, useState } from 'react';
import { LuminexLogo } from '../components/LuminexLogo';
import { ApiRequestError } from '../lib/api';
import { api } from '../lib/client';
import './staff-login.css';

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

    if (loading) return;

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

  return <main className="auth-page login-page">
    <section className="auth-card" aria-labelledby="login-title">
      <LuminexLogo size={42} />
      <h1 id="login-title">Đăng nhập nhân viên</h1>
      <p className="auth-intro">Sử dụng tài khoản do quản lý chi nhánh cấp.</p>
      {message && <p className="auth-feedback" role="status">{message}</p>}
      <form onSubmit={submit} className="login-form" aria-busy={loading}>
        <label htmlFor="staff-email">Email công việc</label>
        <input id="staff-email" name="email" type="email" autoComplete="username" inputMode="email"
          autoCapitalize="none" spellCheck={false} required />
        <div className="auth-password-field">
          <label htmlFor="staff-password">Mật khẩu</label>
          <input id="staff-password" name="password" type={passwordVisible ? 'text' : 'password'}
            autoComplete="current-password" required />
          <button type="button" className="auth-password-toggle" aria-controls="staff-password" onClick={() => setPasswordVisible(!passwordVisible)}>
            {passwordVisible ? 'Ẩn' : 'Hiện'}<span className="visually-hidden"> mật khẩu</span>
          </button>
        </div>
        {error && <p className="form-error" role="alert" ref={errorRef} tabIndex={-1}>{error}</p>}
        <button className="button button-primary button-wide" disabled={loading}>
          {loading ? 'Đang xác thực…' : 'Đăng nhập'}
        </button>
      </form>
      <footer className="auth-help">Quên mật khẩu hoặc thiếu quyền? Liên hệ quản lý chi nhánh.</footer>
    </section>
    <div className="login-room" aria-hidden="true" />
  </main>;
}
