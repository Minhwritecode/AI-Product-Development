import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/client';
import { incidentLabels, type IncidentCategory, type StockDayCommand, type StockDayItem, type StockDayReport } from './types';
import './stock-day.css';

type Props = { token: string; branchId: string; canWrite: boolean; onOpenRequest?: () => void };

type Stage = 'opening' | 'live' | 'closing';

type Action = StockDayCommand['action'] | 'replenish';

function initialStage(): Stage {
  const stage = new URLSearchParams(window.location.search).get('stage');

  return stage === 'closing' || stage === 'live' ? stage : 'opening';
}

function initialDate() {
  const date = new URLSearchParams(window.location.search).get('date') ?? '';

  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '';
}

const stages: Array<{ id: Stage; label: string }> = [
  { id: 'opening', label: 'Đầu ngày' }, { id: 'live', label: 'Trong ca' }, { id: 'closing', label: 'Cuối ngày' }
];

const actionLabels: Record<Action, string> = {
  'record-opening': 'Ghi tồn đầu ngày', 'report-incident': 'Báo sự cố',
  'record-closing': 'Chốt số đếm', replenish: 'Gửi yêu cầu bổ sung'
};

const formatter = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 6 });

function measured(value: string | null, unit: string) {
  return value === null ? 'Chưa có số liệu' : `${formatter.format(Number(value))} ${unit}`;
}

function needsReplenishment(item: StockDayItem) {
  return Number(item.suggestedQuantity) > 0 ||
    (item.opening !== null && item.reorderPoint !== null && Number(item.opening) <= Number(item.reorderPoint));
}

function itemStatus(item: StockDayItem, stage: Stage) {
  if (item.opening === null) return 'Chưa kiểm đầu ngày';

  if (stage === 'opening') {
    if (needsReplenishment(item)) return 'Cần xem bổ sung';

    if (item.expectedDemand === null) return 'Chưa có dự kiến dùng';

    return 'Đủ cho mức dự kiến';
  }

  if (stage === 'live') {
    if (item.risk === 'ABOVE_FORECAST') return 'Đã dùng vượt dự kiến';

    if (item.risk === 'AT_OR_BELOW_REORDER') return 'Tồn ước tính đã chạm ngưỡng';

    if (item.remaining === null) return 'Chưa đủ dữ liệu để ước tính';

    return 'Đang theo dõi';
  }

  if (item.closing === null) return 'Chưa chốt';

  if (item.unexplained === null) return 'Thiếu dữ liệu đối chiếu';

  return Number(item.unexplained) === 0 ? 'Đã đối chiếu' : 'Có chênh lệch';
}

function measurements(item: StockDayItem, stage: Stage) {
  if (stage === 'opening') return [
    { label: 'Tồn đếm', value: item.opening },
    { label: 'Dự kiến dùng', value: item.expectedDemand },
    { label: 'Ngưỡng đặt', value: item.reorderPoint },
    { label: 'Đề xuất thêm', value: item.suggestedQuantity }
  ];

  if (stage === 'live') return [
    { label: 'Tồn đầu', value: item.opening },
    { label: 'Dùng theo định lượng', value: item.servedUsage },
    { label: 'Hao hụt đã ghi', value: item.recordedWaste },
    { label: 'Tồn ước tính', value: item.remaining }
  ];

  return [
    { label: 'Tồn đếm cuối', value: item.closing },
    { label: 'Tồn dự kiến', value: item.remaining },
    { label: 'Hao hụt đã ghi', value: item.recordedWaste },
    { label: 'Chênh chưa giải thích', value: item.unexplained }
  ];
}

type EditorProps = {
  item: StockDayItem; action: Action; report: StockDayReport; token: string;
  onCancel: () => void; onSaved: (notice: string) => void;
};

