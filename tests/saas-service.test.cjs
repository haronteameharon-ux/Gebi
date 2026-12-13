'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Exercise the real SaaS hook with controllable storage, network, React and native
// adapters. These prove ordering/failure behavior, not Android rendering/audio.
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
function harness(options = {}) {
  const slots = [];
  let slot = 0, dirty = true, pendingEffects = [], api;
  let storedToken = Object.hasOwn(options, 'token') ? options.token : 'session-a';
  let captureOwner = options.captureOwner || '';
  let captureEnabled = !!captureOwner;
  let appStateListener, detectionListener;
  const requests = [], storage = [], native = [], timers = [];
  const equal = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const React = {
    useState(initial) { const i = slot++; if (!slots[i]) slots[i] = { value: typeof initial === 'function' ? initial() : initial }; return [slots[i].value, (value) => { const next = typeof value === 'function' ? value(slots[i].value) : value; if (!Object.is(next, slots[i].value)) { slots[i].value = next; dirty = true; } }]; },
    useRef(initial) { const i = slot++; if (!slots[i]) slots[i] = { current: initial }; return slots[i]; },
    useCallback(fn, deps) { const i = slot++; if (!slots[i] || !equal(slots[i].deps, deps)) slots[i] = { fn, deps }; return slots[i].fn; },
    useEffect(effect, deps) { const i = slot++; if (!slots[i] || !equal(slots[i].deps, deps)) { const previous = slots[i]; slots[i] = { deps, cleanup: previous?.cleanup }; pendingEffects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = effect(); }); } },
  };
  const account = (name = 'Merchant A', extra = {}) => ({
    profile: { id: 'user-a', name, phone: '+251912345678' },
    subscription: { status: 'trial', accessAllowed: true, serverTime: '2027-01-01T00:00:00.000Z', accessUntil: '2027-01-16T00:00:00.000Z' },
    settings: { enabled: true, voice: true, overlay: false, hideAmount: true, language: 'en', voiceLanguage: 'en' },
    selectedBankIds: ['cbe'], onboardingCompleted: true, ...extra,
  });
  const request = async (route, args = {}) => {
    requests.push({ route, args });
    const result = await options.request?.(route, args, { account });
    if (result !== undefined) return result;
    if (route === '/v1/app-config') return { version: 'test-config', otpDigits: 6, banks: [], plan: { trialDays: 15, amountMinor: 2000, currency: 'ETB' } };
    if (route === '/v1/me') return account();
    if (route === '/v1/device/config') return { token: args.token === 'session-b' ? 'signed-user-b' : 'signed-user-a' };
    if (route === '/v1/auth/verify') return { token: 'session-b', profile: { id: 'user-b' } };
    return {};
  };
  const state = () => ({ available: true, active: captureEnabled && !!captureOwner, enabled: captureEnabled, owner: captureOwner });
  const source = fs.readFileSync(path.join(__dirname, '../src/ui/useSaasService.js'), 'utf8')
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\n/gm, '')
    .replace(/^export\s+/gm, '');
  const loaded = vm.runInNewContext(`${source}\n;({useSaasService})`, {
    ...React, apiReady: options.apiReady !== false, request,
    getToken: async () => options.getToken ? options.getToken() : storedToken,
    storeToken: async (value) => { storage.push(value); await options.storeToken?.(value); storedToken = value; },
    captureAvailable: options.captureAvailable !== false,
    getCaptureState: async () => { await options.getCaptureState?.(); return state(); },
    readDetectedPayments: async () => captureOwner ? [{ id: 'receipt-' + captureOwner, bank: 'cbe', reference: 'TEST12345', amountMinor: 2000 }] : [],
    configureCapture: async (value) => { native.push({ action: 'configure-start', value }); await options.configureCapture?.(value); captureOwner = value.signedConfig.replace('signed-', ''); captureEnabled = value.preferences.enabled; native.push({ action: 'configure-done', value }); return state(); },
    setCapturePreferences: async (value) => { native.push({ action: 'preferences', value }); captureEnabled = value.enabled ?? captureEnabled; return state(); },
    clearCaptureSession: async () => { native.push({ action: 'clear' }); await options.clearCaptureSession?.(); captureOwner = ''; captureEnabled = false; },
    subscribeDetectedPayments: (callback) => { detectionListener = callback; return () => { detectionListener = null; }; },
    AppState: { currentState: 'active', addEventListener: (_event, callback) => { appStateListener = callback; return { remove() { appStateListener = null; } }; } },
    setInterval: (fn, ms) => { const item = { fn, ms }; timers.push(item); return item; },
    clearInterval: (id) => { id.removed = true; }, setTimeout, clearTimeout, console,
  }, { filename: 'src/ui/useSaasService.js' });
  function render() { dirty = false; slot = 0; pendingEffects = []; api = loaded.useSaasService(); const effects = pendingEffects; pendingEffects = []; effects.forEach((effect) => effect()); }
  async function flush() { for (let i = 0; i < 40; i++) { await new Promise((resolve) => setImmediate(resolve)); if (dirty) render(); else if (i > 3) return; } throw new Error('Hook did not settle'); }
  render();
  return { flush, get api() { return api; }, get storedToken() { return storedToken; }, get captureOwner() { return captureOwner; }, requests, storage, native, account,
    foreground: () => appStateListener?.('active'), detect: () => detectionListener?.(), tick: () => timers.filter((item) => !item.removed).forEach((item) => item.fn()),
    close() { for (const item of slots) item?.cleanup?.(); },
  };
}

