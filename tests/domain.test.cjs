'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_AMOUNT_MINOR, bankFor, phoneNumber, minor, formatMoney,
  parseSample, uniqueEvents, totals, isQuiet,
} = require('../src/domain.cjs');

test('phone normalization accepts Ethiopian mobile formats and rejects malformed input', () => {
  for (const input of ['0912345678', '912345678', '+251 912 345 678', '251912345678', '(091) 234-5678']) {
    assert.equal(phoneNumber(input), '+251912345678');
  }
  assert.equal(phoneNumber('+251 712 345 678'), '+251712345678');
  for (const input of ['123456', '+11234567890', '0251912345678', '+2510912345678', '09123456789', null, 912345678, {}]) {
    assert.equal(phoneNumber(input), null);
  }
});

test('minor units preserve cents without accepting malformed grouping or rounding', () => {
  for (const [input, expected] of [
    ['0.01', 1], ['10', 1000], ['10.2', 1020], ['10.25', 1025],
    ['1,234.50', 123450], ['999,999,999.99', MAX_AMOUNT_MINOR], [10.25, 1025],
  ]) assert.equal(minor(input), expected);
  for (const input of [
    '0', '-1', '0.001', '1.999', '1,2,3', '1,23.45', '12,3456', '1e3',
    '1.2.3', '1,000,000,000', '1000000000', '', null, {}, NaN, Infinity,
  ]) assert.equal(minor(input), null);
  assert.equal(formatMoney(123450), '1,234.50');
  assert.equal(formatMoney(1), '0.01');
  assert.equal(formatMoney(0), '0.00');
  assert.equal(formatMoney(NaN), '—');
});

test('unknown institution never defaults to CBE', () => {
  assert.equal(bankFor('telebirr').short, 'telebirr');
  assert.equal(bankFor('not-a-bank').id, 'unknown');
  assert.equal(bankFor(null).name, 'Unknown institution');
});

test('synthetic SMS parser uses the credited amount rather than the account balance', () => {
  const parsed = parseSample(
    'cbe',
    'Your account has been credited with ETB 10.25. Balance ETB 1,234.50. Reference: FT123456',
    'TEST_CBE',
    { cbe: ['TEST_CBE'] },
  );
  assert.deepEqual(parsed, { bank: 'cbe', amountMinor: 1025, reference: 'FT123456', status: 'detected' });
});

test('synthetic SMS parser rejects unknown senders, unsafe message types and ambiguous amounts', () => {
  const allow = { cbe: ['TEST_CBE'] };
  for (const [body, sender] of [
    ['Received ETB 10. Reference: FT12345', 'FAKE'],
    ['Received ETB 10. OTP 123456. Reference: FT12345', 'TEST_CBE'],
    ['Debited ETB 10. Reference: FT12345', 'TEST_CBE'],
    ['Received ETB 10. This was reversed. Reference: FT12345', 'TEST_CBE'],
    ['Received ETB 10', 'TEST_CBE'],
    ['Received ETB 0.001. Reference: FT12345', 'TEST_CBE'],
    ['Received ETB 1,2,3. Reference: FT12345', 'TEST_CBE'],
    ['Received ETB 10.999. Reference: FT12345', 'TEST_CBE'],
    ['Received ETB 1e5. Reference: FT12345', 'TEST_CBE'],
    ['Received ETB 10. Received ETB 20. Reference: FT12345', 'TEST_CBE'],
    ['Received ETB 10. Reference: FT12345. Reference: FT67890', 'TEST_CBE'],
  ]) assert.equal(parseSample('cbe', body, sender, allow), null, body);
  assert.equal(parseSample('cbe', 'Received ETB 10. Reference: FT12345', 'CBE', { cbe: 'TEST_CBE' }), null);
  assert.equal(parseSample('unknown', 'Received ETB 10. Reference: FT12345', 'TEST_CBE', { unknown: ['TEST_CBE'] }), null);
  assert.equal(parseSample('cbe', null, 'TEST_CBE', allow), null);
});

