import { observeLiveRefresh } from '../../lib/live-refresh';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { createApiClient, StationCode, StationCommand, StationCommandDetails, StationTicket, TicketStatus } from '../../lib/api';
import { MenuAvailabilityPanel } from './MenuAvailabilityPanel';

type Props = { api: ReturnType<typeof createApiClient>; token: string; branchId: string };

const stationNames = { KITCHEN: 'Bếp', BAR: 'Quầy bar' };

const statuses: Record<TicketStatus, string> = {
  NEW: 'Mới', ACCEPTED: 'Đã nhận', PREPARING: 'Đang chế biến',
  READY: 'Chờ phục vụ', PICKED_UP: 'Đang bưng', SERVED: 'Đã phục vụ',
  DELAYED: 'Đang chờ xử lý', REJECTED: 'Đã từ chối', CANCELLED: 'Đã hủy'
};

const filters = [
  { name: 'Đang xử lý', statuses: ['NEW', 'ACCEPTED', 'PREPARING', 'DELAYED'] },
  { name: 'Chờ phục vụ', statuses: ['READY', 'PICKED_UP'] },
  { name: 'Sự cố', statuses: ['DELAYED', 'REJECTED'] }
];

const nextAction: Partial<Record<TicketStatus, { command: StationCommand; label: string }>> = {
  NEW: { command: 'accept', label: 'Nhận phiếu' },
  ACCEPTED: { command: 'start', label: 'Bắt đầu chế biến' },
  PREPARING: { command: 'ready', label: 'Món đã sẵn sàng' },
  DELAYED: { command: 'start', label: 'Tiếp tục chế biến' }
};

const detailLabels = { delay: 'Báo trễ', shortage: 'Báo thiếu món', handover: 'Bàn giao', reject: 'Từ chối phiếu' };

type DetailAction = keyof typeof detailLabels;

