import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiRequestError, type DashboardStockComparison, type InventoryVarianceCount, type InventoryVarianceDetail, type WorkspaceBranch } from '../../lib/api';
import { api } from '../../lib/client';
import './inventory-variance.css';

export type VarianceTarget = { ingredientId: string; ingredient: string; balance?: DashboardStockComparison };

const countLabels: Record<InventoryVarianceCount['status'], string> = {
  MATCHED: 'Khớp số kiểm', MISMATCH: 'Có chênh lệch', UNIT_REVIEW: 'Cần đối chiếu đơn vị',
  INCOMPLETE_THEORY: 'Thiếu định mức', INCOMPLETE_MOVEMENTS: 'Thiếu số liệu nhập, xuất hoặc hao hụt'
};

const documentStatuses = new Map([
  ['DRAFT', 'Bản nháp'], ['CONFIRMED', 'Đã xác nhận'], ['CANCELLED', 'Đã hủy'], ['REQUESTED', 'Chờ duyệt'],
  ['APPROVED', 'Đã duyệt'], ['REJECTED', 'Đã từ chối'], ['IN_TRANSIT', 'Đang vận chuyển'], ['RECEIVED', 'Đã nhận'],
  ['CLOSED', 'Đã chốt'], ['SUBMITTED', 'Chờ duyệt'], ['LOCKED', 'Đã khóa']
]);

const movementLabels = new Map([
  ['GOODS_RECEIPT_CONFIRMED', 'Nhập hàng'], ['STOCK_SHIPPED', 'Xuất chuyển kho'], ['STOCK_RECEIVED', 'Nhận chuyển kho'],
  ['WASTAGE_APPROVED', 'Duyệt hao hụt'], ['STOCK_ADJUSTED', 'Điều chỉnh tồn'], ['STOCK_REVERSAL', 'Đảo bút toán']
]);

function measure(value: string | number | null, unit: string) {
  if (value === null) return 'Chưa có số liệu';

  return `${String(value).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '').replace('.', ',')} ${unit}`;
}

