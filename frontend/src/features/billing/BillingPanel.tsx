import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { createApiClient } from '../../lib/api';
import type { BillingBill, BillingBody, BillingWorkspace, Method, Receipt, Reconciliation } from './types';
import { methodLabels, paymentMethods, statusLabel, vnd } from './types';

type Send = (path: string, body?: BillingBody) => Promise<boolean>;

function field(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();

  return new FormData(event.currentTarget);
}

function SplitForm({ bill, disabled, send }: { bill: BillingBill; disabled: boolean; send: Send }) {
  const [mode, setMode] = useState('EQUAL');
  const [count, setCount] = useState(2);

  function submit(event: FormEvent<HTMLFormElement>) {
    const data = field(event);

    const entries = Array.from({ length: count }, (_, index) => {
      if (mode === 'CUSTOM') return { amount: Number(data.get(`amount-${index}`)) };

      if (mode === 'GUEST') return { guests: Number(data.get(`guests-${index}`)) };

      if (mode === 'ITEM') return { lineIds: bill.snapshot.lines.flatMap((line) => Number(data.get(line.id)) === index ? [line.id] : []) };

      return {};
    });

    void send(`bills/${bill.id}/split`, { mode, entries });
  }

  return <details><summary>Chia bill</summary>
    <form className="billing-form" onSubmit={submit}>
      <label>Cách chia<select value={mode} onChange={(event) => setMode(event.target.value)}>
        <option value="EQUAL">Chia đều</option><option value="ITEM">Theo món</option>
        <option value="GUEST">Theo số khách trong mỗi nhóm</option><option value="CUSTOM">Theo số tiền</option>
      </select></label>
      <label>Số phần<input type="number" min={2} max={30} required value={count}
        onChange={(event) => setCount(Number(event.target.value))} /></label>
      {mode === 'ITEM' && bill.snapshot.lines.map((line) => <label key={line.id}>{line.quantity} × {line.name}
        <select name={line.id} required defaultValue=""><option value="" disabled>Chọn phần</option>
          {Array.from({ length: Math.max(0, Math.min(count, 30)) }, (_, index) => <option key={index} value={index}>Phần {index + 1}</option>)}
        </select>
      </label>)}
      {mode !== 'ITEM' && mode !== 'EQUAL' && Array.from({ length: Math.max(0, Math.min(count, 30)) }, (_, index) =>
        <label key={index}>Phần {index + 1} · {mode === 'GUEST' ? 'Số khách' : 'VND'}
          <input name={`${mode === 'GUEST' ? 'guests' : 'amount'}-${index}`} type="number" min={mode === 'GUEST' ? 1 : 0} step={1} required />
        </label>)}
      <button className="button button-primary" disabled={disabled}>Lưu phần thanh toán</button>
    </form>
  </details>;
}

function PayForm({ bill, disabled, send }: { bill: BillingBill; disabled: boolean; send: Send }) {
  const [method, setMethod] = useState<Method>('CASH');

  const available = bill.parts.map((part) => ({ ...part, remaining: part.amount - bill.payments
    .filter((payment) => payment.partNumber === part.number && ['PENDING', 'SUCCEEDED'].includes(payment.status))
    .reduce((sum, payment) => sum + payment.amount, 0) })).filter((part) => part.remaining > 0);

  const [selected, setSelected] = useState(0);
  const part = available.find((entry) => entry.number === selected) ?? available[0];

  if (!part) return <p>Các phần còn lại đang chờ xác nhận thanh toán.</p>;

  function submit(event: FormEvent<HTMLFormElement>) {
    const data = field(event);

    if (!part) return;
    const reference = String(data.get('reference') ?? '').trim();
    void send(`bills/${bill.id}/payments`, { method, partNumber: part.number, amount: Number(data.get('amount')), reference: reference || undefined });
  }

  return <form className="billing-form" onSubmit={submit}>
    <label>Phần thanh toán<select value={part.number} onChange={(event) => setSelected(Number(event.target.value))}>
      {available.map((item) => <option key={item.number} value={item.number}>Phần {item.number} · còn {vnd.format(item.remaining)}</option>)}
    </select></label>
    <label>Phương thức<select value={method} onChange={(event) => {
      const next = paymentMethods.find((item) => item === event.target.value);

      if (next) setMethod(next);
    }}>{paymentMethods.map((item) => <option key={item} value={item}>{methodLabels[item]}</option>)}</select></label>
    <label>Số tiền VND<input key={`${part.number}:${part.remaining}`} type="number" name="amount" min={1} max={part.remaining} step={1}
      required defaultValue={part.remaining} /></label>
    {method !== 'CASH' && <label>Mã giao dịch của thiết bị hoặc gateway<input name="reference" required maxLength={128} /></label>}
    <button className="button button-primary" disabled={disabled}>{method === 'CASH' ? 'Xác nhận đã nhận tiền mặt' : 'Ghi nhận chờ xác nhận'}</button>
  </form>;
}

