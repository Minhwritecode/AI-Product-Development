import { observeLiveRefresh } from '../../lib/live-refresh';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { createApiClient, StationTicket } from '../../lib/api';

type Props = { api: ReturnType<typeof createApiClient>; token: string; branchId: string };

const stationNames = { KITCHEN: 'Bếp', BAR: 'Quầy bar' };

export function ServingPanel({ api, token, branchId }: Props) {
  const [tickets, setTickets] = useState<StationTicket[] | null>(null);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [asOf, setAsOf] = useState('');
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const pending = useRef<{ operation: string; key: string } | undefined>(undefined);

  const refresh = useCallback(async () => {
    const request = ++revision.current;

    try {
      const rows = await api.servingQueue(token, branchId);

      if (request !== revision.current) return;
      setTickets(rows);
      setAsOf(new Date().toLocaleTimeString('vi-VN'));
      setError('');
    } catch (caught) {
      if (request === revision.current) setError(caught instanceof Error ? caught.message : 'Không tải được hàng phục vụ.');
    }
  }, [api, token, branchId]);

  useEffect(() => {
    void refresh();
    const stop = observeLiveRefresh(refresh, 10000);

    return () => { stop(); revision.current += 1; };
  }, [refresh]);

  async function command(ticketId: string, action: 'pick-up' | 'serve') {
    const operation = `${ticketId}:${action}`;
    const key = pending.current?.operation === operation ? pending.current.key : crypto.randomUUID();
    pending.current = { operation, key };
    setBusy(true);
    setActionError('');

    try {
      await api.commandTicket(token, ticketId, action, undefined, key);
      pending.current = undefined;
      await refresh();
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : 'Không lưu được thao tác.');
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  const groups = new Map<string, StationTicket[]>();

  for (const ticket of tickets ?? []) {
    const group = ticket.coursePolicy === 'SERVE_TOGETHER' ? ticket.orderId : ticket.id;
    const items = groups.get(group) ?? [];
    items.push(ticket);
    groups.set(group, items);
  }

  return <section className="operations-view kds-view" aria-labelledby="serving-title">
    <header className="workspace-heading"><h1 id="serving-title">Phục vụ món</h1>
      <button className="button button-secondary" onClick={() => void refresh()}>Làm mới</button>
    </header>
    <p className="kds-freshness" role="status">{error ? (asOf ? `Dữ liệu có thể đã cũ · cập nhật lúc ${asOf}` : 'Không tải được hàng phục vụ') :
      asOf ? `Cập nhật lúc ${asOf}` : 'Đang tải hàng phục vụ…'}</p>
    {error && <p className="form-error" role="alert">{error}</p>}
    {actionError && <p className="form-error" role="alert">{actionError}</p>}
    <div className="serving-grid">
      {[...groups].map(([key, group]) => {
        const first = group[0];
        const waiting = first.waitingFor ?? [];
        const ready = group.find((ticket) => ticket.status === 'READY');
        const picked = group.find((ticket) => ticket.status === 'PICKED_UP');
        const target = ready ?? picked;
        const together = first.coursePolicy === 'SERVE_TOGETHER';

        return <article key={key} className="serving-card">
          <header className="kds-card-header">
            <div><h2>{first.tableLabel}</h2><p>Lượt {first.roundNumber}{together && ' · Ra cùng lúc'}</p></div>
          </header>
          {group.map((ticket) => <section key={ticket.id} className="serving-ticket">
            <h3>{stationNames[ticket.stationCode]} <span>{ticket.status === 'READY' ? 'Sẵn sàng' : ticket.status === 'PICKED_UP' ? 'Đang bưng' : ticket.status === 'REJECTED' ? 'Đã từ chối' : 'Đang chờ xử lý'}</span></h3>
            <ul className="serving-items">{ticket.lines.map((line, index) => <li key={index}>
              <strong>{line.quantity} × {line.itemName}</strong>
            {(line.modifierLabels ?? line.modifierOptionIds)?.map((modifier) => <p className="kds-guest-note" key={modifier}>{modifier}</p>)}
              {line.guestNote && <div>{line.guestNote}</div>}
              {line.allergenNote && <div className="allergen-alert-inline">Dị ứng · {line.allergenNote}</div>}
            </li>)}</ul>
            {ticket.status === 'DELAYED' && <p className="kds-exception-box kds-box-delay">
              {ticket.shortage?.at === ticket.delayedAt && ticket.shortage
                ? `Thiếu ${ticket.shortage.quantity} × ${ticket.lines[ticket.shortage.lineIndex]?.itemName} · ${ticket.shortage.reason}`
                : ticket.delayReason}
            </p>}
            {ticket.status === 'REJECTED' && <p className="kds-exception-box kds-box-reject">{ticket.rejectReason}</p>}
          </section>)}
          {target && waiting.length > 0 && <p className="kds-exception-box kds-box-delay">Chờ {waiting.map((station) => stationNames[station]).join(' và ')} hoàn tất lượt.</p>}
          {target && waiting.length === 0 && <button type="button" className="button button-primary" disabled={busy || Boolean(error)}
            onClick={() => void command(target.id, ready ? 'pick-up' : 'serve')}>
            {ready ? (together ? 'Nhận cả lượt' : 'Nhận bưng món') : (together ? 'Đã phục vụ cả lượt' : 'Đã phục vụ')}
          </button>}
        </article>;
      })}
    </div>
    {tickets && groups.size === 0 && !error && <p className="empty-state">Chưa có món chờ phục vụ hoặc cần xử lý.</p>}
  </section>;
}
