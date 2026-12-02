/* global http, json, MOBILE_QA_CASHIER_ID */
const url = 'http://127.0.0.1:15080/api/v1';

const login = http.post(url + '/auth/login', {
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'admin@luminex.local', password: 'luminex-demo' })
});

if (login.status !== 200) throw new Error('Could not authenticate the isolated test operator');

const actor = json(login.body).data;

const revoked = http.post(url + '/branches/branch_central/accounts/' + encodeURIComponent(MOBILE_QA_CASHIER_ID) + '/deactivate', {
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + actor.token, 'Idempotency-Key': 'maestro-cashier-' + MOBILE_QA_CASHIER_ID },
  body: JSON.stringify({ reason: 'Nghiệm thu thu hồi phiên trên mobile' })
});

if (revoked.status !== 200) throw new Error('Could not revoke the isolated test account');
