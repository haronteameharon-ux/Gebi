'use strict';

const DAY = 86_400_000;
const LOCAL_OFFSET = 3 * 3_600_000;
const validReceipt = (row) => row && row.status === 'detected'
  && typeof row.bank === 'string' && typeof row.id === 'string'
  && Number.isSafeInteger(row.amountMinor) && row.amountMinor > 0
  && row.amountMinor <= 99_999_999_999 && Number.isFinite(Date.parse(row.at));

function localDay(value) {
  return new Date(new Date(value).getTime() + LOCAL_OFFSET).toISOString().slice(0, 10);
}

function historyView(receipts, { bank = 'all', search = '', days = 0, now = Date.now() } = {}) {
  const dayStart = Math.floor((now + LOCAL_OFFSET) / DAY) * DAY - LOCAL_OFFSET;
  const lower = days > 0 ? dayStart - (days - 1) * DAY : -Infinity;
  const seen = new Set();
  const needle = search.trim().toLocaleLowerCase();
  const rows = (Array.isArray(receipts) ? receipts : []).filter((row) => {
    if (!validReceipt(row)) return false;
    const at = Date.parse(row.at);
    if (!(at >= lower && at <= now && (bank === 'all' || row.bank === bank)
      && (!needle || [row.bankName, row.reference, row.bank].some((value) => String(value || '').toLocaleLowerCase().includes(needle))))) return false;
    const id = row.bank + ':' + (row.reference || row.id);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  }).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const amountMinor = rows.reduce((sum, row) => sum + row.amountMinor, 0);
  return { rows, count: rows.length, amountMinor: Number.isSafeInteger(amountMinor) ? amountMinor : null };
}

function subscriptionView(subscription, receivedAt, now = Date.now()) {
  if (!subscription) return { accessAllowed: false, daysLeft: 0, status: 'unavailable' };
  const initialServerTime = Date.parse(subscription.serverTime);
  const serverNow = Number.isFinite(initialServerTime)
    ? initialServerTime + Math.max(0, now - receivedAt) : now;
  const until = Date.parse(subscription.accessUntil);
  const allowed = subscription.accessAllowed === true && Number.isFinite(until) && until > serverNow;
  return {
    ...subscription,
    accessAllowed: allowed,
    status: allowed ? subscription.status : 'expired',
    daysLeft: allowed ? Math.max(0, Math.ceil((until - serverNow) / DAY)) : 0,
  };
}

function receiptCsv(rows) {
  const field = (value) => {
    let text = String(value ?? '');
    if (/^\s*[=+@\-]|^[\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  };
  const header = ['Bank', 'Date and time (UTC)', 'Reference', 'Amount (ETB)', 'Status'];
  return '\uFEFF' + [header, ...rows.filter(validReceipt).map((row) => [
    row.bankName || row.bank, row.at, row.reference || '', (row.amountMinor / 100).toFixed(2), 'Detected from message',
  ])].map((row) => row.map(field).join(',')).join('\r\n');
}

// Distinguish real detection readiness from audible announcements; no demo data.
function announcementReadiness({ native = false, config, capture = {}, settings = {}, subscription = {} } = {}) {
  if (!native) return ['browserLimit'];
  if (!subscription.accessAllowed) return ['trialEnded'];
  const issues = [];
  if (!config?.messageDetection?.configured) issues.push('monitoringServiceMissing');
  else if (!capture.configured) issues.push('monitoringAuthorizationMissing');
  else if (!capture.activeRules) issues.push('monitoringBankMissing');
  if (!capture.notificationAccess) issues.push('monitoringPermissionMissing');
  else if (!capture.listenerConnected) issues.push('monitoringListenerMissing');
  if (settings.enabled === false) issues.push('paused');
  if (settings.voice === false) issues.push('monitoringVoiceOff');
  if (capture.voiceState === 'voice_unavailable') issues.push('voiceMissing');
  if (capture.voiceState === 'muted') issues.push('monitoringMuted');
  if (capture.voiceState === 'tap_to_announce') issues.push('monitoringTap');
  if (!capture.alertPermission || !capture.alertChannelEnabled) issues.push('monitoringAlertsMissing');
  if (!settings.overlay || !capture.overlayGranted) issues.push('monitoringOverlayHint');
  return issues;
}

// The direct distribution channel uses telebirr. Store editions must not link
// to an external checkout unless a separate compliant integration is approved.
function subscriptionPurchaseAvailable(config, selectedBankIds = []) {
  return !!(config?.billing?.configured && ['direct', 'web'].includes(config.billing.channel)
    && config?.messageDetection?.configured && Array.isArray(selectedBankIds)
    && Array.isArray(config.banks) && selectedBankIds.some((id) => config.banks.some((bank) => bank.id === id && bank.enabled && bank.configured)));
}

module.exports = { validReceipt, localDay, historyView, subscriptionView, receiptCsv, announcementReadiness, subscriptionPurchaseAvailable };
