import { DevicePushSettings } from './mobile/DevicePushSettings';
import { Component, type FormEvent, lazy, type ReactNode, Suspense, useEffect, useMemo, useState } from 'react';
import { LuminexLogo } from './components/LuminexLogo';
import { ApiRequestError, type Area, type Branch, type BranchAccess, type RestaurantTable, type SessionUser, type WorkspaceBranch } from './lib/api';

import { StaffLogin } from './features/StaffLogin';
import { api, sessionRejectedEvent } from './lib/client';

const InsightsPanel = lazy(() => import('./features/insights/InsightsPanel').then((module) => ({ default: module.InsightsPanel })));

const ShiftIncidentsPanel = lazy(() => import('./features/insights/ShiftIncidentsPanel').then((module) => ({ default: module.ShiftIncidentsPanel })));

const BillingPanel = lazy(() => import('./features/billing/BillingPanel').then((module) => ({ default: module.BillingPanel })));

const BohDashboardPanel = lazy(() => import('./features/boh/BohDashboardPanel').then((module) => ({ default: module.BohDashboardPanel })));

const BohInventoryPanel = lazy(() => import('./features/boh/BohInventoryPanel').then((module) => ({ default: module.BohInventoryPanel })));

const StockDayPanel = lazy(() => import('./features/stock-day/StockDayPanel').then((module) => ({ default: module.StockDayPanel })));

const StockIncidentForm = lazy(() => import('./features/stock-day/StockIncidentForm').then((module) => ({ default: module.StockIncidentForm })));

const MasterDataPanel = lazy(() => import('./features/boh/MasterDataPanel').then((module) => ({ default: module.MasterDataPanel })));

const StaffOperationsPanel = lazy(() => import('./features/boh/StaffOperationsPanel').then((module) => ({ default: module.StaffOperationsPanel })));

const BranchMembershipPanel = lazy(() => import('./features/operations/BranchMembershipPanel').then((module) => ({ default: module.BranchMembershipPanel })));

const FloorPanel = lazy(() => import('./features/foh/FloorPanel').then((module) => ({ default: module.FloorPanel })));

const ServingPanel = lazy(() => import('./features/foh/ServingPanel').then((module) => ({ default: module.ServingPanel })));

const FohQueuePanel = lazy(() => import('./features/foh/FohQueuePanel').then((module) => ({ default: module.FohQueuePanel })));

const QuickMenuSettingsPanel = lazy(() => import('./features/foh/QuickMenuSettingsPanel').then((module) => ({ default: module.QuickMenuSettingsPanel })));

const StationKdsPanel = lazy(() => import('./features/kds/StationKdsPanel').then((module) => ({ default: module.StationKdsPanel })));

const GuestFrontDoor = lazy(() => import('./features/guest/GuestFrontDoor').then((module) => ({ default: module.GuestFrontDoor })));

const GuestTableMenu = lazy(() => import('./features/guest/GuestTableMenu').then((module) => ({ default: module.GuestTableMenu })));

const sessionStorageKey = 'luminex.session';

