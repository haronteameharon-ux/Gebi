const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateRelease } = require('../scripts/check-release.cjs');

const valid = {
  EXPO_PUBLIC_API_URL: 'https://api.example.test',
  EXPO_PUBLIC_EAS_PROJECT_ID: '3d62cb89-3d72-4d42-9151-bf01f5caf550',
  EXPO_PUBLIC_ENABLE_DEMO: '0',
  GEBI_ENABLE_SMS: '0',
};

test('release configuration rejects an unconfigured or sample-enabled service', () => {
  assert.equal(validateRelease(valid).length, 0);
  assert.equal(validateRelease({}).length, 2);
  assert.match(validateRelease({ ...valid, EXPO_PUBLIC_ENABLE_DEMO: '1' }).join(), /Sample mode/);
  assert.match(validateRelease({ ...valid, GEBI_ENABLE_SMS: '1' }).join(), /SMS receiver/);
});

test('release configuration prevents insecure endpoints and public secrets without disclosing their values', () => {
  for (const url of ['http://api.example.test', 'https://localhost', 'https://127.0.0.1', 'https://[::1]',
    'https://user:password@api.example.test', 'https://api.example.test?token=hidden', 'https://api.example.test#hidden']) {
    assert.match(validateRelease({ ...valid, EXPO_PUBLIC_API_URL: url }).join(), /HTTPS service address/);
  }
  const errors = validateRelease({ ...valid, EXPO_PUBLIC_BANK_SECRET: 'synthetic-test-value' }).join();
  assert.match(errors, /EXPO_PUBLIC_BANK_SECRET/);
  assert.ok(!errors.includes('synthetic-test-value'));
});

test('Android release requires matching Firebase client configuration and rejects server private keys', () => {
  const env = { ...valid, EAS_BUILD_PLATFORM: 'android', GEBI_GOOGLE_SERVICES_FILE: 'client-config.json' };
  const read = value => ({ readFile: () => JSON.stringify(value) });
  const client = {
    project_info: { project_number: '123456789', project_id: 'synthetic-test-project' },
    client: [{ client_info: { android_client_info: { package_name: 'com.gebi.app' } }, api_key: [{ current_key: 'synthetic-public-client-key' }] }],
  };
  assert.equal(validateRelease(env, read(client)).length, 0);
  assert.match(validateRelease({ ...env, GEBI_GOOGLE_SERVICES_FILE: '' }, read(client)).join(), /Firebase client/);
  assert.match(validateRelease(env, read({ ...client, client: [] })).join(), /Firebase client/);
  const errors = validateRelease(env, read({ type: 'service_account', private_key: 'synthetic-private-key' })).join();
  assert.match(errors, /never supply a service-account/);
  assert.ok(!errors.includes('synthetic-private-key'));
});
