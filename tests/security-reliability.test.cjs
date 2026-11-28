'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createGebiServer } = require('../server/index.cjs');
const { loadConfig, requestIdentity } = require('../server/security.cjs');
const { isQuiet } = require('../src/domain.cjs');

const OTP_SECRET = 'SYNTHETIC_OTP_SECRET_FOR_TESTS_ONLY_123456';
const PAYMENT_SECRET = 'SYNTHETIC_PAYMENT_SECRET_TESTS_ONLY_123456';
const OPERATOR_TOKEN = 'SYNTHETIC_OPERATOR_TOKEN_TESTS_ONLY_123456';
const PHONE = '+251912345678';
const OTHER_PHONE = '+251712345678';
const OTP_URL = 'https://otp.example.invalid/send';
const SEND_URL = 'https://exp.host/--/api/v2/push/send';
const RECEIPT_URL = 'https://exp.host/--/api/v2/push/getReceipts';
const reply = (body, status = 200, headers) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', ...headers },
});

function productionEnv(file) {
  return {
    NODE_ENV: 'production', DB_PATH: file,
    PUBLIC_API_ORIGIN: 'https://gebi.example.invalid',
    TRUSTED_PROXY_IPS: '127.0.0.1,::1',
    OTP_SECRET, PAYMENT_WEBHOOK_SECRET: PAYMENT_SECRET, OPERATOR_TOKEN,
    OTP_PROVIDER_URL: OTP_URL, OTP_PROVIDER_TOKEN: 'SYNTHETIC_PROVIDER_TOKEN',
    EXPO_ACCESS_TOKEN: 'SYNTHETIC_EXPO_TOKEN',
  };
}

async function fixture(t, options = {}) {
  let now = options.time ?? Date.UTC(2026, 10, 28, 12);
  let nextTicket = 0;
  const codes = [];
  const sends = [];
  const receipts = [];
  const behavior = { send: null, receipt: null };
  const app = createGebiServer({
    env: {
      DB_PATH: options.file || ':memory:',
      OTP_SECRET, PAYMENT_WEBHOOK_SECRET: PAYMENT_SECRET, OPERATOR_TOKEN,
      OTP_PROVIDER_URL: OTP_URL, OTP_PROVIDER_TOKEN: 'SYNTHETIC_PROVIDER_TOKEN',
      EXPO_ACCESS_TOKEN: 'SYNTHETIC_EXPO_TOKEN',
      ...options.env,
    },
    clock: () => now,
    startWorkers: false,
    fetchImpl: async (url, request) => {
      const body = JSON.parse(request.body);
      if (String(url) === OTP_URL) {
        codes.push(body);
        return reply({ accepted: true }, 202);
      }
      assert.equal(request.redirect, 'error');
      if (String(url) === SEND_URL) {
        sends.push(body);
        if (behavior.send) return behavior.send(body, request);
        return reply({ data: body.map(() => ({ status: 'ok', id: 'ticket-' + (++nextTicket) })) });
      }
      assert.equal(String(url), RECEIPT_URL, 'Unexpected external request blocked by test adapter');
      receipts.push(body);
      if (behavior.receipt) return behavior.receipt(body, request);
      return reply({ data: Object.fromEntries(body.ids.map((id) => [id, { status: 'ok' }])) });
    },
  });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port;
  async function request(route, method = 'GET', body, token, headers = {}) {
    const response = await fetch(base + route, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, data: text ? JSON.parse(text) : null, headers: response.headers };
  }
  async function login(phone = PHONE, deviceLabel = 'Synthetic device') {
    const start = await request('/v1/auth/start', 'POST', { phone });
    assert.equal(start.status, 200, JSON.stringify(start.data));
    const result = await request('/v1/auth/verify', 'POST', {
      challenge: start.data.challenge, code: codes.at(-1).code, deviceLabel,
    });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data;
  }
  async function linked({ phone = PHONE, push = true } = {}) {
    const user = await login(phone);
    const result = await request('/v1/accounts', 'POST', {
      bank: 'cbe', nickname: 'Synthetic account', last4: '1234',
    }, user.token);
    assert.equal(result.status, 201);
    const recipientKey = 'cbe:synthetic-' + user.profile.id;
    assert.equal((await request('/v1/operator/link-account', 'POST', {
      accountId: result.data.account.id, recipientKey,
    }, OPERATOR_TOKEN)).status, 200);
    const pushToken = 'ExpoPushToken[synthetic-' + user.profile.id + ']';
    if (push) assert.equal((await request('/v1/push', 'POST', { pushToken }, user.token)).status, 200);
    return { ...user, account: result.data.account, recipientKey, pushToken };
  }
  async function payment(user, overrides = {}) {
    const body = {
      bank: 'cbe', recipientKey: user.recipientKey,
      reference: 'PAY-' + crypto.randomUUID(), amountMinor: 1250,
      currency: 'ETB', status: 'settled', direction: 'credit',
      at: new Date(now).toISOString(), ...overrides,
    };
    const stamp = String(Math.floor(now / 1000));
    const signature = crypto.createHmac('sha256', PAYMENT_SECRET).update(stamp + '.' + JSON.stringify(body)).digest('hex');
    const result = await request('/v1/webhooks/payment', 'POST', body, undefined, {
      'x-gebi-timestamp': stamp, 'x-gebi-signature': signature,
    });
    return { ...result, event: body };
  }
  function seedPayments(user, count, overrides = {}) {
    app.db.exec('BEGIN IMMEDIATE');
    try {
      let sequence = app.db.prepare('SELECT last FROM payment_sequences WHERE user = ?').get(user.profile.id)?.last || 0;
      for (let index = 0; index < count; index += 1) {
        sequence += 1;
        const values = {
          id: crypto.randomUUID(), bank: 'cbe', reference: 'BULK-' + sequence,
          amountMinor: 100, at: new Date(now).toISOString(), ...overrides,
        };
        app.db.prepare('INSERT INTO payments(id,user,account,bank,reference,amountMinor,at,sequence,received_at) VALUES(?,?,?,?,?,?,?,?,?)')
          .run(values.id, user.profile.id, user.account.id, values.bank, values.reference, values.amountMinor, values.at, sequence, now);
      }
      app.db.prepare('INSERT INTO payment_sequences(user,last) VALUES(?,?) ON CONFLICT(user) DO UPDATE SET last = excluded.last')
        .run(user.profile.id, sequence);
      app.db.exec('COMMIT');
    } catch (error) {
      app.db.exec('ROLLBACK');
      throw error;
    }
  }
  return {
    ...app, request, login, linked, payment, seedPayments, behavior, sends, receipts,
    now: () => now,
    advance: (milliseconds) => { now += milliseconds; },
    jobs: () => app.db.prepare('SELECT * FROM notification_outbox ORDER BY created,id').all(),
  };
}

