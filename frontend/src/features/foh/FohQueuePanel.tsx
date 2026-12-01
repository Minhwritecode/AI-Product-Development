import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { createApiClient, FohRequest, QueueEntry, Reservation } from '../../lib/api';

type QueueApi = {
  fohQueue: (token: string, branchId: string) => Promise<QueueEntry[]>;
  commandQueue: (token: string, queueId: string, command: 'call' | 'seat' | 'cancel' | 'expire', reason?: string) => Promise<QueueEntry>;
  reservations: (token: string, branchId: string, date?: string) => Promise<Reservation[]>;
  commandReservation: (token: string, reservationId: string, command: 'confirm' | 'arrive' | 'no-show') => Promise<Reservation>;
  rescheduleReservation: ReturnType<typeof createApiClient>['rescheduleReservation'];
  fohRequests: (token: string, branchId: string) => Promise<FohRequest[]>;
  commandFohRequest: (token: string, requestId: string, command: 'acknowledge' | 'reject' | 'complete') => Promise<FohRequest>;
};

type Props = { token: string; branchId: string; timezone: string; api: QueueApi; onError: (message: string) => void };

const reservationStatus: Record<Reservation['status'], { label: string; tone: string }> = {
  HELD: { label: 'Đang giữ chỗ', tone: 'planned' },
  CONFIRMED: { label: 'Đã xác nhận', tone: 'active' },
  ARRIVED: { label: 'Đã đến', tone: 'open' },
  CANCELLED: { label: 'Đã hủy', tone: 'cancelled' },
  NO_SHOW: { label: 'No-show', tone: 'expired' },
  EXPIRED: { label: 'Hết hạn hold', tone: 'expired' }
};

function Freshness({ stale, updatedAt, onRetry, loading }: { stale: boolean; updatedAt: string | null; onRetry: () => void; loading: boolean }) {
  return <div className="freshness-line" role="status"><span className={stale ? 'freshness-stale' : 'freshness-fresh'}>{stale ? 'Dữ liệu có thể đã cũ' : 'Đang theo dõi tự động'}</span><span>{updatedAt ? `Cập nhật ${new Date(updatedAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}` : 'Chưa cập nhật'}</span><button className="text-button" onClick={onRetry} disabled={loading}>Thử lại</button></div>;
}

