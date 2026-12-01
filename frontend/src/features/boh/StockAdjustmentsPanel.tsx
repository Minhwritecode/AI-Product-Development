import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { BohWorkspace, createApiClient, MasterDataOverview, StockAdjustment, StockAdjustmentInput } from '../../lib/api';

type Props = {
  api: ReturnType<typeof createApiClient>; token: string; branchId: string; actorId: string; roles: string[];
  ledger: BohWorkspace['ledger']; locations: NonNullable<BohWorkspace['stockLocations']>;
  ingredients: MasterDataOverview['ingredients']; reloadInventory: () => Promise<void>;
};

type Action = 'submit' | 'approve' | 'reject' | 'post';

const statuses: Record<StockAdjustment['status'], string> = {
  DRAFT: 'Bản nháp', SUBMITTED: 'Chờ duyệt', APPROVED: 'Đã duyệt', REJECTED: 'Từ chối', POSTED: 'Đã ghi sổ'
};

export function StockAdjustmentsPanel({ api, token, branchId, actorId, roles, ledger, locations, ingredients, reloadInventory }: Props) {
  const [records, setRecords] = useState<StockAdjustment[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [sourceId, setSourceId] = useState('');
  const [kind, setKind] = useState('ADJUSTMENT');
  const [showDraft, setShowDraft] = useState(false);
  const [rejectId, setRejectId] = useState('');
  const retry = useRef<{ fingerprint: string; key: string } | null>(null);
  const administrator = roles.some((role) => role === 'OWNER' || role === 'ADMIN');
  const locationById = new Map(locations.map((location) => [location.id, location]));
  const ingredientById = new Map(ingredients.map((ingredient) => [ingredient.id, ingredient]));

  const sources = ledger.filter((entry) => {
    const location = locationById.get(entry.locationId);

    return entry.eventType !== 'STOCK_REVERSAL' && location &&
      (administrator || roles.includes(location.kind === 'WAREHOUSE' ? 'WAREHOUSE' : 'MANAGER'));
  });

  const source = sources.find((entry) => entry.id === sourceId);
  const sourceIngredient = source && ingredientById.get(source.ingredientId);

  async function load() {
    setError('');

    try {
      setRecords(await api.stockAdjustments(token, branchId));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Chưa tải được các phiếu điều chỉnh.');
    }
  }

  useEffect(() => { void load(); }, [token, branchId]);

  async function save(fingerprint: string, action: (key: string) => Promise<StockAdjustment>, success: string) {
    if (retry.current?.fingerprint !== fingerprint) retry.current = { fingerprint, key: crypto.randomUUID() };
    setBusy(true);
    setError('');
    setNotice('');

    try {
      const result = await action(retry.current.key);
      retry.current = null;
      setRecords((current) => [result, ...(current ?? []).filter(({ id }) => id !== result.id)]);
      setNotice(success);
      setRejectId('');

      if (result.status === 'POSTED') await reloadInventory();

      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Chưa lưu được thao tác. Vui lòng thử lại.');

      return false;
    } finally {
      setBusy(false);
    }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const reason = String(fields.get('reason')).trim();
    const evidence = String(fields.get('evidence')).trim() || undefined;
    const quantity = Number(fields.get('quantity'));
    const common = { branchId, sourceEventId: sourceId, reason, evidence };

    if (!source || reason.length < 3 || (kind === 'ADJUSTMENT' && quantity <= 0)) {
      setError('Chọn bút toán nguồn và bổ sung số lượng, lý do phù hợp.');

      return;
    }

    const input: StockAdjustmentInput = kind === 'REVERSAL' ? { ...common, kind: 'REVERSAL' } : {
      ...common, kind: 'ADJUSTMENT', direction: fields.get('direction') === 'DECREASE' ? 'DECREASE' : 'INCREASE', quantity, unit: source.unit
    };

    const saved = await save(JSON.stringify(input), (key) => api.createStockAdjustment(token, input, key), 'Đã lưu bản nháp điều chỉnh.');

    if (saved) {
      setShowDraft(false);
      setSourceId('');
      setKind('ADJUSTMENT');
    }
  }

  async function command(id: string, action: Action, reason?: string) {
    await save(JSON.stringify([id, action, reason]), (key) => api.commandStockAdjustment(token, id, action, key, reason),
      action === 'post' ? 'Đã ghi bút toán và cập nhật số dư.' : 'Đã cập nhật trạng thái phiếu điều chỉnh.');
  }

  return <section className="panel data-panel" aria-labelledby="stock-adjustment-heading">
    <div className="section-heading"><h2 id="stock-adjustment-heading">Điều chỉnh tồn kho</h2>
      {Boolean(sources.length) && !showDraft && <button className="button button-secondary" disabled={busy} onClick={() => setShowDraft(true)}>Tạo phiếu</button>}
    </div>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert" className="form-error">{error}</p>}
    {error && records === null && <button className="button button-secondary" onClick={() => void load()}>Tải lại danh sách</button>}
    {!error && records === null && <p role="status">Đang tải phiếu điều chỉnh…</p>}
    {showDraft && <form className="master-form compact-form" onSubmit={(event) => void create(event)}>
      <label>Bút toán nguồn<select value={sourceId} onChange={(event) => setSourceId(event.target.value)} required disabled={busy}>
        <option value="">Chọn bút toán</option>
        {sources.map((entry) => <option key={entry.id} value={entry.id}>
          {ingredientById.get(entry.ingredientId)?.name ?? entry.ingredientId} · {locationById.get(entry.locationId)?.label} · {entry.quantityDelta} {entry.unit} · {new Date(entry.createdAt).toLocaleString('vi-VN')}
        </option>)}
      </select></label>
      <label>Loại xử lý<select value={kind} onChange={(event) => setKind(event.target.value)} disabled={busy}>
        <option value="ADJUSTMENT">Điều chỉnh chênh lệch</option><option value="REVERSAL">Đảo toàn bộ bút toán nguồn</option>
      </select></label>
      {kind === 'ADJUSTMENT' && <>
        <label>Hướng điều chỉnh<select name="direction" disabled={busy}><option value="INCREASE">Tăng tồn</option><option value="DECREASE">Giảm tồn</option></select></label>
        <label>Số lượng ({source?.unit ?? 'đơn vị tồn'})<input name="quantity" type="number" required min="0.000001" step="any" disabled={busy} /></label>
      </>}
      {source && <p>{sourceIngredient?.name ?? source.ingredientId} · Bút toán {source.id}</p>}
      <label>Lý do<input name="reason" minLength={3} maxLength={200} required disabled={busy} /></label>
      <label>Mã chứng từ hoặc ghi chú đối soát<input name="evidence" maxLength={500} disabled={busy} /></label>
      <div className="button-row"><button className="button button-primary" disabled={busy}>Lưu bản nháp</button>
        <button className="button button-secondary" type="button" disabled={busy} onClick={() => setShowDraft(false)}>Đóng</button></div>
    </form>}
    {records?.length === 0 && <p className="empty-state">Chưa có phiếu điều chỉnh tồn.</p>}
    <div className="reservation-list">{records?.map((item) => {
      const location = locationById.get(item.locationId);
      const canReview = item.createdBy !== actorId && (administrator || (location?.kind === 'BRANCH' && roles.includes('MANAGER')));

      return <article className="reservation-row" key={item.id}>
        <div><strong>{ingredientById.get(item.ingredientId)?.name ?? item.ingredientId} · {item.quantityDelta > 0 ? '+' : ''}{item.quantityDelta} {item.unit}</strong>
          <small>{location?.label} · {item.kind === 'REVERSAL' ? 'Đảo bút toán' : 'Điều chỉnh'} · {item.reason}</small>
          {item.reviewReason && <small>{item.reviewReason}</small>}
          {item.postedEventId && <small>Bút toán mới {item.postedEventId}</small>}
        </div>
        <span className={`status-badge status-${item.status.toLowerCase()}`}>{statuses[item.status]}</span>
        <div className="button-row">
          {item.status === 'DRAFT' && <button className="button button-secondary" disabled={busy} onClick={() => void command(item.id, 'submit')}>Gửi duyệt</button>}
          {item.status === 'SUBMITTED' && canReview && <><button className="button button-primary" disabled={busy} onClick={() => void command(item.id, 'approve')}>Duyệt</button>
            <button className="button button-secondary" disabled={busy} onClick={() => setRejectId(item.id)}>Từ chối</button></>}
          {item.status === 'APPROVED' && <button className="button button-primary" disabled={busy} onClick={() => void command(item.id, 'post')}>Ghi sổ</button>}
        </div>
        {rejectId === item.id && <form className="inline-confirm" onSubmit={(event) => {
          event.preventDefault();
          const reason = String(new FormData(event.currentTarget).get('reason')).trim();
          void command(item.id, 'reject', reason);
        }}>
          <label>Lý do từ chối<input name="reason" minLength={3} maxLength={200} required disabled={busy} /></label>
          <div className="button-row"><button className="button button-danger" disabled={busy}>Xác nhận từ chối</button>
            <button type="button" className="button button-secondary" disabled={busy} onClick={() => setRejectId('')}>Đóng</button></div>
        </form>}
      </article>;
    })}</div>
  </section>;
}
