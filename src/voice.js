import { NativeModules, Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import * as Speech from "expo-speech";
import { announcement, languages, tr } from "./i18n";

const { BANKS, isQuiet } = require("./domain.cjs");
const MAX_PENDING = 50;
const PAGE_SIZE = 8;
const PAGE_COUNT = 16;
const STORAGE_OPTIONS = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};
const smsNative = Platform.OS === "android" ? NativeModules.GebiSms : null;
let queue = [];
let active = null;
let generation = 0;
let stopped = Promise.resolve();
let owner = null;
let contextGeneration = 0;
let pages = Array.from({ length: PAGE_COUNT }, () => []);
let position = 0;
let history = new Set();
let pending = new Set();
let historyReady = Promise.resolve();
let storageWrites = Promise.resolve();
let nativeContextWrites = Promise.resolve();
let historyPersistent = Platform.OS !== "web";

function updateNativeContext(operation) {
  const result = nativeContextWrites.catch(() => {}).then(operation);
  nativeContextWrites = result.catch(() => {});
  return result;
}

function reportUnavailable(callback, code = "VOICE_UNAVAILABLE") {
  const messages = {
    VOICE_UNAVAILABLE: "The selected device voice is unavailable",
    QUEUE_FULL:
      "The voice queue is full; review payment history for missed announcements",
    VOICE_TIMEOUT:
      "A voice announcement did not finish; review payment history",
    VOICE_STATE_UNAVAILABLE: "Announcement state could not be recovered safely",
    VOICE_PLAYBACK_FAILED: "A payment announcement could not play",
  };
  const error = new Error(messages[code] || messages.VOICE_PLAYBACK_FAILED);
  error.code = code;
  try {
    callback?.(error);
  } catch {
    /* UI callbacks cannot block queue cleanup. */
  }
}

function validPayment(tx) {
  if (
    !tx ||
    !(BANKS.some((bank) => bank.id === tx.bank) ||
      (tx.status === 'detected' && /^[A-Za-z0-9_-]{1,80}$/.test(tx.bank)
        && typeof tx.bankName === 'string' && tx.bankName.trim()
        && tx.bankName.length <= 100 && !/[\u0000-\u001f\u007f]/.test(tx.bankName))) ||
    !Number.isSafeInteger(tx.amountMinor) ||
    tx.amountMinor <= 0 ||
    tx.amountMinor > 99999999999
  )
    return false;
  return (
    ["detected", "verified"].includes(tx.status) ||
    (process.env.EXPO_PUBLIC_ENABLE_DEMO === "1" && tx.status === "demo")
  );
}

function eventKey(tx) {
  const reference = tx.reference || tx.id;
  if (
    typeof reference !== "string" ||
    !/^[A-Za-z0-9_./:-]{1,100}$/.test(reference)
  )
    return null;
  return tx.bank + ":" + reference;
}

function keyFor(userId, suffix) {
  return "gebi.voice." + userId + "." + suffix;
}

function safeHistoryKey(value) {
  return (
    typeof value === "string" && /^[a-z]+:[A-Za-z0-9_./:-]{1,100}$/.test(value)
  );
}

function stopEngine() {
  stopped = stopped
    .then(async () => {
      await Promise.allSettled([
        Speech.stop(),
        ...(smsNative?.stopAnnouncements
          ? [smsNative.stopAnnouncements()]
          : []),
      ]);
    })
    .catch(() => {});
  return stopped;
}

export function stopVoice() {
  generation += 1;
  queue = [];
  pending.clear();
  if (active?.timer) clearTimeout(active.timer);
  if (active?.claim && smsNative?.releaseVoice) {
    void smsNative.releaseVoice(active.key, active.claim).catch(() => {});
  }
  active = null;
  return stopEngine();
}

