const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Execute the app's actual JavaScript with native adapters replaced. These
// tests check queue/control behavior; they do not claim a physical TTS engine,
// Keychain, Android receiver or push provider has been device-tested.
function load(file, adapters = {}) {
  const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const names = [
    ...source.matchAll(/^export\s+(?:async\s+)?(?:function|const)\s+(\w+)/gm),
  ].map((match) => match[1]);
  const code = source
    .replace(/^import[^\n]*\n/gm, "")
    .replace(/^export\s+/gm, "");
  return vm.runInNewContext(
    `${code}\n;({${names.join(",")}})`,
    {
      require: (name) => {
        if (name === "./domain.cjs") return require("../src/domain.cjs");
        throw new Error(`Unexpected require: ${name}`);
      },
      setTimeout,
      clearTimeout,
      AbortController,
      URL,
      console,
      Platform: { OS: "web" },
      NativeModules: {},
      AppState: {
        currentState: "active",
        addEventListener: () => ({ remove() {} }),
      },
      SecureStore: { WHEN_UNLOCKED_THIS_DEVICE_ONLY: 7 },
      process: { env: { EXPO_PUBLIC_ENABLE_DEMO: "1" } },
      ...adapters,
    },
    { filename: file },
  );
}

const i18n = load("src/i18n.js");
const flush = () => new Promise((resolve) => setImmediate(resolve));
const settings = {
  voice: true,
  voiceLanguage: "en",
  quiet: false,
  quietStart: "22:00",
  quietEnd: "06:00",
};
const payment = { bank: "cbe", amountMinor: 12345, status: "demo" };

function voiceHarness(overrides = {}) {
  const spoken = [];
  const speech = {
    getAvailableVoicesAsync: async () => [
      { identifier: "en-1", language: "en-US" },
    ],
    stop: async () => {},
    speak: (text, options) => spoken.push({ text, options }),
    ...overrides,
  };
  const voice = load("src/voice.js", { Speech: speech, ...i18n });
  return { ...voice, spoken };
}

test("voice queue preserves amount/bank/status and ignores duplicate completion callbacks", async (t) => {
  const voice = voiceHarness();
  t.after(() => voice.stopVoice());
  const mutable = { ...payment };
  voice.announce(mutable, settings);
  mutable.amountMinor = 99900;
  voice.announce(
    { ...payment, bank: "telebirr", status: "detected" },
    settings,
  );
  voice.announce({ ...payment, status: "verified" }, settings);
  await flush();
  assert.equal(voice.spoken.length, 1);
  assert.match(
    voice.spoken[0].text,
    /^Test payment\. 123\.45 birr received through CBE/,
  );
  const first = voice.spoken[0];
  first.options.onDone();
  await flush();
  assert.equal(voice.spoken.length, 2);
  assert.match(voice.spoken[1].text, /^Unverified bank message\..*telebirr/);
  first.options.onStopped();
  await flush();
  assert.equal(
    voice.spoken.length,
    2,
    "a stale callback cannot start another utterance",
  );
  voice.spoken[1].options.onDone();
  await flush();
  assert.equal(voice.spoken.length, 3);
  assert.equal(voice.spoken[2].text, "123.45 birr received through CBE.");
});

test("voice off cancels old work and a new manual test waits for native stop", async (t) => {
  let finishStop;
  let holdStop = true;
  const voice = voiceHarness({
    stop: () =>
      holdStop
        ? new Promise((resolve) => {
            finishStop = resolve;
          })
        : Promise.resolve(),
  });
  t.after(async () => {
    holdStop = false;
    finishStop?.();
    await voice.stopVoice();
  });
  voice.announce(payment, settings);
  await flush();
  voice.announce(payment, settings);
  const stopping = voice.stopVoice();
  voice.announce(
    { ...payment, bank: "telebirr" },
    { ...settings, voice: false },
    null,
    { manual: true },
  );
  await flush();
  assert.equal(voice.spoken.length, 1);
  finishStop();
  await stopping;
  await flush();
  assert.equal(voice.spoken.length, 2);
  assert.match(voice.spoken[1].text, /telebirr/);
  voice.spoken[0].options.onDone();
  await flush();
  assert.equal(voice.spoken.length, 2);
});

test("quiet hours, unavailable languages and invalid payment data never invent speech", async (t) => {
  const voice = voiceHarness();
  t.after(() => voice.stopVoice());
  assert.equal(voice.announce(payment, { ...settings, voice: false }), false);
  assert.equal(
    voice.announce(payment, {
      ...settings,
      quiet: true,
      quietStart: "00:00",
      quietEnd: "00:00",
    }),
    false,
  );
  assert.equal(
    voice.announce({ ...payment, status: "settled" }, settings),
    false,
  );
  assert.equal(
    voice.announce({ ...payment, bank: "unknown" }, settings),
    false,
  );
  assert.equal(
    voice.announce({ ...payment, amountMinor: 1.5 }, settings),
    false,
  );
  let unavailable = 0;
  voice.announce(payment, { ...settings, voiceLanguage: "ti" }, () => {
    unavailable += 1;
  });
  await flush();
  assert.equal(unavailable, 1);
  assert.equal(voice.spoken.length, 0);
});