function event(overrides = {}) {
  return {
    id: 'payment-1', bank: 'cbe', reference: 'REF-12345',
    at: new Date(2026, 10, 28, 11).toISOString(),
    amountMinor: 1000, status: 'detected', ...overrides,
  };
}

test('verified receipts replace detected duplicates in either merge order', () => {
  const detected = event();
  const verified = event({ id: 'server-1', status: 'verified' });
  for (const [first, second] of [[[detected], [verified]], [[verified], [detected]]]) {
    const combined = uniqueEvents(first, second);
    assert.equal(combined.length, 1);
    assert.equal(combined[0].status, 'verified');
    assert.equal(totals(combined, 'today', new Date(2026, 10, 28, 12)).verified, 1000);
  }
  assert.equal(uniqueEvents([event({ status: 'demo' })], [detected])[0].status, 'detected');
});

test('event identity includes institution, and malformed events cannot affect summaries', () => {
  const combined = uniqueEvents(
    [event(), event({ bank: 'telebirr', id: 'payment-2' })],
    [
      event({ amountMinor: -1, reference: 'BAD-1' }),
      event({ amountMinor: 0.5, reference: 'BAD-2' }),
      event({ bank: 'unknown', reference: 'BAD-3' }),
      event({ at: 'not a date', reference: 'BAD-4' }),
      event({ reference: '', id: '' }),
    ],
  );
  assert.equal(combined.length, 2);
  assert.equal(totals(combined, 'today', new Date(2026, 10, 28, 12)).amount, 2000);
});

test('quiet hours handle midnight, boundary times, full-day quiet and invalid preferences', () => {
  const settings = { quiet: true, quietStart: '22:00', quietEnd: '06:00' };
  assert.equal(isQuiet(settings, new Date(2026, 10, 28, 22)), true);
  assert.equal(isQuiet(settings, new Date(2026, 10, 28, 5, 59)), true);
  assert.equal(isQuiet(settings, new Date(2026, 10, 28, 6)), false);
  assert.equal(isQuiet(settings, new Date(2026, 10, 28, 12)), false);
  assert.equal(isQuiet({ ...settings, quiet: false }, new Date(2026, 10, 28, 23)), false);
  assert.equal(isQuiet({ ...settings, quietStart: '09:00', quietEnd: '17:00' }, new Date(2026, 10, 28, 10)), true);
  assert.equal(isQuiet({ ...settings, quietStart: '09:00', quietEnd: '09:00' }, new Date(2026, 10, 28, 10)), true);
  assert.equal(isQuiet({ ...settings, quietStart: 'bad' }, new Date(2026, 10, 28, 10)), true);
});

test('today, week and month summaries apply boundaries and separate verified totals', () => {
  const now = new Date(2026, 10, 28, 12);
  const rows = [
    event({ status: 'verified' }),
    event({ id: 'today-2', reference: 'TODAY-2', status: 'detected', amountMinor: 200 }),
    event({ at: new Date(2026, 10, 27, 11).toISOString(), amountMinor: 300 }),
    event({ at: new Date(2026, 10, 22, 0).toISOString(), amountMinor: 400 }),
    event({ at: new Date(2026, 10, 21, 23, 59).toISOString(), amountMinor: 500 }),
    event({ at: new Date(2026, 9, 31, 23).toISOString(), amountMinor: 600 }),
    event({ at: new Date(2026, 10, 28, 13).toISOString(), amountMinor: 700 }),
    event({ amountMinor: -1000 }),
  ];
  const today = totals(rows, 'today', now);
  assert.equal(today.count, 2);
  assert.equal(today.amount, 1200);
  assert.equal(today.verified, 1000);
  assert.equal(totals(rows, 'week', now).amount, 1900);
  assert.equal(totals(rows, 'month', now).amount, 2400);
});
