'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createGebiServer } = require('../server/index.cjs');
const { MAX_AMOUNT_MINOR } = require('../src/domain.cjs');

const TEST_SECRET = 'TEST_ONLY_SECRET_NOT_A_REAL_KEY_123456789';
const TEST_OPERATOR = 'TEST_OPERATOR_NOT_A_REAL_KEY_123456789';
const OTP_URL = 'https://otp.example.invalid/send';
const PHONE_A = '+251912345678';
const PHONE_B = '+251712345678';
const hmac = (key, text) => crypto.createHmac('sha256', key).update(text).digest('hex');

async function fixture(t, options = {}) {
  let currentTime = options.time ?? Date.UTC(2026, 10, 28, 12);
  let otpStatus = 202;
  let providerThrows = false;
  const deliveries = [];
  const pushes = [];
  const app = createGebiServer({
    env: {
      DB_PATH: options.file || ':memory:',
      OTP_SECRET: TEST_SECRET,
      OTP_PROVIDER_URL: OTP_URL,
      OTP_PROVIDER_TOKEN: 'TEST_PROVIDER_TOKEN_NOT_A_REAL_KEY',
      PAYMENT_WEBHOOK_SECRET: TEST_SECRET,
      OPERATOR_TOKEN: TEST_OPERATOR,
      EXPO_ACCESS_TOKEN: 'TEST_EXPO_NOT_A_REAL_ACCESS_TOKEN',
      WEB_ORIGIN: 'https://gebi.example.invalid',
      ...options.env,
    },
    clock: () => currentTime,
    startWorkers: false,
    fetchImpl: async (url, request) => {
      if (String(url) === OTP_URL) {
        deliveries.push({ ...JSON.parse(request.body), redirect: request.redirect });
        if (providerThrows) throw new Error('Synthetic provider outage');
        return new Response(null, { status: otpStatus });
      }
      assert.equal(String(url), 'https://exp.host/--/api/v2/push/send', 'No unexpected external request');
      const messages = JSON.parse(request.body);
      pushes.push(...messages);
      return new Response(JSON.stringify({ data: messages.map(() => ({ status: 'ok', id: crypto.randomUUID() })) }), { status: 200 });
    },
  });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port;

  async function request(route, method = 'GET', data, token, headers = {}, raw) {
    const response = await fetch(base + route, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...headers,
      },
      body: raw !== undefined ? raw : data === undefined ? undefined : JSON.stringify(data),
    });
    const text = await response.text();
    return {
      status: response.status,
      data: text ? JSON.parse(text) : null,
      headers: response.headers,
    };
  }

  async function start(phone = PHONE_A) {
    const result = await request('/v1/auth/start', 'POST', { phone });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return { challenge: result.data.challenge, code: deliveries.at(-1).code, response: result };
  }

  async function login(phone = PHONE_A) {
    const challenge = await start(phone);
    const result = await request('/v1/auth/verify', 'POST', {
      challenge: challenge.challenge, code: challenge.code,
    });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data;
  }

  async function account(token, details = {}) {
    const result = await request('/v1/accounts', 'POST', {
      bank: 'cbe', nickname: 'Main', last4: '1234', ...details,
    }, token);
    assert.equal(result.status, 201, JSON.stringify(result.data));
    return result.data.account;
  }

  async function linked(phone = PHONE_A, recipientKey = 'cbe:synthetic-recipient') {
    const user = await login(phone);
    const saved = await account(user.token);
    const result = await request('/v1/operator/link-account', 'POST', {
      accountId: saved.id, recipientKey,
    }, TEST_OPERATOR);
    assert.equal(result.status, 200);
    return { ...user, account: saved, recipientKey };
  }

  function payment(overrides = {}) {
    return {
      bank: 'cbe', recipientKey: 'cbe:synthetic-recipient', reference: 'SYNTHETIC-12345',
      amountMinor: 1025, currency: 'ETB', status: 'settled', direction: 'credit',
      at: new Date(currentTime).toISOString(), ...overrides,
    };
  }

  async function hook(data, options = {}) {
    const raw = options.raw ?? JSON.stringify(data);
    const stamp = String(options.timestamp ?? Math.floor(currentTime / 1000));
    const signature = options.signature ?? hmac(TEST_SECRET, stamp + '.' + (options.signedBody ?? raw));
    return request('/v1/webhooks/payment', 'POST', undefined, undefined, {
      'x-gebi-timestamp': stamp, 'x-gebi-signature': signature,
    }, raw);
  }

  return {
    ...app, request, start, login, account, linked, payment, hook, deliveries, pushes,
    now: () => currentTime,
    advance: (milliseconds) => { currentTime += milliseconds; },
    setOtpStatus: (status) => { otpStatus = status; },
    failProvider: () => { providerThrows = true; },
  };
}

