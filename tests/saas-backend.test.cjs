'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createGebiServer } = require('../server/index.cjs');
const { addCalendarMonth, loadServiceConfig } = require('../server/saas.cjs');
const DAY = 86400000;
const KEY = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const PRIVATE = KEY.privateKey.export({ type: 'pkcs8', format: 'pem' });
const CONFIG = {
  version: 'synthetic-rules-1', plan: { id: 'monthly', name: 'Gebi', trialDays: 5, amountMinor: 2000, currency: 'ETB', interval: 'month' },
  banks: [{ id: 'testbank', name: 'Synthetic Test Bank', shortName: 'TEST', enabled: true }, { id: 'empty', name: 'Unconfigured Bank', shortName: 'NONE', enabled: true }],
  rules: [{ id: 'synthetic-credit', bankId: 'testbank', packageNames: ['com.synthetic.messages'], senderNames: ['TEST BANK'], creditTemplate: 'Received ETB {amount}. Reference {reference}.', enabled: true, currency: 'ETB' }],
  support: {}, offlineEntitlementHours: 24,
};
async function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gebi-saas-'));
  const configFile = path.join(directory, 'config.json');
  fs.writeFileSync(configFile, JSON.stringify(options.config || CONFIG));
  let now = options.now || Date.UTC(2027, 0, 15, 12);
  const codes = [];
  const providerCalls = [];
  const app = createGebiServer({ env: {
    DB_PATH: options.db || ':memory:',
    OTP_SECRET: 'synthetic-otp-secret-000000000000000000000000',
    TRIAL_IDENTITY_SECRET: 'synthetic-trial-key-000000000000000000000000',
    OTP_PROVIDER_URL: 'https://otp.example.invalid/send', OTP_PROVIDER_TOKEN: 'synthetic-otp-token',
    GEBI_SERVICE_CONFIG_FILE: configFile, GEBI_ENTITLEMENT_PRIVATE_KEY: PRIVATE,
    ...options.env,
  }, clock: () => now, startWorkers: false, fetchImpl: async (url, args) => {
    if (String(url) === 'https://otp.example.invalid/send') { codes.push(JSON.parse(args.body)); return new Response(null, { status: 202 }); }
    providerCalls.push({ url: String(url), args });
    if (options.provider) return options.provider(String(url), args);
    throw new Error('Unexpected provider request');
  } });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  t.after(async () => { await app.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  async function request(route, method = 'GET', data, token, headers = {}) {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    return { status: response.status, data: await response.json() };
  }
  async function start(phone = '+251912345678', name = 'Synthetic Merchant') {
    const response = await request('/v1/auth/start', 'POST', { phone, name });
    assert.equal(response.status, 200, JSON.stringify(response));
    return { challenge: response.data.challenge, code: codes.at(-1).code };
  }
  async function login(phone, name) {
    const response = await request('/v1/auth/verify', 'POST', await start(phone, name));
    assert.equal(response.status, 200, JSON.stringify(response));
    return response.data;
  }
  return { ...app, request, start, login, codes, providerCalls, directory, configFile, now: () => now, advance: (ms) => { now += ms; } };
}

test('public catalog and plan are configured by server and never invent parser readiness', async (t) => {
  const app = await fixture(t);
  const config = await app.request('/v1/app-config');
  assert.equal(config.status, 200);
  assert.equal(config.data.plan.amountMinor, 2000);
  assert.equal(config.data.plan.trialDays, 5);
  assert.equal(config.data.otpDigits, 6);
  assert.equal(config.data.auth.configured, true);
  assert.deepEqual(config.data.banks.map((b) => b.configured), [true, false]);
  assert.equal(config.data.billing.configured, false);
  assert.equal(config.data.rules, undefined);
  const blank = await fixture(t, { env: { OTP_PROVIDER_TOKEN: '', GEBI_ENTITLEMENT_PRIVATE_KEY: '' } });
  const unavailable = await blank.request('/v1/app-config');
  assert.equal(unavailable.data.auth.configured, false);
  assert.equal(unavailable.data.messageDetection.configured, false);
  assert.equal((await blank.request('/v1/auth/start', 'POST', { phone: '+251912345678', name: 'Test' })).status, 503);
});

test('name is persisted only after verification; later sign-in cannot silently replace profile name', async (t) => {
  const app = await fixture(t);
  const challenge = await app.start(undefined, 'First Merchant');
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM users').get().n, 0);
  const verified = await app.request('/v1/auth/verify', 'POST', challenge);
  assert.equal(verified.data.profile.name, 'First Merchant');
  assert.equal(verified.data.subscription.status, 'trial');
  app.advance(61000);
  const again = await app.login(undefined, 'Changed Without Profile Edit');
  assert.equal(again.profile.name, 'First Merchant');
  assert.equal((await app.request('/v1/me', 'PATCH', { name: 'Edited Merchant' }, again.token)).status, 200);
  assert.equal((await app.request('/v1/me', 'GET', undefined, again.token)).data.profile.name, 'Edited Merchant');
});

test('trial lasts exactly five days and login or deletion cannot restart it', async (t) => {
  const app = await fixture(t);
  const first = await app.login();
  const trialEnd = Date.parse(first.subscription.trialEndsAt);
  assert.equal(trialEnd - app.now(), 5 * DAY);
  await app.request('/v1/me', 'DELETE', undefined, first.token);
  app.advance(61000);
  const recreated = await app.login();
  assert.notEqual(recreated.profile.id, first.profile.id);
  assert.equal(recreated.subscription.trialEndsAt, first.subscription.trialEndsAt);
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM trial_claims').get().n, 1);
  assert.equal(app.db.prepare('SELECT identity FROM trial_claims').get().identity.includes('251'), false);
  app.advance(trialEnd - app.now());
  const expired = await app.login();
  assert.equal(expired.subscription.status, 'expired');
  assert.equal(expired.subscription.accessAllowed, false);
  assert.equal((await app.request('/v1/device/config', 'GET', undefined, expired.token)).status, 402);
});

test('trial and preferences survive restart in a durable database', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gebi-trial-restart-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'state.sqlite');
  const first = await fixture(t, { db: file });
  const user = await first.login();
  await first.request('/v1/preferences', 'PATCH', { selectedBankIds: ['testbank'], onboardingCompleted: true }, user.token);
  await first.close();
  const second = await fixture(t, { db: file, now: first.now() + DAY });
  const again = await second.login();
  assert.equal(again.subscription.trialEndsAt, user.subscription.trialEndsAt);
  assert.deepEqual(again.selectedBankIds, ['testbank']);
  assert.equal(again.onboardingCompleted, true);
});

