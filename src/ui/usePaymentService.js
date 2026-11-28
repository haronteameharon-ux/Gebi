import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import {
  apiReady,
  request,
  getToken,
  storeToken,
  getSyncCursor,
  storeSyncCursor,
  clearSyncCursor,
} from "../api";
import {
  announce,
  configureVoiceContext,
  clearVoiceHistory,
  stopVoice,
} from "../voice";
import {
  registerPush,
  getNotificationState,
  subscribePush,
  clearNotifications,
} from "../notifications";
import { smsAvailable, syncSms, smsEvents, clearSms } from "../sms";
import { defaults } from "../demo";
import { tr } from "../i18n";

const { uniqueEvents } = require("../domain.cjs");
const eventKey = (payment) =>
  `${payment.bank}:${payment.reference || payment.id}`;
function remember(set, key) {
  set.add(key);
  while (set.size > 2000) set.delete(set.values().next().value);
}
const cursorValid = (value) => typeof value === "string" && /^\d+$/.test(value);
const defaultHistory = () => ({
  transactions: [],
  summary: null,
  dailyTotals: [],
  nextCursor: null,
  hasMore: false,
  loading: false,
  error: false,
  stale: false,
});
const defaultProfile = () => ({ id: null, name: "", phone: "" });
const demoEnabled = process.env.EXPO_PUBLIC_ENABLE_DEMO === "1";

