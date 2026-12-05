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
      if (target.closest('#workspace-nav') && target.getClientRects().length === 0) {
        document.querySelector('.mobile-nav-toggle[aria-expanded="false"]')?.click();
        return false;
      }
      target.click();
      return true;
    })()`));
  }

  async function stockForm(selector) {
    await until(selector, () => evaluate(`(() => {
      const control = document.querySelector(${JSON.stringify('#stock-day ' + selector)});
      if (!control || control.disabled) return false;
      control.click();
      return true;
    })()`));
  }

  async function logIn(email) {
    await text('Đăng nhập nhân viên');
    await evaluate(`document.querySelector('#staff-email').value = ${JSON.stringify(email)};
      document.querySelector('#staff-password').value = 'luminex-demo'; true`);
    await button('Đăng nhập');
  }

  await cdp('Page.enable');
  await cdp('Network.enable');
  await viewport(320);
  await cdp('Page.navigate', { url: origin });
  await text('Đăng nhập nhân viên');
  assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  assert(await evaluate('performance.getEntriesByType("resource").every((entry) => !entry.name.includes("service-room-"))'));
  await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  assert.equal(await evaluate('document.activeElement.id'), 'staff-email');
  await logIn('admin@luminex.local');
  await text('Linh Nguyễn');
  await text('Bàn & vệ sinh');
  await text('Xếp khách tại chỗ');
  assert(!requests.has('/api/v1/master-data/overview'));
  assert(!requests.has('/api/v1/branches/branch_central/menu-availability'));
  assert(await evaluate(`document.querySelector('.mobile-nav-toggle').getAttribute('aria-expanded') === 'false'`));

  await viewport(900);
  assert(requests.has('/api/v1/workspace/context'));
  assert(!requests.has('/api/v1/setup/overview'));
  assert(!requests.has('/api/v1/branches/branch_central/setup'));
  await until('seat the isolated browser test table', () => evaluate(`(() => {
    const button = document.querySelector('#table-smoke_browser_table .floor-primary');
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`));
  await until('catalog loads after a table opens', () => evaluate(`Boolean(document.querySelector('#table-smoke_browser_table option[value="smoke_cash_item"]'))`));
  await until('open table actions', () => evaluate(`(() => {
    const summary = document.querySelector('#table-smoke_browser_table .floor-table-actions summary');
    if (!summary) return false;
    summary.click();
    return true;
  })()`));
  await button('Tạo link QR bàn');
  await text('Mở trang khách · T04');
  const tableUrl = await evaluate('document.querySelector("#table-smoke_browser_table .floor-qr-result a").href');

  await button('Cấu hình chi nhánh');
  await text('Thêm khu vực');
  assert(requests.has('/api/v1/branches/branch_central/setup'));
  await viewport(1366);
  assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));

  await button('Menu nhanh');
  await until('catalog item available in quick menu settings', () => evaluate('Boolean(document.querySelector(\'[aria-labelledby="quick-settings-edit"] option[value="smoke_cash_item"]\'))'));
  await evaluate(`(() => {
    const select = document.querySelector('[aria-labelledby="quick-settings-edit"] select');
    select.value = 'smoke_cash_item';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await text('Tên hiển thị tiếng Anh');
  await evaluate(`(() => {
    const form = document.querySelector('.quick-settings-form');
    form.elements.nameVi.value = 'Gỏi gà';
    form.elements.nameEn.value = 'Chicken salad';
    form.elements.prepMin.value = '5';
    form.elements.prepMax.value = '10';
    return true;
  })()`);
  await button('Lưu menu nhanh');
  await text('Đã lưu menu nhanh cho Gỏi gà.');

  await button('Cấu hình chi nhánh');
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

  await button('Tồn kho trong ngày');
  await text('Ức gà');
  await stockForm('button[aria-label="Ghi tồn đầu ngày · Ức gà"]');
  await evaluate(`(() => {
    const form = document.querySelector('#stock-day form');
    form.elements.quantity.value = '9000';
    form.elements.expectedDemand.value = '6000';
    return form.reportValidity();
  })()`);
  await stockForm('form button[type="submit"]');
  await text('Đã lưu số kiểm.');
  await text('Đủ cho mức dự kiến');
  await button('Đăng xuất');
  await viewport(320);
  await logIn('kitchen@luminex.local');
  await text('Bếp thử nghiệm');
  await button('Báo sự cố kho');
  await text('Ức gà');
  assert(await evaluate(`!document.querySelector('nav')?.textContent.includes('Tồn kho trong ngày')`));
  await evaluate(`(() => {
    const ingredient = document.querySelector('[aria-labelledby="stock-incident-title"] select');
    ingredient.value = 'ingredient_chicken';
    ingredient.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await text('Lượng hao hụt ước tính nếu biết');
  await evaluate(`(() => {
    const form = document.querySelector('[aria-labelledby="stock-incident-title"] form');
    form.elements.quantity.value = '250';
    form.elements.note.value = 'Đổ khay trong lúc phục vụ';
    return form.reportValidity();
  })()`);
  await button('Gửi cảnh báo');
  await text('Đã gửi cảnh báo cho quản lý.');
  assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  await button('Đăng xuất');
  await viewport(900);
  await logIn('admin@luminex.local');
  await text('Linh Nguyễn');
  await button('Sự cố trong ca');
  await text('Cảnh báo tồn kho');
  await button('Nhận xử lý');
  await text('Thời gian đến lúc nhận');
  await viewport(320);
  assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  await until('open stock source', () => evaluate(`(() => {
    const link = [...document.querySelectorAll('a')].find((item) => item.textContent.trim() === 'Mở chứng từ kho');
    if (!link) return false;
    link.click();
    return true;
  })()`));
  await text('Đổ khay trong lúc phục vụ');
  await button('Cuối ngày');
  await text('Hao hụt đã ghi');
  await stockForm('button[aria-label="Chốt số đếm · Ức gà"]');
  await evaluate(`document.querySelector('#stock-day form input[name="quantity"]').value = '8750'; true`);
  await stockForm('form button[type="submit"]');
  await text('Đã lưu số kiểm.');
  assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));

  await viewport(900);
  await button('Báo cáo kho');
  await text('Chênh lệch kiểm kê');
  await text('1 dòng thiếu định mức');
  await cdp('Network.setBlockedURLs', { urls: ['*/api/v1/branches/branch_central/inventory-variance/ingredient_chicken*'] });
  await until('open chicken variance documents', () => evaluate(`(() => {
    const row = [...document.querySelectorAll('#inventory-variance .variance-counts button')]
      .find((item) => item.textContent.includes('Ức gà') && item.textContent.includes('Thiếu định mức'));
    if (!row) return false;
    row.click();
    return true;
  })()`));
  await text('Chứng từ · Ức gà');
  assert.equal(await evaluate('document.activeElement.id'), 'variance-documents-title');
  await text('Thử lại');
  await cdp('Network.setBlockedURLs', { urls: [] });
  await button('Thử lại');
  await text('Hao hụt (1)');
  await until('open wastage document', () => evaluate(`(() => {
    const section = [...document.querySelectorAll('.variance-source-group')]
      .find((item) => item.firstElementChild.textContent.trim() === 'Hao hụt (1)');
    if (!section?.querySelector('li details')) return false;
    section.firstElementChild.click();
    section.querySelector('li summary').click();
    return true;
  })()`));
  await text('Đổ khay trong lúc phục vụ');
  await text('250 g');
  await viewport(320);
  assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  await button('Đóng chứng từ');
  assert.equal(await evaluate('document.activeElement.id'), 'inventory-variance-title');

  await cdp('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await button('Đăng xuất');
  await text('Không gian làm việc đã khóa');
  await cdp('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await button('Thử đăng xuất lại');
  await text('Bạn đã đăng xuất.');
  await viewport(320);
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `
    if (location.pathname === '/guest') {
      const schedule = window.setInterval;
      window.setInterval = (callback, delay, ...args) => {
        if (delay !== 15000) return schedule(callback, delay, ...args);
        window.pollGuestQueue = callback;
        return 0;
      };
    }
  ` });
  await cdp('Network.setBlockedURLs', { urls: ['*/api/v1/guest/front-door/status*'] });
  await cdp('Page.navigate', { url: origin + '/guest?branchId=branch_central' });
  await text('Chưa tải được tình trạng bàn.');
  assert(await evaluate('!document.querySelector(".guest-availability, .guest-form")'));
  await text('Gỏi gà');
  assert(await evaluate('!document.body.innerText.includes("Món có thể kịp")'));
  await text('Hỏi nhân viên tại cửa.');
  assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  await cdp('Network.setBlockedURLs', { urls: [] });
  await button('Cập nhật lại');
  await text('Đang nhận khách');
  await text('Tôi có 30 phút');
  await text('Món có thể kịp');
  await text('Chuẩn bị 5–10 phút');
  assert(await evaluate(`performance.getEntriesByType('resource').every(({ name }) =>
    !['/assets/App-', 'service-room-', 'fonts.googleapis.com', 'fonts.gstatic.com'].some((part) => name.includes(part)))`));
  await button('EN');
  await text('I have 30 minutes');
  await text('Table wait');
  await text('Chicken salad');
  await text('Prep 5–10 min');
  await evaluate(`(() => {
    const select = document.querySelector('.quick-guest-budget select');
    select.value = '15';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await text('I have 15 minutes');
  await text('may take longer than your budget');
  await button('VI');
  assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  await evaluate(`(() => {
    const fetchOriginal = window.fetch;
    window.guestJoinKeys = [];
    window.guestQueueReads = 0;
    window.fetch = async (url, options) => {
      const path = new URL(url, location.href).pathname;
      const response = await fetchOriginal(url, options);
      if (path === '/api/v1/guest/queues' && options.method === 'POST') {
        window.guestJoinKeys.push(options.headers.get('Idempotency-Key'));
        if (response.ok && window.guestJoinKeys.length === 1) throw new TypeError('Fixture discarded a committed response');
      }
      if (path.startsWith('/api/v1/guest/queues/') && !options.method) window.guestQueueReads += 1;
      return response;
    };
    return true;
  })()`);
  await button('Vào hàng chờ');
  await text('Chưa xác nhận được lượt chờ.');
  await button('Vào hàng chờ');
  await text('MÃ HÀNG CHỜ');
  assert(await evaluate('guestJoinKeys.length === 2 && Boolean(guestJoinKeys[0]) && guestJoinKeys[0] === guestJoinKeys[1]'));
  const readsBeforePoll = await evaluate('guestQueueReads');
  await evaluate(`(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    pollGuestQueue();
    return true;
  })()`);
  await setTimeout(250);
  assert.equal(await evaluate('guestQueueReads'), readsBeforePoll);
  await evaluate(`(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
    return true;
  })()`);
  await until('poll reads the active queue entry', () => evaluate('guestQueueReads > ' + readsBeforePoll));
  await button('Rời hàng chờ');
  await text('Bạn đã rời hàng chờ.');
  const readsAfterLeave = await evaluate('guestQueueReads');
  await evaluate('pollGuestQueue(); true');
  assert(await evaluate('sessionStorage.getItem("luminex.guest.queue.branch_central") === null && guestQueueReads === ' + readsAfterLeave));
  await cdp('Page.reload');
  await text('Đang nhận khách');
  await cdp('Page.navigate', { url: tableUrl });
  await text('Bàn T04');
  await text('Món kiểm thử');
  assert.equal(await evaluate('location.search'), '');
  await cdp('Page.navigate', { url: origin + '/guest/table?token=invalid-browser-smoke-qr-token-placeholder' });
  await text('Vui lòng quét lại mã tại bàn hoặc liên hệ nhân viên');
  assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  console.log('Chrome smoke passed: keyboard, mobile navigation, independent QR and workspace assets, floor bootstrap, account lifecycle, stock evidence, offline logout, bilingual quick menu, hidden-tab refresh and idempotent queue retry.');
} finally {
  socket?.close();

  if (child.exitCode === null && child.signalCode === null && child.pid) {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }

  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
