const {
  withAndroidManifest,
  withInfoPlist,
  AndroidConfig,
} = require("@expo/config-plugins");

module.exports = function withGebiSecurity(config) {
  config = withAndroidManifest(config, (result) => {
    const root = result.modResults.manifest;
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(
      result.modResults,
    );
    app.$["android:usesCleartextTraffic"] = "false";
    app.$["android:allowBackup"] = "false";
    root.queries ||= [{}];
    const queries = root.queries[0];
    queries.intent ||= [];
    if (
      !queries.intent.some((item) =>
        item.action?.some(
          (action) =>
            action.$["android:name"] === "android.intent.action.TTS_SERVICE",
        ),
      )
    ) {
      queries.intent.push({
        action: [
          { $: { "android:name": "android.intent.action.TTS_SERVICE" } },
        ],
      });
    }
    return result;
  });
  return withInfoPlist(config, (result) => {
    result.modResults.NSAppTransportSecurity = {
      ...result.modResults.NSAppTransportSecurity,
      NSAllowsArbitraryLoads: false,
      NSAllowsArbitraryLoadsInWebContent: false,
    };
    return result;
  });
};
