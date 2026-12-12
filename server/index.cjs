'use strict';

// Node 22.13+. This API accepts trusted normalized events, never banking credentials.
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { isUtf8 } = require('node:buffer');
const { DatabaseSync } = require('node:sqlite');
const { BANKS, phoneNumber, validAmount } = require('../src/domain.cjs');
const { loadConfig, requestIdentity, applySecurityHeaders } = require('./security.cjs');
const { createPushOutbox } = require('./push-outbox.cjs');
const { auditEvent, eventFor, readiness } = require('./observability.cjs');
const { createSaasService } = require('./saas.cjs');

const BODY_LIMIT = 65_536;
const OTP_LIFETIME = 5 * 60_000;
const SESSION_LIFETIME = 30 * 86_400_000;
const MIN_SECRET_LENGTH = 32;
const SECRET_KEYS = new Set(['OTP_SECRET', 'PAYMENT_WEBHOOK_SECRET', 'OPERATOR_TOKEN']);
const RECIPIENT = /^[A-Za-z0-9:_-]{8,160}$/;
const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DEFAULT_SETTINGS = {
  hideAmount: true, voice: true, quiet: false, enabled: true, overlay: false,
  quietStart: '22:00', quietEnd: '06:00', language: 'en', voiceLanguage: 'en',
  timeZone: 'Africa/Addis_Ababa',
};

const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const mac = (key, value) => crypto.createHmac('sha256', key).update(value).digest('hex');
const problem = (status, message) => Object.assign(new Error(message), { status });

function equal(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function requireValue(condition, message = 'Invalid input') {
  if (!condition) throw problem(400, message);
}

function publicProfile(user) {
  return { id: user.id, phone: user.phone, name: user.name };
}

function publicAccount(account) {
  return {
    id: account.id, bank: account.bank, nickname: account.nickname,
    last4: account.last4, linked: !!account.recipient,
  };
}

function userSettings(user) {
  return { ...DEFAULT_SETTINGS, ...JSON.parse(user.settings) };
}

function validateAccount(data) {
  requireValue(BANKS.some((bank) => bank.id === data.bank)
    && typeof data.nickname === 'string'
    && data.nickname.trim().length >= 1 && data.nickname.trim().length <= 50
    && !/[\u0000-\u001f\u007f]/.test(data.nickname)
    && typeof data.last4 === 'string' && /^\d{4}$/.test(data.last4), 'Invalid account details');
  return [data.bank, data.nickname.trim(), data.last4];
}

function validateSettings(data) {
  const result = {};
  const allowed = Object.keys(DEFAULT_SETTINGS);
  requireValue(Object.keys(data).every((key) => allowed.includes(key)), 'Unknown preference');
  for (const [key, value] of Object.entries(data)) {
    if (['hideAmount', 'voice', 'quiet', 'enabled', 'overlay'].includes(key)) {
      requireValue(typeof value === 'boolean', 'Invalid preference');
    } else if (['quietStart', 'quietEnd'].includes(key)) {
      requireValue(typeof value === 'string' && CLOCK_TIME.test(value), 'Invalid quiet hours');
    } else if (key === 'timeZone') {
      requireValue(value === 'Africa/Addis_Ababa', 'Unsupported service time zone');
    } else {
      requireValue(['en', 'am', 'ti'].includes(value), 'Unsupported language');
    }
    result[key] = value;
  }
  return result;
}

function paymentTime(value, now) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-](\d{2}):(\d{2}))$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1]
    || Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6]) > 59
    || (match[8] !== 'Z' && (Number(match[9]) > 14 || Number(match[10]) > 59
      || (Number(match[9]) === 14 && Number(match[10]) !== 0)))) return null;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) && milliseconds <= now + 60_000
    ? new Date(milliseconds).toISOString() : null;
}

async function readBody(request) {
  const type = String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type && type !== 'application/json') throw problem(415, 'JSON body required');
  if (Number(request.headers['content-length'] || 0) > BODY_LIMIT) {
    request.resume();
    throw problem(413, 'Body too large');
  }
  const raw = await new Promise((resolve, reject) => {
    let size = 0;
    let failed = false;
    const chunks = [];
    request.on('data', (chunk) => {
      if (failed) return;
      size += chunk.length;
      if (size > BODY_LIMIT) {
        failed = true;
        chunks.length = 0;
        reject(problem(413, 'Body too large'));
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (!failed) resolve(Buffer.concat(chunks));
    });
    request.on('error', () => reject(problem(400, 'Incomplete request body')));
    request.on('aborted', () => reject(problem(400, 'Incomplete request body')));
  });
  try {
    if (!isUtf8(raw)) throw new Error('Invalid UTF-8');
    const data = raw.length ? JSON.parse(raw.toString('utf8')) : {};
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Object required');
    return { raw, data };
  } catch {
    throw problem(400, 'Invalid JSON');
  }
}

