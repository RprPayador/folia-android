package top.izuna.foliamajor.android

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PersistableBundle
import android.provider.Settings
import android.view.WindowManager
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import org.json.JSONObject
import top.izuna.foliamajor.android.media.MediaPlaybackService
import top.izuna.foliamajor.android.source.BrowserLaunchResult
import top.izuna.foliamajor.android.source.CustomTabsLauncher

// 系统桥接域协作者：负责系统栏、主题、返回键拦截、手势排除区、外部 Intent、应用信息、健康状态、系统设置、分享、剪贴板与外链打开。
internal class PluginSystemBridgeHandler(
    private val runtime: PluginBridgeRuntime,
    var settingsIntentFactory: (String) -> Intent = { action -> Intent(action) },
    var clipboardPrimaryClipSetter: ((ClipData) -> Unit)? = null,
    var clipDataFactory: (String, String) -> ClipData = { label, text ->
        ClipData.newPlainText(label, text)
    },
    var sensitiveBundleFactory: () -> PersistableBundle = { PersistableBundle() },
    var uriParserOverride: ((String) -> Uri?)? = null,
    var externalUrlLauncherOverride: ((String) -> BrowserLaunchResult)? = null,
    var clipboardReadOverride: (() -> String)? = null,
    var clipboardWriteOverride: ((label: String, text: String, sensitive: Boolean) -> Unit)? = null,
    var systemBarsStateOverride: (() -> SystemBarsState)? = null,
    var setImmersiveModeOverride: ((Boolean, (SystemBarsState) -> Unit) -> Unit)? = null,
    var setSystemBarAppearanceOverride: ((Boolean) -> Unit)? = null,
    var keepScreenOnOverride: ((Boolean) -> Unit)? = null,
    var moveTaskToBackOverride: (() -> Unit)? = null,
    var setBackInterceptionEnabledOverride: ((Boolean) -> Unit)? = null,
    var setGestureExclusionRectsOverride: ((List<CssExclusionRect>) -> Unit)? = null,
    var getSystemThemeOverride: (() -> SystemThemeSnapshot)? = null,
    var setNativeThemeOverride: ((String?) -> SystemThemeSnapshot)? = null,
    var consumePendingExternalIntentOverride: (() -> ExternalIntentPayload?)? = null,
    var systemHealthStatusOverride: (() -> AndroidSystemHealthSnapshot)? = null,
) {
    internal var getLaunchContextOverride: (() -> AndroidLaunchContextSnapshot)? = null
    var isRestoredFromSavedStateOverride: (() -> Boolean)? = null
    var immersiveRequestedOverride: (() -> Boolean)? = null
    companion object {
        const val BACKGROUND_BROWSER_EVENT = "folia-android-background"
        const val SYSTEM_THEME_CHANGED_BROWSER_EVENT = SystemThemeStateTracker.WEB_EVENT_NAME
        const val EXTERNAL_INTENT_BROWSER_EVENT = IncomingIntentParser.WEB_EVENT_NAME
        const val LAUNCH_CONTEXT_GLOBAL = "__foliaAndroidLaunchContext"

        fun buildLaunchContextInitScript(restoredFromSavedState: Boolean): String {
            val payload = JSONObject().apply {
                put("restoredFromSavedState", restoredFromSavedState)
            }
            return "(function(){window.$LAUNCH_CONTEXT_GLOBAL=$payload;})();"
        }

        fun buildBackgroundStateDispatchScript(isBackground: Boolean): String {
            val detail = JSONObject().apply {
                put("background", isBackground)
            }
            return "(function(){window.dispatchEvent(new CustomEvent('$BACKGROUND_BROWSER_EVENT',{detail:$detail}));})();"
        }

        fun parseCssExclusionRects(rawArray: JSArray?): List<CssExclusionRect> {
            if (rawArray == null || rawArray.length() == 0) return emptyList()
            val parsed = ArrayList<CssExclusionRect>(rawArray.length())
            for (i in 0 until rawArray.length()) {
                val item = rawArray.optJSONObject(i) ?: continue
                val left = item.optDouble("left", Double.NaN)
                val top = item.optDouble("top", Double.NaN)
                val right = item.optDouble("right", Double.NaN)
                val bottom = item.optDouble("bottom", Double.NaN)
                if (!left.isFinite() || !top.isFinite() || !right.isFinite() || !bottom.isFinite()) {
                    continue
                }
                val priority = item.optInt("priority", 0)
                parsed.add(
                    CssExclusionRect(
                        left = left,
                        top = top,
                        right = right,
                        bottom = bottom,
                        priority = priority,
                    ),
                )
            }
            return parsed
        }
    }

    fun emitBackgroundState(isBackground: Boolean) {
        if (runtime.isDestroyed.get()) return
        val payload = JSObject().apply {
            put("background", isBackground)
        }
        val script = buildBackgroundStateDispatchScript(isBackground)
        runtime.dispatchWebViewEvent(
            operation = "emitBackgroundState",
            eventName = "appBackgroundChanged",
            payload = payload,
            script = script,
            retainUntilConsumed = false,
        )
    }

    fun emitSafeAreaInsets(state: SystemBarsState) {
        runtime.notifyListeners("safeAreaInsetsChanged", buildSystemBarsPayload(state), true)
    }

    fun buildSystemThemePayload(snapshot: SystemThemeSnapshot): JSObject = JSObject().apply {
        put("mode", snapshot.mode.wireValue)
        put("systemIsDaylight", snapshot.systemIsDaylight)
        put("effectiveIsDaylight", snapshot.effectiveIsDaylight)
        put("surfaceColorHex", snapshot.surfaceColorHex)
        put("seq", snapshot.seq)
    }

    fun buildLaunchContextPayload(snapshot: AndroidLaunchContextSnapshot): JSObject = JSObject().apply {
        put("restoredFromSavedState", snapshot.restoredFromSavedState)
        put("immersiveRequested", snapshot.immersiveRequested)
        put("lightSystemBarsRequested", snapshot.lightSystemBarsRequested)
    }

    fun emitSystemThemeChanged(snapshot: SystemThemeSnapshot) {
        if (runtime.isDestroyed.get()) return
        val payload = buildSystemThemePayload(snapshot)
        val script = SystemThemeStateTracker.buildWebSyncScript(snapshot)
        runtime.dispatchWebViewEvent(
            operation = "emitSystemThemeChanged",
            eventName = "systemThemeChanged",
            payload = payload,
            script = script,
            retainUntilConsumed = false,
        )
    }

    fun buildExternalIntentPayload(intent: ExternalIntentPayload): JSObject = JSObject().apply {
        put("seq", intent.seq)
        put("kind", intent.kind)
        intent.action?.let { put("action", it) }
        intent.text?.let { put("text", it) }
        intent.url?.let { put("url", it) }
        intent.subject?.let { put("subject", it) }
        intent.queryHint?.let { put("queryHint", it) }
        intent.route?.let { put("route", it) }
        intent.query?.let { put("query", it) }
        intent.mediaFocus?.let { put("mediaFocus", it) }
        intent.target?.let { put("target", it) }
        intent.sourceId?.let { put("sourceId", it) }
        intent.trackId?.let { put("trackId", it) }
        intent.audioUri?.let { put("audioUri", it) }
        intent.audioProxyUrl?.let { put("audioProxyUrl", it) }
        intent.mimeType?.let { put("mimeType", it) }
        intent.displayName?.let { put("displayName", it) }
        intent.durationMs?.let { put("durationMs", it) }
        intent.fileSize?.let { put("fileSize", it) }
        intent.title?.let { put("title", it) }
        intent.artist?.let { put("artist", it) }
        intent.album?.let { put("album", it) }
        intent.hasEmbeddedCover?.let { put("hasEmbeddedCover", it) }
        intent.audioItems?.takeIf { it.isNotEmpty() }?.let { items ->
            val arr = JSArray()
            for (item in items) {
                arr.put(
                    JSObject().apply {
                        put("audioUri", item.audioUri)
                        put("audioProxyUrl", item.audioProxyUrl)
                        put("mimeType", item.mimeType)
                        put("displayName", item.displayName)
                        put("durationMs", item.durationMs)
                        put("fileSize", item.fileSize)
                        item.title?.let { put("title", it) }
                        item.artist?.let { put("artist", it) }
                        item.album?.let { put("album", it) }
                        put("hasEmbeddedCover", item.hasEmbeddedCover)
                    },
                )
            }
            put("audioItems", arr)
        }
        intent.skippedCount?.takeIf { it > 0 }?.let { put("skippedCount", it) }
        intent.reason?.let { put("reason", it) }
    }

    fun emitExternalIntent(intent: ExternalIntentPayload) {
        if (runtime.isDestroyed.get()) return
        val payload = buildExternalIntentPayload(intent)
        val script = IncomingIntentParser.buildWebDispatchScript(intent)
        runtime.dispatchWebViewEvent(
            operation = "emitExternalIntent:${intent.kind}",
            eventName = "externalIntent",
            payload = payload,
            script = script,
            retainUntilConsumed = false,
        )
    }

    private fun buildSystemBarsPayload(state: SystemBarsState): JSObject = JSObject().apply {
        put("top", state.top)
        put("right", state.right)
        put("bottom", state.bottom)
        put("left", state.left)
        put("immersive", state.immersive)
        put("statusBarVisible", state.statusBarVisible)
        put("navigationBarVisible", state.navigationBarVisible)
        put("isInMultiWindowMode", state.isInMultiWindowMode)
    }

    fun moveTaskToBack(call: PluginCall) {
        val override = moveTaskToBackOverride
        if (override != null) {
            override.invoke()
        } else {
            val act = runtime.resolveActivity()
            act?.runOnUiThread {
                act.moveTaskToBack(true)
            }
        }
        call.resolve()
    }

    fun setBackInterceptionEnabled(call: PluginCall) {
        val enabled = call.getBoolean("enabled", false) ?: false
        val override = setBackInterceptionEnabledOverride
        if (override != null) {
            override.invoke(enabled)
        } else {
            (runtime.resolveActivity() as? MainActivity)?.setBackInterceptionEnabled(enabled)
        }
        call.resolve()
    }

    fun setGestureExclusionRects(call: PluginCall) {
        val rects = parseCssExclusionRects(call.getArray("rects"))
        val override = setGestureExclusionRectsOverride
        if (override != null) {
            override.invoke(rects)
        } else {
            (runtime.resolveActivity() as? MainActivity)?.setGestureExclusionRects(rects)
        }
        call.resolve()
    }

    fun getSafeAreaInsets(call: PluginCall) {
        val act = runtime.resolveActivity() as? MainActivity
        val state = systemBarsStateOverride?.invoke() ?: act?.currentSystemBarsState ?: SystemBarsState.DEFAULT
        call.resolve(buildSystemBarsPayload(state))
    }

    fun setImmersiveMode(call: PluginCall) {
        val enabled = when {
            call.data.has("enabled") -> call.getBoolean("enabled", false) ?: false
            call.data.has("immersive") -> call.getBoolean("immersive", false) ?: false
            else -> false
        }
        val override = setImmersiveModeOverride
        if (override != null) {
            override.invoke(enabled) { state ->
                call.resolve(buildSystemBarsPayload(state))
            }
            return
        }
        val act = runtime.resolveActivity() as? MainActivity
        if (act == null) {
            call.resolve(buildSystemBarsPayload(SystemBarsState.DEFAULT.copy(immersive = enabled)))
            return
        }
        act.setImmersiveMode(enabled) { state ->
            call.resolve(buildSystemBarsPayload(state))
        }
    }

    fun getImmersiveMode(call: PluginCall) {
        val act = runtime.resolveActivity() as? MainActivity
        val state = systemBarsStateOverride?.invoke() ?: act?.currentSystemBarsState ?: SystemBarsState.DEFAULT
        val immersiveRequested = immersiveRequestedOverride?.invoke() ?: act?.immersiveRequested ?: state.immersive
        val result = JSObject().apply {
            put("immersive", state.immersive)
            put("immersiveRequested", immersiveRequested)
            put("statusBarVisible", state.statusBarVisible)
            put("navigationBarVisible", state.navigationBarVisible)
        }
        call.resolve(result)
    }

    fun setKeepScreenOn(call: PluginCall) {
        val enabled = call.getBoolean("enabled", false) ?: false
        val override = keepScreenOnOverride
        if (override != null) {
            override.invoke(enabled)
        } else {
            val act = runtime.resolveActivity()
            act?.runOnUiThread {
                if (enabled) {
                    act.window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                } else {
                    act.window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
            }
        }
        call.resolve()
    }

    fun setSystemBarAppearance(call: PluginCall) {
        val isLightPage = call.getBoolean("light", false) ?: false
        val hasImmersive = call.data.has("immersive")
        val immersive = if (hasImmersive) (call.getBoolean("immersive", false) ?: false) else null
        val act = runtime.resolveActivity()
        val appearanceOverride = setSystemBarAppearanceOverride
        if (appearanceOverride != null) {
            appearanceOverride.invoke(isLightPage)
        } else if (act is MainActivity) {
            act.setSystemBarAppearance(isLightPage)
        } else {
            act?.runOnUiThread {
                val win = act.window ?: return@runOnUiThread
                WindowInsetsControllerCompat(win, win.decorView).apply {
                    isAppearanceLightStatusBars = isLightPage
                    isAppearanceLightNavigationBars = isLightPage
                }
            }
        }
        if (immersive != null) {
            val immersiveOverride = setImmersiveModeOverride
            if (immersiveOverride != null) {
                immersiveOverride.invoke(immersive) { state ->
                    call.resolve(buildSystemBarsPayload(state))
                }
                return
            }
            if (act is MainActivity) {
                act.setImmersiveMode(immersive) { state ->
                    call.resolve(buildSystemBarsPayload(state))
                }
                return
            }
        }
        call.resolve()
    }

    fun getSystemTheme(call: PluginCall) {
        val snapshot = getSystemThemeOverride?.invoke()
            ?: (runtime.resolveActivity() as? MainActivity)?.getSystemThemeSnapshot()
            ?: SystemThemeStateTracker.buildSnapshot(
                mode = NativeThemeMode.SYSTEM,
                systemIsDaylight = false,
            )
        call.resolve(buildSystemThemePayload(snapshot))
    }

    fun getLaunchContext(call: PluginCall) {
        val snapshot = getLaunchContextOverride?.invoke()
            ?: isRestoredFromSavedStateOverride?.invoke()?.let { restored ->
                AndroidLaunchContextSnapshot(restoredFromSavedState = restored)
            }
            ?: (runtime.resolveActivity() as? MainActivity)?.getLaunchContextSnapshot()
            ?: AndroidLaunchContextSnapshot(restoredFromSavedState = false)
        call.resolve(buildLaunchContextPayload(snapshot))
    }

    fun setNativeTheme(call: PluginCall) {
        val rawMode = call.getString("mode") ?: NativeThemeMode.SYSTEM.wireValue
        val snapshot = setNativeThemeOverride?.invoke(rawMode)
            ?: (runtime.resolveActivity() as? MainActivity)?.setNativeThemeMode(rawMode)
            ?: SystemThemeStateTracker.buildSnapshot(
                mode = NativeThemeMode.fromWireValue(rawMode),
                systemIsDaylight = false,
            )
        call.resolve(buildSystemThemePayload(snapshot))
    }

    fun consumePendingExternalIntent(call: PluginCall) {
        val pending = if (consumePendingExternalIntentOverride != null) {
            consumePendingExternalIntentOverride?.invoke()
        } else {
            (runtime.resolveActivity() as? MainActivity)?.consumePendingExternalIntent()
        }
        val result = JSObject().apply {
            if (pending != null) {
                put("intent", buildExternalIntentPayload(pending))
            } else {
                put("intent", JSONObject.NULL)
            }
        }
        call.resolve(result)
    }

    fun getAppInfo(call: PluginCall) {
        runtime.submitIoTask(call, "Failed to read installed package info") {
            try {
                val pkgName = runtime.resolvePackageName()
                val pkgInfo = runtime.packageInfoOverride?.invoke(pkgName) ?: run {
                    val pm = runtime.resolvePackageManager()
                    if (isAtLeastSdk(Build.VERSION_CODES.TIRAMISU, runtime.sdkIntProvider)) {
                        pm.getPackageInfo(pkgName, PackageManager.PackageInfoFlags.of(0))
                    } else {
                        @Suppress("DEPRECATION")
                        pm.getPackageInfo(pkgName, 0)
                    }
                }
                val versionName = pkgInfo.versionName?.trim().orEmpty()
                val versionCode = if (isAtLeastSdk(Build.VERSION_CODES.P, runtime.sdkIntProvider)) {
                    pkgInfo.longVersionCode
                } else {
                    @Suppress("DEPRECATION")
                    pkgInfo.versionCode.toLong()
                }
                val result = JSObject().apply {
                    put("versionName", versionName)
                    put("versionCode", versionCode)
                    put("packageName", pkgName)
                }
                runtime.safeResolve(call, result, "getAppInfo")
            } catch (err: Exception) {
                runtime.safeReject(call, "Failed to read installed package info", err, "getAppInfo")
            }
        }
    }

    fun openExternalUrl(call: PluginCall) {
        val rawUrl = call.getString("url")?.trim().orEmpty()
        val parsed = try {
            uriParserOverride?.invoke(rawUrl) ?: Uri.parse(rawUrl)
        } catch (err: Exception) {
            runtime.logWarn("openExternalUrl", "Failed to parse external URL", err)
            null
        }
        if (parsed == null || parsed.scheme?.lowercase() != "https" || parsed.host.isNullOrBlank()) {
            call.reject("Only valid HTTPS URLs may be opened externally")
            return
        }
        runtime.runOnMainThread(
            onDestroyed = {
                runtime.rejectCallSafelyIgnoringDestroyed(call, "Plugin is destroyed", "openExternalUrl")
            },
        ) {
            try {
                val launchResult = externalUrlLauncherOverride?.invoke(rawUrl) ?: run {
                    val launchContext = runtime.resolveLaunchContext()
                    CustomTabsLauncher.openUrlDetailed(launchContext, rawUrl)
                }
                val payload = JSObject().apply {
                    put("launched", launchResult.launched)
                    put("mode", launchResult.mode.wireValue)
                    put("browserPackage", launchResult.browserPackage ?: JSObject.NULL)
                    put("errorCode", launchResult.errorCode ?: JSObject.NULL)
                    put("url", launchResult.url)
                }
                runtime.safeResolve(call, payload, "openExternalUrl")
            } catch (err: Exception) {
                runtime.safeReject(call, "Failed to open external URL", err, "openExternalUrl")
            }
        }
    }

    fun buildSystemHealthPayload(snapshot: AndroidSystemHealthSnapshot): JSObject = JSObject().apply {
        put("sdkInt", snapshot.sdkInt)
        put("ignoringBatteryOptimizations", snapshot.ignoringBatteryOptimizations)
        put("powerSaveMode", snapshot.powerSaveMode)
        put("backgroundRestricted", snapshot.backgroundRestricted)
        put("notificationsEnabled", snapshot.notificationsEnabled)
        put("notificationPermissionGranted", snapshot.notificationPermissionGranted)
        put("mediaChannelMuted", snapshot.mediaChannelMuted)
        put("mediaChannelId", snapshot.mediaChannelId)
        put("notificationsUsable", snapshot.notificationsUsable)
        put("hasBatteryRestriction", snapshot.hasBatteryRestriction)
    }

    fun getSystemHealthStatus(call: PluginCall) {
        try {
            val snapshot = systemHealthStatusOverride?.invoke()
                ?: AndroidSystemHealthEvaluator.forContext(
                    context = runtime.requireContext(),
                    sdkIntProvider = runtime.sdkIntProvider,
                    logger = AndroidNativeLogger("AndroidSystemHealthProbe"),
                ).evaluate(runtime.resolvePackageName())
            call.resolve(buildSystemHealthPayload(snapshot))
        } catch (err: Exception) {
            runtime.logError("getSystemHealthStatus", "Failed to query Android system health status", err)
            call.reject("Failed to query Android system health status", err)
        }
    }

    fun openAppSettings(call: PluginCall) {
        val target = call.getString("target")?.trim()?.lowercase() ?: "app"
        runtime.runOnMainThread(
            onDestroyed = {
                runtime.rejectCallSafelyIgnoringDestroyed(call, "Plugin is destroyed", "openAppSettings")
            },
        ) {
            val pkgName = try {
                runtime.resolvePackageName()
            } catch (err: Exception) {
                runtime.safeReject(call, "Failed to open Android system settings", err, "openAppSettings")
                return@runOnMainThread
            }
            val intent = when (target) {
                "notification_channel" -> if (isAtLeastSdk(Build.VERSION_CODES.O, runtime.sdkIntProvider)) {
                    settingsIntentFactory(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).apply {
                        putExtra(Settings.EXTRA_APP_PACKAGE, pkgName)
                        putExtra(Settings.EXTRA_CHANNEL_ID, MediaPlaybackService.CHANNEL_ID)
                    }
                } else {
                    settingsIntentFactory(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                        data = Uri.fromParts("package", pkgName, null)
                    }
                }
                "notifications" -> if (isAtLeastSdk(Build.VERSION_CODES.O, runtime.sdkIntProvider)) {
                    settingsIntentFactory(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                        putExtra(Settings.EXTRA_APP_PACKAGE, pkgName)
                    }
                } else {
                    settingsIntentFactory(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                        data = Uri.fromParts("package", pkgName, null)
                    }
                }
                "battery" -> settingsIntentFactory(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
                else -> settingsIntentFactory(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", pkgName, null)
                }
            }.apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            try {
                runtime.launchActivity(intent)
                runtime.safeResolve(call)
            } catch (primaryErr: Exception) {
                runtime.logWarn("openAppSettings", "Primary settings screen failed for target=$target; attempting fallback", primaryErr)
                // For notification_channel on API 26+, degrade to app notification settings first before app details.
                if (target == "notification_channel" && isAtLeastSdk(Build.VERSION_CODES.O, runtime.sdkIntProvider)) {
                    try {
                        val appNotificationFallback = settingsIntentFactory(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                            putExtra(Settings.EXTRA_APP_PACKAGE, pkgName)
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        runtime.launchActivity(appNotificationFallback)
                        runtime.safeResolve(call)
                        return@runOnMainThread
                    } catch (notifErr: Exception) {
                        runtime.logWarn("openAppSettings", "App notification settings fallback failed; trying app details", notifErr)
                    }
                }
                // Fallback to general app details if a vendor ROM removes battery or notification settings screens.
                try {
                    val fallback = settingsIntentFactory(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                        data = Uri.fromParts("package", pkgName, null)
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    runtime.launchActivity(fallback)
                    runtime.safeResolve(call)
                } catch (err: Exception) {
                    runtime.safeReject(call, "Failed to open Android system settings", err, "openAppSettings")
                }
            }
        }
    }

    fun shareText(call: PluginCall) {
        val text = call.getString("text")?.trim().orEmpty()
        val title = call.getString("title")?.trim().orEmpty()
        if (text.isEmpty()) {
            call.reject("Nothing to share")
            return
        }
        runtime.launchActivityOnMainThread(
            onDestroyed = {
                runtime.rejectCallSafelyIgnoringDestroyed(call, "Plugin is destroyed", "shareText")
            },
            onError = { err ->
                runtime.safeReject(call, "Failed to launch Android share sheet", err, "shareText")
            },
            onLaunched = {
                runtime.safeResolve(call)
            },
        ) {
            val sendIntent = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, text)
                if (title.isNotEmpty()) putExtra(Intent.EXTRA_SUBJECT, title)
            }
            (Intent.createChooser(sendIntent, title.ifEmpty { "Folia" }) ?: sendIntent).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
        }
    }

    fun readClipboardText(call: PluginCall) {
        runtime.runOnMainThread {
            try {
                val override = clipboardReadOverride
                val extracted = if (override != null) {
                    override.invoke()
                } else {
                    val ctx = runtime.requireContext()
                    val clipboard = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                    if (clipboard == null || !clipboard.hasPrimaryClip()) {
                        ""
                    } else {
                        val clip = clipboard.primaryClip
                        if (clip == null || clip.itemCount <= 0) {
                            ""
                        } else {
                            val item = clip.getItemAt(0)
                            try {
                                item?.coerceToText(ctx)?.toString() ?: ""
                            } catch (coerceErr: Exception) {
                                runtime.logWarn("readClipboardText", "ClipData.Item.coerceToText failed; falling back to item.text", coerceErr)
                                item?.text?.toString() ?: ""
                            }
                        }
                    }
                }
                call.resolve(JSObject().apply {
                    put("text", extracted)
                })
            } catch (err: Exception) {
                runtime.logError("readClipboardText", "Failed to read Android clipboard", err)
                call.reject("Failed to read Android clipboard", err)
            }
        }
    }

    fun writeClipboardText(call: PluginCall) {
        val text = call.getString("text") ?: ""
        val label = call.getString("label")?.trim().takeUnless { it.isNullOrEmpty() } ?: "Folia"
        val sensitive = call.getBoolean("sensitive", false) ?: false
        runtime.runOnMainThread {
            try {
                val override = clipboardWriteOverride
                if (override != null) {
                    override.invoke(label, text, sensitive)
                    call.resolve()
                    return@runOnMainThread
                }
                val customSetter = clipboardPrimaryClipSetter
                val clipboard = if (customSetter == null) {
                    runtime.requireContext().getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                } else {
                    null
                }
                if (customSetter == null && clipboard == null) {
                    call.reject("Android ClipboardManager is unavailable")
                    return@runOnMainThread
                }
                val clip = clipDataFactory(label, text)
                if (sensitive && isAtLeastSdk(Build.VERSION_CODES.TIRAMISU, runtime.sdkIntProvider)) {
                    clip.description.extras = sensitiveBundleFactory().apply {
                        putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
                    }
                }
                if (customSetter != null) {
                    customSetter(clip)
                } else {
                    clipboard!!.setPrimaryClip(clip)
                }
                call.resolve()
            } catch (err: Exception) {
                runtime.logError("writeClipboardText", "Failed to write Android clipboard", err)
                call.reject("Failed to write Android clipboard", err)
            }
        }
    }
}