test('SaaS mode has no fabricated login or receipts when API is unconfigured', async (t) => {
  const h = harness({ token: null, apiReady: false }); t.after(h.close); await h.flush();
  assert.equal(h.api.account, null);
  assert.equal(h.api.receipts.length, 0);
  assert.equal(h.requests.length, 0);
});

test('transient public configuration outage preserves stored session and restores on retry', async (t) => {
  let offline = true;
  const h = harness({ request: (route) => { if (route === '/v1/app-config' && offline) throw Object.assign(new Error('Network unavailable'), { status: 0 }); } });
  t.after(h.close); await h.flush();
  assert.equal(h.storedToken, 'session-a');
  assert.equal(h.api.account, null);
  assert.equal(h.storage.includes(null), false);
  assert.equal(h.api.loading, false);
  offline = false; await h.api.refresh(); await h.flush();
  assert.equal(h.api.account.profile.id, 'user-a');
  assert.equal(h.captureOwner, 'user-a');
});

test('transient authenticated refresh preserves account but a real 401 clears local session', async (t) => {
  let status = 0;
  const h = harness({ request: (route) => { if (route === '/v1/me' && status) throw Object.assign(new Error('Test failure'), { status }); } });
  t.after(h.close); await h.flush();
  const original = h.api.account;
  status = 503; await h.api.refresh(); await h.flush();
  assert.equal(h.api.account, original);
  assert.equal(h.storedToken, 'session-a');
  status = 401; await h.api.refresh(); await h.flush();
  assert.equal(h.api.account, null);
  assert.equal(h.storedToken, null);
  assert.equal(h.captureOwner, '');
  assert.equal(h.api.receipts.length, 0);
});

test('missing auth token clears a native entitlement left by a previous session', async (t) => {
  const h = harness({ token: null, captureOwner: 'old-user' }); t.after(h.close); await h.flush();
  assert.equal(h.captureOwner, '');
  assert.equal(h.api.account, null);
  assert.equal(h.requests.some((item) => item.route === '/v1/me'), false);
});

test('older refresh cannot overwrite a newer settings snapshot or resume capture', async (t) => {
  let meCount = 0;
  const slow = deferred();
  const h = harness({ request: (route, _args, { account }) => {
    if (route === '/v1/me') {
      meCount++;
      if (meCount === 2) return slow.promise;
      if (meCount >= 3) return account('Updated Merchant', { settings: { enabled: false, voice: false } });
    }
  } });
  t.after(h.close); await h.flush();
  h.foreground(); await h.flush();
  h.foreground(); await h.flush();
  assert.equal(h.api.account.profile.name, 'Updated Merchant');
  slow.resolve(h.account('Stale Merchant', { settings: { enabled: true, voice: true } })); await h.flush();
  assert.equal(h.api.account.profile.name, 'Updated Merchant');
  assert.equal(h.api.account.settings.enabled, false);
  assert.equal(h.api.capture.active, false);
});

test('sign-out waits out in-flight native configure then clears the final native state', async (t) => {
  let hold = false;
  const configure = deferred();
  const h = harness({ configureCapture: () => hold ? configure.promise : undefined });
  t.after(h.close); await h.flush();
  hold = true; h.foreground(); await h.flush();
  const logout = h.api.signOut(); await h.flush();
  configure.resolve(); await logout; await h.flush();
  assert.equal(h.api.account, null);
  assert.equal(h.storedToken, null);
  assert.equal(h.captureOwner, '');
  const last = h.native.at(-1);
  assert.equal(last.action, 'clear');
});

