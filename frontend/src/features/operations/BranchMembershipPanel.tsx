import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { BranchMember, createApiClient } from '../../lib/api';

type Props = {
  api: ReturnType<typeof createApiClient>; token: string; branchId: string; actorId: string;
  canManageAdmin: boolean; roleLabels: ReadonlyMap<string, string>;
};

type Editor = { action: 'grant' } | { action: 'create' } | { action: 'set-roles' | 'revoke' | 'deactivate'; member: BranchMember };

const confirmation: Record<Editor['action'], string> = {
  create: 'Đã tạo tài khoản.', deactivate: 'Đã vô hiệu hóa tài khoản.',
  revoke: 'Đã thu hồi quyền truy cập chi nhánh.', grant: 'Đã cấp quyền chi nhánh.', 'set-roles': 'Đã lưu vai trò.'
};

export function BranchMembershipPanel({ api, token, branchId, actorId, canManageAdmin, roleLabels }: Props) {
  const [opened, setOpened] = useState(false);
  const [loading, setLoading] = useState(false);
  const [members, setMembers] = useState<BranchMember[] | null>(null);
  const [editing, setEditing] = useState<Editor | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const retry = useRef<{ fingerprint: string; key: string } | null>(null);

  async function load() {
    setLoading(true);
    setError('');

    try {
      setMembers(await api.branchMembers(token, branchId));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Chưa tải được danh sách.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (opened) void load();
  }, [opened, branchId, token]);

  function edit(next: Editor) {
    setEditing(next);
    setNotice('');
    setError('');
  }

  async function submit(event: FormEvent<HTMLFormElement>, editor: Editor) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const roles = fields.getAll('roles').map(String);
    const reason = String(fields.get('reason') ?? '').trim();
    const email = String(fields.get('email') ?? '').trim();
    const displayName = String(fields.get('displayName') ?? '').trim();
    const password = String(fields.get('password') ?? '');
    const path = 'member' in editor ? `${encodeURIComponent(editor.member.userId)}/${editor.action}` : editor.action;

    if ((editor.action === 'revoke' || editor.action === 'deactivate' || editor.action === 'grant') && reason.length < 3) {
      setError('Nhập lý do có ít nhất 3 ký tự.');

      return;
    }

    if ((editor.action === 'create' || editor.action === 'grant' || editor.action === 'set-roles') && !roles.length) {
      setError('Chọn ít nhất một vai trò tại chi nhánh.');

      return;
    }

    const fingerprint = JSON.stringify([path, email, roles, reason, displayName]);

    if (retry.current?.fingerprint !== fingerprint) retry.current = { fingerprint, key: crypto.randomUUID() };
    setBusy(true);
    setError('');

    try {
      const key = retry.current.key;

      if (editor.action === 'create') await api.createStaffAccount(token, branchId, { email, roles, displayName, password }, key);
      else if (editor.action === 'deactivate') await api.deactivateStaffAccount(token, branchId, editor.member.userId, reason, key);
      else await api.membershipCommand(token, branchId, path, key,
        editor.action === 'grant' ? { email, roles, reason } : editor.action === 'revoke' ? { reason } : { roles });

      retry.current = null;
      setEditing(null);
      setNotice(confirmation[editor.action]);
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Chưa lưu được thay đổi. Vui lòng thử lại.');
    } finally {
      setBusy(false);
    }
  }

  const settingRoles = editing?.action === 'grant' || editing?.action === 'create' || editing?.action === 'set-roles';
  const removingAccess = editing?.action === 'revoke' || editing?.action === 'deactivate';

  return <section className="panel data-panel" aria-labelledby="membership-heading">
    <div className="section-heading">
      <h2 id="membership-heading">Quyền truy cập chi nhánh</h2>
      {opened && <div className="button-row">
        <button className="button button-primary" disabled={busy} onClick={() => edit({ action: 'create' })}>Tạo tài khoản</button>
        <button className="button button-secondary" disabled={busy} onClick={() => edit({ action: 'grant' })}>Cấp quyền tài khoản có sẵn</button>
      </div>}
    </div>
    {!opened && <button className="button button-secondary" onClick={() => setOpened(true)}>Xem thành viên</button>}
    {loading && <p role="status">Đang tải thành viên…</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {error && !editing && <button className="button button-secondary" disabled={loading} onClick={() => void load()}>Tải lại danh sách</button>}
    {editing && <form className="inline-confirm" key={'member' in editing ? editing.member.userId + editing.action : editing.action} onSubmit={(event) => void submit(event, editing)}>
      {'member' in editing && <strong>{editing.member.displayName}</strong>}
      {editing.action === 'create' && <label>Họ và tên<input name="displayName" minLength={2} maxLength={80} required disabled={busy} /></label>}
      {(editing.action === 'grant' || editing.action === 'create') && <label>{editing.action === 'grant' ? 'Email tài khoản trong nhà hàng' : 'Email đăng nhập'}
        <input name="email" type="email" maxLength={254} required autoComplete="off" disabled={busy} /></label>}
      {editing.action === 'create' && <label>Mật khẩu đăng nhập<input name="password" type="password" minLength={12} maxLength={128}
        required autoComplete="new-password" onInput={() => { retry.current = null; }} disabled={busy} /></label>}
      {editing.action === 'deactivate' && <p>Tài khoản sẽ mất quyền đăng nhập. Các phiên đang mở sẽ bị chặn ở mọi chi nhánh.</p>}
      {settingRoles && <fieldset className="dashboard-filter" disabled={busy}><legend>Vai trò tại chi nhánh</legend>
        <div className="branch-filter-list">
          {[...roleLabels].map(([role, label]) => (role === 'OWNER' || (role === 'ADMIN' && !canManageAdmin)) ? null :
            <label key={role}><input type="checkbox" name="roles" value={role} defaultChecked={editing.action === 'set-roles' && editing.member.roles.includes(role)} />{label}</label>)}
        </div>
      </fieldset>}
      {(editing.action === 'grant' || removingAccess) && <label>Lý do<input name="reason" minLength={3} maxLength={200} required disabled={busy} /></label>}
      <div className="button-row"><button className={`button ${removingAccess ? 'button-danger' : 'button-primary'}`} disabled={busy}>
        {busy ? 'Đang lưu…' : editing.action === 'deactivate' ? 'Xác nhận vô hiệu hóa' : editing.action === 'revoke' ? 'Xác nhận thu hồi' : 'Lưu thay đổi'}
      </button><button type="button" className="button button-secondary" disabled={busy} onClick={() => { setEditing(null); setError(''); }}>Đóng</button></div>
    </form>}
    {members?.length === 0 && <p>Chưa có thành viên.</p>}
    <div className="reservation-list">{members?.map((member) => {
      const editable = member.userId !== actorId && !member.roles.includes('OWNER') && (canManageAdmin || !member.roles.includes('ADMIN'));

      return <article className="reservation-row" key={member.userId}>
        <div><strong>{member.displayName}</strong><small>{member.email}</small><small>{member.roles.map((role) => roleLabels.get(role) ?? role).join(' · ') || 'Chưa có vai trò'}</small></div>
        {editable && <div className="button-row">
          <button className="button button-secondary" disabled={busy} onClick={() => edit({ action: 'set-roles', member })}>Đổi vai trò</button>
          <button className="button button-secondary" disabled={busy} onClick={() => edit({ action: 'revoke', member })}>Thu hồi</button>
          <button className="button button-secondary" disabled={busy} onClick={() => edit({ action: 'deactivate', member })}>Vô hiệu hóa</button>
        </div>}
      </article>;
    })}</div>
  </section>;
}