test("API refuses insecure release configuration and preserves useful HTTP errors", async () => {
  const platform = { OS: "web" };
  const insecure = load("src/api.js", {
    Platform: platform,
    SecureStore: {},
    process: { env: { EXPO_PUBLIC_API_URL: "http://example.test" } },
    __DEV__: false,
  });
  assert.equal(insecure.apiReady, false);
  await assert.rejects(
    insecure.request("/v1/me"),
    (error) => error.code === "API_NOT_CONFIGURED",
  );
  const requests = [];
  const api = load("src/api.js", {
    Platform: platform,
    SecureStore: {},
    process: { env: { EXPO_PUBLIC_API_URL: "https://api.example.test/" } },
    fetch: async (url, options) => {
      requests.push({ url, options });
      return {
        ok: false,
        status: 401,
        json: async () => ({ error: "Invalid code" }),
      };
    },
  });
  await assert.rejects(
    api.request("/v1/auth/verify", {
      method: "POST",
      body: { code: "000000" },
    }),
    (error) => error.status === 401 && error.code === "Invalid code",
  );
  assert.equal(requests[0].url, "https://api.example.test/v1/auth/verify");
  await assert.rejects(
    api.request("https://elsewhere.test"),
    (error) => error.code === "INVALID_ROUTE",
  );
  await api.storeToken("synthetic-session");
  assert.equal(await api.getToken(), "synthetic-session");
  await api.storeToken(null);
  assert.equal(await api.getToken(), null);
});

test("native tokens use device-only OS secure storage and are deleted on sign out", async () => {
  const calls = [];
  const api = load("src/api.js", {
    Platform: { OS: "ios" },
    SecureStore: {
      WHEN_UNLOCKED_THIS_DEVICE_ONLY: 7,
      setItemAsync: async (...args) => calls.push(["set", ...args]),
      getItemAsync: async (...args) => {
        calls.push(["get", ...args]);
        return "session";
      },
      deleteItemAsync: async (...args) => calls.push(["delete", ...args]),
    },
  });
  await api.storeToken("session");
  assert.equal(await api.getToken(), "session");
  await api.storeToken(null);
  assert.equal(calls[0][3].keychainAccessible, 7);
  assert.equal(calls[2][0], "delete");
});

test("native SMS records are validated and can never claim verified status", async () => {
  const good = {
    id: "sms-1",
    bank: "cbe",
    reference: "REF-123",
    amountMinor: 1000,
    at: "2026-11-28T10:00:00.000Z",
    status: "verified",
    secret: "must not escape",
  };
  let nativeConfiguration;
  const sms = load("src/sms.js", {
    Platform: { OS: "android" },
    NativeModules: {
      GebiSms: {
        events: async () =>
          JSON.stringify([
            good,
            { ...good, id: "bad", amountMinor: -10 },
            good,
          ]),
        configure: async (value) => {
          nativeConfiguration = JSON.parse(value);
        },
      },
    },
    PermissionsAndroid: {
      PERMISSIONS: { RECEIVE_SMS: "sms" },
      check: async () => false,
    },
  });
  const events = await sms.smsEvents();
  assert.equal(events.length, 1);
  assert.equal(events[0].status, "detected");
  assert.equal(events[0].secret, undefined);
  await sms.syncSms(
    { ...settings, unrelatedSecret: "ignored" },
    [{ bank: "cbe", last4: "1234" }],
    true,
  );
  assert.equal(
    nativeConfiguration.enabled,
    false,
    "revoked permission disables receiver configuration",
  );
  assert.equal(nativeConfiguration.settings.unrelatedSecret, undefined);
});

test("push callbacks provide only a refresh hint, never an unverified payment payload", () => {
  const listeners = {};
  const notifications = load("src/notifications.js", {
    Platform: { OS: "android" },
    Constants: {},
    Notifications: {
      setNotificationHandler: () => {},
      addNotificationReceivedListener: (fn) => {
        listeners.received = fn;
        return { remove() {} };
      },
      addNotificationResponseReceivedListener: (fn) => {
        listeners.response = fn;
        return { remove() {} };
      },
    },
  });
  const seen = [];
  const unsubscribe = notifications.subscribePush((...args) => seen.push(args));
  listeners.received({ amountMinor: 50000, status: "verified" });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].length, 0);
  unsubscribe();
});
