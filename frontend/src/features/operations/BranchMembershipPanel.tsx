import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { BranchMember, createApiClient } from '../../lib/api';

type Props = {
  api: ReturnType<typeof createApiClient>; token: string; branchId: string; actorId: string;
  canManageAdmin: boolean; roleLabels: ReadonlyMap<string, string>;
};

type Editor = { action: 'grant' } | { action: 'set-roles' | 'revoke'; member: BranchMember };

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
    const path = 'member' in editor ? `${encodeURIComponent(editor.member.userId)}/${editor.action}` : 'grant';

    const input = editor.action === 'grant' ? { email: String(fields.get('email')).trim(), roles, reason }
      : editor.action === 'revoke' ? { reason } : { roles };

    if (('reason' in input && reason.length < 3) || ('roles' in input && !roles.length)) {
      setError('Chọn vai trò hoặc nhập lý do phù hợp với thao tác.');

      return;
    }

    const fingerprint = JSON.stringify([path, input]);

    if (retry.current?.fingerprint !== fingerprint) retry.current = { fingerprint, key: crypto.randomUUID() };
    setBusy(true);
    setError('');

    try {
      await api.membershipCommand(token, branchId, path, retry.current.key, input);
      retry.current = null;
      setEditing(null);
      setNotice(editor.action === 'revoke' ? 'Đã thu hồi quyền truy cập chi nhánh.' : 'Đã lưu quyền truy cập chi nhánh.');
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Chưa lưu được thay đổi. Vui lòng thử lại.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel data-panel" aria-labelledby="membership-heading">
    <div className="section-heading">
      <h2 id="membership-heading">Quyền truy cập chi nhánh</h2>
      {opened && <button className="button button-secondary" disabled={busy} onClick={() => edit({ action: 'grant' })}>Cấp quyền</button>}
    </div>
    {!opened && <button className="button button-secondary" onClick={() => setOpened(true)}>Xem thành viên</button>}
    {loading && <p role="status">Đang tải thành viên…</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {error && !editing && <button className="button button-secondary" disabled={loading} onClick={() => void load()}>Tải lại danh sách</button>}
    {editing && <form className="inline-confirm" key={editing.action === 'grant' ? 'grant' : editing.member.userId + editing.action} onSubmit={(event) => void submit(event, editing)}>
      {editing.action === 'grant' ? <label>Email của tài khoản trong nhà hàng<input name="email" type="email" maxLength={254} required disabled={busy} /></label> : <strong>{editing.member.displayName}</strong>}
      {editing.action !== 'revoke' && <fieldset className="dashboard-filter" disabled={busy}><legend>Vai trò tại chi nhánh</legend>
        <div className="branch-filter-list">
          {[...roleLabels].map(([role, label]) => (role === 'OWNER' || (role === 'ADMIN' && !canManageAdmin)) ? null :
            <label key={role}><input type="checkbox" name="roles" value={role} defaultChecked={editing.action === 'set-roles' && editing.member.roles.includes(role)} />{label}</label>)}
        </div>
      </fieldset>}
      {editing.action !== 'set-roles' && <label>Lý do {editing.action === 'revoke' ? 'thu hồi' : 'cấp quyền'}<input name="reason" minLength={3} maxLength={200} required disabled={busy} /></label>}
      <div className="button-row"><button className={`button ${editing.action === 'revoke' ? 'button-danger' : 'button-primary'}`} disabled={busy}>
        {busy ? 'Đang lưu…' : editing.action === 'revoke' ? 'Xác nhận thu hồi' : 'Lưu quyền truy cập'}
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
        </div>}
      </article>;
    })}</div>
  </section>;
}
