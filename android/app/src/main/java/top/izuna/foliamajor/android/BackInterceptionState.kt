package top.izuna.foliamajor.android

// 管理 MainActivity 预测性返回拦截状态（去重同步与 WebView 重载复位）的纯 Kotlin 控制器。
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Pure-Kotlin state controller governing whether `MainActivity`'s `OnBackPressedCallback`
 * should intercept system back gestures.
 *
 * Defaults to `false` so Android 13–16 can run the native predictive back-to-home animation
 * whenever the web app is at the root home view with no dismissible overlays or sub-views.
 */
internal class BackInterceptionStateController(
    initialEnabled: Boolean = false,
) {
    private val enabledState = AtomicBoolean(initialEnabled)

    val isEnabled: Boolean
        get() = enabledState.get()

    /**
     * Updates the desired interception state.
     * Returns `true` if the state changed and callers should sync `OnBackPressedCallback.isEnabled`,
     * or `false` if [enabled] matches the current state.
     */
    fun setEnabled(enabled: Boolean): Boolean = enabledState.getAndSet(enabled) != enabled

    /**
     * Resets interception to `false` when the WebView starts reloading a page so stale state
     * from a previous document never leaves root-level predictive back blocked.
     * Returns `true` if the state transitioned from `true` to `false`.
     */
    fun resetForPageReload(): Boolean = enabledState.getAndSet(false)
}