test('production startup rejects missing credentials, shared secrets, insecure origins and transient storage', () => {
  const valid = productionEnv('/tmp/synthetic-production.sqlite');
  assert.equal(loadConfig(valid).production, true);
  for (const name of [
    'OTP_SECRET', 'PAYMENT_WEBHOOK_SECRET', 'OPERATOR_TOKEN', 'OTP_PROVIDER_TOKEN',
    'EXPO_ACCESS_TOKEN', 'PUBLIC_API_ORIGIN', 'TRUSTED_PROXY_IPS', 'DB_PATH',
  ]) assert.throws(() => loadConfig({ ...valid, [name]: '' }));
  assert.throws(() => loadConfig({ ...valid, PAYMENT_WEBHOOK_SECRET: OTP_SECRET }));
  assert.throws(() => loadConfig({ ...valid, OTP_SECRET: 'short' }));
  assert.throws(() => loadConfig({ ...valid, DB_PATH: ':memory:' }));
  assert.throws(() => loadConfig({ ...valid, OTP_PROVIDER_URL: 'http://adapter.example.invalid' }));
  assert.throws(() => loadConfig({ ...valid, PUBLIC_API_ORIGIN: 'https://example.invalid/path' }));
  assert.throws(() => loadConfig({ ...valid, WEB_ORIGIN: 'http://example.invalid' }));
  assert.throws(() => loadConfig({ ...valid, TRUSTED_PROXY_IPS: '0.0.0.0/0' }));
  assert.throws(() => loadConfig({ ...valid, SESSION_IDLE_SECONDS: '1000000' }));
  assert.throws(() => loadConfig({ ...valid, PUSH_WORKER_INTERVAL_MS: '0' }));
});

