'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createGebiServer } = require('../server/index.cjs');
const { canonicalize, sign, verify, minorToBirr, birrToMinor } = require('../server/telebirr.cjs');
const merchant = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const platform = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pemPrivate = (pair) => pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
const pemPublic = (pair) => pair.publicKey.export({ type: 'spki', format: 'pem' });
const DAY = 86400000;
function spSigned(value) { const payload = { ...value, sign_type: 'SHA256WithRSA' }; return { ...payload, sign: sign(payload, platform.privateKey) }; }
async function fixture(t, options = {}) {
  let now = Date.UTC(2027, 0, 26, 12); // Five-day trial ends January31: renewal must clamp to February28.
  const codes = [];
  const orders = new Map();
  let providerPaid = false;
  let override = {};
  let tamper = false;
  let preorderCalls = 0;
  let queryCalls = 0;
  let heldResolve;
  let holdQuery = false;
  const env = {
    DB_PATH: ':memory:', OTP_SECRET: 'test-otp-secret-00000000000000000000000',
    OTP_PROVIDER_URL: 'https://otp.example.invalid/send', OTP_PROVIDER_TOKEN: 'test-token',
    TRIAL_IDENTITY_SECRET: 'test-identity-secret-00000000000000000000',
    GEBI_ENTITLEMENT_PRIVATE_KEY: pemPrivate(merchant),
    TELEBIRR_API_BASE_URL: 'https://telebirr.example.invalid/apiaccess/payment/gateway',
    TELEBIRR_CHECKOUT_BASE_URL: 'https://checkout.example.invalid/payment/web/paygate?',
    TELEBIRR_NOTIFY_URL: 'https://gebi.example.invalid/v1/webhooks/billing',
    TELEBIRR_FABRIC_APP_ID: 'TEST_FABRIC_APP', TELEBIRR_APP_SECRET: 'TEST_APP_SECRET',
    TELEBIRR_APP_ID: 'TEST_MERCHANT_APP', TELEBIRR_MERCHANT_CODE: 'TEST_MERCHANT',
    TELEBIRR_MERCHANT_PRIVATE_KEY: pemPrivate(merchant), TELEBIRR_PLATFORM_PUBLIC_KEY: pemPublic(platform),
    ...options.env,
  };
  const app = createGebiServer({ env, clock: () => now, startWorkers: false, fetchImpl: async (url, args) => {
    const value = JSON.parse(args.body);
    if (String(url) === env.OTP_PROVIDER_URL) { codes.push(value); return new Response(null, { status: 202 }); }
    assert.equal(args.redirect, 'error');
    assert.equal(args.headers['X-APP-Key'], env.TELEBIRR_FABRIC_APP_ID);
    if (String(url).endsWith('/payment/v1/token')) {
      assert.deepEqual(value, { appSecret: env.TELEBIRR_APP_SECRET });
      return Response.json({ token: 'Bearer SYNTHETIC_PROVIDER_ACCESS_TOKEN' });
    }
    assert.equal(args.headers.Authorization, 'Bearer SYNTHETIC_PROVIDER_ACCESS_TOKEN');
    assert.equal(verify(value, merchant.publicKey), true, 'real outgoing RSA signature');
    assert.equal(value.biz_content.appid, env.TELEBIRR_APP_ID);
    assert.equal(value.biz_content.merch_code, env.TELEBIRR_MERCHANT_CODE);
    if (String(url).endsWith('/payment/v1/merchant/preOrder')) {
      preorderCalls++;
      assert.equal(value.method, 'payment.preorder');
      assert.equal(value.biz_content.total_amount, '20.00');
      assert.equal(value.biz_content.trans_currency, 'ETB');
      assert.equal(value.biz_content.trade_type, 'Checkout');
      assert.equal(value.biz_content.notify_url, env.TELEBIRR_NOTIFY_URL);
      assert.equal(value.biz_content.redirect_url, undefined);
      assert.equal(value.biz_content.sign, undefined);
      const reference = value.biz_content.merch_order_id;
      orders.set(reference, value.biz_content);
      return Response.json(spSigned({ result: 'SUCCESS', code: '0', biz_content: { prepay_id: 'SYNTHETIC_PREPAY_' + reference } }));
    }
    assert.ok(String(url).endsWith('/payment/v1/merchant/queryOrder'));
    assert.equal(value.method, 'payment.queryorder');
    queryCalls++;
    const reference = value.biz_content.merch_order_id;
    assert.ok(orders.has(reference));
    if (holdQuery) await new Promise((resolve) => { heldResolve = resolve; });
    let response = spSigned({ result: 'SUCCESS', code: '0', biz_content: {
      appid: env.TELEBIRR_APP_ID, merch_code: env.TELEBIRR_MERCHANT_CODE,
      merch_order_id: reference, total_amount: '20.00', trans_currency: 'ETB', order_status: providerPaid ? 'PAY_SUCCESS' : 'WAIT_PAY',
      ...override,
    } });
    if (tamper) response.biz_content.total_amount = '20.00';
    return Response.json(response);
  } });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port;
  async function request(route, method = 'GET', data, token) {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    return { status: response.status, data: await response.json() };
  }
  async function login(phone = '+251912345678') {
    const challenge = await request('/v1/auth/start', 'POST', { phone, name: 'Test Merchant' });
    assert.equal(challenge.status, 200);
    const result = await request('/v1/auth/verify', 'POST', { challenge: challenge.data.challenge, code: codes.at(-1).code });
    assert.equal(result.status, 200);
    return result.data;
  }
  return { ...app, request, login, env, orders, paid: () => { providerPaid = true; }, override: (data) => { override = data; }, tamper: () => { tamper = true; }, now: () => now, advance: (ms) => { now += ms; }, counts: () => ({ preorderCalls, queryCalls }) };
}

