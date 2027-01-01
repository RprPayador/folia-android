package top.izuna.foliamajor.android

// 纯 Kotlin 系统深浅色主题解析与去重跟踪器：解析 Configuration.uiMode 掩码、三态主题映射与 WebView 事件脚本构建。
import androidx.appcompat.app.AppCompatDelegate
import org.json.JSONObject
import java.util.Locale

internal enum class NativeThemeMode(val wireValue: String) {
    LIGHT("light"),
    DARK("dark"),
    SYSTEM("system");

    companion object {
        fun fromWireValue(raw: String?): NativeThemeMode {
            return when (raw?.trim()?.lowercase(Locale.US)) {
                "light" -> LIGHT
                "dark" -> DARK
                else -> SYSTEM
            }
        }
    }
}

internal data class ResolvedSystemUiMode(
    val uiMode: Int,
    val fromGlobalSystemResources: Boolean,
)

internal data class SystemThemeSnapshot(
    val mode: NativeThemeMode,
    val systemIsDaylight: Boolean,
    val effectiveIsDaylight: Boolean,
    val surfaceColorHex: String,
    val surfaceColorInt: Int,
    val seq: Long = 0L,
) {
    fun toJsonObject(): JSONObject = JSONObject().apply {
        put("mode", mode.wireValue)
        put("systemIsDaylight", systemIsDaylight)
        put("effectiveIsDaylight", effectiveIsDaylight)
        put("surfaceColorHex", surfaceColorHex)
        put("seq", seq)
    }
}

/**
 * Pure-Kotlin resolver and deduplicating state tracker for Android `Configuration.uiMode`
 * and user-selected native theme preference (`light` / `dark` / `system`).
 */