function createGebiServer({ env = process.env, fetchImpl = globalThis.fetch, clock = Date.now, startWorkers = true } = {}) {
  const config = loadConfig(env);
  const databaseFile = config.DB_PATH || 'server/gebi.sqlite';
  if (databaseFile !== ':memory:') fs.mkdirSync(path.dirname(databaseFile), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(databaseFile);
  if (databaseFile !== ':memory:') fs.chmodSync(databaseFile, 0o600);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec([
    "CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, phone TEXT UNIQUE NOT NULL, name TEXT NOT NULL DEFAULT '', settings TEXT NOT NULL DEFAULT '{}');",
    'CREATE TABLE IF NOT EXISTS otp(id TEXT PRIMARY KEY, phone TEXT NOT NULL, digest TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);',
    'CREATE TABLE IF NOT EXISTS otp_requests(phone TEXT NOT NULL, created INTEGER NOT NULL);',
    'CREATE TABLE IF NOT EXISTS sessions(digest TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);',
    'CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, bank TEXT NOT NULL, nickname TEXT NOT NULL, last4 TEXT NOT NULL, recipient TEXT UNIQUE);',
    'CREATE TABLE IF NOT EXISTS payments(id TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, account TEXT REFERENCES accounts(id) ON DELETE SET NULL, bank TEXT NOT NULL, reference TEXT NOT NULL, amountMinor INTEGER NOT NULL, at TEXT NOT NULL, UNIQUE(user,bank,reference));',
    'CREATE TABLE IF NOT EXISTS pushes(token TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, session TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE);',
    // These replay hashes have no user/account foreign key and contain no raw account or payment details.
    // They survive account deletion so an old signed event cannot become a new receipt after relinking.
    'CREATE TABLE IF NOT EXISTS webhook_receipts(event_key TEXT PRIMARY KEY, payload_hash TEXT NOT NULL, created INTEGER NOT NULL);',
    'CREATE TABLE IF NOT EXISTS payment_sequences(user TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, last INTEGER NOT NULL);',
    'CREATE TABLE IF NOT EXISTS rate_limits(key TEXT PRIMARY KEY, count INTEGER NOT NULL, window_end INTEGER NOT NULL);',
    'CREATE INDEX IF NOT EXISTS rate_limits_expiry ON rate_limits(window_end);',
    'CREATE INDEX IF NOT EXISTS payments_user ON payments(user,at);',
    'CREATE INDEX IF NOT EXISTS otp_phone ON otp(phone,created);',
    'CREATE INDEX IF NOT EXISTS otp_requests_phone ON otp_requests(phone,created);',
  ].join('\n'));

  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const transaction = (action) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = action();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };


  // Additive migrations keep an existing development database usable.
  function ensureColumn(table, name, declaration) {
    if (!all('PRAGMA table_info(' + table + ')').some((column) => column.name === name)) {
      db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + name + ' ' + declaration);
    }
  }
  transaction(() => {
    ensureColumn('otp', 'pending_name', "TEXT NOT NULL DEFAULT ''");
    ensureColumn('sessions', 'id', 'TEXT');
    ensureColumn('sessions', 'created', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn('sessions', 'last_seen', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn('sessions', 'device_label', "TEXT NOT NULL DEFAULT ''");
    ensureColumn('payments', 'sequence', 'INTEGER');
    ensureColumn('payments', 'received_at', 'INTEGER');
    for (const session of all('SELECT digest,expires FROM sessions WHERE id IS NULL')) {
      run('UPDATE sessions SET id = ?, created = ?, last_seen = ? WHERE digest = ?',
        crypto.randomUUID(), Math.max(0, session.expires - SESSION_LIFETIME), clock(), session.digest);
    }
    for (const user of all('SELECT DISTINCT user FROM payments')) {
      let last = one('SELECT COALESCE(MAX(sequence),0) AS last FROM payments WHERE user = ?', user.user).last;
      for (const payment of all('SELECT id FROM payments WHERE user = ? AND sequence IS NULL ORDER BY rowid', user.user)) {
        last += 1;
        run('UPDATE payments SET sequence = ?, received_at = ? WHERE id = ?', last, clock(), payment.id);
      }
      run('INSERT INTO payment_sequences(user,last) VALUES(?,?) ON CONFLICT(user) DO UPDATE SET last = MAX(last,excluded.last)', user.user, last);
    }
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS sessions_public_id ON sessions(id);');
    db.exec('CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);');
    db.exec('CREATE INDEX IF NOT EXISTS sessions_idle ON sessions(last_seen);');
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS payments_sequence ON payments(user,sequence);');
  });
  const outbox = createPushOutbox({ db, config, fetchImpl, clock, transaction });
  const saas = createSaasService({ db, env, fetchImpl, clock, transaction });

  function eventCursor(userId) {
    return String(one('SELECT last FROM payment_sequences WHERE user = ?', userId)?.last || 0);
  }

  function publicEvent(payment) {
    return {
      id: payment.id, bank: payment.bank, reference: payment.reference,
      amountMinor: payment.amountMinor, at: payment.at, status: 'verified',
      cursor: String(payment.sequence),
      receivedAt: new Date(payment.received_at).toISOString(),
    };
  }

  function serviceState(user) {
    const last = one('SELECT MAX(received_at) AS at FROM payments WHERE user = ?', user.id).at;
    return {
      timeZone: 'Africa/Addis_Ababa',
      paymentWebhookConfigured: configured('PAYMENT_WEBHOOK_SECRET'),
      pushConfigured: config.pushConfigured,
      linkedAccounts: one('SELECT COUNT(*) AS n FROM accounts WHERE user = ? AND recipient IS NOT NULL', user.id).n,
      currentSessionPushRegistered: !!one('SELECT 1 FROM pushes WHERE user = ? AND session = ?', user.id, user.session),
      lastEventReceivedAt: last == null ? null : new Date(last).toISOString(),
      notifications: outbox.summary(user.id),
    };
  }

  function cursorValue(value, fallback = 0) {
    if (value === null) return fallback;
    requireValue(/^(0|[1-9]\d{0,15})$/.test(value) && Number.isSafeInteger(Number(value)), 'Invalid event cursor');
    return Number(value);
  }

  function pageLimit(value, fallback) {
    if (value === null) return fallback;
    requireValue(/^[1-9]\d{0,2}$/.test(value) && Number(value) <= 500, 'Invalid page size');
    return Number(value);
  }

  function history(userId, query) {
    const period = query.get('period') || 'today';
    requireValue(['today', 'week', 'month'].includes(period), 'Invalid history period');
    const bank = query.get('bank');
    requireValue(!bank || BANKS.some((entry) => entry.id === bank), 'Invalid bank filter');
    const search = (query.get('q') || '').trim();
    requireValue(search.length <= 100, 'Search is too long');
    const before = cursorValue(query.get('before'), Number.MAX_SAFE_INTEGER);
    const limit = pageLimit(query.get('limit'), 50);
    const now = clock();
    const local = new Date(now + 3 * 3_600_000);
    const localStart = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(),
      period === 'month' ? 1 : local.getUTCDate()) - (period === 'week' ? 6 * 86_400_000 : 0);
    const start = localStart - 3 * 3_600_000;
    const clauses = ['user = ?', 'at >= ?', 'at <= ?'];
    const values = [userId, new Date(start).toISOString(), new Date(now).toISOString()];
    if (bank) { clauses.push('bank = ?'); values.push(bank); }
    if (search) {
      const matchingBanks = BANKS.filter((entry) => (entry.name + ' ' + entry.short).toLowerCase().includes(search.toLowerCase())).map((entry) => entry.id);
      clauses.push("(reference LIKE ? ESCAPE '\\'" + (matchingBanks.length ? ' OR bank IN (' + matchingBanks.map(() => '?').join(',') + ')' : '') + ')');
      values.push('%' + search.replace(/[\\%_]/g, '\\$&') + '%', ...matchingBanks);
    }
    const where = clauses.join(' AND ');
    const summary = one('SELECT COALESCE(SUM(amountMinor),0) AS amountMinor, COUNT(*) AS count FROM payments WHERE ' + where, ...values);
    const page = all('SELECT * FROM payments WHERE ' + where + ' AND sequence < ? ORDER BY sequence DESC LIMIT ?', ...values, before, limit + 1);
    const aggregates = all("SELECT date(at,'+3 hours') AS date,SUM(amountMinor) AS amountMinor,COUNT(*) AS count FROM payments WHERE " + where + " GROUP BY date(at,'+3 hours')", ...values);
    const byDay = new Map(aggregates.map((row) => [row.date, row]));
    const dailyTotals = [];
    for (let day = localStart; day <= now + 3 * 3_600_000; day += 86_400_000) {
      const date = new Date(day).toISOString().slice(0, 10);
      dailyTotals.push(byDay.get(date) || { date, amountMinor: 0, count: 0 });
    }
    const hasMore = page.length > limit;
    const rows = page.slice(0, limit);
    return {
      transactions: rows.map(publicEvent),
      nextCursor: hasMore ? String(rows.at(-1).sequence) : null,
      hasMore, summary, dailyTotals, timeZone: 'Africa/Addis_Ababa',
    };
  }

  function configured(...keys) {
    return keys.every((key) => typeof config[key] === 'string' && config[key].trim()
      && (!SECRET_KEYS.has(key) || config[key].length >= MIN_SECRET_LENGTH));
  }

  function requireConfigured(...keys) {
    if (!configured(...keys)) throw problem(503, 'Integration not configured');
  }

  function otpUrl() {
    try {
      const url = new URL(config.OTP_PROVIDER_URL);
      if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error();
      return url;
    } catch {
      throw problem(503, 'HTTPS OTP adapter required');
    }
  }

  function otpConfigured() {
    if (!configured('OTP_SECRET', 'OTP_PROVIDER_URL', 'OTP_PROVIDER_TOKEN')) return false;
    try { otpUrl(); return true; } catch { return false; }
  }

  function authenticate(request) {
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization || '');
    const digest = match && hash(match[1]);
    const now = clock();
    const user = digest && one(
      'SELECT users.*, sessions.digest AS session, sessions.id AS session_id, sessions.last_seen AS session_last_seen FROM sessions JOIN users ON users.id = sessions.user WHERE digest = ? AND expires > ? AND last_seen > ?',
      digest, now, now - config.sessionIdleMs,
    );
    if (!user) {
      if (digest) run('DELETE FROM sessions WHERE digest = ? AND (expires <= ? OR last_seen <= ?)', digest, now, now - config.sessionIdleMs);
      throw problem(401, 'Sign in required');
    }
    if (now - user.session_last_seen >= 60_000) run('UPDATE sessions SET last_seen = ? WHERE digest = ?', now, digest);
    return user;
  }

  function throttle(key, limit, interval) {
    const now = clock();
    const digest = mac(config.OTP_SECRET || 'development-rate-limit-key', key);
    const blockedUntil = transaction(() => {
      run('DELETE FROM rate_limits WHERE window_end <= ?', now);
      const existing = one('SELECT * FROM rate_limits WHERE key = ?', digest);
      if (!existing) {
        run('INSERT INTO rate_limits(key,count,window_end) VALUES(?,1,?)', digest, now + interval);
        return null;
      }
      run('UPDATE rate_limits SET count = count + 1 WHERE key = ?', digest);
      return existing.count >= limit ? existing.window_end : null;
    });
    if (blockedUntil) {
      const rejection = problem(429, 'Try again later');
      rejection.retryAfter = Math.max(1, Math.ceil((blockedUntil - now) / 1000));
      throw rejection;
    }
  }

  async function sendOtp(phone, code) {
    requireConfigured('OTP_SECRET', 'OTP_PROVIDER_URL', 'OTP_PROVIDER_TOKEN');
    try {
      const response = await fetchImpl(otpUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.OTP_PROVIDER_TOKEN },
        body: JSON.stringify({ phone, code, expiresInSeconds: OTP_LIFETIME / 1000 }),
        signal: AbortSignal.timeout(10_000),
        redirect: 'error',
      });
      if (!response.ok) throw new Error('Not accepted');
    } catch (error) {
      if (error.status) throw error;
      throw problem(503, 'OTP delivery failed');
    }
  }


  function startChallenge(data) {
    const phone = phoneNumber(data.phone);
    requireValue(phone, 'Invalid Ethiopian phone number');
    const name = data.name === undefined ? '' : data.name;
    requireValue(typeof name === 'string' && name.trim().length <= 60
      && (data.name === undefined || name.trim().length > 0)
      && !/[\u0000-\u001f\u007f]/.test(name), 'Enter a valid name');
    if (config.messageService && !one('SELECT 1 FROM users WHERE phone = ?', phone)) {
      requireValue(name.trim().length > 0, 'Enter your name to create your account');
    }
    requireConfigured('OTP_SECRET', 'OTP_PROVIDER_URL', 'OTP_PROVIDER_TOKEN');
    otpUrl();
    const now = clock();
    const id = crypto.randomUUID();
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    transaction(() => {
      run('DELETE FROM otp_requests WHERE created <= ?', now - 3_600_000);
      const previous = one('SELECT created FROM otp_requests WHERE phone = ? ORDER BY created DESC LIMIT 1', phone);
      if (previous && now - previous.created < 60_000) {
        throw problem(429, 'Please wait before requesting another code');
      }
      if (one('SELECT COUNT(*) AS n FROM otp_requests WHERE phone = ?', phone).n >= 5) {
        throw problem(429, 'Try again later');
      }
      run('INSERT INTO otp_requests(phone,created) VALUES(?,?)', phone, now);
      run('DELETE FROM otp WHERE expires <= ? OR phone = ?', now, phone);
      run(
        'INSERT INTO otp(id,phone,digest,expires,created,pending_name) VALUES(?,?,?,?,?,?)',
        id, phone, mac(config.OTP_SECRET, id + ':' + code), now + OTP_LIFETIME, now, name.trim(),
      );
    });
    return { id, phone, code };
  }

  function verifyChallenge(data, request) {
    requireConfigured('OTP_SECRET');
    requireValue(typeof data.challenge === 'string' && data.challenge.length > 0 && data.challenge.length <= 128
      && typeof data.code === 'string' && /^\d{6}$/.test(data.code), 'Invalid verification details');
    const suppliedLabel = data.deviceLabel ?? request.headers['user-agent'] ?? 'Gebi device';
    requireValue(typeof suppliedLabel === 'string' && suppliedLabel.length <= 300, 'Invalid device label');
    const deviceLabel = suppliedLabel.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 160) || 'Gebi device';
    // A failed guess must commit its attempt counter, rather than being rolled back with an error.
    const result = transaction(() => {
      const now = clock();
      const challenge = one('SELECT * FROM otp WHERE id = ?', data.challenge);
      if (!challenge || challenge.expires <= now || challenge.attempts >= 5) return null;
      const failures = one('SELECT * FROM otp_failures WHERE phone = ?', challenge.phone);
      if (failures && failures.window_end > now && failures.failures >= 10) return null;
      run('UPDATE otp SET attempts = attempts + 1 WHERE id = ?', challenge.id);
      if (!equal(challenge.digest, mac(config.OTP_SECRET, challenge.id + ':' + data.code))) {
        if (failures && failures.window_end > now) {
          run('UPDATE otp_failures SET failures = failures + 1 WHERE phone = ?', challenge.phone);
        } else {
          run('INSERT INTO otp_failures(phone,failures,window_end) VALUES(?,1,?) ON CONFLICT(phone) DO UPDATE SET failures = 1,window_end = excluded.window_end', challenge.phone, now + 3_600_000);
        }
        return null;
      }
      run('DELETE FROM otp_failures WHERE phone = ?', challenge.phone);
      run('DELETE FROM otp WHERE id = ?', challenge.id);
      run('DELETE FROM sessions WHERE expires <= ? OR last_seen <= ?', now, now - config.sessionIdleMs);
      run('INSERT OR IGNORE INTO users(id,phone,name) VALUES(?,?,?)', crypto.randomUUID(), challenge.phone, challenge.pending_name);
      if (challenge.pending_name) run("UPDATE users SET name = ? WHERE phone = ? AND name = ''", challenge.pending_name, challenge.phone);
      const user = one('SELECT * FROM users WHERE phone = ?', challenge.phone);
      const token = crypto.randomBytes(32).toString('base64url');
      run('INSERT INTO sessions(digest,user,expires,id,created,last_seen,device_label) VALUES(?,?,?,?,?,?,?)',
        hash(token), user.id, now + config.sessionAbsoluteMs, crypto.randomUUID(), now, now, deviceLabel);
      run('DELETE FROM sessions WHERE digest IN (SELECT digest FROM sessions WHERE user = ? ORDER BY created DESC,id DESC LIMIT -1 OFFSET 20)', user.id);
      return { token, profile: publicProfile(user), settings: userSettings(user), subscription: saas.subscription(user), ...saas.preferences(user) };
    });
    if (!result) throw problem(401, 'Invalid or expired code');
    return result;
  }

  function recordPayment(data, raw, headers) {
    requireConfigured('PAYMENT_WEBHOOK_SECRET');
    const stamp = String(headers['x-gebi-timestamp'] || '');
    const signature = headers['x-gebi-signature'];
    const expected = crypto.createHmac('sha256', config.PAYMENT_WEBHOOK_SECRET)
      .update(stamp).update('.').update(raw).digest('hex');
    if (!/^\d{10}$/.test(stamp) || Math.abs(clock() / 1000 - Number(stamp)) > 300
      || typeof signature !== 'string' || !/^[a-f0-9]{64}$/.test(signature) || !equal(signature, expected)) {
      throw problem(401, 'Invalid webhook signature');
    }
    const at = paymentTime(data.at, clock());
    requireValue(data.currency === 'ETB' && data.status === 'settled' && data.direction === 'credit'
      && BANKS.some((bank) => bank.id === data.bank)
      && typeof data.recipientKey === 'string' && RECIPIENT.test(data.recipientKey)
      && typeof data.reference === 'string' && /^[A-Za-z0-9_./:-]{5,100}$/.test(data.reference)
      && validAmount(data.amountMinor) && at, 'Invalid settled ETB payment');

    const eventKey = hash(JSON.stringify([data.bank, data.recipientKey, data.reference]));
    const payloadHash = hash(JSON.stringify([data.amountMinor, data.currency, data.status, data.direction]));
    return transaction(() => {
      const receipt = one('SELECT payload_hash FROM webhook_receipts WHERE event_key = ?', eventKey);
      if (receipt) {
        if (!equal(receipt.payload_hash, payloadHash)) throw problem(409, 'Conflicting payment reference');
        return { duplicate: true };
      }
      const account = one('SELECT * FROM accounts WHERE recipient = ?', data.recipientKey);
      if (!account || account.bank !== data.bank) throw problem(404, 'Unlinked recipient');
      const previous = one(
        'SELECT * FROM payments WHERE user = ? AND bank = ? AND reference = ?',
        account.user, account.bank, data.reference,
      );
      if (previous && (previous.amountMinor !== data.amountMinor || previous.account !== account.id)) {
        throw problem(409, 'Conflicting payment reference');
      }
      run('INSERT INTO webhook_receipts(event_key,payload_hash,created) VALUES(?,?,?)', eventKey, payloadHash, clock());
      if (previous) return { duplicate: true };
      const payment = {
        id: crypto.randomUUID(), bank: account.bank,
        reference: data.reference, amountMinor: data.amountMinor, at,
      };
      run('INSERT INTO payment_sequences(user,last) VALUES(?,1) ON CONFLICT(user) DO UPDATE SET last = last + 1', account.user);
      const sequence = one('SELECT last FROM payment_sequences WHERE user = ?', account.user).last;
      run(
        'INSERT INTO payments(id,user,account,bank,reference,amountMinor,at,sequence,received_at) VALUES(?,?,?,?,?,?,?,?,?)',
        payment.id, account.user, account.id, payment.bank, payment.reference, payment.amountMinor, payment.at, sequence, clock(),
      );
      outbox.enqueue(account.user, payment.id);
      return { payment };
    });
  }

  async function handler(request, response) {
    const origin = request.headers.origin;
    if (origin && origin === config.WEB_ORIGIN) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Vary', 'Origin');
      response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    }
    applySecurityHeaders(response, config.production);
    let auditPath = '';
    const reply = (status, value) => {
      if (config.production) auditEvent(eventFor(request.method, auditPath, status), status, console.info, clock);
      response.writeHead(status);
      response.end(JSON.stringify(value));
    };
    try {
      const url = new URL(request.url, 'http://localhost');
      const pathname = url.pathname;
      auditPath = pathname;
      const method = request.method;
      const isLiveness = pathname === '/health' && method === 'GET';
      const identity = isLiveness ? { ip: request.socket.remoteAddress, secure: false } : requestIdentity(request, config);
      if (config.production && !isLiveness && !identity.secure) throw problem(426, 'HTTPS required');
      throttle('ip:' + identity.ip, config.rateLimitPerMinute, 60_000);
      if (method === 'OPTIONS') {
        response.writeHead(204);
        response.end();
        return;
      }
      if (pathname === '/health' && method === 'GET') {
        return reply(200, {
          ok: true, otpConfigured: otpConfigured(),
          webhookConfigured: configured('PAYMENT_WEBHOOK_SECRET'),
        });
      }
      if (pathname === '/v1/app-config' && method === 'GET') {
        return reply(200, { ...saas.publicConfig(), auth: { configured: otpConfigured() } });
      }
      if (pathname === '/v1/operator/readiness' && method === 'GET') {
        requireConfigured('OPERATOR_TOKEN');
        if (!equal(request.headers.authorization, 'Bearer ' + config.OPERATOR_TOKEN)) {
          throw problem(401, 'Operator authorization required');
        }
        const result = readiness(db, config, clock());
        return reply(result.ok ? 200 : 503, result);
      }
      const { data, raw } = ['POST', 'PATCH'].includes(method)
        ? await readBody(request) : { data: {}, raw: Buffer.alloc(0) };

      if (pathname === '/v1/auth/start' && method === 'POST') {
        throttle('otp-start:' + identity.ip, 30, 3_600_000);
        const challenge = startChallenge(data);
        try {
          await sendOtp(challenge.phone, challenge.code);
        } catch (error) {
          run('DELETE FROM otp WHERE id = ?', challenge.id);
          throw error;
        }
        return reply(200, { challenge: challenge.id, expiresIn: OTP_LIFETIME / 1000 });
      }
      if (pathname === '/v1/auth/verify' && method === 'POST') {
        throttle('otp-verify:' + identity.ip, 60, 600_000);
        return reply(200, verifyChallenge(data, request));
      }

      if (config.messageService && (pathname.startsWith('/v1/accounts')
        || pathname === '/v1/operator/link-account' || pathname === '/v1/webhooks/payment')) {
        return reply(404, { error: 'Bank account linking is not part of the message service' });
      }
      if (pathname === '/v1/operator/link-account' && method === 'POST') {
        requireConfigured('OPERATOR_TOKEN');
        if (!equal(request.headers.authorization, 'Bearer ' + config.OPERATOR_TOKEN)) {
          throw problem(401, 'Operator authorization required');
        }
        requireValue(typeof data.accountId === 'string' && data.accountId.length <= 128
          && typeof data.recipientKey === 'string' && RECIPIENT.test(data.recipientKey));
        const result = transaction(() => {
          const account = one('SELECT * FROM accounts WHERE id = ?', data.accountId);
          if (!account) throw problem(404, 'Account not found');
          if (one('SELECT id FROM accounts WHERE recipient = ? AND id <> ?', data.recipientKey, account.id)) {
            throw problem(409, 'Recipient already linked');
          }
          run('UPDATE accounts SET recipient = ? WHERE id = ?', data.recipientKey, account.id);
          return publicAccount(one('SELECT * FROM accounts WHERE id = ?', account.id));
        });
        return reply(200, { account: result });
      }

      if (pathname === '/v1/webhooks/payment' && method === 'POST') {
        const result = recordPayment(data, raw, request.headers);
        if (result.duplicate) return reply(200, { ok: true, duplicate: true });
        reply(201, { ok: true, id: result.payment.id });
        outbox.wake();
        return;
      }

      if (pathname === '/v1/webhooks/billing' && method === 'POST') {
        return reply(200, await saas.webhook(data, raw, request.headers));
      }

      const user = authenticate(request);
      throttle('user:' + user.id, 300, 60_000);
      if (pathname === '/v1/subscription' && method === 'GET') return reply(200, saas.subscription(user));
      if (pathname === '/v1/preferences' && method === 'PATCH') return reply(200, saas.updatePreferences(user, data));
      if (pathname === '/v1/device/config' && method === 'GET') return reply(200, saas.deviceConfig(user));
      if (pathname === '/v1/billing/checkout' && method === 'POST') return reply(200, await saas.checkout(user));
      if (pathname === '/v1/billing/verify' && method === 'POST') return reply(200, await saas.verify(user, data));
      if (pathname === '/v1/billing/history' && method === 'GET') return reply(200, saas.history(user));
      if (pathname === '/v1/health' && method === 'GET') {
        return reply(200, { ok: true, ...serviceState(user) });
      }
      if (pathname === '/v1/me' && method === 'GET') {
        const snapshot = transaction(() => {
          const rows = all('SELECT * FROM payments WHERE user = ? ORDER BY sequence DESC LIMIT 501', user.id);
          return {
            profile: publicProfile(user),
            accounts: all('SELECT * FROM accounts WHERE user = ? ORDER BY rowid', user.id).map(publicAccount),
            transactions: rows.slice(0, 500).map(publicEvent),
            settings: userSettings(user),
            eventCursor: eventCursor(user.id),
            historyLimited: rows.length > 500,
            service: serviceState(user),
            subscription: saas.subscription(user),
            ...saas.preferences(user),
          };
        });
        return reply(200, snapshot);
      }
      if (pathname === '/v1/events' && method === 'GET') {
        const after = cursorValue(url.searchParams.get('after'));
        const limit = pageLimit(url.searchParams.get('limit'), 100);
        const page = transaction(() => {
          const latest = Number(eventCursor(user.id));
          if (after > latest) throw problem(409, 'Event cursor is ahead of account history; refresh the snapshot');
          const rows = all('SELECT * FROM payments WHERE user = ? AND sequence > ? ORDER BY sequence LIMIT ?', user.id, after, limit + 1);
          const selected = rows.slice(0, limit);
          return {
            transactions: selected.map(publicEvent),
            nextCursor: selected.length ? String(selected.at(-1).sequence) : String(latest),
            hasMore: rows.length > limit,
          };
        });
        return reply(200, page);
      }
      if (pathname === '/v1/transactions' && method === 'GET') {
        return reply(200, transaction(() => history(user.id, url.searchParams)));
      }
      if (pathname === '/v1/sessions' && method === 'GET') {
        const now = clock();
        const sessions = all('SELECT id,created,last_seen,expires,device_label FROM sessions WHERE user = ? AND expires > ? AND last_seen > ? ORDER BY created DESC', user.id, now, now - config.sessionIdleMs);
        return reply(200, { sessions: sessions.map((session) => ({
          id: session.id, createdAt: new Date(session.created).toISOString(),
          lastSeenAt: new Date(session.last_seen).toISOString(), expiresAt: new Date(session.expires).toISOString(),
          deviceLabel: session.device_label, current: session.id === user.session_id,
        })) });
      }
      const sessionMatch = /^\/v1\/sessions\/([a-f0-9-]{36})$/i.exec(pathname);
      if (sessionMatch && method === 'DELETE') {
        const removed = run('DELETE FROM sessions WHERE id = ? AND user = ?', sessionMatch[1], user.id);
        if (!removed.changes) throw problem(404, 'Session not found');
        return reply(200, { ok: true });
      }
      if (pathname === '/v1/me' && method === 'PATCH') {
        requireValue(typeof data.name === 'string' && data.name.trim().length <= 60
          && !/[\u0000-\u001f\u007f]/.test(data.name), 'Invalid profile name');
        run('UPDATE users SET name = ? WHERE id = ?', data.name.trim(), user.id);
        return reply(200, { ok: true });
      }
      if (pathname === '/v1/me' && method === 'DELETE') {
        transaction(() => {
          saas.ensureUser(user); // retain a keyed trial tombstone after deleting personal records
          run('DELETE FROM otp WHERE phone = ?', user.phone);
          run('DELETE FROM otp_requests WHERE phone = ?', user.phone);
          run('DELETE FROM otp_failures WHERE phone = ?', user.phone);
          run('DELETE FROM users WHERE id = ?', user.id);
        });
        return reply(200, { ok: true });
      }
      if (pathname === '/v1/auth/logout' && method === 'POST') {
        run('DELETE FROM sessions WHERE digest = ?', user.session);
        return reply(200, { ok: true });
      }
      if (pathname === '/v1/settings' && method === 'PATCH') {
        const updated = { ...userSettings(user), ...validateSettings(data) };
        run('UPDATE users SET settings = ? WHERE id = ?', JSON.stringify(updated), user.id);
        return reply(200, { ok: true });
      }

      if (pathname === '/v1/accounts' && method === 'POST') {
        const [bank, nickname, last4] = validateAccount(data);
        const result = transaction(() => {
          if (one('SELECT COUNT(*) AS n FROM accounts WHERE user = ?', user.id).n >= 30) {
            throw problem(400, 'Account limit reached');
          }
          const id = crypto.randomUUID();
          run('INSERT INTO accounts(id,user,bank,nickname,last4) VALUES(?,?,?,?,?)', id, user.id, bank, nickname, last4);
          return publicAccount(one('SELECT * FROM accounts WHERE id = ?', id));
        });
        return reply(201, { account: result });
      }
      const accountMatch = /^\/v1\/accounts\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.exec(pathname);
      if (accountMatch) {
        const account = one('SELECT * FROM accounts WHERE id = ? AND user = ?', accountMatch[1], user.id);
        if (!account) throw problem(404, 'Account not found');
        if (method === 'PATCH') {
          const [bank, nickname, last4] = validateAccount(data);
          run(
            'UPDATE accounts SET bank = ?, nickname = ?, last4 = ?, recipient = ? WHERE id = ? AND user = ?',
            bank, nickname, last4, bank === account.bank && last4 === account.last4 ? account.recipient : null,
            account.id, user.id,
          );
          return reply(200, { ok: true });
        }
        if (method === 'DELETE') {
          run('DELETE FROM accounts WHERE id = ? AND user = ?', account.id, user.id);
          return reply(200, { ok: true });
        }
      }
      if (pathname === '/v1/push' && method === 'POST') {
        if (!config.pushConfigured) throw problem(503, 'Push service not configured');
        requireValue(typeof data.pushToken === 'string'
          && /^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{8,200}\]$/.test(data.pushToken), 'Invalid push token');
        transaction(() => {
          run('DELETE FROM notification_outbox WHERE session = ? AND token <> ?', user.session, data.pushToken);
          run('DELETE FROM pushes WHERE session = ? AND token <> ?', user.session, data.pushToken);
          run('DELETE FROM notification_outbox WHERE token = ? AND session <> ?', data.pushToken, user.session);
          run(
            'INSERT INTO pushes(token,user,session) VALUES(?,?,?) ON CONFLICT(token) DO UPDATE SET user = excluded.user, session = excluded.session',
            data.pushToken, user.id, user.session,
          );
        });
        return reply(200, { ok: true });
      }
      if (pathname === '/v1/push' && method === 'DELETE') {
        transaction(() => {
          run('DELETE FROM notification_outbox WHERE session = ?', user.session);
          run('DELETE FROM pushes WHERE session = ?', user.session);
        });
        return reply(200, { ok: true });
      }
      return reply(404, { error: 'Not found' });
    } catch (error) {
      if (!error.status) console.error('Server request failed', error.code || error.name);
      if (!response.headersSent) {
        if (error.status === 413) response.setHeader('Connection', 'close');
        if (error.retryAfter) response.setHeader('Retry-After', String(error.retryAfter));
        reply(error.status || 500, { error: error.status ? error.message : 'Server error' });
      }
    }
  }

  const server = http.createServer(handler);
  server.requestTimeout = 20_000;
  server.headersTimeout = 15_000;
  if (startWorkers) server.once('listening', () => outbox.start());
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    if (server.listening) {
      await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
        server.closeIdleConnections();
      });
    }
    await outbox.stop();
    db.close();
  }
  return { server, db, close, outbox };
}

if (require.main === module) {
  const app = createGebiServer();
  const port = Number(process.env.PORT || 8787);
  app.server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log('Gebi API listening on', app.server.address().port);
  });
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => {
      app.close().then(() => process.exit(0)).catch(() => process.exit(1));
    });
  }
}

module.exports = { createGebiServer };
