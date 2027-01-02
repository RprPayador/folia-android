package top.izuna.foliamajor.android

// MainActivityThemeHostDelegate 的纯 JVM 单元测试：覆盖偏好读写异常、夜间模式 API 分支与失败日志、uiMode 回退与主题同步。
import android.content.SharedPreferences
import android.content.res.Configuration
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MainActivityThemeHostDelegateTest {

    private data class RecordedLog(
        val level: String,
        val tag: String,
        val message: String,
        val error: Throwable,
    )

    private class InMemorySharedPreferences(
        private val throwOnEdit: Boolean = false,
    ) : SharedPreferences {
        val values = LinkedHashMap<String, Any?>()

        override fun getAll(): MutableMap<String, *> = values.toMutableMap()
        override fun getString(key: String?, defValue: String?): String? = values[key] as? String ?: defValue
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? = defValues
        override fun getInt(key: String?, defValue: Int): Int = values[key] as? Int ?: defValue
        override fun getLong(key: String?, defValue: Long): Long = values[key] as? Long ?: defValue
        override fun getFloat(key: String?, defValue: Float): Float = values[key] as? Float ?: defValue
        override fun getBoolean(key: String?, defValue: Boolean): Boolean = values[key] as? Boolean ?: defValue
        override fun contains(key: String?): Boolean = values.containsKey(key)
        override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit
        override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit

        override fun edit(): SharedPreferences.Editor {
            if (throwOnEdit) throw IllegalStateException("disk full")
            return object : SharedPreferences.Editor {
                private val pending = LinkedHashMap<String, Any?>()
                override fun putString(key: String?, value: String?): SharedPreferences.Editor = apply {
                    if (key != null) pending[key] = value
                }
                override fun putStringSet(key: String?, values: MutableSet<String>?): SharedPreferences.Editor = this
                override fun putInt(key: String?, value: Int): SharedPreferences.Editor = this
                override fun putLong(key: String?, value: Long): SharedPreferences.Editor = this
                override fun putFloat(key: String?, value: Float): SharedPreferences.Editor = this
                override fun putBoolean(key: String?, value: Boolean): SharedPreferences.Editor = this
                override fun remove(key: String?): SharedPreferences.Editor = apply {
                    if (key != null) pending[key] = null
                }
                override fun clear(): SharedPreferences.Editor = this
                override fun commit(): Boolean {
                    apply()
                    return true
                }
                override fun apply() {
                    pending.forEach { (k, v) -> values[k] = v }
                }
            }
        }
    }

    @Test
    fun persistedThemeReadWriteAndNightModeFailuresLogWarnAndDegradeSafely() {
        val logs = mutableListOf<RecordedLog>()
        var appCompatCalls = 0
        var uiModeManagerCalls = 0

        val delegate = MainActivityThemeHostDelegate(
            sharedPreferencesProvider = { throw SecurityException("prefs locked") },
            activityUiModeProvider = { throw RuntimeException("no resources") },
            globalSystemUiModeProvider = { throw RuntimeException("no global resources") },
            applicationUiModeProvider = { throw RuntimeException("no app resources") },
            uiModeManagerProvider = { null },
            sdkIntProvider = { 33 },
            onLightSystemBarsChanged = {},
            onApplyWindowAppearance = {},
            onNotifyActiveLoginDialog = {},
            runOnUiThread = { it.run() },
            isHostDestroyedOrFinishing = { false },
            dispatchSystemThemeChanged = {},
            applyAppCompatNightModeOverride = {
                appCompatCalls += 1
                throw IllegalStateException("appcompat failed")
            },
            applyUiModeManagerNightModeOverride = {
                uiModeManagerCalls += 1
                throw IllegalStateException("uiModeManager failed")
            },
            logWarn = { tag, msg, err -> logs.add(RecordedLog("W", tag, msg, err)) },
            logDebug = { tag, msg, err -> logs.add(RecordedLog("D", tag, msg, err)) },
        )

        val initialSnapshot = delegate.initializeOnCreate()
        assertEquals(NativeThemeMode.SYSTEM, initialSnapshot.mode)
        assertEquals(1, appCompatCalls)
        assertEquals(1, uiModeManagerCalls)

        delegate.persistNativeThemeMode(NativeThemeMode.DARK)

        val warnLogs = logs.filter { it.level == "W" }
        assertTrue(warnLogs.any { it.message.contains("readPersistedNativeThemeMode") })
        assertTrue(warnLogs.any { it.message.contains("AppCompat night mode") })
        assertTrue(warnLogs.any { it.message.contains("UiModeManager night mode") })
        assertTrue(warnLogs.any { it.message.contains("persistNativeThemeMode") })

        val debugLogs = logs.filter { it.level == "D" }
        assertTrue(debugLogs.any { it.message.contains("activity uiMode") })
        assertTrue(debugLogs.any { it.message.contains("global system uiMode") })
        assertTrue(debugLogs.any { it.message.contains("application uiMode") })
    }

    @Test
    fun setNativeThemeModePersistsAppliesNightModeBySdkAndDispatchesSnapshot() {
        val prefs = InMemorySharedPreferences()
        val logs = mutableListOf<RecordedLog>()
        val lightBarUpdates = mutableListOf<Boolean>()
        val windowAppearanceUpdates = mutableListOf<Boolean>()
        val dispatchedSnapshots = mutableListOf<SystemThemeSnapshot>()
        val appCompatModes = mutableListOf<Int>()
        val uiModeManagerModes = mutableListOf<Int>()
        var loginDialogNotified = 0
        var fakeSdk = 30

        val delegate = MainActivityThemeHostDelegate(
            sharedPreferencesProvider = { prefs },
            activityUiModeProvider = { Configuration.UI_MODE_NIGHT_NO },
            globalSystemUiModeProvider = { Configuration.UI_MODE_NIGHT_NO },
            applicationUiModeProvider = { Configuration.UI_MODE_NIGHT_NO },
            uiModeManagerProvider = { null },
            sdkIntProvider = { fakeSdk },
            onLightSystemBarsChanged = { lightBarUpdates.add(it) },
            onApplyWindowAppearance = { windowAppearanceUpdates.add(it) },
            onNotifyActiveLoginDialog = { loginDialogNotified += 1 },
            runOnUiThread = { it.run() },
            isHostDestroyedOrFinishing = { false },
            dispatchSystemThemeChanged = { dispatchedSnapshots.add(it) },
            applyAppCompatNightModeOverride = { appCompatModes.add(it) },
            applyUiModeManagerNightModeOverride = { uiModeManagerModes.add(it) },
            logWarn = { tag, msg, err -> logs.add(RecordedLog("W", tag, msg, err)) },
            logDebug = { tag, msg, err -> logs.add(RecordedLog("D", tag, msg, err)) },
        )

        delegate.initializeOnCreate()
        assertEquals(1, appCompatModes.size)
        assertTrue("API 30 must not call UiModeManager.setApplicationNightMode", uiModeManagerModes.isEmpty())

        fakeSdk = 31
        val darkSnapshot = delegate.setNativeThemeMode("dark")
        assertEquals(NativeThemeMode.DARK, darkSnapshot.mode)
        assertFalse(darkSnapshot.effectiveIsDaylight)
        assertEquals("dark", prefs.values[MainActivityThemeHostDelegate.KEY_NATIVE_THEME_MODE])
        assertEquals(listOf(false), lightBarUpdates)
        assertEquals(listOf(false), windowAppearanceUpdates)
        assertEquals(1, loginDialogNotified)
        assertEquals(1, dispatchedSnapshots.size)
        assertEquals(1, uiModeManagerModes.size)
        assertTrue(logs.isEmpty())
    }

    @Test
    fun resolveNativeSurfaceColorIntLogsDebugAndFallsBackToPolicyColorOnResourceFailure() {
        val logs = mutableListOf<RecordedLog>()
        val delegate = MainActivityThemeHostDelegate(
            sharedPreferencesProvider = { InMemorySharedPreferences() },
            activityUiModeProvider = { Configuration.UI_MODE_NIGHT_NO },
            globalSystemUiModeProvider = { Configuration.UI_MODE_NIGHT_NO },
            applicationUiModeProvider = { Configuration.UI_MODE_NIGHT_NO },
            uiModeManagerProvider = { null },
            onLightSystemBarsChanged = {},
            onApplyWindowAppearance = {},
            onNotifyActiveLoginDialog = {},
            runOnUiThread = { it.run() },
            isHostDestroyedOrFinishing = { false },
            dispatchSystemThemeChanged = {},
            applyAppCompatNightModeOverride = {},
            logWarn = { tag, msg, err -> logs.add(RecordedLog("W", tag, msg, err)) },
            logDebug = { tag, msg, err -> logs.add(RecordedLog("D", tag, msg, err)) },
        )
        delegate.initializeOnCreate()

        val color = delegate.resolveNativeSurfaceColorInt(
            light = true,
            windowBackgroundColorProvider = { throw IllegalStateException("missing resource") },
        )
        assertEquals(EdgeToEdgeWindowPolicy.resolveSurfaceBackgroundColorInt(true), color)
        assertTrue(logs.any { it.level == "D" && it.message.contains("folia_window_background") })
    }

    @Test
    fun documentStartThemeScriptRegistersOnAttachReplacesOnThemeAndUiModeChangeAndDetachesCleanly() {
        val prefs = InMemorySharedPreferences()
        var currentSystemUiMode = Configuration.UI_MODE_NIGHT_NO
        val registeredScripts = mutableListOf<String>()
        val removedIndices = mutableListOf<Int>()
        val fallbackScripts = mutableListOf<String>()

        val delegate = MainActivityThemeHostDelegate(
            sharedPreferencesProvider = { prefs },
            activityUiModeProvider = { currentSystemUiMode },
            globalSystemUiModeProvider = { currentSystemUiMode },
            applicationUiModeProvider = { currentSystemUiMode },
            uiModeManagerProvider = { null },
            sdkIntProvider = { 34 },
            onLightSystemBarsChanged = {},
            onApplyWindowAppearance = {},
            onNotifyActiveLoginDialog = {},
            runOnUiThread = { it.run() },
            isHostDestroyedOrFinishing = { false },
            dispatchSystemThemeChanged = {},
            applyAppCompatNightModeOverride = {},
            applyUiModeManagerNightModeOverride = {},
        )

        delegate.initializeOnCreate()
        delegate.attachWebViewThemeSyncHost(
            WebViewThemeScriptSyncHost(
                isDocumentStartScriptSupported = { true },
                registerDocumentStartScript = { script ->
                    val index = registeredScripts.size
                    registeredScripts.add(script)
                    DocumentStartScriptRemover { removedIndices.add(index) }
                },
                evaluateScriptFallback = { fallbackScripts.add(it) },
            ),
        )

        // 冷启动 attach 立即注册当前浅色快照并补发首屏脚本。
        assertEquals(1, registeredScripts.size)
        assertTrue(registeredScripts[0].contains("window.__foliaSystemTheme="))
        assertTrue(registeredScripts[0].contains("\"mode\":\"system\""))
        assertTrue(registeredScripts[0].contains("\"effectiveIsDaylight\":true"))
        assertEquals(1, fallbackScripts.size)
        assertTrue(removedIndices.isEmpty())

        // 支持 DOCUMENT_START_SCRIPT 时，页面生命周期回调不应重复走 fallback 补发。
        delegate.pushSystemThemeFallbackIfNeeded()
        assertEquals(1, fallbackScripts.size)

        // 运行期切换主题模式 -> 移除旧 ScriptHandler 并注册最新快照。
        delegate.setNativeThemeMode("dark")
        assertEquals(listOf(0), removedIndices)
        assertEquals(2, registeredScripts.size)
        assertTrue(registeredScripts[1].contains("\"mode\":\"dark\""))
        assertTrue(registeredScripts[1].contains("\"effectiveIsDaylight\":false"))
        assertEquals(1, fallbackScripts.size)

        // 切回 SYSTEM 且系统 uiMode 切换为夜间 -> 再次移除旧句柄并重注册最新快照。
        currentSystemUiMode = Configuration.UI_MODE_NIGHT_YES
        delegate.setNativeThemeMode("system")
        assertEquals(listOf(0, 1), removedIndices)
        assertEquals(3, registeredScripts.size)
        assertTrue(registeredScripts[2].contains("\"mode\":\"system\""))
        assertTrue(registeredScripts[2].contains("\"systemIsDaylight\":false"))
        assertTrue(registeredScripts[2].contains("\"effectiveIsDaylight\":false"))

        // 后台恢复或配置变更触发系统 uiMode 切换（即使 applyWindowAppearance=false）-> 刷新句柄。
        currentSystemUiMode = Configuration.UI_MODE_NIGHT_NO
        delegate.syncSystemThemeWithCurrentOsUiMode(applyWindowAppearance = false)
        assertEquals(listOf(0, 1, 2), removedIndices)
        assertEquals(4, registeredScripts.size)
        assertTrue(registeredScripts[3].contains("\"systemIsDaylight\":true"))
        assertTrue(registeredScripts[3].contains("\"effectiveIsDaylight\":true"))

        // 销毁解绑时移除当前活跃句柄。
        delegate.detachWebViewThemeSyncHost()
        assertEquals(listOf(0, 1, 2, 3), removedIndices)
    }

    @Test
    fun legacyWebViewWithoutDocumentStartScriptFallsBackToLifecycleEvaluation() {
        val prefs = InMemorySharedPreferences()
        val fallbackScripts = mutableListOf<String>()
        var registerCalls = 0

        val delegate = MainActivityThemeHostDelegate(
            sharedPreferencesProvider = { prefs },
            activityUiModeProvider = { Configuration.UI_MODE_NIGHT_NO },
            globalSystemUiModeProvider = { Configuration.UI_MODE_NIGHT_NO },
            applicationUiModeProvider = { Configuration.UI_MODE_NIGHT_NO },
            uiModeManagerProvider = { null },
            sdkIntProvider = { 28 },
            onLightSystemBarsChanged = {},
            onApplyWindowAppearance = {},
            onNotifyActiveLoginDialog = {},
            runOnUiThread = { it.run() },
            isHostDestroyedOrFinishing = { false },
            dispatchSystemThemeChanged = {},
            applyAppCompatNightModeOverride = {},
            applyUiModeManagerNightModeOverride = {},
        )

        delegate.initializeOnCreate()
        delegate.attachWebViewThemeSyncHost(
            WebViewThemeScriptSyncHost(
                isDocumentStartScriptSupported = { false },
                registerDocumentStartScript = {
                    registerCalls += 1
                    DocumentStartScriptRemover {}
                },
                evaluateScriptFallback = { fallbackScripts.add(it) },
            ),
        )

        assertEquals(0, registerCalls)
        assertEquals(1, fallbackScripts.size)
        assertTrue(fallbackScripts[0].contains("\"effectiveIsDaylight\":true"))

        // 不支持 DOCUMENT_START_SCRIPT 时，生命周期回调补发当前快照。
        delegate.pushSystemThemeFallbackIfNeeded()
        assertEquals(2, fallbackScripts.size)
        assertTrue(fallbackScripts[1].contains("\"effectiveIsDaylight\":true"))
    }

    @Test
    fun explicitSystemBarPolaritySkipsOverwriteOnOsSyncAndManualThemeUntilReload() {
        val prefs = InMemorySharedPreferences()
        val systemBarsTracker = SystemBarsStateTracker()
        var currentSystemUiMode = Configuration.UI_MODE_NIGHT_YES
        val lightBarUpdates = mutableListOf<Boolean>()
        val windowAppearanceUpdates = mutableListOf<Boolean>()
        val dispatchedSnapshots = mutableListOf<SystemThemeSnapshot>()
        val registeredScripts = mutableListOf<String>()
        var surfaceBackgroundRefreshes = 0
        var loginDialogNotifications = 0

        val delegate = MainActivityThemeHostDelegate(
            sharedPreferencesProvider = { prefs },
            activityUiModeProvider = { currentSystemUiMode },
            globalSystemUiModeProvider = { currentSystemUiMode },
            applicationUiModeProvider = { currentSystemUiMode },
            uiModeManagerProvider = { null },
            sdkIntProvider = { 34 },
            onLightSystemBarsChanged = { light ->
                lightBarUpdates.add(light)
                systemBarsTracker.setThemeDefaultLightSystemBars(light)
            },
            onApplyWindowAppearance = { windowAppearanceUpdates.add(it) },
            onNotifyActiveLoginDialog = { loginDialogNotifications += 1 },
            runOnUiThread = { it.run() },
            isHostDestroyedOrFinishing = { false },
            dispatchSystemThemeChanged = { dispatchedSnapshots.add(it) },
            hasExplicitSystemBarPolarity = { systemBarsTracker.hasExplicitLightSystemBars() },
            onRefreshNativeSurfaceBackground = { surfaceBackgroundRefreshes += 1 },
            applyAppCompatNightModeOverride = {},
            applyUiModeManagerNightModeOverride = {},
        )
        delegate.initializeOnCreate()
        delegate.attachWebViewThemeSyncHost(
            WebViewThemeScriptSyncHost(
                isDocumentStartScriptSupported = { true },
                registerDocumentStartScript = { script ->
                    registeredScripts.add(script)
                    DocumentStartScriptRemover {}
                },
                evaluateScriptFallback = {},
            ),
        )

        // WebView 显式接管深色页面极性（light=false）后，系统切浅色仅刷新底色、脚本并派发事件。
        systemBarsTracker.setExplicitLightSystemBars(false)
        currentSystemUiMode = Configuration.UI_MODE_NIGHT_NO
        val osLightSnapshot = delegate.syncSystemThemeWithCurrentOsUiMode()
        assertTrue(osLightSnapshot.effectiveIsDaylight)
        assertFalse(systemBarsTracker.isLightSystemBars())
        assertTrue(lightBarUpdates.isEmpty() && windowAppearanceUpdates.isEmpty())
        assertEquals(1, surfaceBackgroundRefreshes)
        assertEquals(2, registeredScripts.size)
        assertTrue(registeredScripts.last().contains("\"effectiveIsDaylight\":true"))
        assertEquals(1, dispatchedSnapshots.size)

        // 切到手动浅色主题并再次切换系统深浅色：保持深色页面浅色图标极性不被覆写。
        val manualLightSnapshot = delegate.setNativeThemeMode("light")
        assertEquals(NativeThemeMode.LIGHT, manualLightSnapshot.mode)
        assertEquals(2, surfaceBackgroundRefreshes)
        assertEquals(1, loginDialogNotifications)
        currentSystemUiMode = Configuration.UI_MODE_NIGHT_YES
        delegate.handleUiModeConfigurationChange(currentSystemUiMode)
        assertFalse(systemBarsTracker.isLightSystemBars())
        assertTrue(lightBarUpdates.isEmpty() && windowAppearanceUpdates.isEmpty())
        assertEquals(3, surfaceBackgroundRefreshes)

        // 页面重载重置显式极性后，主题同步恢复默认极性更新。
        systemBarsTracker.markPageReloaded()
        currentSystemUiMode = Configuration.UI_MODE_NIGHT_NO
        delegate.setNativeThemeMode("system")
        assertTrue(systemBarsTracker.isLightSystemBars())
        assertEquals(listOf(true), lightBarUpdates)
        assertEquals(listOf(true), windowAppearanceUpdates)
        assertEquals(3, surfaceBackgroundRefreshes)
    }
}
