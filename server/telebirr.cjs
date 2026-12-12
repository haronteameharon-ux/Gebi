'use strict';

// Direct telebirr merchant integration. Merchant credentials and the platform
// verification key are provisioned by the operator, never shipped to the app.
const crypto = require('node:crypto');
const fs = require('node:fs');
const error = (status, message) => Object.assign(new Error(message), { status });
const RSA_OPTIONS = { padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 };
function https(value) {
  try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password && !u.hash ? u : null; }
  catch { return null; }
}
function canonicalize(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid telebirr payload');
  const result = {};
  for (const [key, entry] of Object.entries(value)) {
    if (['sign', 'sign_type', 'header', 'refund_info', 'openType', 'raw_request', 'wallet_reference_data'].includes(key)) continue;
    if (key === 'biz_content') {
      const inner = typeof entry === 'string' ? JSON.parse(entry) : entry;
      if (!inner || typeof inner !== 'object' || Array.isArray(inner)) throw new Error('Invalid telebirr business content');
      for (const [nestedKey, nestedValue] of Object.entries(inner)) {
        if (['sign', 'sign_type', 'header', 'refund_info', 'openType', 'raw_request', 'wallet_reference_data'].includes(nestedKey)) continue;
        if (Object.hasOwn(result, nestedKey) || Object.hasOwn(value, nestedKey)) throw new Error('Ambiguous telebirr signature fields');
        if (nestedValue === null || typeof nestedValue === 'object') throw new Error('Invalid telebirr signature value');
        result[nestedKey] = String(nestedValue);
      }
    } else {
      if (entry === null || typeof entry === 'object') throw new Error('Invalid telebirr signature value');
      if (Object.hasOwn(result, key)) throw new Error('Ambiguous telebirr signature fields');
      result[key] = String(entry);
    }
  }
  return Object.keys(result).sort().map((key) => key + '=' + result[key]).join('&');
}
function sign(value, privateKey) {
  return crypto.sign('sha256', Buffer.from(canonicalize(value)), { key: privateKey, ...RSA_OPTIONS }).toString('base64');
}
function verify(value, publicKey) {
  if (!value || value.sign_type !== 'SHA256WithRSA' || typeof value.sign !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.sign)) return false;
  try {
    return crypto.verify('sha256', Buffer.from(canonicalize(value)), { key: publicKey, ...RSA_OPTIONS }, Buffer.from(value.sign, 'base64'));
  } catch { return false; }
}
function minorToBirr(amount) {
  if (!Number.isSafeInteger(amount) || amount < 1) throw new Error('Invalid payment amount');
  return Math.floor(amount / 100) + '.' + String(amount % 100).padStart(2, '0');
}
function birrToMinor(value) {
  if (typeof value !== 'string' || !/^\d{1,9}(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, decimal = ''] = value.split('.');
  const result = Number(whole) * 100 + Number(decimal.padEnd(2, '0'));
  return Number.isSafeInteger(result) ? result : null;
}
function keyFromEnv(env, valueName, fileName, privateKey) {
  if (!env[valueName] && !env[fileName]) return null;
  const pem = env[fileName] ? fs.readFileSync(env[fileName], 'utf8') : env[valueName].replace(/\\n/g, '\n');
  const key = privateKey ? crypto.createPrivateKey(pem) : crypto.createPublicKey(pem);
  if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 2048) throw new Error('telebirr requires RSA keys of at least 2048 bits');
  return key;
}


