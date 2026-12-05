import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { createApiClient, FohRequest, QueueEntry, Reservation } from '../../lib/api';
import './queue-fit.css';

type QueueTableFit = {
  status: 'RECOMMENDED' | 'FITS' | 'NO_TABLE' | 'WAIT_TURN';
  table?: { label: string; capacity: number };
  earlierWaiting?: { queueCode: string; partySize: number }[];
};

type HostQueueEntry = QueueEntry & { tableFit?: QueueTableFit };

type QueueApi = {
  fohQueue: (token: string, branchId: string) => Promise<HostQueueEntry[]>;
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

function QueueRow({ entry, pendingId, stale, timezone, onCommand }: {
  entry: HostQueueEntry; pendingId: string | null; stale: boolean; timezone: string;
  onCommand: (id: string, action: 'call' | 'seat' | 'cancel', reason?: string) => Promise<boolean>;
}) {
  const [action, setAction] = useState<'call' | 'cancel'>();
  const [reason, setReason] = useState('');
  const busy = pendingId === entry.id;
  const fit = stale ? undefined : entry.tableFit;
  const recommended = fit?.status === 'RECOMMENDED';
  const earlier = fit?.earlierWaiting ?? [];
  const shownEarlier = earlier.slice(0, 2).map((party) => `${party.queueCode} (${party.partySize} khách)`).join(', ');
  const extra = earlier.length > 2 ? ` và ${earlier.length - 2} nhóm khác` : '';
  const skipReason = earlier.length ? `Nhóm ${shownEarlier}${extra} vẫn chờ bàn phù hợp.` : undefined;
  const joinedAt = new Date(entry.createdAt).toLocaleTimeString('vi-VN', { timeZone: timezone, hour: '2-digit', minute: '2-digit' });

  function openForm(nextAction: 'call' | 'cancel') {
    setAction(nextAction);
    setReason('');
  }

  async function submit(event: FormEvent<HTMLFormElement>, nextAction: 'call' | 'cancel') {
    event.preventDefault();

    if (reason.trim().length < 3) return;

    if (await onCommand(entry.id, nextAction, reason.trim())) setAction(undefined);
  }

  return <article className="foh-queue-row" data-recommended={recommended}>
    <div className="queue-token">
      <strong>{entry.queueCode}</strong>
      <small>{entry.partySize} khách · {entry.language.toUpperCase()}</small>
      <small>Vào lúc {joinedAt}</small>
    </div>
    <div className="queue-meta">
      <span className={`status-badge status-${entry.status.toLowerCase()}`}>{entry.status === 'WAITING' ? 'Đang chờ' : 'Đã gọi'}</span>
      <span className="queue-wait-budget">Chờ tối đa {entry.timeBudgetMinutes} phút</span>
      {fit?.table && <span className="queue-fit-detail">
        <strong>{recommended ? 'Đề xuất gọi tiếp' : 'Có bàn phù hợp'}</strong>
        <span>Bàn {fit.table.label} · {fit.table.capacity} chỗ</span>
        {skipReason && <span>{skipReason}</span>}
      </span>}
      {fit?.status === 'NO_TABLE' && <span className="queue-fit-detail">Chưa có bàn đủ chỗ</span>}
      {fit?.status === 'WAIT_TURN' && <span className="queue-fit-detail">Ưu tiên bàn phù hợp cho nhóm trước</span>}
    </div>
    <div className="task-actions">
      {entry.status === 'WAITING' && !action && <button className={`button button-${recommended ? 'primary' : 'secondary'}`}
        onClick={() => {
          if (recommended) void onCommand(entry.id, 'call', skipReason);
          else openForm('call');
        }} disabled={Boolean(pendingId) || stale}>{busy ? 'Đang xử lý…' : recommended ? 'Gọi khách' : 'Gọi thủ công'}</button>}
      {entry.status === 'CALLED' && !action && <button className="button button-secondary" onClick={() => void onCommand(entry.id, 'seat')} disabled={Boolean(pendingId) || stale}>{busy ? 'Đang xử lý…' : 'Xác nhận đã xếp bàn'}</button>}
      {!action && <button className="button button-secondary" onClick={() => openForm('cancel')} disabled={Boolean(pendingId) || stale}>Hủy lượt</button>}
    </div>
    {action && <form className="inline-confirm" onSubmit={(event) => void submit(event, action)}>
      <label>{action === 'call' ? 'Lý do gọi thủ công' : 'Lý do hủy'}<input value={reason} onChange={(event) => setReason(event.target.value)}
        minLength={3} maxLength={200} required autoFocus /></label>
      <div className="button-row">
        <button className={`button button-${action === 'call' ? 'primary' : 'danger'}`} disabled={reason.trim().length < 3 || Boolean(pendingId) || stale}>
          {action === 'call' ? 'Xác nhận gọi' : 'Xác nhận hủy'}
        </button>
        <button type="button" className="button button-secondary" onClick={() => setAction(undefined)} disabled={busy}>Đóng</button>
      </div>
    </form>}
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

const requestStatuses: Record<FohRequest['status'], string> = {
  SUBMITTED: 'Chờ tiếp nhận',
  ACKNOWLEDGED: 'Đã tiếp nhận',
  REJECTED: 'Đã từ chối',
  COMPLETED: 'Đã xử lý'
};

function GuestRequestPanel({ token, branchId, api, onError }: Omit<Props, 'timezone'>) {
  const [requests, setRequests] = useState<FohRequest[]>([]);
  const [busyId, setBusyId] = useState('');
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const focusedRequest = useRef('');
  const latestLoad = useRef(0);

  async function load() {
    const loadId = ++latestLoad.current;

    try {
      const loaded = await api.fohRequests(token, branchId);

      if (loadId !== latestLoad.current) return;
      setRequests(loaded);
      setStatus('ready');
    } catch (caught) {
      if (loadId !== latestLoad.current) return;
      setStatus('error');
      onError(caught instanceof Error ? caught.message : 'Không tải được yêu cầu tại bàn.');
    }
  }

  useEffect(() => {
    setRequests([]);
    setStatus('loading');
    void load();
    const timer = window.setInterval(() => void load(), 12000);

    return () => { latestLoad.current++; window.clearInterval(timer); };
  }, [token, branchId]);

  useEffect(() => {
    const target = location.hash.slice(1);

    if (!target.startsWith('request-') || target === focusedRequest.current) return;
    const row = document.getElementById(target);

    if (!row) return;
    focusedRequest.current = target;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'nearest' });
  }, [requests]);

  async function command(id: string, action: 'acknowledge' | 'reject' | 'complete') {
    setBusyId(id);

    try {
      const updated = await api.commandFohRequest(token, id, action);
      setRequests((current) => current.map((item) => item.id === id ? updated : item));
      await load();
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : 'Không thể cập nhật yêu cầu.');
    } finally {
      setBusyId('');
    }
  }

  return <section className="panel data-panel reservation-panel" aria-labelledby="guest-request-title">
    <div className="section-heading"><h2 id="guest-request-title">Yêu cầu tại bàn</h2></div>
    {status === 'error' && <div className="freshness-line" role="status">Chưa cập nhật được yêu cầu tại bàn.
      <button type="button" className="text-button" onClick={() => void load()}>Thử lại</button>
    </div>}
    <div className="reservation-list">
      {requests.map((request) => <article className="reservation-row" id={'request-' + request.id} tabIndex={-1} key={request.id}>
        <div>
          <strong>{request.lines.length} món yêu cầu</strong>
          <small>{request.lines.map((line) => line.quantity + '× ' + line.menuItemId + (line.guestNote ? ' (' + line.guestNote + ')' : '')).join(' · ')}</small>
          {request.orderId && <small>Phiếu nháp {request.orderId}</small>}
        </div>
        <span className={'status-badge status-' + (request.status === 'SUBMITTED' ? 'planned' : 'active')}>{requestStatuses[request.status]}</span>
        <div className="button-row">
          {request.status === 'SUBMITTED' && <>
            <button className="button button-primary" disabled={Boolean(busyId) || status !== 'ready'} onClick={() => void command(request.id, 'acknowledge')}>
              {busyId === request.id ? 'Đang lưu…' : 'Tiếp nhận và tạo phiếu nháp'}
            </button>
            <button className="button button-secondary" disabled={Boolean(busyId) || status !== 'ready'} onClick={() => void command(request.id, 'reject')}>Từ chối</button>
          </>}
          {request.status === 'ACKNOWLEDGED' && <button className="button button-primary" disabled={Boolean(busyId) || status !== 'ready'} onClick={() => void command(request.id, 'complete')}>Xác nhận đã xử lý</button>}
        </div>
      </article>)}
      {status === 'loading' && <p className="empty-state">Đang tải yêu cầu tại bàn…</p>}
      {status === 'ready' && !requests.length && <p className="empty-state">Chưa có yêu cầu tại bàn.</p>}
    </div>
  </section>;
}

