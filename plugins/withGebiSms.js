const {
  withAndroidManifest,
  withMainApplication,
  withDangerousMod,
  AndroidConfig,
} = require("@expo/config-plugins");
const fs = require("node:fs");
const path = require("node:path");

function validateRules(rules) {
  if (!Array.isArray(rules))
    throw new Error("Gebi bank rules must be an array");
  const banks = new Set([
    "cbe",
    "telebirr",
    "awash",
    "boa",
    "dashen",
    "mpesa",
    "coop",
  ]);
  for (const rule of rules) {
    if (!rule || typeof rule !== "object")
      throw new Error("Invalid Gebi bank rule");
    if (rule.enabled !== true) continue;
    if (
      !banks.has(rule.bank) ||
      !Array.isArray(rule.senders) ||
      !rule.senders.length ||
      rule.senders.some(
        (sender) => typeof sender !== "string" || !sender || sender.length > 40,
      ) ||
      typeof rule.pattern !== "string" ||
      rule.pattern.length > 2000 ||
      !["amount", "reference", "last4"].every((group) =>
        rule.pattern.includes("(?<" + group + ">"),
      )
    ) {
      throw new Error(
        "Enabled SMS rules need vetted sender IDs and amount/reference/last4 groups",
      );
    }
  }
}

// Opt-in only. The default app excludes SMS permissions and this native module.
module.exports = function withGebiSms(config) {
  config = withAndroidManifest(config, (result) => {
    const root = result.modResults.manifest;
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(
      result.modResults,
    );
    root["uses-permission"] ||= [];
    if (
      !root["uses-permission"].some(
        (item) => item.$["android:name"] === "android.permission.RECEIVE_SMS",
      )
    ) {
      root["uses-permission"].push({
        $: { "android:name": "android.permission.RECEIVE_SMS" },
      });
    }
    app.receiver ||= [];
    if (
      !app.receiver.some(
        (item) => item.$["android:name"] === "com.gebi.sms.PaymentReceiver",
      )
    ) {
      app.receiver.push({
        $: {
          "android:name": "com.gebi.sms.PaymentReceiver",
          "android:exported": "true",
          // Other installed apps cannot forge this protected system broadcast.
          "android:permission": "android.permission.BROADCAST_SMS",
        },
        "intent-filter": [
          {
            action: [
              {
                $: {
                  "android:name": "android.provider.Telephony.SMS_RECEIVED",
                },
              },
            ],
          },
        ],
      });
    }
    return result;
  });

  config = withMainApplication(config, (result) => {
    if (result.modResults.language !== "kt")
      throw new Error("Gebi SMS requires Kotlin MainApplication");
    let source = result.modResults.contents;
    if (!source.includes("com.gebi.sms.GebiSmsPackage")) {
      const insertion = /PackageList\(this\)\.packages\.apply\s*\{/;
      if (!insertion.test(source))
        throw new Error(
          "Review the generated MainApplication package registration",
        );
      source = source.replace(
        insertion,
        "$&\n              add(com.gebi.sms.GebiSmsPackage())",
      );
      result.modResults.contents = source;
    }
    return result;
  });

  return withDangerousMod(config, [
    "android",
    async (result) => {
      const project = result.modRequest.projectRoot;
      const source = path.join(project, "native/android");
      const target = path.join(
        result.modRequest.platformProjectRoot,
        "app/src/main/java/com/gebi/sms",
      );
      const assets = path.join(
        result.modRequest.platformProjectRoot,
        "app/src/main/assets",
      );
      const rulesPath = path.join(source, "bank-rules.json");
      validateRules(JSON.parse(fs.readFileSync(rulesPath, "utf8")));
      fs.mkdirSync(target, { recursive: true });
      fs.mkdirSync(assets, { recursive: true });
      for (const filename of fs
        .readdirSync(source)
        .filter((name) => ["GebiSms.kt", "GebiSecureStore.kt"].includes(name))) {
        fs.copyFileSync(
          path.join(source, filename),
          path.join(target, filename),
        );
      }
      fs.copyFileSync(rulesPath, path.join(assets, "gebi-bank-rules.json"));
      return result;
    },
  ]);
};
