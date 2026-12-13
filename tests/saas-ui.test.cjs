const { test } = require('node:test');
const assert = require('node:assert/strict');
const { historyView, subscriptionView, receiptCsv, localDay, announcementReadiness, subscriptionPurchaseAvailable } = require('../src/ui/saas-model.cjs');

const now = Date.parse('2026-12-12T22:00:00Z');
const receipt = (extra = {}) => ({ id: 'receipt-1', bank: 'cbe', bankName: 'CBE', reference: 'ref-1',
  amountMinor: 2050, at: '2026-12-12T21:30:00Z', status: 'detected', ...extra });

test('today totals use Ethiopian midnight and exact integer minor units', () => {
  const rows = [receipt(), receipt({ id: 'previous-day', reference: 'previous', at: '2026-12-12T20:59:59Z' }),
    receipt({ id: 'second', reference: 'second', amountMinor: 1, at: '2026-12-12T21:00:00Z' })];
  const view = historyView(rows, { days: 1, now });
  assert.equal(view.count, 2);
  assert.equal(view.amountMinor, 2051);
  assert.equal(localDay(now), '2026-12-13');
});

test('history excludes synthetic, unverified, invalid and future rows without hiding valid duplicates', () => {
  const view = historyView([
    receipt({ at: '2027-01-01T00:00:00Z' }), receipt(), receipt(),
    receipt({ id: 'sample', reference: 'sample', status: 'demo' }),
    receipt({ id: 'wrong', reference: 'wrong', status: 'verified' }),
    receipt({ id: 'bad', reference: 'bad', amountMinor: -20 }),
    receipt({ id: 'fraction', reference: 'fraction', amountMinor: 20.5 }),
    receipt({ id: 'date', reference: 'date', at: 'invalid' }),
  ], { now });
  assert.equal(view.count, 1); assert.equal(view.amountMinor, 2050);
});

test('receipt references are scoped to each bank and can be searched with bank filters', () => {
  const rows = [receipt(), receipt({ id: 'wallet', bank: 'telebirr', bankName: 'telebirr' })];
  assert.equal(historyView(rows, { now }).count, 2);
  const selected = historyView(rows, { bank: 'telebirr', search: ' REF-1 ', now });
  assert.equal(selected.count, 1); assert.equal(selected.rows[0].bank, 'telebirr');
  assert.equal(historyView(rows, { search: 'not present', now }).count, 0);
});

test('subscription countdown uses server time and expires exactly at its boundary', () => {
  const serverTime = '2026-12-12T10:00:00Z';
  const subscription = { status: 'trial', accessAllowed: true, serverTime, accessUntil: '2026-12-12T10:01:00Z' };
  const receivedAt = now;
  assert.equal(subscriptionView(subscription, receivedAt, now + 59_999).accessAllowed, true);
  assert.equal(subscriptionView(subscription, receivedAt, now + 60_000).accessAllowed, false);
  assert.equal(subscriptionView(subscription, receivedAt, now + 60_000).daysLeft, 0);
  assert.equal(subscriptionView({ ...subscription, accessAllowed: false }, receivedAt, now).accessAllowed, false);
  assert.equal(subscriptionView(null, receivedAt, now).status, 'unavailable');
});

test('invalid entitlement dates cannot enable the interface', () => {
  const value = subscriptionView({ status: 'active', accessAllowed: true, serverTime: new Date(now).toISOString(), accessUntil: 'broken' }, now, now);
  assert.equal(value.accessAllowed, false); assert.equal(value.status, 'expired');
});

test('CSV exports only detections, escapes quotes and neutralizes spreadsheet formulas', () => {
  const csv = receiptCsv([receipt({ bankName: '="formula"', reference: ' +CMD()' }),
    receipt({ status: 'demo', reference: 'excluded-sample' })]);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('"\'= "') === false);
  assert.ok(csv.includes('"\'=""formula"""'));
  assert.ok(csv.includes('"\' +CMD()"'));
  assert.ok(csv.includes('"20.50"'));
  assert.ok(csv.includes('Detected from message'));
  assert.ok(!csv.includes('excluded-sample'));
});


test('announcement diagnostics identify real blockers rather than simulating payment readiness', () => {
  assert.deepEqual(announcementReadiness({ native: false }), ['browserLimit']);
  assert.deepEqual(announcementReadiness({ native: true }), ['trialEnded']);
  const ready = { native: true, config: { messageDetection: { configured: true } },
    subscription: { accessAllowed: true }, settings: { enabled: true, voice: true, overlay: true },
    capture: { configured: true, activeRules: 1, notificationAccess: true, listenerConnected: true,
      overlayGranted: true, alertPermission: true, alertChannelEnabled: true, voiceState: 'spoken' } };
  assert.deepEqual(announcementReadiness(ready), []);
  assert.ok(announcementReadiness({ ...ready, config: {} }).includes('monitoringServiceMissing'));
  assert.ok(announcementReadiness({ ...ready, capture: { ...ready.capture, activeRules: 0 } }).includes('monitoringBankMissing'));
  assert.ok(announcementReadiness({ ...ready, capture: { ...ready.capture, notificationAccess: false } }).includes('monitoringPermissionMissing'));
  assert.ok(announcementReadiness({ ...ready, settings: { ...ready.settings, voice: false } }).includes('monitoringVoiceOff'));
  assert.ok(announcementReadiness({ ...ready, capture: { ...ready.capture, voiceState: 'voice_unavailable' } }).includes('voiceMissing'));
  assert.ok(announcementReadiness({ ...ready, capture: { ...ready.capture, voiceState: 'tap_to_announce' } }).includes('monitoringTap'));
});

test('renewal actions require real direct billing and configured selected sources, not a store checkout', () => {
  const config = { billing: { channel: 'direct', configured: true }, messageDetection: { configured: true },
    banks: [{ id: 'cbe', enabled: true, configured: true }] };
  assert.equal(subscriptionPurchaseAvailable(config, ['cbe']), true);
  assert.equal(subscriptionPurchaseAvailable(config, []), false);
  assert.equal(subscriptionPurchaseAvailable({ ...config, billing: { channel: 'play', configured: true } }, ['cbe']), false);
  assert.equal(subscriptionPurchaseAvailable({ ...config, messageDetection: { configured: false } }, ['cbe']), false);
});