test('missing or weak provider configuration never fabricates OTPs or receipts', async (t) => {
  const app = await fixture(t, {
    env: { OTP_SECRET: '', OTP_PROVIDER_URL: '', OTP_PROVIDER_TOKEN: '', PAYMENT_WEBHOOK_SECRET: 'too-short' },
  });
  assert.equal((await app.request('/v1/auth/start', 'POST', { phone: PHONE_A })).status, 503);
  assert.equal((await app.request('/v1/auth/verify', 'POST', { challenge: 'missing', code: '123456' })).status, 503);
  assert.equal((await app.hook(app.payment())).status, 503);
  assert.deepEqual((await app.request('/health')).data, { ok: true, otpConfigured: false, webhookConfigured: false });
  assert.equal(app.deliveries.length, 0);
  assert.equal((await app.request('/v1/me')).status, 401);
});

test('OTP challenge delivers only to configured adapter and is single use', async (t) => {
  const app = await fixture(t);
  const challenge = await app.start('0912345678');
  assert.deepEqual(Object.keys(challenge.response.data).sort(), ['challenge', 'expiresIn']);
  assert.equal(challenge.response.data.expiresIn, 300);
  assert.equal(app.deliveries[0].phone, PHONE_A);
  assert.match(app.deliveries[0].code, /^\d{6}$/);
  assert.equal(app.deliveries[0].redirect, 'error');
  const row = app.db.prepare('SELECT digest FROM otp WHERE id = ?').get(challenge.challenge);
  assert.notEqual(row.digest, challenge.code);
  assert.equal((await app.request('/v1/auth/start', 'POST', { phone: PHONE_A })).status, 429);
  const login = await app.request('/v1/auth/verify', 'POST', challenge);
  assert.equal(login.status, 200);
  assert.match(login.data.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(login.data.profile.phone, PHONE_A);
  assert.equal((await app.request('/v1/auth/verify', 'POST', challenge)).status, 401);
  const stored = app.db.prepare('SELECT digest FROM sessions').get();
  assert.notEqual(stored.digest, login.data.token);
});

test('five incorrect OTP guesses lock a challenge and resend replaces the old challenge', async (t) => {
  const app = await fixture(t);
  const challenge = await app.start();
  const wrongCode = challenge.code === '000000' ? '000001' : '000000';
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await app.request('/v1/auth/verify', 'POST', {
      challenge: challenge.challenge, code: wrongCode,
    })).status, 401);
  }
  assert.equal((await app.request('/v1/auth/verify', 'POST', challenge)).status, 401);
  app.advance(60_000);
  const replacement = await app.start();
  assert.notEqual(replacement.challenge, challenge.challenge);
  assert.equal((await app.request('/v1/auth/verify', 'POST', challenge)).status, 401);
  assert.equal((await app.request('/v1/auth/verify', 'POST', replacement)).status, 200);
});