function QueueRow({ entry, pendingId, cancelTarget, setCancelTarget, onCommand }: { entry: QueueEntry; pendingId: string | null; cancelTarget: string | null; setCancelTarget: (id: string | null) => void; onCommand: (id: string, action: 'call' | 'seat' | 'cancel', reason?: string) => Promise<void> }) {
  const [reason, setReason] = useState('');
  const busy = pendingId === entry.id;

  return <article className="foh-queue-row">
    <div className="queue-token"><strong>{entry.queueCode}</strong><small>{entry.partySize} khách · {entry.language.toUpperCase()}</small></div>
    <div className="queue-meta"><span className={`status-badge status-${entry.status.toLowerCase()}`}><span aria-hidden="true">{entry.status === 'CALLED' ? '●' : '○'}</span>{entry.status === 'WAITING' ? 'Đang chờ' : 'Đã gọi'}</span><small>{entry.timeBudgetMinutes} phút budget</small></div>
    <div className="task-actions">
      {entry.status === 'WAITING' && <button className="button button-primary" onClick={() => void onCommand(entry.id, 'call')} disabled={busy}>{busy ? 'Đang xử lý…' : 'Gọi khách'}</button>}
      {entry.status === 'CALLED' && <button className="button button-primary" onClick={() => void onCommand(entry.id, 'seat')} disabled={busy}>{busy ? 'Đang xử lý…' : 'Đã xếp bàn'}</button>}
      <button className="button button-secondary" onClick={() => setCancelTarget(cancelTarget === entry.id ? null : entry.id)} disabled={busy}>Hủy</button>
    </div>
    {cancelTarget === entry.id && <div className="inline-confirm"><label>Lý do hủy<input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Ví dụ: khách đã rời khu vực" autoFocus /></label><div className="button-row"><button className="button button-secondary" onClick={() => setCancelTarget(null)}>Không hủy</button><button className="button button-danger" disabled={!reason.trim() || busy} onClick={() => void onCommand(entry.id, 'cancel', reason.trim())}>{busy ? 'Đang hủy…' : 'Xác nhận hủy'}</button></div></div>}
  </article>;
}

function ReservationPanel({ token, branchId, timezone, api, onError }: Props) {
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [loading, setLoading] = useState(true);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [date, setDate] = useState(() => new Intl.DateTimeFormat('sv-SE', { timeZone: timezone }).format(new Date()));
  const [editing, setEditing] = useState('');
  const [notice, setNotice] = useState('');
  const [changeError, setChangeError] = useState('');
  const rescheduleKey = useRef<{ fingerprint: string; key: string } | null>(null);
  const latestLoad = useRef(0);

  async function load() {
    const loadId = ++latestLoad.current;
    setLoading(true);

    try {
      const results = await api.reservations(token, branchId, date);

      if (loadId !== latestLoad.current) return;
      setReservations(results);
      setStale(false);
      setUpdatedAt(new Date().toISOString());
    } catch (error) {
      if (loadId !== latestLoad.current) return;
      setStale(true);
      onError(error instanceof Error ? error.message : 'Không thể tải reservation.');
    } finally {
      if (loadId === latestLoad.current) setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    const interval = window.setInterval(() => void load(), 12000);

    return () => { latestLoad.current++; window.clearInterval(interval); };
  }, [branchId, token, date]);

  async function command(id: string, action: 'confirm' | 'arrive' | 'no-show') {
    setPendingId(id);

    try {
      const updated = await api.commandReservation(token, id, action);
      setReservations((current) => current.map((item) => item.id === id ? updated : item));
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Không thể cập nhật reservation.');
    } finally {
      setPendingId(null);
    }
  }

  async function reschedule(event: FormEvent<HTMLFormElement>, id: string) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const localStart = new Date(String(fields.get('start')));
    const reason = String(fields.get('reason')).trim();

    if (Number.isNaN(localStart.valueOf()) || reason.length < 3) {
      setChangeError('Nhập thời gian hợp lệ và lý do có ít nhất 3 ký tự.');

      return;
    }

    const input = { reservedFor: localStart.toISOString(), durationMinutes: Number(fields.get('duration')), reason };
    const fingerprint = JSON.stringify([id, input]);

    if (rescheduleKey.current?.fingerprint !== fingerprint) rescheduleKey.current = { fingerprint, key: crypto.randomUUID() };
    setPendingId(id);
    setChangeError('');
    setNotice('');

    try {
      const updated = await api.rescheduleReservation(token, id, input, rescheduleKey.current.key);
      setEditing('');
      setNotice('Đã đổi lịch đặt bàn.');
      const updatedDate = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone }).format(new Date(updated.reservedFor));

      if (updatedDate === date) await load();
      else {
        latestLoad.current++;
        setReservations([]);
        setDate(updatedDate);
      }
    } catch (error) {
      setChangeError(error instanceof Error ? error.message : 'Chưa đổi được lịch. Vui lòng thử lại.');
    } finally {
      setPendingId(null);
    }
  }

  return <section className="panel data-panel reservation-panel">
    <div className="section-heading"><h2>Lịch đặt bàn</h2><label className="floor-party">Ngày tại chi nhánh<input type="date" required value={date} disabled={Boolean(pendingId)} onChange={(event) => {
      if (!event.currentTarget.value || event.currentTarget.value === date) return;
      latestLoad.current++;
      setEditing('');
      setReservations([]);
      setDate(event.currentTarget.value);
    }} /></label></div>
    {notice && <p role="status">{notice}</p>}
    <Freshness stale={stale} updatedAt={updatedAt} onRetry={() => void load()} loading={loading} />
    <div className="reservation-list">
      {reservations.map((item) => <ReservationRow key={item.id} item={item} timezone={timezone} busy={Boolean(pendingId)} onCommand={command}
        editing={editing === item.id} onEdit={() => { setChangeError(''); setEditing(editing === item.id ? '' : item.id); }}
        onReschedule={reschedule} error={changeError} />)}
      {!reservations.length && <p className="empty-state">{loading ? 'Đang tải lịch đặt bàn…' : stale ? 'Chưa tải được lịch đặt bàn.' : 'Chưa có lịch đặt bàn trong ngày này.'}</p>}
    </div>
  </section>;
}

