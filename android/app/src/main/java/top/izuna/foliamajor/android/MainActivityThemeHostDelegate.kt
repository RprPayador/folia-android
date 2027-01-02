package top.izuna.foliamajor.android

// MainActivity 的系统主题持久化、uiMode 解析、夜间模式应用与主题同步宿主委托。
import android.app.UiModeManager
import android.content.Context
import android.content.SharedPreferences
import android.content.res.Resources
import android.os.Build
import android.util.Log
import android.webkit.WebView
import androidx.appcompat.app.AppCompatDelegate
import androidx.core.content.edit

internal fun interface DocumentStartScriptRemover {
    fun remove()
}

internal class WebViewThemeScriptSyncHost(
    val isDocumentStartScriptSupported: () -> Boolean,
    val registerDocumentStartScript: (script: String) -> DocumentStartScriptRemover?,
    val evaluateScriptFallback: (script: String) -> Unit,
)

internal class MainActivityThemeHostDelegate(
    private val sharedPreferencesProvider: () -> SharedPreferences,
    private val activityUiModeProvider: () -> Int?,
    private val globalSystemUiModeProvider: () -> Int?,
    private val applicationUiModeProvider: () -> Int?,
    private val uiModeManagerProvider: () -> UiModeManager?,
    private val sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
    private val onLightSystemBarsChanged: (Boolean) -> Unit,
    private val onApplyWindowAppearance: (Boolean) -> Unit,
    private val onNotifyActiveLoginDialog: () -> Unit,
    private val runOnUiThread: (Runnable) -> Unit,
    private val isHostDestroyedOrFinishing: () -> Boolean,
    private val dispatchSystemThemeChanged: (SystemThemeSnapshot) -> Unit,
    private val hasExplicitSystemBarPolarity: () -> Boolean = { false },
    private val onRefreshNativeSurfaceBackground: () -> Unit = {},
    private val applyAppCompatNightModeOverride: ((Int) -> Unit)? = null,
    private val applyUiModeManagerNightModeOverride: ((Int) -> Unit)? = null,
    private val logWarn: (tag: String, message: String, error: Throwable) -> Unit = { tag, msg, err ->
        Log.w(tag, msg, err)
    },
    private val logDebug: (tag: String, message: String, error: Throwable) -> Unit = { tag, msg, err ->
        Log.d(tag, msg, err)
    },
) {
    companion object {
        internal const val TAG = "FoliaThemeHost"
        internal const val PREFS_NATIVE_THEME = "folia_native_theme"
        internal const val KEY_NATIVE_THEME_MODE = "mode"

        fun createForHost(
            activity: MainActivity,
            sdkIntProvider: SdkIntProvider,
            webViewProvider: () -> WebView?,
            onLightSystemBarsChanged: (Boolean) -> Unit,
            onApplyWindowAppearance: (Boolean) -> Unit,
            onNotifyActiveLoginDialog: () -> Unit,
            hasExplicitSystemBarPolarity: () -> Boolean = { false },
        ): MainActivityThemeHostDelegate = MainActivityThemeHostDelegate(
            sharedPreferencesProvider = {
                activity.getSharedPreferences(PREFS_NATIVE_THEME, Context.MODE_PRIVATE)
            },
            activityUiModeProvider = { activity.resources?.configuration?.uiMode },
            globalSystemUiModeProvider = {
                activity.globalSystemUiModeProvider?.invoke() ?: Resources.getSystem()?.configuration?.uiMode
            },
            applicationUiModeProvider = { activity.applicationContext?.resources?.configuration?.uiMode },
            uiModeManagerProvider = { activity.getSystemService(UiModeManager::class.java) },
            sdkIntProvider = sdkIntProvider,
            onLightSystemBarsChanged = onLightSystemBarsChanged,
            onApplyWindowAppearance = onApplyWindowAppearance,
            onNotifyActiveLoginDialog = onNotifyActiveLoginDialog,
            runOnUiThread = { task -> activity.runOnUiThread(task) },
            isHostDestroyedOrFinishing = { activity.isFinishing || activity.isDestroyed },
            dispatchSystemThemeChanged = { snapshot ->
                val plugin = FoliaAndroidPlugin.activeInstance
                if (plugin != null) {
                    plugin.emitSystemThemeChanged(snapshot)
                } else {
                    val webView = webViewProvider()
                    if (webView != null) {
                        val js = SystemThemeStateTracker.buildWebSyncScript(snapshot)
                        webView.post { webView.evaluateJavascript(js, null) }
                    }
                }
            },
            hasExplicitSystemBarPolarity = hasExplicitSystemBarPolarity,
            onRefreshNativeSurfaceBackground = { activity.applyNativeSurfaceBackground() },
        )
    }

    private var systemThemeTracker = SystemThemeStateTracker()
    private var webViewThemeScriptSyncHost: WebViewThemeScriptSyncHost? = null
    private var activeDocumentStartScriptRemover: DocumentStartScriptRemover? = null

    fun snapshot(): SystemThemeSnapshot = systemThemeTracker.snapshot()

    /**
     * 绑定 WebView 的 `document-start` 主题脚本宿主并在冷启动 `configureWebView` 阶段立即注册当前主题快照；
     * 同时补发一次首屏脚本以覆盖文档开始加载的窗口期。
     */
    fun attachWebViewThemeSyncHost(host: WebViewThemeScriptSyncHost) {
        webViewThemeScriptSyncHost = host
        refreshDocumentStartThemeScriptImmediate(
            snapshot = systemThemeTracker.snapshot(),
            pushFallbackImmediately = true,
        )
    }

    /** 在 Activity 销毁时移除已注册的 `document-start` 脚本句柄并清空宿主引用。 */
    fun detachWebViewThemeSyncHost() {
        removeActiveDocumentStartScript()
        webViewThemeScriptSyncHost = null
    }

    /** 对不支持 `DOCUMENT_START_SCRIPT`（或注册失败）的旧版 WebView，在页面生命周期节点补发当前主题快照脚本。 */
    fun pushSystemThemeFallbackIfNeeded() {
        val host = webViewThemeScriptSyncHost ?: return
        if (activeDocumentStartScriptRemover != null) return
        val script = SystemThemeStateTracker.buildWebSyncScript(systemThemeTracker.snapshot())
        runCatching {
            host.evaluateScriptFallback(script)
        }.onFailure { err ->
            logDebug(TAG, "[pushSystemThemeFallbackIfNeeded] Failed to evaluate fallback system theme script", err)
        }
    }

    private fun removeActiveDocumentStartScript() {
        val existing = activeDocumentStartScriptRemover ?: return
        activeDocumentStartScriptRemover = null
        runCatching {
            existing.remove()
        }.onFailure { err ->
            logDebug(TAG, "[removeActiveDocumentStartScript] Failed to remove previous document-start theme script", err)
        }
    }

    private fun refreshDocumentStartThemeScriptImmediate(
        snapshot: SystemThemeSnapshot,
        pushFallbackImmediately: Boolean = false,
    ) {
        val host = webViewThemeScriptSyncHost ?: return
        removeActiveDocumentStartScript()
        val script = SystemThemeStateTracker.buildWebSyncScript(snapshot)
        val supported = runCatching {
            host.isDocumentStartScriptSupported()
        }.onFailure { err ->
            logDebug(TAG, "[refreshDocumentStartThemeScript] Failed to query DOCUMENT_START_SCRIPT support", err)
        }.getOrDefault(false)
        if (supported) {
            activeDocumentStartScriptRemover = runCatching {
                host.registerDocumentStartScript(script)
            }.onFailure { err ->
                logDebug(TAG, "[refreshDocumentStartThemeScript] Failed to register document-start theme script", err)
            }.getOrNull()
        }
        if (pushFallbackImmediately || activeDocumentStartScriptRemover == null) {
            runCatching {
                host.evaluateScriptFallback(script)
            }.onFailure { err ->
                logDebug(TAG, "[refreshDocumentStartThemeScript] Failed to evaluate fallback system theme script", err)
            }
        }
    }

    fun initializeOnCreate(): SystemThemeSnapshot {
        val initialThemeMode = readPersistedNativeThemeMode()
        val initialSystemUiMode = readSystemUiMode(readActivityUiModeOrUndefined("onCreate"))
        systemThemeTracker = SystemThemeStateTracker(
            initialMode = initialThemeMode,
            initialUiMode = initialSystemUiMode,
        )
        applyApplicationNightMode(initialThemeMode)
        return systemThemeTracker.snapshot()
    }

    internal fun readPersistedNativeThemeMode(): NativeThemeMode {
        return try {
            val prefs = sharedPreferencesProvider()
            NativeThemeMode.fromWireValue(prefs.getString(KEY_NATIVE_THEME_MODE, null))
        } catch (e: Exception) {
            logWarn(
                TAG,
                "[readPersistedNativeThemeMode] Failed to read persisted theme mode; falling back to system",
                e,
            )
            NativeThemeMode.SYSTEM
        }
    }

    internal fun persistNativeThemeMode(mode: NativeThemeMode) {
        try {
            sharedPreferencesProvider().edit {
                putString(KEY_NATIVE_THEME_MODE, mode.wireValue)
            }
        } catch (e: Exception) {
            logWarn(
                TAG,
                "[persistNativeThemeMode] Failed to persist native theme mode=${mode.wireValue}",
                e,
            )
        }
    }

    internal fun readActivityUiModeOrUndefined(operation: String = "syncSystemTheme"): Int =
        runCatching { activityUiModeProvider() }
            .onFailure { e ->
                logDebug(
                    TAG,
                    "[$operation] Failed to read activity uiMode; falling back to UI_MODE_NIGHT_UNDEFINED",
                    e,
                )
            }
            .getOrNull()
            ?: SystemThemeStateTracker.UI_MODE_NIGHT_UNDEFINED

    fun readResolvedSystemUiMode(fallbackUiMode: Int): ResolvedSystemUiMode {
        val globalUiMode = runCatching {
            globalSystemUiModeProvider()
        }.onFailure { e ->
            logDebug(
                TAG,
                "[readResolvedSystemUiMode] Failed to read global system uiMode; falling back to app/activity",
                e,
            )
        }.getOrNull()
        val appUiMode = runCatching {
            applicationUiModeProvider()
        }.onFailure { e ->
            logDebug(
                TAG,
                "[readResolvedSystemUiMode] Failed to read application uiMode; falling back to activity",
                e,
            )
        }.getOrNull()
        return SystemThemeStateTracker.resolvePreferredSystemUiMode(
            globalSystemUiMode = globalUiMode,
            applicationUiMode = appUiMode,
            fallbackUiMode = fallbackUiMode,
        )
    }

    private fun readSystemUiMode(fallbackUiMode: Int): Int =
        readResolvedSystemUiMode(fallbackUiMode).uiMode

    internal fun applyApplicationNightMode(mode: NativeThemeMode) {
        val appCompatMode = SystemThemeStateTracker.resolveAppCompatNightMode(mode)
        runCatching {
            val customApplier = applyAppCompatNightModeOverride
            if (customApplier != null) {
                customApplier(appCompatMode)
            } else {
                AppCompatDelegate.setDefaultNightMode(appCompatMode)
            }
        }.onFailure { e ->
            logWarn(
                TAG,
                "[applyApplicationNightMode] Failed to apply AppCompat night mode=${mode.wireValue}",
                e,
            )
        }
        if (isAtLeastSdk(Build.VERSION_CODES.S, sdkIntProvider)) {
            val uiModeManagerNightMode = SystemThemeStateTracker.resolveUiModeManagerNightMode(mode)
            runCatching {
                val customUiModeApplier = applyUiModeManagerNightModeOverride
                if (customUiModeApplier != null) {
                    customUiModeApplier(uiModeManagerNightMode)
                } else {
                    uiModeManagerProvider()?.setApplicationNightMode(uiModeManagerNightMode)
                }
            }.onFailure { e ->
                logWarn(
                    TAG,
                    "[applyApplicationNightMode] Failed to apply UiModeManager night mode=${mode.wireValue}",
                    e,
                )
            }
        }
    }

    fun syncSystemThemeWithCurrentOsUiMode(
        fallbackUiMode: Int = readActivityUiModeOrUndefined("syncSystemThemeWithCurrentOsUiMode"),
        applyWindowAppearance: Boolean = true,
    ): SystemThemeSnapshot {
        val resolved = readResolvedSystemUiMode(fallbackUiMode)
        val isAppNightModeOverridden = !resolved.fromGlobalSystemResources &&
            isAtLeastSdk(Build.VERSION_CODES.S, sdkIntProvider) &&
            systemThemeTracker.snapshot().mode != NativeThemeMode.SYSTEM
        val next = systemThemeTracker.updateSystemUiMode(
            uiMode = resolved.uiMode,
            isAppNightModeOverridden = isAppNightModeOverridden,
        ) ?: return systemThemeTracker.snapshot()
        if (!hasExplicitSystemBarPolarity()) {
            onLightSystemBarsChanged(next.effectiveIsDaylight)
        }
        runOnUiThread(
            Runnable {
                if (!isHostDestroyedOrFinishing()) {
                    if (applyWindowAppearance) {
                        if (hasExplicitSystemBarPolarity()) {
                            onRefreshNativeSurfaceBackground()
                        } else {
                            onApplyWindowAppearance(next.effectiveIsDaylight)
                        }
                    }
                    refreshDocumentStartThemeScriptImmediate(systemThemeTracker.snapshot())
                }
            },
        )
        dispatchSystemThemeChanged(next)
        return next
    }

    fun getSystemThemeSnapshot(): SystemThemeSnapshot =
        syncSystemThemeWithCurrentOsUiMode()

    fun setNativeThemeMode(rawMode: String?): SystemThemeSnapshot {
        val mode = NativeThemeMode.fromWireValue(rawMode)
        persistNativeThemeMode(mode)
        val refreshedSystemUiMode = if (mode == NativeThemeMode.SYSTEM) {
            val resolved = readResolvedSystemUiMode(
                readActivityUiModeOrUndefined("setNativeThemeMode"),
            )
            val isAppNightModeOverridden = isAtLeastSdk(Build.VERSION_CODES.S, sdkIntProvider) &&
                systemThemeTracker.snapshot().mode != NativeThemeMode.SYSTEM
            if (resolved.fromGlobalSystemResources || !isAppNightModeOverridden) {
                resolved.uiMode
            } else {
                null
            }
        } else {
            null
        }
        val changed = systemThemeTracker.setThemeMode(
            mode = mode,
            refreshedSystemUiMode = refreshedSystemUiMode,
        )
        val snapshot = changed ?: systemThemeTracker.snapshot()
        if (!hasExplicitSystemBarPolarity()) {
            onLightSystemBarsChanged(snapshot.effectiveIsDaylight)
        }
        runOnUiThread(
            Runnable {
                if (hasExplicitSystemBarPolarity()) {
                    onRefreshNativeSurfaceBackground()
                } else {
                    onApplyWindowAppearance(snapshot.effectiveIsDaylight)
                }
                applyApplicationNightMode(mode)
                onNotifyActiveLoginDialog()
                if (changed != null && !isHostDestroyedOrFinishing()) {
                    refreshDocumentStartThemeScriptImmediate(systemThemeTracker.snapshot())
                }
            },
        )
        if (changed != null) {
            dispatchSystemThemeChanged(changed)
        }
        return snapshot
    }

    fun handleUiModeConfigurationChange(uiMode: Int) {
        syncSystemThemeWithCurrentOsUiMode(fallbackUiMode = uiMode)
    }

    fun resolveNativeSurfaceColorInt(
        light: Boolean = snapshot().effectiveIsDaylight,
        windowBackgroundColorProvider: () -> Int?,
    ): Int {
        if (snapshot().mode == NativeThemeMode.SYSTEM) {
            val activityConfigMatchesPolarity = runCatching {
                val uiMode = activityUiModeProvider() ?: return@runCatching false
                SystemThemeStateTracker.resolveSystemIsDaylight(
                    uiMode = uiMode,
                    defaultDaylight = light,
                ) == light
            }.onFailure { e ->
                logDebug(
                    TAG,
                    "[resolveNativeSurfaceColorInt] Failed to inspect activity uiMode; falling back to policy surface color",
                    e,
                )
            }.getOrDefault(false)
            if (activityConfigMatchesPolarity) {
                val resourceColor = runCatching {
                    windowBackgroundColorProvider()
                }.onFailure { e ->
                    logDebug(
                        TAG,
                        "[resolveNativeSurfaceColorInt] Failed to resolve folia_window_background color resource; falling back to policy surface color",
                        e,
                    )
                }.getOrNull()
                if (resourceColor != null && resourceColor != 0) {
                    return resourceColor
                }
            }
        }
        return EdgeToEdgeWindowPolicy.resolveSurfaceBackgroundColorInt(light)
    }
}
