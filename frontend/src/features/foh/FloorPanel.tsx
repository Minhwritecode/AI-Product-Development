import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { createApiClient, FloorBoard, FloorTable, MenuItem, SessionOrder } from '../../lib/api';
import { observeLiveRefresh } from '../../lib/live-refresh';

type Props = { api: ReturnType<typeof createApiClient>; token: string; branchId: string; canManageQr: boolean };

const statusLabel: Record<FloorTable['status'], string> = {
  READY: 'Sẵn sàng', HELD: 'Đang giữ bàn', BLOCKED: 'Tạm khóa', MAINTENANCE: 'Bảo trì', INACTIVE: 'Ngưng dùng',
  IN_USE: 'Đang phục vụ', WAITING_CLEANING: 'Chờ vệ sinh', CLEANING: 'Đang vệ sinh'
};

export function FloorPanel({ api, token, branchId, canManageQr }: Props) {
  const [board, setBoard] = useState<FloorBoard | null>(null);
  const [partySize, setPartySize] = useState(2);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const [menu, setMenu] = useState<Pick<MenuItem, 'id' | 'name'>[] | null>(null);
  const [menuStale, setMenuStale] = useState(false);
  const [soldOut, setSoldOut] = useState(() => new Set<string>());
  const revision = useRef(0);
  const [draft, setDraft] = useState<SessionOrder | null>(null);
  const checkoutKeys = useRef(new Map<string, string>());
  const [checkout, setCheckout] = useState('');
  const [qrLink, setQrLink] = useState<{ tableId: string; url: string; expiresAt: string } | null>(null);
  const [qrCommand, setQrCommand] = useState<{ tableId: string; action: 'rotate' | 'revoke' } | null>(null);
  const [qrNotice, setQrNotice] = useState('');
  const qrKey = useRef<{ fingerprint: string; key: string } | null>(null);
  const [mergeSource, setMergeSource] = useState('');
  const [tableActions, setTableActions] = useState('');
  const [mergeNotice, setMergeNotice] = useState('');
  const mergeKey = useRef<{ fingerprint: string; key: string } | null>(null);
  const [holdMinutes, setHoldMinutes] = useState(10);
  const [transferTargets, setTransferTargets] = useState<Record<string, string>>({});

  const refresh = useCallback(async () => {
    const request = ++revision.current;

    try {
      const nextBoard = await api.floorBoard(token, branchId);

      if (request !== revision.current) return;

      setBoard(nextBoard);
      setStale(false);
      setError('');

      if (nextBoard.sessions.length === 0) {
        setMenu(null);
        setMenuStale(false);

        return;
      }
    } catch (caught) {
      if (request !== revision.current) return;

      setStale(true);
      setError(caught instanceof Error ? caught.message : 'Không tải được trạng thái bàn.');

      return;
    }

    try {
      const [catalog, availability] = await Promise.all([api.masterData(token, branchId), api.menuAvailability(token, branchId)]);

      if (request !== revision.current) return;

      setMenu(catalog.menuItems.filter((item) => item.status === 'PUBLISHED').map(({ id, name }) => ({ id, name })));
      setSoldOut(new Set(availability.unavailableItemIds));
      setMenuStale(false);
    } catch {
      if (request === revision.current) setMenuStale(true);
    }
  }, [api, token, branchId]);

  useEffect(() => {
    void refresh();
    const stop = observeLiveRefresh(refresh, 12000);

    return () => { revision.current += 1; stop(); };
  }, [refresh]);

  const boardIndex = useMemo(() => ({
    table: new Map(board?.tables.map((item) => [item.id, item])),
    session: new Map(board?.sessions.map((item) => [item.tableId, item])),
    cleaning: new Map(board?.cleaningTasks.slice().reverse().map((item) => [item.tableId, item]))
  }), [board]);

  const focusedTable = useRef('');

  useEffect(() => {
    function focusTable() {
      const target = window.location.hash.slice(1);

      if (!target.startsWith('table-') || target === focusedTable.current) return;
      const element = document.getElementById(target);

      if (element) {
        focusedTable.current = target;
        element.focus();
      }
    }

    focusTable();
    window.addEventListener('hashchange', focusTable);

    return () => window.removeEventListener('hashchange', focusTable);
  }, [board]);

  async function run(id: string, action: () => Promise<void>) {
    setBusyId(id);

    try { await action(); await refresh(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Không thể hoàn tất thao tác.'); }
    finally { setBusyId(''); }
  }

  async function addRound(sessionId: string, itemId: string) {
    setBusyId(sessionId);
    setError('');

    try {
      if (draft?.status === 'DRAFT') {
        if (draft.serviceSessionId !== sessionId) {
          setError('Gửi lượt gọi món đang mở trước khi thêm món cho bàn khác.');

          return;
        }

        const lines = draft.lines.map((line) => ({ menuItemId: line.menuItemId, quantity: line.quantity + (line.menuItemId === itemId ? 1 : 0), modifierOptionIds: line.modifierOptionIds, allergenNote: line.allergenNote, guestNote: line.guestNote }));

        if (!lines.some((line) => line.menuItemId === itemId)) lines.push({ menuItemId: itemId, quantity: 1, modifierOptionIds: undefined, allergenNote: undefined, guestNote: undefined });

        setDraft(await api.updateOrderDraft(token, draft.id, { coursePolicy: draft.coursePolicy, lines }));

        return;
      }

      const next = await api.createOrderDraft(token, sessionId, { branchId, coursePolicy: 'AS_READY', lines: [{ menuItemId: itemId, quantity: 1 }] });
      setDraft(next);
    }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Không thể thêm món.'); }
    finally { setBusyId(''); }
  }

  async function setCoursePolicy(coursePolicy: SessionOrder['coursePolicy']) {
    if (!draft || draft.status !== 'DRAFT') return;

    try {
      setDraft(await api.updateOrderDraft(token, draft.id, { coursePolicy, lines: draft.lines.map((line) => ({ menuItemId: line.menuItemId, quantity: line.quantity, modifierOptionIds: line.modifierOptionIds, allergenNote: line.allergenNote, guestNote: line.guestNote })) }));
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Không thể cập nhật order draft.'); }
  }

  function changeCoursePolicy(value: string) {
    if (value === 'AS_READY' || value === 'SERVE_TOGETHER') void setCoursePolicy(value);
  }

  async function removeUnavailableLines() {
    if (!draft || draft.status !== 'DRAFT') return;
    const lines = draft.lines.filter((line) => !soldOut.has(line.menuItemId));

    if (!lines.length) {
      setDraft(null);

      return;
    }

    await run(draft.id, async () => {
      setDraft(await api.updateOrderDraft(token, draft.id, { coursePolicy: draft.coursePolicy, lines }));
    });
  }

  function showQr(tableId: string, tableToken: string, expiresAt: string) {
    const destination = new URL('/guest/table', import.meta.env.VITE_PUBLIC_WEB_ORIGIN || window.location.origin);
    destination.searchParams.set('token', tableToken);
    setQrLink({ tableId, url: destination.href, expiresAt });
  }

  async function changeQr(event: FormEvent<HTMLFormElement>, table: FloorTable, action: 'rotate' | 'revoke') {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason')).trim();

    if (reason.length < 3) {
      setError('Nhập lý do có ít nhất 3 ký tự.');

      return;
    }

    const fingerprint = JSON.stringify([table.id, action, reason]);

    if (qrKey.current?.fingerprint !== fingerprint) qrKey.current = { fingerprint, key: crypto.randomUUID() };
    const key = qrKey.current.key;
    setQrNotice('');
    await run(table.id, async () => {
      const result = await api.changeTableQr(token, table.id, action, reason, key);

      if (result.token && result.expiresAt) showQr(table.id, result.token, result.expiresAt);
      else setQrLink((link) => link?.tableId === table.id ? null : link);
      setQrCommand(null);
      qrKey.current = null;
      setQrNotice(action === 'rotate' ? `Đã đổi link QR bàn ${table.label}. Link trước đó đã hết hiệu lực.` : `Đã thu hồi link QR bàn ${table.label}.`);
    });
  }

  async function mergeTables(event: FormEvent<HTMLFormElement>, table: FloorTable, sourceId: string) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const input = { targetSessionId: String(fields.get('target')), reason: String(fields.get('reason')).trim() };

    if (!input.targetSessionId || input.reason.length < 3) {
      setError('Chọn bàn đích và nhập lý do gộp bàn.');

      return;
    }

    const fingerprint = JSON.stringify([sourceId, input]);

    if (mergeKey.current?.fingerprint !== fingerprint) mergeKey.current = { fingerprint, key: crypto.randomUUID() };

    const key = mergeKey.current.key;
    setMergeNotice('');
    await run(table.id, async () => {
      const merged = await api.mergeSession(token, sourceId, input, key);
      const label = board?.tables.find(({ id }) => id === merged.tableId)?.label ?? merged.tableId;
      setMergeSource('');
      mergeKey.current = null;
      setMergeNotice(`Đã gộp bàn ${table.label} vào bàn ${label}. Bàn ${table.label} đang chờ vệ sinh.`);
    });
  }

  const draftSoldOut = draft?.status === 'DRAFT' && draft.lines.some((line) => soldOut.has(line.menuItemId));
  const menuUnavailable = !menu || menuStale;

  return <section className="floor-panel panel" aria-labelledby="floor-title">
    <div className="section-heading"><div><h1 id="floor-title">Bàn &amp; vệ sinh</h1></div><button className="button button-secondary" onClick={() => void refresh()}>Cập nhật</button></div>
    <p className="section-lede" aria-live="polite">{stale ? 'Dữ liệu có thể đã cũ. Vui lòng thử lại.' : board ? `Cập nhật lúc ${new Date(board.asOf).toLocaleTimeString('vi-VN')}` : 'Đang tải trạng thái bàn…'}</p>
    {checkout && <p role="status">{checkout}</p>}
    {qrNotice && <p role="status">{qrNotice}</p>}
    {mergeNotice && <p role="status">{mergeNotice}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {menuStale && <p role="status">Chưa cập nhật được món đang bán. Dùng nút Cập nhật trước khi gửi món.</p>}
    <div className="floor-inputs"><label className="floor-party">Số khách bàn mới<input type="number" min="1" max="30" value={partySize} onChange={(event) => setPartySize(Number(event.target.value))} /></label><label className="floor-party">Giữ bàn (phút)<input type="number" min="1" max="30" value={holdMinutes} onChange={(event) => setHoldMinutes(Number(event.target.value))} /></label></div>
    <div className="floor-grid">{board?.tables.map((table) => {
      const session = boardIndex.session.get(table.id);
      const cleaning = boardIndex.cleaning.get(table.id);

      const showActions = tableActions === table.id;

      const mergeTargets = session && showActions ? board.sessions.flatMap((candidate) => {
        const destination = boardIndex.table.get(candidate.tableId);

        return candidate.id !== session.id && destination && destination.capacity >= session.partySize + candidate.partySize
          ? [{ id: candidate.id, label: destination.label, seats: destination.capacity - candidate.partySize }]
          : [];
      }) : [];

      return <article className="floor-table" data-state={table.status.toLowerCase()} key={table.id} id={`table-${table.id}`} tabIndex={-1}>
        <div><strong>{table.label}</strong><span>{statusLabel[table.status]}</span></div>
        <p>{table.capacity} chỗ{table.accessibilityTags.length ? ` · ${table.accessibilityTags.join(', ')}` : ''}</p>
        {table.status === 'READY' && <><button className="floor-primary" disabled={busyId === table.id || partySize < 1 || partySize > table.capacity} onClick={() => void run(table.id, async () => { await api.seatTable(token, { branchId, tableId: table.id, partySize, sourceType: 'WALK_IN' }); })}>Xếp khách tại chỗ</button><button disabled={busyId === table.id || partySize < 1 || partySize > table.capacity || holdMinutes < 1 || holdMinutes > 30} onClick={() => void run(table.id, async () => { await api.holdTable(token, { branchId, tableId: table.id, partySize, minutes: holdMinutes }); })}>Giữ bàn {holdMinutes} phút</button></>}
        {table.status === 'HELD' && <button disabled={busyId === table.id || partySize < 1 || partySize > table.capacity} onClick={() => void run(table.id, async () => { await api.seatTable(token, { branchId, tableId: table.id, partySize, sourceType: 'WALK_IN' }); })}>Xếp khách (bàn đang giữ)</button>}
        {session && <label className="floor-party">Thêm món<select value="" disabled={Boolean(busyId) || stale || menuUnavailable}
          onChange={(event) => { if (event.target.value) void addRound(session.id, event.target.value); }}>
          <option value="">{menuStale ? 'Cần cập nhật thực đơn' : !menu ? 'Đang tải thực đơn…' : menu.length ? 'Chọn món' : 'Chưa có món mở bán'}</option>
          {menu?.map((item) => <option key={item.id} value={item.id} disabled={soldOut.has(item.id)}>{item.name}{soldOut.has(item.id) ? ' · Tạm hết' : ''}</option>)}
        </select></label>}
        {session && <button disabled={Boolean(busyId)} onClick={() => void run(table.id, async () => {
          const key = checkoutKeys.current.get(session.id) ?? crypto.randomUUID();
          checkoutKeys.current.set(session.id, key);
          await api.billingCommand(token, `service-sessions/${session.id}/payment-request`, key);
          checkoutKeys.current.delete(session.id);
          setCheckout(`Đã chuyển bill bàn ${table.label} sang thu ngân.`);
        })}>Yêu cầu tính tiền</button>}
        {session && <details className="floor-table-actions" open={showActions} onToggle={(event) => {
          const open = event.currentTarget.open;
          setTableActions((active) => open ? table.id : active === table.id ? '' : active);
        }}>
          <summary>QR và thao tác bàn</summary>
          {showActions && <div className="floor-table-controls">
            <button disabled={Boolean(busyId)} onClick={() => void run(table.id, async () => {
              const issued = await api.issueTableQr(token, table.id);
              showQr(table.id, issued.token, issued.expiresAt);
            })}>Tạo link QR bàn</button>
            {canManageQr && qrCommand?.tableId !== table.id && <div className="button-row">
              <button disabled={Boolean(busyId)} onClick={() => setQrCommand({ tableId: table.id, action: 'rotate' })}>Đổi QR</button>
              <button disabled={Boolean(busyId)} onClick={() => setQrCommand({ tableId: table.id, action: 'revoke' })}>Thu hồi QR</button>
            </div>}
            {canManageQr && qrCommand?.tableId === table.id && <form className="inline-confirm" key={qrCommand.action} onSubmit={(event) => void changeQr(event, table, qrCommand.action)}>
              <p>Link đã chia sẻ của bàn {table.label} sẽ hết hiệu lực.</p>
              <label>Lý do {qrCommand.action === 'rotate' ? 'đổi' : 'thu hồi'} QR<input name="reason" required minLength={3} maxLength={200} disabled={Boolean(busyId)} /></label>
              <div className="button-row">
                <button className="button button-danger" disabled={Boolean(busyId)}>{qrCommand.action === 'rotate' ? 'Đổi QR cho bàn' : 'Thu hồi QR của bàn'}</button>
                <button type="button" disabled={Boolean(busyId)} onClick={() => setQrCommand(null)}>Đóng</button>
              </div>
            </form>}
            <button disabled={busyId === table.id} onClick={() => void run(table.id, async () => { await api.vacateSession(token, session.id); })}>Khách rời bàn</button>
            <label className="floor-party">Chuyển sang bàn<select value={transferTargets[session.id] ?? ''} onChange={(event) => setTransferTargets((current) => ({ ...current, [session.id]: event.target.value }))}><option value="">Chọn bàn trống</option>{board.tables.filter((candidate) => candidate.status === 'READY' && candidate.capacity >= session.partySize).map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.label} · {candidate.capacity} chỗ</option>)}</select><button disabled={!transferTargets[session.id] || busyId === table.id} onClick={() => void run(table.id, async () => { await api.transferSession(token, session.id, transferTargets[session.id]); })}>Chuyển bàn</button></label>
            {Boolean(mergeTargets.length) && mergeSource !== session.id &&
              <button disabled={Boolean(busyId)} onClick={() => setMergeSource(session.id)}>Gộp vào bàn đang phục vụ</button>}
            {mergeSource === session.id && <form className="inline-confirm" onSubmit={(event) => void mergeTables(event, table, session.id)}>
              <p>Xử lý món, yêu cầu và hóa đơn còn mở ở bàn {table.label} trước khi gộp.</p>
              <label>Bàn đích<select name="target" required disabled={Boolean(busyId)}>
                <option value="">Chọn bàn đích</option>
                {mergeTargets.map((target) => <option key={target.id} value={target.id}>{target.label} · còn {target.seats} chỗ</option>)}
              </select></label>
              <label>Lý do gộp bàn<input name="reason" required minLength={3} maxLength={200} disabled={Boolean(busyId)} /></label>
              <div className="button-row"><button className="button button-primary" disabled={Boolean(busyId)}>Xác nhận gộp bàn</button>
                <button type="button" disabled={Boolean(busyId)} onClick={() => setMergeSource('')}>Đóng</button></div>
            </form>}
            {qrLink?.tableId === table.id && <div className="floor-qr-result">
              <a href={qrLink.url} target="_blank" rel="noreferrer">Mở trang khách · {table.label}</a>
              <span>Hết hạn lúc {new Date(qrLink.expiresAt).toLocaleString('vi-VN')}</span>
            </div>}
          </div>}
        </details>}
        {cleaning?.status === 'OPEN' && <button disabled={busyId === table.id} onClick={() => void run(table.id, async () => { await api.claimCleaning(token, cleaning.id); })}>Nhận vệ sinh{cleaning.priority === 'HIGH' ? ' · ưu tiên cao' : ''}</button>}
        {cleaning?.status === 'CLAIMED' && <button disabled={busyId === table.id} onClick={() => void run(table.id, async () => { await api.completeCleaning(token, cleaning.id); })}>Xác nhận đã sạch</button>}
      </article>;
    })}</div>
    {board?.tables.length === 0 && <p>Chưa có bàn trong chi nhánh này.</p>}
    {draft && <aside className="floor-draft" aria-live="polite">
      <strong>{board?.tables.find((table) => table.id === board.sessions.find((session) => session.id === draft.serviceSessionId)?.tableId)?.label ?? 'Bàn'} · Lượt {draft.roundNumber} · {draft.status === 'DRAFT' ? 'Chưa gửi' : 'Đã gửi'}</strong>
      <p>{draft.lines.map((line) => `${line.quantity}× ${line.itemName}${draftSoldOut && soldOut.has(line.menuItemId) ? ' (tạm hết)' : ''}`).join(' · ')}</p>
      {draft.status === 'DRAFT' && (draftSoldOut
        ? <button disabled={Boolean(busyId) || stale} onClick={() => void removeUnavailableLines()}>Bỏ món tạm hết khỏi lượt chưa gửi</button>
        : <>
          <label className="floor-party">Cách phục vụ<select disabled={Boolean(busyId) || stale} value={draft.coursePolicy} onChange={(event) => changeCoursePolicy(event.target.value)}>
            <option value="AS_READY">Ra món khi sẵn sàng</option><option value="SERVE_TOGETHER">Ra cùng lúc</option>
          </select></label>
          <button disabled={Boolean(busyId) || stale || menuUnavailable} onClick={() => void run(draft.id, async () => { setDraft(await api.sendOrder(token, draft.id)); })}>Gửi bếp và bar</button>
        </>)}
    </aside>}

  </section>;
}