test('forwarded client addresses are trusted only from explicit peers and cannot bypass the edge', () => {
  const config = loadConfig({ TRUSTED_PROXY_IPS: '127.0.0.1,192.0.2.5' });
  const identity = (peer, headers) => requestIdentity({ socket: { remoteAddress: peer }, headers }, config);
  assert.deepEqual(identity('203.0.113.5', {
    'x-forwarded-for': '198.51.100.4', 'x-forwarded-proto': 'https',
  }), { ip: '203.0.113.5', secure: false });
  assert.deepEqual(identity('::ffff:127.0.0.1', {
    'x-forwarded-for': '198.51.100.99,203.0.113.9', 'x-forwarded-proto': 'https',
  }), { ip: '203.0.113.9', secure: true });
  assert.deepEqual(identity('127.0.0.1', {
    'x-forwarded-for': '198.51.100.99,192.0.2.5', 'x-forwarded-proto': 'https',
  }), { ip: '198.51.100.99', secure: true });
  assert.throws(() => identity('127.0.0.1', { 'x-forwarded-for': 'garbage' }));
  assert.throws(() => identity('127.0.0.1', { 'x-forwarded-proto': 'https,http' }));
});

test('production health remains available locally while insecure API requests fail closed', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gebi-prod-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'state.sqlite');
  const app = await fixture(t, { file, env: productionEnv(file) });
  assert.equal((await app.request('/health')).status, 200);
  assert.equal((await app.request('/v1/me')).status, 426);
  assert.equal((await app.request('/v1/me', 'GET', undefined, undefined, {
    'x-forwarded-proto': 'https',
  })).status, 400);
  const protectedResponse = await app.request('/v1/me', 'GET', undefined, undefined, {
    'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.50',
  });
  assert.equal(protectedResponse.status, 401);
  assert.equal(protectedResponse.headers.get('Strict-Transport-Security'), 'max-age=31536000');
  assert.match(protectedResponse.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
  assert.equal(protectedResponse.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(protectedResponse.headers.get('X-Frame-Options'), 'DENY');
  await app.close();
});

test('request throttles survive restart and provide Retry-After without storing plain IP addresses', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gebi-rate-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'state.sqlite');
  const first = await fixture(t, { file, env: { RATE_LIMIT_PER_MINUTE: '30' } });
  for (let index = 0; index < 30; index += 1) assert.equal((await first.request('/health')).status, 200);
  await first.close();
  const second = await fixture(t, { file, time: first.now(), env: { RATE_LIMIT_PER_MINUTE: '30' } });
  const limited = await second.request('/health');
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '60');
  assert.match(second.db.prepare('SELECT key FROM rate_limits').get().key, /^[a-f0-9]{64}$/);
  second.advance(60_001);
  assert.equal((await second.request('/health')).status, 200);
  await second.close();
});

test('event cursors drain more than 500 receipts, isolate users and include delayed provider events', async (t) => {
  const app = await fixture(t);
  const user = await app.linked({ push: false });
  app.seedPayments(user, 625);
  const snapshot = await app.request('/v1/me', 'GET', undefined, user.token);
  assert.equal(snapshot.data.transactions.length, 500);
  assert.equal(snapshot.data.historyLimited, true);
  assert.equal(snapshot.data.eventCursor, '625');
  assert.equal(snapshot.data.settings.timeZone, 'Africa/Addis_Ababa');
  let cursor = '0';
  const ids = [];
  let page;
  do {
    page = await app.request('/v1/events?after=' + cursor + '&limit=100', 'GET', undefined, user.token);
    assert.equal(page.status, 200);
    ids.push(...page.data.transactions.map((entry) => entry.id));
    cursor = page.data.nextCursor;
  } while (page.data.hasMore);
  assert.equal(ids.length, 625);
  assert.equal(new Set(ids).size, 625);
  assert.equal(cursor, '625');
  const oldAt = new Date(app.now() - 86_400_000).toISOString();
  app.advance(60_001);
  assert.equal((await app.payment(user, { reference: 'DELAYED-REFERENCE', at: oldAt })).status, 201);
  const delayed = await app.request('/v1/events?after=625', 'GET', undefined, user.token);
  assert.equal(delayed.data.transactions.length, 1);
  assert.equal(delayed.data.transactions[0].at, oldAt);
  assert.equal(delayed.data.transactions[0].receivedAt, new Date(app.now()).toISOString());
  assert.equal(delayed.data.nextCursor, '626');
  const other = await app.login(OTHER_PHONE);
  assert.deepEqual((await app.request('/v1/events?after=0', 'GET', undefined, other.token)).data.transactions, []);
  assert.equal((await app.request('/v1/events?after=999999', 'GET', undefined, user.token)).status, 409);
  for (const query of ['after=-1', 'after=1e2', 'limit=0', 'limit=999', 'after=9007199254740992']) {
    assert.equal((await app.request('/v1/events?' + query, 'GET', undefined, user.token)).status, 400);
  }
});

