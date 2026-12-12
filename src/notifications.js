import { AppState, Linking, Platform } from "react-native";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";

const CHANNELS = { alerts: "payments", silent: "payments-silent" };

function projectId() {
  return (
    Constants.expoConfig?.extra?.eas?.projectId ||
    Constants.easConfig?.projectId ||
    ""
  );
}

function pushConfigured() {
  return (
    Boolean(projectId()) &&
    (Platform.OS !== "android" ||
      Constants.expoConfig?.extra?.androidPushConfigured === true)
  );
}

function pushError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function allowed(permissions) {
  const ios = permissions.ios?.status;
  return (
    Boolean(permissions.granted) ||
    (typeof ios === "number" &&
      (ios === Notifications.IosAuthorizationStatus?.PROVISIONAL ||
        ios === Notifications.IosAuthorizationStatus?.EPHEMERAL))
  );
}

async function ensureChannels() {
  if (Platform.OS !== "android") return;
  const common = {
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
    bypassDnd: false,
  };
  await Notifications.setNotificationChannelAsync(CHANNELS.alerts, {
    ...common,
    name: "Payment alerts",
    description: "Payment updates with a notification sound when enabled.",
    importance: Notifications.AndroidImportance.HIGH,
    sound: "default",
  });
  // Android channel sound is immutable after creation; quiet payments need a
  // separate channel rather than attempting to mute an existing sound channel.
  await Notifications.setNotificationChannelAsync(CHANNELS.silent, {
    ...common,
    name: "Quiet payment updates",
    description: "Payment updates during quiet hours or when voice is off.",
    importance: Notifications.AndroidImportance.LOW,
    sound: null,
    enableVibrate: false,
  });
}

export async function getNotificationState() {
  if (Platform.OS === "web") {
    return {
      supported: false,
      configured: false,
      granted: false,
      status: "unsupported",
      canAskAgain: false,
      channelEnabled: false,
      soundEnabled: false,
    };
  }
  const permissions = await Notifications.getPermissionsAsync();
  const isProvisional =
    typeof permissions.ios?.status === "number" &&
    permissions.ios.status ===
      Notifications.IosAuthorizationStatus?.PROVISIONAL;
  const state = {
    supported: true,
    configured: pushConfigured(),
    granted: allowed(permissions),
    status: isProvisional ? "provisional" : permissions.status,
    canAskAgain: Boolean(permissions.canAskAgain),
    channelEnabled: true,
    soundEnabled:
      allowed(permissions) &&
      permissions.ios?.allowsSound !== false &&
      !isProvisional,
  };
  if (Platform.OS === "android") {
    const [alerts, silent] = await Promise.all([
      Notifications.getNotificationChannelAsync(CHANNELS.alerts),
      Notifications.getNotificationChannelAsync(CHANNELS.silent),
    ]);
    const enabled = (channel) =>
      !channel || channel.importance !== Notifications.AndroidImportance.NONE;
    state.channels = { alerts: enabled(alerts), silent: enabled(silent) };
    state.channelEnabled = state.channels.alerts || state.channels.silent;
    state.soundEnabled =
      state.granted &&
      state.channels.alerts &&
      (!alerts ||
        (alerts.sound !== null &&
          alerts.importance > Notifications.AndroidImportance.LOW));
  }
  return state;
}

export async function openNotificationSettings() {
  if (Platform.OS === "web") return false;
  await Linking.openSettings();
  return true;
}

export async function registerPush({
  requestPermission = true,
  devicePushToken,
} = {}) {
  if (Platform.OS === "web")
    throw pushError("PUSH_UNSUPPORTED", "Native app required");
  const id = projectId();
  if (!pushConfigured())
    throw pushError(
      "PUSH_NOT_CONFIGURED",
      "Notification service is not configured",
    );
  await ensureChannels();
  let permissions = await Notifications.getPermissionsAsync();
  if (
    !permissions.granted &&
    requestPermission &&
    permissions.canAskAgain !== false
  ) {
    permissions = await Notifications.requestPermissionsAsync({
      ios: { allowAlert: true, allowSound: true, allowBadge: false },
    });
  }
  if (!allowed(permissions))
    throw pushError("PUSH_PERMISSION_DENIED", "Notification permission is off");
  const result = await Notifications.getExpoPushTokenAsync({
    projectId: id,
    ...(devicePushToken ? { devicePushToken } : {}),
  });
  if (
    !/^(?:ExpoPushToken|ExponentPushToken)\[[A-Za-z0-9_-]{8,200}\]$/.test(
      result.data || "",
    )
  ) {
    throw pushError(
      "PUSH_TOKEN_INVALID",
      "Notification service returned an invalid token",
    );
  }
  return result.data;
}