test('phone OTP failed-attempt limits persist across resends and reject three digits', async (t) => {
  const app = await fixture(t);
  let challenge;
  for (let round = 0; round < 2; round++) {
    challenge = await app.start();
    assert.equal((await app.request('/v1/auth/verify', 'POST', { ...challenge, code: '123' })).status, 400);
    const wrong = challenge.code === '111111' ? '222222' : '111111';
    for (let n = 0; n < 5; n++) assert.equal((await app.request('/v1/auth/verify', 'POST', { ...challenge, code: wrong })).status, 401);
    app.advance(61000);
  }
  challenge = await app.start();
  assert.equal((await app.request('/v1/auth/verify', 'POST', challenge)).status, 401);
  app.advance(3600001);
  assert.equal((await app.request('/v1/auth/verify', 'POST', await app.start())).status, 200);
});

test('message preferences are user-scoped, validated and signed with short offline access', async (t) => {
  const app = await fixture(t);
  const a = await app.login();
  const b = await app.login('+251712345678', 'Second Merchant');
  const update = await app.request('/v1/preferences', 'PATCH', { selectedBankIds: ['testbank'], onboardingCompleted: true }, a.token);
  assert.equal(update.status, 200);
  for (const values of [['missing'], ['testbank', 'testbank'], 'testbank']) {
    assert.equal((await app.request('/v1/preferences', 'PATCH', { selectedBankIds: values }, a.token)).status, 400);
  }
  assert.equal((await app.request('/v1/preferences', 'PATCH', { onboardingCompleted: true, userId: b.profile.id }, a.token)).status, 400);
  assert.deepEqual((await app.request('/v1/me', 'GET', undefined, b.token)).data.selectedBankIds, []);
  const signed = await app.request('/v1/device/config', 'GET', undefined, a.token);
  assert.equal(signed.status, 200);
  const [body, signature] = signed.data.token.split('.');
  assert.equal(crypto.verify('RSA-SHA256', Buffer.from(body), KEY.publicKey, Buffer.from(signature, 'base64url')), true);
  const payload = JSON.parse(Buffer.from(body, 'base64url'));
  assert.equal(payload.userId, a.profile.id);
  assert.equal(payload.expiresAt - payload.issuedAt, DAY);
  assert.ok(payload.expiresAt <= payload.accessUntil);
  assert.equal(payload.rules.length, 1);
  assert.equal(payload.rules[0].bankName, 'Synthetic Test Bank');
  assert.equal(crypto.verify('RSA-SHA256', Buffer.from(body + 'x'), KEY.publicKey, Buffer.from(signature, 'base64url')), false);
});

