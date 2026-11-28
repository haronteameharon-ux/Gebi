const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function load(file, adapters = {}) {
  const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const names = [
    ...source.matchAll(/^export\s+(?:async\s+)?(?:function|const)\s+(\w+)/gm),
  ].map((match) => match[1]);
  const code = source
    .replace(/^import[^\n]*\n/gm, "")
    .replace(/^export\s+/gm, "");
  return vm.runInNewContext(
    code + "\n;({" + names.join(",") + "})",
    {
      require: (name) => {
        if (name === "./domain.cjs") return require("../src/domain.cjs");
        throw new Error("Unexpected require: " + name);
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
      process: { env: {} },
      ...adapters,
    },
    { filename: file },
  );
}

function secureStore(values = new Map()) {
  return {
    values,
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 7,
    getItemAsync: async (key) => values.get(key) || null,
    setItemAsync: async (key, value) => {
      values.set(key, value);
    },
    deleteItemAsync: async (key) => {
      values.delete(key);
    },
  };
}
const i18n = load("src/i18n.js");
const flush = () => new Promise((resolve) => setImmediate(resolve));
const preferences = {
  voice: true,
  voiceLanguage: "en",
  quiet: false,
  quietStart: "22:00",
  quietEnd: "06:00",
  timeZone: "Africa/Addis_Ababa",
};
const payment = {
  id: "event-1",
  reference: "CBE-10001",
  bank: "cbe",
  amountMinor: 12345,
  status: "verified",
};

function voiceHarness(storage = secureStore(), extra = {}) {
  const spoken = [];
  const voice = load("src/voice.js", {
    ...i18n,
    Platform: { OS: "ios" },
    SecureStore: storage,
    Speech: {
      getAvailableVoicesAsync: async () => [
        { identifier: "en-1", language: "en-US", name: "English" },
      ],
      speak: (text, options) => spoken.push({ text, options }),
      stop: async () => {},
    },
    ...extra,
  });
  return { ...voice, spoken, storage };
}

test("opaque sync cursors retain integer precision and are isolated by user", async () => {
  const storage = secureStore();
  const api = load("src/api.js", {
    Platform: { OS: "ios" },
    SecureStore: storage,
  });
  await api.storeSyncCursor("user_a", "9007199254740993");
  await api.storeSyncCursor("user_b", "19");
  assert.equal(await api.getSyncCursor("user_a"), "9007199254740993");
  assert.equal(await api.getSyncCursor("user_b"), "19");
  await assert.rejects(
    api.storeSyncCursor("user_a", "1e9"),
    (error) => error.code === "INVALID_CURSOR",
  );
  await assert.rejects(
    api.storeSyncCursor("../bad", "1"),
    (error) => error.code === "INVALID_USER",
  );
  storage.values.set("gebi.sync.user_a", "not-a-cursor");
  assert.equal(await api.getSyncCursor("user_a"), null);
  await api.clearSyncCursor("user_a");
  assert.equal(await api.getSyncCursor("user_a"), null);
  assert.equal(await api.getSyncCursor("user_b"), "19");
});

test("completed speech deduplication survives restart and remains per-user", async (t) => {
  const storage = secureStore();
  const first = voiceHarness(storage);
  t.after(() => first.stopVoice());
  await first.configureVoiceContext("user_a");
  assert.equal(first.announce(payment, preferences), true);
  assert.equal(
    first.announce(payment, preferences),
    false,
    "in-flight duplicate is rejected",
  );
  await flush();
  assert.equal(first.spoken.length, 1);
  first.spoken[0].options.onDone();
  await flush();
  const second = voiceHarness(storage);
  t.after(() => second.stopVoice());
  await second.configureVoiceContext("user_a");
  assert.equal(
    second.announce(payment, preferences),
    false,
    "completed receipt is not automatically replayed",
  );
  assert.equal(
    second.announce(payment, preferences, null, { manual: true }),
    true,
  );
  await flush();
  assert.equal(second.spoken.length, 1, "manual replay remains available");
  second.spoken[0].options.onDone();
  await second.configureVoiceContext("user_b");
  assert.equal(
    second.announce(payment, preferences),
    true,
    "other user has separate history",
  );
  await flush();
  second.spoken[1].options.onDone();
  await flush();
  await second.clearVoiceHistory();
  assert.equal(
    [...storage.values.keys()].some((key) =>
      key.startsWith("gebi.voice.user_b."),
    ),
    false,
  );
  assert.equal(
    [...storage.values.keys()].some((key) =>
      key.startsWith("gebi.voice.user_a."),
    ),
    true,
  );
  for (const value of storage.values.values()) {
    assert.ok(
      Buffer.byteLength(value) < 1600,
      "each encrypted value fits conservative keychain payload sizes",
    );
    assert.equal(
      value.includes("12345"),
      false,
      "history contains references, not money amounts",
    );
  }
});

test("normal builds reject sample receipts and test sound contains no fictional money", async (t) => {
  const voice = voiceHarness();
  t.after(() => voice.stopVoice());
  assert.equal(
    voice.announce({ ...payment, status: "demo" }, preferences),
    false,
  );
  const voiceState = await voice.getVoiceState(preferences);
  assert.equal(voiceState.available, true);
  assert.equal(voiceState.language, "en");
  assert.equal(voice.testVoice(preferences), true);
  await flush();
  assert.equal(voice.spoken.length, 1);
  assert.match(voice.spoken[0].text, /Gebi/i);
  assert.doesNotMatch(voice.spoken[0].text, /birr|ETB|CBE|123|received/i);
});

test("late native owner setup cannot restore a signed-out account", async (t) => {
  const transitions = [];
  let nativeOwner = null;
  let finishOldOwner;
  const voice = voiceHarness(secureStore(), {
    Platform: { OS: "android" },
    NativeModules: {
      GebiSms: {
        setOwner: async (id) => {
          transitions.push("set:" + id);
          if (id === "user_a")
            await new Promise((resolve) => {
              finishOldOwner = resolve;
            });
          nativeOwner = id;
        },
        clear: async () => {
          transitions.push("clear");
          nativeOwner = null;
        },
        stopAnnouncements: async () => {},
      },
    },
  });
  t.after(() => voice.stopVoice());
  const oldSetup = voice.configureVoiceContext("user_a");
  await flush();
  const signOut = voice.clearVoiceHistory();
  const newSetup = voice.configureVoiceContext("user_b");
  await flush();
  assert.deepEqual(transitions, ["set:user_a"]);
  finishOldOwner();
  assert.equal(
    await oldSetup,
    false,
    "obsolete setup cannot publish recovered history",
  );
  assert.equal(await signOut, true);
  assert.equal(await newSetup, true);
  assert.deepEqual(transitions, ["set:user_a", "clear", "set:user_b"]);
  assert.equal(nativeOwner, "user_b");
});

test("queue overflow and engine failure are observable with typed errors", async (t) => {
  const errors = [];
  const voice = voiceHarness();
  t.after(() => voice.stopVoice());
  for (let index = 0; index < 51; index++) {
    assert.equal(
      voice.announce(
        { ...payment, reference: "CBE-" + index },
        preferences,
        (error) => errors.push(error.code),
      ),
      true,
    );
  }
  assert.equal(
    voice.announce(
      { ...payment, reference: "CBE-overflow" },
      preferences,
      (error) => errors.push(error.code),
    ),
    false,
  );
  assert.deepEqual(errors, ["QUEUE_FULL"]);
  await flush();
  voice.spoken[0].options.onError(new Error("Native speech engine failed"));
  await flush();
  assert.ok(errors.includes("VOICE_PLAYBACK_FAILED"));
});

function pushHarness({
  os = "android",
  permission,
  initialResponse = null,
  adapters = {},
} = {}) {
  const listeners = {};
  const channels = new Map();
  const tokens = [];
  const registrations = [];
  const permissions = permission || {
    granted: true,
    status: "granted",
    canAskAgain: false,
  };
  const counters = { requests: 0, cleared: 0, removed: 0 };
  let nextToken = "ExpoPushToken[token_12345678]";
  const notifications = {
    IosAuthorizationStatus: { PROVISIONAL: 3, EPHEMERAL: 4 },
    AndroidImportance: { NONE: 0, LOW: 2, HIGH: 4 },
    AndroidNotificationVisibility: { PRIVATE: 2 },
    getPermissionsAsync: async () => permissions,
    requestPermissionsAsync: async () => {
      counters.requests++;
      return permissions;
    },
    setNotificationChannelAsync: async (id, value) => {
      if (!channels.has(id)) channels.set(id, value);
    },
    getNotificationChannelAsync: async (id) => channels.get(id) || null,
    getExpoPushTokenAsync: async (options) => {
      registrations.push(options);
      return { data: nextToken };
    },
    setNotificationHandler: () => {},
    getLastNotificationResponse: () => initialResponse,
    clearLastNotificationResponse: () => {
      counters.cleared++;
    },
    addNotificationReceivedListener: (fn) => {
      listeners.received = fn;
      return {
        remove() {
          counters.removed++;
        },
      };
    },
    addNotificationResponseReceivedListener: (fn) => {
      listeners.response = fn;
      return {
        remove() {
          counters.removed++;
        },
      };
    },
    addPushTokenListener: (fn) => {
      listeners.token = fn;
      return {
        remove() {
          counters.removed++;
        },
      };
    },
  };
  const api = load("src/notifications.js", {
    Platform: { OS: os },
    Linking: {
      openSettings: async () => {
        counters.settings = true;
      },
    },
    Constants: {
      expoConfig: {
        extra: {
          eas: { projectId: "configured-project" },
          androidPushConfigured: true,
        },
      },
    },
    AppState: {
      currentState: "active",
      addEventListener: (_, fn) => {
        listeners.appState = fn;
        return {
          remove() {
            counters.removed++;
          },
        };
      },
    },
    Notifications: notifications,
    ...adapters,
  });
  return {
    ...api,
    listeners,
    channels,
    tokens,
    registrations,
    permissions,
    counters,
    notifications,
    setNextToken: (value) => {
      nextToken = value;
    },
  };
}

test("notification setup has separate sound/silent channels and respects permanent denial", async () => {
  const push = pushHarness();
  await push.registerPush();
  assert.equal(push.channels.get("payments").sound, "default");
  assert.equal(push.channels.get("payments-silent").sound, null);
  assert.equal(push.channels.get("payments-silent").enableVibrate, false);
  assert.equal(push.channels.get("payments").lockscreenVisibility, 2);
  Object.assign(push.permissions, {
    granted: false,
    status: "denied",
    canAskAgain: false,
  });
  await assert.rejects(
    push.registerPush(),
    (error) => error.code === "PUSH_PERMISSION_DENIED",
  );
  assert.equal(
    push.counters.requests,
    0,
    "do not repeatedly show a denied permission prompt",
  );
  await push.openNotificationSettings();
  assert.equal(push.counters.settings, true);
});

test("Android push needs Firebase client configuration before requesting permission or tokens", async () => {
  for (const androidPushConfigured of [undefined, false]) {
    const push = pushHarness({
      adapters: {
        Constants: {
          expoConfig: {
            extra: {
              eas: { projectId: "configured-project" },
              androidPushConfigured,
            },
          },
        },
      },
    });
    const state = await push.getNotificationState();
    assert.equal(state.configured, false);
    await assert.rejects(
      push.registerPush(),
      (error) => error.code === "PUSH_NOT_CONFIGURED",
    );
    assert.equal(push.counters.requests, 0);
    assert.equal(push.registrations.length, 0);
    assert.equal(push.channels.size, 0);
  }
  const ios = pushHarness({
    os: "ios",
    adapters: {
      Constants: {
        expoConfig: { extra: { eas: { projectId: "configured-project" } } },
      },
    },
  });
  assert.equal((await ios.getNotificationState()).configured, true);
  await ios.registerPush();
  assert.equal(
    ios.registrations.length,
    1,
    "iOS does not require an Android Firebase file",
  );
});

test("app config leaves Firebase blank unless an explicit client configuration path is supplied", (t) => {
  const original = process.env.GEBI_GOOGLE_SERVICES_FILE;
  t.after(() => {
    if (original === undefined) delete process.env.GEBI_GOOGLE_SERVICES_FILE;
    else process.env.GEBI_GOOGLE_SERVICES_FILE = original;
  });
  const appConfig = require("../app.config.js");
  delete process.env.GEBI_GOOGLE_SERVICES_FILE;
  const empty = appConfig({ config: {} });
  assert.equal(empty.android.googleServicesFile, undefined);
  assert.equal(empty.extra.androidPushConfigured, false);
  process.env.GEBI_GOOGLE_SERVICES_FILE =
    "  ./credentials/google-services.json  ";
  const configured = appConfig({ config: {} });
  assert.equal(
    configured.android.googleServicesFile,
    "./credentials/google-services.json",
  );
  assert.equal(configured.extra.androidPushConfigured, true);
});

test("iOS provisional notification permission is recognized as quiet delivery", async () => {
  const push = pushHarness({
    os: "ios",
    permission: {
      granted: false,
      status: "granted",
      canAskAgain: true,
      ios: { status: 3, allowsSound: false },
    },
  });
  const state = await push.getNotificationState();
  assert.equal(state.granted, true);
  assert.equal(state.status, "provisional");
  assert.equal(state.soundEnabled, false);
  await push.registerPush({ requestPermission: false });
  assert.equal(push.counters.requests, 0);
});

test("push token rotation, app resume and cold taps recover via authenticated refresh only", async (t) => {
  const push = pushHarness({
    initialResponse: {
      notification: { amountMinor: 123456, url: "https://untrusted.test" },
    },
  });
  const refreshed = [];
  const registered = [];
  const states = [];
  const close = push.subscribePush(
    (...args) => {
      refreshed.push(args);
    },
    {
      onTokenChange: (token) => {
        registered.push(token);
      },
      onStateChange: (state) => states.push(state),
    },
  );
  t.after(close);
  await flush();
  assert.equal(refreshed.length, 1);
  assert.equal(refreshed[0].length, 0);
  assert.equal(push.counters.cleared, 1);
  assert.equal(registered.length, 1);
  push.setNextToken("ExpoPushToken[new_token_12345]");
  const nativeToken = { type: "android", data: "changed-native-token" };
  push.listeners.token(nativeToken);
  await flush();
  assert.equal(registered[1], "ExpoPushToken[new_token_12345]");
  assert.equal(push.registrations[1].devicePushToken, nativeToken);
  Object.assign(push.permissions, { granted: false, status: "denied" });
  push.listeners.appState("active");
  await flush();
  assert.equal(states.at(-1).granted, false);
  assert.equal(
    registered.length,
    2,
    "permission revocation does not register another token",
  );
  close();
  assert.equal(push.counters.removed, 4);
});

test("disabled Android notification channels are observable rather than reported as audible", async () => {
  const push = pushHarness();
  push.channels.set("payments", { importance: 0, sound: "default" });
  push.channels.set("payments-silent", { importance: 0, sound: null });
  const state = await push.getNotificationState();
  assert.equal(state.granted, true);
  assert.equal(state.channelEnabled, false);
  assert.equal(state.soundEnabled, false);
});

test("failed backend token registration retries and subscription cleanup cancels future work", async () => {
  const timers = new Map();
  let timerId = 0;
  const push = pushHarness({
    adapters: {
      setTimeout: (callback, delay) => {
        const id = ++timerId;
        timers.set(id, { callback, delay });
        return id;
      },
      clearTimeout: (id) => timers.delete(id),
    },
  });
  let attempts = 0;
  const errors = [];
  const close = push.subscribePush(() => {}, {
    onTokenChange: async () => {
      attempts++;
      if (attempts === 1) throw new Error("Offline");
    },
    onError: (error) => errors.push(error.message),
  });
  await flush();
  assert.equal(attempts, 1);
  assert.deepEqual(errors, ["Offline"]);
  const [id, timer] = [...timers][0];
  assert.equal(timer.delay, 1000);
  timers.delete(id);
  timer.callback();
  await flush();
  assert.equal(
    attempts,
    2,
    "failed backend write is retried even when the token is unchanged",
  );
  assert.equal(timers.size, 0);
  close();
  close();
  push.listeners.token({ type: "android", data: "late-native-token" });
  await flush();
  assert.equal(attempts, 2);
  assert.equal(push.counters.removed, 4, "cleanup is idempotent");
});

test("a second native token rotation survives an in-flight token request", async (t) => {
  const push = pushHarness();
  const delivered = [];
  const close = push.subscribePush(() => {}, {
    onTokenChange: (token) => delivered.push(token),
  });
  t.after(close);
  await flush();
  let resolveFirst;
  const nativeRequests = [];
  push.notifications.getExpoPushTokenAsync = async (options) => {
    nativeRequests.push(options.devicePushToken);
    if (nativeRequests.length === 1) {
      return await new Promise((resolve) => {
        resolveFirst = resolve;
      });
    }
    return { data: "ExpoPushToken[second_rotated_token]" };
  };
  const first = { type: "android", data: "native-first" };
  const second = { type: "android", data: "native-second" };
  push.listeners.token(first);
  await flush();
  push.listeners.token(second);
  resolveFirst({ data: "ExpoPushToken[first_rotated_token]" });
  await flush();
  assert.deepEqual(nativeRequests, [first, second]);
  assert.equal(delivered.at(-1), "ExpoPushToken[second_rotated_token]");
});