test('OTP expiry, code types and phone input are enforced', async (t) => {
  const app = await fixture(t);
  for (const phone of [null, 912345678, {}, '123456', '+2510912345678']) {
    assert.equal((await app.request('/v1/auth/start', 'POST', { phone })).status, 400);
  }
  const challenge = await app.start();
  for (const code of [123456, ['123456'], null, '12345', '1234567']) {
    assert.equal((await app.request('/v1/auth/verify', 'POST', { challenge: challenge.challenge, code })).status, 400);
  }
  app.advance(300_000);
  assert.equal((await app.request('/v1/auth/verify', 'POST', challenge)).status, 401);
});

test('hourly OTP limits survive process restart and expire after the rolling window', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gebi-otp-test-'));
  const file = path.join(directory, 'state.sqlite');
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const first = await fixture(t, { file });
  for (let request = 0; request < 5; request += 1) {
    await first.start();
    first.advance(60_001);
  }
  await first.close();
  const restarted = await fixture(t, { file, time: first.now() });
  assert.equal((await restarted.request('/v1/auth/start', 'POST', { phone: PHONE_A })).status, 429);
  assert.equal(restarted.deliveries.length, 0);
  restarted.advance(3_600_001);
  assert.equal((await restarted.request('/v1/auth/start', 'POST', { phone: PHONE_A })).status, 200);
  await restarted.close();
});

test('OTP delivery failures remove the unusable challenge and retain abuse limits', async (t) => {
  const app = await fixture(t);
  app.setOtpStatus(502);
  assert.equal((await app.request('/v1/auth/start', 'POST', { phone: PHONE_A })).status, 503);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM otp').get().n, 0);
  assert.equal((await app.request('/v1/auth/start', 'POST', { phone: PHONE_A })).status, 429);
  app.advance(60_001);
  app.failProvider();
  assert.equal((await app.request('/v1/auth/start', 'POST', { phone: PHONE_A })).status, 503);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM otp').get().n, 0);
});

test('logout revokes only its session and expired sessions cannot access user data', async (t) => {
  const app = await fixture(t);
  const first = await app.login();
  app.advance(60_001);
  const second = await app.login();
  assert.equal(first.profile.id, second.profile.id);
  assert.notEqual(first.token, second.token);
  assert.equal((await app.request('/v1/auth/logout', 'POST', {}, first.token)).status, 200);
  assert.equal((await app.request('/v1/me', 'GET', undefined, first.token)).status, 401);
  assert.equal((await app.request('/v1/me', 'GET', undefined, second.token)).status, 200);
  app.advance(30 * 86_400_000);
  assert.equal((await app.request('/v1/me', 'GET', undefined, second.token)).status, 401);
});

test('users cannot read, edit, delete or link another user account', async (t) => {
  const app = await fixture(t);
  const a = await app.login();
  const b = await app.login(PHONE_B);
  const saved = await app.account(a.token, { linked: true, recipient: 'cbe:client-cannot-link' });
  assert.equal(saved.linked, false);
  const other = await app.request('/v1/me', 'GET', undefined, b.token);
  assert.deepEqual(other.data.accounts, []);
  assert.equal((await app.request('/v1/accounts/' + saved.id, 'PATCH', {
    bank: 'cbe', nickname: 'Stolen', last4: '1234',
  }, b.token)).status, 404);
  assert.equal((await app.request('/v1/accounts/' + saved.id, 'DELETE', undefined, b.token)).status, 404);
  assert.equal((await app.request('/v1/operator/link-account', 'POST', {
    accountId: saved.id, recipientKey: 'cbe:synthetic-recipient',
  }, a.token)).status, 401);
});