function StockDayEditor({ item, action, report, token, onCancel, onSaved }: EditorProps) {
  const [category, setCategory] = useState<IncidentCategory>('SPILL_BREAKAGE');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const attempt = useRef<{ input: string; key: string } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => { heading.current?.focus(); }, []);
  const rush = action === 'report-incident' && category === 'RUSH';
  const warehouses = report.locations.filter((location) => location.kind === 'WAREHOUSE');
  const branchLocations = report.locations.filter((location) => location.kind === 'BRANCH');

  function keyFor(input: StockDayCommand) {
    const serialized = JSON.stringify(input);

    if (!attempt.current || attempt.current.input !== serialized) {
      attempt.current = { input: serialized, key: crypto.randomUUID() };
    }

    return attempt.current.key;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (pending) return;
    const fields = new FormData(event.currentTarget);
    const quantity = Number(fields.get('quantity'));
    const date = report.businessDate;
    const ingredientId = item.ingredientId;
    setPending(true);
    setError('');

    try {
      if (action === 'replenish') {
        const fromLocationId = String(fields.get('fromLocationId') ?? '');
        const toLocationId = String(fields.get('toLocationId') ?? '');

        const input = { fromLocationId, toLocationId, reason: `Bổ sung theo kiểm đầu ngày ${date}`,
          lines: [{ ingredientId, requestedQuantity: quantity, unit: item.unit }] };

        const key = `stock-day-replenish:${report.branchId}:${date}:${ingredientId}:${fromLocationId}:${toLocationId}`;
        const request = await api.createStockRequest(token, input, key);
        onSaved(`Đã gửi yêu cầu tới kho. Mã ${request.id}.`);

        return;
      }

      const demand = String(fields.get('expectedDemand') ?? '');
      const reorderPoint = String(fields.get('reorderPoint') ?? '');
      const note = String(fields.get('note') ?? '').trim();

      const input: StockDayCommand = action === 'report-incident'
        ? { action, date, ingredientId, category, note, quantity: rush || fields.get('quantity') === '' ? undefined : quantity }
        : action === 'record-opening'
          ? { action, date, ingredientId, quantity, expectedDemand: demand === '' ? undefined : Number(demand),
            reorderPoint: reorderPoint === '' ? undefined : Number(reorderPoint) }
          : { action, date, ingredientId, quantity };

      await api.commandStockDay(token, report.branchId, input, keyFor(input));
      onSaved(action === 'report-incident' ? 'Đã gửi cảnh báo cho quản lý.' : 'Đã lưu số kiểm.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Chưa lưu được thao tác. Hãy thử lại.');
    } finally {
      setPending(false);
    }
  }

  const canSource = action !== 'replenish' || (warehouses.length > 0 && branchLocations.length > 0);

  return (
    <form className="stock-day-editor" onSubmit={submit} aria-label={actionLabels[action]}>
      <h4 ref={heading} tabIndex={-1}>{actionLabels[action]} · {item.ingredient}</h4>
      {action === 'report-incident' && <label>Loại sự cố<select value={category} onChange={(event) => {
        // SAFETY: All selectable values are rendered from the IncidentCategory keys.
        setCategory(event.target.value as IncidentCategory);
      }}>
        {Object.entries(incidentLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>}
      {action === 'replenish' && canSource && <>
        <label>Kho xuất<select name="fromLocationId" required>{warehouses.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
        <label>Kho nhận<select name="toLocationId" required>{branchLocations.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
      </>}
      {canSource && !rush && <label>
        {action === 'report-incident' ? 'Lượng hao hụt ước tính (nếu đã rõ)' : 'Số lượng'} · {item.unit}
        <input name="quantity" type="number" min={action === 'replenish' || action === 'report-incident' ? '0.000001' : '0'} max="999999999" step="0.000001"
          required={action !== 'report-incident'} defaultValue={action === 'replenish' && Number(item.suggestedQuantity) > 0 ? item.suggestedQuantity ?? '' : ''} />
      </label>}
      {action === 'record-opening' && <label>Dự kiến dùng trong ngày · {item.unit}
        <input name="expectedDemand" type="number" min="0" max="999999999" step="0.000001" placeholder={item.expectedDemand ?? 'Chưa có dữ liệu'} />
        <small>{item.expectedDemand === null ? 'Có thể nhập định lượng dự kiến hoặc để trống.' : `Để trống để dùng trung bình ${item.forecastDays} ngày có số liệu.`}</small>
      </label>}
      {action === 'record-opening' && <label>Ngưỡng cần đặt thêm · {item.unit}
        <input name="reorderPoint" type="number" min="0" max="999999999" step="0.000001" placeholder={item.reorderPoint ?? 'Chưa có ngưỡng'} />
        <small>Để trống để giữ ngưỡng đang áp dụng.</small>
      </label>}
      {action === 'report-incident' && <label>Mô tả tình huống
        <textarea name="note" rows={3} required minLength={3} maxLength={500} />
        <small>Ghi điều quan sát được để quản lý kiểm tra.</small>
      </label>}
      {action === 'record-closing' && <p>Kiểm lại số đếm trước khi chốt. Số đã chốt được lưu cùng báo cáo ngày.</p>}
      {!canSource && <p>Chi nhánh cần có kho xuất và kho nhận đang hoạt động để gửi yêu cầu.</p>}
      {error && <p role="alert" className="stock-day-alert">{error}</p>}
      <div className="stock-day-actions">
        {canSource && <button type="submit" className="button button-primary" disabled={pending}>{pending ? 'Đang gửi…' : actionLabels[action]}</button>}
        <button type="button" className="button button-secondary" disabled={pending} onClick={onCancel}>Đóng</button>
      </div>
    </form>
  );
}

export function StockDayPanel({ token, branchId, canWrite, onOpenRequest }: Props) {
  const [stage, setStage] = useState<Stage>(initialStage);
  const [date, setDate] = useState(initialDate);
  const [report, setReport] = useState<StockDayReport | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(true);
  const [editor, setEditor] = useState<{ id: string; action: Action } | null>(null);
  const requestSequence = useRef(0);

  const load = useCallback(async (background = false) => {
    const sequence = ++requestSequence.current;

    if (!background) setBusy(true);

    try {
      const data = await api.stockDay(token, branchId, date || undefined);

      if (sequence === requestSequence.current) {
        setReport(data);
        setError('');
      }
    } catch (caught) {
      if (sequence === requestSequence.current) {
        setError(caught instanceof Error ? caught.message : 'Chưa tải được báo cáo tồn.');
      }
    } finally {
      if (sequence === requestSequence.current) setBusy(false);
    }
  }, [branchId, date, token]);

  useEffect(() => {
    void load();

    return () => { requestSequence.current += 1; };
  }, [load]);

  useEffect(() => {
    if (stage !== 'live' || editor) return;
    const timer = window.setInterval(() => { void load(true); }, 30000);

    return () => window.clearInterval(timer);
  }, [stage, load, editor]);

  const currentReport = report?.branchId === branchId && (!date || date === report.businessDate) ? report : null;
  const items = currentReport?.items.filter((item) => item.ingredient.toLocaleLowerCase('vi').includes(filter.trim().toLocaleLowerCase('vi'))) ?? [];
  const selected = currentReport?.items.find((item) => item.ingredientId === editor?.id);
  const writable = canWrite && currentReport && !currentReport.locked && !error && currentReport.businessDate === currentReport.localDate;
  const liveRisks = currentReport?.items.filter((item) => !item.closedAt && item.risk) ?? [];
  const hasReport = currentReport !== null;

  useEffect(() => {
    if (!hasReport || busy) return;

    const hash = window.location.hash.slice(1);

    if (!hash.startsWith('stock-incident-') && !hash.startsWith('stock-item-')) return;

    const target = document.getElementById(hash);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest' });
  }, [hasReport, busy, stage]);

  function moveStage(next: Stage) {
    setStage(next);
    setEditor(null);
    setNotice('');
  }

  function saved(message: string) {
    setEditor(null);
    setNotice(message);
    void load(true);
  }

  function actionFor(item: StockDayItem): Action | null {
    if (stage === 'opening') {
      if (!item.openedAt && writable) return 'record-opening';

      if (writable && currentReport?.canReplenish && !item.closedAt && needsReplenishment(item)) return 'replenish';

      return null;
    }

    if (!writable || !item.openedAt || item.closedAt) return null;

    return stage === 'live' ? 'report-incident' : 'record-closing';
  }

  return (
    <section id="stock-day" className="panel data-panel stock-day" aria-labelledby="stock-day-title">
      <div className="stock-day-header">
        <div><h2 id="stock-day-title">Tồn kho trong ngày</h2><p>Kiểm đầu ngày, xử lý hao hụt trong ca và đối chiếu cuối ngày.</p></div>
        <label>Ngày kiểm kho<input type="date" value={date || currentReport?.businessDate || ''} max={currentReport?.localDate} onChange={(event) => {
          setDate(event.target.value); setEditor(null); setNotice('');
        }} /></label>
      </div>
      <div className="stock-day-tabs" aria-label="Giai đoạn kiểm kho" role="group">
        {stages.map(({ id, label }) => <button key={id} type="button" className="button button-secondary" aria-pressed={stage === id} onClick={() => moveStage(id)}>{label}</button>)}
      </div>
      {currentReport && <div className="stock-day-filters">
        <label>Tìm nguyên liệu<input type="search" value={filter} onChange={(event) => setFilter(event.target.value)} /></label>
        <p>{currentReport.locked ? 'Kỳ kiểm kê đã khóa. ' : ''}Cập nhật {new Intl.DateTimeFormat('vi-VN', { timeZone: currentReport.timezone, hour: '2-digit', minute: '2-digit' }).format(new Date(currentReport.asOf))}</p>
      </div>}
      {busy && <p role="status">Đang tải số tồn…</p>}
      {error && <div role="alert" className="stock-day-alert"><p>{error} {currentReport && 'Số liệu hiển thị là lần tải gần nhất.'}</p>
        <button className="button button-secondary" type="button" disabled={busy} onClick={() => void load()}>Thử lại</button>
      </div>}
      {notice && <p role="status" className="stock-day-confirmation">{notice}</p>}
      {stage === 'live' && liveRisks.length > 0 && <p className="stock-day-alert" role="status">{liveRisks.length} nguyên liệu dưới ngưỡng hoặc đã dùng vượt dự kiến. Kiểm tra số tồn thực tế và ghi sự cố nếu có.</p>}
      {stage === 'closing' && currentReport && <p className="stock-day-hint">Hao hụt đã ghi lấy từ phiếu đang chờ duyệt hoặc đã duyệt. Chênh lệch chỉ hiện khi đủ dữ liệu định lượng và chuyển kho.</p>}
      {!busy && currentReport && items.length === 0 && <p>{filter ? 'Không có nguyên liệu khớp từ khóa.' : 'Chi nhánh chưa có nguyên liệu để kiểm kho.'}</p>}
      {currentReport && items.length > 0 && <ul className="stock-day-list">
        {items.map((item) => {
          const action = actionFor(item);

          return <li key={item.ingredientId} id={`stock-item-${encodeURIComponent(item.ingredientId)}`} tabIndex={-1}>
            <div className="stock-day-row">
              <div><h3>{item.ingredient}</h3><p className={stage === 'live' && item.risk ? 'stock-day-risk' : ''}>{itemStatus(item, stage)}</p></div>
              <dl>{measurements(item, stage).map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{measured(value, item.unit)}</dd></div>)}</dl>
              {action && <button type="button" className="button button-secondary" aria-label={`${actionLabels[action]} · ${item.ingredient}`}
                onClick={() => { setEditor({ id: item.ingredientId, action }); setNotice(''); }}>{actionLabels[action]}</button>}
              {stage === 'opening' && needsReplenishment(item) && !currentReport.canReplenish && <p>Chuyển yêu cầu bổ sung cho quản lý chi nhánh.</p>}
            </div>
            {selected?.ingredientId === item.ingredientId && editor && writable && <StockDayEditor
              key={`${editor.id}:${editor.action}`} token={token} report={currentReport} item={selected} action={editor.action}
              onCancel={() => setEditor(null)} onSaved={saved} />}
          </li>;
        })}
      </ul>}
      {stage === 'live' && currentReport && <section className="stock-day-history" aria-label="Nhật ký sự cố">
        <h3>Nhật ký sự cố</h3>
        {currentReport.incidents.length === 0 && <p>Chưa có sự cố được báo trong ngày này.</p>}
        {currentReport.incidents.length > 0 && <ul>{currentReport.incidents.map((incident) => {
          const item = currentReport.items.find((entry) => entry.ingredientId === incident.ingredientId);

          return <li key={incident.id} id={`stock-incident-${encodeURIComponent(incident.id)}`} tabIndex={-1}><strong>{incidentLabels[incident.category]} · {item?.ingredient}</strong>
            <p>{incident.note}</p><p>{incident.quantity && item && `${measured(incident.quantity, item.unit)} · `}
              {incident.status === 'RESOLVED' ? 'Đã xử lý' : incident.status === 'CANCELLED' ? 'Đã đóng' : 'Quản lý cần xem'}
            </p></li>;
        })}</ul>}
      </section>}
      {onOpenRequest && stage === 'opening' && <button type="button" className="button button-secondary" onClick={onOpenRequest}>Xem phiếu kho</button>}
    </section>
  );
}