test('direct telebirr signatures flatten business fields, preserve signed values and use RSA-PSS', () => {
  const input = { timestamp: '1700000000', nonce_str: 'abc', biz_content: { appid: 'test', total_amount: '20.00' }, sign_type: 'SHA256WithRSA', header: {}, wallet_reference_data: {} };
  assert.equal(canonicalize(input), 'appid=test&nonce_str=abc&timestamp=1700000000&total_amount=20.00');
  const signed = { ...input, sign: sign(input, merchant.privateKey) };
  assert.equal(verify(signed, merchant.publicKey), true);
  assert.equal(verify({ ...signed, timestamp: '1700000001' }, merchant.publicKey), false);
  assert.throws(() => canonicalize({ appid: 'one', biz_content: { appid: 'two' } }));
  assert.equal(minorToBirr(2000), '20.00');
  assert.equal(birrToMinor('20.00'), 2000);
  for (const invalid of [20, '20.001', '2e1', '-20.00', '20,00']) assert.equal(birrToMinor(invalid), null);
});

test('checkout uses server price, separate merchant keys and signed hosted URL; retries reuse the same order', async (t) => {
  const app = await fixture(t);
  const user = await app.login();
  const config = await app.request('/v1/app-config');
  assert.equal(config.data.billing.provider, 'telebirr');
  assert.equal(config.data.billing.configured, true);
  const result = await app.request('/v1/billing/checkout', 'POST', { amountMinor: 1 }, user.token);
  assert.equal(result.status, 200, JSON.stringify(result));
  assert.equal(result.data.amountMinor, 2000);
  const url = new URL(result.data.checkoutUrl);
  assert.equal(url.hostname, 'checkout.example.invalid');
  assert.equal(url.searchParams.get('trade_type'), 'Checkout');
  assert.equal(url.searchParams.get('version'), '1.0');
  const signed = Object.fromEntries([...url.searchParams].filter(([key]) => !['version', 'trade_type'].includes(key)));
  assert.equal(verify(signed, merchant.publicKey), true);
  const retry = await app.request('/v1/billing/checkout', 'POST', {}, user.token);
  assert.equal(retry.data.id, result.data.id);
  assert.equal(app.counts().preorderCalls, 1);
  assert.equal((await app.request('/v1/subscription', 'GET', undefined, user.token)).data.status, 'trial');
});

test('verified payment extends one calendar month once even with concurrent verification', async (t) => {
  const app = await fixture(t);
  const user = await app.login();
  const checkout = await app.request('/v1/billing/checkout', 'POST', {}, user.token);
  const pending = await app.request('/v1/billing/verify', 'POST', { id: checkout.data.id }, user.token);
  assert.equal(pending.data.status, 'pending');
  assert.equal(pending.data.subscription.paidUntil, null);
  app.paid();
  const results = await Promise.all(Array.from({ length: 3 }, () => app.request('/v1/billing/verify', 'POST', { id: checkout.data.id }, user.token)));
  for (const result of results) {
    assert.equal(result.status, 200, JSON.stringify(result));
    assert.equal(result.data.status, 'paid');
    assert.equal(result.data.subscription.paidUntil, '2027-02-28T12:00:00.000Z');
  }
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM billing_receipts').get().n, 1);
  assert.equal((await app.request('/v1/billing/history', 'GET', undefined, user.token)).data.checkouts[0].periodStart, '2027-01-31T12:00:00.000Z');
  const next = await app.request('/v1/billing/checkout', 'POST', {}, user.token);
  assert.notEqual(next.data.id, checkout.data.id);
  const nextPayment = await app.request('/v1/billing/verify', 'POST', { id: next.data.id }, user.token);
  assert.equal(nextPayment.data.subscription.paidUntil, '2027-03-28T12:00:00.000Z');
});

