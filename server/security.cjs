'use strict';

const net = require('node:net');

const error = (status, message) => Object.assign(new Error(message), { status });

function parseInteger(env, name, fallback, minimum, maximum) {
  const value = env[name] === undefined || env[name] === '' ? fallback : Number(env[name]);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error('Invalid configuration: ' + name);
  }
  return value;
}

function normalizeIp(value) {
  if (typeof value !== 'string') return null;
  const candidate = value.startsWith('::ffff:') && net.isIP(value.slice(7)) === 4 ? value.slice(7) : value;
  return net.isIP(candidate) ? candidate.toLowerCase() : null;
}

function httpsUrl(value, { originOnly = false } = {}) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash
      || (originOnly && (url.search || url.pathname !== '/'))) return null;
    return url;
  } catch {
    return null;
  }
}

function loadConfig(env) {
  if (env.NODE_ENV && !['development', 'test', 'production'].includes(env.NODE_ENV)) {
    throw new Error('Invalid configuration: NODE_ENV');
  }
  const config = { ...env };
  if (env.GEBI_SERVICE_MODE && !['messages', 'legacy'].includes(env.GEBI_SERVICE_MODE)) {
    throw new Error('Invalid configuration: GEBI_SERVICE_MODE');
  }
  config.messageService = env.GEBI_SERVICE_MODE === 'messages';
  config.production = env.NODE_ENV === 'production';
  // Native message-service sessions persist in OS-backed secure storage. Bound both
  // inactivity and total lifetime; never use an irrevocable, non-expiring bearer token.
  const idleLimit = config.messageService ? 2592000 : 604800;
  const absoluteLimit = config.messageService ? 7776000 : 2592000;
  config.sessionIdleMs = parseInteger(env, 'SESSION_IDLE_SECONDS', idleLimit, 300, idleLimit) * 1000;
  config.sessionAbsoluteMs = parseInteger(env, 'SESSION_ABSOLUTE_SECONDS', absoluteLimit, 3600, absoluteLimit) * 1000;
  if (config.sessionIdleMs > config.sessionAbsoluteMs) {
    throw new Error('Invalid configuration: SESSION_IDLE_SECONDS exceeds SESSION_ABSOLUTE_SECONDS');
  }
  config.rateLimitPerMinute = parseInteger(env, 'RATE_LIMIT_PER_MINUTE', 600, 30, 20000);
  config.pushWorkerIntervalMs = parseInteger(env, 'PUSH_WORKER_INTERVAL_MS', 5000, 1000, 60000);
  config.pushMaxAttempts = parseInteger(env, 'PUSH_MAX_ATTEMPTS', 12, 1, 20);
  const proxies = (env.TRUSTED_PROXY_IPS || '').split(',').map((part) => part.trim()).filter(Boolean);
  if (proxies.some((ip) => !normalizeIp(ip))) throw new Error('Invalid configuration: TRUSTED_PROXY_IPS');
  config.trustedProxies = new Set(proxies.map(normalizeIp));
  config.pushConfigured = typeof env.EXPO_ACCESS_TOKEN === 'string' && !!env.EXPO_ACCESS_TOKEN.trim();

  if (config.production) {
    const secrets = config.messageService
      ? ['OTP_SECRET', 'OPERATOR_TOKEN', 'TRIAL_IDENTITY_SECRET']
      : ['OTP_SECRET', 'PAYMENT_WEBHOOK_SECRET', 'OPERATOR_TOKEN'];
    for (const name of secrets) {
      if (typeof env[name] !== 'string' || env[name].trim().length < 32) {
        throw new Error('Production configuration required: ' + name);
      }
    }
    if (new Set(secrets.map((name) => env[name])).size !== secrets.length) {
      throw new Error('Production secrets must be independent');
    }
    for (const name of (config.messageService ? ['OTP_PROVIDER_TOKEN'] : ['OTP_PROVIDER_TOKEN', 'EXPO_ACCESS_TOKEN'])) {
      if (typeof env[name] !== 'string' || !env[name].trim()) {
        throw new Error('Production configuration required: ' + name);
      }
    }
    if (config.messageService && !env.GEBI_ENTITLEMENT_PRIVATE_KEY && !env.GEBI_ENTITLEMENT_PRIVATE_KEY_FILE) {
      throw new Error('Production message entitlement signing key required');
    }
    if (config.messageService && !env.GEBI_SERVICE_CONFIG_FILE) {
      throw new Error('Production message service configuration file required');
    }
    if (!httpsUrl(env.OTP_PROVIDER_URL)) throw new Error('Production HTTPS adapter required: OTP_PROVIDER_URL');
    if (!httpsUrl(env.PUBLIC_API_ORIGIN, { originOnly: true })) {
      throw new Error('Production HTTPS origin required: PUBLIC_API_ORIGIN');
    }
    if (env.WEB_ORIGIN && !httpsUrl(env.WEB_ORIGIN, { originOnly: true })) {
      throw new Error('Production HTTPS origin required: WEB_ORIGIN');
    }
    if (!env.DB_PATH || env.DB_PATH === ':memory:') throw new Error('Production durable database required: DB_PATH');
    if (!config.trustedProxies.size) throw new Error('Production proxy allowlist required: TRUSTED_PROXY_IPS');
  }
  return config;
}

function requestIdentity(request, config) {
  const peer = normalizeIp(request.socket.remoteAddress) || 'unknown';
  const trusted = config.trustedProxies.has(peer);
  let ip = peer;
  let secure = request.socket.encrypted === true;
  if (trusted) {
    const proto = request.headers['x-forwarded-proto'];
    if (proto !== undefined && proto !== 'http' && proto !== 'https') {
      throw error(400, 'Invalid forwarded protocol');
    }
    secure ||= proto === 'https';
    const forwarded = request.headers['x-forwarded-for'];
    if (forwarded !== undefined) {
      if (typeof forwarded !== 'string') throw error(400, 'Invalid forwarded address');
      const chain = forwarded.split(',').map((entry) => normalizeIp(entry.trim()));
      if (!chain.length || chain.length > 10 || chain.some((entry) => !entry)) {
        throw error(400, 'Invalid forwarded address');
      }
      // The trusted edge must append the socket peer or overwrite the forwarded chain.
      // Walk right-to-left, stopping at the first address outside the explicit trust boundary.
      for (let index = chain.length - 1; index >= 0; index -= 1) {
        ip = chain[index];
        if (!config.trustedProxies.has(ip)) break;
      }
    } else if (config.production && secure) {
      throw error(400, 'Forwarded client address required');
    }
  }
  return { ip, secure };
}

function applySecurityHeaders(response, production) {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Referrer-Policy', 'no-referrer');
  if (production) response.setHeader('Strict-Transport-Security', 'max-age=31536000');
}

module.exports = { loadConfig, normalizeIp, requestIdentity, applySecurityHeaders };
