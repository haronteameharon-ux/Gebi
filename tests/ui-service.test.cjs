const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

// Exercise the actual session/delta hook with React and native adapters replaced.
// Device rendering, speech audibility and provider delivery require device testing.
function harness(options = {}) {
  const slots = [];
  let slot = 0, dirty = true, pendingEffects = [], api;
  const spoken = [], acceptedSpeech = [], requests = [], saved = [], cleared = [], configured = [], timers = new Set();
  let pushCallbacks;
  let storedCursor = options.cursor ?? null;
  const same = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const React = {
    useState(initial) {
      const i = slot++;
      if (!slots[i]) slots[i] = { value: typeof initial === 'function' ? initial() : initial };
      return [slots[i].value, value => {
        const next = typeof value === 'function' ? value(slots[i].value) : value;
        if (!Object.is(next, slots[i].value)) { slots[i].value = next; dirty = true; }
      }];
    },
    useRef(initial) {
      const i = slot++;
      if (!slots[i]) slots[i] = { current: initial };
      return slots[i];
    },
    useCallback(fn, deps) {
      const i = slot++;
      if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { fn, deps };
      return slots[i].fn;
    },
    useEffect(effect, deps) {
      const i = slot++;
      if (!slots[i] || !same(slots[i].deps, deps)) {
        const previous = slots[i];
        slots[i] = { deps, cleanup: previous?.cleanup };
        pendingEffects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = effect(); });
      }
    },
  };
  const receipt = (id, cursor) => ({ id, cursor: String(cursor), bank: 'cbe', reference: `REF-${id}`, amountMinor: 12345, status: 'verified', at: '2020-01-01T10:00:00Z', receivedAt: new Date().toISOString() });
  const me = options.me || {
    profile: { id: 'user-a', phone: '+251912345678', name: 'Merchant' },
    accounts: [], transactions: [receipt('existing', 7)], eventCursor: '7',
    settings: { language: 'en', voiceLanguage: 'en', timeZone: 'Africa/Addis_Ababa' },
    service: { paymentWebhookConfigured: false, pushConfigured: false, linkedAccounts: 0, currentSessionPushRegistered: false, notifications: { pending: 0, failed: 0 } },
  };
  const baseHistory = { transactions: [], nextCursor: null, hasMore: false, summary: { amountMinor: 0, count: 0 }, dailyTotals: [], timeZone: 'Africa/Addis_Ababa' };
  const request = async (url, args = {}) => {
    requests.push({ url, args });
    const customized = await options.request?.(url, args, { receipt, me, baseHistory });
    if (customized !== undefined) return customized;
    if (url === '/v1/me') return me;
    if (url.startsWith('/v1/events?')) return { transactions: [], nextCursor: '7', hasMore: false };
    if (url.startsWith('/v1/transactions?')) return baseHistory;
    if (url === '/v1/sessions') return { sessions: [] };
    return {};
  };
  const source = fs.readFileSync(path.join(__dirname, '../src/ui/usePaymentService.js'), 'utf8')
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\n/gm, '')
    .replace(/^export\s+/gm, '');
  const defaults = { language: 'en', voiceLanguage: 'en', voice: true, quiet: false, quietStart: '22:00', quietEnd: '06:00', hideAmount: true, notifications: false, sms: false, timeZone: 'Africa/Addis_Ababa' };
  const loaded = vm.runInNewContext(`${source}\n;({usePaymentService})`, {
    ...React,
    require: name => { if (name === '../domain.cjs') return require('../src/domain.cjs'); throw new Error(name); },
    process: { env: options.demo ? { EXPO_PUBLIC_ENABLE_DEMO: '1' } : {} },
    apiReady: options.apiReady !== false, request,
    getToken: async () => Object.hasOwn(options,'token') ? options.token : 'session-token', storeToken: async token => { cleared.push(['token', token]); },
    getSyncCursor: async () => storedCursor,
    storeSyncCursor: async (userId, cursor) => { storedCursor = cursor; saved.push([userId, cursor]); },
    clearSyncCursor: async userId => { storedCursor = null; cleared.push(['cursor', userId]); },
    configureVoiceContext: async user => {configured.push(user);}, clearVoiceHistory: async () => { cleared.push(['voice']); }, stopVoice: () => {},
    announce: (payment, settings, onError) => {
      spoken.push({ payment, settings });
      const reason=typeof options.speechError==='function'?options.speechError(payment):options.speechError;
      if(reason)onError(Object.assign(new Error(reason),{code:reason}));
      else acceptedSpeech.push(payment.id);
      return !reason;
    },
    registerPush: async () => 'ExponentPushToken[test]',
    getNotificationState: async () => options.notificationState?.() || ({ supported: false, configured: false, granted: false, status: 'unsupported' }),
    subscribePush: (_refresh,callbacks) => {pushCallbacks=callbacks;return ()=>{};}, clearNotifications: async () => { cleared.push(['notifications']); },
    smsAvailable: false, syncSms: async () => {}, smsEvents: async () => [], clearSms: async () => {},
    defaults, tr: (_language, key) => key,
    AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
    setTimeout: (fn, ms) => { const id = setTimeout(fn, ms); timers.add(id); return id; },
    clearTimeout: id => { timers.delete(id); clearTimeout(id); },
    setInterval: (fn, ms) => { const id = setInterval(fn, ms); timers.add(id); return id; },
    clearInterval: id => { timers.delete(id); clearInterval(id); },
    Date: class extends Date {constructor(...args){super(...(args.length?args:[options.now?.()??Date.now()]));}static now(){return options.now?.()??Date.now();}},
    console,
  }, { filename: 'src/ui/usePaymentService.js' });
  function render() {
    dirty = false; slot = 0; pendingEffects = [];
    api = loaded.usePaymentService();
    const effects = pendingEffects;
    pendingEffects = [];
    for (const effect of effects) effect();
  }
  async function flush() {
    for (let i = 0; i < 30; i++) {
      await new Promise(resolve => setImmediate(resolve));
      if (dirty) render();
      else if (i > 3) return;
    }
    throw new Error('Hook did not settle');
  }
  render();
  return {
    flush, get api() { return api; }, get pushCallbacks(){return pushCallbacks;}, spoken, acceptedSpeech, requests, saved, cleared, configured,
    get cursor() { return storedCursor; },
    close() { for (const entry of slots) entry?.cleanup?.(); for (const timer of timers) { clearTimeout(timer); clearInterval(timer); } },
  };
}

