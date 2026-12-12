'use strict';

// Only fixed event names and bounded status codes; never log request bodies or identities.
const EVENTS = new Set(['auth_start','auth_verify','operator_link','payment_ingest','profile_delete','session_revoke','push_register','push_remove','rate_limited','server_failure']);
function auditEvent(event, status, sink = console.info, now = Date.now) {
  if (!EVENTS.has(event) || !Number.isInteger(status) || status < 100 || status > 599) return;
  try { sink(JSON.stringify({ type: 'gebi.security', event, status, at: new Date(now()).toISOString() })); } catch { /* logging failure must not change a committed transaction */ }
}
function eventFor(method, pathname, status) {
  if (status >= 500) return 'server_failure';
  if (status === 429) return 'rate_limited';
  if (method === 'POST' && pathname === '/v1/auth/start') return 'auth_start';
  if (method === 'POST' && pathname === '/v1/auth/verify') return 'auth_verify';
  if (method === 'POST' && pathname === '/v1/operator/link-account') return 'operator_link';
  if (method === 'POST' && pathname === '/v1/webhooks/payment') return 'payment_ingest';
  if (method === 'DELETE' && pathname === '/v1/me') return 'profile_delete';
  if (method === 'DELETE' && /^\/v1\/sessions\/[a-f0-9-]{36}$/i.test(pathname)) return 'session_revoke';
  if (pathname === '/v1/push' && method === 'POST') return 'push_register';
  if (pathname === '/v1/push' && method === 'DELETE') return 'push_remove';
  return null;
}
function readiness(db, config, now) {
  const pending = db.prepare("SELECT COUNT(*) AS count, MIN(created) AS oldest FROM notification_outbox WHERE state IN ('queued','submitted')").get();
  const queued = db.prepare("SELECT COUNT(*) AS count, MIN(created) AS oldest FROM notification_outbox WHERE state = 'queued'").get();
  const failed = db.prepare("SELECT COUNT(*) AS count FROM notification_outbox WHERE state = 'failed' AND failed_at >= ?").get(now - 86400000);
  const age = value => value == null ? null : Math.max(0, Math.floor((now-value)/1000));
  const queueAge = age(queued.oldest);
  return { ok: !!config.pushConfigured && (queueAge === null || queueAge < 300), pushConfigured: !!config.pushConfigured, pending: pending.count, queued: queued.count, oldestPendingSeconds: age(pending.oldest), oldestQueuedSeconds: queueAge, failedLast24h: failed.count };
}
module.exports = { auditEvent, eventFor, readiness };
