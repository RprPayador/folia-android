package top.izuna.foliamajor.android.media

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.AudioPlaybackConfiguration
import android.os.Build
import android.os.Handler
import androidx.annotation.RequiresApi
import top.izuna.foliamajor.android.DEFAULT_SDK_INT_PROVIDER
import top.izuna.foliamajor.android.SdkIntProvider
import top.izuna.foliamajor.android.isAtLeastSdk
import java.util.concurrent.Executor
import java.util.concurrent.atomic.AtomicBoolean

enum class AudioInterruptionKind(val wireValue: String) {
    NONE("none"),
    CALL("call"),
    EXTERNAL_PLAYBACK("external_playback"),
    BECOMING_NOISY("becoming_noisy"),
}

enum class AudioInterruptionPhase(val wireValue: String) {
    IDLE("idle"),
    BEGAN("began"),
    ENDED("ended"),
    NOISY("noisy"),
}

data class AudioInterruptionEvent(
    val seq: Long = 0L,
    val active: Boolean = false,
    val phase: AudioInterruptionPhase = AudioInterruptionPhase.IDLE,
    val kind: AudioInterruptionKind = AudioInterruptionKind.NONE,
    val audioMode: Int = AudioManager.MODE_NORMAL,
    val timestampMs: Long = 0L,
)

/**
 * Pure policy for passive audio interruption classification.
 * Never requests or abandons native Android AudioFocus; WebView owns AudioFocus.
 */
object AudioInterruptionPolicy {
    // Raw Android AudioManager mode constants so pure JVM unit tests work across SDK levels.
    private const val MODE_RINGTONE_VALUE = 1
    private const val MODE_IN_CALL_VALUE = 2
    private const val MODE_IN_COMMUNICATION_VALUE = 3
    private const val MODE_CALL_SCREENING_VALUE = 4
    private const val MODE_CALL_REDIRECT_VALUE = 5
    private const val MODE_COMMUNICATION_REDIRECT_VALUE = 6

    // Raw AudioAttributes.USAGE_* constants for pure JVM testability.
    // Deliberately excludes USAGE_MEDIA (1) so WebView's own <audio> playback never self-triggers.
    private const val USAGE_VOICE_COMMUNICATION_VALUE = 2
    private const val USAGE_VOICE_COMMUNICATION_SIGNALLING_VALUE = 3
    private const val USAGE_ALARM_VALUE = 4
    private const val USAGE_NOTIFICATION_RINGTONE_VALUE = 6
    private const val USAGE_ASSISTANCE_NAVIGATION_GUIDANCE_VALUE = 12
    private const val USAGE_ASSISTANT_VALUE = 16

    fun isInterruptionAudioMode(mode: Int): Boolean = when (mode) {
        MODE_RINGTONE_VALUE,
        MODE_IN_CALL_VALUE,
        MODE_IN_COMMUNICATION_VALUE,
        MODE_CALL_SCREENING_VALUE,
        MODE_CALL_REDIRECT_VALUE,
        MODE_COMMUNICATION_REDIRECT_VALUE,
        -> true
        else -> false
    }

    fun isExternalInterruptionUsage(usage: Int): Boolean = when (usage) {
        USAGE_VOICE_COMMUNICATION_VALUE,
        USAGE_VOICE_COMMUNICATION_SIGNALLING_VALUE,
        USAGE_ALARM_VALUE,
        USAGE_NOTIFICATION_RINGTONE_VALUE,
        USAGE_ASSISTANCE_NAVIGATION_GUIDANCE_VALUE,
        USAGE_ASSISTANT_VALUE,
        -> true
        else -> false
    }

    fun resolveLockReleaseGraceMs(
        pausedByExternalInterruption: Boolean,
        defaultGraceMs: Long,
        transientInterruptionGraceMs: Long,
    ): Long = if (pausedByExternalInterruption) transientInterruptionGraceMs else defaultGraceMs
}

/**
 * Pure-JVM stateful tracker that deduplicates passive audio interruption transitions.
 */
class AudioInterruptionTracker(
    private val clock: () -> Long = { System.currentTimeMillis() },
) {
    private var seq: Long = 0L
    private var audioMode: Int = AudioManager.MODE_NORMAL
    private var callModeActive: Boolean = false
    private var externalPlaybackActive: Boolean = false
    private var lastEvent: AudioInterruptionEvent = AudioInterruptionEvent()

    @Synchronized
    fun currentEvent(): AudioInterruptionEvent = lastEvent

    @Synchronized
    fun isExternalInterruptionActive(): Boolean = callModeActive || externalPlaybackActive

    @Synchronized
    fun onAudioModeChanged(mode: Int): AudioInterruptionEvent? {
        val prevActive = isExternalInterruptionActive()
        val prevKind = resolveActiveKind()
        audioMode = mode
        callModeActive = AudioInterruptionPolicy.isInterruptionAudioMode(mode)
        return buildTransitionEvent(prevActive, prevKind)
    }

    @Synchronized
    fun onExternalPlaybackUsagesChanged(activeUsages: Collection<Int>): AudioInterruptionEvent? {
        val prevActive = isExternalInterruptionActive()
        val prevKind = resolveActiveKind()
        externalPlaybackActive = activeUsages.any { AudioInterruptionPolicy.isExternalInterruptionUsage(it) }
        return buildTransitionEvent(prevActive, prevKind)
    }

    @Synchronized
    fun onBecomingNoisy(): AudioInterruptionEvent {
        seq += 1L
        val event = AudioInterruptionEvent(
            seq = seq,
            active = isExternalInterruptionActive(),
            phase = AudioInterruptionPhase.NOISY,
            kind = AudioInterruptionKind.BECOMING_NOISY,
            audioMode = audioMode,
            timestampMs = clock(),
        )
        lastEvent = event
        return event
    }

    private fun resolveActiveKind(): AudioInterruptionKind = when {
        callModeActive -> AudioInterruptionKind.CALL
        externalPlaybackActive -> AudioInterruptionKind.EXTERNAL_PLAYBACK
        else -> AudioInterruptionKind.NONE
    }

    private fun buildTransitionEvent(
        prevActive: Boolean,
        prevKind: AudioInterruptionKind,
    ): AudioInterruptionEvent? {
        val nextActive = isExternalInterruptionActive()
        val nextKind = resolveActiveKind()
        if (nextActive == prevActive && nextKind == prevKind) {
            return null
        }
        seq += 1L
        val event = AudioInterruptionEvent(
            seq = seq,
            active = nextActive,
            phase = if (nextActive) AudioInterruptionPhase.BEGAN else AudioInterruptionPhase.ENDED,
            kind = if (nextActive) nextKind else prevKind,
            audioMode = audioMode,
            timestampMs = clock(),
        )
        lastEvent = event
        return event
    }
}