test('normal unconfigured service does not expose or create a demo ledger', async t => {
  const h = harness({ apiReady: false, token: null }); t.after(h.close);
  await h.flush();
  h.api.enterDemo({ accounts: [{ id: 'fake' }], transactions: [{ id: 'fake' }] });
  await h.flush();
  assert.equal(h.api.network, 'unconfigured');
  assert.equal(h.api.mode, null);
  assert.equal(h.api.accounts.length, 0);
  assert.equal(h.api.tx.length, 0);
  assert.equal(h.requests.length, 0);
});

test('first authenticated snapshot remains silent and establishes the per-user cursor', async t => {
  const h = harness(); t.after(h.close); await h.flush();
  assert.equal(h.api.mode, 'live');
  assert.equal(h.api.profile.id, 'user-a');
  assert.equal(h.api.tx.length, 1);
  assert.equal(h.spoken.length, 0);
  assert.equal(h.cursor, '7');
  assert.ok(h.saved.some(([user, cursor]) => user === 'user-a' && cursor === '7'));
});

test('stored cursor recovers delayed receipts in ingestion order without timestamp dropping', async t => {
  const h = harness({ cursor: '5', request: (url, _args, { receipt }) => {
    if (url.includes('/v1/events?after=5')) return { transactions: [receipt('late-six', 6), receipt('late-seven', 7)], nextCursor: '7', hasMore: false };
  }}); t.after(h.close); await h.flush();
  assert.deepEqual(h.spoken.map(item => item.payment.id), ['late-six', 'late-seven']);
  assert.equal(h.cursor, '7');
  await h.api.refresh({ manual: true }); await h.flush();
  assert.equal(h.spoken.length, 2);
});