const navigation = [
  { label: 'Phục vụ', items: [
    { id: 'foh', label: 'Đặt bàn và hàng chờ', icon: 'layers' },
    { id: 'floor', label: 'Bàn và vệ sinh', icon: 'grid' },
    { id: 'kds', label: 'Bếp và quầy bar', icon: 'box' },
    { id: 'serving', label: 'Phục vụ món', icon: 'check' },
    { id: 'stock-incident', label: 'Báo sự cố kho', icon: null },
    { id: 'billing', label: 'Thu ngân', icon: 'box' }
  ] },
  { label: 'Kho và dữ liệu', items: [
    { id: 'boh', label: 'Kho và mua hàng', icon: 'box' },
    { id: 'stock-day', label: 'Tồn kho trong ngày', icon: null },
    { id: 'master', label: 'Danh mục và thực đơn', icon: 'layers' },
    { id: 'quick-menu', label: 'Menu nhanh', icon: null },
    { id: 'dashboard', label: 'Báo cáo kho', icon: 'chart' },
    { id: 'insights', label: 'Báo cáo vận hành', icon: 'chart' }
  ] },
  { label: 'Quản trị', items: [
    { id: 'incidents', label: 'Sự cố trong ca', icon: null },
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

function TableChip({ table }: { table: RestaurantTable }) { return <span className={`table-chip table-${table.status.toLowerCase()}`} title={`${table.label} · ${table.capacity} chỗ`}><span>{table.label}</span><small>{table.capacity}p</small></span>; }

function AreaCard({ area, onAddTable }: { area: Area; onAddTable?: (area: Area) => void }) { const ready = area.tables.filter((table) => table.status === 'READY').length;

 return <article className="area-card"><div className="area-heading"><div><h3>{area.name}</h3></div>{onAddTable && <button className="icon-button" onClick={() => onAddTable(area)} aria-label={`Thêm bàn vào ${area.name}`}><Icon name="plus" /></button>}</div><div className="area-meta"><span><i className="status-dot status-ready" />{ready}/{area.tables.length} bàn sẵn sàng</span><span>{area.tables.reduce((total, table) => total + table.capacity, 0)} chỗ</span></div><div className="table-list">{area.tables.map((table) => <TableChip key={table.id} table={table} />)}{area.tables.length === 0 && <span className="empty-inline">Chưa có bàn · thêm bàn đầu tiên</span>}</div></article>; }

function Sidebar({ view, onView, onLogout, allowed }: {
  view: View | undefined; onView: (view: View) => void; onLogout: () => void; allowed: View[];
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
            {item.icon && <Icon name={item.icon} />}{item.label}
          </button>)}
        </div>;
      })}
    </nav>
  </aside>;
}

const managementRoles = ['OWNER', 'ADMIN', 'MANAGER'];

const roleLabels = new Map([
  ['OWNER', 'Chủ nhà hàng'], ['ADMIN', 'Quản trị viên'], ['MANAGER', 'Quản lý'], ['HOST', 'Lễ tân'],
  ['SERVER', 'Phục vụ'], ['KITCHEN', 'Bếp'], ['BAR', 'Quầy bar'], ['CASHIER', 'Thu ngân'], ['PURCHASING', 'Mua hàng'], ['WAREHOUSE', 'Kho']
]);

function hasPermission(user: BranchAccess, permission: string) {
  return user.permissions.includes('*') || user.permissions.includes(permission);
}

function allowedViews(user: BranchAccess, canManageCatalogue: boolean): View[] {
  const managesBranch = user.roles.some((role) => managementRoles.includes(role));
  const has = (permission: string) => hasPermission(user, permission);
  const canReadQueue = has('queue:read');
  const staffWrite = ['staff:write', 'shift:write', 'task:write'].every(has);

  const access: Record<View, boolean> = {
    foh: canReadQueue && has('queue:write') && has('reservation:read') && has('reservation:write'),
    floor: canReadQueue && has('queue:write'),
    kds: managesBranch ? canReadQueue && has('queue:write') : user.roles.some((role) => role === 'KITCHEN' || role === 'BAR'),
    serving: managesBranch ? canReadQueue && has('queue:write') : user.roles.includes('SERVER'),
    billing: managesBranch || user.roles.includes('CASHIER'),
    boh: has('boh:read'),
    'stock-day': has('boh:read'),
    'stock-incident': !has('inventory:count') && user.roles.some((role) => role === 'SERVER' || role === 'KITCHEN' || role === 'BAR'),
    master: canManageCatalogue,
    'quick-menu': managesBranch && has('queue:write'),
    dashboard: has('dashboard:read'),
    insights: managesBranch,
    incidents: managesBranch,
    setup: has('area:write') || has('table:write'),
    people: staffWrite
  };

  // Put station-specific work ahead of shared views when there is no deep link.
  const order: View[] = ['billing', 'kds', 'serving', 'foh', 'floor', 'boh', 'stock-day', 'stock-incident', 'master', 'quick-menu', 'dashboard', 'incidents', 'insights', 'people', 'setup'];

  if (managesBranch && access.floor) return ['floor', ...order.filter((view) => view !== 'floor' && access[view])];

  return order.filter((view) => access[view]);
}

