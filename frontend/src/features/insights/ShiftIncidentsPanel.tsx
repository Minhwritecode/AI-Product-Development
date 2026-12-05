import { useCallback, useEffect, useRef, useState } from 'react';
import type { ShiftIncident, ShiftIncidents } from '../../lib/api';
import type { StockDayItem } from '../stock-day/types';
import { api } from '../../lib/client';
import './shift-incidents.css';

const kinds = {
  TICKET_DELAY: { title: 'Phiếu trễ', view: 'kds', anchor: 'ticket-', label: 'Mở phiếu' },
  TICKET_SHORTAGE: { title: 'Thiếu món', view: 'kds', anchor: 'ticket-', label: 'Mở phiếu' },
  QR_REQUEST: { title: 'Yêu cầu QR chưa nhận', view: 'foh', anchor: 'request-', label: 'Mở yêu cầu' },
  CLEANING: { title: 'Bàn chờ vệ sinh', view: 'floor', anchor: 'table-', label: 'Mở bàn' },
  STOCK_ALERT: { title: 'Cảnh báo tồn kho', view: 'stock-day', anchor: 'stock-day', label: 'Mở chứng từ kho' }
};

function sourceHref(row: ShiftIncident, branchId: string) {
  const source = kinds[row.kind];
  const query = new URLSearchParams({ view: source.view, branchId });

  if (row.station) query.set('station', row.station);

  if (row.kind === 'STOCK_ALERT') {
    const closing = /^stock-day:(\d{4}-\d{2}-\d{2}):(.+)$/.exec(row.targetId);

    if (closing) {
      query.set('date', closing[1]);
      query.set('stage', 'closing');

      return `/?${query}#stock-item-${encodeURIComponent(closing[2])}`;
    }

    query.set('stage', 'live');
    const anchor = row.targetId.startsWith('stock-day-incident_') ? `stock-incident-${encodeURIComponent(row.targetId)}` : 'stock-day';

    return `/?${query}#${anchor}`;
  }

  return `/?${query}#${source.anchor}${encodeURIComponent(row.targetId)}`;
}

function elapsed(start: string, finish: string) {
  const minutes = Math.max(0, Math.floor((Date.parse(finish) - Date.parse(start)) / 60000));

  if (minutes < 1) return 'Dưới 1 phút';

  if (minutes < 60) return `${minutes} phút`;

  return `${Math.floor(minutes / 60)} giờ ${minutes % 60} phút`;
}