test('expired users can read subscription and update preferences but cannot obtain capture entitlement', async (t) => {
  const app = await fixture(t, { config: { ...CONFIG, plan: { ...CONFIG.plan, trialDays: 0 } } });
  const user = await app.login();
  assert.equal((await app.request('/v1/subscription', 'GET', undefined, user.token)).data.status, 'expired');
  assert.equal((await app.request('/v1/preferences', 'PATCH', { selectedBankIds: ['testbank'] }, user.token)).status, 200);
  assert.equal((await app.request('/v1/device/config', 'GET', undefined, user.token)).status, 402);
  assert.equal((await app.request('/v1/billing/checkout', 'POST', {}, user.token)).status, 503);
});

test('calendar month renewal clamps end of month without fixed thirty-day drift', () => {
  assert.equal(new Date(addCalendarMonth(Date.UTC(2027, 0, 31, 12))).toISOString(), '2027-02-28T12:00:00.000Z');
  assert.equal(new Date(addCalendarMonth(Date.UTC(2028, 0, 31, 12))).toISOString(), '2028-02-29T12:00:00.000Z');
  assert.equal(new Date(addCalendarMonth(Date.UTC(2027, 11, 15, 12))).toISOString(), '2028-01-15T12:00:00.000Z');
});

test('operator rules use bounded literal templates rather than arbitrary regular expressions', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gebi-config-check-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'config.json');
  for (const template of ['(a+)+{amount}{reference}', 'Received ETB {amount}, {amount}, {reference}', 'Sent ETB {amount}. Ref {reference}.', 'Received ETB {amount}. {arbitrary} {reference}', 'Received ETB {amount}.{reference}', 'Received {reference}.{amount} ETB']) {
    fs.writeFileSync(file, JSON.stringify({ ...CONFIG, rules: [{ ...CONFIG.rules[0], creditTemplate: template }] }));
    assert.throws(() => loadServiceConfig({ GEBI_SERVICE_CONFIG_FILE: file }));
  }
  fs.writeFileSync(file, JSON.stringify(CONFIG));
  assert.equal(loadServiceConfig({ GEBI_SERVICE_CONFIG_FILE: file }).rules.length, 1);
});

test('phone-only sign-in verifies ownership before creating a profile and preserves trial on return', async (t) => {
  const app = await fixture(t);
  const phone = '+251912345678';
  const initial = await app.request('/v1/auth/start', 'POST', { phone });
  assert.equal(initial.status, 200);
  assert.deepEqual(Object.keys(initial.data).sort(), ['challenge', 'expiresIn']);
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM users').get().n, 0);
  const verified = await app.request('/v1/auth/verify', 'POST', { challenge: initial.data.challenge, code: app.codes.at(-1).code });
  assert.equal(verified.status, 200);
  assert.equal(verified.data.profile.name, '');
  const trialEnd = verified.data.subscription.trialEndsAt;
  assert.equal((await app.request('/v1/me', 'PATCH', { name: 'New Merchant' }, verified.data.token)).status, 200);
  app.advance(61000);
  const again = await app.request('/v1/auth/start', 'POST', { phone });
  assert.equal(again.status, initial.status);
  assert.deepEqual(Object.keys(again.data).sort(), Object.keys(initial.data).sort());
  const returning = await app.request('/v1/auth/verify', 'POST', { challenge: again.data.challenge, code: app.codes.at(-1).code });
  assert.equal(returning.status, 200);
  assert.equal(returning.data.profile.id, verified.data.profile.id);
  assert.equal(returning.data.profile.name, 'New Merchant');
  assert.equal(returning.data.subscription.trialEndsAt, trialEnd);
});

test('message-service native sessions stay signed in beyond a week but remain revocable and bounded', async (t) => {
  const app = await fixture(t, { env: { GEBI_SERVICE_MODE: 'messages' } });
  const user = await app.login();
  app.advance(10 * DAY);
  assert.equal((await app.request('/v1/me', 'GET', undefined, user.token)).status, 200);
  app.advance(10 * DAY);
  assert.equal((await app.request('/v1/me', 'GET', undefined, user.token)).status, 200);
  await app.request('/v1/auth/logout', 'POST', {}, user.token);
  assert.equal((await app.request('/v1/me', 'GET', undefined, user.token)).status, 401);
  const again = await app.login();
  app.advance(30 * DAY);
  assert.equal((await app.request('/v1/me', 'GET', undefined, again.token)).status, 401);
});