function readSavedSession(): { token: string; signingOut?: boolean } | null {
  try {
    const raw = localStorage.getItem(sessionStorageKey);

    if (!raw) return null;
    // SAFETY: A session saved by this app stores a string token and an optional sign-out marker.
    const value = JSON.parse(raw) as { token?: unknown; signingOut?: boolean };

    return value.token && value.token === String(value.token) ? { token: value.token, signingOut: value.signingOut === true } : null;
  } catch {
    return null;
  }
}

function SessionScreen({ title, detail, children }: { title: string; detail: string; children?: React.ReactNode }) {
  return <main className="auth-page"><section className="auth-card" aria-labelledby="session-title">
    <LuminexLogo size={40} variant="horizontal" />
    <h1 id="session-title">{title}</h1>
    <p className="auth-intro" role="status">{detail}</p>
    {children}
  </section></main>;
}

function SetupModal({ modal, onClose, onCreateArea, onCreateTable }: { modal: { type: 'area' | 'table'; area?: Area }; onClose: () => void; onCreateArea: (name: string) => Promise<void>; onCreateTable: (area: Area, label: string, capacity: number) => Promise<void> }) {
  const [name, setName] = useState(''); const [capacity, setCapacity] = useState(2); const [submitting, setSubmitting] = useState(false); const [error, setError] = useState(''); const isArea = modal.type === 'area';

  async function submit(event: FormEvent) { event.preventDefault(); setSubmitting(true); setError('');

 try { if (isArea) await onCreateArea(name); else if (modal.area) await onCreateTable(modal.area, name, capacity); } catch (caught) { setError(caught instanceof Error ? caught.message : 'Không thể lưu cấu hình.'); } finally { setSubmitting(false); } }

  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><button className="modal-close" onClick={onClose} aria-label="Đóng">×</button><h2 id="modal-title">{isArea ? 'Thêm khu vực mới' : `Thêm bàn vào ${modal.area?.name}`}</h2><p>{isArea ? 'Ví dụ: Main floor, Rooftop hoặc Private room.' : 'Gán bàn vào floor area để FOH quản lý readiness.'}</p><form onSubmit={submit}>{isArea ? <label>Tên khu vực<input autoFocus value={name} onChange={(event) => setName(event.target.value)} required minLength={2} placeholder="Main floor" /></label> : <><label>Nhãn bàn<input autoFocus value={name} onChange={(event) => setName(event.target.value)} required placeholder="T04" /></label><label>Sức chứa<input type="number" min="1" max="30" value={capacity} onChange={(event) => setCapacity(Number(event.target.value))} required /></label></>}{error && <p className="form-error" role="alert"><Icon name="alert" />{error}</p>}<div className="modal-actions"><button type="button" className="button button-secondary" onClick={onClose}>Hủy</button><button className="button button-primary" disabled={submitting}>{submitting ? 'Đang lưu…' : 'Lưu cấu hình'}<Icon name="arrow" /></button></div></form></section></div>; }

class WorkspaceLoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) return <section className="panel data-panel" role="alert">
      <p>Chưa tải được màn hình. Kiểm tra kết nối rồi tải lại.</p>
      <button className="button button-primary" onClick={() => window.location.reload()}>Tải lại trang</button>
    </section>;

    return <Suspense fallback={<p className="loading-screen" role="status">Đang tải màn hình…</p>}>{this.props.children}</Suspense>;
  }
}

