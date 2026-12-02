import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveMobileLink } from '../src/mobile/runtime.ts';

test('opens Luminex links on WebViews that parse custom schemes as opaque paths', () => {
  const StandardURL = globalThis.URL;

  class LegacyWebViewURL extends StandardURL {
    get hostname() {
      return this.protocol === 'luminex:' ? '' : super.hostname;
    }

    get pathname() {
      return this.protocol === 'luminex:' ? `//${super.hostname}${super.pathname}` : super.pathname;
    }
  }

  globalThis.URL = LegacyWebViewURL;

  try {
    assert.equal(resolveMobileLink('luminex://open/guest?branchId=branch_central'), '/guest?branchId=branch_central');
    assert.equal(resolveMobileLink('luminex://open/guest/table?token=fixture%2Btoken'), '/guest/table?token=fixture%2Btoken');
    assert.equal(resolveMobileLink('luminex://open/staff/inventory'), '/?view=dashboard');
  } finally {
    globalThis.URL = StandardURL;
  }
});

test('recognizes the documented scheme and configured HTTPS origin', () => {
  const origin = 'https://luminex.example';

  assert.equal(resolveMobileLink(origin + '/guest', origin), '/guest');
  assert.equal(resolveMobileLink('luminex://open/guest/table'), null);
  assert.equal(resolveMobileLink('luminex://elsewhere/guest'), null);
  assert.equal(resolveMobileLink('luminex://open@elsewhere/guest'), null);
  assert.equal(resolveMobileLink('https://luminex.invalid/guest', origin), null);
  assert.equal(resolveMobileLink('http://luminex.example/guest', origin), null);
});