export function FohQueuePanel({ token, branchId, timezone, api, onError }: Props) {
  const [entries, setEntries] = useState<HostQueueEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const latestLoad = useRef(0);

  async function load() {
    const loadId = ++latestLoad.current;
    setLoading(true);

    try {
      const loaded = await api.fohQueue(token, branchId);

      if (loadId !== latestLoad.current) return;
      setEntries(loaded);
      setStale(false);
      setUpdatedAt(new Date().toISOString());
    } catch (error) {
      if (loadId !== latestLoad.current) return;
      setStale(true);
      onError(error instanceof Error ? error.message : 'Không thể tải hàng chờ.');
    } finally {
      if (loadId === latestLoad.current) setLoading(false);
    }
  }

  useEffect(() => {
    setEntries([]);
    setStale(false);
    setUpdatedAt(null);
    void load();
    const interval = window.setInterval(() => void load(), 12000);

    return () => { latestLoad.current++; window.clearInterval(interval); };
  }, [branchId, token]);

  async function command(id: string, action: 'call' | 'seat' | 'cancel', reason?: string) {
    setPendingId(id);

    try {
      const updated = await api.commandQueue(token, id, action, reason);
      setEntries((current) => current.map((entry) => entry.id === id ? updated : entry));
      await load();

      return true;
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Không thể cập nhật hàng chờ.');

      return false;
    } finally {
      setPendingId(null);
    }
  }

  const active = entries.filter((entry) => entry.status === 'WAITING' || entry.status === 'CALLED');

  return <section className="operations-view foh-queue-view" aria-labelledby="foh-queue-title">
    <header className="view-header"><h1 id="foh-queue-title">Đặt bàn và hàng chờ</h1></header>
    <Freshness stale={stale} updatedAt={updatedAt} onRetry={() => void load()} loading={loading} />
    <section className="panel data-panel" aria-labelledby="queue-list-title">
      <div className="section-heading">
        <h2 id="queue-list-title">Danh sách hàng chờ</h2>
        {updatedAt && <span aria-live="polite">{active.length} nhóm chưa xếp bàn</span>}
      </div>
      <div className="foh-queue-list">
        {active.map((entry) => <QueueRow key={entry.id} entry={entry} pendingId={pendingId} stale={stale} timezone={timezone} onCommand={command} />)}
        {!active.length && <p className="empty-state">{stale ? 'Chưa cập nhật được hàng chờ.' : loading ? 'Đang tải hàng chờ…' : 'Hàng chờ đang trống.'}</p>}
      </div>
    </section>
    <GuestRequestPanel token={token} branchId={branchId} api={api} onError={onError} />
    <ReservationPanel token={token} branchId={branchId} timezone={timezone} api={api} onError={onError} />
  </section>;
}