/** Real authenticated state and delta delivery are independent of the preview UI. */
export function usePaymentService() {
  const [mode, setMode] = useState(null);
  const [token, setToken] = useState(null);
  const [profile, setProfile] = useState(defaultProfile);
  const [accounts, setAccounts] = useState([]);
  const [tx, setTx] = useState([]);
  const [localTx, setLocalTx] = useState([]);
  const [settings, setSettings] = useState(defaults);
  const [loading, setLoading] = useState(true);
  const [network, setNetwork] = useState(
    apiReady ? "connecting" : "unconfigured",
  );
  const [service, setService] = useState(null);
  const [lastSync, setLastSync] = useState(null);
  const [notice, setNotice] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [today, setToday] = useState(null);
  const [history, setHistory] = useState(defaultHistory);
  const [sessions, setSessions] = useState([]);
  const [deviceNotifications, setDeviceNotifications] = useState(null);
  const state = useRef({});
  const epoch = useRef(0);
  const announced = useRef(new Set());
  const cursor = useRef(null);
  const inFlight = useRef(null);
  const settingsSave = useRef(Promise.resolve());
  const latestMetadataAt = useRef(0);
  const historyVersion = useRef(0);
  const query = useRef({ period: "today", bank: "all", text: "" });
  const failureCount = useRef(0);
  const retryAt = useRef(0);
  const registeredThisSession = useRef(false);
  const withdrawalPending = useRef(false);
  const summaryDay = useRef(null);
  const queueNotice = useRef(null);
  const serviceDay = () =>
    new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  state.current = {
    mode,
    token,
    profile,
    settings,
    accounts,
    service,
    network,
  };

  const message = useCallback(
    (key) => setNotice(tr(state.current.settings.language, key)),
    [],
  );
  const voiceError = useCallback(
    (error) =>
      message(
        ["QUEUE_FULL", "VOICE_TIMEOUT", "VOICE_PLAYBACK_FAILED"].includes(
          error?.code,
        )
          ? "speechNeedsReview"
          : "noVoice",
      ),
    [message],
  );

  const refreshNotificationState = useCallback(
    async (observed) => {
      let result;
      try {
        result = observed?.status ? observed : await getNotificationState();
      } catch {
        result = {
          supported: true,
          configured: false,
          granted: false,
          status: "unavailable",
        };
      }
      setDeviceNotifications(result);
      const active = state.current,
        session = epoch.current;
      const revoked =
        result.supported &&
        result.status !== "unavailable" &&
        (!result.granted || result.channelEnabled === false);
      if (
        active.mode === "live" &&
        active.token &&
        revoked &&
        (registeredThisSession.current || withdrawalPending.current)
      ) {
        registeredThisSession.current = false;
        withdrawalPending.current = true;
        try {
          await request("/v1/push", { token: active.token, method: "DELETE" });
          if (session !== epoch.current) return result;
          withdrawalPending.current = false;
          setService((value) =>
            value ? { ...value, currentSessionPushRegistered: false } : value,
          );
        } catch (error) {
          if (session === epoch.current)
            message("notificationRegistrationFailed");
          // Keep pending withdrawal for the next observed OS state/reconnect.
          throw error;
        }
      }
      return result;
    },
    [message],
  );

  const loadToday = useCallback(async (activeToken, session) => {
    const result = await request("/v1/transactions?period=today&limit=1", {
      token: activeToken,
    });
    if (session === epoch.current) {
      setToday(result.summary);
      summaryDay.current = serviceDay();
    }
  }, []);

  const loadHistory = useCallback(
    async (options = {}, { append = false } = {}) => {
      const active = state.current;
      if (
        active.mode !== "live" ||
        !active.token ||
        active.network === "expired"
      )
        return;
      const parameters = { ...query.current, ...options };
      const queryChanged =
        parameters.period !== query.current.period ||
        parameters.bank !== query.current.bank ||
        parameters.text !== query.current.text;
      query.current = parameters;
      const version = ++historyVersion.current;
      const session = epoch.current;
      const queryParts = [
        ["period", parameters.period],
        ["limit", "50"],
      ];
      if (parameters.bank !== "all") queryParts.push(["bank", parameters.bank]);
      if (parameters.text.trim())
        queryParts.push(["q", parameters.text.trim()]);
      if (append && options.before) queryParts.push(["before", options.before]);
      const params = queryParts
        .map(
          ([key, value]) =>
            `${encodeURIComponent(key)}=${encodeURIComponent(value)}`,
        )
        .join("&");
      setHistory((value) => ({
        ...(queryChanged ? defaultHistory() : value),
        loading: true,
        error: false,
      }));
      try {
        const result = await request(`/v1/transactions?${params}`, {
          token: active.token,
        });
        if (session !== epoch.current || version !== historyVersion.current)
          return;
        setHistory((value) => {
          const rows = append
            ? [...value.transactions, ...result.transactions]
            : result.transactions;
          const unique = [
            ...new Map(rows.map((row) => [row.id, row])).values(),
          ];
          return {
            transactions: unique,
            summary: result.summary,
            dailyTotals: result.dailyTotals || [],
            nextCursor: result.nextCursor,
            hasMore: !!result.hasMore,
            loading: false,
            error: false,
            stale: false,
          };
        });
      } catch (error) {
        if (session !== epoch.current || version !== historyVersion.current)
          return;
        setHistory((value) => ({ ...value, loading: false, error: true }));
        if (error.status === 401) setNetwork("expired");
      }
    },
    [],
  );

  const connect = useCallback(
    async (suppliedToken) => {
      const beforeRead = epoch.current;
      const activeToken =
        suppliedToken || state.current.token || (await getToken());
      if (beforeRead !== epoch.current) return false;
      if (!apiReady) {
        setLoading(false);
        setNetwork("unconfigured");
        return false;
      }
      if (!activeToken) {
        setLoading(false);
        setMode(null);
        setNetwork("online");
        return false;
      }
      const session = ++epoch.current;
      setToken(activeToken);
      state.current = { ...state.current, token: activeToken };
      setMode("restoring");
      setNetwork("connecting");
      setLoading(true);
      try {
        const data = await request("/v1/me", { token: activeToken });
        if (session !== epoch.current) return false;
        if (!data.profile?.id || !cursorValid(data.eventCursor))
          throw new Error("Invalid session response");
        await configureVoiceContext(data.profile.id);
        if (session !== epoch.current) return false;
        const savedCursor = await getSyncCursor(data.profile.id);
        if (session !== epoch.current) return false;
        announced.current.clear();
        if (cursorValid(savedCursor)) {
          cursor.current = savedCursor;
        } else {
          // The initial snapshot is history, never a set of new payment announcements.
          cursor.current = data.eventCursor;
          for (const payment of data.transactions || [])
            remember(announced.current, eventKey(payment));
          await storeSyncCursor(data.profile.id, cursor.current);
        }
        if (session !== epoch.current) return false;
        const nextSettings = { ...defaults, ...data.settings, sms: false };
        state.current = {
          ...state.current,
          mode: "live",
          token: activeToken,
          profile: data.profile,
          settings: nextSettings,
          accounts: data.accounts,
          service: data.service,
        };
        setProfile(data.profile);
        setAccounts(data.accounts || []);
        setTx(data.transactions || []);
        setLocalTx([]);
        setSettings(nextSettings);
        setService(data.service || null);
        setNetwork("online");
        setMode("live");
        setNotice("");
        setLastSync(new Date().toISOString());
        latestMetadataAt.current = Date.now();
        failureCount.current = 0;
        retryAt.current = 0;
        registeredThisSession.current =
          !!data.service?.currentSessionPushRegistered;
        withdrawalPending.current = false;
        loadToday(activeToken, session).catch(() => {});
        refreshNotificationState().catch(() => {});
        return true;
      } catch (error) {
        if (session !== epoch.current) return false;
        if (error.status === 401) {
          await storeToken(null);
          setToken(null);
          setProfile(defaultProfile());
          setMode(null);
          setNetwork("expired");
          message("sessionExpired");
        } else {
          // Keep a stored session pending. An outage must not become a fake login or ledger.
          setMode("restoring");
          setNetwork("offline");
        }
        return false;
      } finally {
        if (session === epoch.current) setLoading(false);
      }
    },
    [loadToday, message, refreshNotificationState],
  );

  const refresh = useCallback(
    async ({
      full = false,
      history: refreshHistory = false,
      manual = false,
    } = {}) => {
      const active = state.current;
      if (
        active.mode !== "live" ||
        !active.token ||
        !active.profile.id ||
        active.network === "expired"
      )
        return;
      if (inFlight.current) {
        await inFlight.current;
        if (full || manual) return refresh({ full, history: refreshHistory });
        return;
      }
      if (!manual && Date.now() < retryAt.current) return;
      const session = epoch.current;
      const task = (async () => {
        if (manual) setRefreshing(true);
        try {
          let changed = false,
            metadataRefreshed = false;
          const dayChanged =
            summaryDay.current !== null && summaryDay.current !== serviceDay();
          for (let page = 0; page < 10; page++) {
            const from = cursor.current;
            if (!cursorValid(from))
              throw new Error("Payment cursor unavailable");
            let result;
            try {
              result = await request(
                `/v1/events?after=${encodeURIComponent(from)}&limit=100`,
                { token: active.token },
              );
            } catch (error) {
              if (error.status !== 409) throw error;
              // A restored database may have an older stream position. Establish
              // a new silent baseline instead of announcing its historical rows.
              const baseline = await request("/v1/me", { token: active.token });
              if (session !== epoch.current) return;
              if (
                baseline.profile?.id !== active.profile.id ||
                !cursorValid(baseline.eventCursor)
              )
                throw new Error("Invalid resynchronization snapshot");
              stopVoice();
              announced.current.clear();
              for (const payment of baseline.transactions || [])
                remember(announced.current, eventKey(payment));
              await storeSyncCursor(active.profile.id, baseline.eventCursor);
              if (session !== epoch.current) return;
              cursor.current = baseline.eventCursor;
              setTx(baseline.transactions || []);
              setAccounts(baseline.accounts || []);
              setProfile(baseline.profile);
              setService(baseline.service || null);
              setHistory(defaultHistory());
              await loadToday(active.token, session);
              await loadHistory();
              if (session !== epoch.current) return;
              latestMetadataAt.current = Date.now();
              failureCount.current = 0;
              retryAt.current = 0;
              setNetwork("online");
              setLastSync(new Date().toISOString());
              message("historyResynchronized");
              return;
            }
            if (session !== epoch.current) return;
            if (
              !Array.isArray(result.transactions) ||
              !cursorValid(result.nextCursor)
            )
              throw new Error("Invalid event response");
            if (result.hasMore && result.nextCursor === from)
              throw new Error("Event cursor did not advance");
            if (
              result.transactions.some(
                (payment) => !cursorValid(payment.cursor),
              )
            )
              throw new Error("Invalid payment event cursor");
            let consumedCursor = from,
              queueBlocked = false;
            if (result.transactions.length) {
              changed = true;
              // Financial records remain visible even when audio is temporarily full.
              setTx((previous) =>
                uniqueEvents(previous, result.transactions).slice(0, 500),
              );
              for (const payment of result.transactions) {
                const key = eventKey(payment);
                if (!announced.current.has(key)) {
                  let queueFull = false;
                  const accepted = announce(
                    payment,
                    state.current.settings,
                    (error) => {
                      if (error?.code === "QUEUE_FULL") {
                        queueFull = true;
                        queueNotice.current = tr(
                          state.current.settings.language,
                          "speechQueued",
                        );
                        setNotice(queueNotice.current);
                      } else voiceError(error);
                    },
                  );
                  if (accepted === false && queueFull) {
                    queueBlocked = true;
                    break;
                  }
                  // Accepted audio and deliberate quiet/off/duplicate suppression
                  // consume this event. A full queue leaves it available for retry.
                  remember(announced.current, key);
                }
                consumedCursor = payment.cursor;
              }
            }
            const nextCursor = queueBlocked
              ? consumedCursor
              : result.nextCursor;
            await storeSyncCursor(active.profile.id, nextCursor);
            if (session !== epoch.current) return;
            cursor.current = nextCursor;
            if (!queueBlocked && queueNotice.current) {
              const previousQueueNotice = queueNotice.current;
              queueNotice.current = null;
              setNotice((value) =>
                value === previousQueueNotice ? "" : value,
              );
            }
            if (queueBlocked || !result.hasMore) break;
          }
          if (full || Date.now() - latestMetadataAt.current > 30000) {
            const data = await request("/v1/me", { token: active.token });
            if (session !== epoch.current) return;
            setAccounts(data.accounts || []);
            setProfile(data.profile);
            setService(data.service || null);
            setTx((previous) =>
              uniqueEvents(previous, data.transactions || []).slice(0, 500),
            );
            latestMetadataAt.current = Date.now();
            metadataRefreshed = true;
          }
          if (changed || full || metadataRefreshed || dayChanged) {
            await loadToday(active.token, session);
            if (changed) setHistory((value) => ({ ...value, stale: true }));
          }
          if (session !== epoch.current) return;
          failureCount.current = 0;
          retryAt.current = 0;
          setNetwork("online");
          setLastSync(new Date().toISOString());
          if (refreshHistory || dayChanged) await loadHistory();
        } catch (error) {
          if (session !== epoch.current) return;
          if (error.status === 401) {
            setNetwork("expired");
            stopVoice();
          } else {
            failureCount.current++;
            retryAt.current =
              Date.now() +
              Math.min(
                60000,
                5000 * 2 ** Math.min(4, failureCount.current - 1),
              );
            setNetwork("offline");
          }
        } finally {
          if (session === epoch.current) setRefreshing(false);
        }
      })();
      inFlight.current = task;
      try {
        await task;
      } finally {
        if (inFlight.current === task) inFlight.current = null;
      }
    },
    [loadHistory, loadToday, voiceError, message],
  );

  const registerNotifications = useCallback(
    async ({ requestPermission = true, devicePushToken } = {}) => {
      const active = state.current;
      if (active.mode !== "live" || !active.token) return;
      const session = epoch.current;
      const pushToken = await registerPush({
        requestPermission,
        devicePushToken,
      });
      if (session !== epoch.current) return;
      await request("/v1/push", {
        token: active.token,
        method: "POST",
        body: { pushToken },
      });
      if (session !== epoch.current) return;
      registeredThisSession.current = true;
      await refreshNotificationState();
      await refresh({ full: true, manual: true });
    },
    [refresh, refreshNotificationState],
  );

  const removeNotifications = useCallback(async () => {
    const active = state.current,
      session = epoch.current;
    if (active.mode !== "live" || !active.token) return;
    await request("/v1/push", { token: active.token, method: "DELETE" });
    if (session !== epoch.current) return;
    registeredThisSession.current = false;
    withdrawalPending.current = false;
    setService((value) =>
      value ? { ...value, currentSessionPushRegistered: false } : value,
    );
    await refresh({ full: true, manual: true });
  }, [refresh]);

  const signOut = useCallback(async (deleteAccount = false) => {
    const active = state.current,
      session = ++epoch.current;
    state.current = { ...active, mode: "departing" };
    setMode("departing");
    setLoading(true);
    stopVoice();
    registeredThisSession.current = false;
    withdrawalPending.current = false;
    try {
      if (active.token) {
        if (deleteAccount) {
          try {
            await request("/v1/me", { method: "DELETE", token: active.token });
          } catch (error) {
            if (session === epoch.current) {
              state.current = active;
              setMode(active.mode);
              setNetwork(active.network);
              registeredThisSession.current =
                !!active.service?.currentSessionPushRegistered;
            }
            throw error;
          }
        } else
          await request("/v1/auth/logout", {
            method: "POST",
            token: active.token,
          }).catch(() => {});
      }
      if (session !== epoch.current) return;
      await syncSms(active.settings, [], false).catch(() => {});
      if (session !== epoch.current) return;
      await clearSms().catch(() => {});
      if (session !== epoch.current) return;
      await clearVoiceHistory();
      if (session !== epoch.current) return;
      await clearNotifications({ unregister: true }).catch(() => {});
      if (session !== epoch.current) return;
      if (active.profile.id) await clearSyncCursor(active.profile.id);
      if (session !== epoch.current) return;
      await storeToken(null);
      if (session !== epoch.current) return;
      cursor.current = null;
      summaryDay.current = null;
      queueNotice.current = null;
      announced.current.clear();
      historyVersion.current++;
      setMode(null);
      setToken(null);
      setProfile(defaultProfile());
      setAccounts([]);
      setTx([]);
      setLocalTx([]);
      setService(null);
      setToday(null);
      setHistory(defaultHistory());
      setSessions([]);
      setNotice("");
      setLastSync(null);
      setRefreshing(false);
      setSettings((value) => ({
        ...defaults,
        language: value.language,
        voiceLanguage: value.voiceLanguage,
      }));
      setNetwork(apiReady ? "online" : "unconfigured");
      state.current = {
        ...state.current,
        mode: null,
        token: null,
        profile: defaultProfile(),
      };
    } catch (error) {
      if (session === epoch.current && state.current.mode === "departing") {
        state.current = { ...state.current, mode: "restoring" };
        setMode("restoring");
        setNetwork("offline");
      }
      throw error;
    } finally {
      if (session === epoch.current) setLoading(false);
    }
  }, []);

  const loadSessions = useCallback(async () => {
    const active = state.current;
    const session = epoch.current;
    const result = await request("/v1/sessions", { token: active.token });
    if (session === epoch.current) setSessions(result.sessions || []);
  }, []);

  const revokeSession = useCallback(
    async (sessionId) => {
      const active = state.current,
        session = epoch.current;
      if (active.mode !== "live" || !active.token) return;
      const result = await request("/v1/sessions", { token: active.token });
      if (session !== epoch.current) return;
      const target = result.sessions.find((value) => value.id === sessionId);
      if (!target) {
        setSessions(result.sessions);
        return;
      }
      await request(`/v1/sessions/${encodeURIComponent(sessionId)}`, {
        token: active.token,
        method: "DELETE",
      });
      if (session !== epoch.current) return;
      if (target.current) await signOut();
      else await loadSessions();
    },
    [loadSessions, signOut],
  );

  useEffect(() => {
    let active = true;
    const session = epoch.current;
    getToken()
      .then((saved) => {
        if (!active || session !== epoch.current) return;
        if (saved && apiReady) connect(saved);
        else {
          setLoading(false);
          setNetwork(apiReady ? "online" : "unconfigured");
        }
      })
      .catch(() => {
        if (active) {
          setLoading(false);
          setNetwork("offline");
        }
      });
    return () => {
      active = false;
    };
  }, [connect]);

  useEffect(() => {
    stopVoice();
  }, [
    settings.voiceLanguage,
    settings.quiet,
    settings.quietStart,
    settings.quietEnd,
    settings.timeZone,
  ]);

  useEffect(() => {
    if (mode !== "live" || !token) return;
    const session = epoch.current;
    const timer = setTimeout(() => {
      settingsSave.current = settingsSave.current
        .catch(() => {})
        .then(async () => {
          if (session !== epoch.current) return;
          try {
            const allowed = {
              hideAmount: settings.hideAmount,
              voice: settings.voice,
              quiet: settings.quiet,
              quietStart: settings.quietStart,
              quietEnd: settings.quietEnd,
              language: settings.language,
              voiceLanguage: settings.voiceLanguage,
              timeZone: settings.timeZone,
            };
            await request("/v1/settings", {
              token,
              method: "PATCH",
              body: allowed,
            });
          } catch {
            if (session === epoch.current) message("settingsNotSaved");
          }
        });
    }, 350);
    return () => clearTimeout(timer);
  }, [
    mode,
    token,
    network,
    settings.hideAmount,
    settings.voice,
    settings.quiet,
    settings.quietStart,
    settings.quietEnd,
    settings.language,
    settings.voiceLanguage,
    settings.timeZone,
    message,
  ]);

  useEffect(() => {
    if (mode !== "live") return;
    refresh();
    const timer = setInterval(() => {
      if (
        AppState.currentState !== "background" &&
        AppState.currentState !== "inactive"
      )
        refresh();
    }, 5000);
    const onResume = AppState.addEventListener("change", (status) => {
      if (status === "active") {
        refresh({ full: true, manual: true });
        refreshNotificationState().catch(() => {});
      }
    });
    const unsubscribe = subscribePush(() => refresh({ manual: true }), {
      onTokenChange: async (pushToken) => {
        if (!registeredThisSession.current) return;
        const active = state.current,
          session = epoch.current;
        if (active.mode !== "live" || !active.token) return;
        await request("/v1/push", {
          token: active.token,
          method: "POST",
          body: { pushToken },
        });
        if (session === epoch.current)
          await refresh({ full: true, manual: true });
      },
      onStateChange: refreshNotificationState,
      onError: () => message("notificationRegistrationFailed"),
    });
    return () => {
      clearInterval(timer);
      onResume.remove();
      unsubscribe();
    };
  }, [
    mode,
    token,
    refresh,
    refreshNotificationState,
    registerNotifications,
    message,
  ]);

  useEffect(() => {
    if (!smsAvailable) return;
    if (mode !== "live" || network === "expired") {
      syncSms(settings, [], false).catch(() => {});
      return;
    }
    const session = epoch.current;
    let active = true;
    syncSms(settings, accounts, settings.sms).catch(() =>
      message("smsUnavailable"),
    );
    const read = () =>
      smsEvents()
        .then((list) => {
          if (!active || session !== epoch.current) return;
          for (const payment of list)
            remember(announced.current, eventKey(payment));
          setLocalTx(list);
        })
        .catch(() => {});
    read();
    const timer = setInterval(read, 2500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [mode, network, settings, accounts, message]);

  const enterDemo = useCallback(
    ({ accounts: sampleAccounts, transactions }) => {
      if (!demoEnabled || state.current.token) return;
      ++epoch.current;
      setMode("demo");
      setProfile({ id: null, name: "", phone: "" });
      setAccounts(sampleAccounts);
      setTx(transactions);
      setLocalTx([]);
      setNotice("");
    },
    [],
  );

  return {
    mode,
    token,
    profile,
    accounts,
    tx,
    localTx,
    settings,
    loading,
    network,
    service,
    lastSync,
    notice,
    refreshing,
    today,
    history,
    sessions,
    deviceNotifications,
    setProfile,
    setAccounts,
    setTx,
    setSettings,
    setNotice,
    connect,
    refresh,
    signOut,
    loadHistory,
    loadSessions,
    revokeSession,
    refreshNotificationState,
    registerNotifications,
    removeNotifications,
    enterDemo,
  };
}
