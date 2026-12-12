'use strict';

// Business configuration and entitlement state belong to the service. No phone
// message body or account credentials are accepted by this module.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createTelebirrClient } = require('./telebirr.cjs');

const DAY = 86_400_000;
const fail = (status, message) => Object.assign(new Error(message), { status });
const valid = (condition, message) => { if (!condition) throw fail(400, message); };
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const text = (value, max) => typeof value === 'string' && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
const id = (value) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
function https(value) {
  try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password && !u.hash ? u : null; }
  catch { return null; }
}
function addCalendarMonth(timestamp) {
  const date = new Date(timestamp);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = Math.min(date.getUTCDate(), new Date(Date.UTC(year, month + 2, 0)).getUTCDate());
  return Date.UTC(year, month + 1, day, date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds(), date.getUTCMilliseconds());
}
function validateRule(rule, banks) {
  if (!rule || typeof rule !== 'object' || !id(rule.id) || !banks.has(rule.bankId)
    || typeof rule.enabled !== 'boolean' || rule.currency !== 'ETB'
    || !Array.isArray(rule.packageNames) || !rule.packageNames.length || rule.packageNames.length > 15
    || rule.packageNames.some((v) => typeof v !== 'string' || !/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(v) || v.length > 150)
    || !Array.isArray(rule.senderNames) || !rule.senderNames.length || rule.senderNames.length > 30
    || rule.senderNames.some((v) => !text(v, 100) || !v.trim())
    || typeof rule.creditTemplate !== 'string' || rule.creditTemplate.length > 800
    || /[\u0000-\u0009\u000b-\u001f\u007f]/.test(rule.creditTemplate) || !rule.creditTemplate.trim()) throw new Error('Invalid service message rule');
  const parts = rule.creditTemplate.match(/\{[^}]*\}/g) || [];
  if (parts.filter((p) => p === '{amount}').length !== 1
    || parts.filter((p) => p === '{reference}').length !== 1
    || parts.filter((p) => p === '{text}').length > 6
    || parts.some((p) => !['{amount}', '{reference}', '{text}'].includes(p))
    || /\}\s*\{/.test(rule.creditTemplate)
    || /[{}]/.test(rule.creditTemplate.replace(/\{(?:amount|reference|text)\}/g, ''))
    || !/\b(ETB|birr)\b/i.test(rule.creditTemplate)
    || !/\b(credit(?:ed)?|received|deposit(?:ed)?)\b/i.test(rule.creditTemplate)
    || (rule.caseSensitive !== undefined && typeof rule.caseSensitive !== 'boolean')) throw new Error('Invalid incoming-payment template');
  const tokens = [...rule.creditTemplate.matchAll(/\{(amount|reference|text)\}/g)];
  for (let i = 0; i < tokens.length - 1; i++) {
    const delimiter = rule.creditTemplate.slice(tokens[i].index + tokens[i][0].length, tokens[i + 1].index);
    if ((tokens[i][1] === 'amount' && !/[^0-9,.]/.test(delimiter))
      || (tokens[i][1] === 'reference' && !/[^A-Za-z0-9_./:-]/.test(delimiter))) {
      throw new Error('Ambiguous incoming-payment field delimiter');
    }
  }
  return {
    id: rule.id, bankId: rule.bankId, bankName: banks.get(rule.bankId).name,
    packageNames: [...new Set(rule.packageNames)], senderNames: [...new Set(rule.senderNames)],
    creditTemplate: rule.creditTemplate, enabled: rule.enabled, currency: 'ETB',
    caseSensitive: rule.caseSensitive === true,
  };
}
function loadServiceConfig(env) {
  const file = env.GEBI_SERVICE_CONFIG_FILE || path.join(__dirname, 'service-config.example.json');
  if (fs.statSync(file).size > 262144) throw new Error('Service configuration is too large');
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!text(value.version, 80) || !value.version || !value.plan
    || !id(value.plan.id) || !text(value.plan.name, 80) || !value.plan.name.trim()
    || !Number.isSafeInteger(value.plan.trialDays) || value.plan.trialDays < 0 || value.plan.trialDays > 90
    || !Number.isSafeInteger(value.plan.amountMinor) || value.plan.amountMinor < 100 || value.plan.amountMinor > 10000000
    || value.plan.currency !== 'ETB' || value.plan.interval !== 'month'
    || !Array.isArray(value.banks) || value.banks.length > 100
    || !Array.isArray(value.rules) || value.rules.length > 100) throw new Error('Invalid service configuration');
  const bankMap = new Map();
  for (const bank of value.banks) {
    if (!id(bank.id) || bankMap.has(bank.id) || !text(bank.name, 100) || !bank.name.trim()
      || !text(bank.shortName, 30) || !bank.shortName.trim() || typeof bank.enabled !== 'boolean') throw new Error('Invalid service bank catalog');
    bankMap.set(bank.id, { id: bank.id, name: bank.name.trim(), shortName: bank.shortName.trim(), enabled: bank.enabled });
  }
  const ruleIds = new Set();
  const rules = value.rules.map((rule) => {
    const normalized = validateRule(rule, bankMap);
    if (ruleIds.has(rule.id)) throw new Error('Duplicate service message rule');
    ruleIds.add(rule.id);
    return normalized;
  });
  const support = Object.fromEntries(['email', 'phone', 'url', 'privacyUrl', 'termsUrl'].map((key) => {
    const entry = value.support?.[key] || '';
    if (!text(entry, 300) || ((key === 'url' || key.endsWith('Url')) && entry && !https(entry))) throw new Error('Invalid support configuration');
    return [key, entry];
  }));
  const hours = value.offlineEntitlementHours ?? 24;
  if (!Number.isSafeInteger(hours) || hours < 1 || hours > 24) throw new Error('Invalid offline entitlement duration');
  return { version: value.version, plan: { id: value.plan.id, name: value.plan.name, trialDays: value.plan.trialDays, amountMinor: value.plan.amountMinor, currency: value.plan.currency, interval: value.plan.interval }, banks: [...bankMap.values()], rules, support, offlineEntitlementHours: hours };
}

