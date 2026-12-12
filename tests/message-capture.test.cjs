const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const crypto = require('node:crypto');

function adapter(native, platform = 'android', notifications = {}) {
  const code = fs.readFileSync(path.join(__dirname, '../src/messageCapture.js'), 'utf8');
  const names = [...code.matchAll(/^export\s+(?:async\s+)?(?:function|const)\s+(\w+)/gm)].map((match) => match[1]);
  const listeners = {};
  const value = vm.runInNewContext(`${code.replace(/^import[^\n]*\n/gm, '').replace(/^export\s+/gm, '')}\n;({${names.join(',')}})`, {
    Notifications: notifications, Platform: { OS: platform }, NativeModules: { GebiMessageCapture: native },
    NativeEventEmitter: class {
      addListener(name, fn) { listeners[name] = fn; return { remove() { delete listeners[name]; } }; }
    },
  });
  return { ...value, listeners };
}
const state = () => ({ notificationAccess: true, listenerConnected: true, overlayGranted: false,
  configured: true, enabled: true, active: true, activeRules: 1, accessUntil: 12345, configExpiresAt: 12345,
  detectedCount: 0, voiceState: 'idle' });
const record = () => ({ id: 'event-1', bank: 'new-bank', bankName: 'Configured Bank', reference: 'REF-12345',
  amountMinor: 12345, at: '2026-12-12T10:00:00.000Z', status: 'verified', source: 'provider',
  announcementStatus: 'spoken', rawMessage: 'must not cross bridge', phone: 'must not cross bridge' });

test('browser and iOS never simulate Android message permissions or detected money', async () => {
  for (const platform of ['web', 'ios']) {
    const api = adapter({ state: () => { throw new Error('must not call native'); } }, platform);
    assert.equal(api.captureAvailable, false);
    assert.equal((await api.getCaptureState()).available, false);
    assert.equal((await api.getCaptureState()).active, false);
    assert.equal((await api.readDetectedPayments()).length, 0);
    assert.equal((await api.configureCapture({})).available, false);
    await assert.rejects(api.requestNotificationAccess(), (error) => error.code === 'NATIVE_ANDROID_REQUIRED');
    await assert.rejects(api.requestOverlayAccess(), (error) => error.code === 'NATIVE_ANDROID_REQUIRED');
    await api.clearCaptureSession();
  }
});

test('native detection cannot become a verified bank receipt and only safe fields leave adapter', async () => {
  const good = record();
  const api = adapter({ events: async () => JSON.stringify([good, good, { ...good, id: 'wrong', amountMinor: -3 },
    { ...good, id: 'float', reference: 'REF-FLOAT', amountMinor: 1.2 },
    { ...good, id: 'huge', reference: 'REF-HUGE', amountMinor: 99999999999999999999 }]) });
  const events = await api.readDetectedPayments();
  assert.equal(events.length, 1);
  assert.equal(events[0].bank, 'new-bank', 'Configured institutions are not frozen into an app constant.');
  assert.equal(events[0].status, 'detected');
  assert.equal(events[0].source, 'notification');
  assert.equal(events[0].rawMessage, undefined);
  assert.equal(events[0].phone, undefined);
});

test('overlay grant alone never reports active bank message monitoring', async () => {
  const value = { ...state(), notificationAccess: false, overlayGranted: true };
  const api = adapter({ state: async () => JSON.stringify(value) });
  assert.equal((await api.getCaptureState()).active, false);
  value.notificationAccess = true; value.activeRules = 0;
  assert.equal((await api.getCaptureState()).active, false);
  value.activeRules = 2; value.configured = false;
  assert.equal((await api.getCaptureState()).active, false);
});

test('configuration forwards only the signed token plus allowlisted user preferences', async () => {
  let actual;
  const api = adapter({ configure: async (data) => { actual = JSON.parse(data); return JSON.stringify(state()); } });
  await api.configureCapture({ signedConfig: { token: 'c2lnbmVk.c2lnbmF0dXJl', payload: { untrusted: true } },
    preferences: { enabled: true, voice: true, voiceLanguage: 'am', overlay: true, rawMessage: 'private', subscription: 'paid' } });
  assert.equal(actual.signedConfig, 'c2lnbmVk.c2lnbmF0dXJl');
  assert.equal(actual.payload, undefined);
  assert.equal(actual.preferences.rawMessage, undefined);
  assert.equal(actual.preferences.subscription, undefined);
  assert.equal(actual.preferences.hideAmount, true);
  await assert.rejects(api.configureCapture({ signedConfig: 'unsigned' }), /server-signed/);
  await assert.rejects(api.configureCapture({ signedConfig: 'a.b', preferences: { quietStart: '99:30' } }), /HH:MM/);
});