test('ahead-of-database cursor resets silently from a fresh snapshot', async t => {
  const h = harness({ cursor: '99', request: url => {
    if (url.includes('/v1/events?after=99')) throw Object.assign(new Error('cursor ahead'), { status: 409 });
  }}); t.after(h.close); await h.flush();
  assert.equal(h.api.network, 'online');
  assert.equal(h.cursor, '7');
  assert.equal(h.spoken.length, 0);
  assert.equal(h.api.notice, 'historyResynchronized');
});

test('transient restore outage preserves session and waits to reconnect without a pretend login', async t => {
  const h = harness({ request: url => { if (url === '/v1/me') throw new Error('offline'); } });
  t.after(h.close); await h.flush();
  assert.equal(h.api.mode, 'restoring');
  assert.equal(h.api.network, 'offline');
  assert.equal(h.api.tx.length, 0);
  assert.equal(h.api.profile.id, null);
  assert.ok(!h.cleared.some(([kind]) => kind === 'token'));
});

test('paged history preserves full-result aggregates and clears stale rows when filters change', async t => {
  const h = harness({ request: (url, _args, { receipt, baseHistory }) => {
    if (url.startsWith('/v1/transactions?') && url.includes('limit=50')) {
      if (url.includes('bank=telebirr')) throw new Error('offline');
      const append = url.includes('before=51');
      return { ...baseHistory, transactions: [receipt(append ? 'older-page' : 'first-page', append ? 50 : 100)], nextCursor: append ? null : '51', hasMore: !append, summary: { amountMinor: 99900000, count: 625 } };
    }
  }}); t.after(h.close); await h.flush();
  await h.api.loadHistory({ period: 'month', bank: 'all', text: '' }); await h.flush();
  assert.equal(h.api.history.summary.count, 625);
  assert.equal(h.api.history.transactions.length, 1);
  await h.api.loadHistory({ before: h.api.history.nextCursor }, { append: true }); await h.flush();
  assert.equal(h.api.history.transactions.length, 2);
  assert.equal(h.api.history.summary.amountMinor, 99900000);
  await h.api.loadHistory({ bank: 'telebirr' }); await h.flush();
  assert.equal(h.api.history.error, true);
  assert.equal(h.api.history.transactions.length, 0);
  assert.equal(h.api.history.summary, null);
});

test('a full speech queue retains the unconsumed cursor while payment records stay visible', async t => {
  const h = harness({ cursor: '6', speechError: 'QUEUE_FULL', request: (url, _args, { receipt }) => {
    if (url.includes('/v1/events?after=6')) return { transactions: [receipt('payment-seven', 7)], nextCursor: '7', hasMore: false };
  }}); t.after(h.close); await h.flush();
  assert.equal(h.cursor, '6');
  assert.equal(h.api.notice, 'speechQueued');
  assert.equal(h.api.tx.some(payment => payment.id === 'payment-seven'), true);
});

test('sign-out clears device state, speech history and the user cursor', async t => {
  const h = harness(); t.after(h.close); await h.flush();
  await h.api.signOut(); await h.flush();
  assert.equal(h.api.mode, null);
  assert.equal(h.api.tx.length, 0);
  assert.equal(h.api.profile.id, null);
  assert.ok(h.cleared.some(([kind, value]) => kind === 'token' && value === null));
  assert.ok(h.cleared.some(([kind, value]) => kind === 'cursor' && value === 'user-a'));
  assert.ok(h.cleared.some(([kind]) => kind === 'voice'));
  assert.ok(h.cleared.some(([kind]) => kind === 'notifications'));
});

test('late old-session snapshot cannot configure voice or restore login after sign-out', async t => {
  let finishSnapshot;
  const h = harness({ request: (url, _args, { me }) => {
    if(url==='/v1/me')return new Promise(resolve=>{finishSnapshot=()=>resolve(me)});
  }});t.after(h.close);await h.flush();
  assert.equal(h.api.mode,'restoring');
  await h.api.signOut();await h.flush();
  finishSnapshot();await h.flush();
  assert.equal(h.api.mode,null);
  assert.equal(h.configured.length,0);
  assert.equal(h.saved.length,0);
});