function createSaasService({ db, env, clock, fetchImpl, transaction }) {
  const service = loadServiceConfig(env);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const channel = env.GEBI_DISTRIBUTION_CHANNEL || 'direct';
  if (!['direct', 'web', 'play'].includes(channel)) throw new Error('Invalid GEBI_DISTRIBUTION_CHANNEL');
  const identityKey = env.TRIAL_IDENTITY_SECRET || env.OTP_SECRET || '';
  if (env.NODE_ENV === 'production' && env.GEBI_SERVICE_MODE === 'messages' && identityKey.length < 32) throw new Error('Persistent trial identity secret required');
  const identity = (phone) => crypto.createHmac('sha256', identityKey).update('gebi-trial-v1:' + phone).digest('hex');
  let signingKey = null;
  if (env.GEBI_ENTITLEMENT_PRIVATE_KEY || env.GEBI_ENTITLEMENT_PRIVATE_KEY_FILE) {
    const pem = env.GEBI_ENTITLEMENT_PRIVATE_KEY_FILE
      ? fs.readFileSync(env.GEBI_ENTITLEMENT_PRIVATE_KEY_FILE, 'utf8')
      : env.GEBI_ENTITLEMENT_PRIVATE_KEY.replace(/\\n/g, '\n');
    signingKey = crypto.createPrivateKey(pem);
    if (signingKey.asymmetricKeyType !== 'rsa' || signingKey.asymmetricKeyDetails.modulusLength < 2048) throw new Error('Entitlement signing requires RSA 2048-bit or stronger');
  }
  const telebirr = createTelebirrClient({ env, fetchImpl, clock });
  const checkoutReady = () => channel !== 'play' && telebirr.configured();

  db.exec(`
    CREATE TABLE IF NOT EXISTS trial_claims(identity TEXT PRIMARY KEY,started INTEGER NOT NULL,ends INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS subscriptions(user TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,trial_started INTEGER NOT NULL,trial_ends INTEGER NOT NULL,paid_until INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS message_preferences(user TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,selected_banks TEXT NOT NULL DEFAULT '[]',onboarding_completed INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS billing_checkouts(id TEXT PRIMARY KEY,user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,merchant_reference TEXT UNIQUE NOT NULL,amount_minor INTEGER NOT NULL,currency TEXT NOT NULL,plan_id TEXT NOT NULL,status TEXT NOT NULL,checkout_url TEXT,created INTEGER NOT NULL,paid_at INTEGER,period_start INTEGER,period_end INTEGER);
    CREATE TABLE IF NOT EXISTS billing_receipts(reference_hash TEXT PRIMARY KEY,created INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS billing_user ON billing_checkouts(user,created);
    CREATE TABLE IF NOT EXISTS otp_failures(phone TEXT PRIMARY KEY,failures INTEGER NOT NULL,window_end INTEGER NOT NULL);
  `);

  function ensureUser(user) {
    let subscription = one('SELECT * FROM subscriptions WHERE user = ?', user.id);
    if (subscription) return subscription;
    const now = clock();
    const key = identity(user.phone);
    const claim = one('SELECT * FROM trial_claims WHERE identity = ?', key);
    const started = claim ? claim.started : now;
    const ends = claim ? claim.ends : now + service.plan.trialDays * DAY;
    run('INSERT OR IGNORE INTO trial_claims(identity,started,ends) VALUES(?,?,?)', key, started, ends);
    run('INSERT OR IGNORE INTO subscriptions(user,trial_started,trial_ends) VALUES(?,?,?)', user.id, started, ends);
    run('INSERT OR IGNORE INTO message_preferences(user) VALUES(?)', user.id);
    return one('SELECT * FROM subscriptions WHERE user = ?', user.id);
  }
  function subscription(user) {
    const state = ensureUser(user);
    const now = clock();
    const accessUntil = Math.max(state.trial_ends, state.paid_until);
    const activePaid = state.paid_until > now;
    return {
      status: activePaid ? 'active' : state.trial_ends > now ? 'trial' : 'expired',
      accessAllowed: accessUntil > now,
      trialStartedAt: new Date(state.trial_started).toISOString(), trialEndsAt: new Date(state.trial_ends).toISOString(),
      paidUntil: state.paid_until ? new Date(state.paid_until).toISOString() : null,
      accessUntil: new Date(accessUntil).toISOString(), serverTime: new Date(now).toISOString(),
      plan: service.plan, renewalMode: 'manual',
    };
  }
  function preferences(user) {
    ensureUser(user);
    const row = one('SELECT * FROM message_preferences WHERE user = ?', user.id);
    return { selectedBankIds: JSON.parse(row.selected_banks), onboardingCompleted: !!row.onboarding_completed };
  }
  function updatePreferences(user, data) {
    valid(Object.keys(data).every((key) => ['selectedBankIds', 'onboardingCompleted'].includes(key)), 'Unknown message preference');
    const current = preferences(user);
    if (data.selectedBankIds !== undefined) {
      valid(Array.isArray(data.selectedBankIds) && data.selectedBankIds.length <= service.banks.length
        && new Set(data.selectedBankIds).size === data.selectedBankIds.length
        && data.selectedBankIds.every((bank) => service.banks.some((b) => b.id === bank && b.enabled)), 'Invalid bank selection');
      current.selectedBankIds = data.selectedBankIds;
    }
    if (data.onboardingCompleted !== undefined) {
      valid(typeof data.onboardingCompleted === 'boolean', 'Invalid onboarding status');
      current.onboardingCompleted = data.onboardingCompleted;
    }
    run('UPDATE message_preferences SET selected_banks = ?,onboarding_completed = ? WHERE user = ?', JSON.stringify(current.selectedBankIds), Number(current.onboardingCompleted), user.id);
    return current;
  }
  function publicConfig() {
    return {
      version: service.version, otpDigits: 6, plan: service.plan,
      banks: service.banks.map((bank) => ({ ...bank, configured: service.rules.some((rule) => rule.bankId === bank.id && rule.enabled) })),
      support: service.support,
      billing: { provider: 'telebirr', channel, configured: checkoutReady(), renewalMode: 'manual' },
      messageDetection: { configured: !!signingKey && service.rules.some((rule) => rule.enabled && service.banks.some((bank) => bank.id === rule.bankId && bank.enabled)), source: 'android-notifications', offlineHours: service.offlineEntitlementHours },
    };
  }
  function deviceConfig(user) {
    if (!signingKey) throw fail(503, 'Device service is not configured');
    const entitlement = subscription(user);
    if (!entitlement.accessAllowed) throw fail(402, 'Trial or subscription has expired');
    const selectedBankIds = preferences(user).selectedBankIds;
    const now = clock();
    const accessUntil = Date.parse(entitlement.accessUntil);
    const payload = {
      version: 1, userId: user.id, issuedAt: now,
      expiresAt: Math.min(now + service.offlineEntitlementHours * 3_600_000, accessUntil),
      accessUntil, configVersion: service.version, selectedBankIds,
      rules: service.rules.filter((rule) => rule.enabled && selectedBankIds.includes(rule.bankId)
        && service.banks.some((bank) => bank.id === rule.bankId && bank.enabled)),
    };
    const serialized = Buffer.from(JSON.stringify(payload));
    if (serialized.length > 80000) throw fail(503, 'Selected bank rules exceed device capacity');
    const encoded = serialized.toString('base64url');
    const signature = crypto.sign('RSA-SHA256', Buffer.from(encoded), signingKey).toString('base64url');
    return { token: encoded + '.' + signature, payload };
  }
  function checkoutView(row) {
    return { id: row.id, checkoutUrl: row.checkout_url || null, amountMinor: row.amount_minor, currency: row.currency, status: row.status, createdAt: new Date(row.created).toISOString() };
  }
  const starting = new Map();
  async function checkout(user) {
    if (!checkoutReady()) throw fail(503, channel === 'play' ? 'Play billing is not configured for this build' : 'Subscription payment is not configured');
    valid(text(user.name, 60) && !!user.name.trim(), 'Add your name before subscribing');
    ensureUser(user);
    if (env.GEBI_SERVICE_MODE === 'messages') {
      const selected = preferences(user).selectedBankIds;
      const supported = service.rules.some((rule) => rule.enabled && selected.includes(rule.bankId)
        && service.banks.some((bank) => bank.id === rule.bankId && bank.enabled));
      if (!signingKey || !supported) throw fail(503, 'Bank message setup is not ready for paid service');
    }
    // Reuse an unfinished checkout and its unique merchant order. A network
    // timeout must not create a second charge when the person presses Retry.
    const row = transaction(() => {
      const existing = one("SELECT * FROM billing_checkouts WHERE user = ? AND status IN ('creating','pending') ORDER BY created DESC LIMIT 1", user.id);
      if (existing) return existing;
      const checkoutId = crypto.randomUUID();
      const reference = 'g' + crypto.randomBytes(9).toString('hex');
      run('INSERT INTO billing_checkouts(id,user,merchant_reference,amount_minor,currency,plan_id,status,created) VALUES(?,?,?,?,?,?,?,?)',
        checkoutId, user.id, reference, service.plan.amountMinor, service.plan.currency, service.plan.id, 'creating', clock());
      return one('SELECT * FROM billing_checkouts WHERE id = ?', checkoutId);
    });
    if (row.checkout_url) return checkoutView(row);
    if (starting.has(row.id)) return starting.get(row.id);
    const operation = (async () => {
      const result = await telebirr.createCheckout({
        reference: row.merchant_reference, amountMinor: row.amount_minor, title: service.plan.name,
      });
      run("UPDATE billing_checkouts SET checkout_url = ?,status = 'pending' WHERE id = ? AND status = 'creating'", result.checkoutUrl, row.id);
      return checkoutView(one('SELECT * FROM billing_checkouts WHERE id = ?', row.id));
    })();
    starting.set(row.id, operation);
    try { return await operation; } finally { starting.delete(row.id); }
  }
  async function verifyRow(row) {
    if (!checkoutReady()) throw fail(503, 'Subscription payment is not configured');
    if (row.status === 'paid') return row;
    const provider = await telebirr.query(row.merchant_reference);
    // Only a signed server-to-server order query can activate a subscription.
    // Price is the immutable checkout snapshot, never a value sent by the app.
    if (provider.reference !== row.merchant_reference || provider.amountMinor !== row.amount_minor || provider.currency !== row.currency) {
      throw fail(409, 'Payment verification did not match this subscription');
    }
    if (!provider.paid) {
      if (provider.terminal) {
        run("UPDATE billing_checkouts SET status = 'closed' WHERE id = ? AND status <> 'paid'", row.id);
      }
      return one('SELECT * FROM billing_checkouts WHERE id = ?', row.id);
    }
    return transaction(() => {
      const fresh = one('SELECT * FROM billing_checkouts WHERE id = ?', row.id);
      if (!fresh) throw fail(404, 'Subscription checkout no longer exists');
      if (fresh.status === 'paid') return fresh;
      const referenceHash = hash('telebirr-direct-v1:' + row.merchant_reference);
      if (one('SELECT 1 FROM billing_receipts WHERE reference_hash = ?', referenceHash)) throw fail(409, 'Payment was already used');
      const user = one('SELECT * FROM users WHERE id = ?', row.user);
      if (!user) throw fail(404, 'Account no longer exists');
      const state = ensureUser(user);
      const now = clock();
      // Early renewal preserves both remaining trial time and paid time.
      const starts = Math.max(now, state.paid_until, state.trial_ends);
      const ends = addCalendarMonth(starts);
      run('INSERT INTO billing_receipts(reference_hash,created) VALUES(?,?)', referenceHash, now);
      run('UPDATE subscriptions SET paid_until = ? WHERE user = ?', ends, row.user);
      run("UPDATE billing_checkouts SET status = 'paid',paid_at = ?,period_start = ?,period_end = ? WHERE id = ?", now, starts, ends, row.id);
      return one('SELECT * FROM billing_checkouts WHERE id = ?', row.id);
    });
  }
  async function verify(user, data) {
    valid(typeof data.id === 'string' && /^[a-f0-9-]{36}$/i.test(data.id), 'Invalid subscription checkout');
    const row = one('SELECT * FROM billing_checkouts WHERE id = ? AND user = ?', data.id, user.id);
    if (!row) throw fail(404, 'Subscription checkout not found');
    const updated = await verifyRow(row);
    return { ...checkoutView(updated), subscription: subscription(user) };
  }
  async function webhook(data) {
    const notification = telebirr.verifyNotification(data);
    if (!notification.paid) return { ok: true, ignored: true };
    const row = one('SELECT * FROM billing_checkouts WHERE merchant_reference = ?', notification.reference);
    if (!row) return { ok: true, ignored: true };
    await verifyRow(row);
    return { ok: true };
  }
  function history(user) {
    return { checkouts: all('SELECT * FROM billing_checkouts WHERE user = ? ORDER BY created DESC LIMIT 100', user.id).map((row) => ({
      ...checkoutView(row), paidAt: row.paid_at ? new Date(row.paid_at).toISOString() : null,
      periodStart: row.period_start ? new Date(row.period_start).toISOString() : null,
      periodEnd: row.period_end ? new Date(row.period_end).toISOString() : null,
    })) };
  }
  return { publicConfig, ensureUser, subscription, preferences, updatePreferences, deviceConfig, checkout, verify, webhook, history };
}
module.exports = { createSaasService, loadServiceConfig, validateRule, addCalendarMonth };
