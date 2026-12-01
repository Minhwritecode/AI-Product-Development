import { DevicePushSettings } from './mobile/DevicePushSettings';
import { InsightsPanel } from './features/insights/InsightsPanel';
import { BillingPanel } from './features/billing/BillingPanel';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import { LuminexLogo } from './components/LuminexLogo';
import { BohDashboardPanel } from './features/boh/BohDashboardPanel';
import { BohInventoryPanel } from './features/boh/BohInventoryPanel';
import { MasterDataPanel } from './features/boh/MasterDataPanel';
import { StaffOperationsPanel } from './features/boh/StaffOperationsPanel';
import { FloorPanel } from './features/foh/FloorPanel';
import { ServingPanel } from './features/foh/ServingPanel';
import { FohQueuePanel } from './features/foh/FohQueuePanel';
import { GuestFrontDoor } from './features/guest/GuestFrontDoor';
import { GuestTableMenu } from './features/guest/GuestTableMenu';
import { StationKdsPanel } from './features/kds/StationKdsPanel';
import { ApiRequestError, type Area, type Branch, type RestaurantTable, type SessionUser, type SetupOverview } from './lib/api';

import { api } from './lib/client';

const sessionStorageKey = 'luminex.session';

const navigation = [
  { label: 'Phục vụ', items: [
    { id: 'foh', label: 'Đặt bàn và hàng chờ', icon: 'layers' },
    { id: 'floor', label: 'Bàn và vệ sinh', icon: 'grid' },
    { id: 'kds', label: 'Bếp và quầy bar', icon: 'box' },
    { id: 'serving', label: 'Phục vụ món', icon: 'check' },
    { id: 'billing', label: 'Thu ngân', icon: 'box' }
  ] },
  { label: 'Kho và dữ liệu', items: [
    { id: 'boh', label: 'Kho và mua hàng', icon: 'box' },
    { id: 'master', label: 'Danh mục và thực đơn', icon: 'layers' },
    { id: 'dashboard', label: 'Báo cáo kho', icon: 'chart' },
    { id: 'insights', label: 'Báo cáo vận hành', icon: 'chart' }
  ] },
  { label: 'Quản trị', items: [
    { id: 'setup', label: 'Cấu hình chi nhánh', icon: 'grid' },
    { id: 'people', label: 'Nhân sự và ca làm', icon: 'layers' }
  ] }
] as const;

type View = typeof navigation[number]['items'][number]['id'];

function Icon({ name }: { name: 'grid' | 'layers' | 'box' | 'chart' | 'plus' | 'logout' | 'arrow' | 'check' | 'alert' }) {
  const paths = {
    grid: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
    layers: <><path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="m3 12 9 5 9-5M3 16l9 5 9-5" /></>,
    box: <><path d="m4 7 8-4 8 4v10l-8 4-8-4V7Z" /><path d="m4 7 8 4 8-4M12 11v10" /></>,
    chart: <><path d="M4 19V5M4 19h17" /><path d="m7 15 4-4 3 2 5-7" /></>,
    plus: <><path d="M12 5v14M5 12h14" /></>,
    logout: <><path d="M10 17l5-5-5-5M15 12H3" /><path d="M14 5h4a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-4" /></>,
    arrow: <><path d="M5 12h14M13 6l6 6-6 6" /></>,
    check: <path d="m5 12 4 4L19 6" />,
    alert: <><path d="M12 3 2.5 20h19L12 3Z" /><path d="M12 9v5M12 17h.01" /></>
  };

  return <svg viewBox="0 0 24 24" aria-hidden="true" className="icon" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}

function Login({ onLogin }: { onLogin: (token: string, overview: SetupOverview, user: SessionUser) => void }) {
  const [email, setEmail] = useState(import.meta.env.DEV ? 'admin@luminex.local' : ''); const [password, setPassword] = useState(import.meta.env.DEV ? 'luminex-demo' : ''); const [error, setError] = useState(''); const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent) { event.preventDefault(); setLoading(true); setError('');

 try { const session = await api.login(email, password); const overview = await api.overview(session.token); localStorage.setItem(sessionStorageKey, JSON.stringify(session)); onLogin(session.token, overview, session.user); } catch (caught) { setError(caught instanceof Error ? caught.message : 'Không thể đăng nhập.'); } finally { setLoading(false); } }

  return <main className="auth-page"><section className="auth-card" aria-labelledby="login-title"><div className="brand-mark"><LuminexLogo size={42} variant="horizontal" /></div><h1 id="login-title">Đăng nhập</h1><form onSubmit={submit} className="login-form"><label>Email vận hành<input value={email} onChange={(event) => setEmail(event.target.value)} type="email" autoComplete="username" required /></label><label>Mật khẩu<input value={password} onChange={(event) => setPassword(event.target.value)} type="password" autoComplete="current-password" required /></label>{error && <p className="form-error" role="alert"><Icon name="alert" />{error}</p>}<button className="button button-primary button-wide" disabled={loading}>{loading ? 'Đang xác thực…' : 'Đăng nhập'} <Icon name="arrow" /></button></form>{import.meta.env.DEV && <p className="demo-hint">Tài khoản thử nghiệm · admin@luminex.local / luminex-demo</p>}</section></main>;
}

