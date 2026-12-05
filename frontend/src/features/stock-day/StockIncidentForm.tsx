import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/client';
import { incidentLabels, type IncidentCategory } from './types';
import './stock-day.css';

type Options = Awaited<ReturnType<typeof api.stockDayIncidentForm>>;

export function StockIncidentForm({ token, branchId }: { token: string; branchId: string }) {
  const [options, setOptions] = useState<Options>();
  const [ingredientId, selectIngredient] = useState('');
  const [category, setCategory] = useState<IncidentCategory>('SPILL_BREAKAGE');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const generation = useRef(0);
  const attempt = useRef<{ input: string; key: string } | undefined>(undefined);

  const load = useCallback(async () => {
    const request = ++generation.current;

    setError('');

    try {
      const result = await api.stockDayIncidentForm(token, branchId);

      if (request === generation.current) setOptions(result);
    } catch (caught) {
      if (request === generation.current) setError(caught instanceof Error ? caught.message : 'Không tải được danh sách nguyên liệu.');
    }
  }, [branchId, token]);

  useEffect(() => {
    void load();

    return () => { generation.current += 1; };
  }, [load]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!options || pending || options.locked || !ingredientId) return;

    const form = event.currentTarget;
    const fields = new FormData(form);
    const note = String(fields.get('note') ?? '').trim();
    const quantity = String(fields.get('quantity') ?? '');

    const command = { action: 'report-incident' as const, ingredientId, category, date: options.date, note,
      quantity: category === 'RUSH' || !quantity ? undefined : Number(quantity) };

    const input = JSON.stringify(command);

    if (attempt.current?.input !== input) attempt.current = { input, key: crypto.randomUUID() };
    setPending(true);
    setError('');
    setMessage('');

    try {
      await api.commandStockDay(token, branchId, command, attempt.current.key);
      attempt.current = undefined;
      form.reset();
      selectIngredient('');
      setMessage('Đã gửi cảnh báo cho quản lý.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Chưa gửi được cảnh báo. Vui lòng thử lại.');
    } finally {
      setPending(false);
    }
  }

  const selected = options?.ingredients.find((item) => item.ingredientId === ingredientId);

  return <section className="panel data-panel stock-day" aria-labelledby="stock-incident-title">
    <h1 id="stock-incident-title">Báo sự cố kho</h1>
    {!options && !error && <p role="status">Đang tải nguyên liệu…</p>}
    {error && <p role="alert" className="stock-day-alert">{error}</p>}
    {!options && error && <button className="button button-secondary" onClick={() => void load()}>Thử lại</button>}
    {message && <p role="status">{message}</p>}
    {options?.locked && <p>Ngày kiểm kho đã khóa. Hãy báo trực tiếp cho quản lý.</p>}
    {options && !options.locked && options.ingredients.length === 0 && <p>Chưa có nguyên liệu đang theo dõi trong ngày. Hãy báo trực tiếp cho quản lý.</p>}
    {options && !options.locked && options.ingredients.length > 0 && <form className="stock-day-editor" onSubmit={(event) => void submit(event)}>
      <label>Nguyên liệu<select required value={ingredientId} onChange={(event) => selectIngredient(event.target.value)}>
        <option value="">Chọn nguyên liệu</option>
        {options.ingredients.map((item) => <option key={item.ingredientId} value={item.ingredientId}>{item.name}</option>)}
      </select></label>
      <label>Lý do<select value={category} onChange={(event) => {
        const value = event.target.value;

        if (Object.keys(incidentLabels).includes(value)) {
          // SAFETY: The checked value is a key of incidentLabels.
          setCategory(value as IncidentCategory);
        }
      }}>{Object.entries(incidentLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      {selected && category !== 'RUSH' && <label>Lượng hao hụt ước tính nếu biết · {selected.unit}<input name="quantity" type="number" min="0.000001" max="999999999" step="0.000001" key={ingredientId} /></label>}
      <label>Mô tả điều quan sát được<textarea name="note" minLength={3} maxLength={500} rows={3} required /></label>
      <button className="button button-primary" disabled={pending}>{pending ? 'Đang gửi…' : 'Gửi cảnh báo'}</button>
    </form>}
  </section>;
}
