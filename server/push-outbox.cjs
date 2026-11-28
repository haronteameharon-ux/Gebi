'use strict';

const crypto = require('node:crypto');
const { BANKS, isQuiet } = require('../src/domain.cjs');

const RECEIPT_DELAY = 15 * 60_000;
const RECEIPT_EXPIRY = 24 * 3_600_000;
const SEND_URL = 'https://exp.host/--/api/v2/push/send';
const RECEIPT_URL = 'https://exp.host/--/api/v2/push/getReceipts';
const PERMANENT_ERRORS = new Set(['MessageTooBig', 'MismatchSenderId', 'InvalidCredentials']);
const KNOWN_ERRORS = new Set([...PERMANENT_ERRORS, 'DeviceNotRegistered', 'MessageRateExceeded']);

function createPushOutbox({ db, config, fetchImpl, clock, transaction }) {
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  db.exec([
    'CREATE TABLE IF NOT EXISTS notification_outbox(id TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, payment TEXT NOT NULL REFERENCES payments(id) ON DELETE CASCADE, session TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE, token TEXT, state TEXT NOT NULL DEFAULT \'queued\', attempts INTEGER NOT NULL DEFAULT 0, receipt_attempts INTEGER NOT NULL DEFAULT 0, ticket_id TEXT, created INTEGER NOT NULL, next_attempt INTEGER NOT NULL, submitted_at INTEGER, accepted_at INTEGER, failed_at INTEGER, locked_until INTEGER NOT NULL DEFAULT 0, last_error TEXT, UNIQUE(payment,token));',
    'CREATE INDEX IF NOT EXISTS outbox_due ON notification_outbox(state,next_attempt,locked_until);',
    'CREATE INDEX IF NOT EXISTS outbox_user ON notification_outbox(user,created);',
  ].join('\n'));
  if (!all('PRAGMA table_info(notification_outbox)').some((column) => column.name === 'isolate')) {
    db.exec('ALTER TABLE notification_outbox ADD COLUMN isolate INTEGER NOT NULL DEFAULT 0;');
  }
  if (!all('PRAGMA table_info(notification_outbox)').some((column) => column.name === 'failed_at')) {
    // Existing failures have no recoverable transition time; leave them unknown.
    db.exec('ALTER TABLE notification_outbox ADD COLUMN failed_at INTEGER;');
  }

  function enqueue(userId, paymentId) {
    if (!config.pushConfigured) return;
    const now = clock();
    const tokens = all(
      'SELECT pushes.token, pushes.session FROM pushes JOIN sessions ON sessions.digest = pushes.session WHERE pushes.user = ? AND sessions.expires > ? AND sessions.last_seen > ?',
      userId, now, now - config.sessionIdleMs,
    );
    for (const entry of tokens) {
      run(
        'INSERT OR IGNORE INTO notification_outbox(id,user,payment,session,token,created,next_attempt) VALUES(?,?,?,?,?,?,?)',
        crypto.randomUUID(), userId, paymentId, entry.session, entry.token, now, now,
      );
    }
  }

  function invalidateToken(job) {
    transaction(() => {
      run("UPDATE notification_outbox SET state = 'failed', failed_at = ?, token = NULL, last_error = 'DeviceNotRegistered', locked_until = 0 WHERE token = ? AND session = ? AND state IN ('queued','submitted')", clock(), job.token, job.session);
      run('DELETE FROM pushes WHERE token = ? AND session = ?', job.token, job.session);
    });
  }

  function fail(job, code) {
    run("UPDATE notification_outbox SET state = 'failed', failed_at = ?, last_error = ?, locked_until = 0 WHERE id = ? AND state IN ('queued','submitted')", clock(), code, job.id);
  }

  function retryDelay(attempt, retryAfter) {
    let requested = 0;
    if (retryAfter) {
      const seconds = Number(retryAfter);
      requested = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - clock();
    }
    const backoff = Math.min(3_600_000, 5000 * (2 ** Math.max(0, attempt - 1)));
    return Math.min(3_600_000, Math.max(backoff, Number.isFinite(requested) ? requested : 0))
      + crypto.randomInt(0, 1001);
  }

  function retry(job, code, retryAfter) {
    if (job.attempts >= config.pushMaxAttempts || clock() - job.created >= RECEIPT_EXPIRY) {
      fail(job, code);
      return;
    }
    run(
      "UPDATE notification_outbox SET state = 'queued', ticket_id = NULL, submitted_at = NULL, next_attempt = ?, locked_until = 0, last_error = ? WHERE id = ?",
      clock() + retryDelay(job.attempts, retryAfter), code, job.id,
    );
  }

  function receiptLater(job, code) {
    if (!job.submitted_at || clock() - job.submitted_at >= RECEIPT_EXPIRY) {
      fail(job, code);
      return;
    }
    run(
      'UPDATE notification_outbox SET next_attempt = ?, locked_until = 0, last_error = ? WHERE id = ?',
      clock() + RECEIPT_DELAY, code, job.id,
    );
  }

  function handleError(job, reportedError, fromReceipt) {
    const code = KNOWN_ERRORS.has(reportedError) ? reportedError : 'PushRejected';
    if (code === 'DeviceNotRegistered') return invalidateToken(job);
    if (PERMANENT_ERRORS.has(code) || code === 'PushRejected') return fail(job, code);
    if (code === 'MessageRateExceeded') return retry(job, code);
    if (fromReceipt) return receiptLater(job, code);
    return retry(job, code);
  }

  function claim(state, limit) {
    return transaction(() => {
      const now = clock();
      run('DELETE FROM sessions WHERE expires <= ? OR last_seen <= ?', now, now - config.sessionIdleMs);
      // Session expiry/logout and token reassignment also cancel queued work.
      run(
        "DELETE FROM notification_outbox WHERE state IN ('queued','submitted') AND (NOT EXISTS (SELECT 1 FROM sessions WHERE sessions.digest = notification_outbox.session AND sessions.expires > ? AND sessions.last_seen > ?) OR NOT EXISTS (SELECT 1 FROM pushes WHERE pushes.token = notification_outbox.token AND pushes.user = notification_outbox.user AND pushes.session = notification_outbox.session))",
        now, now - config.sessionIdleMs,
      );
      const available = all(
        'SELECT * FROM notification_outbox WHERE state = ? AND next_attempt <= ? AND locked_until <= ? ORDER BY next_attempt,id LIMIT ?',
        state, now, now, limit,
      );
      // A rejected batch is retried individually so a bad/project-mismatched token
      // cannot permanently fail unrelated users' notifications.
      const jobs = state === 'queued' && available[0]?.isolate
        ? available.slice(0, 1) : available.filter((job) => state !== 'queued' || !job.isolate);
      for (const job of jobs) {
        const field = state === 'queued' ? 'attempts' : 'receipt_attempts';
        run('UPDATE notification_outbox SET locked_until = ?, ' + field + ' = ' + field + ' + 1 WHERE id = ?', now + 60_000, job.id);
        job[field] += 1;
      }
      return jobs;
    });
  }

  function notification(job) {
    const row = one(
      'SELECT users.settings, payments.bank, payments.amountMinor FROM payments JOIN users ON users.id = payments.user WHERE payments.id = ? AND users.id = ?',
      job.payment, job.user,
    );
    if (!row) return null;
    const settings = JSON.parse(row.settings);
    const clockTime = new Date(clock() + 3 * 3_600_000);
    const quiet = isQuiet(settings, {
      getHours: () => clockTime.getUTCHours(),
      getMinutes: () => clockTime.getUTCMinutes(),
    });
    const silent = settings.voice === false || quiet;
    const title = settings.language === 'am' ? 'ክፍያ ደርሷል'
      : settings.language === 'ti' ? 'ክፍሊት ተቐቢልካ' : 'Payment received';
    const bank = BANKS.find((entry) => entry.id === row.bank)?.short || 'Unknown';
    return {
      to: job.token, title,
      body: settings.hideAmount !== false ? title : (row.amountMinor / 100).toFixed(2) + ' ETB · ' + bank,
      data: { eventId: job.payment },
      channelId: silent ? 'payments-silent' : 'payments',
      priority: 'high',
      sound: silent ? null : 'default',
      ttl: 3600,
    };
  }

  async function providerRequest(url, body) {
    return fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.EXPO_ACCESS_TOKEN },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
      redirect: 'error',
    });
  }

  async function sendQueued() {
    const jobs = claim('queued', 100);
    if (!jobs.length) return;
    const active = [];
    const messages = [];
    for (const job of jobs) {
      const payload = notification(job);
      if (!payload) { fail(job, 'PaymentUnavailable'); continue; }
      active.push(job);
      messages.push(payload);
    }
    if (!active.length) return;
    try {
      const response = await providerRequest(SEND_URL, messages);
      if (!response.ok) {
        if (response.status === 400 && active.length > 1) {
          for (const job of active) {
            run('UPDATE notification_outbox SET isolate = 1 WHERE id = ?', job.id);
            retry(job, 'PushBatchRejected');
          }
          return;
        }
        const temporary = response.status === 429 || response.status >= 500;
        for (const job of active) {
          if (temporary) retry(job, 'PushHttp' + response.status, response.headers.get('retry-after'));
          else fail(job, 'PushHttp' + response.status);
        }
        return;
      }
      const result = await response.json();
      if (!Array.isArray(result.data) || result.data.length !== active.length) {
        for (const job of active) retry(job, 'InvalidTicketResponse');
        return;
      }
      for (let index = 0; index < active.length; index += 1) {
        const job = active[index];
        const ticket = result.data[index];
        if (ticket?.status === 'ok' && typeof ticket.id === 'string' && ticket.id.length <= 200 && ticket.id) {
          run(
            "UPDATE notification_outbox SET state = 'submitted', ticket_id = ?, submitted_at = ?, next_attempt = ?, locked_until = 0, last_error = NULL WHERE id = ? AND state = 'queued' AND token = ?",
            ticket.id, clock(), clock() + RECEIPT_DELAY, job.id, job.token,
          );
        } else {
          handleError(job, ticket?.details?.error, false);
        }
      }
    } catch {
      for (const job of active) retry(job, 'PushNetworkError');
    }
  }

  async function checkReceipts() {
    const jobs = claim('submitted', 100);
    if (!jobs.length) return;
    try {
      const response = await providerRequest(RECEIPT_URL, { ids: jobs.map((job) => job.ticket_id) });
      if (!response.ok) {
        for (const job of jobs) receiptLater(job, 'ReceiptHttp' + response.status);
        return;
      }
      const result = await response.json();
      if (!result.data || typeof result.data !== 'object' || Array.isArray(result.data)) {
        for (const job of jobs) receiptLater(job, 'InvalidReceiptResponse');
        return;
      }
      for (const job of jobs) {
        const receipt = result.data[job.ticket_id];
        if (!receipt) { receiptLater(job, 'ReceiptUnavailable'); continue; }
        if (receipt.status === 'ok') {
          run(
            "UPDATE notification_outbox SET state = 'provider_accepted', accepted_at = ?, locked_until = 0, last_error = NULL WHERE id = ?",
            clock(), job.id,
          );
        } else {
          handleError(job, receipt.details?.error, true);
        }
      }
    } catch {
      for (const job of jobs) receiptLater(job, 'ReceiptNetworkError');
    }
  }

  let timer = null;
  let wakeTimer = null;
  let running = null;
  let active = false;
  function runOnce() {
    if (!config.pushConfigured) return Promise.resolve();
    if (running) return running;
    running = (async () => {
      await sendQueued();
      await checkReceipts();
      run("DELETE FROM notification_outbox WHERE state IN ('provider_accepted','failed') AND created < ?", clock() - 30 * 86_400_000);
    })().finally(() => { running = null; });
    return running;
  }

  function wake() {
    if (!active || wakeTimer) return;
    wakeTimer = setTimeout(() => {
      wakeTimer = null;
      void runOnce().catch(() => console.error('Notification worker unavailable'));
    }, 0);
    wakeTimer.unref();
  }

  function start() {
    if (active || !config.pushConfigured) return;
    active = true;
    timer = setInterval(wake, config.pushWorkerIntervalMs);
    timer.unref();
    wake();
  }

  async function stop() {
    active = false;
    clearInterval(timer);
    clearTimeout(wakeTimer);
    timer = null;
    wakeTimer = null;
    if (running) await running;
  }

  function summary(userId) {
    const result = one(
      "SELECT SUM(CASE WHEN state IN ('queued','submitted') THEN 1 ELSE 0 END) AS pending, SUM(CASE WHEN state = 'failed' THEN 1 ELSE 0 END) AS failed, MAX(accepted_at) AS last_accepted FROM notification_outbox WHERE user = ?",
      userId,
    );
    return {
      pending: result.pending || 0,
      failed: result.failed || 0,
      lastProviderAcceptedAt: result.last_accepted ? new Date(result.last_accepted).toISOString() : null,
    };
  }

  return { enqueue, runOnce, start, stop, wake, summary };
}

module.exports = { createPushOutbox };
