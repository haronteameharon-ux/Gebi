const { withAndroidManifest, withMainApplication, withDangerousMod, AndroidConfig } = require('@expo/config-plugins');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const sourceFiles = [
  'GebiNotificationRules.kt', 'GebiNotificationStore.kt', 'GebiNotificationModule.kt',
  'GebiNotificationListener.kt', 'GebiNotificationAlerts.kt', 'GebiNotificationAudio.kt',
];
function publicKey(env = process.env) {
  const value = env.GEBI_ENTITLEMENT_PUBLIC_KEY_FILE
    ? fs.readFileSync(env.GEBI_ENTITLEMENT_PUBLIC_KEY_FILE, 'utf8')
    : (env.GEBI_ENTITLEMENT_PUBLIC_KEY || '').replace(/\\n/g, '\n').trim();
  if (!value) return ''; // A setup-required build must never fake an entitlement.
  const pem = value.includes('-----BEGIN') ? value : Buffer.from(value, 'base64').toString('utf8');
  if (pem.includes('PRIVATE KEY')) throw new Error('Gebi requires the PUBLIC entitlement verification key in the app.');
  const key = crypto.createPublicKey(pem);
  if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 2048)
    throw new Error('Use an RSA public key of at least 2048 bits for Gebi message monitoring.');
  return key.export({ type: 'spki', format: 'pem' }).toString();
}
function manifest(result) {
  const root = result.modResults.manifest;
  const app = AndroidConfig.Manifest.getMainApplicationOrThrow(result.modResults);
  root['uses-permission'] ||= [];
  for (const name of [
    'android.permission.SYSTEM_ALERT_WINDOW', 'android.permission.POST_NOTIFICATIONS',
    'android.permission.FOREGROUND_SERVICE', 'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
  ]) {
    if (!root['uses-permission'].some((item) => item.$['android:name'] === name)) root['uses-permission'].push({ $: { 'android:name': name } });
  }
  app.service ||= [];
  if (!app.service.some((item) => item.$['android:name'] === 'com.gebi.capture.GebiNotificationListener')) {
    app.service.push({
      $: {
        'android:name': 'com.gebi.capture.GebiNotificationListener',
        'android:label': 'Gebi bank message alerts',
        'android:permission': 'android.permission.BIND_NOTIFICATION_LISTENER_SERVICE',
        'android:exported': 'true',
        'android:directBootAware': 'false',
      },
      'intent-filter': [{ action: [{ $: { 'android:name': 'android.service.notification.NotificationListenerService' } }] }],
    });
  }
  if (!app.service.some((item) => item.$['android:name'] === 'com.gebi.capture.GebiAnnouncementService')) {
    app.service.push({ $: {
      'android:name': 'com.gebi.capture.GebiAnnouncementService',
      'android:exported': 'false', 'android:foregroundServiceType': 'mediaPlayback',
      'android:stopWithTask': 'true',
    } });
  }
  root.queries ||= [];
  const tts = root.queries.some((query) => (query.intent || []).some((intent) => (intent.action || [])
    .some((action) => action.$['android:name'] === 'android.intent.action.TTS_SERVICE')));
  if (!tts) root.queries.push({ intent: [{ action: [{ $: { 'android:name': 'android.intent.action.TTS_SERVICE' } }] }] });
  return result;
}
function application(result) {
  if (result.modResults.language !== 'kt') throw new Error('Gebi message monitoring requires a Kotlin MainApplication.');
  const code = result.modResults.contents;
  if (!code.includes('com.gebi.capture.GebiNotificationPackage')) {
    const insertion = /PackageList\(this\)\.packages\.apply\s*\{/;
    if (!insertion.test(code)) throw new Error('Review generated MainApplication before registering Gebi message monitoring.');
    result.modResults.contents = code.replace(insertion, '$&\n              add(com.gebi.capture.GebiNotificationPackage())');
  }
  return result;
}
module.exports = function withGebiNotifications(config) {
  config = withAndroidManifest(config, manifest);
  config = withMainApplication(config, application);
  return withDangerousMod(config, ['android', async (result) => {
    const project = result.modRequest.projectRoot;
    const target = path.join(result.modRequest.platformProjectRoot, 'app/src/main/java/com/gebi/capture');
    const assets = path.join(result.modRequest.platformProjectRoot, 'app/src/main/assets');
    fs.mkdirSync(target, { recursive: true });
    fs.mkdirSync(assets, { recursive: true });
    for (const file of sourceFiles) fs.copyFileSync(path.join(project, 'native/android', file), path.join(target, file));
    fs.writeFileSync(path.join(assets, 'gebi-entitlement-public.pem'), publicKey(), 'utf8');
    return result;
  }]);
};
// Pure registration helpers permit useful build-time security assertions without claiming handset execution.
module.exports.registration = { manifest, application, publicKey, sourceFiles };