export function ShiftIncidentsPanel({ token, branchId, timezone, canAcknowledge, canReadStock }: {
  token: string; branchId: string; timezone: string; canAcknowledge: boolean; canReadStock: boolean;
}) {
  const [board, setBoard] = useState<ShiftIncidents>();
  const [risk, setRisk] = useState<{ items: StockDayItem[]; stale: boolean }>({ items: [], stale: false });
  const [error, setError] = useState('');
  const [action, setAction] = useState('');
  const [feedback, setFeedback] = useState('');
  const generation = useRef(0);
  const retry = useRef(new Map<string, string>());

  const load = useCallback(async () => {
    const request = ++generation.current;

    if (canReadStock) void api.stockDay(token, branchId).then((report) => {
      if (generation.current === request) setRisk({ items: report.items.filter((item) => item.risk !== null), stale: false });
    }).catch(() => {
      if (generation.current === request) setRisk((previous) => ({ ...previous, stale: true }));
    });

    try {
      const result = await api.shiftIncidents(token, branchId);

      if (generation.current !== request) return;
      setBoard(result);
      setError('');
    } catch (caught) {
      if (generation.current !== request) return;
      setError(caught instanceof Error ? caught.message : 'Không tải được sự cố.');
    }
  }, [branchId, canReadStock, token]);

  useEffect(() => {
    void load();
    const interval = window.setInterval(() => { if (!document.hidden) void load(); }, 20000);

    return () => { window.clearInterval(interval); generation.current += 1; };
  }, [load]);

  async function acknowledge(row: ShiftIncident) {
    const key = retry.current.get(row.id) ?? crypto.randomUUID();

    retry.current.set(row.id, key);
    setAction(row.id);
    setFeedback('');

    try {
      await api.acknowledgeShiftIncident(token, branchId, row.id, key);
      retry.current.delete(row.id);
      setFeedback(`Đã nhận ${kinds[row.kind].title.toLowerCase()} · ${row.location}.`);
      await load();
    } catch (caught) {
      setFeedback(caught instanceof Error ? caught.message : 'Chưa nhận được sự cố.');
    } finally {
      setAction('');
    }
  }

  const unclaimed = board?.items.filter((row) => !row.acknowledgedAt).length ?? 0;

  return <section className="operations-view shift-incidents" aria-labelledby="shift-incidents-title">
    <header className="workspace-heading shift-incidents-heading">
      <div><h1 id="shift-incidents-title">Sự cố trong ca</h1><p>Nhận xử lý để ghi người tiếp nhận. Mở chứng từ để thực hiện thao tác.</p></div>
      <button className="button button-secondary" onClick={() => void load()}>Cập nhật</button>
    </header>
    {!board && !error && <p role="status">Đang tải sự cố…</p>}
    {error && <p role="alert" className="form-error">{board ? 'Dữ liệu có thể đã cũ. ' : ''}{error}</p>}
    {feedback && <p role="status">{feedback}</p>}
    {(risk.items.length > 0 || risk.stale) && <section className="panel shift-incidents-risk" aria-labelledby="shift-stock-risk">
      <h2 id="shift-stock-risk">Tồn kho cần kiểm tra trong ca</h2>
      {risk.stale && <p role="status">Cảnh báo kho chưa cập nhật.</p>}
      {risk.items.length > 0 && <ul>{risk.items.slice(0, 5).map((item) => <li key={item.ingredientId}>
        <strong>{item.ingredient}</strong> · {item.risk === 'ABOVE_FORECAST' ? 'Đã dùng vượt dự kiến đầu ngày' : 'Tồn ước tính chạm ngưỡng bổ sung'}
      </li>)}</ul>}
      <a className="incident-source" href={`/?${new URLSearchParams({ view: 'stock-day', branchId, stage: 'live' })}#stock-day`}>Xem tồn kho trong ca{risk.items.length > 5 ? ` (${risk.items.length} nguyên liệu)` : ''}</a>
    </section>}
    {board && <>
      <p className="shift-incidents-summary"><strong>{unclaimed} chờ quản lý nhận</strong><span>Cập nhật {new Intl.DateTimeFormat('vi-VN', { timeZone: timezone, hour: '2-digit', minute: '2-digit' }).format(new Date(board.asOf))}</span></p>
      {board.truncated && <p>Đang hiển thị 100 sự cố cũ nhất còn mở.</p>}
      {board.items.length === 0 && <p className="panel shift-incidents-empty">Không có sự cố đang mở trong chi nhánh.</p>}
      {board.items.length > 0 && <ul className="panel incident-list" aria-label="Sự cố đang mở">
        {board.items.map((row) => <li className="incident-row" key={row.id}>
          <div className="incident-item"><h2>{kinds[row.kind].title} · {row.location}</h2>
            {row.detail && <p>{row.detail}</p>}<a className="incident-source" href={sourceHref(row, branchId)}>{kinds[row.kind].label}</a></div>
          <div className="incident-owner"><span>Phụ trách</span><strong>{row.owner ?? 'Chưa phân công'}</strong></div>
          <div className="incident-time"><span>{row.acknowledgedAt ? 'Thời gian đến lúc nhận' : 'Đang chờ'}</span>
            <strong>{elapsed(row.occurredAt, row.acknowledgedAt ?? board.asOf)}</strong></div>
          {row.acknowledgedAt ? <span className="incident-received">Đã nhận</span> : canAcknowledge &&
            <button className="button button-primary" disabled={Boolean(action || error)} onClick={() => void acknowledge(row)}>{action === row.id ? 'Đang nhận…' : 'Nhận xử lý'}</button>}
        </li>)}
      </ul>}
    </>}
  </section>;
}
