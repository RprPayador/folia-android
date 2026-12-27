package top.izuna.foliamajor.android

// 全面屏窗口策略与浅深色原生表面底色映射的纯 Kotlin 辅助类，供 MainActivity 与登录弹窗复用及 JVM 单测验证。

/**
 * Pure-Kotlin policy helper for Android edge-to-edge window configuration and
 * light/dark native surface background synchronization.
 */
internal object EdgeToEdgeWindowPolicy {
    /** API 28 (`Build.VERSION_CODES.P`) introduced `LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES`. */
    const val API_DISPLAY_CUTOUT_SHORT_EDGES = 28

    /** API 29 (`Build.VERSION_CODES.Q`) introduced `Window.isNavigationBarContrastEnforced`. */
    const val API_NAVIGATION_BAR_CONTRAST_ENFORCED = 29

    /** API 30 (`Build.VERSION_CODES.R`) introduced `LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS`. */
    const val API_DISPLAY_CUTOUT_ALWAYS = 30

    /** API 35 (`Build.VERSION_CODES.VANILLA_ICE_CREAM`) enforces transparent system bars by default. */
    const val API_EDGE_TO_EDGE_ENFORCED = 35

    /** Matches `WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES`. */
    const val DISPLAY_CUTOUT_MODE_SHORT_EDGES = 1

    /** Matches `WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS`. */
    const val DISPLAY_CUTOUT_MODE_ALWAYS = 3

    const val DARK_SURFACE_COLOR_HEX = "#09090b"
    const val LIGHT_SURFACE_COLOR_HEX = "#fafaf9"

    const val DARK_SURFACE_COLOR_INT: Int = 0xFF09090B.toInt()
    const val LIGHT_SURFACE_COLOR_INT: Int = 0xFFFAFAF9.toInt()

    /**
     * Resolves the edge-to-edge display cutout mode by Android API level:
     * - API < 28: `null` (display cutout API unavailable)
     * - API 28–29: `LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES` (1)
     * - API 30+: `LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS` (3)
     */
    fun resolveDisplayCutoutMode(sdkInt: Int): Int? = when {
        sdkInt >= API_DISPLAY_CUTOUT_ALWAYS -> DISPLAY_CUTOUT_MODE_ALWAYS
        sdkInt >= API_DISPLAY_CUTOUT_SHORT_EDGES -> DISPLAY_CUTOUT_MODE_SHORT_EDGES
        else -> null
    }

    /**
     * Returns `true` on API 29+ where `window.isNavigationBarContrastEnforced` should be disabled
     * so 3-button navigation bars do not render a translucent system scrim over custom backgrounds.
     */
    fun shouldDisableNavigationBarContrastEnforcement(sdkInt: Int): Boolean =
        sdkInt >= API_NAVIGATION_BAR_CONTRAST_ENFORCED

    /**
     * Returns `true` below API 35 where explicit transparent status/navigation bar colors are still needed.
     */
    fun shouldSetLegacyTransparentSystemBarColors(sdkInt: Int): Boolean =
        sdkInt < API_EDGE_TO_EDGE_ENFORCED

    /** Resolves the native window/WebView backing surface hex color for light or dark system bars. */
    fun resolveSurfaceBackgroundColorHex(lightSystemBars: Boolean): String =
        if (lightSystemBars) LIGHT_SURFACE_COLOR_HEX else DARK_SURFACE_COLOR_HEX

    /** Resolves the native window/WebView backing surface ARGB color integer for light or dark system bars. */
    fun resolveSurfaceBackgroundColorInt(lightSystemBars: Boolean): Int =
        if (lightSystemBars) LIGHT_SURFACE_COLOR_INT else DARK_SURFACE_COLOR_INT
}