test('wrong amount, currency, reference, merchant or signature never grants a subscription', async (t) => {
  const app = await fixture(t);
  const user = await app.login();
  const checkout = await app.request('/v1/billing/checkout', 'POST', {}, user.token);
  app.paid();
  for (const mismatched of [{ total_amount: '0.20' }, { total_amount: 20 }, { trans_currency: 'USD' }, { merch_order_id: 'wrong' }, { merch_code: 'other-merchant' }, { appid: 'another-app' }]) {
    app.override(mismatched);
    const result = await app.request('/v1/billing/verify', 'POST', { id: checkout.data.id }, user.token);
    assert.equal(result.status, 409, JSON.stringify(result));
    assert.equal((await app.request('/v1/subscription', 'GET', undefined, user.token)).data.paidUntil, null);
  }
  app.override({ total_amount: '0.20' });
  app.tamper();
  assert.equal((await app.request('/v1/billing/verify', 'POST', { id: checkout.data.id }, user.token)).status, 503);
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM billing_receipts').get().n, 0);
});

test('billing ownership and signed callback replay controls prevent cross-user or duplicate activation', async (t) => {
  const app = await fixture(t);
  const a = await app.login();
  const b = await app.login('+251712345678');
  const checkout = await app.request('/v1/billing/checkout', 'POST', {}, a.token);
  assert.equal((await app.request('/v1/billing/verify', 'POST', { id: checkout.data.id }, b.token)).status, 404);
  assert.equal((await app.request('/v1/billing/history', 'GET', undefined, b.token)).data.checkouts.length, 0);
  const reference = [...app.orders.keys()][0];
  const body = spSigned({ notify_url: app.env.TELEBIRR_NOTIFY_URL, appid: app.env.TELEBIRR_APP_ID, merch_code: app.env.TELEBIRR_MERCHANT_CODE,
    notify_time: '1700000000000', merch_order_id: reference, payment_order_id: 'synthetic', total_amount: '20.00',
    trans_currency: 'ETB', trade_status: 'Completed', trans_id: 'TEST_TRANSACTION', trans_end_time: '20270116120000' });
  assert.equal((await app.request('/v1/webhooks/billing', 'POST', { ...body, sign: 'invalid' })).status, 401);
  // Even a valid callback cannot grant while the authoritative query is pending.
  assert.equal((await app.request('/v1/webhooks/billing', 'POST', body)).status, 200);
  assert.equal((await app.request('/v1/subscription', 'GET', undefined, a.token)).data.paidUntil, null);
  app.paid();
  for (let n = 0; n < 2; n++) assert.equal((await app.request('/v1/webhooks/billing', 'POST', body)).status, 200);
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM billing_receipts').get().n, 1);
  assert.equal((await app.request('/v1/subscription', 'GET', undefined, a.token)).data.paidUntil, '2027-02-28T12:00:00.000Z');
  assert.equal((await app.request('/v1/subscription', 'GET', undefined, b.token)).data.paidUntil, null);
});

test('Play channel does not expose an external direct telebirr checkout', async (t) => {
  const app = await fixture(t, { env: { GEBI_DISTRIBUTION_CHANNEL: 'play' } });
  const user = await app.login();
  assert.equal((await app.request('/v1/app-config')).data.billing.configured, false);
  assert.equal((await app.request('/v1/billing/checkout', 'POST', {}, user.token)).status, 503);
  assert.equal(app.counts().preorderCalls, 0);
});

test('message mode cannot charge when selected-bank parsing is not configured', async (t) => {
  const app = await fixture(t, { env: { GEBI_SERVICE_MODE: 'messages' } });
  const user = await app.login();
  assert.equal((await app.request('/v1/preferences', 'PATCH', { selectedBankIds: ['cbe', 'telebirr'] }, user.token)).status, 200);
  const response = await app.request('/v1/billing/checkout', 'POST', {}, user.token);
  assert.equal(response.status, 503);
  assert.equal(response.data.error, 'Bank message setup is not ready for paid service');
  assert.equal(app.counts().preorderCalls, 0);
});

test('official ORDER_CLOSED query status permits a new checkout without activating the old order', async (t) => {
  const app = await fixture(t);
  const user = await app.login();
  const oldOrder = await app.request('/v1/billing/checkout', 'POST', {}, user.token);
  app.override({ order_status: 'ORDER_CLOSED' });
  const closed = await app.request('/v1/billing/verify', 'POST', { id: oldOrder.data.id }, user.token);
  assert.equal(closed.status, 200);
  assert.equal(closed.data.status, 'closed');
  assert.equal(closed.data.subscription.paidUntil, null);
  const replacement = await app.request('/v1/billing/checkout', 'POST', {}, user.token);
  assert.equal(replacement.status, 200);
  assert.notEqual(replacement.data.id, oldOrder.data.id);
  assert.equal(app.counts().preorderCalls, 2);
});
