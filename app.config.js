module.exports = ({ config }) => ({
  ...config,
  name: "Gebi",
  slug: "gebi",
  version: "0.1.0",
  orientation: "default",
  userInterfaceStyle: "light",
  icon: "./assets/icon.png",
  scheme: "gebi",
  ios: {
    ...config.ios,
    bundleIdentifier: "com.gebi.app",
    supportsTablet: true,
    config: { ...config.ios?.config, usesNonExemptEncryption: false },
  },
  android: {
    ...config.android,
    package: "com.gebi.app",
    googleServicesFile:
      process.env.GEBI_GOOGLE_SERVICES_FILE?.trim() || undefined,
    allowBackup: false,
    adaptiveIcon: {
      foregroundImage: "./assets/icon.png",
      backgroundColor: "#063B34",
    },
    permissions: ["POST_NOTIFICATIONS"],
    // The optional receiver never reads the historical SMS inbox.
    blockedPermissions: [
      "android.permission.READ_SMS",
      "android.permission.READ_CONTACTS",
      "android.permission.READ_CALL_LOG",
      "android.permission.WRITE_CALL_LOG",
      "android.permission.RECORD_AUDIO",
      "android.permission.CAMERA",
      "android.permission.READ_EXTERNAL_STORAGE",
      "android.permission.WRITE_EXTERNAL_STORAGE",
      ...(process.env.GEBI_ENABLE_NOTIFICATION_CAPTURE === "0"
        ? ["android.permission.SYSTEM_ALERT_WINDOW"] : []),
      ...(process.env.GEBI_ENABLE_SMS === "1"
        ? []
        : ["android.permission.RECEIVE_SMS"]),
    ],
  },
  web: { bundler: "metro", favicon: "./assets/icon.png" },
  plugins: [
    "expo-secure-store",
    "expo-dev-client",
    [
      "expo-notifications",
      { icon: "./assets/notification.png", color: "#16745D" },
    ],
    "./plugins/withGebiSecurity",
    ...(process.env.GEBI_ENABLE_NOTIFICATION_CAPTURE === "0"
      ? [] : ["./plugins/withGebiNotifications"]),
    ...(process.env.GEBI_ENABLE_SMS === "1" ? ["./plugins/withGebiSms"] : []),
  ],
  extra: {
    ...config.extra,
    androidPushConfigured: Boolean(
      process.env.GEBI_GOOGLE_SERVICES_FILE?.trim(),
    ),
    eas: {
      ...config.extra?.eas,
      projectId: process.env.EXPO_PUBLIC_EAS_PROJECT_ID || undefined,
    },
  },
});