/**
 * Passive Android AudioManager observer for phone/VoIP mode changes and external
 * non-media playback (alarms, ringtones, navigation, voice calls).
 *
 * Strictly read-only: never invokes requestAudioFocus or abandonAudioFocus.
 */
open class AudioInterruptionObserver(
    context: Context?,
    private val mainHandler: Handler?,
    private val sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
    private val onEvent: (AudioInterruptionEvent) -> Unit,
) {
    private val audioManager: AudioManager? =
        context?.applicationContext?.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    private val tracker = AudioInterruptionTracker()
    private val started = AtomicBoolean(false)

    private var modeChangedListener: Any? = null
    private var playbackCallback: Any? = null

    internal open fun hasAudioManager(): Boolean = audioManager != null

    fun start() {
        if (!started.compareAndSet(false, true)) return
        if (!hasAudioManager()) return

        // Initial passive snapshot (also serves as API < 31 baseline).
        pollAudioMode()

        if (isAtLeastSdk(Build.VERSION_CODES.S, sdkIntProvider)) {
            registerModeChangedListenerApi31()
        }
        if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) {
            registerPlaybackCallbackApi26()
        }
    }

    fun stop() {
        if (!started.compareAndSet(true, false)) return
        if (!hasAudioManager()) return

        if (isAtLeastSdk(Build.VERSION_CODES.S, sdkIntProvider)) {
            unregisterModeChangedListenerApi31()
        }
        if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) {
            unregisterPlaybackCallbackApi26()
        }
    }

    internal open fun readCurrentAudioMode(): Int {
        val am = audioManager ?: return AudioManager.MODE_NORMAL
        return try {
            am.mode
        } catch (_: Exception) {
            AudioManager.MODE_NORMAL
        }
    }

    fun pollAudioMode() {
        if (!hasAudioManager()) return
        val mode = readCurrentAudioMode()
        tracker.onAudioModeChanged(mode)?.let(onEvent)
    }

    fun recordBecomingNoisy(): AudioInterruptionEvent {
        val event = tracker.onBecomingNoisy()
        onEvent(event)
        return event
    }

    fun currentEvent(): AudioInterruptionEvent = tracker.currentEvent()

    fun isExternalInterruptionActive(): Boolean = tracker.isExternalInterruptionActive()

    @RequiresApi(Build.VERSION_CODES.S)
    internal open fun registerModeChangedListenerApi31() {
        val am = audioManager ?: return
        val handler = mainHandler ?: return
        val listener = AudioManager.OnModeChangedListener { mode ->
            tracker.onAudioModeChanged(mode)?.let(onEvent)
        }
        val executor = Executor { command -> handler.post(command) }
        try {
            am.addOnModeChangedListener(executor, listener)
            modeChangedListener = listener
        } catch (_: Exception) {
            modeChangedListener = null
        }
    }

    @RequiresApi(Build.VERSION_CODES.S)
    internal open fun unregisterModeChangedListenerApi31() {
        val am = audioManager ?: return
        val listener = modeChangedListener as? AudioManager.OnModeChangedListener ?: return
        modeChangedListener = null
        try {
            am.removeOnModeChangedListener(listener)
        } catch (_: Exception) {
            // Ignore cleanup errors on shutdown.
        }
    }

    @RequiresApi(Build.VERSION_CODES.O)
    internal open fun registerPlaybackCallbackApi26() {
        val am = audioManager ?: return
        val callback = object : AudioManager.AudioPlaybackCallback() {
            override fun onPlaybackConfigChanged(configs: MutableList<AudioPlaybackConfiguration>?) {
                val usages = configs.orEmpty().map { cfg ->
                    cfg.audioAttributes?.usage ?: AudioAttributes.USAGE_UNKNOWN
                }
                tracker.onExternalPlaybackUsagesChanged(usages)?.let(onEvent)
            }
        }
        try {
            am.registerAudioPlaybackCallback(callback, mainHandler)
            playbackCallback = callback
        } catch (_: Exception) {
            playbackCallback = null
        }
    }

    @RequiresApi(Build.VERSION_CODES.O)
    internal open fun unregisterPlaybackCallbackApi26() {
        val am = audioManager ?: return
        val callback = playbackCallback as? AudioManager.AudioPlaybackCallback ?: return
        playbackCallback = null
        try {
            am.unregisterAudioPlaybackCallback(callback)
        } catch (_: Exception) {
            // Ignore cleanup errors on shutdown.
        }
    }
}
