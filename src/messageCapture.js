import { NativeEventEmitter, NativeModules, Platform } from "react-native";
import * as Notifications from "expo-notifications";

const native = Platform.OS === "android" ? NativeModules.GebiMessageCapture : null;
export const captureAvailable = Boolean(native);
const unavailable = () => ({
  available: false, platform: Platform.OS, notificationAccess: false,
  listenerConnected: false, overlayGranted: false, alertPermission: false, alertChannelEnabled: false, configured: false,
  active: false, enabled: false, voiceState: "unavailable", lastError: "NATIVE_ANDROID_REQUIRED",
  detectedCount: 0, activeRules: 0, accessUntil: 0, configExpiresAt: 0,
});
const id = /^[A-Za-z0-9_-]{1,80}$/;
const reference = /^[A-Za-z0-9_./:-]{5,100}$/;
const time = /^([01]\d|2[0-3]):[0-5]\d$/;

function unsupported() {
  const error = new Error("Automatic bank-message detection requires the installed Android app.");
  error.code = "NATIVE_ANDROID_REQUIRED";
  return error;
}
function safePreferences(value = {}, partial = false) {
  const result = {};
  const defaults = { enabled: false, voice: false, hideAmount: true, overlay: false, quiet: false };
  for (const [key, fallback] of Object.entries(defaults)) {
    if (!partial || Object.prototype.hasOwnProperty.call(value, key)) result[key] = typeof value[key] === "boolean" ? value[key] : fallback;
  }
  for (const [key, fallback] of [["quietStart", "22:00"], ["quietEnd", "06:00"]]) {
    if (!partial || Object.prototype.hasOwnProperty.call(value, key)) {
      if (value[key] !== undefined && !time.test(value[key])) throw new Error("Use HH:MM for quiet hours.");
      result[key] = value[key] || fallback;
    }
  }
  if (!partial || Object.prototype.hasOwnProperty.call(value, "voiceLanguage")) {
    if (value.voiceLanguage !== undefined && !["en", "am", "ti"].includes(value.voiceLanguage)) throw new Error("Unsupported voice language.");
    result.voiceLanguage = value.voiceLanguage || "en";
  }
  return result;
}
function parseState(value) {
  const state = typeof value === "string" ? JSON.parse(value) : value;
  if (!state || typeof state !== "object" || Array.isArray(state)) throw new Error("Invalid monitoring state.");
  const result = unavailable();
  result.available = true;
  result.platform = "android";
  for (const key of ["notificationAccess", "listenerConnected", "overlayGranted", "alertPermission", "alertChannelEnabled", "configured", "enabled", "active"]) result[key] = state[key] === true;
  for (const key of ["accessUntil", "configExpiresAt", "detectedCount", "activeRules"]) result[key] = Number.isSafeInteger(state[key]) && state[key] >= 0 ? state[key] : 0;
  result.voiceState = typeof state.voiceState === "string" ? state.voiceState.slice(0, 80) : "idle";
  result.lastError = typeof state.lastError === "string" ? state.lastError.slice(0, 100) : "";
  if (state.preferences) result.preferences = safePreferences(state.preferences);
  // Display readiness cannot be true while one of the essential native gates is absent.
  result.active = result.active && result.notificationAccess && result.listenerConnected && result.configured && result.enabled && result.activeRules > 0;
  return result;
}

export async function getCaptureState() {
  if (!native) return unavailable();
  return parseState(await native.state());
}
export async function requestNotificationAccess() {
  if (!native) throw unsupported();
  await native.requestNotificationAccess();
  return getCaptureState();
}
export async function requestAlertPermission() {
  if (!native) throw unsupported();
  const current = await Notifications.getPermissionsAsync();
  if (!current.granted && current.canAskAgain !== false) await Notifications.requestPermissionsAsync();
  return getCaptureState();
}
export async function requestOverlayAccess() {
  if (!native) throw unsupported();
  await native.requestOverlayAccess();
  return getCaptureState();
}
export async function configureCapture({ signedConfig, preferences = {} } = {}) {
  if (!native) return unavailable();
  const token = typeof signedConfig === "string" ? signedConfig : signedConfig?.token;
  if (typeof token !== "string" || token.length > 120000 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) throw new Error("A server-signed monitoring configuration is required.");
  return parseState(await native.configure(JSON.stringify({ signedConfig: token, preferences: safePreferences(preferences) })));
}
export async function setCapturePreferences(preferences = {}) {
  if (!native) return unavailable();
  return parseState(await native.preferences(JSON.stringify(safePreferences(preferences, true))));
}

export async function readDetectedPayments() {
  if (!native) return [];
  const raw = await native.events();
  const entries = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!Array.isArray(entries)) throw new Error("Invalid local message history.");
  const seen = new Set();
  return entries.slice(0, 500).flatMap((event) => {
    if (!event || typeof event !== "object" || !id.test(event.id) || !id.test(event.bank)
      || typeof event.bankName !== "string" || !event.bankName.trim() || event.bankName.length > 100
      || !reference.test(event.reference) || !Number.isSafeInteger(event.amountMinor)
      || event.amountMinor <= 0 || event.amountMinor > 99999999999
      || typeof event.at !== "string" || event.at.length > 40 || !Number.isFinite(Date.parse(event.at))) return [];
    const key = `${event.bank}\u0000${event.reference}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ id: event.id, bank: event.bank, bankName: event.bankName, reference: event.reference,
      amountMinor: event.amountMinor, at: event.at, status: "detected", source: "notification",
      announcementStatus: ["pending", "speaking", "spoken", "muted", "tap_to_announce", "voice_unavailable", "skipped"].includes(event.announcementStatus)
        ? event.announcementStatus : "pending" }];
  });
}
export function subscribeDetectedPayments(callback) {
  if (!native || typeof callback !== "function") return () => {};
  // A native event is a refresh hint only; consumers read validated encrypted history.
  const emitter = new NativeEventEmitter(native);
  const subscription = emitter.addListener("GebiDetectedPayment", () => callback());
  return () => subscription.remove();
}
export async function clearDetectedPayments() { if (native) await native.clearHistory(); }
export async function clearCaptureSession() { if (native) await native.clearSession(); }
export async function showOverlayPreview() {
  if (!native) throw unsupported();
  return native.showOverlayPreview();
}