test('account validation and edits preserve linkage only when the account identity is unchanged', async (t) => {
  const app = await fixture(t);
  const user = await app.linked();
  for (const invalid of [
    { last4: 1234 }, { last4: ['1234'] }, { last4: '012' }, { nickname: '' },
    { nickname: '   ' }, { nickname: 'a'.repeat(51) }, { nickname: 'Name\nInjected' }, { bank: 'unknown' },
  ]) {
    const response = await app.request('/v1/accounts', 'POST', {
      bank: 'cbe', nickname: 'Main', last4: '1234', ...invalid,
    }, user.token);
    assert.equal(response.status, 400);
  }
  const accountPath = '/v1/accounts/' + user.account.id;
  assert.equal((await app.request(accountPath, 'PATCH', {
    bank: 'cbe', nickname: 'Renamed', last4: '1234',
  }, user.token)).status, 200);
  assert.equal((await app.request('/v1/me', 'GET', undefined, user.token)).data.accounts[0].linked, true);
  assert.equal((await app.request(accountPath, 'PATCH', {
    bank: 'cbe', nickname: 'Renamed', last4: '5678',
  }, user.token)).status, 200);
  assert.equal((await app.request('/v1/me', 'GET', undefined, user.token)).data.accounts[0].linked, false);
  assert.equal((await app.hook(app.payment())).status, 404);
});

test('one recipient cannot be linked to multiple accounts', async (t) => {
  const app = await fixture(t);
  const first = await app.linked();
  const second = await app.login(PHONE_B);
  const saved = await app.account(second.token);
  assert.equal((await app.request('/v1/operator/link-account', 'POST', {
    accountId: saved.id, recipientKey: first.recipientKey,
  }, TEST_OPERATOR)).status, 409);
});

test('invalid preferences are rejected atomically and profile values are validated', async (t) => {
  const app = await fixture(t);
  const user = await app.login();
  for (const preferences of [
    { voice: 'false' }, { voice: false, quietStart: '24:00' }, { quietEnd: ['06:00'] },
    { language: 'fr' }, { voiceLanguage: 'EN' }, { unknown: true },
  ]) assert.equal((await app.request('/v1/settings', 'PATCH', preferences, user.token)).status, 400);
  assert.equal((await app.request('/v1/me', 'GET', undefined, user.token)).data.settings.voice, true);
  assert.equal((await app.request('/v1/settings', 'PATCH', {
    language: 'am', voiceLanguage: 'ti', quiet: true, quietStart: '22:00', quietEnd: '06:00',
  }, user.token)).status, 200);
  for (const name of [123, null, 'a'.repeat(61), 'Name\nInjected']) {
    assert.equal((await app.request('/v1/me', 'PATCH', { name }, user.token)).status, 400);
  }
  assert.equal((await app.request('/v1/me', 'PATCH', { name: '  ገቢ  ' }, user.token)).status, 200);
  assert.equal((await app.request('/v1/me', 'GET', undefined, user.token)).data.profile.name, 'ገቢ');
});

test('webhooks require exact-body HMAC signatures within the freshness window', async (t) => {
  const app = await fixture(t);
  await app.linked();
  const event = app.payment();
  assert.equal((await app.request('/v1/webhooks/payment', 'POST', event)).status, 401);
  assert.equal((await app.hook(event, { signature: '0'.repeat(64) })).status, 401);
  assert.equal((await app.hook(event, { timestamp: Math.floor(app.now() / 1000) - 301 })).status, 401);
  assert.equal((await app.hook(event, { timestamp: Math.floor(app.now() / 1000) + 301 })).status, 401);
  assert.equal((await app.hook({ ...event, amountMinor: 2000 }, {
    signedBody: JSON.stringify(event),
  })).status, 401);
  assert.equal((await app.hook(event)).status, 201);
});

