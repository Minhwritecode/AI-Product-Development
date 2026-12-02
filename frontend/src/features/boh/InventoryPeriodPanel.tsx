import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { createApiClient, InventoryPeriod, InventoryRecordStatus } from '../../lib/api';

type Props = {
  api: ReturnType<typeof createApiClient>; token: string; branchId: string; today: string;
  canReopen: boolean; reloadInventory: () => Promise<void>;
};

export const inventoryStatusText: Record<InventoryRecordStatus, string> = {
  DRAFT: 'Bản nháp', SUBMITTED: 'Chờ duyệt', APPROVED: 'Đã duyệt', REJECTED: 'Cần xử lý lại', LOCKED: 'Đã khóa'
};

export function InventoryPeriodPanel({ api, token, branchId, today, canReopen, reloadInventory }: Props) {
  const [date, setDate] = useState(today);
  const [period, setPeriod] = useState<InventoryPeriod | null>(null);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const retry = useRef<{ fingerprint: string; key: string } | null>(null);

  useEffect(() => {
    let current = true;

    async function load() {
      setLoading(true);
      setError('');

      try {
        const result = await api.inventoryPeriod(token, branchId, date);

        if (current) setPeriod(result);
      } catch (caught) {
        if (current) {
          setPeriod(null);
          setError(caught instanceof Error ? caught.message : 'Chưa tải được trạng thái kỳ.');
        }
      } finally {
        if (current) setLoading(false);
      }
    }

    void load();

    return () => { current = false; };
  }, [api, token, branchId, date, revision]);

  async function change(event: FormEvent<HTMLFormElement>, action: 'lock' | 'reopen') {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason')).trim();

    if (reason.length < 3) {
      setError('Nhập lý do có ít nhất 3 ký tự.');

      return;
    }

    const fingerprint = JSON.stringify([date, action, reason]);

    if (retry.current?.fingerprint !== fingerprint) retry.current = { fingerprint, key: crypto.randomUUID() };

    setBusy(true);
    setError('');
    setNotice('');

    try {
      const updated = await api.changeInventoryPeriod(token, branchId, date, action, reason, retry.current.key);
      retry.current = null;
      setPeriod(updated);
      setOpen(false);
      setNotice(updated.locked ? 'Đã khóa kỳ kiểm kê.' : 'Đã mở lại kỳ kiểm kê.');
      await reloadInventory();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Chưa cập nhật kỳ kiểm kê. Vui lòng thử lại.');
    } finally {
      setBusy(false);
    }
  }

  const action = period?.locked ? 'reopen' : 'lock';
  const able = !loading && period?.businessDate === date && (!period.locked || canReopen);

  return <section className="panel data-panel" aria-labelledby="inventory-period-heading">
    <div className="section-heading"><h2 id="inventory-period-heading">Kỳ kiểm kê</h2>
      {period?.businessDate === date && <span className="status-badge">{period.locked ? 'Đã khóa' : 'Đang mở'}</span>}
    </div>
    <label className="floor-party">Ngày tại chi nhánh<input type="date" max={today} value={date} disabled={busy} onChange={(event) => {
      if (!event.currentTarget.value || event.currentTarget.value === date) return;
      setLoading(true);
      setOpen(false);
      setNotice('');
      setDate(event.currentTarget.value);
    }} /></label>
    {loading && <p role="status">Đang tải trạng thái kỳ…</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {error && !period && <button className="button button-secondary" onClick={() => setRevision((value) => value + 1)}>Thử lại</button>}
    {able && !open && <button className="button button-secondary" onClick={() => setOpen(true)}>{action === 'lock' ? 'Khóa ngày đã chọn' : 'Mở lại ngày đã chọn'}</button>}
    {able && open && <form className="inline-confirm" onSubmit={(event) => void change(event, action)}>
      <p>{action === 'lock' ? 'Các chứng từ đã duyệt của ngày này sẽ chuyển sang Đã khóa.' : 'Các chứng từ đã khóa của ngày này sẽ trở về Đã duyệt.'}</p>
      <label>Lý do<input name="reason" required minLength={3} maxLength={200} disabled={busy} /></label>
      <div className="button-row">
        <button className="button button-primary" disabled={busy}>{action === 'lock' ? 'Xác nhận khóa kỳ' : 'Xác nhận mở lại'}</button>
        <button className="button button-secondary" disabled={busy} type="button" onClick={() => setOpen(false)}>Đóng</button>
      </div>
    </form>}
  </section>;
}

export function InventoryReviewActions({ busy, onReview }: {
  busy: boolean; onReview: (action: 'approve' | 'reject', reason?: string) => Promise<void>;
}) {
  const [rejecting, setRejecting] = useState(false);

  if (rejecting) return <form className="inline-confirm" onSubmit={(event) => {
    event.preventDefault();
    void onReview('reject', String(new FormData(event.currentTarget).get('reason')).trim());
  }}>
    <label>Lý do từ chối<input name="reason" minLength={3} maxLength={200} required disabled={busy} /></label>
    <div className="button-row">
      <button className="button button-danger" disabled={busy}>Xác nhận từ chối</button>
      <button className="button button-secondary" type="button" disabled={busy} onClick={() => setRejecting(false)}>Đóng</button>
    </div>
  </form>;

  return <div className="button-row">
    <button className="button button-primary" disabled={busy} onClick={() => void onReview('approve')}>Duyệt</button>
    <button className="button button-secondary" disabled={busy} onClick={() => setRejecting(true)}>Từ chối</button>
  </div>;
}
