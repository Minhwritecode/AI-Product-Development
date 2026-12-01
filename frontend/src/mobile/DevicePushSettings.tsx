import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import type { createApiClient } from '../lib/api';

type Props = { api: ReturnType<typeof createApiClient>; auth: string; branchId: string };

export function DevicePushSettings({ api, auth, branchId }: Props) {
  const [enabled, setEnabled] = useState(false);
  const [registered, setRegistered] = useState(false);
  const [ready, setReady] = useState(false);
  const [message, setMessage] = useState('');
  const platform = Capacitor.getPlatform();

  useEffect(() => {
    if (platform !== 'ios' && platform !== 'android') return;
    let current = true;
    const handles: PluginListenerHandle[] = [];

    async function setup() {
      const status = await api.notificationDevice(auth, branchId);

      if (!current) return;
      setEnabled(status.enabled);
      setRegistered(status.registered);

      if (!status.enabled) {
        setMessage('Môi trường này chưa bật gửi push.');

        return;
      }

      const { PushNotifications } = await import('@capacitor/push-notifications');
      const mapped = platform === 'ios' ? 'ios' : 'android';
      handles.push(await PushNotifications.addListener('registration', ({ value }) => {
        if (!current) return;
        void api.saveNotificationDevice(auth, branchId, mapped, value).then(() => {
          if (current) {
            setRegistered(true);
            setMessage('Đã đăng ký thiết bị cho chi nhánh.');
          }
        }).catch(() => { if (current) setMessage('Chưa lưu được đăng ký. Thử lại khi có mạng.'); });
      }));
      handles.push(await PushNotifications.addListener('registrationError', () => {
        if (current) {
            setMessage('Thiết bị chưa đăng ký được. Kiểm tra cài đặt thông báo.');
        }
      }));

      if (!current) {
        await Promise.all(handles.map((handle) => handle.remove()));

        return;
      }

      setReady(true);

    }

    void setup().catch(() => { if (current) setMessage('Chưa tải được trạng thái thông báo.'); });

    return () => {
      current = false;
      void Promise.allSettled(handles.map((handle) => handle.remove()));
    };
  }, [api, auth, branchId, platform]);

  if (!Capacitor.isNativePlatform()) return null;

  async function register() {
    setMessage('Đang đăng ký thiết bị…');

    try {
      const { PushNotifications } = await import('@capacitor/push-notifications');
      const { receive } = await PushNotifications.requestPermissions();

      if (receive !== 'granted') {
        setMessage('Thiết bị chưa cấp quyền thông báo.');

        return;
      }

      await PushNotifications.register();
    } catch {
      setMessage('Không đăng ký được thiết bị.');
    }
  }

  async function remove() {
    try {
      await api.removeNotificationDevice(auth, branchId);
      setRegistered(false);
      setMessage('Đã tắt thông báo cho chi nhánh này.');
    } catch {
      setMessage('Không tắt được thông báo. Thử lại khi có mạng.');
    }
  }

  return <details className="device-status">
    <summary>Thông báo thiết bị · {registered ? 'Đã đăng ký' : 'Chưa đăng ký'}</summary>
    {enabled && ready && <div className="button-row">
      <button className="button button-secondary" type="button" onClick={() => void register()}>{registered ? 'Làm mới đăng ký' : 'Đăng ký thiết bị'}</button>
      {registered && <button className="button button-secondary" type="button" onClick={() => void remove()}>Tắt thông báo chi nhánh</button>}
    </div>}
    {message && <p role="status">{message}</p>}
  </details>;
}