export async function configureVoiceContext(userId) {
  if (typeof userId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(userId)) {
    throw new Error("Invalid voice account scope");
  }
  if (owner === userId) return historyReady;
  void stopVoice();
  const expected = ++contextGeneration;
  owner = userId;
  pages = Array.from({ length: PAGE_COUNT }, () => []);
  position = 0;
  history = new Set();
  historyPersistent = Platform.OS !== "web";
  historyReady = (async () => {
    await storageWrites.catch(() => {});
    try {
      if (expected !== contextGeneration) return false;
      await updateNativeContext(async () => {
        // A pending native bridge call must finish before sign-out clears its
        // encrypted owner; otherwise a late setOwner could restore old state.
        if (expected !== contextGeneration) return;
        if (smsNative?.setOwner) await smsNative.setOwner(userId);
      });
      if (expected !== contextGeneration) return false;
      if (Platform.OS === "web") return false;
      const stored = await Promise.all([
        ...Array.from({ length: PAGE_COUNT }, (_, index) =>
          SecureStore.getItemAsync(keyFor(userId, index), STORAGE_OPTIONS),
        ),
        SecureStore.getItemAsync(keyFor(userId, "position"), STORAGE_OPTIONS),
      ]);
      if (expected !== contextGeneration) return false;
      pages = stored.slice(0, PAGE_COUNT).map((value) => {
        try {
          const page = JSON.parse(value || "[]");
          return Array.isArray(page)
            ? page
                .slice(0, PAGE_SIZE)
                .map((key) => (safeHistoryKey(key) ? key : null))
            : [];
        } catch {
          return [];
        }
      });
      const savedPosition = Number(stored[PAGE_COUNT] || 0);
      position =
        Number.isInteger(savedPosition) && savedPosition >= 0
          ? savedPosition % (PAGE_COUNT * PAGE_SIZE)
          : 0;
      history = new Set(pages.flat().filter(Boolean));
      return true;
    } catch {
      if (expected === contextGeneration) historyPersistent = false;
      return false;
    }
  })();
  return historyReady;
}

function remember(key) {
  if (!owner || !key || history.has(key)) return;
  const userId = owner;
  const pageIndex = Math.floor(position / PAGE_SIZE);
  const withinPage = position % PAGE_SIZE;
  pages[pageIndex][withinPage] = key;
  position = (position + 1) % (PAGE_COUNT * PAGE_SIZE);
  history = new Set(pages.flat().filter(Boolean));
  if (Platform.OS === "web") return;
  const value = JSON.stringify(pages[pageIndex]);
  const savedPosition = String(position);
  // Eight bounded references per encrypted value stay below old iOS keychain
  // payload limits. No amount, phone number or raw bank message is stored here.
  storageWrites = storageWrites
    .catch(() => {})
    .then(async () => {
      await SecureStore.setItemAsync(
        keyFor(userId, pageIndex),
        value,
        STORAGE_OPTIONS,
      );
      await SecureStore.setItemAsync(
        keyFor(userId, "position"),
        savedPosition,
        STORAGE_OPTIONS,
      );
    })
    .catch(() => {
      if (owner === userId) historyPersistent = false;
    });
}

export async function clearVoiceHistory() {
  const userId = owner;
  ++contextGeneration;
  const stopping = stopVoice();
  owner = null;
  history = new Set();
  pages = Array.from({ length: PAGE_COUNT }, () => []);
  position = 0;
  historyReady = Promise.resolve();
  const nativeClear = updateNativeContext(async () => {
    if (smsNative?.clear) await smsNative.clear();
  });
  const localClear = storageWrites
    .catch(() => {})
    .then(async () => {
      if (!userId || Platform.OS === "web") return true;
      const removed = await Promise.allSettled([
        ...Array.from({ length: PAGE_COUNT }, (_, index) =>
          SecureStore.deleteItemAsync(keyFor(userId, index), STORAGE_OPTIONS),
        ),
        SecureStore.deleteItemAsync(
          keyFor(userId, "position"),
          STORAGE_OPTIONS,
        ),
      ]);
      return removed.every((result) => result.status === "fulfilled");
    });
  // A fast new sign-in also waits for the preceding account's erasure.
  storageWrites = localClear.catch(() => {});
  const results = await Promise.allSettled([stopping, nativeClear, localClear]);
  return results.every(
    (result) => result.status === "fulfilled" && result.value !== false,
  );
}