function TicketActionForm({ ticket, action, api, token, busy, error, onClose, onSubmit }: {
  ticket: StationTicket;
  action: DetailAction;
  api: Props['api'];
  token: string;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSubmit: (details: StationCommandDetails) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [recipients, setRecipients] = useState<Array<{ id: string; name: string }> | null>(null);
  const [recipientError, setRecipientError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [lineIndex, setLineIndex] = useState(0);
  const [reason, setReason] = useState('');
  const validRecipients = recipients?.filter((recipient) => recipient.id !== ticket.handover?.recipientId);

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    if (action !== 'handover') return;
    let current = true;

    api.stationRecipients(token, ticket.stationCode, ticket.branchId).then((people) => {
      if (current) setRecipients(people);
    }).catch(() => {
      if (current) setRecipientError('Không tải được nhân viên tại trạm.');
    });

    return () => { current = false; };
  }, [action, api, attempt, ticket.branchId, ticket.stationCode, token]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const details = { reason: reason.trim() };

    if (action === 'handover') return onSubmit({ ...details, recipientId: String(fields.get('recipientId')) });

    if (action === 'shortage') return onSubmit({ ...details, lineIndex, quantity: Number(fields.get('quantity')) });
    onSubmit(details);
  }

  return <dialog ref={dialog} className="station-dialog" aria-labelledby="station-action-title"
    onCancel={(event) => { event.preventDefault();

 if (!busy) onClose(); }}>
    <form onSubmit={submit}>
      <header><h2 id="station-action-title">{detailLabels[action]}</h2><p>{ticket.tableLabel} · Lượt {ticket.roundNumber}</p></header>
      {action === 'handover' && <label>Người nhận
        <select name="recipientId" required disabled={!validRecipients?.length} defaultValue="">
          <option value="">{recipients ? 'Chọn nhân viên' : 'Đang tải nhân viên…'}</option>
          {validRecipients?.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
        </select>
      </label>}
      {recipientError && <div role="alert">{recipientError} <button type="button" className="button button-secondary" onClick={() => {
        setRecipientError(''); setAttempt(attempt + 1);
      }}>Thử lại</button></div>}
      {validRecipients?.length === 0 && <p>Chưa có người nhận khác được phân công tại trạm.</p>}
      {action === 'shortage' && <>
        <label>Dòng món<select value={lineIndex} onChange={(event) => setLineIndex(Number(event.target.value))}>
          {ticket.lines.map((line, index) => <option key={index} value={index}>{line.quantity} × {line.itemName}{line.guestNote ? ` · ${line.guestNote}` : ''}</option>)}
        </select></label>
        <label>Số phần thiếu<input key={lineIndex} name="quantity" type="number" required min={1} max={ticket.lines[lineIndex]?.quantity} defaultValue={1} /></label>
      </>}
      <label>{action === 'handover' ? 'Ghi chú bàn giao' : 'Lý do'}<textarea value={reason} onChange={(event) => setReason(event.target.value)} required maxLength={200} rows={3} /></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <footer className="button-row">
        <button type="button" className="button button-secondary" disabled={busy} onClick={onClose}>Hủy</button>
        <button className="button button-primary" disabled={busy || !reason.trim() || (action === 'handover' && !validRecipients?.length)}>
          {busy ? 'Đang lưu…' : detailLabels[action]}
        </button>
      </footer>
    </form>
  </dialog>;
}

function StationBoard({ api, token, branchId, station }: Props & { station: StationCode }) {
  const [tickets, setTickets] = useState<StationTicket[] | null>(null);
  const [filter, setFilter] = useState(0);
  const [asOf, setAsOf] = useState('');
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [actionError, setActionError] = useState('');
  const [detail, setDetail] = useState<{ ticket: StationTicket; action: DetailAction } | null>(null);
  const [requestedTicket, setRequestedTicket] = useState(() => window.location.hash.slice(1));
  const [availabilityVersion, setAvailabilityVersion] = useState(0);
  const retry = useRef<{ fingerprint: string; key: string } | undefined>(undefined);
  const focusedTicket = useRef('');
  const revision = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++revision.current;

    try {
      const rows = await api.stationTickets(token, station, branchId);

      if (request !== revision.current) return;
      setTickets(rows);
      setAsOf(new Date().toLocaleTimeString('vi-VN'));
      setError('');
    } catch (caught) {
      if (request === revision.current) setError(caught instanceof Error ? caught.message : 'Không tải được phiếu.');
    }
  }, [api, branchId, station, token]);

  useEffect(() => {
    void refresh();
    const stop = observeLiveRefresh(refresh, 10000);

    return () => { stop(); revision.current += 1; };
  }, [refresh]);

  useEffect(() => {
    function followTicket() {
      focusedTicket.current = '';
      setRequestedTicket(window.location.hash.slice(1));
    }

    window.addEventListener('hashchange', followTicket);

    return () => window.removeEventListener('hashchange', followTicket);
  }, []);

  useEffect(() => {
    if (!requestedTicket.startsWith('ticket-') || requestedTicket === focusedTicket.current) return;
    const ticket = tickets?.find((row) => `ticket-${encodeURIComponent(row.id)}` === requestedTicket);
    const element = ticket && document.getElementById(`ticket-${ticket.id}`);

    if (element) {
      focusedTicket.current = requestedTicket;
      element.focus();
    }
  }, [tickets, requestedTicket]);

  async function submit(ticket: StationTicket, command: StationCommand, details?: StationCommandDetails) {
    const fingerprint = JSON.stringify([ticket.id, command, details]);
    const key = retry.current?.fingerprint === fingerprint ? retry.current.key : crypto.randomUUID();
    retry.current = { fingerprint, key };
    setBusyId(ticket.id);
    setActionError('');

    try {
      await api.commandTicket(token, ticket.id, command, details, key);

      if (command === 'shortage') setAvailabilityVersion((value) => value + 1);
      retry.current = undefined;
      setDetail(null);
      await refresh();
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : 'Không lưu được thao tác. Thử lại.');
    } finally {
      setBusyId('');
    }
  }

  const displayed = tickets?.filter((ticket) => filters[filter].statuses.includes(ticket.status)
    || `ticket-${encodeURIComponent(ticket.id)}` === requestedTicket) ?? [];

  return <>
    <div className="kds-filter-bar">
      <div className="button-row" aria-label="Lọc phiếu">
        {filters.map((item, index) => <button key={item.name} className="button button-secondary" aria-pressed={filter === index}
          onClick={() => { setFilter(index); setRequestedTicket(''); }}>{item.name}{tickets && ` (${tickets.filter((ticket) => item.statuses.includes(ticket.status)).length})`}</button>)}
      </div>
      <button className="button button-secondary" onClick={() => void refresh()}>Làm mới</button>
    </div>
    <p className="kds-freshness" role="status">{error ? (asOf ? `Dữ liệu có thể đã cũ · cập nhật lúc ${asOf}` : 'Không tải được phiếu') :
      asOf ? `Cập nhật lúc ${asOf}` : 'Đang tải phiếu…'}</p>
    {error && <p className="form-error" role="alert">{error}</p>}
    {actionError && !detail && <p className="form-error" role="alert">{actionError}</p>}
    <MenuAvailabilityPanel api={api} token={token} branchId={branchId} station={station} refreshVersion={availabilityVersion} />
    <div className="kds-grid">
      {displayed.map((ticket) => {
        const primary = nextAction[ticket.status];
        const busy = Boolean(busyId);
        const shortage = ticket.shortage;

        return <article key={ticket.id} id={`ticket-${ticket.id}`} tabIndex={-1} className="kds-card" aria-label={`${ticket.tableLabel}, lượt ${ticket.roundNumber}`}>
          <header className="kds-card-header">
            <div><h2>{ticket.tableLabel}</h2><p>Lượt {ticket.roundNumber}{ticket.coursePolicy === 'SERVE_TOGETHER' && ' · Ra cùng lúc'}</p></div>
            <div className="kds-card-meta">
              <strong>{statuses[ticket.status]}</strong>
              <time dateTime={ticket.createdAt}>{new Date(ticket.createdAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}</time>
            </div>
          </header>
          <ul className="kds-item-list">{ticket.lines.map((line, index) => <li key={index} className="kds-item-row">
            <strong>{line.quantity} × {line.itemName}</strong>
            {(line.modifierLabels ?? line.modifierOptionIds)?.map((modifier) => <p className="kds-guest-note" key={modifier}>{modifier}</p>)}
            {line.allergenNote && <p className="kds-allergen-alert">Dị ứng · {line.allergenNote}</p>}
            {line.guestNote && <p className="kds-guest-note">{line.guestNote}</p>}
          </li>)}</ul>
          {ticket.handover && <p className="kds-guest-note"><strong>Phụ trách · {ticket.handover.recipientName}</strong><br />{ticket.handover.reason}</p>}
          {ticket.status === 'DELAYED' && <p className="kds-exception-box kds-box-delay">
            {shortage?.at === ticket.delayedAt && shortage
              ? `Thiếu ${shortage.quantity} × ${ticket.lines[shortage.lineIndex]?.itemName} · ${shortage.reason}` : ticket.delayReason}
          </p>}
          {ticket.status === 'REJECTED' && <p className="kds-exception-box kds-box-reject">{ticket.rejectReason}</p>}
          {primary && <footer className="kds-card-actions">
            <button className="button button-primary" disabled={busy || Boolean(error)} onClick={() => void submit(ticket, primary.command)}>
              {busyId === ticket.id ? 'Đang lưu…' : primary.label}
            </button>
            <details><summary>Thao tác khác</summary><div className="button-row">
              {(['delay', 'shortage', 'handover', 'reject'] as const).map((action) => {
                if ((action === 'delay' && ticket.status === 'DELAYED') || (action === 'handover' && ticket.status === 'NEW')) return null;

                return <button key={action} className="button button-secondary" disabled={busy || Boolean(error)} onClick={() => {
                  setActionError(''); setDetail({ action, ticket });
                }}>{detailLabels[action]}</button>;
              })}
            </div></details>
          </footer>}
        </article>;
      })}
    </div>
    {tickets && !displayed.length && !error && <p className="empty-state">Không có phiếu trong mục này.</p>}
    {detail && <TicketActionForm {...detail} api={api} token={token} busy={Boolean(busyId)} error={actionError}
      onClose={() => { setDetail(null); setActionError(''); }} onSubmit={(details) => void submit(detail.ticket, detail.action, details)} />}
  </>;
}

export function StationKdsPanel({ roles, ...props }: Props & { roles: string[] }) {
  const allStations = roles.some((role) => ['OWNER', 'ADMIN', 'MANAGER'].includes(role));
  const stations = (['KITCHEN', 'BAR'] as const).filter((item) => allStations || roles.includes(item));

  const [station, setStation] = useState<StationCode>(() => {
    const requested = new URLSearchParams(window.location.search).get('station');

    return stations.find((code) => code === requested) ?? stations[0] ?? 'KITCHEN';
  });

  return <section className="operations-view kds-view" aria-labelledby="kds-title">
    <header className="workspace-heading"><h1 id="kds-title">{stations.length > 1 ? 'Bếp và quầy bar' : stationNames[station]}</h1>
      {stations.length > 1 && <div className="button-row" aria-label="Chọn trạm">
        {stations.map((item) => <button key={item} className="button button-secondary" aria-pressed={station === item}
          onClick={() => setStation(item)}>{stationNames[item]}</button>)}
      </div>}
    </header>
    <StationBoard key={`${props.branchId}:${station}`} {...props} station={station} />
  </section>;
}
