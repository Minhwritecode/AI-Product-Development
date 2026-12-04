import { useCallback, useEffect, useRef, useState } from 'react';
import type { FrontDoorStatus, GuestQuickMenu, GuestQuickMenuItem } from '../../lib/api';
import './quick-menu-preview.css';

type Language = 'vi' | 'en';

export function minuteRange(min: number, max: number, language: Language) {
  return `${min === max ? min : `${min}–${max}`} ${language === 'vi' ? 'phút' : 'min'}`;
}

function MenuItems({ items, language }: { items: GuestQuickMenuItem[]; language: Language }) {
  const isVi = language === 'vi';

  return <ul className="quick-guest-items">
    {items.map((item) => <li key={item.menuItemId}>
      <div><strong>{isVi ? item.nameVi : item.nameEn}</strong>
        <span>{isVi ? 'Chuẩn bị' : 'Prep'} {minuteRange(item.prepMinMinutes, item.prepMaxMinutes, language)}</span>
      </div>
      <span>{new Intl.NumberFormat(isVi ? 'vi-VN' : 'en-US', { style: 'currency', currency: item.currency }).format(Number(item.price))}</span>
    </li>)}
  </ul>;
}

export function QuickMenuPreview({ branchId, getMenu, language, budget, wait, canSuggest }: {
  branchId: string; getMenu: (branchId: string) => Promise<GuestQuickMenu>; language: Language;
  budget: number; wait: FrontDoorStatus['estimatedWait'] | null; canSuggest: boolean;
}) {
  const [menu, setMenu] = useState<GuestQuickMenu>();
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const request = useRef(0);
  const isVi = language === 'vi';

  const load = useCallback(async () => {
    const sequence = ++request.current;

    setLoading(true);

    try {
      const data = await getMenu(branchId);

      if (request.current !== sequence) return;
      setMenu(data);
      setFailed(false);
    } catch {
      if (request.current === sequence) setFailed(true);
    } finally {
      if (request.current === sequence) setLoading(false);
    }
  }, [branchId, getMenu]);

  useEffect(() => {
    void load();
    const interval = window.setInterval(() => { if (!document.hidden) void load(); }, 15000);

    return () => { request.current += 1; window.clearInterval(interval); };
  }, [load]);

  const items = menu?.items ?? [];
  const fitting = wait && canSuggest && !failed ? items.filter((item) => wait.max + item.prepMaxMinutes <= budget) : [];
  const remaining = fitting.length && wait ? items.filter((item) => wait.max + item.prepMaxMinutes > budget) : [];

  return <section className="quick-guest-menu" aria-labelledby="quick-guest-title" lang={language}>
    <h2 id="quick-guest-title">{isVi ? `Tôi có ${budget} phút` : `I have ${budget} minutes`}</h2>
    <p>{isVi ? 'Chờ bàn' : 'Table wait'} · <strong>{wait ? minuteRange(wait.min, wait.max, language) : isVi ? 'Chưa có ước tính' : 'Estimate unavailable'}</strong></p>
    {!menu && loading && !failed && <p role="status">{isVi ? 'Đang tải món nhanh…' : 'Loading quick dishes…'}</p>}
    {failed && <div className="quick-guest-retry">
      <p role="status">{isVi ? 'Chưa cập nhật được menu nhanh. Hãy hỏi nhân viên về món còn bán.' : 'The quick menu could not be updated. Ask staff which dishes are available.'}</p>
      <button type="button" className="guest-text-button" onClick={() => void load()} disabled={loading}>{isVi ? 'Tải lại menu' : 'Retry menu'}</button>
    </div>}
    {menu && !items.length && !failed && <p>{isVi ? 'Hiện chưa có món nhanh. Vui lòng hỏi nhân viên.' : 'No quick dishes are listed right now. Please ask the staff.'}</p>}
    {items.length > 0 && <>
      <div aria-live="polite">
        <h3>{fitting.length ? (isVi ? 'Món có thể kịp' : 'Dishes that may fit') : (isVi ? 'Món nhanh của chi nhánh' : 'Quick dishes at this location')}</h3>
        {wait && canSuggest && !failed && !fitting.length && <p>{isVi ? 'Chờ bàn và chuẩn bị món có thể lâu hơn quỹ thời gian đã chọn.' : 'Waiting for a table and preparing your dishes may take longer than your budget.'}</p>}
      </div>
      <MenuItems items={fitting.length ? fitting : items} language={language} />
      {remaining.length > 0 && <details><summary>{isVi ? 'Món khác có thể lâu hơn' : 'Other dishes may take longer'} ({remaining.length})</summary>
        <MenuItems items={remaining} language={language} />
      </details>}
      <p>{isVi ? 'Thời gian chuẩn bị tính từ lúc gọi món. Ước tính chưa gồm thời gian dùng bữa và thanh toán.'
        : 'Prep time starts after ordering. Estimates exclude time to eat and pay.'}</p>
    </>}
  </section>;
}