test('only valid settled ETB credit events with exact minor units and ISO timestamps are accepted', async (t) => {
  const app = await fixture(t);
  const user = await app.linked();
  const invalid = [
    { amountMinor: 0 }, { amountMinor: -1 }, { amountMinor: 10.5 }, { amountMinor: '1025' },
    { amountMinor: Number.MAX_SAFE_INTEGER }, { amountMinor: MAX_AMOUNT_MINOR + 1 },
    { currency: 'USD' }, { status: 'pending' }, { direction: 'debit' }, { bank: 'unknown' },
    { reference: 'x' }, { recipientKey: 12345 }, { recipientKey: 'x' },
    { at: '2026-02-30T00:00:00Z' }, { at: '2026-11-28' }, { at: '0' },
    { at: '2026-11-28T24:00:00Z' }, { at: '2026-11-28T12:00:00+14:30' },
    { at: new Date(app.now() + 60_001).toISOString() },
  ];
  for (const fields of invalid) {
    assert.equal((await app.hook(app.payment(fields))).status, 400, JSON.stringify(fields));
  }
  assert.equal((await app.request('/v1/me', 'GET', undefined, user.token)).data.transactions.length, 0);
  assert.equal((await app.hook(app.payment({ recipientKey: 'cbe:unknown-recipient' }))).status, 404);
  assert.equal((await app.hook(app.payment({ bank: 'telebirr' }))).status, 404);
  assert.equal((await app.hook(app.payment({ amountMinor: 1, at: '2026-11-28T15:00:00+03:00' }))).status, 201);
  assert.equal((await app.hook(app.payment({ reference: 'MAXIMUM-12345', amountMinor: MAX_AMOUNT_MINOR }))).status, 201);
  const rows = (await app.request('/v1/me', 'GET', undefined, user.token)).data.transactions;
  assert.equal(rows.find((row) => row.amountMinor === 1).at, '2026-11-28T12:00:00.000Z');
  assert.equal(rows.find((row) => row.amountMinor === MAX_AMOUNT_MINOR).status, 'verified');
});

test('duplicate payments are idempotent, conflicts reject, and histories remain isolated', async (t) => {
  const app = await fixture(t);
  const a = await app.linked();
  const b = await app.login(PHONE_B);
  const event = app.payment();
  const first = await app.hook(event);
  assert.equal(first.status, 201);
  assert.deepEqual((await app.hook(event)).data, { ok: true, duplicate: true });
  assert.equal((await app.hook({ ...event, amountMinor: 2000 })).status, 409);
  const rows = (await app.request('/v1/me', 'GET', undefined, a.token)).data.transactions;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amountMinor, 1025);
  assert.equal(rows[0].id, first.data.id);
  assert.deepEqual((await app.request('/v1/me', 'GET', undefined, b.token)).data.transactions, []);
});

test('replay protection persists across account deletion, relinking and profile deletion', async (t) => {
  const app = await fixture(t);
  const user = await app.linked();
  const event = app.payment();
  assert.equal((await app.hook(event)).status, 201);
  assert.equal((await app.request('/v1/accounts/' + user.account.id, 'DELETE', undefined, user.token)).status, 200);
  assert.equal((await app.hook(event)).data.duplicate, true);
  const replacement = await app.account(user.token);
  assert.equal((await app.request('/v1/operator/link-account', 'POST', {
    accountId: replacement.id, recipientKey: user.recipientKey,
  }, TEST_OPERATOR)).status, 200);
  assert.equal((await app.hook(event)).data.duplicate, true);
  assert.equal((await app.request('/v1/me', 'GET', undefined, user.token)).data.transactions.length, 1);
  assert.equal((await app.request('/v1/me', 'DELETE', undefined, user.token)).status, 200);
  assert.equal((await app.request('/v1/me', 'GET', undefined, user.token)).status, 401);
  for (const table of ['users', 'accounts', 'payments', 'sessions', 'pushes', 'otp', 'otp_requests']) {
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n, 0, table);
  }
  const receipts = app.db.prepare('SELECT * FROM webhook_receipts').all();
  assert.equal(receipts.length, 1);
  assert.deepEqual(Object.keys(receipts[0]).sort(), ['created', 'event_key', 'payload_hash']);
  assert.match(receipts[0].event_key, /^[a-f0-9]{64}$/);
  assert.match(receipts[0].payload_hash, /^[a-f0-9]{64}$/);
  const recreated = await app.linked();
  assert.notEqual(recreated.profile.id, user.profile.id);
  assert.equal((await app.hook(event)).data.duplicate, true);
  assert.deepEqual((await app.request('/v1/me', 'GET', undefined, recreated.token)).data.transactions, []);
});

