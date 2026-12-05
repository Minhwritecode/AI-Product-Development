import { FormEvent, useEffect, useRef, useState } from 'react';
import type { FrontDoorStatus, GuestQuickMenu, QueueEntry } from '../../lib/api';
import { api as guestApi } from '../../lib/client';
import { observeLiveRefresh } from '../../lib/live-refresh';
import { GuestFooter, GuestHeader, type GuestLanguage } from './GuestChrome';
import { minuteRange, QuickMenuPreview } from './QuickMenuPreview';

type GuestApi = {
  frontDoorStatus: (branchId: string) => Promise<FrontDoorStatus>;
  guestQuickMenu: (branchId: string) => Promise<GuestQuickMenu>;
  joinQueue: (input: { branchId: string; partySize: number; timeBudgetMinutes: number; language: 'vi' | 'en'; nickname?: string; notificationOptIn?: boolean; contact?: string }, idempotencyKey: string) => Promise<QueueEntry>;
  guestQueue: (queueId: string, accessToken: string) => Promise<QueueEntry>;
  leaveQueue: (queueId: string, accessToken: string, idempotencyKey: string) => Promise<QueueEntry>;
};

type Props = { api?: GuestApi; branchId: string };

const savedQueueKey = (branchId: string) => `luminex.guest.queue.${branchId}`;

function waiting(entry: QueueEntry) {
  return entry.status === 'WAITING' || entry.status === 'CALLED';
}

function readQueue(branchId: string): QueueEntry | null {
  try {
    const saved = sessionStorage.getItem(savedQueueKey(branchId));

    if (!saved) return null;
    // SAFETY: The app writes the value and validates its branch and identifiers before reuse.
    const entry = JSON.parse(saved) as QueueEntry;

    return entry?.branchId === branchId && entry.id && entry.accessToken &&
      Object.keys(queueStatusCopy).includes(entry.status) && entry.status !== 'LEFT' ? entry : null;
  } catch {
    return null;
  }
}

const operatingStateCopy: Record<FrontDoorStatus['operatingState'], Record<GuestLanguage, string>> = {
  OPEN: { vi: 'Đang nhận khách', en: 'Accepting guests' },
  PAUSED: { vi: 'Tạm dừng nhận khách', en: 'Temporarily paused' },
  FULL: { vi: 'Đã đủ chỗ chờ', en: 'Queue is full' },
  CLOSED: { vi: 'Ngoài giờ phục vụ', en: 'Currently closed' }
};

const confidenceCopy = {
  HIGH: { vi: 'cao', en: 'high' },
  MEDIUM: { vi: 'trung bình', en: 'moderate' },
  LOW: { vi: 'thấp', en: 'low' }
};

const queueStatusCopy: Record<QueueEntry['status'], { vi: string; en: string }> = {
  WAITING: { vi: 'Đang chờ', en: 'Waiting' },
  CALLED: { vi: 'Đến lượt', en: 'Called' },
  SEATED: { vi: 'Đã xếp bàn', en: 'Seated' },
  LEFT: { vi: 'Đã rời hàng', en: 'Left queue' },
  CANCELLED: { vi: 'Đã hủy', en: 'Cancelled' },
  EXPIRED: { vi: 'Đã hết hạn', en: 'Expired' }
};

function GuestQueueResult({ entry, isVi, submitting, onLeave, onRefresh, stale, lastUpdatedAt, error }: { entry: QueueEntry; isVi: boolean; submitting: boolean; onLeave: () => void; onRefresh: () => void; stale: boolean; lastUpdatedAt: string | null; error: string }) {
  const copy = queueStatusCopy[entry.status];
  const called = entry.status === 'CALLED';

  return <section className="guest-result" aria-labelledby="guest-title">
    <h1 id="guest-title" className="guest-receipt-title">{isVi ? 'MÃ HÀNG CHỜ' : 'QUEUE CODE'}</h1>
    <strong className="queue-code">{entry.queueCode}</strong>
    <p>{called ? (isVi ? 'Đến lượt bạn. Vui lòng gặp Host.' : 'Your table is ready. Please see the Host.') : entry.status === 'LEFT' ? (isVi ? 'Bạn đã rời hàng chờ.' : 'You left the queue.') : (isVi ? 'Đã ghi nhận. Giữ màn hình này để theo dõi.' : 'You are in line. Keep this screen to follow your status.')}</p>
    <div className="guest-status-card" aria-live="polite">
      <span className={`status-badge status-${entry.status.toLowerCase()}`}>{isVi ? copy.vi : copy.en}</span>
      <span>{entry.partySize} {isVi ? 'khách' : 'guests'} · {entry.timeBudgetMinutes} {isVi ? 'phút chờ tối đa' : 'min wait budget'}</span>
    </div>
    <div className="guest-refresh-meta" role="status">
      <span className={stale ? 'freshness-stale' : 'freshness-fresh'}>{stale ? (isVi ? 'Dữ liệu có thể đã cũ' : 'Data may be stale') : (isVi ? 'Đã cập nhật' : 'Updated')}</span>
      <span>{lastUpdatedAt ? new Date(lastUpdatedAt).toLocaleTimeString(isVi ? 'vi-VN' : 'en-US', { hour: '2-digit', minute: '2-digit' }) : '—'}</span>
    </div>
    {error && <p className="guest-error" role="alert">{error}</p>}
    {waiting(entry) && <div className="guest-result-actions">
      <button className="guest-secondary" onClick={onLeave} disabled={submitting}>{submitting ? '…' : isVi ? 'Rời hàng chờ' : 'Leave the queue'}</button>
      <button className="guest-text-button" onClick={onRefresh} disabled={submitting}>{isVi ? 'Cập nhật lại' : 'Retry update'}</button>
    </div>}
  </section>;
}

