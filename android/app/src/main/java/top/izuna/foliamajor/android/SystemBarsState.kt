package top.izuna.foliamajor.android

import kotlin.math.roundToInt

/** Safe-area insets expressed in density-independent pixels (dp) for WebView CSS sync. */
data class SafeInsetsDp(
    val top: Int,
    val right: Int,
    val bottom: Int,
    val left: Int,
)

/** WindowInsets mask source selected for safe-area forwarding and CSS synchronization. */
enum class SafeAreaInsetSource {
    /** Full `systemBars() or displayCutout()` (including freeform `captionBar`). */
    SYSTEM_BARS_AND_CUTOUT,

    /** Physical `displayCutout()` only, used during effective fullscreen immersive mode. */
    DISPLAY_CUTOUT_ONLY,
}

/**
 * Snapshot of Android system bars visibility, immersive mode state, and effective safe-area insets.
 * Pure Kotlin model so JVM unit tests can verify deduplication and WebView sync scripts directly.
 */
data class SystemBarsState(
    val insets: SafeInsetsDp,
    val immersive: Boolean,
    val statusBarVisible: Boolean,
    val navigationBarVisible: Boolean,
    val isInMultiWindowMode: Boolean = false,
) {
    val top: Int get() = insets.top
    val right: Int get() = insets.right
    val bottom: Int get() = insets.bottom
    val left: Int get() = insets.left

    companion object {
        val DEFAULT = SystemBarsState(
            insets = SafeInsetsDp(0, 0, 0, 0),
            immersive = false,
            statusBarVisible = true,
            navigationBarVisible = true,
        )

        /**
         * Resolves whether immersive mode is actually effective for the current windowing mode.
         * In multi-window / split-screen / freeform mode, system bars and captionBar remain visible
         * and cannot be hidden, so effective immersive mode is always downgraded to `false`.
         */
        fun resolveEffectiveImmersive(
            immersiveRequested: Boolean,
            isInMultiWindowMode: Boolean,
        ): Boolean = immersiveRequested && !isInMultiWindowMode

        /**
         * Resolves which WindowInsets source should drive safe-area calculations.
         * Multi-window mode always retains `systemBars() or displayCutout()` (including `captionBar`).
         */
        fun resolveSafeAreaInsetSource(
            immersiveRequested: Boolean,
            isInMultiWindowMode: Boolean,
        ): SafeAreaInsetSource = if (resolveEffectiveImmersive(immersiveRequested, isInMultiWindowMode)) {
            SafeAreaInsetSource.DISPLAY_CUTOUT_ONLY
        } else {
            SafeAreaInsetSource.SYSTEM_BARS_AND_CUTOUT
        }

        /**
         * Resolves the remaining bottom safe-area inset in physical pixels after subtracting
         * the bottom IME height actually absorbed by `decorView` padding.
         * Floating keyboards / split-screen top windows (`imeVisible = true, imeBottomPx = 0`)
         * preserve the full bottom safe area, while partial overlaps deduct only the absorbed overlap.
         */
        fun resolveEffectiveBottomSafeInsetPx(
            bottomPx: Int,
            imeVisible: Boolean,
            imeBottomPx: Int,
        ): Int {
            val safeBottomPx = bottomPx.coerceAtLeast(0)
            val absorbedImeBottomPx = if (imeVisible) imeBottomPx.coerceAtLeast(0) else 0
            return (safeBottomPx - absorbedImeBottomPx).coerceAtLeast(0)
        }

        @Suppress("LongParameterList")
        fun fromPixels(
            topPx: Int,
            rightPx: Int,
            bottomPx: Int,
            leftPx: Int,
            density: Float,
            immersive: Boolean,
            statusBarVisible: Boolean,
            navigationBarVisible: Boolean,
            imeVisible: Boolean = false,
            isInMultiWindowMode: Boolean = false,
            imeBottomPx: Int = 0,
        ): SystemBarsState {
            val safeDensity = density.coerceAtLeast(1f)
            val effectiveBottomPx = resolveEffectiveBottomSafeInsetPx(
                bottomPx = bottomPx,
                imeVisible = imeVisible,
                imeBottomPx = imeBottomPx,
            )
            return SystemBarsState(
                insets = SafeInsetsDp(
                    top = (topPx.coerceAtLeast(0) / safeDensity).roundToInt(),
                    right = (rightPx.coerceAtLeast(0) / safeDensity).roundToInt(),
                    bottom = (effectiveBottomPx / safeDensity).roundToInt(),
                    left = (leftPx.coerceAtLeast(0) / safeDensity).roundToInt(),
                ),
                immersive = immersive,
                statusBarVisible = statusBarVisible,
                navigationBarVisible = navigationBarVisible,
                isInMultiWindowMode = isInMultiWindowMode,
            )
        }

        /**
         * Builds an idempotent JS snippet that only writes changed CSS custom properties
         * and dispatches `folia-android-insets-changed` when the snapshot actually differs,
         * avoiding spurious root style invalidation and full-page reflows.
         */
        fun buildWebSyncScript(state: SystemBarsState): String {
            val stateKey =
                "${state.top},${state.right},${state.bottom},${state.left}," +
                    "${state.immersive},${state.statusBarVisible},${state.navigationBarVisible}," +
                    "${state.isInMultiWindowMode}"
            return """
                (function(){
                    var r = document.documentElement;
                    if (!r) return;
                    var key = '$stateKey';
                    if (window.__foliaAndroidSystemBarsKey === key) return;
                    window.__foliaAndroidSystemBarsKey = key;
                    var props = [
                        ['--android-safe-top', '${state.top}px'],
                        ['--android-safe-right', '${state.right}px'],
                        ['--android-safe-bottom', '${state.bottom}px'],
                        ['--android-safe-left', '${state.left}px']
                    ];
                    for (var i = 0; i < props.length; i++) {
                        if (r.style.getPropertyValue(props[i][0]) !== props[i][1]) {
                            r.style.setProperty(props[i][0], props[i][1]);
                        }
                    }
                    var immersiveAttr = '${if (state.immersive) "true" else "false"}';
                    if (r.getAttribute('data-android-immersive') !== immersiveAttr) {
                        r.setAttribute('data-android-immersive', immersiveAttr);
                    }
                    var multiWindowAttr = '${if (state.isInMultiWindowMode) "true" else "false"}';
                    if (r.getAttribute('data-android-multi-window') !== multiWindowAttr) {
                        r.setAttribute('data-android-multi-window', multiWindowAttr);
                    }
                    window.dispatchEvent(new CustomEvent('folia-android-insets-changed', {
                        detail: {
                            top: ${state.top},
                            right: ${state.right},
                            bottom: ${state.bottom},
                            left: ${state.left},
                            immersive: ${state.immersive},
                            statusBarVisible: ${state.statusBarVisible},
                            navigationBarVisible: ${state.navigationBarVisible},
                            isInMultiWindowMode: ${state.isInMultiWindowMode}
                        }
                    }));
                })();
            """.trimIndent()
        }
    }
}

