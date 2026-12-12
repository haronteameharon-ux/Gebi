'use strict';

const MAX_AMOUNT_MINOR = 99_999_999_999;
const BANKS = [
  { id: 'cbe', name: 'Commercial Bank of Ethiopia', short: 'CBE', mark: 'CBE', color: '#7042A1', bg: '#F0E8FA', type: 'bank' },
  { id: 'telebirr', name: 'telebirr', short: 'telebirr', mark: 't', color: '#08799A', bg: '#E2F5FA', type: 'wallet' },
  { id: 'awash', name: 'Awash Bank', short: 'Awash', mark: 'A', color: '#1456B0', bg: '#E8F0FF', type: 'bank' },
  { id: 'boa', name: 'Bank of Abyssinia', short: 'BOA', mark: 'B', color: '#A45D14', bg: '#FFF1DC', type: 'bank' },
  { id: 'dashen', name: 'Dashen Bank', short: 'Dashen', mark: 'D', color: '#27478B', bg: '#E8EEFA', type: 'bank' },
  { id: 'mpesa', name: 'M-PESA', short: 'M-PESA', mark: 'M', color: '#267747', bg: '#E5F5E9', type: 'wallet' },
  { id: 'coop', name: 'Cooperative Bank of Oromia', short: 'Coop', mark: 'C', color: '#09766E', bg: '#E1F2EF', type: 'bank' },
];
const UNKNOWN_BANK = {
  id: 'unknown', name: 'Unknown institution', short: 'Unknown', mark: '?',
  color: '#56646B', bg: '#EDF0F2', type: 'bank',
};
const bankFor = (id) => BANKS.find((bank) => bank.id === id) || UNKNOWN_BANK;
const validAmount = (value) => Number.isSafeInteger(value) && value > 0 && value <= MAX_AMOUNT_MINOR;

function phoneNumber(value) {
  if (typeof value !== 'string' || value.length > 64) return null;
  const compact = value.replace(/[\s()-]/g, '');
  const national = compact.replace(/^\+251|^251|^0/, '');
  return /^[79]\d{8}$/.test(national) ? '+251' + national : null;
}

function minor(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  // Commas must be thousands separators; stripping arbitrary commas can change a payment.
  if (!/^(?:\d{1,9}|\d{1,3}(?:,\d{3}){1,2})(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ''] = text.replace(/,/g, '').split('.');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return validAmount(amount) ? amount : null;
}

function formatMoney(amountMinor) {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) return '—';
  return (amountMinor / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function isQuiet(settings, now = new Date()) {
  if (!settings?.quiet) return false;
  const parse = (value) => {
    if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
    const [hours, minutes] = value.split(':').map(Number);
    return hours * 60 + minutes;
  };
  const start = parse(settings.quietStart);
  const end = parse(settings.quietEnd);
  // Invalid quiet-hour preferences must not unexpectedly produce sound.
  if (start === null || end === null) return true;
  const local = settings.timeZone === 'Africa/Addis_Ababa' && typeof now.getTime === 'function'
    ? new Date(now.getTime() + 3 * 3_600_000) : null;
  const current = local ? local.getUTCHours() * 60 + local.getUTCMinutes()
    : now.getHours() * 60 + now.getMinutes();
  return start === end || (start < end ? current >= start && current < end : current >= start || current < end);
}

function validEvent(event) {
  return !!event && BANKS.some((bank) => bank.id === event.bank)
    && validAmount(event.amountMinor)
    && ['demo', 'detected', 'verified'].includes(event.status)
    && event.at != null && Number.isFinite(new Date(event.at).getTime());
}

function uniqueEvents(first, second) {
  const events = new Map();
  const rank = { demo: 0, detected: 1, verified: 2 };
  for (const event of [...first, ...second]) {
    if (!validEvent(event)) continue;
    const identity = event.reference || event.id;
    if (typeof identity !== 'string' || !identity) continue;
    const key = event.bank + ':' + identity;
    const previous = events.get(key);
    if (!previous || rank[event.status] >= rank[previous.status]) events.set(key, event);
  }
  return [...events.values()].sort((left, right) => new Date(right.at) - new Date(left.at));
}

function totals(transactions, period = 'today', now = new Date()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (period === 'week') start.setDate(start.getDate() - 6);
  if (period === 'month') start.setDate(1);
  const list = transactions.filter((event) => validEvent(event)
    && new Date(event.at) >= start && new Date(event.at) <= now);
  return {
    amount: list.reduce((sum, event) => sum + event.amountMinor, 0),
    verified: list.filter((event) => event.status === 'verified').reduce((sum, event) => sum + event.amountMinor, 0),
    count: list.length,
    list,
  };
}

// Synthetic fixtures only. Authentic bank sender rules must be independently validated.
function parseSample(bank, body, sender, allowlist) {
  if (!BANKS.some((entry) => entry.id === bank) || typeof body !== 'string' || body.length > 2000
    || typeof sender !== 'string' || !Array.isArray(allowlist?.[bank]) || !allowlist[bank].includes(sender)
    || /\b(otp|pin|password|failed|reversed|debited|withdrawn|sent)\b/i.test(body)) return null;
  const amounts = [...body.matchAll(/\b(?:credited with|received)\s*(?:ETB|Birr)\s*([0-9][0-9,.]*)(?=\s|$|[;!?])/gi)];
  const references = [...body.matchAll(/\b(?:Ref(?:erence)?|Transaction ID)\s*[:#]\s*([A-Za-z0-9-]{5,64})(?![A-Za-z0-9-])\b/gi)];
  if (amounts.length !== 1 || references.length !== 1) return null;
  const amountMinor = minor(amounts[0][1].replace(/\.$/, ''));
  return amountMinor ? { bank, amountMinor, reference: references[0][1], status: 'detected' } : null;
}

module.exports = {
  BANKS, MAX_AMOUNT_MINOR, bankFor, phoneNumber, minor, formatMoney,
  isQuiet, uniqueEvents, totals, parseSample, validAmount,
};
