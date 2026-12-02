import { Capacitor } from '@capacitor/core';

const nativeLaunchKey = 'luminex.mobile-launch-handled';

const mobileLinkPrefix = /^luminex:\/\/open(?=\/)/;

export function resolveMobileLink(raw: string, trustedWebOrigin?: string): string | null {
  try {
    const custom = mobileLinkPrefix.test(raw);

    // Chromium before version 130 parses custom schemes as opaque paths.
    const url = new URL(custom ? raw.replace(mobileLinkPrefix, 'https://luminex.invalid') : raw);

    if (!custom && (url.protocol !== 'https:' || !trustedWebOrigin || url.origin !== new URL(trustedWebOrigin).origin)) return null;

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

    if (destination && destination !== location.pathname + location.search) location.replace(destination);
  };

  await App.addListener('appUrlOpen', ({ url }) => {
    receivedLink = true;
    navigate(url);
  });

  if (restoreLaunch) {
    const launch = await App.getLaunchUrl();

    if (!receivedLink && launch?.url) navigate(launch.url);
  }

  const { PushNotifications } = await import('@capacitor/push-notifications');
  await PushNotifications.addListener('pushNotificationActionPerformed', ({ notification }) => {
    const raw = notification.data?.link;

    if (Object.prototype.toString.call(raw) === '[object String]') navigate(String(raw));
  });
}