test('event cursor and queued delivery survive a server restart without replaying the payment', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gebi-outbox-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'state.sqlite');
  const first = await fixture(t, { file });
  const user = await first.linked();
  const payment = await first.payment(user, { reference: 'RESTART-REFERENCE' });
  assert.equal(payment.status, 201);
  assert.equal(first.jobs().length, 1);
  assert.equal(first.jobs()[0].state, 'queued');
  await first.close();
  const second = await fixture(t, { file, time: first.now() });
  assert.equal((await second.request('/v1/me', 'GET', undefined, user.token)).data.eventCursor, '1');
  assert.equal((await second.payment(user, payment.event)).data.duplicate, true);
  assert.equal(second.jobs().length, 1);
  await second.outbox.runOnce();
  assert.equal(second.sends.length, 1);
  assert.equal(second.jobs()[0].state, 'submitted');
  assert.equal(second.jobs()[0].attempts, 1);
  await second.close();
});

test('history totals cover all matching rows and use Ethiopian day boundaries', async (t) => {
  const app = await fixture(t, { time: Date.UTC(2026, 10, 28, 0, 30) });
  const user = await app.linked({ push: false });
  app.seedPayments(user, 625);
  app.seedPayments(user, 1, { reference: 'BOUNDARY-PRIOR', at: '2026-11-27T20:59:59.000Z', amountMinor: 900 });
  app.seedPayments(user, 1, { reference: 'BOUNDARY_TODAY', at: '2026-11-27T21:00:00.000Z', amountMinor: 200 });
  let page = await app.request('/v1/transactions?period=today&limit=50', 'GET', undefined, user.token);
  assert.equal(page.status, 200);
  assert.equal(page.data.transactions.length, 50);
  assert.equal(page.data.hasMore, true);
  assert.deepEqual(page.data.summary, { amountMinor: 62700, count: 626 });
  assert.deepEqual(page.data.dailyTotals, [{ date: '2026-11-28', amountMinor: 62700, count: 626 }]);
  assert.equal(page.data.timeZone, 'Africa/Addis_Ababa');
  const seen = [...page.data.transactions];
  while (page.data.hasMore) {
    page = await app.request('/v1/transactions?period=today&limit=100&before=' + page.data.nextCursor, 'GET', undefined, user.token);
    assert.equal(page.data.summary.count, 626);
    seen.push(...page.data.transactions);
  }
  assert.equal(seen.length, 626);
  assert.equal(new Set(seen.map((entry) => entry.id)).size, 626);
  const literal = await app.request('/v1/transactions?period=today&q=_', 'GET', undefined, user.token);
  assert.deepEqual(literal.data.summary, { amountMinor: 200, count: 1 });
  const bankSearch = await app.request('/v1/transactions?period=today&q=Commercial', 'GET', undefined, user.token);
  assert.equal(bankSearch.data.summary.count, 626);
  assert.equal((await app.request('/v1/transactions?period=today&bank=telebirr', 'GET', undefined, user.token)).data.summary.count, 0);
  const week = await app.request('/v1/transactions?period=week', 'GET', undefined, user.token);
  assert.equal(week.data.summary.count, 627);
  assert.equal(week.data.dailyTotals.length, 7);
  assert.equal((await app.request('/v1/transactions?period=invalid', 'GET', undefined, user.token)).status, 400);
});