function timeAt(value: string, timezone: string) {
  return new Intl.DateTimeFormat('vi-VN', { timeZone: timezone, dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
}

function useVarianceData<T>(key: string, load: () => Promise<T>) {
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<{ key: string; data?: T; error?: string; loading: boolean }>();

  useEffect(() => {
    let current = true;
    setSnapshot((previous) => ({ key, loading: true, data: previous?.key === key ? previous.data : undefined }));

    async function refresh() {
      try {
        const data = await load();

        if (current) setSnapshot({ key, data, loading: false });
      } catch (error) {
        if (current) setSnapshot((previous) => ({ ...previous, key, loading: false,
          error: error instanceof ApiRequestError ? error.message : 'Chưa tải được dữ liệu kho. Kiểm tra kết nối rồi thử lại.' }));
      }
    }

    void refresh();

    return () => { current = false; };
  }, [key, load, revision]);

  const scoped = snapshot?.key === key && snapshot;

  return { data: scoped ? scoped.data : undefined, error: scoped ? scoped.error : undefined,
    loading: !scoped || scoped.loading, reload: () => setRevision((value) => value + 1) };
}

function LoadState({ loading, error, stale, reload }: { loading: boolean; error?: string; stale: boolean; reload: () => void }) {
  return <>
    {loading && <p role="status">Đang tải dữ liệu kho…</p>}
    {error && <div role="alert" className="variance-error"><p>{stale ? 'Đang hiển thị dữ liệu từ lần tải trước. ' : ''}{error}</p>
      <button type="button" className="button button-secondary" onClick={reload}>Thử lại</button></div>}
  </>;
}

function CountStatus({ count }: { count: InventoryVarianceCount }) {
  return <span className={`variance-status variance-${count.status.toLowerCase()}`}>{countLabels[count.status]}
    {count.missingTheory && count.status !== 'INCOMPLETE_THEORY' && ' · Thiếu định mức'}</span>;
}

type SourceRecord = { key: string; title: string; id: string; occurredAt: string; content: ReactNode };

function SourceRecords({ title, timezone, records }: { title: string; timezone: string; records: SourceRecord[] }) {
  return <details className="variance-source-group"><summary>{title} <span>({records.length})</span></summary>
    {records.length === 0 ? <p>Chưa có chứng từ trong khoảng đã chọn.</p> : <ul className="variance-sources-list">
      {records.map((record) => <li key={record.key}><details>
        <summary><strong>{record.title}</strong><time dateTime={record.occurredAt}>{timeAt(record.occurredAt, timezone)}</time></summary>
        <p className="variance-reference">Mã chứng từ <code>{record.id}</code></p>
        {record.content}
      </details></li>)}
    </ul>}
  </details>;
}

function FieldList({ fields }: { fields: Array<[string, ReactNode]> }) {
  return <dl className="variance-fields">{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

function CountEvidence({ item }: { item: InventoryVarianceCount }) {
  const fields: Array<[string, ReactNode]> = [
    ['Tồn đầu', measure(item.opening, item.unit)],
    [item.source === 'STOCK_DAY' ? 'Nhập, xuất ròng' : 'Đã nhập', measure(item.movement, item.unit)],
    ['Dùng theo định mức', measure(item.usage, item.unit)],
    ['Tồn đếm cuối ngày', measure(item.closing, item.unit)],
    ['Chênh lệch kiểm kê', measure(item.variance, item.unit)]
  ];

  if (item.source === 'STOCK_DAY') fields.splice(3, 0, ['Hao hụt đã ghi', measure(item.waste, item.unit)]);

  return <div className="variance-count-evidence">
    <p>{item.source === 'STOCK_DAY' ? 'Kiểm tồn trong ngày' : 'Phiếu kiểm kê'} · {documentStatuses.get(item.sourceStatus) ?? item.sourceStatus}</p>
    <CountStatus count={item} />
    <FieldList fields={fields} />
    {item.source === 'DAILY_COUNT' && <p className="variance-reference">Mã phiếu <code>{item.sourceId}</code></p>}
  </div>;
}

function DetailSources({ report }: { report: InventoryVarianceDetail }) {
  return <div className="variance-source-groups">
    <SourceRecords title="Phiếu nhập hàng" timezone={report.timezone} records={report.receipts.map((row) => ({
      key: row.id, title: `${row.supplier} · ${documentStatuses.get(row.status) ?? row.status}`, id: row.id, occurredAt: row.occurredAt,
      content: <><FieldList fields={[
        ['Đơn đặt hàng', <code>{row.purchaseOrderId}</code>], ['Đã nhận', measure(row.accepted, row.unit)],
        ['Bị hư', measure(row.damaged, row.unit)], ['Từ chối', measure(row.rejected, row.unit)]
      ]} />{row.note && <p>{row.note}</p>}</>
    }))} />
    <SourceRecords title="Chuyển kho" timezone={report.timezone} records={report.transfers.map((row) => ({
      key: row.id, title: `${row.from} → ${row.to} · ${documentStatuses.get(row.status) ?? row.status}`, id: row.id, occurredAt: row.occurredAt,
      content: <><FieldList fields={[
        ['Yêu cầu', measure(row.requested, row.unit)], ['Đã xuất', measure(row.shipped, row.unit)], ['Đã nhận', measure(row.received, row.unit)]
      ]} /><p>{row.reason}</p></>
    }))} />
    <SourceRecords title="Hao hụt" timezone={report.timezone} records={report.waste.map((row) => ({
      key: row.id, title: `${row.reason} · ${documentStatuses.get(row.status) ?? row.status}`, id: row.id, occurredAt: row.occurredAt,
      content: <><FieldList fields={[
        ['Lượng ghi nhận', measure(row.quantity, row.unit)]
      ]} />{row.note && <p>{row.note}</p>}</>
    }))} />
    <SourceRecords title="Phiên bản công thức đã dùng" timezone={report.timezone} records={report.recipes.map((row) => ({
      key: JSON.stringify([row.id, row.dish, row.unit, row.quantityPerItem]), title: `${row.dish} · Phiên bản ${row.version}`,
      id: row.id, occurredAt: row.occurredAt, content: <FieldList fields={[
        ['Định lượng mỗi phần', measure(row.quantityPerItem, row.unit)], ['Số phần đã phục vụ', row.portions],
        ['Lượng theo định mức', measure(row.theoreticalUsage, row.unit)]
      ]} />
    }))} />
    <SourceRecords title="Sổ biến động kho" timezone={report.timezone} records={report.movements.map((row) => ({
      key: row.id, title: `${movementLabels.get(row.kind) ?? row.kind} · ${row.location}`, id: row.id, occurredAt: row.occurredAt,
      content: <FieldList fields={[
        ['Biến động', measure(row.quantity, row.unit)], ['Chứng từ nguồn', <code>{row.sourceId}</code>]
      ]} />
    }))} />
  </div>;
}

function VarianceDetail({ token, branchId, day, target, onClose }: {
  token: string; branchId: string; day?: string; target: VarianceTarget; onClose: () => void;
}) {
  const [page, setPage] = useState(1);
  const heading = useRef<HTMLHeadingElement>(null);
  const locationId = target.balance?.locationId;

  const load = useCallback(() => api.inventoryVarianceDetail(token, branchId, target.ingredientId, { day, locationId, page }),
    [token, branchId, target.ingredientId, day, locationId, page]);

  const { data, error, loading, reload } = useVarianceData(String(page), load);

  useEffect(() => { heading.current?.focus(); }, []);

  return <section className="variance-detail" aria-labelledby="variance-documents-title">
    <div className="variance-toolbar"><h3 tabIndex={-1} ref={heading} id="variance-documents-title">Chứng từ · {data?.ingredient ?? target.ingredient}</h3>
      <button type="button" className="text-button" onClick={onClose}>Đóng chứng từ</button></div>
    {target.balance && <><p>Số dư hiện tại · {target.balance.locationLabel}. Chứng từ bên dưới theo ngày đã chọn.</p>
      <FieldList fields={[
        ['Số dư kho', measure(target.balance.projectedQuantity, target.balance.unit)],
        ['Theo sổ kho', measure(target.balance.ledgerQuantity, target.balance.unit)],
        ['Chênh lệch sổ kho', target.balance.varianceQuantity === null ? 'Cần đối chiếu đơn vị' : measure(target.balance.varianceQuantity, target.balance.unit)]
      ]} /></>}
    <LoadState loading={loading} error={error} stale={Boolean(data)} reload={reload} />
    {data && <>
      {data.count && <CountEvidence item={data.count} />}
      <p className="variance-date-range">Chứng từ từ {timeAt(data.from, data.timezone)} đến {timeAt(data.to, data.timezone)} theo giờ chi nhánh.</p>
      <DetailSources report={data} />
      {(data.page > 1 || data.hasMore) && <div className="variance-toolbar" aria-label="Trang chứng từ">
        <button type="button" className="text-button" disabled={loading || page === 1} onClick={() => setPage(page - 1)}>Trang trước</button>
        <span>Trang {page}</span><button type="button" className="text-button" disabled={loading || !data.hasMore} onClick={() => setPage(page + 1)}>Trang sau</button>
      </div>}
    </>}
  </section>;
}

export function InventoryVariancePanel({ token, branchId, branches, onBranch, target, onSelect }: {
  token: string; branchId: string; branches: WorkspaceBranch[]; onBranch: (id: string) => void;
  target: VarianceTarget | null; onSelect: (target: VarianceTarget | null) => void;
}) {
  const [date, setDate] = useState('');
  const [all, showAll] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const load = useCallback(() => api.inventoryVariance(token, branchId, date || undefined), [token, branchId, date]);

  const { data, error, loading, reload } = useVarianceData(date, load);
  const day = date || data?.day;
  const items = data?.items ?? [];
  const shown = all ? items : items.filter((item) => item.status !== 'MATCHED');

  return <section className="panel data-panel inventory-variance" id="inventory-variance" aria-labelledby="inventory-variance-title">
    <div className="variance-toolbar"><h2 ref={title} tabIndex={-1} id="inventory-variance-title">Chênh lệch kiểm kê</h2>
      {data && <button type="button" className="text-button" disabled={loading} onClick={reload}>Cập nhật kiểm kê</button>}</div>
    <div className="variance-filters">
      {branches.length > 1 && <label>Chi nhánh<select value={branchId} onChange={(event) => onBranch(event.target.value)}>
        {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
      </select></label>}
      <label>Ngày kinh doanh<input type="date" value={day ?? ''} onChange={(event) => setDate(event.target.value)} /></label>
      {data && <span>Cập nhật {timeAt(data.asOf, data.timezone)} ({data.timezone})</span>}
    </div>
    {target && <VarianceDetail key={JSON.stringify([token, target.ingredientId, target.balance?.locationId, day])}
      token={token} branchId={branchId} day={day} target={target} onClose={() => { onSelect(null); title.current?.focus(); }} />}
    <LoadState loading={loading} error={error} stale={Boolean(data)} reload={reload} />
    {data && <>
      <p>{items.filter((item) => item.status === 'MISMATCH').length} dòng lệch · {items.filter((item) => item.missingTheory).length} dòng thiếu định mức</p>
      {items.length > 0 && <div className="variance-toggle" role="group" aria-label="Lọc kết quả kiểm kê">
        <button type="button" className="button button-secondary" aria-pressed={!all} onClick={() => showAll(false)}>Cần xem</button>
        <button type="button" className="button button-secondary" aria-pressed={all} onClick={() => showAll(true)}>Tất cả ({items.length})</button>
      </div>}
      {shown.length > 0 ? <ul className="variance-counts">{shown.map((item) => <li key={item.ingredientId}>
        <button type="button" aria-pressed={!target?.balance && target?.ingredientId === item.ingredientId} onClick={() => onSelect(item)}>
          <strong>{item.ingredient}</strong><CountStatus count={item} />
          {item.variance !== null && <span>{measure(item.variance, item.unit)}</span>}
        </button>
      </li>)}</ul> : <p>{items.length ? 'Các dòng kiểm kê trong ngày đều khớp.' : 'Chưa có số kiểm kê đã chốt hoặc đã gửi cho ngày này.'}</p>}
    </>}
  </section>;
}