internal class SystemThemeStateTracker(
    initialMode: NativeThemeMode = NativeThemeMode.SYSTEM,
    initialUiMode: Int = UI_MODE_NIGHT_UNDEFINED,
) {
    companion object {
        /** Matches `android.content.res.Configuration.UI_MODE_NIGHT_MASK`. */
        const val UI_MODE_NIGHT_MASK = 0x30

        /** Matches `android.content.res.Configuration.UI_MODE_NIGHT_UNDEFINED`. */
        const val UI_MODE_NIGHT_UNDEFINED = 0x00

        /** Matches `android.content.res.Configuration.UI_MODE_NIGHT_NO`. */
        const val UI_MODE_NIGHT_NO = 0x10

        /** Matches `android.content.res.Configuration.UI_MODE_NIGHT_YES`. */
        const val UI_MODE_NIGHT_YES = 0x20

        /** Matches `android.app.UiModeManager.MODE_NIGHT_AUTO`. */
        const val UI_MODE_MANAGER_NIGHT_AUTO = 0

        /** Matches `android.app.UiModeManager.MODE_NIGHT_NO`. */
        const val UI_MODE_MANAGER_NIGHT_NO = 1

        /** Matches `android.app.UiModeManager.MODE_NIGHT_YES`. */
        const val UI_MODE_MANAGER_NIGHT_YES = 2

        const val WEB_EVENT_NAME = "folia-android-system-theme-changed"
        const val WEB_STATE_GLOBAL = "__foliaSystemTheme"

        /**
         * Resolves the preferred OS `Configuration.uiMode`, prioritizing global system resources
         * (`Resources.getSystem()`) which are unaffected by app-level `UiModeManager.setApplicationNightMode(...)`
         * overrides on Android 12+ (API 31+). Falls back to `applicationUiMode` and then `fallbackUiMode`
         * only when the global night mask is `UI_MODE_NIGHT_UNDEFINED`.
         */
        fun resolvePreferredSystemUiMode(
            globalSystemUiMode: Int?,
            applicationUiMode: Int?,
            fallbackUiMode: Int,
        ): ResolvedSystemUiMode {
            if (globalSystemUiMode != null && (globalSystemUiMode and UI_MODE_NIGHT_MASK) != UI_MODE_NIGHT_UNDEFINED) {
                return ResolvedSystemUiMode(
                    uiMode = globalSystemUiMode,
                    fromGlobalSystemResources = true,
                )
            }
            if (applicationUiMode != null && (applicationUiMode and UI_MODE_NIGHT_MASK) != UI_MODE_NIGHT_UNDEFINED) {
                return ResolvedSystemUiMode(
                    uiMode = applicationUiMode,
                    fromGlobalSystemResources = false,
                )
            }
            return ResolvedSystemUiMode(
                uiMode = fallbackUiMode,
                fromGlobalSystemResources = false,
            )
        }

        /**
         * Resolves whether the Android system `Configuration.uiMode` represents daylight (light) mode.
         * Returns `true` for `UI_MODE_NIGHT_NO`, `false` for `UI_MODE_NIGHT_YES`, and [defaultDaylight]
         * when `UI_MODE_NIGHT_UNDEFINED`.
         */
        fun resolveSystemIsDaylight(uiMode: Int, defaultDaylight: Boolean = false): Boolean {
            return when (uiMode and UI_MODE_NIGHT_MASK) {
                UI_MODE_NIGHT_NO -> true
                UI_MODE_NIGHT_YES -> false
                else -> defaultDaylight
            }
        }

        fun resolveEffectiveIsDaylight(mode: NativeThemeMode, systemIsDaylight: Boolean): Boolean {
            return when (mode) {
                NativeThemeMode.LIGHT -> true
                NativeThemeMode.DARK -> false
                NativeThemeMode.SYSTEM -> systemIsDaylight
            }
        }

        /** 将用户主题模式映射为 `AppCompatDelegate.setDefaultNightMode(...)` 所需常量。 */
        fun resolveAppCompatNightMode(mode: NativeThemeMode): Int {
            return when (mode) {
                NativeThemeMode.LIGHT -> AppCompatDelegate.MODE_NIGHT_NO
                NativeThemeMode.DARK -> AppCompatDelegate.MODE_NIGHT_YES
                NativeThemeMode.SYSTEM -> AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM
            }
        }

        /** 将用户主题模式映射为 API 31+ `UiModeManager.setApplicationNightMode(...)` 所需常量。 */
        fun resolveUiModeManagerNightMode(mode: NativeThemeMode): Int {
            return when (mode) {
                NativeThemeMode.LIGHT -> UI_MODE_MANAGER_NIGHT_NO
                NativeThemeMode.DARK -> UI_MODE_MANAGER_NIGHT_YES
                NativeThemeMode.SYSTEM -> UI_MODE_MANAGER_NIGHT_AUTO
            }
        }

        /** 根据当前有效深浅色极性解析原生 AppCompat `AlertDialog` 主题资源标识。 */
        fun resolveAlertDialogThemeResId(effectiveIsDaylight: Boolean): Int {
            return if (effectiveIsDaylight) {
                androidx.appcompat.R.style.Theme_AppCompat_Light_Dialog_Alert
            } else {
                androidx.appcompat.R.style.Theme_AppCompat_Dialog_Alert
            }
        }

        fun buildSnapshot(
            mode: NativeThemeMode,
            systemIsDaylight: Boolean,
            seq: Long = 0L,
        ): SystemThemeSnapshot {
            val effective = resolveEffectiveIsDaylight(mode, systemIsDaylight)
            return SystemThemeSnapshot(
                mode = mode,
                systemIsDaylight = systemIsDaylight,
                effectiveIsDaylight = effective,
                surfaceColorHex = EdgeToEdgeWindowPolicy.resolveSurfaceBackgroundColorHex(effective),
                surfaceColorInt = EdgeToEdgeWindowPolicy.resolveSurfaceBackgroundColorInt(effective),
                seq = seq,
            )
        }

        fun buildWebSyncScript(snapshot: SystemThemeSnapshot): String {
            val detail = snapshot.toJsonObject().toString()
            return "(function(){var d=$detail;window.$WEB_STATE_GLOBAL=d;window.dispatchEvent(new CustomEvent('$WEB_EVENT_NAME',{detail:d}));})();"
        }

        /**
         * 判定 Activity `onCreate` 初始系统栏图标极性（true = 浅色背景深色图标）。
         *
         * 冷启动直接使用当前主题快照的 `effectiveIsDaylight`；从 `savedInstanceState` 重建时，
         * 若旧状态缺失主题指纹、主题模式已变化，或处于 `SYSTEM` 模式且系统深浅色极性已变化，
         * 则优先采用最新 `initialThemeSnapshot.effectiveIsDaylight`，仅在模式与系统极性均未变时
         * 保留前端曾显式请求的 `savedLightSystemBarsRequested`。
         */
        fun resolveInitialLightSystemBars(
            isRestoredFromSavedState: Boolean,
            initialThemeSnapshot: SystemThemeSnapshot,
            savedLightSystemBarsRequested: Boolean,
            savedThemeModeWireValue: String?,
            savedSystemIsDaylight: Boolean?,
        ): Boolean {
            if (!isRestoredFromSavedState) {
                return initialThemeSnapshot.effectiveIsDaylight
            }
            val savedMode = savedThemeModeWireValue
                ?.takeIf { it.isNotBlank() }
                ?.let { NativeThemeMode.fromWireValue(it) }
                ?: return initialThemeSnapshot.effectiveIsDaylight
            if (savedSystemIsDaylight == null) {
                return initialThemeSnapshot.effectiveIsDaylight
            }
            val modeUnchanged = savedMode == initialThemeSnapshot.mode
            val systemPolarityUnchanged = savedSystemIsDaylight == initialThemeSnapshot.systemIsDaylight
            return if (modeUnchanged && (initialThemeSnapshot.mode != NativeThemeMode.SYSTEM || systemPolarityUnchanged)) {
                savedLightSystemBarsRequested
            } else {
                initialThemeSnapshot.effectiveIsDaylight
            }
        }
    }

    private var currentMode: NativeThemeMode = initialMode
    private var currentSystemIsDaylight: Boolean = resolveSystemIsDaylight(initialUiMode)
    private var seqCounter: Long = 0L
    private var currentSnapshot: SystemThemeSnapshot = buildSnapshot(
        mode = currentMode,
        systemIsDaylight = currentSystemIsDaylight,
        seq = seqCounter,
    )

    @Synchronized
    fun snapshot(): SystemThemeSnapshot = currentSnapshot

    /**
     * Updates the tracked system `uiMode`. Returns the new [SystemThemeSnapshot] if the resolved
     * system light/dark polarity changed, or `null` when unchanged (preventing duplicate dispatches).
     *
     * When [isAppNightModeOverridden] is `true` and [currentMode] is a manual override (`LIGHT` / `DARK`),
     * ignores the incoming `uiMode` so app-level night mode overrides do not pollute `systemIsDaylight`.
     */
    @Synchronized
    fun updateSystemUiMode(
        uiMode: Int,
        isAppNightModeOverridden: Boolean = false,
    ): SystemThemeSnapshot? {
        if (isAppNightModeOverridden && currentMode != NativeThemeMode.SYSTEM) {
            return null
        }
        val nextSystemDaylight = resolveSystemIsDaylight(uiMode, defaultDaylight = currentSystemIsDaylight)
        if (nextSystemDaylight == currentSystemIsDaylight) {
            return null
        }
        currentSystemIsDaylight = nextSystemDaylight
        seqCounter += 1L
        currentSnapshot = buildSnapshot(
            mode = currentMode,
            systemIsDaylight = currentSystemIsDaylight,
            seq = seqCounter,
        )
        return currentSnapshot
    }

    /**
     * Updates the user-selected native theme mode (`light` / `dark` / `system`), optionally
     * refreshing `currentSystemIsDaylight` from [refreshedSystemUiMode] in the same transition.
     * Returns the new [SystemThemeSnapshot] if the mode or tracked system polarity changed, or `null` if unchanged.
     */
    @Synchronized
    fun setThemeMode(
        mode: NativeThemeMode,
        refreshedSystemUiMode: Int? = null,
    ): SystemThemeSnapshot? {
        val nextSystemDaylight = if (refreshedSystemUiMode != null) {
            resolveSystemIsDaylight(refreshedSystemUiMode, defaultDaylight = currentSystemIsDaylight)
        } else {
            currentSystemIsDaylight
        }
        if (mode == currentMode && nextSystemDaylight == currentSystemIsDaylight) {
            return null
        }
        currentMode = mode
        currentSystemIsDaylight = nextSystemDaylight
        seqCounter += 1L
        currentSnapshot = buildSnapshot(
            mode = currentMode,
            systemIsDaylight = currentSystemIsDaylight,
            seq = seqCounter,
        )
        return currentSnapshot
    }
}
