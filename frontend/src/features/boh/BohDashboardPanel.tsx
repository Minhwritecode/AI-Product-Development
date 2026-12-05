import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WorkspaceBranch, DashboardReport, DashboardStockComparison } from '../../lib/api';
import { InventoryVariancePanel, type VarianceTarget } from './InventoryVariancePanel';

type Props = { token: string; branchIds: string[]; branches: WorkspaceBranch[]; api: { dashboardSummary: (token: string, branchIds: string[]) => Promise<DashboardReport> }; onError: (message: string) => void };

type Drilldown = { title: string; detail: string; source: string };

const money = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND', maximumFractionDigits: 0 });

function metricValue(metric: DashboardReport['summary']['lowStockCount']): string {
  if (metric.unit === 'VND') return money.format(metric.value);

  if (metric.unit === 'NOT_AVAILABLE') return 'N/A';

  return String(metric.value);
}

function sourceDetail(item: DashboardReport['lowStock'][number]): Drilldown {
  return { title: `Tồn thấp · ${item.ingredientId}`, detail: `${item.locationId} còn ${item.quantity} ${item.unit}, ngưỡng ${item.reorderPoint} ${item.unit}.`, source: 'stock_balances + reorder policy' };
}

function DashboardMetricCard({ label, value, detail, tone = '' }: { label: string; value: string; detail: string; tone?: string }) {
  return <article className={`ops-stat ${tone}`}><span>{label}</span><strong>{value}</strong><small>{detail}</small></article>;
}

function BranchFilter({ branches, selectedIds, onChange }: { branches: WorkspaceBranch[]; selectedIds: string[]; onChange: (ids: string[]) => void }) {
  function toggle(branchId: string) {
    const next = selectedIds.includes(branchId) ? selectedIds.filter((id) => id !== branchId) : [...selectedIds, branchId];
    onChange(next.length ? next : [branchId]);
  }

  return <fieldset className="dashboard-filter"><legend>Phạm vi chi nhánh</legend><div className="branch-filter-list">{branches.map((branch) => <label key={branch.id}><input type="checkbox" checked={selectedIds.includes(branch.id)} onChange={() => toggle(branch.id)} />{branch.name}</label>)}</div></fieldset>;
}

function DrilldownCard({ drilldown, onClose }: { drilldown: Drilldown; onClose: () => void }) {
  return <aside className="drilldown-card" aria-live="polite"><div><span className="micro-label">SOURCE DRILL-DOWN</span><h3>{drilldown.title}</h3><p>{drilldown.detail}</p><small>{drilldown.source}</small></div><button className="icon-button" onClick={onClose} aria-label="Đóng drill-down">×</button></aside>;
}

function LedgerComparison({ report, onTrace }: { report: DashboardReport; onTrace: (item: DashboardStockComparison) => void }) {
  const [includeMatched, setIncludeMatched] = useState(false);
  const { discrepancies, summary } = report;
  const unitReviews = discrepancies.filter((item) => item.status === 'UNIT_REVIEW').length;
  const rows = includeMatched ? discrepancies : discrepancies.filter((item) => item.status !== 'MATCHED');

  return <section className="panel data-panel ledger-comparison" aria-labelledby="ledger-comparison-title">
    <div className="section-heading"><h2 id="ledger-comparison-title">Sổ kho và số dư hiện tại</h2></div>
    <p className="section-lede">{summary.varianceValue.value} dòng lệch trên {summary.varianceValue.sourceCount} dòng có thể đối chiếu{unitReviews > 0 && ` · ${unitReviews} dòng cần kiểm tra đơn vị`}</p>
    {discrepancies.length > 0 && <button type="button" className="text-button" aria-pressed={includeMatched} onClick={() => setIncludeMatched(!includeMatched)}>
      {includeMatched ? 'Chỉ xem dòng cần đối chiếu' : 'Xem cả dòng khớp'}</button>}
    {rows.length > 0 ? <div className="reconciliation-list">{rows.map((item) => <button type="button"
      className="reconciliation-row reconciliation-button" key={`${item.locationId}:${item.ingredientId}`} onClick={() => onTrace(item)}>
      <div><strong>{item.ingredientName}</strong><small>{item.locationLabel}</small></div>
      <span className={`status-badge status-${item.status.toLowerCase()}`}>
        {item.status === 'MATCHED' ? 'Khớp' : item.varianceQuantity === null ? 'Cần đối chiếu đơn vị' : `Lệch ${item.varianceQuantity} ${item.unit}`}</span>
    </button>)}</div> : <p>{discrepancies.length ? 'Các dòng có thể so với sổ kho đều khớp.' : 'Chưa có số dư kho chi nhánh.'}</p>}
  </section>;
}