function BillDetails({ bill, managers, busy, send, loadReceipt }: {
  bill: BillingBill; managers: boolean; busy: boolean; send: Send; loadReceipt: () => void;
}) {
  const editable = ['OPEN', 'REVIEW'].includes(bill.status) && bill.payments.length === 0;
  const snapshot = bill.snapshot;
  const pending = snapshot.pendingDiscount;

  return <section className="panel billing-block" aria-label="Chi tiết bill">
    <h2>Chi tiết bill · {statusLabel(bill.status)}</h2>
    <ul className="billing-lines">{snapshot.lines.map((line) => <li key={line.id}>
      <span>{line.quantity} × {line.name}</span><span>{vnd.format(line.quantity * line.unitPrice)}</span>
    </li>)}</ul>
    <dl className="billing-totals">
      <div><dt>Tiền món</dt><dd>{vnd.format(snapshot.subtotal)}</dd></div>
      <div><dt>Giảm giá</dt><dd>{vnd.format(snapshot.discount)}</dd></div>
      <div><dt>Phí phục vụ</dt><dd>{vnd.format(snapshot.service)}</dd></div>
      <div><dt>Thuế</dt><dd>{vnd.format(snapshot.tax)}</dd></div>
      <div><dt>Tổng cộng</dt><dd><strong>{vnd.format(snapshot.total)}</strong></dd></div>
    </dl>
    {bill.parts.length > 1 && <ul className="billing-lines">{bill.parts.map((part) => <li key={part.number}>
      <span>Phần {part.number}{part.lineIds.length ? ` · ${part.lineIds.map((id) => snapshot.lines.find((line) => line.id === id)?.name).join(', ')}` : ''}</span>
      <span>{vnd.format(part.amount)}</span>
    </li>)}</ul>}
    {pending && <div role="status"><p>Chờ duyệt giảm {vnd.format(pending.amount)} · {pending.reason}</p>
      {managers && <button className="button button-primary" disabled={busy} onClick={() => void send(`bills/${bill.id}/approve-discount`)}>Duyệt giảm giá</button>}
    </div>}
    {bill.status === 'OPEN' && !pending && <button className="button button-primary" disabled={busy}
      onClick={() => void send(`bills/${bill.id}/review`)}>Duyệt bill để thu</button>}
    {['REVIEW', 'PARTIALLY_PAID'].includes(bill.status) && !pending && <PayForm bill={bill} disabled={busy} send={send} />}
    {editable && <>
      <details><summary>Giảm giá</summary><form className="billing-form" onSubmit={(event) => {
        const data = field(event);
        void send(`bills/${bill.id}/apply-discount`, { amount: Number(data.get('amount')), reason: String(data.get('reason')).trim() });
      }}><label>Mức giảm VND<input type="number" name="amount" min={0} max={snapshot.subtotal} required /></label>
        <label>Lý do<input name="reason" required maxLength={300} /></label>
        <button className="button button-primary" disabled={busy}>Lưu giảm giá</button>
      </form></details>
      {!pending && <SplitForm bill={bill} disabled={busy} send={send} />}
    </>}
    {managers && ['OPEN', 'REVIEW'].includes(bill.status) && !bill.payments.some((payment) => ['SUCCEEDED', 'PENDING'].includes(payment.status)) &&
      <details><summary>Hủy bill</summary><form className="billing-form" onSubmit={(event) => {
        const data = field(event);
        void send(`bills/${bill.id}/void`, { reason: String(data.get('reason')).trim() });
      }}><label>Lý do hủy<input name="reason" required maxLength={300} /></label><button className="button button-secondary" disabled={busy}>Xác nhận hủy bill</button></form></details>}
    {bill.payments.length > 0 && <section className="billing-block"><h3>Lịch sử thanh toán</h3>
      {bill.payments.map((payment) => {
        const refundable = payment.amount - bill.refunds.filter((refund) => refund.paymentId === payment.id && refund.status !== 'FAILED')
          .reduce((sum, refund) => sum + refund.amount, 0);

        return <div key={payment.id} className="billing-payment">
          <strong>Phần {payment.partNumber} · {methodLabels[payment.method]} · {vnd.format(payment.amount)}</strong>
          <span>{statusLabel(payment.status)}{payment.reference && ` · ${payment.reference}`}</span>
          {payment.status === 'PENDING' && <p>Kiểm tra giao dịch trên thiết bị. Hủy hoặc xác nhận từ gateway trước khi thu lại.</p>}
          {managers && payment.status === 'SUCCEEDED' && refundable > 0 && <details><summary>Hoàn tiền</summary>
            <form className="billing-form" onSubmit={(event) => {
              const data = field(event);
              void send(`payments/${payment.id}/refund`, { amount: Number(data.get('amount')), reason: String(data.get('reason')).trim() });
            }}><label>Số tiền hoàn VND<input type="number" name="amount" min={1} max={refundable} required /></label>
              <label>Lý do hoàn<input name="reason" maxLength={300} required /></label>
              <button className="button button-primary" disabled={busy}>Xác nhận hoàn tiền</button>
            </form></details>}
          {bill.refunds.filter((refund) => refund.paymentId === payment.id).map((refund) => <p key={refund.id}>
            Hoàn {vnd.format(refund.amount)} · {statusLabel(refund.status)}{refund.reference && ` · ${refund.reference}`}
          </p>)}
        </div>;
      })}
    </section>}
    {bill.status === 'PAID' && <div className="button-row">
      <button className="button button-secondary" onClick={loadReceipt} disabled={busy}>Mở biên nhận</button>
    </div>}
  </section>;
}

