'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');

function validateEntitlementKey(value) {
  const error = 'Set GEBI_ENTITLEMENT_PUBLIC_KEY to the matching RSA public key (at least 2048 bits); never bundle a private signing key.';
  try {
    if (typeof value !== 'string' || !value.trim()) return [error];
    const pem = value.includes('-----BEGIN') ? value : Buffer.from(value, 'base64').toString('utf8');
    if (/PRIVATE KEY/.test(pem) || !/-----BEGIN PUBLIC KEY-----/.test(pem)) return [error];
    const key = crypto.createPublicKey(pem);
    if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 2048) return [error];
    return [];
  } catch { return [error]; }
}

function validateFirebaseFile(file, readFile = fs.readFileSync) {
  const error = 'Android push requires a Firebase client google-services.json for com.gebi.app via GEBI_GOOGLE_SERVICES_FILE; never supply a service-account private key.';
  if (typeof file !== 'string' || !file.trim()) return [error];
  try {
    const data = JSON.parse(readFile(file, 'utf8'));
    if (data.private_key || data.type === 'service_account'
      || typeof data.project_info?.project_number !== 'string'
      || typeof data.project_info?.project_id !== 'string'
      || !Array.isArray(data.client)
      || !data.client.some(client => client.client_info?.android_client_info?.package_name === 'com.gebi.app'
        && Array.isArray(client.api_key) && client.api_key.some(key => typeof key.current_key === 'string' && key.current_key))) {
      return [error];
    }
    return [];
  } catch {
    return [error];
  }
}

function validateRelease(env, options = {}) {
  const errors = [];
  if (env.EXPO_PUBLIC_ENABLE_DEMO === '1') {
    errors.push('Sample mode must be disabled for a service release.');
  }
  try {
    const url = new URL(env.EXPO_PUBLIC_API_URL || '');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
      || host === 'localhost' || host === '::1' || host.endsWith('.localhost')
      || /^127\./.test(host) || host === '0.0.0.0') throw new Error();
  } catch {
    errors.push('Set EXPO_PUBLIC_API_URL to the HTTPS service address, without credentials or query parameters.');
  }
  const legacyPush = env.GEBI_SERVICE_MODE === 'legacy';
  if (legacyPush) {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
      .test(env.EXPO_PUBLIC_EAS_PROJECT_ID || '')) {
      errors.push('Set EXPO_PUBLIC_EAS_PROJECT_ID to the configured Expo project UUID for native push.');
    }
  } else {
    if (env.EAS_BUILD_PLATFORM === 'ios') {
      errors.push('iOS release blocked: iPhone cannot monitor other apps’ bank notifications. A separate supported iOS product and App Store billing are required.');
    }
    errors.push(...validateEntitlementKey(env.GEBI_ENTITLEMENT_PUBLIC_KEY));
    if (env.GEBI_ENABLE_NOTIFICATION_CAPTURE === '0') errors.push('Notification capture must be enabled for the Android message service.');
    if (!['direct', 'web'].includes(env.GEBI_DISTRIBUTION_CHANNEL || 'direct')) {
      errors.push('This release implements direct telebirr checkout. A Play release needs its own approved billing integration.');
    }
  }
  if (env.GEBI_ENABLE_SMS === '1') {
    errors.push('The optional SMS receiver is not approved for a production build; keep GEBI_ENABLE_SMS=0.');
  }
  for (const name of Object.keys(env)) {
    if (name.startsWith('EXPO_PUBLIC_') && /(?:SECRET|TOKEN|PASSWORD|PRIVATE_KEY|WEBHOOK_KEY)/i.test(name)
      && env[name]) {
      errors.push(`Keep ${name} on the server; public build values are readable in the app bundle.`);
    }
  }
  if (legacyPush && env.EAS_BUILD_PLATFORM === 'android') {
    errors.push(...validateFirebaseFile(env.GEBI_GOOGLE_SERVICES_FILE, options.readFile));
  }
  return errors;
}

if (require.main === module) {
  const errors = validateRelease(process.env);
  if (errors.length) {
    console.error('Service release configuration is incomplete:');
    for (const error of errors) console.error(`- ${error}`);
    process.exitCode = 1;
  } else {
    console.log('Public service build configuration passed. Provider credentials, signing, and device acceptance still require their own checks.');
  }
}

module.exports = { validateRelease, validateFirebaseFile, validateEntitlementKey };
