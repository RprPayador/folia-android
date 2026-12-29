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
        override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}
        override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}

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
}