function EndOfDay({ workspace, report, load, send, route, managers, busy }: {
  workspace: BillingWorkspace; report: Reconciliation | null; load: (day: string, shift?: string) => Promise<void>;
  send: Send; route: string; managers: boolean; busy: boolean;
}) {
  const [day, setDay] = useState(workspace.day);
  const [shiftId, setShiftId] = useState('');

  return <section className="panel billing-block" aria-label="Đối soát cuối ngày">
    <h2>Đối soát cuối ngày</h2>
    <form className="billing-form" onSubmit={(event) => { event.preventDefault(); void load(day, shiftId || undefined); }}>
      <label>Ngày kinh doanh<input type="date" value={day} max={workspace.day} required onChange={(event) => setDay(event.target.value)} /></label>
      <label>Phạm vi<select value={shiftId} onChange={(event) => setShiftId(event.target.value)}>
        <option value="">Cả chi nhánh</option>{workspace.shifts.map((shift) => <option key={shift.id} value={shift.id}>{shift.label}</option>)}
      </select></label>
      <button className="button button-secondary" disabled={busy}>Xem số liệu</button>
    </form>
    {report && <section key={`${day}:${shiftId}:${report.day}`} className="billing-block">
      <p>{report.day} · {report.unpaid} bill chưa thu đủ · {report.unbilled} bàn chưa lập bill · {report.voided} bill đã hủy · {report.refunded} bill có hoàn · {report.pending} giao dịch chờ</p>
      <div className="table-wrap"><table className="data-table">
        <thead><tr><th>Phương thức</th><th>Đã thu</th><th>Đã hoàn</th><th>Thực thu kỳ vọng</th></tr></thead>
        <tbody>{report.totals.map((row) => <tr key={row.method}><th>{methodLabels[row.method]}</th>
          <td>{vnd.format(row.collected)}</td><td>{vnd.format(row.refunded)}</td><td>{vnd.format(row.expected)}</td>
        </tr>)}</tbody>
      </table></div>
      {report.close ? <><p>Đã chốt lúc {new Date(report.close.closed_at).toLocaleString('vi-VN')}{report.close.snapshot.reason && ` · ${report.close.snapshot.reason}`}</p>
        <ul className="billing-lines">{report.close.snapshot.differences.map((row) => <li key={row.method}>
          <span>{methodLabels[row.method]} · thực tế {vnd.format(row.observed)}</span><span>Chênh {vnd.format(row.difference)}</span>
        </li>)}</ul></> : <form className="billing-form" onSubmit={(event) => {
          const data = field(event);
          const reason = String(data.get('reason') ?? '').trim();
          const observed = { CASH: Number(data.get('CASH')), CARD: Number(data.get('CARD')), TRANSFER: Number(data.get('TRANSFER')), EWALLET: Number(data.get('EWALLET')) };
          void send(route, { day, shiftId: shiftId || undefined, observed, reason: reason || undefined }).then((ok) => {
            if (ok) return load(day, shiftId || undefined);
          });
        }}>
          {paymentMethods.map((method) => <label key={method}>Thực tế · {methodLabels[method]} (VND)<input type="number" name={method} required step={1} /></label>)}
          {managers && <label>Ghi chú xử lý nếu có chênh lệch<input name="reason" maxLength={300} /></label>}
          <button className="button button-primary" disabled={busy || report.day !== day || (report.shiftId ?? '') !== shiftId || Boolean(report.pending || report.unpaid || report.unbilled)}>Chốt kỳ đối soát</button>
        </form>}
    </section>}
  </section>;
}