/**
 * Tracks the latest system bar & safe-area snapshot and suppresses duplicate dispatches
 * across repeated WindowInsets passes and Activity lifecycle callbacks.
 */
class SystemBarsStateTracker(initial: SystemBarsState = SystemBarsState.DEFAULT) {

    @Volatile
    private var current: SystemBarsState = initial

    @Volatile
    private var lightSystemBars: Boolean = false

    @Volatile
    private var explicitLightSystemBars: Boolean = false

    private var lastDispatched: SystemBarsState? = null

    fun snapshot(): SystemBarsState = current

    fun isLightSystemBars(): Boolean = lightSystemBars

    fun hasExplicitLightSystemBars(): Boolean = explicitLightSystemBars

    @Synchronized
    fun setExplicitLightSystemBars(light: Boolean) {
        lightSystemBars = light
        explicitLightSystemBars = true
    }

    @Synchronized
    fun setThemeDefaultLightSystemBars(light: Boolean): Boolean {
        if (explicitLightSystemBars) {
            return false
        }
        lightSystemBars = light
        return true
    }

    @Synchronized
    fun setLightSystemBars(light: Boolean) {
        lightSystemBars = light
    }

    @Synchronized
    fun update(next: SystemBarsState): Boolean {
        current = next
        if (lastDispatched == next) {
            return false
        }
        lastDispatched = next
        return true
    }

    @Synchronized
    fun markPageReloaded() {
        lastDispatched = null
        explicitLightSystemBars = false
    }

    @Synchronized
    fun consumePendingSync(): SystemBarsState? {
        val snap = current
        if (lastDispatched == snap) {
            return null
        }
        lastDispatched = snap
        return snap
    }
}