function ReservationRow({ item, timezone, busy, onCommand, editing, onEdit, onReschedule, error }: {
  item: Reservation; timezone: string; busy: boolean; editing: boolean; onEdit: () => void; error: string;
  onCommand: (id: string, action: 'confirm' | 'arrive' | 'no-show') => Promise<void>;
  onReschedule: (event: FormEvent<HTMLFormElement>, id: string) => Promise<void>;
}) {
  const status = reservationStatus[item.status];
  const canConfirm = item.status === 'HELD';
  const confirmed = item.status === 'CONFIRMED';

  return <article className="reservation-row">
    <div><strong>{item.nickname || 'Khách chưa đặt tên'}</strong><small>{new Date(item.reservedFor).toLocaleTimeString('vi-VN', { timeZone: timezone, hour: '2-digit', minute: '2-digit' })} · {item.partySize} khách · {item.durationMinutes} phút</small></div>
    <span className={`status-badge status-${status.tone}`}><span aria-hidden="true">{item.status === 'ARRIVED' ? '✓' : item.status === 'NO_SHOW' ? '!' : '○'}</span>{status.label}</span>
    <div className="button-row">
      {canConfirm && <button className="button button-primary" disabled={busy} onClick={() => void onCommand(item.id, 'confirm')}>Xác nhận đặt bàn</button>}
      {confirmed && <><button className="button button-primary" disabled={busy} onClick={() => void onCommand(item.id, 'arrive')}>Đã đến</button><button className="button button-secondary" disabled={busy} onClick={() => void onCommand(item.id, 'no-show')}>Không đến</button></>}
      {(canConfirm || confirmed) && !editing && <button className="button button-secondary" disabled={busy} onClick={onEdit}>Đổi lịch</button>}
    </div>
    {editing && <form className="inline-confirm" onSubmit={(event) => void onReschedule(event, item.id)}>
      <label>Giờ mới theo thiết bị ({Intl.DateTimeFormat().resolvedOptions().timeZone})<input name="start" type="datetime-local" required disabled={busy} /></label>
      <label>Thời lượng giữ bàn (phút)<input name="duration" type="number" min="15" max="360" defaultValue={item.durationMinutes} required disabled={busy} /></label>
      <label>Lý do đổi lịch<input name="reason" minLength={3} maxLength={200} required disabled={busy} /></label>
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="button-row"><button className="button button-primary" disabled={busy}>{busy ? 'Đang lưu…' : 'Lưu lịch mới'}</button><button type="button" className="button button-secondary" disabled={busy} onClick={onEdit}>Đóng</button></div>
    </form>}
  </article>;
}