test('partial preference updates do not reset unrelated consent or quiet hours', async () => {
  let actual;
  const api = adapter({ preferences: async (data) => { actual = JSON.parse(data); return state(); } });
  await api.setCapturePreferences({ voice: false });
  assert.deepEqual(actual, { voice: false });
});

test('native events are refresh hints and listeners are removed on cleanup', () => {
  const api = adapter({});
  const calls = [];
  const unsubscribe = api.subscribeDetectedPayments((...args) => calls.push(args));
  api.listeners.GebiDetectedPayment({ amountMinor: 99999, status: 'verified' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].length, 0);
  unsubscribe();
  assert.equal(api.listeners.GebiDetectedPayment, undefined);
});

function registration() {
  const source = fs.readFileSync(path.join(__dirname, '../plugins/withGebiNotifications.js'), 'utf8');
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports, process, Buffer,
    require(name) {
      if (name === '@expo/config-plugins') return {
        AndroidConfig: { Manifest: { getMainApplicationOrThrow(result) { return result.manifest.application[0]; } } },
      };
      return require(name);
    },
  });
  return module.exports.registration;
}

test('native registration requests explicit notification binding and optional overlay, without SMS/Accessibility', () => {
  const plugin = registration();
  const result = { modResults: { manifest: { application: [{ $: {} }] } } };
  plugin.manifest(result); plugin.manifest(result);
  const root = result.modResults.manifest;
  const permissions = root['uses-permission'].map((item) => item.$['android:name']);
  assert.equal(permissions.filter((name) => name.endsWith('SYSTEM_ALERT_WINDOW')).length, 1);
  assert.equal(permissions.some((name) => /READ_SMS|RECEIVE_SMS|BIND_ACCESSIBILITY_SERVICE/.test(name)), false);
  const services = root.application[0].service;
  assert.equal(services.length, 2);
  const listener = services.find((item) => item.$['android:name'].endsWith('GebiNotificationListener'));
  assert.equal(listener.$['android:permission'], 'android.permission.BIND_NOTIFICATION_LISTENER_SERVICE');
  const audio = services.find((item) => item.$['android:name'].endsWith('GebiAnnouncementService'));
  assert.equal(audio.$['android:exported'], 'false');
  assert.equal(audio.$['android:foregroundServiceType'], 'mediaPlayback');
  assert.equal(root.queries.length, 1);
});

test('native app includes only an RSA public verification key and package registration is idempotent', () => {
  const plugin = registration();
  const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pub = keys.publicKey.export({ type: 'spki', format: 'pem' });
  assert.equal(plugin.publicKey({ GEBI_ENTITLEMENT_PUBLIC_KEY: pub }), pub);
  assert.equal(plugin.publicKey({ GEBI_ENTITLEMENT_PUBLIC_KEY: Buffer.from(pub).toString('base64') }), pub);
  assert.equal(plugin.publicKey({}), '');
  assert.throws(() => plugin.publicKey({ GEBI_ENTITLEMENT_PUBLIC_KEY: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }) }), /PUBLIC/);
  const app = { modResults: { language: 'kt', contents: 'val packages = PackageList(this).packages.apply { }' } };
  plugin.application(app); plugin.application(app);
  assert.equal(app.modResults.contents.match(/add\(com.gebi.capture.GebiNotificationPackage\(\)\)/g).length, 1);
  for (const filename of plugin.sourceFiles) assert.ok(fs.existsSync(path.join(__dirname, '../native/android', filename)));
});


test('own notification permission is separate from bank-message notification access', async () => {
  let requests = 0;
  const value = { ...state(), notificationAccess: true, alertPermission: false };
  const api = adapter({ state: async () => value }, 'android', {
    getPermissionsAsync: async () => ({ granted: false, canAskAgain: true }),
    requestPermissionsAsync: async () => { requests++; value.alertPermission = true; },
  });
  assert.equal((await api.getCaptureState()).active, true, 'Message detection does not require posting alerts.');
  assert.equal((await api.getCaptureState()).alertPermission, false);
  assert.equal((await api.requestAlertPermission()).alertPermission, true);
  assert.equal(requests, 1);
});