test('native cleanup failure cannot preserve a persisted login or visible old account', async (t) => {
  let failClear = false;
  const h = harness({ clearCaptureSession: () => { if (failClear) throw new Error('Synthetic storage failure'); } });
  t.after(h.close); await h.flush();
  failClear = true; await h.api.signOut(); await h.flush();
  assert.equal(h.storedToken, null);
  assert.equal(h.api.account, null);
  assert.equal(h.api.receipts.length, 0);
  assert.ok(h.api.error, 'cleanup failure remains visible rather than claiming native state cleared');
});

test('late secure-storage restore cannot resurrect auth after hook unmount', async () => {
  const restore = deferred();
  const h = harness({ getToken: () => restore.promise });
  h.close(); restore.resolve('stale-token');
  await h.flush();
  assert.equal(h.requests.length, 0);
  assert.equal(h.native.some((item) => item.action === 'configure-start'), false);
});

test('a pending initial token read cannot undo a completed local sign-out', async (t) => {
  const restore = deferred();
  const h = harness({ token: 'old-persisted-token', getToken: () => restore.promise });
  t.after(h.close);
  await h.api.signOut(); await h.flush();
  restore.resolve('old-persisted-token'); await h.flush();
  h.tick(); await h.flush();
  assert.equal(h.api.account, null);
  assert.equal(h.storedToken, null);
  assert.equal(h.requests.some((item) => item.route === '/v1/me'), false);
});

test('successful identity switch clears previous native capture even when subsequent config refresh is offline', async (t) => {
  let switched = false;
  const h = harness({ captureOwner: 'user-a', request: (route, args, { account }) => {
    if (route === '/v1/me' && args.token === 'session-a') throw Object.assign(new Error('Snapshot unavailable'), { status: 503 });
    if (route === '/v1/auth/verify') {
      switched = true;
      return { token: 'session-b', ...account('Merchant B', { profile: { id: 'user-b', name: 'Merchant B' } }) };
    }
    if (route === '/v1/app-config' && switched) throw Object.assign(new Error('Configuration unavailable'), { status: 503 });
  } });
  t.after(h.close); await h.flush();
  assert.equal(h.api.account, null);
  await h.api.verifyCode('synthetic-challenge', '123456'); await h.flush();
  assert.equal(h.api.account.profile.id, 'user-b');
  assert.notEqual(h.captureOwner, 'user-a');
});

test('401 during signed device configuration revokes session as an authentication failure', async (t) => {
  let revoked = false;
  const h = harness({ request: (route) => { if (revoked && route === '/v1/device/config') throw Object.assign(new Error('Sign in required'), { status: 401 }); } });
  t.after(h.close); await h.flush();
  revoked = true; await h.api.refresh(); await h.flush();
  assert.equal(h.api.account, null);
  assert.equal(h.storedToken, null);
  assert.equal(h.captureOwner, '');
});

test('402 during signed device configuration pauses capture without signing the user out', async (t) => {
  let expired = false;
  const h = harness({ request: (route) => { if (expired && route === '/v1/device/config') throw Object.assign(new Error('Access expired'), { status: 402 }); } });
  t.after(h.close); await h.flush();
  assert.equal(h.api.capture.active, true);
  expired = true; await h.api.refresh(); await h.flush();
  assert.equal(h.storedToken, 'session-a');
  assert.equal(h.api.account.profile.id, 'user-a');
  assert.equal(h.api.capture.active, false);
});

test('returning users send phone only while registration includes a trimmed name', async (t) => {
  const h = harness({ token: null }); t.after(h.close); await h.flush();
  await h.api.sendCode(undefined, '+251912345678'); await h.flush();
  let call = h.requests.filter((r) => r.route === '/v1/auth/start').at(-1);
  assert.equal(call.args.body.phone, '+251912345678');
  assert.equal(Object.hasOwn(call.args.body, 'name'), false);
  await h.api.sendCode('  New Merchant  ', '+251912345679'); await h.flush();
  call = h.requests.filter((r) => r.route === '/v1/auth/start').at(-1);
  assert.equal(call.args.body.name, 'New Merchant');
});