function TableChip({ table }: { table: RestaurantTable }) { return <span className={`table-chip table-${table.status.toLowerCase()}`} title={`${table.label} · ${table.capacity} chỗ`}><span>{table.label}</span><small>{table.capacity}p</small></span>; }

function AreaCard({ area, onAddTable }: { area: Area; onAddTable: (area: Area) => void }) { const ready = area.tables.filter((table) => table.status === 'READY').length;

 return <article className="area-card"><div className="area-heading"><div><h3>{area.name}</h3></div><button className="icon-button" onClick={() => onAddTable(area)} aria-label={`Thêm bàn vào ${area.name}`}><Icon name="plus" /></button></div><div className="area-meta"><span><i className="status-dot status-ready" />{ready}/{area.tables.length} bàn sẵn sàng</span><span>{area.tables.reduce((total, table) => total + table.capacity, 0)} chỗ</span></div><div className="table-list">{area.tables.map((table) => <TableChip key={table.id} table={table} />)}{area.tables.length === 0 && <span className="empty-inline">Chưa có bàn · thêm bàn đầu tiên</span>}</div></article>; }

function Sidebar({ view, onView, onLogout, allowed }: {
  view: View; onView: (view: View) => void; onLogout: () => void; allowed: View[];
}) {
  return <aside className="sidebar">
    <div className="sidebar-top"><LuminexLogo size={32} variant="lockup" className="brand-lockup" />
      <button className="button button-secondary sidebar-sign-out" onClick={onLogout}><Icon name="logout" />Đăng xuất</button>
    </div>
    <nav className="side-nav" aria-label="Điều hướng chính">
      {navigation.map((group) => {
        const items = group.items.filter((item) => allowed.includes(item.id));

        if (!items.length) return null;

        return <div className="nav-group" key={group.label}>
          <p>{group.label}</p>
          {items.map((item) => <button key={item.id} className={`nav-item ${view === item.id ? 'active' : ''}`}
            aria-current={view === item.id ? 'page' : undefined} onClick={() => onView(item.id)}>
            <Icon name={item.icon} />{item.label}
          </button>)}
        </div>;
      })}
    </nav>
  </aside>;
}

function allowedViews(user: SessionUser): View[] {
  if (user.roles.some((role) => ['OWNER', 'ADMIN', 'MANAGER'].includes(role))) {
    return ['floor', 'foh', 'kds', 'serving', 'billing', 'boh', 'master', 'dashboard', 'insights', 'setup', 'people'];
  }

  const views: View[] = [];

  if (user.roles.includes('CASHIER')) views.push('billing');

  if (user.roles.includes('HOST')) views.push('foh', 'floor');

  if (user.roles.includes('SERVER')) views.push('serving', 'floor');

  if (user.roles.some((role) => role === 'KITCHEN' || role === 'BAR')) views.push('kds');

  return [...new Set(views)];
}

function SetupModal({ modal, onClose, onCreateArea, onCreateTable }: { modal: { type: 'area' | 'table'; area?: Area }; onClose: () => void; onCreateArea: (name: string) => Promise<void>; onCreateTable: (area: Area, label: string, capacity: number) => Promise<void> }) {
  const [name, setName] = useState(''); const [capacity, setCapacity] = useState(2); const [submitting, setSubmitting] = useState(false); const [error, setError] = useState(''); const isArea = modal.type === 'area';

  async function submit(event: FormEvent) { event.preventDefault(); setSubmitting(true); setError('');

 try { if (isArea) await onCreateArea(name); else if (modal.area) await onCreateTable(modal.area, name, capacity); } catch (caught) { setError(caught instanceof Error ? caught.message : 'Không thể lưu cấu hình.'); } finally { setSubmitting(false); } }

  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><button className="modal-close" onClick={onClose} aria-label="Đóng">×</button><h2 id="modal-title">{isArea ? 'Thêm khu vực mới' : `Thêm bàn vào ${modal.area?.name}`}</h2><p>{isArea ? 'Ví dụ: Main floor, Rooftop hoặc Private room.' : 'Gán bàn vào floor area để FOH quản lý readiness.'}</p><form onSubmit={submit}>{isArea ? <label>Tên khu vực<input autoFocus value={name} onChange={(event) => setName(event.target.value)} required minLength={2} placeholder="Main floor" /></label> : <><label>Nhãn bàn<input autoFocus value={name} onChange={(event) => setName(event.target.value)} required placeholder="T04" /></label><label>Sức chứa<input type="number" min="1" max="30" value={capacity} onChange={(event) => setCapacity(Number(event.target.value))} required /></label></>}{error && <p className="form-error" role="alert"><Icon name="alert" />{error}</p>}<div className="modal-actions"><button type="button" className="button button-secondary" onClick={onClose}>Hủy</button><button className="button button-primary" disabled={submitting}>{submitting ? 'Đang lưu…' : 'Lưu cấu hình'}<Icon name="arrow" /></button></div></form></section></div>; }

