import { Capacitor } from '@capacitor/core';

const nativeLaunchKey = 'luminex.mobile-launch-handled';

export const mobileLinkEvent = 'luminex:mobile-link';

export function resolveMobileLink(raw: string, trustedWebOrigin?: string): string | null {
  try {
    const url = new URL(raw);
    const custom = url.protocol === 'luminex:' && url.hostname === 'open';
    const verified = Boolean(trustedWebOrigin && url.protocol === 'https:' && url.origin === new URL(trustedWebOrigin).origin);

    if (!custom && !verified) return null;

    if (url.pathname === '/guest/table') {
      const token = url.searchParams.get('token');

      return token ? `/guest/table?token=${encodeURIComponent(token)}` : null;
    }

    if (url.pathname === '/guest') {
      const branchId = url.searchParams.get('branchId');

      return branchId ? `/guest?branchId=${encodeURIComponent(branchId)}` : '/guest';
    }

    if (url.pathname === '/staff/tasks') return '/?view=people';

    if (url.pathname === '/staff/queue') return '/?view=foh';

    if (url.pathname === '/staff/inventory') return '/?view=dashboard';

    if (url.pathname === '/staff/serving') return '/?view=serving';

    return null;
  } catch {
    return null;
  }
}

export async function listenForMobileLinks() {
  if (!Capacitor.isNativePlatform()) return;
  const { App } = await import('@capacitor/app');
  // Capacitor caches the initial link across WebView navigations.
  const restoreLaunch = sessionStorage.getItem(nativeLaunchKey) === null;
  sessionStorage.setItem(nativeLaunchKey, 'true');
  let receivedLink = false;

  const navigate = (raw: string) => {
    const destination = resolveMobileLink(raw, import.meta.env.VITE_PUBLIC_WEB_ORIGIN);

    if (!destination || destination === location.pathname + location.search) return;

    history.replaceState(history.state, '', destination);
    window.dispatchEvent(new Event(mobileLinkEvent));
  };

  await App.addListener('appUrlOpen', ({ url }) => {
    receivedLink = true;
    navigate(url);
  });
  const { PushNotifications } = await import('@capacitor/push-notifications');
  await PushNotifications.addListener('pushNotificationActionPerformed', ({ notification }) => {
    const raw = notification.data?.link;

    if (Object.prototype.toString.call(raw) === '[object String]') {
      receivedLink = true;
      navigate(String(raw));
    }
  });

  if (!restoreLaunch) return;
  const launch = await App.getLaunchUrl();

  if (!receivedLink && launch?.url) navigate(launch.url);
}