function App() {
  const [saved, setSaved] = useState(readSavedSession);
  const [restoreRetry, setRestoreRetry] = useState(0);
  const [restoreFailed, setRestoreFailed] = useState(false);
  const [logoutPending, setLogoutPending] = useState(false);
  const [authMessage, setAuthMessage] = useState('');
  const [user, setUser] = useState<SessionUser | null>(null);
  const [branches, setBranches] = useState<WorkspaceBranch[]>([]);
  const [branchSetup, setBranchSetup] = useState<Branch | null>(null);
  const [setupFailed, setSetupFailed] = useState(false);
  const [setupRetry, setSetupRetry] = useState(0);
  const [selectedBranchId, setSelectedBranchId] = useState(() => new URLSearchParams(window.location.search).get('branchId') ?? '');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [modal, setModal] = useState<{ type: 'area' | 'table'; area?: Area } | null>(null);

  const [view, setView] = useState<View | undefined>(() => {
    const requested = new URLSearchParams(window.location.search).get('view');

    return navigation.flatMap((group) => [...group.items]).find((item) => item.id === requested)?.id;
  });

  useEffect(() => {
    if (window.location.pathname.startsWith('/guest')) return;

    function rejectSession(event: Event) {
      if (!(event instanceof CustomEvent) || readSavedSession()?.token !== event.detail) return;
      localStorage.removeItem(sessionStorageKey);
      setSaved(null);
      setAuthMessage('Phiên đã hết hạn hoặc đã được thu hồi. Vui lòng đăng nhập lại.');
    }

    function syncSession(event: StorageEvent) {
      if (event.key === sessionStorageKey) {
        setSaved(readSavedSession());
        setLoading(true);
      }
    }

    window.addEventListener(sessionRejectedEvent, rejectSession);
    window.addEventListener('storage', syncSession);

    return () => {
      window.removeEventListener(sessionRejectedEvent, rejectSession);
      window.removeEventListener('storage', syncSession);
    };
  }, []);

  useEffect(() => {
    if (window.location.pathname.startsWith('/guest')) return;
    setUser(null);
    setBranches([]);
    setError('');
    setNotice('');
    setModal(null);
    setRestoreFailed(false);

    if (!saved || saved.signingOut) {
      setLoading(false);

      return;
    }

    let current = true;
    setLoading(true);

    async function restore(token: string) {
      try {
        const context = await api.workspaceContext(token);

        if (!current) return;

        setUser(context.user);
        setBranches(context.branches);
        setSelectedBranchId((selected) => context.branches.some((branch) => branch.id === selected) ? selected : context.branches[0]?.id ?? '');
      } catch {
        if (current) setRestoreFailed(true);
      } finally {
        if (current) setLoading(false);
      }
    }

    void restore(saved.token);

    return () => { current = false; };
  }, [saved, restoreRetry]);

  const token = saved?.token;
  const branch = useMemo(() => branches.find((candidate) => candidate.id === selectedBranchId) ?? branches[0], [branches, selectedBranchId]);

  const access = branch && user
    ? user.branchAccess ? user.branchAccess[branch.id] ?? { roles: [], permissions: [] } : user
    : null;

  const allowed = access && user
    ? allowedViews(access, access.roles.length > 0 && hasPermission(user, 'master-data:write'))
    : [];

  const activeView = view && allowed.includes(view) ? view : allowed[0];

  useEffect(() => {
    setBranchSetup(null);
    setSetupFailed(false);

    if (activeView !== 'setup' || !branch || !token || saved.signingOut) return;

    let current = true;
    api.branchSetup(token, branch.id).then((data) => {
      if (current) setBranchSetup(data);
    }).catch(() => {
      if (current) setSetupFailed(true);
    });

    return () => { current = false; };
  }, [activeView, branch?.id, token, saved?.signingOut, setupRetry]);

  async function logout() {
    if (!token || logoutPending) return;

    const pending = { token, signingOut: true };
    localStorage.setItem(sessionStorageKey, JSON.stringify(pending));
    setSaved(pending);
    setLogoutPending(true);

    try {
      await api.logout(token);
    } catch (caught) {
      if (!(caught instanceof ApiRequestError && caught.status === 401)) {
        setLogoutPending(false);

        return;
      }
    }

    if (readSavedSession()?.token === token) {
      localStorage.removeItem(sessionStorageKey);
      setSaved(null);
      setView(undefined);
      setAuthMessage('Bạn đã đăng xuất.');
    }

    setLogoutPending(false);
  }

  function startSession(nextToken: string) {
    const session = { token: nextToken };
    localStorage.setItem(sessionStorageKey, JSON.stringify(session));
    setAuthMessage('');
    setSaved(session);
    setLoading(true);
  }

  async function createArea(name: string) { if (!token || !branch) return; await api.createArea(token, branch.id, { name }); setSetupRetry((count) => count + 1); setModal(null); setNotice(`Đã thêm khu vực “${name}”.`); }

  async function createTable(area: Area, label: string, capacity: number) { if (!token) return; await api.createTable(token, area.id, { label, capacity }); setSetupRetry((count) => count + 1); setModal(null); setNotice(`Đã thêm bàn ${label} vào ${area.name}.`); }

  if (window.location.pathname.startsWith('/guest/table')) {
    const query = new URLSearchParams(window.location.search);
    const tableToken = query.get('token') ?? sessionStorage.getItem('luminex.table-token') ?? '';

    if (query.has('token')) { sessionStorage.setItem('luminex.table-token', tableToken); window.history.replaceState({}, '', '/guest/table'); }

    return tableToken ? <WorkspaceLoadBoundary><GuestTableMenu api={api} token={tableToken} /></WorkspaceLoadBoundary> : <main className="guest-page"><section className="guest-card"><p className="guest-error">Mã QR bàn không hợp lệ.</p></section></main>;
  }

  if (window.location.pathname.startsWith('/guest')) {
    const branchId = new URLSearchParams(window.location.search).get('branchId') ?? 'branch_central';

    return <WorkspaceLoadBoundary><GuestFrontDoor key={branchId} api={api} branchId={branchId} /></WorkspaceLoadBoundary>;
  }

  if (saved?.signingOut) return <SessionScreen title="Đăng xuất"
    detail={logoutPending ? 'Đang thu hồi phiên…' : 'Không gian làm việc đã khóa. Kết nối mạng để hoàn tất thu hồi phiên.'}>
    <button className="button button-primary" disabled={logoutPending} onClick={() => void logout()}>
      {logoutPending ? 'Đang đăng xuất…' : 'Thử đăng xuất lại'}
    </button>
  </SessionScreen>;

  if (!saved && !loading) return <StaffLogin message={authMessage} onLogin={startSession} />;

  if (loading) return <SessionScreen title="Đang mở phiên" detail="Đang xác nhận quyền truy cập của bạn…" />;

  if (restoreFailed) return <SessionScreen title="Chưa mở được phiên" detail="Kiểm tra mạng rồi thử lại hoặc đăng xuất.">
    <div className="button-row">
      <button className="button button-primary" onClick={() => setRestoreRetry((value) => value + 1)}>Thử lại</button>
      <button className="button button-secondary" onClick={() => void logout()}>Đăng xuất</button>
    </div>
  </SessionScreen>;

  if (!token || !user) return <StaffLogin message={authMessage} onLogin={startSession} />;

  if (!branch || !access) return <SessionScreen title="Chưa có quyền làm việc"
    detail="Tài khoản chưa được cấp chi nhánh. Liên hệ quản lý để kiểm tra phân quyền.">
    <button className="button button-secondary" onClick={() => void logout()}>Đăng xuất</button>
  </SessionScreen>;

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
        <div className="workspace-identity">
          <strong className="workspace-name">{user.displayName}</strong>
          <span>{access.roles.map((role) => roleLabels.get(role) ?? role).join(' · ')}</span>
        </div>
        <label className="branch-select"><span>Chi nhánh</span><select aria-label="Chi nhánh" value={branch.id} onChange={(event) => {
          setSelectedBranchId(event.target.value); setError(''); setNotice(''); setModal(null);
        }}>{branches.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      </header>
      {notice && <div className="notice" role="status"><Icon name="check" />{notice}<button onClick={() => setNotice('')} aria-label="Đóng thông báo">×</button></div>}
      {error && <div className="notice notice-error" role="alert"><Icon name="alert" />{error}<button onClick={() => setError('')} aria-label="Đóng lỗi">×</button></div>}
      <div key={branch.id}>
        {!activeView && <p role="status">Bạn chưa có quyền thao tác tại chi nhánh này. Chọn chi nhánh khác hoặc liên hệ quản lý.</p>}
        {access.roles.some((role) => role === 'SERVER' || role === 'MANAGER') &&
          <DevicePushSettings api={api} auth={token} branchId={branch.id} />}
        <WorkspaceLoadBoundary key={activeView}>
        {activeView === 'foh' && <FohQueuePanel api={api} token={token} branchId={branch.id} timezone={branch.timezone} onError={setError} />}
        {activeView === 'floor' && <FloorPanel api={api} token={token} branchId={branch.id} canManageQr={access.roles.some((role) => role === 'OWNER' || role === 'ADMIN')} />}
        {activeView === 'kds' && <StationKdsPanel api={api} token={token} branchId={branch.id} roles={access.roles} />}
        {activeView === 'serving' && <ServingPanel api={api} token={token} branchId={branch.id} />}
        {activeView === 'billing' && <BillingPanel api={api} token={token} branchId={branch.id} managers={access.roles.some((role) => managementRoles.includes(role))} />}
        {activeView === 'insights' && <InsightsPanel api={api} token={token} branchId={branch.id} branches={branches.filter((item) => (user.branchAccess?.[item.id] ?? user).roles.some((role) => managementRoles.includes(role)))} />}
        {activeView === 'incidents' && <ShiftIncidentsPanel token={token} branchId={branch.id} timezone={branch.timezone}
          canAcknowledge={hasPermission(access, 'task:write')} canReadStock={hasPermission(access, 'boh:read')} />}
        {activeView === 'stock-day' && <StockDayPanel token={token} branchId={branch.id}
          canWrite={hasPermission(access, 'inventory:count')} onOpenRequest={() => selectView('boh')} />}
        {activeView === 'stock-incident' && <StockIncidentForm token={token} branchId={branch.id} />}
        {activeView === 'dashboard' && <BohDashboardPanel key={branch.id} api={api} token={token} branchIds={[branch.id]} branches={branches.filter((item) => hasPermission(user.branchAccess?.[item.id] ?? user, 'dashboard:read'))} onError={setError} />}
        {activeView === 'people' && <StaffOperationsPanel token={token} branchId={branch.id} onNotice={setNotice} onError={setError} />}
        {activeView === 'master' && <MasterDataPanel token={token} branchId={branch.id} onNotice={setNotice} onError={setError} />}
        {activeView === 'quick-menu' && <QuickMenuSettingsPanel token={token} branchId={branch.id} />}
        {activeView === 'boh' && <BohInventoryPanel api={api} token={token} branchId={branch.id} timezone={branch.timezone} permissions={access.permissions}
          actorId={user.id} roles={access.roles} onNotice={setNotice} onError={setError} />}
        {activeView === 'setup' && setupFailed && <section className="panel data-panel" role="alert">
          <p>Chưa tải được cấu hình chi nhánh.</p>
          <button className="button button-secondary" onClick={() => setSetupRetry((count) => count + 1)}>Thử lại</button>
        </section>}
        {activeView === 'setup' && !setupFailed && branchSetup?.id !== branch.id &&
          <p role="status">Đang tải khu vực và bàn…</p>}
        {activeView === 'setup' && branchSetup?.id === branch.id && <section className="operations-view" aria-labelledby="setup-title">
          <header className="workspace-heading"><div><h1 id="setup-title">Cấu hình chi nhánh</h1>
            <p>{branch.timezone} · {branch.currency}</p></div>
            {hasPermission(access, 'area:write') && <button className="button button-primary" onClick={() => setModal({ type: 'area' })}><Icon name="plus" />Thêm khu vực</button>}
          </header>
          <div className="areas-grid">{branchSetup.areas.map((area) =>
            <AreaCard key={area.id} area={area} onAddTable={hasPermission(access, 'table:write') ? (selected) => setModal({ type: 'table', area: selected }) : undefined} />)}
            {!branchSetup.areas.length && <p className="empty-state">Chưa có khu vực và bàn.</p>}
          </div>
          {access.roles.some((role) => role === 'OWNER' || role === 'ADMIN') &&
            <BranchMembershipPanel api={api} token={token} branchId={branch.id} actorId={user.id} roleLabels={roleLabels}
              canManageAdmin={access.roles.includes('OWNER')} />}
        </section>}
        </WorkspaceLoadBoundary>
      </div>
      {modal && <SetupModal modal={modal} onClose={() => setModal(null)} onCreateArea={createArea} onCreateTable={createTable} />}
    </main>
  </div>;
}

export default App;