test('sessions expose revocable identifiers without bearer digests, and revocation is owner-scoped', async (t) => {
  const app = await fixture(t);
  const first = await app.login(PHONE, 'Front counter');
  app.advance(60_001);
  const second = await app.login(PHONE, 'Spare phone');
  const other = await app.login(OTHER_PHONE, 'Different owner');
  const listed = await app.request('/v1/sessions', 'GET', undefined, first.token);
  assert.equal(listed.data.sessions.length, 2);
  const remote = listed.data.sessions.find((entry) => !entry.current);
  assert.equal(remote.deviceLabel, 'Spare phone');
  assert.equal('digest' in remote, false);
  assert.equal('token' in remote, false);
  assert.equal((await app.request('/v1/sessions/' + remote.id, 'DELETE', undefined, other.token)).status, 404);
  assert.equal((await app.request('/v1/sessions/' + remote.id, 'DELETE', undefined, first.token)).status, 200);
  assert.equal((await app.request('/v1/me', 'GET', undefined, second.token)).status, 401);
  assert.equal((await app.request('/v1/me', 'GET', undefined, first.token)).status, 200);
  const current = listed.data.sessions.find((entry) => entry.current);
  assert.equal((await app.request('/v1/sessions/' + current.id, 'DELETE', undefined, first.token)).status, 200);
  assert.equal((await app.request('/v1/me', 'GET', undefined, first.token)).status, 401);
});

test('idle session expiry is server enforced even before its absolute expiry', async (t) => {
  const app = await fixture(t, { env: { SESSION_IDLE_SECONDS: '300', SESSION_ABSOLUTE_SECONDS: '3600' } });
  const user = await app.login();
  app.advance(240_000);
  assert.equal((await app.request('/v1/me', 'GET', undefined, user.token)).status, 200);
  app.advance(300_000);
  assert.equal((await app.request('/v1/me', 'GET', undefined, user.token)).status, 401);
});

test('notification outbox retries temporary failures, then records provider acceptance rather than device delivery', async (t) => {
  const app = await fixture(t);
  const user = await app.linked();
  assert.equal((await app.payment(user)).status, 201);
  let calls = 0;
  app.behavior.send = (messages) => {
    calls += 1;
    if (calls === 1) return reply({ errors: [{ code: 'TOO_MANY_REQUESTS' }] }, 429, { 'Retry-After': '30' });
    return reply({ data: messages.map(() => ({ status: 'ok', id: 'retry-ticket' })) });
  };
  await app.outbox.runOnce();
  let job = app.jobs()[0];
  assert.equal(job.state, 'queued');
  assert.equal(job.attempts, 1);
  assert.ok(job.next_attempt >= app.now() + 30_000);
  await app.outbox.runOnce();
  assert.equal(app.sends.length, 1);
  app.advance(job.next_attempt - app.now() + 1);
  await app.outbox.runOnce();
  job = app.jobs()[0];
  assert.equal(job.state, 'submitted');
  assert.equal(job.attempts, 2);
  let service = (await app.request('/v1/health', 'GET', undefined, user.token)).data;
  assert.equal(service.notifications.pending, 1);
  assert.equal(service.notifications.lastProviderAcceptedAt, null);
  assert.equal(app.receipts.length, 0);
  app.advance(15 * 60_000);
  await app.outbox.runOnce();
  assert.equal(app.jobs()[0].state, 'provider_accepted');
  assert.equal(app.jobs()[0].last_error, null);
  assert.equal(app.jobs()[0].failed_at, null);
  service = (await app.request('/v1/health', 'GET', undefined, user.token)).data;
  assert.equal(service.notifications.pending, 0);
  assert.equal(service.notifications.failed, 0);
  assert.equal(service.notifications.lastProviderAcceptedAt, new Date(app.now()).toISOString());
  assert.equal('delivered' in service.notifications, false);
  assert.deepEqual(Object.keys(app.sends.at(-1)[0].data), ['eventId']);
});

test('network failures retry and permanent push errors remain visible as failures', async (t) => {
  const app = await fixture(t);
  const user = await app.linked();
  await app.payment(user);
  app.behavior.send = () => { throw new Error('Synthetic network interruption'); };
  await app.outbox.runOnce();
  let job = app.jobs()[0];
  assert.equal(job.state, 'queued');
  assert.equal(job.last_error, 'PushNetworkError');
  assert.equal(job.failed_at, null);
  app.advance(job.next_attempt - app.now() + 1);
  app.behavior.send = (messages) => reply({ data: messages.map(() => ({
    status: 'error', details: { error: 'InvalidCredentials' },
  })) });
  await app.outbox.runOnce();
  job = app.jobs()[0];
  assert.equal(job.state, 'failed');
  assert.equal(job.last_error, 'InvalidCredentials');
  assert.equal(job.failed_at, app.now());
  assert.equal((await app.request('/v1/health', 'GET', undefined, user.token)).data.notifications.failed, 1);
});

