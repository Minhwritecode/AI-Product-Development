import { once } from 'node:events';

const port = Number(process.argv[2]);

const pages = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) }).then((response) => response.json());

const page = pages.find((target) => target.type === 'page');

if (!page) throw new Error('The app has no debuggable WebView page');

const socket = new WebSocket(page.webSocketDebuggerUrl);

const deadline = setTimeout(() => socket.close(), 5000);

try {
  const ready = Promise.race([once(socket, 'open'), once(socket, 'close').then(() => { throw new Error('WebView socket closed'); })]);
  await ready;
  const reply = Promise.race([once(socket, 'message'), once(socket, 'close').then(() => { throw new Error('WebView did not reply'); })]);
  socket.send(JSON.stringify({
    id: 1,
    method: 'Runtime.evaluate',
    params: {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const cap = window.Capacitor;
        const snapshot = {
          path: location.pathname,
          platform: cap?.getPlatform?.(),
          appPlugin: cap?.isPluginAvailable?.('App')
        };
        if (snapshot.appPlugin) {
          try {
            const launch = await Promise.race([
              cap.nativePromise('App', 'getLaunchUrl'),
              new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), 2000))
            ]);
            snapshot.launch = launch?.url ? new URL(launch.url).pathname : launch?.timedOut ? 'timed out' : 'empty';
          } catch (error) {
            snapshot.launch = error?.code ?? 'bridge error';
          }
        }
        return snapshot;
      })()`
    }
  }));
  const [message] = await reply;
  const data = JSON.parse(message.data);

  if (!data.result?.result?.value) throw new Error('WebView state could not be read');
  console.log('Android WebView', data.result.result.value);
} finally {
  clearTimeout(deadline);
  socket.close();
}