test('OS permission revocation unregisters alerts and does not silently opt back in', async t => {
  let granted=true, registered=true;
  const h=harness({
    notificationState:()=>({supported:true,configured:true,granted,status:granted?'granted':'denied',channelEnabled:true}),
    request:(url,args,{me})=>{
      if(url==='/v1/me')return {...me,service:{...me.service,currentSessionPushRegistered:registered}};
      if(url==='/v1/push'&&args.method==='DELETE'){registered=false;return {};}
    },
  });t.after(h.close);await h.flush();
  granted=false;await h.api.refreshNotificationState();await h.flush();
  assert.ok(h.requests.some(call=>call.url==='/v1/push'&&call.args.method==='DELETE'));
  assert.equal(h.api.service.currentSessionPushRegistered,false);
  granted=true;await h.api.refreshNotificationState();await h.pushCallbacks.onTokenChange('ExponentPushToken[new]');await h.flush();
  assert.ok(!h.requests.some(call=>call.url==='/v1/push'&&call.args.method==='POST'));
});

test('Addis midnight refreshes today and period history without a new payment event', async t=>{
  let now=Date.parse('2026-11-28T20:59:50Z'),day=1;
  const h=harness({now:()=>now,request:(url,_args,{baseHistory})=>{
    if(url.startsWith('/v1/transactions?'))return {...baseHistory,summary:{amountMinor:day===1?150000:0,count:day===1?3:0}};
  }});t.after(h.close);await h.flush();
  assert.equal(h.api.today.amountMinor,150000);
  day=2;now=Date.parse('2026-11-28T21:00:05Z');
  await h.api.refresh();await h.flush();
  assert.equal(h.api.today.amountMinor,0);
  assert.equal(h.api.history.summary.amountMinor,0);
});

test('logout enters departing state before the request resolves and blocks new polling',async t=>{
  let finishLogout;
  const h=harness({request:(url)=>{
    if(url==='/v1/auth/logout')return new Promise(resolve=>{finishLogout=()=>resolve({})});
  }});t.after(h.close);await h.flush();
  const pending=h.api.signOut();await h.flush();
  assert.equal(h.api.mode,'departing');
  const count=h.requests.filter(call=>call.url.startsWith('/v1/events?')).length;
  await h.api.refresh({manual:true});await h.flush();
  assert.equal(h.requests.filter(call=>call.url.startsWith('/v1/events?')).length,count);
  finishLogout();await pending;await h.flush();
  assert.equal(h.api.mode,null);
});

test('an old notification withdrawal cannot clear a newly connected user registration',async t=>{
  let finishWithdrawal;
  const h=harness({request:(url,args,{me})=>{
    if(url==='/v1/me')return {...me,profile:{...me.profile,id:args.token==='new-token'?'user-b':'user-a'},service:{...me.service,currentSessionPushRegistered:true}};
    if(url==='/v1/push'&&args.method==='DELETE')return new Promise(resolve=>{finishWithdrawal=()=>resolve({})});
  }});t.after(h.close);await h.flush();
  const pending=h.api.removeNotifications();await h.flush();
  await h.api.connect('new-token');await h.flush();
  finishWithdrawal();await pending;await h.flush();
  assert.equal(h.api.profile.id,'user-b');
  assert.equal(h.api.service.currentSessionPushRegistered,true);
});

test('speech backpressure retries the first blocked receipt without duplicating accepted audio',async t=>{
  let full=true;
  const h=harness({cursor:'5',speechError:payment=>full&&payment.id==='seven'?'QUEUE_FULL':null,
    request:(url,_args,{receipt})=>{
      if(url.includes('/v1/events?after=5'))return {transactions:[receipt('six',6),receipt('seven',7)],nextCursor:'7',hasMore:false};
      if(url.includes('/v1/events?after=6'))return {transactions:[receipt('seven',7)],nextCursor:'7',hasMore:false};
    },
  });t.after(h.close);await h.flush();
  assert.equal(h.cursor,'6');
  assert.deepEqual(h.acceptedSpeech,['six']);
  assert.equal(h.api.tx.some(payment=>payment.id==='seven'),true);
  assert.equal(h.api.notice,'speechQueued');
  full=false;await h.api.refresh({manual:true});await h.flush();
  assert.equal(h.cursor,'7');
  assert.deepEqual(h.acceptedSpeech,['six','seven']);
  assert.equal(h.api.notice,'');
  await h.api.refresh({manual:true});await h.flush();
  assert.deepEqual(h.acceptedSpeech,['six','seven']);
});