test('DeviceNotRegistered in a receipt removes the token and stops subsequent pushes', async (t) => {
  const app = await fixture(t);
  const user = await app.linked();
  await app.payment(user);
  await app.outbox.runOnce();
  app.advance(15 * 60_000);
  app.behavior.receipt = ({ ids }) => reply({ data: Object.fromEntries(ids.map((id) => [
    id, { status: 'error', details: { error: 'DeviceNotRegistered' } },
  ])) });
  await app.outbox.runOnce();
  assert.equal(app.jobs()[0].state, 'failed');
  assert.equal(app.jobs()[0].token, null);
  assert.equal(app.jobs()[0].failed_at, app.now());
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM pushes').get().n, 0);
  const service = (await app.request('/v1/health', 'GET', undefined, user.token)).data;
  assert.equal(service.currentSessionPushRegistered, false);
  assert.equal(service.notifications.failed, 1);
  await app.payment(user);
  assert.equal(app.jobs().length, 1);
});

test('token rejection in a batch cannot be overwritten by a later successful ticket for that token', async (t) => {
  const app = await fixture(t);
  const user = await app.linked();
  await app.payment(user);
  await app.payment(user);
  app.behavior.send = () => reply({ data: [
    { status: 'error', details: { error: 'DeviceNotRegistered' } },
    { status: 'ok', id: 'later-ticket' },
  ] });
  await app.outbox.runOnce();
  assert.deepEqual(app.jobs().map((job) => job.state), ['failed', 'failed']);
  assert.equal(app.jobs().every((job) => job.token === null), true);
  assert.equal(app.jobs().every((job) => job.failed_at === app.now()), true);
});

test('missing receipts are checked again without resending and eventually expire explicitly', async (t) => {
  const app = await fixture(t);
  const user = await app.linked();
  await app.payment(user);
  await app.outbox.runOnce();
  app.behavior.receipt = () => reply({ data: {} });
  app.advance(15 * 60_000);
  await app.outbox.runOnce();
  assert.equal(app.jobs()[0].state, 'submitted');
  assert.equal(app.jobs()[0].last_error, 'ReceiptUnavailable');
  assert.equal(app.sends.length, 1);
  app.advance(24 * 3_600_000);
  await app.outbox.runOnce();
  assert.equal(app.jobs()[0].state, 'failed');
  assert.equal(app.sends.length, 1);
  const failedAt = app.now();
  assert.equal(app.jobs()[0].failed_at, failedAt);
  assert.ok(app.jobs()[0].created < failedAt - 24 * 3_600_000);
  assert.equal((await app.request('/v1/operator/readiness', 'GET', undefined, OPERATOR_TOKEN)).data.failedLast24h, 1);
  app.advance(24 * 3_600_000 + 1);
  await app.outbox.runOnce();
  assert.equal(app.jobs()[0].failed_at, failedAt);
  assert.equal((await app.request('/v1/operator/readiness', 'GET', undefined, OPERATOR_TOKEN)).data.failedLast24h, 0);
});

test('outbox migration preserves legacy jobs without inventing failure times', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gebi-outbox-migration-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'state.sqlite');
  const first = await fixture(t, { file });
  const user = await first.linked();
  await first.payment(user);
  first.behavior.send = () => reply({}, 400);
  await first.outbox.runOnce();
  const original = first.jobs()[0];
  assert.equal(original.state, 'failed');
  // Reconstruct the schema immediately before failed_at was introduced.
  first.db.exec('ALTER TABLE notification_outbox DROP COLUMN failed_at');
  await first.close();

  const second = await fixture(t, { file, time: first.now() + 1000 });
  const legacy = second.jobs()[0];
  assert.equal(legacy.id, original.id);
  assert.equal(legacy.state, 'failed');
  assert.equal(legacy.failed_at, null);
  assert.equal((await second.request('/v1/operator/readiness', 'GET', undefined, OPERATOR_TOKEN)).data.failedLast24h, 0);
  await second.payment(user);
  second.behavior.send = () => reply({}, 400);
  await second.outbox.runOnce();
  const newFailure = second.jobs().find((job) => job.id !== legacy.id);
  assert.equal(newFailure.failed_at, second.now());
  await second.close();

  const third = await fixture(t, { file, time: second.now() + 1000 });
  assert.equal(third.jobs().find((job) => job.id === legacy.id).failed_at, null);
  assert.equal(third.jobs().find((job) => job.id === newFailure.id).failed_at, newFailure.failed_at);
  assert.equal((await third.request('/v1/operator/readiness', 'GET', undefined, OPERATOR_TOKEN)).data.failedLast24h, 1);
});

