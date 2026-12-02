import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkspaceBranch, createApiClient, MasterDataOverview } from '../../lib/api';
import { methodLabels, paymentMethods, statusLabel, vnd } from '../billing/types';
import type { BillingBill } from '../billing/types';
import type { Copilot, OperationalReport, PosReview, RecipeSuggestion } from './types';

type Props = { api: ReturnType<typeof createApiClient>; token: string; branchId: string; branches: WorkspaceBranch[] };

const minutes = (value: number | null) => value === null ? 'Chưa có dữ liệu' : `${value} phút`;

const money = (value: string) => vnd.format(BigInt(value));

function download(report: OperationalReport) {
  const href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = href;
  link.download = `luminex-${report.branchId}-${report.day}.json`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(href), 1000);
}

export function InsightsPanel({ api, token, branchId, branches }: Props) {
  const [report, setReport] = useState<OperationalReport | null>(null);
  const [comparison, setComparison] = useState<OperationalReport | null>(null);
  const [compareId, setCompareId] = useState('');
  const [day, setDay] = useState('');
  const [shift, setShift] = useState('');
  const [bill, setBill] = useState<BillingBill | null>(null);
  const [tab, setTab] = useState<'report' | 'import' | 'assistant'>('report');
  const [error, setError] = useState('');
  const [reportStale, setReportStale] = useState(false);
  const [busy, setBusy] = useState(true);
  const [reviews, setReviews] = useState<PosReview[]>([]);
  const [master, setMaster] = useState<MasterDataOverview | null>(null);
  const [copilot, setCopilot] = useState<Copilot | null>(null);
  const [recipe, setRecipe] = useState<RecipeSuggestion | null>(null);
  const retry = useRef<{ fingerprint: string; key: string } | undefined>(undefined);

  const run = useCallback(async (work: () => Promise<void>) => {
    setBusy(true);
    setError('');

    try {
      await work();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Không hoàn tất thao tác.');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    let current = true;
    void run(async () => {
      const next = await api.operationalReport(token, branchId);

      if (current) {
        setReport(next);
        setDay(next.day);
      }
    });

    return () => { current = false; };
  }, [api, token, branchId, run]);

  function openTab(next: typeof tab) {
    setError('');
    setTab(next);

    if (next === 'report') return;
    void run(async () => {
      setMaster(await api.masterData(token, branchId));

      if (next === 'import') setReviews(await api.posReview(token, branchId));
    });
  }

  function replayKey(payload: string) {
    if (retry.current?.fingerprint === payload) return retry.current.key;
    const key = crypto.randomUUID();
    retry.current = { fingerprint: payload, key };

    return key;
  }

  const service = report?.service;

  return <section className="operations-view" aria-labelledby="insights-title">
    <header className="workspace-heading"><h1 id="insights-title">Báo cáo vận hành</h1></header>
    <div className="button-row billing-nav">
      <button className="button button-secondary" disabled={busy} aria-pressed={tab === 'report'} onClick={() => openTab('report')}>Tổng hợp</button>
      <button className="button button-secondary" disabled={busy} aria-pressed={tab === 'import'} onClick={() => openTab('import')}>Rà soát POS</button>
      <button className="button button-secondary" disabled={busy} aria-pressed={tab === 'assistant'} onClick={() => openTab('assistant')}>Trợ lý</button>
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
    {busy && <p role="status">Đang tải…</p>}

    {tab === 'report' && <section className="billing-block panel">
      <form className="billing-form" onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          try {
            const next = await api.operationalReport(token, branchId, day || undefined, shift || undefined);
            const other = compareId ? await api.operationalReport(token, compareId, next.day) : null;
            setReport(next); setComparison(other); setBill(null); setReportStale(false);
          } catch (caught) {
            setReportStale(true);
            throw caught;
          }
        });
      }}>
        <label>Ngày kinh doanh<input type="date" value={day} onChange={(event) => { setDay(event.target.value); setShift(''); }} /></label>
        <label>Ca thu ngân<select value={shift} onChange={(event) => setShift(event.target.value)}>
          <option value="">Cả ngày</option>{report?.day === day && report.shifts.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>
        {branches.length > 1 && <label>So sánh chi nhánh<select value={compareId} onChange={(event) => setCompareId(event.target.value)}>
          <option value="">Không so sánh</option>{branches.filter((branch) => branch.id !== branchId).map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
        </select></label>}
        <button className="button button-primary" disabled={busy}>Xem báo cáo</button>
        {report && <button type="button" className="button button-secondary" disabled={busy} onClick={() => void run(async () => {
          download(await api.operationalReport(token, branchId, report.day, report.shiftId, true));
        })}>Tải JSON</button>}
      </form>
      {report && service && <>
        <p role="status">{report.day} · {report.timezone} · {reportStale ? 'Dữ liệu cũ · ' : ''}Cập nhật {new Date(report.asOf).toLocaleString('vi-VN', { timeZone: report.timezone })}</p>
        <section className="billing-block"><h2>Phục vụ</h2>
          <ul className="billing-lines"><li>Bàn đang phục vụ <strong>{service.occupied}/{service.tables}</strong></li>
            <li>Phiên mở trong ngày <strong>{service.visits}</strong></li><li>Thời gian dùng bàn trung bình <strong>{minutes(service.turnover_minutes)}</strong></li>
            <li>Đặt bàn không đến <strong>{service.no_shows}/{service.reservations}</strong></li><li>Rời/hết lượt chờ <strong>{service.queue_left}/{service.queue_entries}</strong></li>
            <li>Phiếu báo trễ <strong>{service.delayed}/{service.tickets}</strong></li><li>Đến lúc món sẵn sàng <strong>{minutes(service.average_ready_minutes)}</strong></li>
            <li>Đến lúc món được phục vụ <strong>{minutes(service.average_served_minutes)}</strong></li></ul>
          {report.stations.length > 0 && <ul className="billing-lines">{report.stations.map((station) =>
            <li key={station.station}><strong>{station.station === 'BAR' ? 'Quầy bar' : 'Bếp'}</strong>
              <span>{station.delayed}/{station.tickets} phiếu trễ · trung bình đến lúc sẵn sàng {minutes(station.readyMinutes)}</span>
            </li>)}</ul>}
          <p>Hiện tại có {report.operations.overdueTasks} việc quá hạn và {report.operations.failedNotifications} thông báo gửi thất bại.</p>
          {comparison && <p>{branches.find((branch) => branch.id === comparison.branchId)?.name} · {comparison.timezone} · {comparison.service.visits} phiên · {comparison.service.no_shows} lượt không đến</p>}
        </section>
        <section className="billing-block"><h2>Thu chi và bill</h2>
          {!report.payments.length && <p>Chưa có khoản thu hoặc hoàn trong kỳ.</p>}
          <ul className="billing-lines">{report.payments.map((item) => <li key={item.method}>{paymentMethods.find((method) => method === item.method) ? Object.entries(methodLabels).find(([key]) => key === item.method)?.[1] : item.method}
            <span>Thu {money(item.collected)} · Hoàn {money(item.refunded)} · Ròng {vnd.format(BigInt(item.collected) - BigInt(item.refunded))}</span></li>)}</ul>
          <p>{report.financial.unpaid} bill còn phải thu · {report.financial.voided} bill hủy · Giảm giá {money(report.financial.discount)}. Danh sách ưu tiên bill còn phải thu, tối đa 100.</p>
          <ul className="billing-lines">{report.bills.map((item) => <li key={item.id}>
            <span>{item.label} · {statusLabel(item.status)} · {money(item.total)} · Giảm {money(item.discount)}</span>
            <button className="button button-secondary" disabled={busy} onClick={() => void run(async () => { setBill(await api.billingBill(token, item.id)); })}>Xem bill</button>
          </li>)}</ul>
          {bill && <aside className="billing-block panel"><h3>Bill {bill.id}</h3>
            <ul>{bill.snapshot.lines.map((item) => <li key={item.id}>{item.quantity} × {item.name} · {vnd.format(item.unitPrice)}</li>)}</ul>
            <button className="button button-secondary" onClick={() => setBill(null)}>Đóng chi tiết bill</button>
          </aside>}
        </section>
        <section className="billing-block"><h2>Kho và tiêu hao lý thuyết</h2>
          <p>{report.inventory.balances} dòng tồn · {report.inventory.countLines} dòng kiểm kê · {report.inventory.incompleteCounts} dòng kiểm kê thiếu dữ liệu tiêu hao · Hao hụt {report.inventory.wastageValue} ₫</p>
          {report.inventory.counts.length > 0 && <details><summary>Kết quả kiểm kê đã nộp</summary>
            <ul className="billing-lines">{report.inventory.counts.map((row) => <li key={`${row.countId}:${row.ingredient}`}>
              {row.ingredient} · Thực tế {row.actual} {row.unit}
              <span>{row.variance === null ? 'Chưa đủ dữ liệu tiêu hao' : `Chênh ${row.variance} ${row.unit}`} · {row.countId}</span>
            </li>)}</ul></details>}
          {report.theory.status === 'NO_SERVED_SALES' ? <p>Chưa ghi nhận món đã phục vụ trong kỳ.</p> : <p>
            {report.theory.mapped} dòng có recipe · {report.theory.unmapped} dòng thiếu recipe{report.theory.status === 'INCOMPLETE' && ' · Tổng đang thiếu dữ liệu'}
          </p>}
          <ul className="billing-lines">{report.theory.ingredients.map((item) => <li key={`${item.ingredient}:${item.unit}`}>
            {item.name}<span>{item.quantity} {item.unit} · {item.sourceLines} dòng nguồn</span>
          </li>)}</ul>
          {report.theory.missing.length > 0 && <details><summary>Món thiếu recipe</summary><ul>{report.theory.missing.map((item) =>
            <li key={item.lineId}>{item.name} · {item.orderId}</li>)}</ul></details>}
        </section>
      </>}
    </section>}

    {tab === 'import' && <section className="billing-block panel"><h2>Rà soát sự kiện bán hàng</h2>
      <p>Sự kiện được lưu để kiểm tra mapping. Tồn kho và bill giữ nguyên cho đến khi có luồng nhập đã duyệt.</p>
      <form className="billing-form" onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);

        void run(async () => {
          const sale = { source: String(data.get('source')).trim(), eventKey: String(data.get('eventKey')).trim(),
          externalItemCode: String(data.get('code')).trim(), soldAt: new Date(String(data.get('soldAt'))).toISOString(), quantity: Number(data.get('quantity')) };

          await api.stagePosSale(token, branchId, sale, replayKey(JSON.stringify(sale)));
          setReviews(await api.posReview(token, branchId));
          retry.current = undefined;
        });
      }}>
        <label>Nguồn<input name="source" required maxLength={128} /></label><label>Mã sự kiện<input name="eventKey" required maxLength={128} /></label>
        <label>Mã món ngoài<input name="code" required maxLength={128} /></label><label>Giờ bán (giờ thiết bị)<input name="soldAt" type="datetime-local" required /></label>
        <label>Số lượng<input name="quantity" type="number" min={1} max={100000} step={1} required /></label>
        <button className="button button-primary" disabled={busy}>Đưa vào rà soát</button>
      </form>
      {!reviews.length && !busy && <p>Chưa có sự kiện cần xem.</p>}
      {reviews.map((item) => <article className="billing-payment" key={item.id}>
        <strong>{item.external_item_code} × {item.quantity} · {item.event_key}</strong>
        <span>{item.status === 'QUARANTINED' ? 'Thiếu mapping' : 'Đã kiểm tra mapping · chờ duyệt'}</span>
        <form className="billing-form" onSubmit={(event) => {
          event.preventDefault();
          const version = String(new FormData(event.currentTarget).get('version'));
          void run(async () => {
            await api.replayPosSale(token, branchId, item.id, version, replayKey(JSON.stringify([item.id, version])));
            setReviews(await api.posReview(token, branchId)); retry.current = undefined;
          });
        }}>
          <label>Recipe version<select name="version" required defaultValue={item.matched_recipe_version_id ?? ''}>
            <option value="">Chọn recipe đã xuất bản</option>
            {master?.recipes.filter((row) => row.status === 'PUBLISHED').map((row) => <option key={row.id} value={row.id}>
              {master.menuItems.find((menu) => menu.id === row.menuItemId)?.name} · v{row.version}
            </option>)}
          </select></label>
          <button className="button button-secondary" disabled={busy}>Kiểm tra mapping</button>
        </form>
      </article>)}
    </section>}

    {tab === 'assistant' && <section className="billing-block panel">
      <h2>Trợ lý vận hành</h2><p>Chế độ cục bộ. Tóm tắt dữ liệu và đưa gợi ý để nhân viên xem xét.</p>
      <div className="button-row">{([{ key: 'SERVICE', label: 'Tóm tắt phục vụ' }, { key: 'REVENUE', label: 'Tóm tắt thanh toán' }, { key: 'USAGE', label: 'Tóm tắt recipe' }] as const).map((item) =>
        <button className="button button-secondary" key={item.key} disabled={busy} onClick={() => void run(async () => {
          setCopilot(await api.copilot(token, branchId, report?.day ?? day, item.key));
        })}>{item.label}</button>)}</div>
      {copilot && <p role="status">{copilot.answer} · {copilot.source}</p>}
      <form className="billing-form" onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void run(async () => { setRecipe(await api.recipeSuggestion(token, branchId, String(data.get('menu')), String(data.get('text')))); });
      }}>
        <label>Món<select name="menu" required defaultValue=""><option value="">Chọn món</option>
          {master?.menuItems.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Định lượng, ví dụ 30g trà<textarea name="text" required maxLength={2000} rows={3} /></label>
        <button className="button button-primary" disabled={busy}>Xem gợi ý</button>
      </form>
      {recipe && <div><p>Cần nhân viên kiểm tra trước khi lưu recipe trong danh mục.</p>
        <ul>{recipe.suggestions.map((item, index) => <li key={index}>{item.ingredientName ?? 'Chưa xác định'} · {item.quantity} {item.unit} · {item.confidence ? 'Khớp danh mục' : 'Cần kiểm tra'}</li>)}</ul>
        <ul>{recipe.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
      </div>}
    </section>}
  </section>;
}