export function BillingPanel({ api, token, branchId, managers }: {
  api: ReturnType<typeof createApiClient>; token: string; branchId: string; managers: boolean;
}) {
  const [workspace, setWorkspace] = useState<BillingWorkspace | null>(null);
  const [bill, setBill] = useState<BillingBill | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [report, setReport] = useState<Reconciliation | null>(null);
  const [view, setView] = useState<'bills' | 'close' | 'policy'>('bills');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const retry = useRef<{ fingerprint: string; key: string } | undefined>(undefined);

  const refresh = useCallback(async () => { setWorkspace(await api.billingWorkspace(token, branchId)); }, [api, token, branchId]);

  useEffect(() => {
    void refresh().catch((caught) => setError(caught instanceof Error ? caught.message : 'Không tải được thu ngân'));
  }, [refresh]);

  async function load(work: () => Promise<void>) {
    setBusy(true);
    setError('');

    try {
      await work();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Thao tác thất bại. Thử lại.');
    } finally {
      setBusy(false);
    }
  }

  const send: Send = async (path, body) => {
    const fingerprint = JSON.stringify([path, body]);
    const key = retry.current?.fingerprint === fingerprint ? retry.current.key : crypto.randomUUID();
    retry.current = { fingerprint, key };
    let done = false;
    setMessage('');

    await load(async () => {
      const result = await api.billingCommand(token, path, key, body);
      const id = path.startsWith('service-sessions/') ? result.id : bill?.id;

      if (id) setBill(await api.billingBill(token, id));
      await refresh();
      retry.current = undefined;
      setMessage(result.reference ? `Đã lưu · Mã đối chiếu ${result.reference}` : 'Đã lưu.');
      done = true;
    });

    return done;
  };

  function openBill(id: string) {
    setReceipt(null);
    void load(async () => { setBill(await api.billingBill(token, id)); });
  }

  return <section className="operations-view" aria-labelledby="billing-title">
    <header className="workspace-heading"><h1 id="billing-title">Thu ngân</h1>
      <button className="button button-secondary" disabled={busy} onClick={() => void load(async () => {
        await refresh();

        if (bill) setBill(await api.billingBill(token, bill.id));
      })}>Làm mới</button>
    </header>
    <div className="button-row billing-nav">
      <button className="button button-secondary" aria-pressed={view === 'bills'} onClick={() => setView('bills')}>Bill</button>
      <button className="button button-secondary" aria-pressed={view === 'close'} onClick={() => { setReport(null); setView('close'); }}>Đối soát</button>
      {managers && <button className="button button-secondary" aria-pressed={view === 'policy'} onClick={() => setView('policy')}>Cấu hình phí</button>}
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
    <p role="status">{busy ? 'Đang xử lý…' : message}</p>
    {!workspace && !error && <p>Đang tải thu ngân…</p>}
    {workspace && view === 'bills' && <div className="billing-layout">
      <section className="panel billing-block"><h2>Bàn đang phục vụ</h2>
        {!workspace.sessions.length && <p>Chưa có bàn đang phục vụ.</p>}
        <ul className="billing-lines">{workspace.sessions.map((session) => <li key={session.id}>
          <span><strong>{session.label}</strong> · {session.status ? statusLabel(session.status) : 'Chưa lập bill'}</span>
          {session.billId ? <button className="button button-secondary" disabled={busy} onClick={() => openBill(session.billId ?? '')}>Mở bill {session.label}</button>
            : <button className="button button-secondary" disabled={busy} onClick={() => {
              setReceipt(null); void send(`service-sessions/${session.id}/bills`);
            }}>Lập bill {session.label}</button>}
        </li>)}</ul>
        <label>Bill gần đây<select value={bill?.id ?? ''} disabled={busy} onChange={(event) => { if (event.target.value) openBill(event.target.value); }}>
          <option value="">Chọn bill</option>{workspace.recent.map((item) => <option key={item.id} value={item.id}>{item.label} · {statusLabel(item.status)} · {item.id.slice(-8)}</option>)}
        </select></label>
      </section>
      {bill && <BillDetails key={bill.id} bill={bill} managers={managers} busy={busy} send={send}
        loadReceipt={() => void load(async () => { setReceipt(await api.billingReceipt(token, bill.id)); })} />}
    </div>}
    {workspace && view === 'close' && <EndOfDay workspace={workspace} report={report} send={send} route={`branches/${branchId}/end-of-day/close`}
      managers={managers} busy={busy} load={(day, shift) => load(async () => { setReport(await api.billingReport(token, branchId, day, shift)); })} />}
    {workspace && view === 'policy' && <form className="panel billing-block billing-form" onSubmit={(event) => {
      const data = field(event);
      void send(`branches/${branchId}/billing-policy`, { policy: {
        taxBps: Number(data.get('tax')), serviceBps: Number(data.get('service')), cashierDiscountLimit: Number(data.get('limit'))
      } });
    }}>
      <p>100 điểm cơ bản = 1%. Cấu hình áp dụng cho bill lập sau khi lưu.</p>
      <label>Thuế (điểm cơ bản)<input name="tax" type="number" min={0} max={10000} required defaultValue={workspace.policy.taxBps} /></label>
      <label>Phí phục vụ (điểm cơ bản)<input name="service" type="number" min={0} max={10000} required defaultValue={workspace.policy.serviceBps} /></label>
      <label>Hạn mức giảm được áp dụng trực tiếp (VND)<input name="limit" type="number" min={0} required defaultValue={workspace.policy.cashierDiscountLimit} /></label>
      <button className="button button-primary" disabled={busy}>Lưu cấu hình</button>
    </form>}
    {receipt && view === 'bills' && <section className="billing-receipt panel billing-block">
      <h2>Biên nhận</h2><p>{receipt.id} · {new Date(receipt.issuedAt).toLocaleString('vi-VN')}</p>
      <ul className="billing-lines">{receipt.snapshot.lines.map((line) => <li key={line.id}>{line.quantity} × {line.name}<span>{vnd.format(line.quantity * line.unitPrice)}</span></li>)}</ul>
      <p>Giảm {vnd.format(receipt.snapshot.discount)} · Phí {vnd.format(receipt.snapshot.service)} · Thuế {vnd.format(receipt.snapshot.tax)}</p>
      {receipt.snapshot.payments.map((payment, index) => <p key={index}>{methodLabels[payment.method]} · {vnd.format(payment.amount)}</p>)}
      <p><strong>Tổng đã thu {vnd.format(receipt.snapshot.total)}</strong></p>
      <div className="button-row"><button className="button button-primary" onClick={() => window.print()}>In biên nhận</button>
        <button className="button button-secondary" onClick={() => setReceipt(null)}>Đóng</button></div>
    </section>}
  </section>;
}
