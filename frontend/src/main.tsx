import { DeviceStatus } from './mobile/DeviceStatus';
import { listenForMobileLinks } from './mobile/runtime';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

void listenForMobileLinks().catch(() => undefined);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DeviceStatus />
    <App />
  </StrictMode>
);
