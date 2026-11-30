import { useEffect, useState } from 'react';
import type { createApiClient, GuestRoundStatus, GuestServiceStatus } from '../../lib/api';

const copy = {
  vi: {
    title: 'Trạng thái phục vụ', refresh: 'Làm mới', loading: 'Đang tải trạng thái…', round: 'Lượt',
    empty: 'Nhân viên chưa gửi lượt gọi món nào.', updated: 'Cập nhật lúc',
    error: 'Chưa cập nhật được. Thử làm mới hoặc hỏi nhân viên.',
    unavailable: 'Mã này không mở được trạng thái. Hãy hỏi nhân viên để được hỗ trợ.',
    statuses: { PREPARING: 'Đang chuẩn bị', READY: 'Sẵn sàng phục vụ', SERVED: 'Đã phục vụ', NEEDS_ASSISTANCE: 'Vui lòng hỏi nhân viên' }
  },
  en: {
    title: 'Service status', refresh: 'Refresh', loading: 'Loading status…', round: 'Round',
    empty: 'Your server has not sent an order yet.', updated: 'Updated at',
    error: 'Could not refresh. Try again or ask your server.',
    unavailable: 'This code cannot open service status. Please ask your server.',
    statuses: { PREPARING: 'Being prepared', READY: 'Ready for service', SERVED: 'Served', NEEDS_ASSISTANCE: 'Please ask your server' }
  }
} satisfies Record<'vi' | 'en', { statuses: Record<GuestRoundStatus, string>; [key: string]: string | Record<GuestRoundStatus, string> }>;

export function GuestTableStatus({ api, token }: { api: ReturnType<typeof createApiClient>; token: string }) {
  const [language, setLanguage] = useState<'vi' | 'en'>('vi');
  const [value, setValue] = useState<GuestServiceStatus | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'stale' | 'invalid'>('loading');
  const [refresh, setRefresh] = useState(0);
  const text = copy[language];

  useEffect(() => {
    let current = true;
    let pending = false;

    async function load() {
      if (pending || document.visibilityState === 'hidden') return;
      pending = true;

      try {
        const data = await api.guestServiceStatus(token);

        if (current) { setValue(data); setState('ready'); }
      } catch (error) {
        if (current) {
          if (error instanceof Error && error.name === 'GuestQrUnavailable') {
            setValue(null);
            setState('invalid');
          } else {
            setState('stale');
          }
        }
      } finally {
        pending = false;
      }
    }

    void load();
    const timer = window.setInterval(() => void load(), 15000);

    return () => { current = false; window.clearInterval(timer); };
  }, [api, token, refresh]);

  return <section className="guest-service-status" aria-labelledby="guest-service-title" lang={language}>
    <header><h2 id="guest-service-title">{text.title}</h2>
      <button className="button button-secondary" type="button" onClick={() => setLanguage(language === 'vi' ? 'en' : 'vi')}>
        {language === 'vi' ? 'English' : 'Tiếng Việt'}
      </button>
    </header>
    <div aria-live="polite">
      {state === 'loading' && <p>{text.loading}</p>}
      {state === 'invalid' && <p>{text.unavailable}</p>}
      {state === 'stale' && <p>{text.error}</p>}
      {value && <>
        {value.rounds.length ? <ul>{value.rounds.map((round) => <li key={round.number}>
          <span>{text.round} {round.number}</span><strong>{text.statuses[round.status]}</strong>
        </li>)}</ul> : state === 'ready' && <p>{text.empty}</p>}
        <p className="guest-service-time">{text.updated} <time dateTime={value.asOf}>{new Date(value.asOf).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })}</time></p>
      </>}
    </div>
    {(state === 'stale' || state === 'ready') && <button className="button button-secondary" type="button" onClick={() => setRefresh((count) => count + 1)}>{text.refresh}</button>}
  </section>;
}