function selectVoice(voices, languageId) {
  const language = languages.find((item) => item.id === languageId);
  if (!language || !Array.isArray(voices)) return null;
  const normalize = (value) =>
    String(value || "")
      .replace(/_/g, "-")
      .toLowerCase();
  const locale = normalize(language.locale);
  return (
    voices.find((item) => normalize(item.language) === locale) ||
    voices.find(
      (item) => normalize(item.language).split("-")[0] === locale.split("-")[0],
    ) ||
    null
  );
}

export async function getVoiceState(settings) {
  const language = settings?.voiceLanguage || "en";
  try {
    const voice = selectVoice(await Speech.getAvailableVoicesAsync(), language);
    return {
      available: Boolean(voice),
      language,
      voiceName: voice?.name || voice?.identifier || null,
      historyPersistent,
    };
  } catch {
    return { available: false, language, voiceName: null, historyPersistent };
  }
}

async function advance() {
  if (active || !queue.length) return;
  const job = queue.shift();
  active = job;
  job.generation = generation;
  job.finished = false;
  const current = () =>
    active === job && job.generation === generation && !job.finished;
  const finish = (
    failed = false,
    stop = false,
    completed = false,
    code = "VOICE_UNAVAILABLE",
  ) => {
    if (!current()) return;
    job.finished = true;
    clearTimeout(job.timer);
    if (job.key && !job.manual) pending.delete(job.key);
    if (completed && !job.manual && job.key) remember(job.key);
    if (job.claim) {
      const method = completed
        ? smsNative?.completeVoice
        : smsNative?.releaseVoice;
      if (method) void method(job.key, job.claim).catch(() => {});
    }
    active = null;
    if (failed) reportUnavailable(job.onError, code);
    if (stop) stopEngine();
    void advance();
  };
  try {
    await stopped;
    await historyReady;
    if (!current()) return;
    if (
      !job.manual &&
      (!job.settings.voice || isQuiet(job.settings) || history.has(job.key))
    ) {
      finish();
      return;
    }
    job.timer = setTimeout(
      () => finish(true, true, false, "VOICE_TIMEOUT"),
      30000,
    );
    const voice = selectVoice(
      await Speech.getAvailableVoicesAsync(),
      job.settings.voiceLanguage,
    );
    if (!current()) return;
    if (!voice) {
      finish(true);
      return;
    }
    if (!job.manual && job.key && smsNative?.claimVoice) {
      job.claim = await smsNative.claimVoice(job.key);
      if (!current()) {
        if (job.claim)
          void smsNative.releaseVoice(job.key, job.claim).catch(() => {});
        return;
      }
      if (!job.claim) {
        finish();
        return;
      }
    }
    Speech.speak(job.text || announcement(job.tx, job.settings.voiceLanguage), {
      language: voice.language,
      voice: voice.identifier,
      rate: 0.95,
      onDone: () => finish(false, false, true),
      onStopped: () => finish(),
      onError: () => finish(true, false, false, "VOICE_PLAYBACK_FAILED"),
    });
  } catch (error) {
    finish(
      true,
      false,
      false,
      error?.code === "SMS_STORAGE"
        ? "VOICE_STATE_UNAVAILABLE"
        : "VOICE_PLAYBACK_FAILED",
    );
  }
}

export function announce(tx, settings, onError, { manual = false } = {}) {
  if (!validPayment(tx) || !settings) return false;
  if (!manual && (!settings.voice || isQuiet(settings))) return false;
  const key = eventKey(tx);
  if (!manual && key && (pending.has(key) || history.has(key))) return false;
  if (queue.length >= MAX_PENDING) {
    reportUnavailable(onError, "QUEUE_FULL");
    return false;
  }
  if (!manual && key) pending.add(key);
  queue.push({
    tx: { ...tx },
    settings: { ...settings },
    onError,
    manual,
    key,
  });
  void advance();
  return true;
}

export function testVoice(settings, onError) {
  const text = tr(settings?.voiceLanguage || "en", "voiceReady");
  if (!settings || !text || text === "voiceReady") {
    reportUnavailable(onError);
    return false;
  }
  if (queue.length >= MAX_PENDING) {
    reportUnavailable(onError, "QUEUE_FULL");
    return false;
  }
  queue.push({
    settings: { ...settings },
    text,
    onError,
    manual: true,
    key: null,
  });
  void advance();
  return true;
}
