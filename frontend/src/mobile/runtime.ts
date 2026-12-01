import { Capacitor } from '@capacitor/core';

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

  const navigate = (raw: string) => {
    const destination = resolveMobileLink(raw, import.meta.env.VITE_PUBLIC_WEB_ORIGIN);

    if (destination && destination !== location.pathname + location.search) location.replace(destination);
  };

  await App.addListener('appUrlOpen', ({ url }) => navigate(url));
  const { PushNotifications } = await import('@capacitor/push-notifications');
  await PushNotifications.addListener('pushNotificationActionPerformed', ({ notification }) => {
    const raw = notification.data?.link;

    if (Object.prototype.toString.call(raw) === '[object String]') navigate(String(raw));
  });
  const launch = await App.getLaunchUrl();

  if (launch?.url) navigate(launch.url);
}
