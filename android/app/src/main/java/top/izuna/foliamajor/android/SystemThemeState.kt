package top.izuna.foliamajor.android

// 纯 Kotlin 系统深浅色主题解析与去重跟踪器：解析 Configuration.uiMode 掩码、三态主题映射与 WebView 事件脚本构建。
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

        const val WEB_EVENT_NAME = "folia-android-system-theme-changed"
        const val WEB_STATE_GLOBAL = "__foliaSystemTheme"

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
     */
    @Synchronized
    fun updateSystemUiMode(uiMode: Int): SystemThemeSnapshot? {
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
     * Updates the user-selected native theme mode (`light` / `dark` / `system`).
     * Returns the new [SystemThemeSnapshot] if the mode or effective polarity changed, or `null` if unchanged.
     */
    @Synchronized
    fun setThemeMode(mode: NativeThemeMode): SystemThemeSnapshot? {
        if (mode == currentMode) {
            return null
        }
        currentMode = mode
        seqCounter += 1L
        currentSnapshot = buildSnapshot(
            mode = currentMode,
            systemIsDaylight = currentSystemIsDaylight,
            seq = seqCounter,
        )
        return currentSnapshot
    }
}
