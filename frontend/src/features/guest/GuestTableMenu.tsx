import { useEffect, useMemo, useRef, useState } from 'react';
import { GuestTableStatus } from './GuestTableStatus';
import { ApiRequestError, type createApiClient, type GuestTableMenu } from '../../lib/api';
import { api as guestApi } from '../../lib/client';
import { observeLiveRefresh } from '../../lib/live-refresh';
import { GuestFooter, GuestHeader, type GuestLanguage } from './GuestChrome';
import { formatMenuPrice } from './menu-price';

type Props = { api: ReturnType<typeof createApiClient>; token: string };

const copy = {
  vi: {
    table: 'Bàn', title: 'Gọi thêm món', loading: 'Đang tải menu…', refresh: 'Thử tải lại menu', soldOut: 'Tạm hết',
    intro: 'Nhân viên sẽ kiểm tra và xác nhận yêu cầu.',
    confirm: 'Tôi đang ở đúng bàn', quantity: 'Số lượng', note: 'Ghi chú / dị ứng', allergens: 'Dị ứng',
    kitchen: 'Bếp', bar: 'Quầy bar', sending: 'Đang gửi…', send: 'Gửi yêu cầu',
    received: 'Yêu cầu đã gửi đến nhân viên. Nhân viên sẽ xác nhận trước khi tạo lượt gọi món.',
    menuError: 'Chưa cập nhật được tình trạng món. Vui lòng thử lại hoặc báo nhân viên.',
    invalid: 'Mã QR không hợp lệ hoặc phiên phục vụ đã kết thúc. Vui lòng quét lại mã tại bàn hoặc liên hệ nhân viên để được hỗ trợ.',
    changed: 'Món hoặc phiên phục vụ vừa thay đổi. Vui lòng xem lại menu hoặc hỏi nhân viên.',
    submitError: 'Chưa gửi được yêu cầu. Vui lòng thử lại hoặc báo nhân viên.',
    empty: 'Hiện chưa có món để gọi thêm. Vui lòng hỏi nhân viên.',
    help: 'Cần hỗ trợ khác hoặc không muốn dùng QR? Vui lòng báo trực tiếp với nhân viên phục vụ.'
  },
  en: {
    table: 'Table', title: 'Order additional items', loading: 'Loading menu…', refresh: 'Retry menu', soldOut: 'Sold out',
    intro: 'Your server will review and confirm your request.',
    confirm: 'I am seated at table', quantity: 'Quantity', note: 'Notes or allergies', allergens: 'Allergens',
    kitchen: 'Kitchen', bar: 'Bar', sending: 'Sending…', send: 'Send request',
    received: 'Request sent. Your server will confirm it before placing an order.',
    menuError: 'Could not refresh the menu. Try again or ask your server.',
    invalid: 'This code is invalid or your table session has ended. Scan the table code again or ask your server for help.',
    changed: 'The menu or table session has changed. Check the menu or ask your server.',
    submitError: 'Could not send the request. Try again or ask your server.',
    empty: 'No items are currently available to order. Please ask your server.',
    help: 'Need help or prefer to order in person? Please ask your server.'
  }
};

export function GuestTableMenu({ token, api = guestApi }: { token: string; api?: Props['api'] }) {
  return <GuestTableMenuSession key={token} token={token} api={api} />;
}