function GuestRequestPanel({ token, branchId, api, onError }: Omit<Props, 'timezone'>) {
  const [requests, setRequests] = useState<FohRequest[]>([]);
  const [busyId, setBusyId] = useState('');

  async function load() { try { setRequests(await api.fohRequests(token, branchId)); } catch (caught) { onError(caught instanceof Error ? caught.message : 'Không tải được yêu cầu tại bàn.'); } }

  useEffect(() => { void load(); const timer = window.setInterval(() => void load(), 12000);

 return () => window.clearInterval(timer); }, [token, branchId]);

  async function command(id: string, command: 'acknowledge' | 'reject' | 'complete') { setBusyId(id);

 try { const updated = await api.commandFohRequest(token, id, command); setRequests((current) => current.map((item) => item.id === id ? updated : item)); } catch (caught) { onError(caught instanceof Error ? caught.message : 'Không thể cập nhật yêu cầu.'); } finally { setBusyId(''); } }

  return <section className="panel data-panel reservation-panel"><div className="section-heading"><div><span className="micro-label">TABLE QR · ADD-ON</span><h2>Yêu cầu tại bàn</h2></div><span className="completion-pill">{requests.filter((request) => request.status === 'SUBMITTED').length} mới</span></div><div className="reservation-list">{requests.map((request) => <article className="reservation-row" key={request.id}><div><strong>{request.lines.length} món yêu cầu</strong><small>{request.lines.map((line) => `${line.quantity}× ${line.menuItemId}${line.guestNote ? ` (${line.guestNote})` : ''}`).join(' · ')}</small>{request.orderId && <small>Order nháp: {request.orderId}</small>}</div><span className={`status-badge status-${request.status === 'SUBMITTED' ? 'planned' : 'active'}`}>{request.status}</span><div className="button-row">{request.status === 'SUBMITTED' && <><button className="button button-primary" disabled={busyId === request.id} onClick={() => void command(request.id, 'acknowledge')}>{busyId === request.id ? 'Đang tạo…' : 'Xác nhận & tạo order nháp'}</button><button className="button button-secondary" disabled={busyId === request.id} onClick={() => void command(request.id, 'reject')}>Từ chối</button></>}{request.status === 'ACKNOWLEDGED' && <button className="button button-primary" disabled={busyId === request.id} onClick={() => void command(request.id, 'complete')}>Đã xử lý</button>}</div></article>)}{!requests.length && <div className="empty-state"><strong>Chưa có yêu cầu tại bàn</strong><span>Khách quét QR có thể gửi add-on tại đây.</span></div>}</div></section>;
}

export function FohQueuePanel({ token, branchId, timezone, api, onError }: Props) {
  const [entries, setEntries] = useState<QueueEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [cancelTarget, setCancelTarget] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);

  async function load() {
    setLoading(true);

    try {
      setEntries(await api.fohQueue(token, branchId));
      setStale(false);
      setUpdatedAt(new Date().toISOString());
    } catch (error) {
      setStale(true);
      onError(error instanceof Error ? error.message : 'Không thể tải hàng chờ.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    const interval = window.setInterval(() => void load(), 12000);

    return () => window.clearInterval(interval);
  }, [branchId, token]);

  async function command(id: string, action: 'call' | 'seat' | 'cancel', reason?: string) {
    setPendingId(id);

    try {
      const updated = await api.commandQueue(token, id, action, reason);
      setEntries((current) => current.map((entry) => entry.id === id ? updated : entry));
      setCancelTarget(null);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Không thể cập nhật hàng chờ.');
    } finally {
      setPendingId(null);
    }
  }

  const active = entries.filter((entry) => ['WAITING', 'CALLED'].includes(entry.status));

  return <section className="operations-view foh-queue-view" aria-labelledby="foh-queue-title"><header className="view-header"><div><h1 id="foh-queue-title">Đặt bàn và hàng chờ</h1></div><div className="view-summary"><span className="live-status"><i />{loading ? 'Đang cập nhật' : 'Tự động theo dõi'}</span><strong>{active.length}</strong><span>khách đang chờ</span></div></header><Freshness stale={stale} updatedAt={updatedAt} onRetry={() => void load()} loading={loading} /><section className="panel data-panel"><div className="section-heading"><div><span className="micro-label">HOST ACTIONS</span><h2>Danh sách hàng chờ</h2></div><span className="completion-pill" aria-live="polite">{active.length} active</span></div><div className="foh-queue-list">{active.map((entry) => <QueueRow key={entry.id} entry={entry} pendingId={pendingId} cancelTarget={cancelTarget} setCancelTarget={setCancelTarget} onCommand={command} />)}{!active.length && <div className="empty-state"><strong>Hàng chờ đang trống</strong><span>Front-door QR sẽ cập nhật vào cùng queue này.</span></div>}</div></section><GuestRequestPanel token={token} branchId={branchId} api={api} onError={onError} /><ReservationPanel token={token} branchId={branchId} timezone={timezone} api={api} onError={onError} /></section>;
}