function App() {
  const [restoreRetry, setRestoreRetry] = useState(0);
  const [restoreFailed, setRestoreFailed] = useState(false);
  const [user, setUser] = useState<SessionUser | null>(null);
  const [token, setToken] = useState<string | null>(null); const [overview, setOverview] = useState<SetupOverview | null>(null); const [selectedBranchId, setSelectedBranchId] = useState(''); const [loading, setLoading] = useState(true); const [error, setError] = useState(''); const [notice, setNotice] = useState(''); const [modal, setModal] = useState<{ type: 'area' | 'table'; area?: Area } | null>(null);

 const [view, setView] = useState<View>(() => {
    const requested = new URLSearchParams(window.location.search).get('view');

    return navigation.flatMap((group) => [...group.items]).find((item) => item.id === requested)?.id ?? 'setup';
  });

  useEffect(() => {
    if (window.location.pathname.startsWith('/guest')) return;
    const saved = localStorage.getItem(sessionStorageKey);

    if (!saved) { setLoading(false);

 return; }

    let current = true;
    setLoading(true);
    setRestoreFailed(false);

    try {
      // SAFETY: localStorage is written by this app's login flow and the token is verified by the API.
      const session = JSON.parse(saved) as { token: string };
      Promise.all([api.overview(session.token), api.me(session.token)]).then(([data, currentUser]) => {
        if (!current) return;
        setToken(session.token);
        setUser(currentUser);
        setOverview(data);
        setSelectedBranchId(data.branches[0]?.id ?? '');
      }).catch((caught) => {
        if (!current) return;

        if (caught instanceof ApiRequestError && caught.status === 401) localStorage.removeItem(sessionStorageKey);
        else setRestoreFailed(true);
      }).finally(() => { if (current) setLoading(false); });
    } catch {
      localStorage.removeItem(sessionStorageKey);
      setLoading(false);
    }

    return () => { current = false; };
  }, [restoreRetry]);
  const branch = useMemo<Branch | null>(() => overview?.branches.find((candidate) => candidate.id === selectedBranchId) ?? overview?.branches[0] ?? null, [overview, selectedBranchId]);

  async function refresh(nextToken = token) { if (!nextToken) return; const data = await api.overview(nextToken); setOverview(data); setSelectedBranchId((current) => data.branches.some((item) => item.id === current) ? current : data.branches[0]?.id ?? ''); }

  async function logout() {
    try {
      if (token) await api.logout(token);
    } catch (caught) {
      if (!(caught instanceof ApiRequestError && caught.status === 401)) {
        setError('Chưa thu hồi được phiên. Kết nối mạng rồi thử đăng xuất lại.');

        return;
      }
    }

    localStorage.removeItem(sessionStorageKey);
    setToken(null); setUser(null); setOverview(null);
  }

  async function createArea(name: string) { if (!token || !branch) return; await api.createArea(token, branch.id, { name }); await refresh(); setModal(null); setNotice(`Đã thêm khu vực “${name}”.`); }

  async function createTable(area: Area, label: string, capacity: number) { if (!token) return; await api.createTable(token, area.id, { label, capacity }); await refresh(); setModal(null); setNotice(`Đã thêm bàn ${label} vào ${area.name}.`); }

  if (window.location.pathname.startsWith('/guest/table')) {
    const query = new URLSearchParams(window.location.search);
    const tableToken = query.get('token') ?? sessionStorage.getItem('luminex.table-token') ?? '';

    if (query.has('token')) { sessionStorage.setItem('luminex.table-token', tableToken); window.history.replaceState({}, '', '/guest/table'); }

    return tableToken ? <GuestTableMenu api={api} token={tableToken} /> : <main className="guest-page"><section className="guest-card"><p className="guest-error">Mã QR bàn không hợp lệ.</p></section></main>;
  }

  if (window.location.pathname.startsWith('/guest')) return <GuestFrontDoor api={api} branchId={new URLSearchParams(window.location.search).get('branchId') ?? 'branch_central'} />;

  if (loading) return <div className="loading-screen"><span className="spinner" />Đang mở command center…</div>;

  if (restoreFailed) return <main className="loading-screen">
    <p>Chưa kết nối được để mở phiên. Kiểm tra mạng và thử lại.</p>
    <button className="button button-primary" onClick={() => setRestoreRetry((value) => value + 1)}>Thử lại</button>
  </main>;

  if (!token || !overview || !user) return <Login onLogin={(nextToken, data, currentUser) => {
    setToken(nextToken); setUser(currentUser); setOverview(data); setSelectedBranchId(data.branches[0]?.id ?? '');
  }} />;

  const allowed = allowedViews(user);
  const activeView = allowed.includes(view) ? view : allowed[0];

  if (!branch || !activeView) return <main className="loading-screen">
    <p>{branch ? 'Tài khoản chưa có màn hình vận hành được phân quyền.' : 'Tài khoản chưa được phân quyền tại chi nhánh nào.'}</p>
    <button className="button button-secondary" onClick={() => void logout()}>Đăng xuất</button>
  </main>;

  function selectView(next: View) {
    setView(next);
    setError('');
    setNotice('');
  }

  return <div className="app-shell">
    <a className="skip-link" href="#workspace">Đến nội dung chính</a>
    <Sidebar view={activeView} onView={selectView} onLogout={() => void logout()} allowed={allowed} />
    <main id="workspace" className="main-content">
      <header className="topbar">
        <span className="workspace-name">{overview.restaurant.name}</span>
        <label className="branch-select"><span>Chi nhánh</span><select aria-label="Chi nhánh" value={branch.id} onChange={(event) => {
          setSelectedBranchId(event.target.value); setError(''); setNotice(''); setModal(null);
        }}>{overview.branches.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      </header>
      {notice && <div className="notice" role="status"><Icon name="check" />{notice}<button onClick={() => setNotice('')} aria-label="Đóng thông báo">×</button></div>}
      {error && <div className="notice notice-error" role="alert"><Icon name="alert" />{error}<button onClick={() => setError('')} aria-label="Đóng lỗi">×</button></div>}
      <div key={branch.id}>
        {user.roles.some((role) => role === 'SERVER' || role === 'MANAGER') &&
          <DevicePushSettings api={api} auth={token} branchId={branch.id} />}
        {activeView === 'foh' && <FohQueuePanel api={api} token={token} branchId={branch.id} onError={setError} />}
        {activeView === 'floor' && <FloorPanel api={api} token={token} branchId={branch.id} />}
        {activeView === 'kds' && <StationKdsPanel api={api} token={token} branchId={branch.id} roles={user.roles} />}
        {activeView === 'serving' && <ServingPanel api={api} token={token} branchId={branch.id} />}
        {activeView === 'billing' && <BillingPanel api={api} token={token} branchId={branch.id} managers={user.roles.some((role) => ['OWNER', 'ADMIN', 'MANAGER'].includes(role))} />}
        {activeView === 'insights' && <InsightsPanel api={api} token={token} branchId={branch.id} branches={overview.branches} />}
        {activeView === 'dashboard' && <BohDashboardPanel api={api} token={token} branchIds={[branch.id]} branches={overview.branches} onError={setError} />}
        {activeView === 'people' && <StaffOperationsPanel token={token} branchId={branch.id} onNotice={setNotice} onError={setError} />}
        {activeView === 'master' && <MasterDataPanel token={token} branchId={branch.id} onNotice={setNotice} onError={setError} />}
        {activeView === 'boh' && <BohInventoryPanel api={api} token={token} branchId={branch.id} onNotice={setNotice} onError={setError} />}
        {activeView === 'setup' && <section className="operations-view" aria-labelledby="setup-title">
          <header className="workspace-heading"><div><h1 id="setup-title">Cấu hình chi nhánh</h1>
            <p>{branch.timezone} · {branch.currency}</p></div>
            <button className="button button-primary" onClick={() => setModal({ type: 'area' })}><Icon name="plus" />Thêm khu vực</button>
          </header>
          <div className="areas-grid">{branch.areas.map((area) =>
            <AreaCard key={area.id} area={area} onAddTable={(selected) => setModal({ type: 'table', area: selected })} />)}
            {!branch.areas.length && <p className="empty-state">Chưa có khu vực và bàn.</p>}
          </div>
        </section>}
      </div>
      {modal && <SetupModal modal={modal} onClose={() => setModal(null)} onCreateArea={createArea} onCreateTable={createTable} />}
    </main>
  </div>;
}

export default App;