export function BohDashboardPanel({ token, branchIds, branches, api, onError }: Props) {
  const [selectedIds, setSelectedIds] = useState(branchIds);
  const [result, setResult] = useState<{ scope: string; report: DashboardReport }>();
  const [loading, setLoading] = useState(true);
  const [stale, setStale] = useState(false);
  const [drilldown, setDrilldown] = useState<Drilldown | null>(null);
  const [varianceBranch, setVarianceBranch] = useState(branchIds[0]);
  const [traceTarget, trace] = useState<VarianceTarget | null>(null);
  const generation = useRef(0);
  const scopeKey = JSON.stringify([token, ...selectedIds]);
  const report = result?.scope === scopeKey ? result.report : undefined;
  const activeBranch = selectedIds.includes(varianceBranch) ? varianceBranch : selectedIds[0];

  const load = useCallback(async () => {
    const request = ++generation.current;
    setLoading(true);

    try {
      const report = await api.dashboardSummary(token, selectedIds);

      if (request !== generation.current) return;

      setResult({ scope: scopeKey, report });
      setStale(false);
    } catch (error) {
      if (request !== generation.current) return;

      setStale(true);
      onError(error instanceof Error ? error.message : 'Không thể tải dashboard BOH.');
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }, [token, selectedIds, scopeKey, api, onError]);

  useEffect(() => {
    void load();

    return () => { generation.current += 1; };
  }, [load]);

  const branchNames = useMemo(() => new Map(branches.map((branch) => [branch.id, branch.name])), [branches]);

  function changeScope(ids: string[]) {
    setSelectedIds(ids);
    setDrilldown(null);
    trace(null);
  }

  function openLedgerTrace(item: DashboardStockComparison) {
    setVarianceBranch(item.branchId ?? activeBranch);
    trace({ ingredientId: item.ingredientId, ingredient: item.ingredientName, balance: item });
  }

  return <section className="operations-view dashboard-view" aria-labelledby="dashboard-title">
    <header className="view-header"><div><h1 id="dashboard-title">Báo cáo vận hành</h1></div>{report && <div className="view-summary"><span className={report.freshness === 'STALE' || stale ? 'freshness-stale' : 'freshness-fresh'}>{report.freshness === 'STALE' || stale ? 'Dữ liệu cần đối chiếu' : 'Dữ liệu mới'}</span><strong>{new Date(report.asOf).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}</strong><span>Cập nhật nguồn · {report.sourceUpdatedAt ? new Date(report.sourceUpdatedAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : 'Chưa có'}</span><button className="text-button" onClick={() => void load()} disabled={loading}>Tải lại</button></div>}</header>
    <BranchFilter branches={branches} selectedIds={selectedIds} onChange={changeScope} />
    {activeBranch && <InventoryVariancePanel key={`${activeBranch}:${token}`} token={token} branchId={activeBranch}
      branches={branches.filter((branch) => selectedIds.includes(branch.id))} target={traceTarget} onSelect={trace}
      onBranch={(id) => { setVarianceBranch(id); trace(null); }} />}
    {!report && (loading ? <p role="status">Đang tổng hợp số dư kho…</p> :
      <div role="alert"><p>Chưa tải được tổng quan kho.</p><button type="button" className="button button-secondary" onClick={() => void load()}>Tải lại tổng quan</button></div>)}
    {report && <>
    {report.summary.pendingWastage && <p className="section-lede">Hao hụt đã duyệt {metricValue(report.summary.wastageValue)} · {metricValue(report.summary.pendingWastage)} phiếu chờ duyệt</p>}
    <div className="operations-metrics dashboard-metrics" aria-label="BOH KPI"><DashboardMetricCard label="Tồn dưới ngưỡng" value={metricValue(report.summary.lowStockCount)} detail={`${report.lowStock.filter((item) => item.status === 'OUT').length} mặt hàng hết tồn`} tone="ops-stat-alert" /><DashboardMetricCard label="PO đang mở" value={metricValue(report.summary.openPurchaseOrders)} detail={`${report.summary.openPurchaseOrders.sourceCount} source records`} /><DashboardMetricCard label="Stock request chờ xử lý" value={metricValue(report.summary.pendingStockRequests)} detail={`${report.summary.pendingStockRequests.sourceCount} source records`} /><DashboardMetricCard label="Giá trị tồn" value={metricValue(report.summary.stockValue)} detail="Chưa hiển thị nếu chưa có cost mapping" /></div>
    {report.branchSummaries.length > 1 && <section className="panel data-panel branch-comparison"><div className="section-heading"><div><span className="micro-label">BRANCH COMPARISON</span><h2>So sánh theo branch</h2></div><span className="state-text">Cùng một filter scope</span></div><div className="branch-summary-grid">{report.branchSummaries.map((item) => <article key={item.branchId}><strong>{branchNames.get(item.branchId) ?? item.branchId}</strong><span>{item.lowStockCount} tồn thấp · {item.openPurchaseOrders} PO mở</span><small>{item.incompleteTheoryCount} theory incomplete · {item.sourceCount} sources</small></article>)}</div></section>}
    {drilldown && <DrilldownCard drilldown={drilldown} onClose={() => setDrilldown(null)} />}
    <div className="workspace-grid dashboard-grid"><section className="panel data-panel"><div className="section-heading"><div><span className="micro-label">ACTION QUEUE</span><h2>Tồn thấp cần xem</h2></div><span className="completion-pill">{report.lowStock.length} signals</span></div><p className="section-lede">Chọn một dòng để xem location, unit và reorder point.</p>{report.lowStock.length ? <div className="table-wrap"><table className="data-table"><thead><tr><th>Ingredient</th><th>Location</th><th>Hiện có</th><th>Ngưỡng</th><th>Trạng thái</th></tr></thead><tbody>{report.lowStock.map((item) => <tr key={`${item.locationId}:${item.ingredientId}`}><td><button className="table-link" onClick={() => setDrilldown(sourceDetail(item))}><strong>{item.ingredientId}</strong></button></td><td>{item.locationId}</td><td>{item.quantity} {item.unit}</td><td>{item.reorderPoint} {item.unit}</td><td><span className={`status-badge status-${item.status.toLowerCase()}`}>{item.status === 'OUT' ? 'Hết tồn' : 'Dưới ngưỡng'}</span></td></tr>)}</tbody></table></div> : <div className="empty-state"><strong>Không có tồn thấp</strong><span>Ngưỡng đang được đọc từ policy của location.</span></div>}</section>
      <LedgerComparison report={report} onTrace={openLedgerTrace} />
    </div>
    <section className="panel data-panel audit-panel"><div className="section-heading"><div><span className="micro-label">AUDIT TRAIL</span><h2>Quyết định gần đây</h2></div><span className="state-text">Source: PostgreSQL projection</span></div><div className="audit-list">{report.audit.slice(0, 8).map((entry) => <button className="audit-row audit-button" key={entry.id} onClick={() => setDrilldown({ title: entry.action, detail: `${entry.entityType} · ${entry.entityId}${entry.reason ? ` · ${entry.reason}` : ''}`, source: `audit_logs · ${entry.requestId}` })}><span className="audit-marker" /><div><strong>{entry.action}</strong><small>{entry.entityType} · {entry.entityId} · {entry.requestId}</small></div><time dateTime={entry.occurredAt}>{new Date(entry.occurredAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}</time></button>)}{!report.audit.length && <p className="state-text">Chưa có audit event trong branch scope hiện tại.</p>}</div></section>
    </>}
  </section>;
}
