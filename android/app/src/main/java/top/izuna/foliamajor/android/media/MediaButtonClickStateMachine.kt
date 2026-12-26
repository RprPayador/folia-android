package top.izuna.foliamajor.android.media

/**
 * Deterministic multi-click state machine for single-button wired/Bluetooth headset controls
 * (`KEYCODE_HEADSETHOOK` and `KEYCODE_MEDIA_PLAY_PAUSE`):
 * - 1 click within window -> `"toggle"`
 * - 2 clicks within window -> `"next"`
 * - 3 clicks within window -> immediate `"previous"` (cancels pending timeout)
 */
internal class MediaButtonClickStateMachine(
    private val scheduler: WakeLockScheduler,
    private val nowElapsedMs: () -> Long,
    private val doubleTapTimeoutMsProvider: () -> Long = { DEFAULT_DOUBLE_TAP_TIMEOUT_MS },
    private val onAction: (String) -> Unit,
) {
    companion object {
        const val DEFAULT_DOUBLE_TAP_TIMEOUT_MS = 300L
    }

    private var tapCount: Int = 0
    private var lastTapAtElapsedMs: Long = Long.MIN_VALUE

    internal val pendingDispatchRunnable: Runnable = Runnable {
        flushPendingTaps()
    }

    val pendingTapCount: Int
        get() = tapCount

    fun onSingleButtonDown() {
        val now = nowElapsedMs()
        val timeoutMs = doubleTapTimeoutMsProvider().coerceAtLeast(1L)
        if (lastTapAtElapsedMs != Long.MIN_VALUE && (now - lastTapAtElapsedMs) > timeoutMs) {
            tapCount = 0
        }
        lastTapAtElapsedMs = now
        tapCount += 1
        scheduler.cancel(pendingDispatchRunnable)

        if (tapCount >= 3) {
            tapCount = 0
            lastTapAtElapsedMs = Long.MIN_VALUE
            onAction("previous")
            return
        }

        scheduler.schedule(timeoutMs, pendingDispatchRunnable)
    }

    fun cancel() {
        tapCount = 0
        lastTapAtElapsedMs = Long.MIN_VALUE
        scheduler.cancel(pendingDispatchRunnable)
    }

    private fun flushPendingTaps() {
        val count = tapCount
        tapCount = 0
        lastTapAtElapsedMs = Long.MIN_VALUE
        when (count) {
            1 -> onAction("toggle")
            2 -> onAction("next")
            else -> if (count >= 3) onAction("previous")
        }
    }
}