export function subscribePush(
  refresh,
  { onTokenChange, onStateChange, onError } = {},
) {
  if (Platform.OS === "web") return () => {};
  let closed = false;
  let refreshing = false;
  let syncing = false;
  let pendingSync = false;
  let retryTimer = null;
  let retryAttempt = 0;
  let lastToken = "";
  let rotatedToken;
  const report = (error) => {
    if (closed) return;
    try {
      onError?.(error);
    } catch {
      /* UI error handling must not break cleanup. */
    }
  };
  const refreshFromServer = async () => {
    if (closed || refreshing) return;
    refreshing = true;
    try {
      // Payload amounts, status, URLs and other fields are deliberately ignored.
      await refresh();
    } catch (error) {
      if (!closed) report(error);
    } finally {
      refreshing = false;
    }
  };
  const retry = () => {
    if (closed || retryTimer || AppState.currentState !== "active") return;
    const delay = Math.min(60000, 1000 * 2 ** Math.min(retryAttempt++, 6));
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void syncRegistration();
    }, delay);
  };
  const syncRegistration = async () => {
    if (closed || (!onStateChange && !onTokenChange)) return;
    if (syncing) {
      pendingSync = true;
      return;
    }
    syncing = true;
    try {
      const state = await getNotificationState();
      if (closed) return;
      await onStateChange?.(state);
      if (closed) return;
      if (
        state.granted &&
        state.configured &&
        state.channelEnabled &&
        onTokenChange
      ) {
        const nativeToken = rotatedToken;
        const token = await registerPush({
          requestPermission: false,
          devicePushToken: nativeToken,
        });
        // A second token rotation can arrive while the first network request is
        // running. Keep it for the queued sync rather than clearing newer data.
        if (rotatedToken === nativeToken) rotatedToken = undefined;
        if (closed) return;
        if (token !== lastToken) {
          await onTokenChange(token);
          if (closed) return;
          lastToken = token;
        }
      } else {
        lastToken = "";
      }
      retryAttempt = 0;
      clearTimeout(retryTimer);
      retryTimer = null;
    } catch (error) {
      if (!closed) {
        report(error);
        retry();
      }
    } finally {
      syncing = false;
      if (pendingSync && !closed) {
        pendingSync = false;
        void syncRegistration();
      }
    }
  };

  const received = Notifications.addNotificationReceivedListener(
    () => void refreshFromServer(),
  );
  const response = Notifications.addNotificationResponseReceivedListener(
    () => void refreshFromServer(),
  );
  const tokenListener = Notifications.addPushTokenListener?.((token) => {
    rotatedToken = token;
    void syncRegistration();
  });
  const appState = AppState?.addEventListener?.("change", (state) => {
    if (state === "active") {
      void syncRegistration();
      void refreshFromServer();
    } else {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  });

  // Notification taps that launched a terminated app precede listener registration.
  Promise.resolve()
    .then(async () => {
      const initial = Notifications.getLastNotificationResponse
        ? Notifications.getLastNotificationResponse()
        : await Notifications.getLastNotificationResponseAsync?.();
      if (initial && !closed) {
        await refreshFromServer();
        if (!closed) {
          if (Notifications.clearLastNotificationResponse)
            Notifications.clearLastNotificationResponse();
          else await Notifications.clearLastNotificationResponseAsync?.();
        }
      }
    })
    .catch(report);
  void syncRegistration();

  return () => {
    if (closed) return;
    closed = true;
    clearTimeout(retryTimer);
    received.remove();
    response.remove();
    tokenListener?.remove();
    appState?.remove();
  };
}

export async function clearNotifications({ unregister = false } = {}) {
  if (Platform.OS === "web") return;
  const tasks = [
    Notifications.dismissAllNotificationsAsync(),
    Notifications.clearLastNotificationResponseAsync(),
  ];
  if (unregister && Notifications.unregisterForNotificationsAsync) {
    tasks.push(Notifications.unregisterForNotificationsAsync());
  }
  await Promise.allSettled(tasks);
}

if (Platform.OS !== "web") {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
}
