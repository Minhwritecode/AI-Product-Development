import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { once } from 'node:events';

const origin = 'http://127.0.0.1:' + process.env.FRONTEND_PORT;

const chrome = process.env.CHROME_BIN || (process.platform === 'darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');

const profile = await mkdtemp(join(tmpdir(), 'luminex-browser-'));

const child = spawn(chrome, ['--headless=new', '--no-first-run', '--disable-background-networking',
  '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });

let launchError;

let chromeStderr = '';

child.on('error', (error) => { launchError = error; });

child.stderr.on('data', (chunk) => { chromeStderr = (chromeStderr + chunk.toString()).slice(-2000); });

let socket;

async function until(label, callback, attempts = 100) {
  for (let i = 0; i < attempts; i++) {
    if (launchError) throw launchError;

    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Chrome stopped (${child.exitCode ?? child.signalCode})\n${chromeStderr}`);
    }

    if (await callback()) return;
    await setTimeout(100);
  }

  throw new Error(`Browser smoke: ${label}${chromeStderr ? '\n' + chromeStderr : ''}`);
}

try {
  let port = '';
  await until('Chrome debug port', async () => {
    const info = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    port = info.split('\n')[0];

    return port;
  }, 300);
  const pages = await fetch('http://127.0.0.1:' + port + '/json/list').then((result) => result.json());
  socket = new WebSocket(pages.find((page) => page.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');

  const pending = new Map();
  const requests = new Set();
  let sequence = 0;
  socket.addEventListener('close', () => {
    for (const settle of pending.values()) settle({ error: { message: 'Chrome debug connection closed' } });
  });
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);

    if (message.id) pending.get(message.id)?.(message);

    if (message.method === 'Network.requestWillBeSent') {
      const url = new URL(message.params.request.url);

      if (url.origin === origin) requests.add(url.pathname);
    }
  });

  function cdp(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, (message) => {
        pending.delete(id);

        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate(expression) {
    const response = await cdp('Runtime.evaluate', { expression, returnByValue: true });
    assert(!response.exceptionDetails, 'Browser page evaluation failed');

    return response.result.value;
  }

  const text = (value) => until(value, () => evaluate('document.body?.innerText.includes(' + JSON.stringify(value) + ')'));
  const viewport = (width) => cdp('Emulation.setDeviceMetricsOverride', { width, height: 760, deviceScaleFactor: 1, mobile: false });

  async function button(label) {
    await until(label, () => evaluate(`(() => {
      const target = [...document.querySelectorAll('button')].find((item) => !item.disabled && item.textContent.trim() === ${JSON.stringify(label)});
      if (!target) return false;
      target.click();
      return true;
    })()`));
  }

  await cdp('Page.enable');
  await cdp('Network.enable');
  await viewport(320);
  await cdp('Page.navigate', { url: origin });
  await text('Đăng nhập nhân viên');
  assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  assert.equal(await evaluate('document.activeElement.id'), 'staff-email');
  await evaluate(`document.querySelector('#staff-email').value = 'admin@luminex.local';
    document.querySelector('#staff-password').value = 'luminex-demo'; true`);
  await button('Đăng nhập');
  await text('Linh Nguyễn');

  await viewport(900);
  assert(requests.has('/api/v1/workspace/context'));
  assert(!requests.has('/api/v1/setup/overview'));
  assert(!requests.has('/api/v1/branches/branch_central/setup'));
  await button('Cấu hình chi nhánh');
  await text('Thêm khu vực');
  assert(requests.has('/api/v1/branches/branch_central/setup'));
  await viewport(1366);
  assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));

  await button('Xem thành viên');
  await button('Tạo tài khoản');
  await evaluate(`(() => {
    const form = document.querySelector('[aria-labelledby="membership-heading"] form');
    form.elements.displayName.value = 'Nhân viên Chrome';
    form.elements.email.value = 'chrome-staff@luminex.local';
    form.elements.password.value = 'chrome-fixture-password';
    form.querySelector('[name="roles"][value="SERVER"]').click();
    return true;
  })()`);
  await button('Lưu thay đổi');
  await text('Đã tạo tài khoản.');
  await until('staff row and access controls', () => evaluate(`(() => {
    const row = [...document.querySelectorAll('[aria-labelledby="membership-heading"] article')]
      .find((item) => item.textContent.includes('chrome-staff@luminex.local'));
    const action = [...(row?.querySelectorAll('button') ?? [])]
      .find((item) => item.textContent.trim() === 'Vô hiệu hóa');
    if (!action || action.disabled) return false;
    action.click();
    return true;
  })()`));
  await evaluate(`document.querySelector('[aria-labelledby="membership-heading"] input[name="reason"]').value = 'Kết thúc ca kiểm thử'; true`);
  await button('Xác nhận vô hiệu hóa');
  await text('Đã vô hiệu hóa tài khoản.');

  await button('Kho và mua hàng');
  await button('Kiểm kê và hao hụt');
  await button('Khóa ngày đã chọn');
  await evaluate(`document.querySelector('[aria-labelledby="inventory-period-heading"] input[name="reason"]').value = 'Đối soát kỳ thử nghiệm'; true`);
  await button('Xác nhận khóa kỳ');
  await text('Đã khóa kỳ kiểm kê.');
  await button('Mở lại ngày đã chọn');
  await evaluate(`document.querySelector('[aria-labelledby="inventory-period-heading"] input[name="reason"]').value = 'Mở lại kỳ thử nghiệm'; true`);
  await button('Xác nhận mở lại');
  await text('Đã mở lại kỳ kiểm kê.');
  assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));

  await cdp('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await button('Đăng xuất');
  await text('Không gian làm việc đã khóa');
  await cdp('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await button('Thử đăng xuất lại');
  await text('Bạn đã đăng xuất.');
  await viewport(320);
  await cdp('Page.navigate', { url: origin + '/guest?branchId=branch_central' });
  await until('guest landing', () => evaluate('Boolean(document.querySelector(".guest-page"))'));
  assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  await cdp('Page.navigate', { url: origin + '/guest/table?token=invalid-browser-smoke-qr-token-placeholder' });
  await text('Vui lòng quét lại mã tại bàn hoặc liên hệ nhân viên');
  assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  console.log('Chrome smoke passed: keyboard, workspace bootstrap, account lifecycle, inventory period, offline logout and mobile QR.');
} finally {
  socket?.close();

  if (child.exitCode === null && child.signalCode === null && child.pid) {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }

  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
