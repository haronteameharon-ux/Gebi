package com.gebi.capture

import android.Manifest
import android.app.NotificationManager
import android.content.pm.PackageManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.*
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.ViewManager
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.util.concurrent.Executors

internal val captureWorker = Executors.newSingleThreadExecutor { task -> Thread(task, "GebiCapture").apply { isDaemon = true } }
internal val captureMain = Handler(Looper.getMainLooper())
internal object CaptureRuntime {
  @Volatile var listenerConnected = false
  @Volatile var appForeground = false
  @Volatile var packages: Set<String> = emptySet()
  @Volatile var react = WeakReference<ReactApplicationContext>(null)

  fun installPackages(payload: JSONObject?) {
    packages = if (payload == null) emptySet() else {
      val found = mutableSetOf<String>()
      val rules = payload.getJSONArray("rules")
      for (i in 0 until rules.length()) {
        val packages = rules.getJSONObject(i).getJSONArray("packageNames")
        for (j in 0 until packages.length()) found.add(packages.getString(j))
      }
      found
    }
  }

  fun emit() {
    val context = react.get() ?: return
    if (!context.hasActiveReactInstance()) return
    captureMain.post {
      try { context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit("GebiDetectedPayment", null) } catch (_: Exception) { }
    }
  }
}

internal fun captureAccess(context: Context): Boolean {
  val target = ComponentName(context, GebiNotificationListener::class.java)
  val enabled = Settings.Secure.getString(context.contentResolver, "enabled_notification_listeners") ?: return false
  return enabled.split(':').any { ComponentName.unflattenFromString(it) == target }
}

internal fun captureState(context: Context): JSONObject {
  val state = CaptureStore.publicState(context)
  val notificationAccess = captureAccess(context)
  val notifications = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
  val alertPermission = notifications.areNotificationsEnabled() && (Build.VERSION.SDK_INT < 33
    || context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)
  val alertChannelEnabled = Build.VERSION.SDK_INT < 26
    || notifications.getNotificationChannel(CaptureAlerts.CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
  return state.put("available", true).put("platform", "android")
    .put("notificationAccess", notificationAccess).put("listenerConnected", CaptureRuntime.listenerConnected)
    .put("overlayGranted", Settings.canDrawOverlays(context))
    .put("alertPermission", alertPermission).put("alertChannelEnabled", alertChannelEnabled)
    .put("active", notificationAccess && CaptureRuntime.listenerConnected && state.optBoolean("configured")
      && state.optBoolean("enabled") && state.optInt("activeRules") > 0)
}

class GebiNotificationModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context), LifecycleEventListener {
  init { CaptureRuntime.react = WeakReference(context); context.addLifecycleEventListener(this) }
  override fun getName() = "GebiMessageCapture"
  override fun onHostResume() { CaptureRuntime.appForeground = true; CaptureRuntime.emit() }
  override fun onHostPause() { CaptureRuntime.appForeground = false }
  override fun onHostDestroy() { CaptureRuntime.appForeground = false }
  override fun invalidate() {
    reactApplicationContext.removeLifecycleEventListener(this)
    CaptureRuntime.react = WeakReference(null)
    CaptureRuntime.appForeground = false
    super.invalidate()
  }

  private fun result(promise: Promise, action: () -> Any?) = captureWorker.execute {
    try { promise.resolve(action()) }
    catch (_: Exception) { promise.reject("CAPTURE_UNAVAILABLE", "Message monitoring needs to be refreshed or configured") }
  }

  @ReactMethod fun addListener(event: String) { }
  @ReactMethod fun removeListeners(count: Double) { }
  @ReactMethod fun state(promise: Promise) = result(promise) { captureState(reactApplicationContext).toString() }
  @ReactMethod fun events(promise: Promise) = result(promise) { CaptureStore.events(reactApplicationContext).toString() }

  @ReactMethod fun configure(value: String, promise: Promise) = result(promise) {
    require(value.length <= 150_000)
    val input = JSONObject(value)
    val previous = CaptureStore.owner(reactApplicationContext)
    val payload = try {
      CaptureStore.configure(reactApplicationContext, input.getString("signedConfig"), input.optJSONObject("preferences") ?: JSONObject())
    } catch (error: Exception) {
      CaptureRuntime.installPackages(null)
      CaptureAudio.stop(reactApplicationContext)
      CaptureOverlay.hide()
      try { CaptureStore.setPreferences(reactApplicationContext, JSONObject().put("enabled", false)) } catch (_: Exception) { }
      throw error
    }
    if (previous != payload.getString("userId")) {
      CaptureAudio.stop(reactApplicationContext)
      CaptureOverlay.hide()
    }
    val preferences = CaptureStore.current(reactApplicationContext)?.second ?: JSONObject()
    if (!preferences.optBoolean("enabled") || !preferences.optBoolean("voice") || captureQuiet(preferences))
      CaptureAudio.stop(reactApplicationContext)
    if (!preferences.optBoolean("enabled") || !preferences.optBoolean("overlay")) CaptureOverlay.hide()
    CaptureRuntime.installPackages(payload)
    captureState(reactApplicationContext).toString()
  }

  @ReactMethod fun preferences(value: String, promise: Promise) = result(promise) {
    require(value.length <= 4000)
    val settings = JSONObject(value)
    CaptureStore.setPreferences(reactApplicationContext, settings)
    val current = CaptureStore.current(reactApplicationContext)
    if (current == null || !current.second.optBoolean("enabled") || !current.second.optBoolean("voice")
      || captureQuiet(current.second)) CaptureAudio.stop(reactApplicationContext)
    if (current == null || !current.second.optBoolean("enabled") || !current.second.optBoolean("overlay")) CaptureOverlay.hide()
    captureState(reactApplicationContext).toString()
  }

  @ReactMethod fun clearHistory(promise: Promise) = result(promise) {
    CaptureStore.clearHistory(reactApplicationContext); CaptureRuntime.emit(); null
  }
  @ReactMethod fun clearSession(promise: Promise) = result(promise) {
    CaptureRuntime.installPackages(null)
    CaptureAudio.stop(reactApplicationContext)
    CaptureOverlay.hide()
    CaptureStore.clear(reactApplicationContext)
    CaptureRuntime.emit(); null
  }

  @ReactMethod fun requestNotificationAccess(promise: Promise) { captureMain.post {
    try {
      val context = reactApplicationContext
      val intent = Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(intent)
      promise.resolve(true)
    } catch (_: Exception) { promise.reject("SETTINGS_UNAVAILABLE", "Open Android Settings and allow Gebi notification access") }
  } }

  @ReactMethod fun requestOverlayAccess(promise: Promise) { captureMain.post {
    try {
      val context = reactApplicationContext
      val intent = Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${context.packageName}"))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(intent)
      promise.resolve(true)
    } catch (_: Exception) { promise.reject("SETTINGS_UNAVAILABLE", "Open Android Settings and allow Gebi to display over other apps") }
  } }

  @ReactMethod fun showOverlayPreview(promise: Promise) { captureMain.post {
    try {
      CaptureOverlay.show(reactApplicationContext, "Gebi floating alert", "A bank message alert will appear here.")
      promise.resolve(true)
    } catch (_: Exception) { promise.reject("OVERLAY_UNAVAILABLE", "Allow floating alerts in Android Settings first") }
  } }
}

class GebiNotificationPackage : ReactPackage {
  override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> = listOf(GebiNotificationModule(context))
  override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
