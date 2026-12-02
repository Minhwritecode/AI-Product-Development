import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import type { BohWorkspace, MasterDataOverview, createApiClient } from '../../lib/api';
import { StockAdjustmentsPanel } from './StockAdjustmentsPanel';
import { InventoryPeriodPanel, InventoryReviewActions, inventoryStatusText } from './InventoryPeriodPanel';

type Api = ReturnType<typeof createApiClient>;

type Props = {
  api: Api;
  token: string;
  branchId: string;
  timezone: string;
  permissions: string[];
  actorId: string;
  roles: string[];
  onNotice: (message: string) => void;
  onError: (message: string) => void;
};

type Tab = 'procurement' | 'stock' | 'control';

const commandKey = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const money = (value: number) => new Intl.NumberFormat('vi-VN', {
  style: 'currency',
  currency: 'VND',
  maximumFractionDigits: 0
}).format(value);

export function BohInventoryPanel({ api, token, branchId, timezone, permissions, actorId, roles, onNotice, onError }: Props) {
  const [data, setData] = useState<BohWorkspace | null>(null);
  const [master, setMaster] = useState<MasterDataOverview | null>(null);
  const [tab, setTab] = useState<Tab>('procurement');
  const [busy, setBusy] = useState(false);
  const reviewKeys = useRef(new Map<string, string>());
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone }).format(new Date());
  const hasInventoryReview = roles.some((role) => ['OWNER', 'ADMIN', 'MANAGER'].includes(role));
  const [supplierId, setSupplierId] = useState('');
  const [ingredientId, setIngredientId] = useState('');
  const [quantity, setQuantity] = useState(10);
  const [wastageQuantity, setWastageQuantity] = useState(1);
  const [reason, setReason] = useState('Bổ sung tồn kho trước giờ cao điểm');
  const [wastageReason, setWastageReason] = useState('Hư hỏng trong sơ chế');
  const [countClosing, setCountClosing] = useState(0);
  const [countOpening, setCountOpening] = useState(0);
  const [countReceived, setCountReceived] = useState(0);
  const [receiptPoId, setReceiptPoId] = useState('');
  const [receiptIngredientId, setReceiptIngredientId] = useState('');
  const [receiptUnit, setReceiptUnit] = useState('');
  const [receiptQuantity, setReceiptQuantity] = useState(1);
  const [warehouseId, setWarehouseId] = useState('');
  const [stockLocationId, setStockLocationId] = useState('');

  const can = (permission: string) => permissions.includes('*') || permissions.includes(permission);

  async function load() {
    setBusy(true);

    try {
      const [nextData, nextMaster] = await Promise.all([
        api.bohWorkspace(token, branchId),
        api.masterData(token, branchId)
      ]);

      setData(nextData);
      setMaster(nextMaster);
      setSupplierId((current) => current || nextMaster.suppliers[0]?.id || '');
      setIngredientId((current) => current || nextMaster.ingredients[0]?.id || '');
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : 'Không thể tải workspace BOH.');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void load();
  }, [branchId, token]);

  const ingredient = useMemo(() => master?.ingredients.find((item) => item.id === ingredientId), [master, ingredientId]);
  const receivable = data?.purchaseOrders.filter((po) => po.status === 'SENT' || po.status === 'PARTIALLY_RECEIVED') ?? [];
  const receivablePo = receivable.find((po) => po.id === receiptPoId);
  const openLines = receivablePo?.lines.filter((line) => line.receivedQuantity < line.orderedQuantity) ?? [];
  const receiptLine = openLines.find((line) => line.ingredientId === receiptIngredientId) ?? openLines[0];
  const receiptIngredient = master?.ingredients.find((item) => item.id === receiptLine?.ingredientId);
  const receiptUnits = [...new Set([receiptLine?.unit, receiptIngredient?.stockUnit, receiptIngredient?.purchaseUnit].filter(Boolean))];
  const currentReceiptUnit = receiptUnits.includes(receiptUnit) ? receiptUnit : receiptLine?.unit;
  const warehouses = data?.stockLocations?.filter((location) => location.kind === 'WAREHOUSE') ?? [];
  const stockLocations = data?.stockLocations?.filter((location) => location.kind === 'BRANCH') ?? [];
  const warehouse = warehouses.find((location) => location.id === warehouseId) ?? warehouses[0];
  const stockLocation = stockLocations.find((location) => location.id === stockLocationId) ?? stockLocations[0];
  const pendingRequests = data?.stockRequests.filter((request) => request.status === 'REQUESTED').length ?? 0;
  const varianceCount = data?.dailyCounts.flatMap((count) => count.lines).filter((line) => line.theoreticalSoldStatus === 'AVAILABLE' && line.varianceQuantity !== 0).length ?? 0;

  async function run(action: () => Promise<object>, success: string) {
    setBusy(true);

    try {
      await action();
      await load();
      onNotice(success);
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : 'Thao tác BOH không thành công.');
    } finally {
      setBusy(false);
    }
  }

  function selectIngredient() {
    return (
      <select value={ingredientId} onChange={(event) => setIngredientId(event.target.value)}>
        {master?.ingredients.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    );
  }

  async function createPurchaseOrder(event: FormEvent) {
    event.preventDefault();

    if (!ingredient || !supplierId) return;

    await run(
      () => api.createPurchaseOrder(token, { branchId, supplierId, lines: [{ ingredientId: ingredient.id, orderedQuantity: quantity, unit: ingredient.purchaseUnit }] }, commandKey('po')),
      'Đã tạo PO nháp, chưa làm tăng tồn kho.'
    );
  }

  async function confirmReceipt(event: FormEvent) {
    event.preventDefault();

    if (!receivablePo || !receiptLine || !currentReceiptUnit) return;

    await run(
      () => api.confirmGoodsReceipt(token, { branchId, purchaseOrderId: receivablePo.id, lines: [{
        ingredientId: receiptLine.ingredientId, acceptedQuantity: receiptQuantity, damagedQuantity: 0, rejectedQuantity: 0, unit: currentReceiptUnit
      }] }, commandKey('receipt')),
      'Đã confirm goods receipt và ghi warehouse ledger atomic.'
    );
  }

  async function createStockRequest(event: FormEvent) {
    event.preventDefault();

    if (!ingredient || !warehouse || !stockLocation) return;

    await run(
      () => api.createStockRequest(token, { fromLocationId: warehouse.id, toLocationId: stockLocation.id, reason, lines: [{ ingredientId: ingredient.id, requestedQuantity: quantity, unit: ingredient.purchaseUnit }] }, commandKey('request')),
      'Đã gửi yêu cầu chuyển kho để chờ duyệt.'
    );
  }

  async function createCount(event: FormEvent) {
    event.preventDefault();

    if (!ingredient) return;

    await run(
      () => api.createDailyCount(token, { branchId, businessDate: today, lines: [{ ingredientId: ingredient.id, openingQuantity: countOpening, receivedQuantity: countReceived, closingQuantity: countClosing, unit: ingredient.stockUnit }] }, commandKey('count')),
      'Đã lưu daily count nháp; lý thuyết thiếu được đánh dấu incomplete.'
    );
  }

  async function createWastage(event: FormEvent) {
    event.preventDefault();

    if (!ingredient) return;

    await run(
      () => api.createWastage(token, { branchId, ingredientId: ingredient.id, quantity: wastageQuantity, unit: ingredient.stockUnit, reason: wastageReason }, commandKey('wastage')),
      'Đã ghi nhận hao hụt theo giá chuẩn.'
    );
  }

  async function review(kind: 'daily-counts' | 'wastage', id: string, action: 'approve' | 'reject', reason?: string) {
    const fingerprint = JSON.stringify([kind, id, action, reason]);
    const key = reviewKeys.current.get(fingerprint) ?? crypto.randomUUID();
    reviewKeys.current.set(fingerprint, key);
    await run(async () => {
      const result = await api.reviewInventoryRecord(token, kind, id, action, key, reason);
      reviewKeys.current.delete(fingerprint);

      return result;
    }, action === 'approve' ? 'Đã duyệt chứng từ.' : 'Đã từ chối chứng từ.');
  }

  if (!data || !master) {
    return <section className="operations-view workspace-loading" aria-live="polite"><span className="spinner" />Đang chuẩn bị kho…</section>;
  }

  return (
    <section className="operations-view" aria-labelledby="boh-title">
      <header className="view-header">
        <div>
          <h1 id="boh-title">Kho và mua hàng</h1>
        </div>
        <div className="view-summary"><strong>{data.stockBalances.filter((item) => item.locationKind === 'BRANCH').length}</strong><span>dòng tồn chi nhánh</span></div>
      </header>

      <div className="operations-metrics" aria-label="BOH summary">
        <article className="ops-stat"><span>PO đang theo dõi</span><strong>{data.purchaseOrders.length}</strong></article>
        <article className="ops-stat"><span>Yêu cầu chờ duyệt</span><strong>{pendingRequests}</strong></article>
        <article className="ops-stat"><span>Bút toán tồn kho</span><strong>{data.ledger.length}</strong></article>
        <article className="ops-stat ops-stat-alert"><span>Chênh lệch kiểm kê</span><strong>{varianceCount}</strong><small>Các dòng đủ dữ liệu</small></article>
      </div>

      <div className="master-tabs" role="tablist" aria-label="BOH workflow">
        <button role="tab" aria-selected={tab === 'procurement'} className={`master-tab ${tab === 'procurement' ? 'active' : ''}`} onClick={() => setTab('procurement')}>Mua và nhập hàng</button>
        <button role="tab" aria-selected={tab === 'stock'} className={`master-tab ${tab === 'stock' ? 'active' : ''}`} onClick={() => setTab('stock')}>Tồn chi nhánh</button>
        <button role="tab" aria-selected={tab === 'control'} className={`master-tab ${tab === 'control' ? 'active' : ''}`} onClick={() => setTab('control')}>Kiểm kê và hao hụt</button>
      </div>

      {tab === 'procurement' && (
        <div className="workspace-grid">
          <section className="panel data-panel">
            <span className="micro-label">NEW COMMAND</span>
            <h2>Tạo purchase order</h2>
            <p className="section-lede">PO nháp không làm tăng stock; chỉ receipt accepted mới ghi ledger.</p>
            {can('po:write') && <form className="master-form compact-form" onSubmit={createPurchaseOrder}>
              <label>Supplier<select value={supplierId} onChange={(event) => setSupplierId(event.target.value)}>{master.suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select></label>
              <label>Ingredient{selectIngredient()}</label>
              <label>Số lượng<input type="number" min="0.01" step="0.01" value={quantity} onChange={(event) => setQuantity(Number(event.target.value))} /></label>
              <button className="button button-primary" disabled={busy}>Tạo PO</button>
            </form>}
            <div className="task-list"><h3 className="micro-label">PURCHASE ORDERS</h3>{data.purchaseOrders.map((po) => <div className="task-row" key={po.id}><span className="task-priority" /><div className="task-copy"><strong>{po.id} · {po.lines.length} line</strong><span>Supplier {po.supplierId} · received {po.lines[0]?.receivedQuantity ?? 0}/{po.lines[0]?.orderedQuantity ?? 0} {po.lines[0]?.unit}</span></div><span className={`status-badge status-${po.status.toLowerCase()}`}>{po.status}</span>{can('po:write') && po.status === 'DRAFT' && <button className="button button-secondary" disabled={busy} onClick={() => void run(() => api.commandPurchaseOrder(token, po.id, 'send', commandKey('po-send')), 'PO đã chuyển sang SENT.')}>Gửi supplier</button>}</div>)}</div>
          </section>

          <section className="panel data-panel">
            <span className="micro-label">TRACEABLE RECEIVING</span>
            <h2>Goods receipt</h2>
            <p className="section-lede">Confirm atomic, có discrepancy line và retry-safe ledger.</p>
            {can('receipt:confirm') && <form className="master-form compact-form" onSubmit={confirmReceipt}>
              <label>Đơn mua<select value={receivablePo?.id ?? ''} onChange={(event) => {
                setReceiptPoId(event.target.value); setReceiptIngredientId(''); setReceiptUnit('');
              }} required>
                <option value="">{receivable.length ? 'Chọn đơn mua' : 'Chưa có đơn chờ nhận'}</option>
                {receivable.map((order) => <option value={order.id} key={order.id}>{order.id} · {order.status}</option>)}
              </select></label>
              {receiptLine && <>
                <label>Nguyên liệu<select value={receiptLine.ingredientId} onChange={(event) => {
                  setReceiptIngredientId(event.target.value); setReceiptUnit('');
                }}>
                  {openLines.map((line) => <option value={line.ingredientId} key={line.id}>
                    {master.ingredients.find((item) => item.id === line.ingredientId)?.name ?? line.ingredientId} · còn {line.orderedQuantity - line.receivedQuantity} {line.unit}
                  </option>)}
                </select></label>
                <label>Đơn vị nhận<select value={currentReceiptUnit} onChange={(event) => setReceiptUnit(event.target.value)}>
                  {receiptUnits.map((unit) => <option key={unit}>{unit}</option>)}
                </select></label>
              </>}
              <label>Số lượng đạt<input type="number" min="0.000001" step="0.000001" value={receiptQuantity}
                onChange={(event) => setReceiptQuantity(Number(event.target.value))} required /></label>
              <button className="button button-primary" disabled={busy || !receiptLine}>Xác nhận nhận hàng</button>
            </form>}
            {data.receipts.map((receipt) => <div className="shift-card" key={receipt.id}><div className="shift-line"><div><strong>{receipt.id}</strong><span>{receipt.purchaseOrderId} · {receipt.lines[0]?.acceptedQuantity ?? 0} {receipt.lines[0]?.unit} accepted</span></div><span className="status-badge status-published">{receipt.status}</span></div></div>)}
          </section>
        </div>
      )}

      {tab === 'stock' && (
        <div className="workspace-grid">
          <section className="panel data-panel">
            <span className="micro-label">BRANCH CONTROL</span>
            <h2>Tồn kho theo location</h2>
            <p className="section-lede">Warehouse xuất hàng sau approval; branch chỉ nhận stock khi accept transfer.</p>
            <div className="table-wrap"><table className="data-table"><thead><tr><th>Location</th><th>Ingredient</th><th>Quantity</th><th>Freshness</th></tr></thead><tbody>{data.stockBalances.map((balance) => <tr key={`${balance.locationId}:${balance.ingredientId}`}><td><strong>{balance.locationLabel}</strong><small>{balance.locationKind}</small></td><td>{master.ingredients.find((item) => item.id === balance.ingredientId)?.name ?? balance.ingredientId}</td><td><strong>{balance.quantity} {balance.unit}</strong>{balance.reconciliationRequired && <small>Cần đối soát đơn vị</small>}</td><td>{new Date(balance.updatedAt).toLocaleString('vi-VN')}</td></tr>)}</tbody></table></div>
          </section>

          <section className="panel data-panel">
            <span className="micro-label">STOCK REQUEST</span>
            <h2>Yêu cầu chuyển kho</h2>
            <p className="section-lede">Requested → Approved → In transit → Closed; approval không phải received.</p>
            {can('stock-request:submit') && <form className="master-form" onSubmit={createStockRequest}>
              <label>Kho xuất<select value={warehouse?.id ?? ''} onChange={(event) => setWarehouseId(event.target.value)} required>
                {!warehouse && <option value="">Chưa có kho xuất</option>}
                {warehouses.map((location) => <option key={location.id} value={location.id}>{location.label}</option>)}
              </select></label>
              <label>Kho nhận<select value={stockLocation?.id ?? ''} onChange={(event) => setStockLocationId(event.target.value)} required>
                {!stockLocation && <option value="">Chưa có kho nhận</option>}
                {stockLocations.map((location) => <option key={location.id} value={location.id}>{location.label}</option>)}
              </select></label>
              <label>Nguyên liệu{selectIngredient()}</label>
              <label>Số lượng ({ingredient?.purchaseUnit ?? 'đơn vị mua'})<input type="number" min="0.01" step="0.01" value={quantity} onChange={(event) => setQuantity(Number(event.target.value))} /></label>
              <label>Reason<input value={reason} onChange={(event) => setReason(event.target.value)} required /></label>
              <button className="button button-primary" disabled={busy || !warehouse || !stockLocation}>Gửi yêu cầu</button>
            </form>}
            {data.stockRequests.map((request) => {
              const action = request.status === 'REQUESTED'
                ? { command: 'approve' as const, label: 'Duyệt', success: 'Đã duyệt stock request.' }
                : request.status === 'APPROVED'
                  ? { command: 'ship' as const, label: 'Ship', success: 'Đã xuất kho; branch đang chờ nhận.' }
                  : request.status === 'IN_TRANSIT'
                    ? { command: 'accept' as const, label: 'Accept', success: 'Branch đã nhận stock; request đã đóng.' }
                    : undefined;

              return <div className="task-row" key={request.id}><span className="task-priority" /><div className="task-copy"><strong>{request.id}</strong><span>{request.reason}</span></div><span className={`status-badge status-${request.status.toLowerCase()}`}>{request.status}</span>{action && can(action.command === 'accept' ? 'stock-request:accept' : 'stock-request:fulfill') && <button className="button button-secondary" disabled={busy} onClick={() => void run(() => api.commandStockRequest(token, request.id, action.command, commandKey(`request-${action.command}`)), action.success)}>{action.label}</button>}</div>;
            })}
          </section>
        </div>
      )}

      {tab === 'control' && (
        <div className="workspace-grid">
          {hasInventoryReview && <InventoryPeriodPanel api={api} token={token} branchId={branchId} today={today}
            canReopen={roles.includes('OWNER') || roles.includes('ADMIN')} reloadInventory={load} />}
          {roles.some((role) => ['OWNER', 'ADMIN', 'WAREHOUSE', 'MANAGER'].includes(role)) &&
            <StockAdjustmentsPanel api={api} token={token} branchId={branchId} actorId={actorId} roles={roles}
              ledger={data.ledger} locations={data.stockLocations ?? []} ingredients={master.ingredients} reloadInventory={load} />}
          <section className="panel data-panel">
            <span className="micro-label">DAILY COUNT</span>
            <h2>Kiểm kê cuối ngày</h2>
            <p className="section-lede">Theoretical sold thiếu sẽ hiện rõ là incomplete, không bị trình bày thành 0.</p>
            {can('inventory:count') && <form className="master-form compact-form" onSubmit={createCount}>
              <label>Ingredient{selectIngredient()}</label>
              <label>Đầu kỳ ({ingredient?.stockUnit ?? 'đơn vị tồn'})<input type="number" min="0" step="any" value={countOpening}
                onChange={(event) => setCountOpening(Number(event.target.value))} required /></label>
              <label>Nhận trong kỳ<input type="number" min="0" step="any" value={countReceived}
                onChange={(event) => setCountReceived(Number(event.target.value))} required /></label>
              <label>Cuối kỳ thực đếm<input type="number" min="0" step="0.01" value={countClosing} onChange={(event) => setCountClosing(Number(event.target.value))} /></label>
              <button className="button button-primary" disabled={busy}>Lưu count</button>
            </form>}
            {data.dailyCounts.map((count) => <article className="reservation-row" key={count.id}>
              <div><strong>{count.businessDate}</strong><small>{count.lines.some((line) => line.theoreticalSoldStatus !== 'AVAILABLE') ? 'Thiếu số lượng bán theo định mức' : 'Đã có số lượng bán theo định mức'}</small></div>
              <span className={`status-badge status-${count.status.toLowerCase()}`}>{inventoryStatusText[count.status] ?? count.status}</span>
              {can('inventory:count') && (count.status === 'DRAFT' || count.status === 'REJECTED') &&
                <button className="button button-secondary" disabled={busy} onClick={() => void run(() => api.submitDailyCount(token, count.id, commandKey('count-submit')), 'Đã gửi kiểm kê để duyệt.')}>Gửi duyệt</button>}
              {hasInventoryReview && count.status === 'SUBMITTED' &&
                <InventoryReviewActions busy={busy} onReview={(action, detail) => review('daily-counts', count.id, action, detail)} />}
            </article>)}
          </section>

          <section className="panel data-panel">
            <span className="micro-label">WASTAGE TRACE</span>
            <h2>Ghi nhận hao hụt</h2>
            <p className="section-lede">Quantity, reason, standard price snapshot và value bắt buộc trước khi submit.</p>
            {can('inventory:count') && <form className="master-form compact-form" onSubmit={createWastage}>
              <label>Ingredient{selectIngredient()}</label>
              <label>Quantity<input type="number" min="0.01" step="0.01" value={wastageQuantity} onChange={(event) => setWastageQuantity(Number(event.target.value))} /></label>
              <label>Reason<input value={wastageReason} onChange={(event) => setWastageReason(event.target.value)} required /></label>
              <button className="button button-primary" disabled={busy}>Ghi hao hụt</button>
            </form>}
            {data.wastage.map((item) => <article className="reservation-row" key={item.id}>
              <div><strong>{item.quantity} {item.unit} · {money(item.value)}</strong><small>{item.reason}</small></div>
              <span className={`status-badge status-${item.status.toLowerCase()}`}>{inventoryStatusText[item.status] ?? item.status}</span>
              {can('inventory:count') && (item.status === 'DRAFT' || item.status === 'REJECTED') &&
                <button className="button button-secondary" disabled={busy} onClick={() => void run(() => api.submitWastage(token, item.id, commandKey('wastage-submit')), 'Đã gửi phiếu hao hụt để duyệt.')}>Gửi duyệt</button>}
              {hasInventoryReview && item.status === 'SUBMITTED' &&
                <InventoryReviewActions busy={busy} onReview={(action, detail) => review('wastage', item.id, action, detail)} />}
            </article>)}
          </section>
        </div>
      )}
    </section>
  );
}