function createTelebirrClient({ env, fetchImpl, clock }) {
  const merchantKey = keyFromEnv(env, 'TELEBIRR_MERCHANT_PRIVATE_KEY', 'TELEBIRR_MERCHANT_PRIVATE_KEY_FILE', true);
  const platformKey = keyFromEnv(env, 'TELEBIRR_PLATFORM_PUBLIC_KEY', 'TELEBIRR_PLATFORM_PUBLIC_KEY_FILE', false);
  const base = https(env.TELEBIRR_API_BASE_URL);
  const checkoutBase = https(env.TELEBIRR_CHECKOUT_BASE_URL);
  const notify = https(env.TELEBIRR_NOTIFY_URL);
  const credential = (name) => typeof env[name] === 'string' && !!env[name].trim();
  const configured = () => !!merchantKey && !!platformKey && !!base && !!checkoutBase && !!notify
    && ['TELEBIRR_FABRIC_APP_ID', 'TELEBIRR_APP_SECRET', 'TELEBIRR_APP_ID', 'TELEBIRR_MERCHANT_CODE'].every(credential);
  async function post(route, body, token) {
    try {
      const response = await fetchImpl(base.href.replace(/\/$/, '') + route, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-APP-Key': env.TELEBIRR_FABRIC_APP_ID,
          ...(token ? { Authorization: token } : {}) },
        body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(10000),
      });
      const value = await response.json();
      if (!response.ok || !value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Provider response');
      return value;
    } catch { throw error(503, 'telebirr is temporarily unavailable'); }
  }
  async function token() {
    if (!configured()) throw error(503, 'Direct telebirr merchant service is not configured');
    const response = await post('/payment/v1/token', { appSecret: env.TELEBIRR_APP_SECRET });
    if (typeof response.token !== 'string' || !response.token.trim() || response.token.length > 8192) throw error(503, 'telebirr authentication failed');
    return response.token;
  }
  function request(method, content) {
    const body = { timestamp: String(Math.floor(clock() / 1000)), nonce_str: crypto.randomBytes(16).toString('hex'), method, version: '1.0', biz_content: content, sign_type: 'SHA256WithRSA' };
    return { ...body, sign: sign(body, merchantKey) };
  }
  async function merchant(route, method, content) {
    const access = await token();
    const response = await post(route, request(method, content), access);
    if (!verify(response, platformKey)) throw error(503, 'telebirr response signature could not be verified');
    if (response.result !== 'SUCCESS' || !['0', 0].includes(response.code)) throw error(503, 'telebirr did not accept this request');
    const business = typeof response.biz_content === 'string' ? JSON.parse(response.biz_content) : response.biz_content;
    if (!business || typeof business !== 'object' || Array.isArray(business)) throw error(503, 'Invalid telebirr response');
    return business;
  }
  async function createCheckout({ reference, amountMinor, title }) {
    if (!configured()) throw error(503, 'Direct telebirr merchant service is not configured');
    const business = await merchant('/payment/v1/merchant/preOrder', 'payment.preorder', {
      notify_url: notify.href, appid: env.TELEBIRR_APP_ID, merch_code: env.TELEBIRR_MERCHANT_CODE,
      merch_order_id: reference, trade_type: 'Checkout', title,
      total_amount: minorToBirr(amountMinor), trans_currency: 'ETB', timeout_express: '120m',
    });
    if (typeof business.prepay_id !== 'string' || !/^[A-Za-z0-9_-]{1,180}$/.test(business.prepay_id)) throw error(503, 'telebirr did not return a checkout reference');
    const checkout = {
      appid: env.TELEBIRR_APP_ID, merch_code: env.TELEBIRR_MERCHANT_CODE,
      nonce_str: crypto.randomBytes(16).toString('hex'), prepay_id: business.prepay_id,
      timestamp: String(Math.floor(clock() / 1000)), sign_type: 'SHA256WithRSA',
    };
    const url = new URL(checkoutBase.href);
    for (const [key, value] of Object.entries(checkout)) url.searchParams.set(key, value);
    url.searchParams.set('sign', sign(checkout, merchantKey));
    // Version and trade type are transport fields in telebirr's hosted checkout.
    url.searchParams.set('version', '1.0');
    url.searchParams.set('trade_type', 'Checkout');
    return { checkoutUrl: url.href, prepayId: business.prepay_id };
  }
  async function query(reference) {
    const business = await merchant('/payment/v1/merchant/queryOrder', 'payment.queryorder', {
      appid: env.TELEBIRR_APP_ID, merch_code: env.TELEBIRR_MERCHANT_CODE, merch_order_id: reference,
    });
    if (business.merch_order_id !== reference || (business.merch_code !== undefined && business.merch_code !== env.TELEBIRR_MERCHANT_CODE)
      || (business.appid !== undefined && business.appid !== env.TELEBIRR_APP_ID)) throw error(409, 'telebirr order verification did not match');
    const status = business.order_status || business.trade_status;
    return {
      reference, amountMinor: birrToMinor(business.total_amount), currency: business.trans_currency,
      paid: status === 'PAY_SUCCESS' || status === 'Completed',
      terminal: ['ORDER_CLOSED', 'PAY_FAILED', 'PAY_CLOSED', 'Closed', 'Cancelled', 'Failed', 'Expired', 'Failure'].includes(status),
      providerStatus: typeof status === 'string' ? status : 'UNKNOWN',
    };
  }
  function verifyNotification(body) {
    if (!configured()) throw error(503, 'Direct telebirr merchant service is not configured');
    if (!verify(body, platformKey)) throw error(401, 'Invalid telebirr notification signature');
    if (body.appid !== env.TELEBIRR_APP_ID || body.merch_code !== env.TELEBIRR_MERCHANT_CODE
      || typeof body.merch_order_id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(body.merch_order_id)) throw error(400, 'Invalid telebirr merchant notification');
    return { reference: body.merch_order_id, paid: body.trade_status === 'Completed' };
  }
  return { configured, createCheckout, query, verifyNotification };
}
module.exports = { createTelebirrClient, canonicalize, sign, verify, minorToBirr, birrToMinor, keyFromEnv, RSA_OPTIONS };
