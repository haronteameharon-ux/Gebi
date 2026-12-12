import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

// A release must never send login codes or bearer tokens over plain HTTP.
// Local/LAN HTTP is allowed only in an Expo development build.
function configuredBase(value) {
  if (!value) return "";
  try {
    const development = typeof __DEV__ !== "undefined" && __DEV__;
    // The development gateway serves the API and Metro on the same origin,
    // including private Codespaces previews. Production still requires HTTPS.
    const resolved = value === "same-origin" && development && Platform.OS === "web"
      && typeof location !== "undefined" ? location.origin : value.trim();
    const url = new URL(resolved);
    if (url.username || url.password || url.search || url.hash) return "";
    if (url.protocol !== "https:" && !(development && url.protocol === "http:"))
      return "";
    return url.href.replace(/\/$/, "");
  } catch {
    return "";
  }
}

const base = configuredBase(process.env.EXPO_PUBLIC_API_URL || "");
const SESSION_KEY = "gebi.session";
const storageOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};
export const apiReady = Boolean(base);

function requestError(message, code, status = 0) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

export async function request(path, { token, method = "GET", body } = {}) {
  if (!base) throw requestError("API not configured", "API_NOT_CONFIGURED");
  if (
    typeof path !== "string" ||
    !/^\/v1\/[A-Za-z0-9_./-]+(?:\?[A-Za-z0-9_=&%.-]*)?$/.test(path) ||
    path.includes("..")
  ) {
    throw requestError("Invalid API route", "INVALID_ROUTE");
  }
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 12000);
  try {
    const response = await fetch(base + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: abort.signal,
      cache: "no-store",
    });
    let data;
    try {
      data = await response.json();
    } catch {
      throw requestError(
        "Invalid API response",
        "INVALID_RESPONSE",
        response.status,
      );
    }
    if (!response.ok) {
      const message =
        typeof data?.error === "string" ? data.error : "Request failed";
      const error = requestError(
        message,
        data?.code || message,
        response.status,
      );
      const retryAfter = Number(response.headers?.get?.("retry-after"));
      if (Number.isFinite(retryAfter) && retryAfter > 0)
        error.retryAfter = retryAfter;
      throw error;
    }
    if (data === null || typeof data !== "object") {
      throw requestError(
        "Invalid API response",
        "INVALID_RESPONSE",
        response.status,
      );
    }
    return data;
  } catch (error) {
    if (error.status !== undefined) throw error;
    if (error.name === "AbortError") {
      throw requestError("Request timed out", "REQUEST_TIMEOUT");
    }
    throw requestError("Unable to connect", "NETWORK_ERROR");
  } finally {
    clearTimeout(timer);
  }
}

// Web preview sessions intentionally disappear on reload. No bearer token is
// written to localStorage. Native sessions use the OS-backed secure store.
let webToken = null;
export async function storeToken(token) {
  if (Platform.OS === "web") {
    webToken = token || null;
    return;
  }
  if (token) {
    await SecureStore.setItemAsync(SESSION_KEY, token, storageOptions);
  } else {
    await SecureStore.deleteItemAsync(SESSION_KEY, storageOptions);
  }
}

export async function getToken() {
  return Platform.OS === "web"
    ? webToken
    : SecureStore.getItemAsync(SESSION_KEY, storageOptions);
}

const webCursors = new Map();
function cursorKey(userId) {
  if (typeof userId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(userId)) {
    throw requestError("Invalid account scope", "INVALID_USER");
  }
  return `gebi.sync.${userId}`;
}

function validCursor(value) {
  return typeof value === "string" && /^(?:0|[1-9]\d{0,18})$/.test(value);
}

// A decimal string preserves SQLite sequence precision beyond Number.MAX_SAFE_INTEGER.
// Only an opaque cursor is stored; payment amounts and account numbers are not cached here.
export async function getSyncCursor(userId) {
  const key = cursorKey(userId);
  const value =
    Platform.OS === "web"
      ? webCursors.get(key)
      : await SecureStore.getItemAsync(key, storageOptions);
  return validCursor(value) ? value : null;
}

export async function storeSyncCursor(userId, cursor) {
  const key = cursorKey(userId);
  if (!validCursor(cursor))
    throw requestError("Invalid event cursor", "INVALID_CURSOR");
  if (Platform.OS === "web") webCursors.set(key, cursor);
  else await SecureStore.setItemAsync(key, cursor, storageOptions);
}

export async function clearSyncCursor(userId) {
  const key = cursorKey(userId);
  webCursors.delete(key);
  if (Platform.OS !== "web")
    await SecureStore.deleteItemAsync(key, storageOptions);
}
