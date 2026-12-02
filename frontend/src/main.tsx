import { DeviceStatus } from './mobile/DeviceStatus';
import { listenForMobileLinks, mobileLinkEvent } from './mobile/runtime';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

const root = createRoot(document.getElementById('root')!);

let routeVersion = 0;

function renderApp() {
  root.render(
    <StrictMode>
      <DeviceStatus />
      <App key={routeVersion} />
    </StrictMode>
  );
}

window.addEventListener(mobileLinkEvent, () => {
  routeVersion += 1;
  renderApp();
});

renderApp();

void listenForMobileLinks().catch(() => undefined);
