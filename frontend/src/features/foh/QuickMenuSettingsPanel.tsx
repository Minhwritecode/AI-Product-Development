import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiRequestError, type QuickMenuConfiguration, type QuickMenuSettings } from '../../lib/api';
import { api } from '../../lib/client';
import './quick-menu-settings.css';

type Item = QuickMenuConfiguration['items'][number];

function visibility(item: Item) {
  if (!item.settings?.enabled) return 'Đang ẩn';

  if (!item.published) return 'Món chưa mở bán';

  if (item.soldOut) return 'Tạm hết ở chi nhánh';

  return 'Đang hiện trên QR';
}

function QuickMenuEditor({ item, onSave, reload }: { item: Item; onSave: (settings: QuickMenuSettings, key: string) => Promise<void>; reload: () => void }) {
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null);
  const settings = item.settings;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (saving || conflict) return;

    const fields = new FormData(event.currentTarget);

    const input = {
      nameVi: String(fields.get('nameVi') ?? '').trim(), nameEn: String(fields.get('nameEn') ?? '').trim(),
      prepMinMinutes: Number(fields.get('prepMin')), prepMaxMinutes: Number(fields.get('prepMax')),
      enabled: fields.has('enabled'), version: settings?.version ?? 0
    };

    if (!input.nameVi || !input.nameEn || input.prepMinMinutes > input.prepMaxMinutes) {
      setError('Điền tên món bằng hai ngôn ngữ và kiểm tra khoảng thời gian chuẩn bị.');

      return;
    }

    const fingerprint = JSON.stringify(input);

    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, key: crypto.randomUUID() };
    setError('');
    setSaving(true);

    try {
      await onSave(input, attempt.current.key);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Chưa lưu được menu nhanh.');
      setConflict(caught instanceof ApiRequestError && caught.status === 409);
    } finally {
      setSaving(false);
    }
  }

  return <form className="quick-settings-form" aria-label="Cấu hình món nhanh" onSubmit={(event) => void submit(event)}>
    <div className="quick-settings-fields">
      <label>Tên hiển thị tiếng Việt<input name="nameVi" defaultValue={settings?.nameVi ?? item.catalogName} maxLength={120} required /></label>
      <label>Tên hiển thị tiếng Anh<input name="nameEn" defaultValue={settings?.nameEn ?? ''} maxLength={120} required /></label>
      <label>Chuẩn bị ít nhất (phút)<input type="number" name="prepMin" min="1" max="180" step="1" defaultValue={settings?.prepMinMinutes} required /></label>
      <label>Chuẩn bị tối đa (phút)<input type="number" name="prepMax" min="1" max="180" step="1" defaultValue={settings?.prepMaxMinutes} required /></label>
    </div>
    <label className="quick-settings-visibility"><input type="checkbox" name="enabled" defaultChecked={settings?.enabled ?? true} />Hiện món trên QR khi còn bán</label>
    {error && <p role="alert" className="form-error">{error}</p>}
    {conflict ? <button className="button button-secondary" type="button" onClick={reload}>Tải lại cấu hình</button> :
      <button className="button button-primary" disabled={saving}>{saving ? 'Đang lưu…' : 'Lưu menu nhanh'}</button>}
  </form>;
}

export function QuickMenuSettingsPanel({ token, branchId }: { token: string; branchId: string }) {
  const [configuration, setConfiguration] = useState<QuickMenuConfiguration>();
  const [selection, select] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const generation = useRef(0);

  const load = useCallback(async () => {
    const sequence = ++generation.current;

    setError('');

    try {
      const data = await api.quickMenuConfiguration(token, branchId);

      if (generation.current === sequence) setConfiguration(data);
    } catch (caught) {
      if (generation.current === sequence) setError(caught instanceof Error ? caught.message : 'Chưa tải được thực đơn chi nhánh.');
    }
  }, [branchId, token]);

  useEffect(() => {
    void load();

    return () => { generation.current += 1; };
  }, [load]);

  const chosen = configuration?.items.find((item) => item.menuItemId === selection);
  const configured = configuration?.items.filter((item) => item.settings !== null) ?? [];

  async function save(item: Item, input: QuickMenuSettings, key: string) {
    const settings = await api.saveQuickMenuSettings(token, branchId, item.menuItemId, input, key);

    setConfiguration((previous) => previous && { ...previous, items: previous.items.map((row) =>
      row.menuItemId === item.menuItemId ? { ...row, settings } : row) });
    setNotice(`Đã lưu menu nhanh cho ${settings.nameVi}.`);
  }

  return <section className="operations-view quick-settings" aria-labelledby="quick-settings-title">
    <header className="workspace-heading"><div><h1 id="quick-settings-title">Menu nhanh</h1>
      <p>Chọn món và nhập khoảng thời gian chuẩn bị sau khi khách gọi món.</p></div></header>
    {!configuration && !error && <p role="status">Đang tải thực đơn…</p>}
    {error && <div role="alert"><p>{error}</p><button className="button button-secondary" onClick={() => void load()}>Thử lại</button></div>}
    {notice && <p role="status">{notice}</p>}
    {configuration && !error && <div className="quick-settings-layout">
      <section className="panel data-panel" aria-labelledby="quick-settings-edit">
        <h2 id="quick-settings-edit">Cấu hình cho chi nhánh</h2>
        {configuration.items.length === 0 ? <p>Hãy mở bán một món trong danh mục trước khi cấu hình.</p> : <label>Món trong thực đơn
          <select value={selection} onChange={(event) => { select(event.target.value); setNotice(''); }}>
            <option value="">Chọn món</option>
            {configuration.items.map((item) => <option key={item.menuItemId} value={item.menuItemId}>{item.catalogName}</option>)}
          </select></label>}
        {chosen && <QuickMenuEditor key={`${chosen.menuItemId}:${chosen.settings?.version ?? 0}`} item={chosen}
          onSave={(input, key) => save(chosen, input, key)} reload={() => void load()} />}
      </section>
      <section className="panel data-panel" aria-labelledby="quick-settings-configured">
        <h2 id="quick-settings-configured">Món đã cấu hình</h2>
        {!configured.length && <p>Chưa cấu hình món nhanh cho chi nhánh.</p>}
        <ul className="quick-settings-list">{configured.map((item) => <li key={item.menuItemId}>
          <button className="quick-settings-item" type="button" aria-pressed={selection === item.menuItemId} onClick={() => { select(item.menuItemId); setNotice(''); }}>
            <strong>{item.settings?.nameVi}</strong><span>{item.settings?.prepMinMinutes}–{item.settings?.prepMaxMinutes} phút · {visibility(item)}</span>
          </button>
        </li>)}</ul>
      </section>
    </div>}
  </section>;
}