test('deleting a user removes all their sessions and push registrations without affecting others', async (t) => {
  const app = await fixture(t);
  const a = await app.login();
  app.advance(60_001);
  const secondSession = await app.login();
  const b = await app.login(PHONE_B);
  assert.equal((await app.request('/v1/push', 'POST', { pushToken: 'ExpoPushToken[synthetic-device-a]' }, a.token)).status, 200);
  assert.equal((await app.request('/v1/push', 'POST', { pushToken: 'ExpoPushToken[synthetic-device-b]' }, b.token)).status, 200);
  assert.equal((await app.request('/v1/me', 'DELETE', undefined, a.token)).status, 200);
  assert.equal((await app.request('/v1/me', 'GET', undefined, secondSession.token)).status, 401);
  assert.equal((await app.request('/v1/me', 'GET', undefined, b.token)).status, 200);
  const pushes = app.db.prepare('SELECT user FROM pushes').all();
  assert.deepEqual(pushes.map((entry) => entry.user), [b.profile.id]);
});

test('pushes are private by default, respect voice preferences, and never repeat on webhook replay', async (t) => {
  const app = await fixture(t);
  const user = await app.linked();
  assert.equal((await app.request('/v1/push', 'POST', { pushToken: 'not-an-expo-token' }, user.token)).status, 400);
  assert.equal((await app.request('/v1/push', 'POST', {
    pushToken: 'ExpoPushToken[synthetic-device-a]',
  }, user.token)).status, 200);
  assert.equal((await app.request('/v1/settings', 'PATCH', { voice: false }, user.token)).status, 200);
  const event = app.payment();
  assert.equal((await app.hook(event)).status, 201);
  await app.outbox.runOnce();
  assert.equal(app.pushes.length, 1);
  assert.equal(app.pushes[0].body, 'Payment received');
  assert.equal(app.pushes[0].sound, null);
  assert.deepEqual(Object.keys(app.pushes[0].data), ['eventId']);
  assert.equal((await app.hook(event)).data.duplicate, true);
  assert.equal(app.pushes.length, 1);
  assert.equal((await app.request('/v1/auth/logout', 'POST', {}, user.token)).status, 200);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM pushes').get().n, 0);
});

test('JSON shape, UTF-8 and size limits reject malformed requests without leaking internals', async (t) => {
  const app = await fixture(t);
  for (const raw of ['null', '[]', '"text"', '{broken']) {
    const response = await app.request('/v1/auth/start', 'POST', undefined, undefined, {}, raw);
    assert.equal(response.status, 400);
    assert.equal(response.data.error, 'Invalid JSON');
  }
  assert.equal((await app.request('/v1/auth/start', 'POST', undefined, undefined, {}, Buffer.from([0xff]))).status, 400);
  assert.equal((await app.request('/v1/auth/start', 'POST', { phone: PHONE_A }, undefined, {
    'Content-Type': 'text/plain',
  })).status, 415);
  assert.equal((await app.request('/v1/auth/start', 'POST', {
    phone: PHONE_A, padding: 'x'.repeat(65_536),
  })).status, 413);
  assert.equal((await app.request('/health')).status, 200);
});

test('CORS grants only the configured browser origin and responses prohibit caching', async (t) => {
  const app = await fixture(t);
  const allowed = await app.request('/health', 'GET', undefined, undefined, {
    Origin: 'https://gebi.example.invalid',
  });
  assert.equal(allowed.headers.get('Access-Control-Allow-Origin'), 'https://gebi.example.invalid');
  assert.equal(allowed.headers.get('Cache-Control'), 'no-store');
  const denied = await app.request('/health', 'GET', undefined, undefined, { Origin: 'https://other.example.invalid' });
  assert.equal(denied.headers.get('Access-Control-Allow-Origin'), null);
});
