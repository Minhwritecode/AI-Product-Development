export function observeLiveRefresh(refresh: () => Promise<void>, interval: number) {
  let refreshing = false;
  let stopped = false;

  async function update() {
    if (stopped || document.hidden || !navigator.onLine || refreshing) return;

    refreshing = true;

    try {
      await refresh();
    } finally {
      refreshing = false;
    }
  }

  const tick = () => { void update(); };

  const timer = window.setInterval(tick, interval);
  document.addEventListener('visibilitychange', tick);
  window.addEventListener('online', tick);

  return () => {
    stopped = true;
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', tick);
    window.removeEventListener('online', tick);
  };
}