test('session-scoped token replacement and withdrawal cancel only that session pending work', async (t) => {
  const app = await fixture(t);
  const a = await app.linked();
  const b = await app.linked({ phone: OTHER_PHONE });
  await app.payment(a);
  await app.payment(b);
  assert.equal(app.jobs().length, 2);
  const replacement = 'ExpoPushToken[replacement-synthetic-device]';
  assert.equal((await app.request('/v1/push', 'POST', { pushToken: replacement }, a.token)).status, 200);
  assert.equal(app.jobs().length, 1);
  assert.equal(app.jobs()[0].user, b.profile.id);
  let service = (await app.request('/v1/health', 'GET', undefined, a.token)).data;
  assert.equal(service.currentSessionPushRegistered, true);
  assert.equal((await app.request('/v1/push', 'DELETE', undefined, a.token)).status, 200);
  service = (await app.request('/v1/health', 'GET', undefined, a.token)).data;
  assert.equal(service.currentSessionPushRegistered, false);
  assert.equal(app.jobs().length, 1);
  await app.outbox.runOnce();
  assert.equal(app.sends[0][0].to, b.pushToken);
});

test('silent channels and foreground quiet-hour decisions use the same Ethiopia time zone', async (t) => {
  const app = await fixture(t, { time: Date.UTC(2026, 10, 28, 20) }); // 23:00 Addis Ababa.
  const user = await app.linked();
  const settings = {
    voice: true, quiet: true, quietStart: '22:00', quietEnd: '06:00',
    timeZone: 'Africa/Addis_Ababa',
  };
  assert.equal((await app.request('/v1/settings', 'PATCH', settings, user.token)).status, 200);
  await app.payment(user);
  await app.outbox.runOnce();
  assert.equal(app.sends[0][0].channelId, 'payments-silent');
  assert.equal(app.sends[0][0].sound, null);
  assert.equal(isQuiet(settings, new Date(app.now())), true);
  assert.equal(isQuiet(settings, new Date(Date.UTC(2026, 10, 29, 3))), false); // 06:00 Addis Ababa.
  assert.equal((await app.request('/v1/settings', 'PATCH', { timeZone: 'UTC' }, user.token)).status, 400);
});

test('expired sessions cascade token and queued-job cleanup before the worker can send', async (t) => {
  const app = await fixture(t, { env: { SESSION_IDLE_SECONDS: '300', SESSION_ABSOLUTE_SECONDS: '3600' } });
  const user = await app.linked();
  await app.payment(user);
  assert.equal(app.jobs().length, 1);
  app.advance(300_000);
  await app.outbox.runOnce();
  assert.equal(app.sends.length, 0);
  assert.equal(app.jobs().length, 0);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM pushes').get().n, 0);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
  assert.equal((await app.request('/v1/me', 'GET', undefined, user.token)).status, 401);
});

test('a rejected mixed push batch is isolated so one bad token cannot fail other recipients', async (t) => {
  const app = await fixture(t);
  const good = await app.linked();
  const bad = await app.linked({ phone: OTHER_PHONE });
  await app.payment(good);
  await app.payment(bad);
  app.behavior.send = (messages) => {
    if (messages.length > 1 || messages[0].to === bad.pushToken) return reply({ errors: [] }, 400);
    return reply({ data: [{ status: 'ok', id: 'isolated-good-ticket' }] });
  };
  await app.outbox.runOnce();
  assert.equal(app.jobs().every((job) => job.state === 'queued' && job.isolate === 1), true);
  app.advance(Math.max(...app.jobs().map((job) => job.next_attempt)) - app.now() + 1);
  await app.outbox.runOnce();
  await app.outbox.runOnce();
  const jobs = app.jobs();
  assert.equal(jobs.find((job) => job.user === good.profile.id).state, 'submitted');
  assert.equal(jobs.find((job) => job.user === bad.profile.id).state, 'failed');
  assert.equal(app.sends.slice(1).every((messages) => messages.length === 1), true);
});