export function GuestFrontDoor({ api = guestApi, branchId }: Props) {
  const [language, setLanguage] = useState<GuestLanguage>('vi');
  const [partySize, setPartySize] = useState(2);
  const [timeBudgetMinutes, setTimeBudgetMinutes] = useState(30);
  const [nickname, setNickname] = useState('');
  const [notificationOptIn, setNotificationOptIn] = useState(false);
  const [contact, setContact] = useState('');
  const [status, setStatus] = useState<FrontDoorStatus | null>(null);
  const [entry, setEntry] = useState(() => readQueue(branchId));
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [error, setError] = useState('');
  const currentEntry = useRef(entry);
  const refreshing = useRef(false);
  const joinAttempt = useRef<{ input: string; key: string } | null>(null);

  function saveEntry(next: QueueEntry) {
    currentEntry.current = next;
    setEntry(next);
    setLastUpdatedAt(new Date().toISOString());
    const key = savedQueueKey(branchId);

    if (next.status === 'LEFT') sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(next));
  }

  async function refresh() {
    const tracked = currentEntry.current;

    if (refreshing.current || (tracked && !waiting(tracked))) return;
    refreshing.current = true;

    try {
      if (tracked) {
        const next = await api.guestQueue(tracked.id, tracked.accessToken);

        if (currentEntry.current !== tracked) return;
        saveEntry(next);
      } else {
        const next = await api.frontDoorStatus(branchId);
        setStatus(next);
      }

      setStale(false);
    } catch {
      if (currentEntry.current === tracked) setStale(true);
    } finally {
      refreshing.current = false;
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();

    return observeLiveRefresh(refresh, 15000);
  }, [branchId]);

  async function submit(event: FormEvent) {
    event.preventDefault();

    if (submitting || stale || status?.operatingState !== 'OPEN' || currentEntry.current) return;
    setSubmitting(true);
    setError('');

    if (notificationOptIn && !contact.trim()) {
      setError(language === 'vi' ? 'Vui lòng nhập số điện thoại hoặc email để nhận thông báo.' : 'Add a phone number or email to receive notifications.');
      setSubmitting(false);

      return;
    }

    const input = { branchId, partySize, timeBudgetMinutes, language, nickname: nickname.trim() || undefined, notificationOptIn, contact: notificationOptIn ? contact.trim() : undefined };
    const fingerprint = JSON.stringify(input);

    if (joinAttempt.current?.input !== fingerprint) joinAttempt.current = { input: fingerprint, key: `guest-${crypto.randomUUID()}` };

    try {
      const next = await api.joinQueue(input, joinAttempt.current.key);
      joinAttempt.current = null;
      saveEntry(next);
      setStale(false);
    } catch {
      setError(language === 'vi' ? 'Chưa xác nhận được lượt chờ. Thử gửi lại hoặc báo nhân viên.' : 'We could not confirm your place in line. Try again or ask the staff.');
    } finally {
      setSubmitting(false);
    }
  }

  async function leave() {
    if (!entry) return;

    setSubmitting(true);
    setError('');

    try {
      const next = await api.leaveQueue(entry.id, entry.accessToken, `leave-${entry.id}`);
      saveEntry(next);
      setStale(false);
    } catch {
      setError(language === 'vi' ? 'Chưa xác nhận rời hàng chờ. Thử lại hoặc báo nhân viên.' : 'We could not confirm that you left the queue. Try again or ask the staff.');
    } finally {
      setSubmitting(false);
    }
  }

  const isVi = language === 'vi';
  const closed = status?.operatingState !== 'OPEN';
  const stateCopy = status ? operatingStateCopy[status.operatingState] : null;
  const hasWaitEstimate = !stale && (status?.operatingState === 'OPEN' || status?.operatingState === 'FULL');

  return <main className="guest-page" lang={language}>
    <section className={`guest-card guest-front-door${entry ? ' guest-ticket' : ''}`} aria-labelledby="guest-title">
      <GuestHeader language={language} onLanguage={setLanguage} />
      {entry ? <GuestQueueResult entry={entry} isVi={isVi} submitting={submitting} onLeave={() => void leave()} onRefresh={() => void refresh()} stale={stale} lastUpdatedAt={lastUpdatedAt} error={error} /> :
        <div className="guest-front-layout">
          <div className="guest-visit">
            <h1 id="guest-title">{isVi ? 'Tình trạng bàn' : 'Table availability'}</h1>
            {loading ? <p className="guest-loading" role="status"><span className="spinner" />{isVi ? 'Đang kiểm tra bàn…' : 'Checking tables…'}</p> : status && stateCopy ? <>
              <div className={`guest-availability state-${status.operatingState.toLowerCase()}`}>
                <p className="guest-state" role="status">{stateCopy[language]}</p>
                <dl className="guest-indicators">
                  <div><dt>{isVi ? 'Bàn sẵn sàng' : 'Tables ready'}</dt><dd>{status.availableTables}</dd></div>
                  <div><dt>{isVi ? 'Chờ bàn' : 'Table wait'}</dt><dd>{hasWaitEstimate ? minuteRange(status.estimatedWait.min, status.estimatedWait.max, language) : '—'}</dd></div>
                </dl>
              </div>
              <div className="guest-refresh-meta">
                <span role="status">{stale ? (isVi ? 'Dữ liệu có thể đã cũ' : 'Data may be stale') : <>
                  {isVi ? 'Cập nhật lúc' : 'Updated at'} <time dateTime={status.asOf}>{new Date(status.asOf).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })}</time>
                </>}</span>
                <button type="button" className="guest-text-button" onClick={() => void refresh()}>{isVi ? 'Cập nhật lại' : 'Retry'}</button>
              </div>
              {hasWaitEstimate && <details className="guest-estimate">
                <summary>{isVi ? 'Về thời gian chờ' : 'About the wait estimate'}</summary>
                <p>{isVi ? 'Độ tin cậy' : 'Confidence'} {confidenceCopy[status.confidence][language]}. {isVi ? 'Nhân viên sẽ xác nhận khi có bàn.' : 'The host will confirm when a table is ready.'}</p>
              </details>}
            </> : <div className="guest-error-box">
              <p className="guest-error" role="status">{isVi ? 'Chưa tải được tình trạng bàn.' : 'Table availability is unavailable.'}</p>
              <button className="guest-primary" onClick={() => void refresh()}>{isVi ? 'Cập nhật lại' : 'Retry'}</button>
            </div>}
            <div className="guest-form-grid">
              {!loading && status && <label>{isVi ? 'Số khách' : 'Party size'}<input form="guest-join-queue" type="number" min="1" max="20" required value={partySize} aria-invalid={partySize < 1 || partySize > 20} onChange={(event) => setPartySize(Number(event.target.value))} /></label>}
              <label className="quick-guest-budget">{isVi ? 'Quỹ thời gian' : 'Time available'}
                <select value={timeBudgetMinutes} onChange={(event) => setTimeBudgetMinutes(Number(event.target.value))}>
                  {[15, 30, 45, 60, 90].map((minutes) => <option key={minutes} value={minutes}>{minutes} {isVi ? 'phút' : 'min'}</option>)}
                </select>
              </label>
            </div>
            {!loading && status && <form id="guest-join-queue" className="guest-form" onSubmit={submit}>
              {!stale && status.operatingState === 'OPEN' && status.estimatedWait.max > timeBudgetMinutes && <p className="field-help">{isVi ? 'Bạn có thể phải chờ bàn lâu hơn thời gian đã chọn.' : 'The table wait may exceed the time you have.'}</p>}
              <details className="guest-options"><summary>{isVi ? 'Thêm tên hoặc thông báo' : 'Add name or notifications'}</summary>
                <label>{isVi ? 'Tên gọi (không bắt buộc)' : 'Name (optional)'}<input autoComplete="nickname" value={nickname} onChange={(event) => setNickname(event.target.value)} maxLength={60} /></label>
                <label className="guest-checkbox"><input type="checkbox" checked={notificationOptIn} onChange={(event) => setNotificationOptIn(event.target.checked)} />{isVi ? 'Nhận thông báo khi đến lượt' : 'Notify me when it is my turn'}</label>
              </details>
              {notificationOptIn && <label>{isVi ? 'Số điện thoại hoặc email' : 'Phone number or email'}<input required value={contact} onChange={(event) => setContact(event.target.value)} maxLength={160} /><small className="field-help">{isVi ? 'Chỉ dùng để thông báo lượt này.' : 'Only used to notify you for this visit.'}</small></label>}
              {error && <p className="guest-error" role="alert">{error}</p>}
              <button className="guest-primary" disabled={submitting || closed || stale}>{submitting ? (isVi ? 'Đang ghi nhận…' : 'Joining…') : closed ? (isVi ? 'Hiện chưa nhận khách' : 'Not accepting guests') : (isVi ? 'Vào hàng chờ' : 'Join the queue')}</button>
            </form>}
            <a className="guest-menu-link" href="#quick-guest-title">{isVi ? 'Xem món nhanh' : 'See quick dishes'}</a>
          </div>
          <QuickMenuPreview key={branchId} branchId={branchId} getMenu={api.guestQuickMenu} language={language} budget={timeBudgetMinutes}
            wait={hasWaitEstimate ? status.estimatedWait : null} canSuggest={!stale && !closed} />
        </div>}
      <GuestFooter>{isVi ? 'Cần hỗ trợ? Hỏi nhân viên tại cửa.' : 'Need help? Ask a staff member at the entrance.'}</GuestFooter>
    </section>
  </main>;
}
