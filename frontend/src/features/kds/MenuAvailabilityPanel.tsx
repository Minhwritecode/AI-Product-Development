import { observeLiveRefresh } from '../../lib/live-refresh';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { BranchMenuAvailability, MenuAvailabilityCommand, StationCode, createApiClient } from '../../lib/api';

type Props = { api: ReturnType<typeof createApiClient>; token: string; branchId: string; station: StationCode; refreshVersion: number };

const actions: Record<MenuAvailabilityCommand, string> = {
  suspend: 'Xác nhận tạm hết',
  resume: 'Mở bán lại',
  dismiss: 'Đóng báo thiếu'
};

export function MenuAvailabilityPanel({ api, token, branchId, station, refreshVersion }: Props) {
  const [snapshot, setSnapshot] = useState<BranchMenuAvailability | null>(null);
  const [error, setError] = useState('');
  const [commandError, setCommandError] = useState('');
  const [notice, setNotice] = useState('');
  const [edit, setEdit] = useState<{ itemId: string; action: MenuAvailabilityCommand } | null>(null);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const replay = useRef<{ fingerprint: string; key: string } | null>(null);

  useEffect(() => {
    let active = true;
    let inFlight = false;

    async function load() {
      if (inFlight) return;
      inFlight = true;

      try {
        const result = await api.menuAvailability(token, branchId);

        if (active) { setSnapshot(result); setError(''); }
      } catch (caught) {
        if (active) setError(caught instanceof Error ? caught.message : 'Không tải được tình trạng món.');
      } finally {
        inFlight = false;
      }
    }

    void load();
    const stop = observeLiveRefresh(load, 10000);

    return () => { active = false; stop(); };
  }, [api, token, branchId, refreshVersion, refresh]);

  async function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!edit || busy || error) return;
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();

    if (reason.length < 3) {
      setCommandError('Nhập lý do có ít nhất 3 ký tự.');

      return;
    }

    const fingerprint = JSON.stringify([branchId, edit.itemId, edit.action, reason]);

    if (replay.current?.fingerprint !== fingerprint) replay.current = { fingerprint, key: crypto.randomUUID() };
    setBusy(true);
    setCommandError('');
    setNotice('');

    try {
      await api.commandMenuAvailability(token, branchId, edit.itemId, edit.action, reason, replay.current.key);
      replay.current = null;
      setEdit(null);
      setNotice({
        suspend: 'Đã tạm ngừng bán món tại chi nhánh này.',
        resume: 'Đã mở bán lại tại chi nhánh này.',
        dismiss: 'Đã đóng báo thiếu. Trạng thái bán được giữ nguyên.'
      }[edit.action]);
      setRefresh((value) => value + 1);
    } catch (caught) {
      setCommandError(caught instanceof Error ? caught.message : 'Chưa lưu được tình trạng món. Hãy thử lại.');
      setRefresh((value) => value + 1);
    } finally {
      setBusy(false);
    }
  }

  function choose(itemId: string, action: MenuAvailabilityCommand) {
    setCommandError('');
    setEdit({ itemId, action });
  }

  const items = snapshot?.items.filter((item) => item.stationCode === station) ?? [];
  const metric = snapshot?.postSendRejection;

  return <section className="panel data-panel" aria-labelledby="menu-availability-title">
    <div className="section-heading">
      <h2 id="menu-availability-title">Tình trạng bán theo chi nhánh</h2>
      <button type="button" className="button button-secondary" onClick={() => setRefresh((value) => value + 1)}>Cập nhật</button>
    </div>
    {metric && <p className="section-lede">{metric.rejected}/{metric.sent} dòng món thuộc phiếu bị từ chối trong các phiếu gửi hôm nay
      {metric.sent > 0 ? ` · ${new Intl.NumberFormat('vi-VN', { style: 'percent', maximumFractionDigits: 1 }).format(metric.rejected / metric.sent)}` : ''} · toàn chi nhánh</p>}
    {error && <p className="form-error" role="alert">{snapshot ? 'Dữ liệu có thể đã cũ. ' : ''}{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!snapshot && !error && <p role="status">Đang tải tình trạng món…</p>}
    {snapshot && items.length === 0 && <p className="section-lede">Trạm này chưa có món báo thiếu hoặc tạm hết.</p>}
    {items.map((item) => <article className="floor-draft" key={item.menuItemId}>
      <div className="section-heading"><h3>{item.itemName}</h3><span>{item.status === 'PENDING' ? 'Chờ xác nhận' : 'Tạm hết'}</span></div>
      <p>{item.reason}</p>
      <a href={`#ticket-${encodeURIComponent(item.ticketId)}`}>Xem phiếu gốc</a>
      {snapshot?.canManage && (edit?.itemId === item.menuItemId
        ? <form className="master-form" onSubmit={(event) => void apply(event)}>
          <label>Lý do {actions[edit.action].toLowerCase()}<input name="reason" type="text" required minLength={3} maxLength={200} disabled={busy} /></label>
          {commandError && <p className="form-error" role="alert">{commandError}</p>}
          <div className="button-row">
            <button className="button button-primary" type="submit" disabled={busy || Boolean(error)}>{busy ? 'Đang lưu…' : actions[edit.action]}</button>
            <button className="button button-secondary" type="button" disabled={busy} onClick={() => setEdit(null)}>Hủy</button>
          </div>
        </form>
        : <div className="button-row">
          <button type="button" className="button button-secondary" disabled={busy || Boolean(error)}
            onClick={() => choose(item.menuItemId, item.status === 'PENDING' ? 'suspend' : 'resume')}>
            {item.status === 'PENDING' ? 'Tạm ngừng bán' : 'Mở bán lại'}
          </button>
          {item.status === 'PENDING' && <button type="button" className="button button-secondary" disabled={busy || Boolean(error)}
            onClick={() => choose(item.menuItemId, 'dismiss')}>{actions.dismiss}</button>}
        </div>)}
    </article>)}
  </section>;
}
