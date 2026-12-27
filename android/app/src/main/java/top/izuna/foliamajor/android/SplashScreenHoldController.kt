package top.izuna.foliamajor.android

// 控制 AndroidX 启动屏首帧保持条件与安全超时兜底的纯 Kotlin 状态机，防止 WebView 异常导致启动屏永久卡死。

import android.os.SystemClock
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Pure-Kotlin splash screen hold condition controller for AndroidX `installSplashScreen()`.
 * Keeps the native splash screen visible until WebView's first frame is ready or [maxHoldMs]
 * elapses, guaranteeing the splash screen can never hang indefinitely.
 */
internal class SplashScreenHoldController(
    private val maxHoldMs: Long = DEFAULT_MAX_HOLD_MS,
    private val clockMs: () -> Long = { SystemClock.uptimeMillis() },
) {
    companion object {
        internal const val DEFAULT_MAX_HOLD_MS = 2_500L
    }

    private val startedAtMs = AtomicLong(clockMs())
    private val webViewReady = AtomicBoolean(false)

    val isWebViewReady: Boolean
        get() = webViewReady.get()

    fun markStarted(nowMs: Long = clockMs()) {
        startedAtMs.set(nowMs)
    }

    fun markWebViewReady() {
        webViewReady.set(true)
    }

    fun shouldKeepOnScreen(nowMs: Long = clockMs()): Boolean {
        if (webViewReady.get()) {
            return false
        }
        val limit = maxHoldMs.coerceAtLeast(0L)
        if (limit == 0L) {
            return false
        }
        val elapsed = nowMs - startedAtMs.get()
        if (elapsed < 0L) {
            return false
        }
        return elapsed < limit
    }
}
