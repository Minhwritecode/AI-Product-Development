import { DeviceStatus } from './mobile/DeviceStatus';
import { listenForMobileLinks } from './mobile/runtime';
import { lazy, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { WorkspaceLoadBoundary } from './components/WorkspaceLoadBoundary';
import './styles.css';

const StaffWorkspace = lazy(() => import('./App'));

const FrontDoor = lazy(() => import('./features/guest/GuestFrontDoor').then(({ GuestFrontDoor }) => ({ default: GuestFrontDoor })));

const TableMenu = lazy(() => import('./features/guest/GuestTableMenu').then(({ GuestTableMenu }) => ({ default: GuestTableMenu })));

function tableToken(query: URLSearchParams) {
  const incoming = query.get('token');

  if (incoming !== null) window.history.replaceState(window.history.state, '', '/guest/table');

  try {
    if (incoming === null) return sessionStorage.getItem('luminex.table-token') ?? '';

    sessionStorage.setItem('luminex.table-token', incoming);
  } catch {
    // A fresh QR remains usable in browsers with storage disabled.
  }

  return incoming ?? '';
}

function entry() {
  const path = window.location.pathname;
  const query = new URLSearchParams(window.location.search);

  if (path.startsWith('/guest/table')) return <TableMenu token={tableToken(query)} />;

  if (path.startsWith('/guest')) return <FrontDoor branchId={query.get('branchId') ?? 'branch_central'} />;

  return <StaffWorkspace />;
}

const screen = entry();

void listenForMobileLinks().catch(() => undefined);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DeviceStatus />
    <WorkspaceLoadBoundary>{screen}</WorkspaceLoadBoundary>
  </StrictMode>
);