function GuestTableMenuSession({ api, token }: Props) {
  const [language, setLanguage] = useState<GuestLanguage>('vi');
  const [menu, setMenu] = useState<GuestTableMenu | null>(null);
  const [selected, setSelected] = useState<Record<string, { quantity: number; note: string }>>({});
  const [confirmed, setConfirmed] = useState(false);
  const [loading, setLoading] = useState(Boolean(token));
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState(false);
  const [error, setError] = useState<'changed' | 'submitError' | null>(null);
  const [menuError, setMenuError] = useState<'invalid' | 'menuError' | null>(token ? null : 'invalid');
  const [refresh, setRefresh] = useState(0);
  const submitReplay = useRef<{ fingerprint: string; key: string } | null>(null);
  const text = copy[language];

  useEffect(() => {
    if (!token) return;

    let active = true;
    let inFlight = false;
    let expired = false;

    async function loadMenu() {
      if (inFlight || expired) return;
      inFlight = true;

      try {
        const next = await api.guestTableMenu(token);

        if (!active) return;
        setMenu(next);
        setMenuError(null);
        setSelected((current) => {
          const available = new Set(next.items.filter((item) => item.available).map((item) => item.id));
          const nextSelected = Object.entries(current).filter(([id]) => available.has(id));

          return Object.keys(current).length === nextSelected.length ? current : Object.fromEntries(nextSelected);
        });
      } catch (caught) {
        if (active) {
          const invalid = caught instanceof ApiRequestError && caught.status === 401;

          if (invalid) {
            expired = true;
            setMenu(null);
          }

          setMenuError(invalid ? 'invalid' : 'menuError');
        }
      } finally {
        inFlight = false;

        if (active) setLoading(false);
      }
    }

    void loadMenu();
    const stop = observeLiveRefresh(loadMenu, 10000);

    return () => {
      active = false;
      stop();
    };
  }, [api, token, refresh]);

  const items = useMemo(() => menu?.items.filter((item) => item.available && selected[item.id]) ?? [], [menu, selected]);

  async function submit() {
    if (!confirmed || !items.length || menuError) return;
    const lines = items.map((item) => ({ menuItemId: item.id, quantity: selected[item.id].quantity, guestNote: selected[item.id].note || undefined }));
    const fingerprint = JSON.stringify([token, lines]);

    if (submitReplay.current?.fingerprint !== fingerprint) submitReplay.current = { fingerprint, key: crypto.randomUUID() };
    const key = submitReplay.current.key;
    setSubmitting(true);
    setError(null);
    setNotice(false);

    try {
      await api.submitGuestTableRequest(token, lines, key);
      setNotice(true);
      setSelected({});
      submitReplay.current = null;
    } catch (caught) {
      setError(caught instanceof ApiRequestError && caught.status === 409 ? 'changed' : 'submitError');
      setRefresh((value) => value + 1);
    } finally {
      setSubmitting(false);
    }
  }

  function toggleItem(itemId: string, checked: boolean) {
    setSelected((current) => {
      if (checked) return { ...current, [itemId]: { quantity: 1, note: '' } };

      return Object.fromEntries(Object.entries(current).filter(([id]) => id !== itemId));
    });
  }

  return <main className="guest-page" lang={language}><section className="guest-card guest-menu-card" aria-labelledby="table-menu-title">
    <GuestHeader language={language} onLanguage={setLanguage} />
    {loading ? <p className="guest-loading" id="table-menu-title" role="status">{text.loading}</p> : menuError && !menu ? <div className="guest-error-box">
      <h1 id="table-menu-title">{text.title}</h1><p className="guest-error" role="alert">{text[menuError]}</p>
      {menuError !== 'invalid' && <button className="button button-primary" onClick={() => setRefresh((value) => value + 1)}>{text.refresh}</button>}
    </div> : menu && <>
      <h1 id="table-menu-title">{text.table} {menu.tableLabel}</h1>
      <GuestTableStatus api={api} token={token} language={language} />
      <h2>{text.title}</h2>
      <p className="guest-copy">{text.intro}</p>
      {menuError && <div role="status"><p className="guest-error">{text[menuError]}</p><button className="button button-secondary" onClick={() => setRefresh((value) => value + 1)}>{text.refresh}</button></div>}
      <label className="guest-checkbox"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />{text.confirm} {menu.tableLabel}</label>
      {!menu.items.some((item) => item.available) && <p role="status">{text.empty}</p>}
      <div className="table-menu-list">{menu.items.map((item) => <article key={item.id} className="table-menu-item">
        <label><input type="checkbox" disabled={!item.available} checked={item.available && Boolean(selected[item.id])} onChange={(event) => toggleItem(item.id, event.target.checked)} />
          <span><strong>{item.name}</strong><small>{item.description || (item.stationCode === 'KITCHEN' ? text.kitchen : text.bar)}{item.allergenCodes.length ? ` · ${text.allergens}: ${item.allergenCodes.join(', ')}` : ''}</small></span>
          <b>{item.available ? formatMenuPrice(item.price, item.currency, language) : text.soldOut}</b>
        </label>
        {item.available && selected[item.id] && <div className="table-menu-controls">
          <label>{text.quantity}<input type="number" min="1" max="20" value={selected[item.id].quantity} onChange={(event) => setSelected((current) => ({ ...current, [item.id]: { ...current[item.id], quantity: Math.max(1, Number(event.target.value)) } }))} /></label>
          <label>{text.note}<input value={selected[item.id].note} maxLength={200} onChange={(event) => setSelected((current) => ({ ...current, [item.id]: { ...current[item.id], note: event.target.value } }))} /></label>
        </div>}
      </article>)}</div>
      {error && <p className="guest-error" role="alert">{text[error]}</p>}{notice && <p className="guest-note" role="status">{text.received}</p>}
      <button className="guest-primary" disabled={!confirmed || !items.length || submitting || Boolean(menuError)} onClick={() => void submit()}>{submitting ? text.sending : `${text.send} (${items.length})`}</button>
    </>}
    <GuestFooter>{text.help}</GuestFooter>
  </section></main>;
}
