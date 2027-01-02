package top.izuna.foliamajor.android.media

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.AudioPlaybackConfiguration
import android.os.Build
import android.os.Handler
import androidx.annotation.RequiresApi
import top.izuna.foliamajor.android.DEFAULT_SDK_INT_PROVIDER
import top.izuna.foliamajor.android.FoliaNativeLogger
import top.izuna.foliamajor.android.SdkIntProvider
import top.izuna.foliamajor.android.isAtLeastSdk
import java.util.concurrent.Executor
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Process-level monotonic sequence allocator for audio interruption events so
 * MediaPlaybackService restarts never reset event sequence numbers back to 0.
 */
object AudioInterruptionSequence {
    private val seq = AtomicLong(0L)

    fun nextSeq(): Long = seq.incrementAndGet()
}

enum class AudioInterruptionKind(val wireValue: String) {
    NONE("none"),
    CALL("call"),
    EXTERNAL_PLAYBACK("external_playback"),
    BECOMING_NOISY("becoming_noisy"),
    EXTERNAL_MEDIA_CONFLICT("external_media_conflict"),
}

enum class AudioInterruptionPhase(val wireValue: String) {
    IDLE("idle"),
    BEGAN("began"),
    ENDED("ended"),
    NOISY("noisy"),
    CONFLICT("conflict"),
}

data class AudioInterruptionEvent(
    val seq: Long = 0L,
    val active: Boolean = false,
    val phase: AudioInterruptionPhase = AudioInterruptionPhase.IDLE,
    val kind: AudioInterruptionKind = AudioInterruptionKind.NONE,
    val audioMode: Int = AudioManager.MODE_NORMAL,
    val timestampMs: Long = 0L,
    val serviceGeneration: Long = 0L,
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
    // Deliberately excludes USAGE_MEDIA (1) from transient interruptions so WebView's own <audio>
    // playback never self-triggers transient auto-resume.
    private const val USAGE_MEDIA_VALUE = 1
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

    const val DEFAULT_APP_MEDIA_STREAM_QUOTA = 1
    const val DUAL_DECK_APP_MEDIA_STREAM_QUOTA = 2

    fun isMediaUsage(usage: Int): Boolean = usage == USAGE_MEDIA_VALUE

    /**
     * Passive heuristic for detecting a third-party media player competing for audio focus.
     * Streams within this app's active deck quota (1 normally, 2 during dual-deck transitions/blends)
     * belong to WebView itself and must never self-trigger. During pause-drain or start-sync
     * transition grace windows, transient `!isAppPlaybackActive` audio tracks within quota are
     * suppressed so Chromium AudioTrack drain/start latency does not false-trigger.
     *
     * Outside active playback and grace windows, requires an explicit active USAGE_MEDIA
     * configuration (`activeMediaConfigCount >= 1`) rather than process-unattributed
     * `AudioManager.isMusicActive` alone.
     */
    fun isExternalMediaConflict(
        activeMediaConfigCount: Int,
        isAppPlaybackActive: Boolean,
        @Suppress("UNUSED_PARAMETER")
        isMusicActive: Boolean = false,
        expectedAppMediaStreamCount: Int = DEFAULT_APP_MEDIA_STREAM_QUOTA,
        inTransitionGrace: Boolean = false,
    ): Boolean {
        val allowedStreams = expectedAppMediaStreamCount.coerceAtLeast(DEFAULT_APP_MEDIA_STREAM_QUOTA)
        if (isAppPlaybackActive) {
            return activeMediaConfigCount > allowedStreams
        }
        if (inTransitionGrace) {
            return activeMediaConfigCount > allowedStreams
        }
        return activeMediaConfigCount >= 1
    }

    // Raw AudioDeviceInfo.TYPE_* constants for pure JVM testability across SDK levels.
    private const val DEVICE_TYPE_WIRED_HEADSET = 3
    private const val DEVICE_TYPE_WIRED_HEADPHONES = 4
    private const val DEVICE_TYPE_BLUETOOTH_SCO = 7
    private const val DEVICE_TYPE_BLUETOOTH_A2DP = 8
    private const val DEVICE_TYPE_USB_DEVICE = 11
    private const val DEVICE_TYPE_USB_HEADSET = 22
    private const val DEVICE_TYPE_HEARING_AID = 23
    private const val DEVICE_TYPE_BLE_HEADSET = 26
    private const val DEVICE_TYPE_BLE_SPEAKER = 27

    fun isRemovableExternalOutputDeviceType(deviceType: Int): Boolean = when (deviceType) {
        DEVICE_TYPE_WIRED_HEADSET,
        DEVICE_TYPE_WIRED_HEADPHONES,
        DEVICE_TYPE_BLUETOOTH_SCO,
        DEVICE_TYPE_BLUETOOTH_A2DP,
        DEVICE_TYPE_USB_DEVICE,
        DEVICE_TYPE_USB_HEADSET,
        DEVICE_TYPE_HEARING_AID,
        DEVICE_TYPE_BLE_HEADSET,
        DEVICE_TYPE_BLE_SPEAKER,
        -> true
        else -> false
    }

    fun shouldTriggerBecomingNoisyOnOutputDevicesRemoved(
        removedOutputDeviceTypes: Collection<Int>,
        remainingOutputDeviceTypes: Collection<Int>,
    ): Boolean =
        removedOutputDeviceTypes.any(::isRemovableExternalOutputDeviceType) &&
            remainingOutputDeviceTypes.none(::isRemovableExternalOutputDeviceType)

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
    private val nextSeq: () -> Long = AudioInterruptionSequence::nextSeq,
    private val serviceGeneration: Long = 0L,
) {
    private var audioMode: Int = AudioManager.MODE_NORMAL
    private var callModeActive: Boolean = false
    private var externalPlaybackActive: Boolean = false
    private var externalMediaConflictActive: Boolean = false
    private var persistentStateEvent: AudioInterruptionEvent =
        AudioInterruptionEvent(serviceGeneration = serviceGeneration)

    @Synchronized
    fun currentEvent(): AudioInterruptionEvent = persistentStateEvent

    @Synchronized
    fun isExternalInterruptionActive(): Boolean = callModeActive || externalPlaybackActive

    @Synchronized
    fun resetExternalMediaConflict() {
        externalMediaConflictActive = false
    }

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

    /**
     * Passively detects third-party USAGE_MEDIA focus competition. Emits a one-shot CONFLICT
     * event on rising edge only and never emits ENDED so stopping a third-party player cannot
     * trigger automatic playback resumption in this app.
     * One-shot CONFLICT pulses never overwrite `persistentStateEvent`.
     */
    @Synchronized
    fun onMediaPlaybackConfigsChanged(
        activeUsages: Collection<Int>,
        isAppPlaybackActive: Boolean,
        isMusicActive: Boolean = false,
        expectedAppMediaStreamCount: Int = AudioInterruptionPolicy.DEFAULT_APP_MEDIA_STREAM_QUOTA,
        inTransitionGrace: Boolean = false,
    ): AudioInterruptionEvent? {
        val activeMediaCount = activeUsages.count { AudioInterruptionPolicy.isMediaUsage(it) }
        val nextConflict = AudioInterruptionPolicy.isExternalMediaConflict(
            activeMediaConfigCount = activeMediaCount,
            isAppPlaybackActive = isAppPlaybackActive,
            isMusicActive = isMusicActive,
            expectedAppMediaStreamCount = expectedAppMediaStreamCount,
            inTransitionGrace = inTransitionGrace,
        )
        val prevConflict = externalMediaConflictActive
        externalMediaConflictActive = nextConflict
        if (!nextConflict || prevConflict) {
            return null
        }
        return AudioInterruptionEvent(
            seq = nextSeq(),
            active = isExternalInterruptionActive(),
            phase = AudioInterruptionPhase.CONFLICT,
            kind = AudioInterruptionKind.EXTERNAL_MEDIA_CONFLICT,
            audioMode = audioMode,
            timestampMs = clock(),
            serviceGeneration = serviceGeneration,
        )
    }

    @Synchronized
    fun onBecomingNoisy(): AudioInterruptionEvent {
        return AudioInterruptionEvent(
            seq = nextSeq(),
            active = isExternalInterruptionActive(),
            phase = AudioInterruptionPhase.NOISY,
            kind = AudioInterruptionKind.BECOMING_NOISY,
            audioMode = audioMode,
            timestampMs = clock(),
            serviceGeneration = serviceGeneration,
        )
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
        val event = AudioInterruptionEvent(
            seq = nextSeq(),
            active = nextActive,
            phase = if (nextActive) AudioInterruptionPhase.BEGAN else AudioInterruptionPhase.ENDED,
            kind = if (nextActive) nextKind else prevKind,
            audioMode = audioMode,
            timestampMs = clock(),
            serviceGeneration = serviceGeneration,
        )
        persistentStateEvent = event
        return event
    }
}

/**
 * Passive Android AudioManager observer for phone/VoIP mode changes and external
 * non-media playback (alarms, ringtones, navigation, voice calls).
 *
 * Strictly read-only: never invokes requestAudioFocus or abandonAudioFocus.
 */
@Suppress("LongParameterList")
open class AudioInterruptionObserver(
    context: Context?,
    private val mainHandler: Handler?,
    private val sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
    serviceGeneration: Long = 0L,
    private val isAppPlaybackActive: () -> Boolean = { false },
    private val expectedAppMediaStreamCount: () -> Int = { AudioInterruptionPolicy.DEFAULT_APP_MEDIA_STREAM_QUOTA },
    private val clock: () -> Long = { System.currentTimeMillis() },
    private val legacyModePollIntervalMs: Long = LEGACY_AUDIO_MODE_POLL_INTERVAL_MS,
    private val conflictConfirmDebounceMs: Long = CONFLICT_CONFIRM_DEBOUNCE_MS,
    private val logger: FoliaNativeLogger = FoliaNativeLogger.NOOP,
    private val onEvent: (AudioInterruptionEvent) -> Unit,
) {
    companion object {
        const val LEGACY_AUDIO_MODE_POLL_INTERVAL_MS = 1_000L
        const val CONFLICT_CONFIRM_DEBOUNCE_MS = 600L
        const val PAUSE_DRAIN_CONFLICT_GRACE_MS = 2_000L
        const val START_SYNC_CONFLICT_GRACE_MS = 2_500L
        const val BECOMING_NOISY_DEDUPE_WINDOW_MS = 500L
    }

    private val audioManager: AudioManager? =
        context?.applicationContext?.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    private val tracker = AudioInterruptionTracker(clock = clock, serviceGeneration = serviceGeneration)
    private val started = AtomicBoolean(false)

    private var modeChangedListener: Any? = null
    private var playbackCallback: Any? = null
    private var audioDeviceCallback: Any? = null
    private val noisyDedupeLock = Any()
    private var lastBecomingNoisyAtMs: Long = Long.MIN_VALUE
    private var lastBecomingNoisyEvent: AudioInterruptionEvent? = null
    private var legacyModePollingScheduled: Boolean = false
    @Volatile
    private var conflictGraceUntilMs: Long = 0L
    @Volatile
    private var lastObservedUsages: List<Int> = emptyList()
    private var conflictConfirmScheduled: Boolean = false
    private var pauseGraceRecheckScheduled: Boolean = false

    private val legacyModePollRunnable: Runnable = object : Runnable {
        override fun run() {
            legacyModePollingScheduled = false
            if (!shouldRunLegacyModePolling()) return
            pollAudioMode()
            syncLegacyModePolling()
        }
    }

    private val conflictConfirmRunnable: Runnable = Runnable {
        conflictConfirmScheduled = false
        evaluateMediaConflict(lastObservedUsages, fromConfirmTimer = true)
    }

    private val pauseGraceRecheckRunnable: Runnable = Runnable {
        pauseGraceRecheckScheduled = false
        if (isAppPlaybackActive()) return@Runnable
        val remainingGraceMs = conflictGraceUntilMs - clock()
        if (remainingGraceMs > 0L) {
            schedulePauseGraceRecheck(remainingGraceMs)
            return@Runnable
        }
        val currentUsages = readCurrentPlaybackUsages()
        lastObservedUsages = currentUsages
        evaluateMediaConflict(currentUsages, fromConfirmTimer = false)
    }

    internal open fun hasAudioManager(): Boolean = audioManager != null

    internal open fun postDelayedOnMain(task: Runnable, delayMs: Long): Boolean {
        val handler = mainHandler ?: return false
        return handler.postDelayed(task, delayMs)
    }

    internal open fun removeMainCallback(task: Runnable) {
        mainHandler?.removeCallbacks(task)
    }

    @Suppress("TooGenericExceptionCaught")
    internal open fun isMusicActive(): Boolean {
        val am = audioManager ?: return false
        return try {
            am.isMusicActive
        } catch (err: Exception) {
            logger.warn("isMusicActive", "Failed to query AudioManager.isMusicActive", err)
            false
        }
    }

    internal fun shouldRunLegacyModePolling(): Boolean =
        started.get() &&
            hasAudioManager() &&
            !isAtLeastSdk(Build.VERSION_CODES.S, sdkIntProvider) &&
            (isAppPlaybackActive() || tracker.isExternalInterruptionActive())

    fun syncLegacyModePolling() {
        if (shouldRunLegacyModePolling()) {
            if (!legacyModePollingScheduled) {
                if (postDelayedOnMain(legacyModePollRunnable, legacyModePollIntervalMs)) {
                    legacyModePollingScheduled = true
                }
            }
        } else {
            stopLegacyModePolling()
        }
    }

    private fun stopLegacyModePolling() {
        legacyModePollingScheduled = false
        removeMainCallback(legacyModePollRunnable)
    }

    private fun cancelPendingConflictConfirm() {
        conflictConfirmScheduled = false
        removeMainCallback(conflictConfirmRunnable)
    }

    private fun schedulePauseGraceRecheck(delayMs: Long) {
        cancelPauseGraceRecheck()
        if (postDelayedOnMain(pauseGraceRecheckRunnable, delayMs.coerceAtLeast(0L))) {
            pauseGraceRecheckScheduled = true
        }
    }

    private fun cancelPauseGraceRecheck() {
        pauseGraceRecheckScheduled = false
        removeMainCallback(pauseGraceRecheckRunnable)
    }

    open fun markPauseDrainGrace(durationMs: Long = PAUSE_DRAIN_CONFLICT_GRACE_MS) {
        val nowMs = clock()
        val until = nowMs + durationMs.coerceAtLeast(0L)
        if (until > conflictGraceUntilMs) {
            conflictGraceUntilMs = until
        }
        val activeMediaCount = lastObservedUsages.count { AudioInterruptionPolicy.isMediaUsage(it) }
        val allowedStreams = expectedAppMediaStreamCount().coerceAtLeast(AudioInterruptionPolicy.DEFAULT_APP_MEDIA_STREAM_QUOTA)
        val hasHighConfidencePendingConflict = conflictConfirmScheduled && activeMediaCount > allowedStreams
        if (!hasHighConfidencePendingConflict) {
            cancelPendingConflictConfirm()
        }
        schedulePauseGraceRecheck((conflictGraceUntilMs - nowMs).coerceAtLeast(0L))
    }

    fun markStartSyncGrace(durationMs: Long = START_SYNC_CONFLICT_GRACE_MS) {
        val until = clock() + durationMs.coerceAtLeast(0L)
        if (until > conflictGraceUntilMs) {
            conflictGraceUntilMs = until
        }
        cancelPauseGraceRecheck()
        cancelPendingConflictConfirm()
    }

    open fun onAppPlaybackStateChanged(isActive: Boolean) {
        if (isActive) {
            cancelPauseGraceRecheck()
            cancelPendingConflictConfirm()
            tracker.resetExternalMediaConflict()
        }
        syncLegacyModePolling()
    }

    internal fun isInConflictTransitionGrace(nowMs: Long = clock()): Boolean = nowMs < conflictGraceUntilMs

    private fun dispatchTrackedTransitionEvent(event: AudioInterruptionEvent?) {
        if (event == null) return
        if (event.phase == AudioInterruptionPhase.ENDED && !event.active) {
            markStartSyncGrace()
        }
        onEvent(event)
    }

    private fun evaluateMediaConflict(usages: Collection<Int>, fromConfirmTimer: Boolean) {
        val nowMs = clock()
        val activeMediaCount = usages.count { AudioInterruptionPolicy.isMediaUsage(it) }
        val appActive = isAppPlaybackActive()
        val expectedStreams = expectedAppMediaStreamCount()
        val inGrace = isInConflictTransitionGrace(nowMs)
        val candidateConflict = AudioInterruptionPolicy.isExternalMediaConflict(
            activeMediaConfigCount = activeMediaCount,
            isAppPlaybackActive = appActive,
            expectedAppMediaStreamCount = expectedStreams,
            inTransitionGrace = inGrace,
        )
        if (!candidateConflict) {
            cancelPendingConflictConfirm()
            tracker.onMediaPlaybackConfigsChanged(
                activeUsages = usages,
                isAppPlaybackActive = appActive,
                expectedAppMediaStreamCount = expectedStreams,
                inTransitionGrace = inGrace,
            )
            return
        }
        if (fromConfirmTimer || conflictConfirmDebounceMs <= 0L) {
            cancelPendingConflictConfirm()
            tracker.onMediaPlaybackConfigsChanged(
                activeUsages = usages,
                isAppPlaybackActive = appActive,
                expectedAppMediaStreamCount = expectedStreams,
                inTransitionGrace = inGrace,
            )?.let(onEvent)
            return
        }
        if (!conflictConfirmScheduled) {
            if (postDelayedOnMain(conflictConfirmRunnable, conflictConfirmDebounceMs)) {
                conflictConfirmScheduled = true
            } else {
                tracker.onMediaPlaybackConfigsChanged(
                    activeUsages = usages,
                    isAppPlaybackActive = appActive,
                    expectedAppMediaStreamCount = expectedStreams,
                    inTransitionGrace = inGrace,
                )?.let(onEvent)
            }
        }
    }

    fun start() {
        if (!started.compareAndSet(false, true)) return
        if (!hasAudioManager()) return

        // Initial passive snapshot (also serves as API < 31 baseline).
        pollAudioMode()

        if (isAtLeastSdk(Build.VERSION_CODES.M, sdkIntProvider)) {
            registerAudioDeviceCallbackApi23()
        }
        if (isAtLeastSdk(Build.VERSION_CODES.S, sdkIntProvider)) {
            registerModeChangedListenerApi31()
        }
        if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) {
            registerPlaybackCallbackApi26()
        }
        syncLegacyModePolling()
    }

    fun stop() {
        if (!started.compareAndSet(true, false)) return
        stopLegacyModePolling()
        cancelPauseGraceRecheck()
        cancelPendingConflictConfirm()
        if (!hasAudioManager()) return

        if (isAtLeastSdk(Build.VERSION_CODES.M, sdkIntProvider)) {
            unregisterAudioDeviceCallbackApi23()
        }
        if (isAtLeastSdk(Build.VERSION_CODES.S, sdkIntProvider)) {
            unregisterModeChangedListenerApi31()
        }
        if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) {
            unregisterPlaybackCallbackApi26()
        }
    }

    @RequiresApi(Build.VERSION_CODES.O)
    @Suppress("TooGenericExceptionCaught")
    private fun readActivePlaybackUsagesApi26(): List<Int>? {
        val am = audioManager ?: return null
        return try {
            am.activePlaybackConfigurations.map { cfg ->
                cfg.audioAttributes?.usage ?: AudioAttributes.USAGE_UNKNOWN
            }
        } catch (err: Exception) {
            logger.warn("readActivePlaybackUsages", "Failed to read active audio playback configurations", err)
            null
        }
    }

    internal open fun readCurrentPlaybackUsages(): List<Int> {
        if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) {
            readActivePlaybackUsagesApi26()?.let { return it }
        }
        return lastObservedUsages
    }

    @Suppress("TooGenericExceptionCaught")
    internal open fun readCurrentAudioMode(): Int {
        val am = audioManager ?: return AudioManager.MODE_NORMAL
        return try {
            am.mode
        } catch (err: Exception) {
            logger.warn("readCurrentAudioMode", "Failed to read AudioManager mode", err)
            AudioManager.MODE_NORMAL
        }
    }

    fun pollAudioMode() {
        if (!hasAudioManager()) return
        val mode = readCurrentAudioMode()
        dispatchTrackedTransitionEvent(tracker.onAudioModeChanged(mode))
        syncLegacyModePolling()
    }

    internal fun handlePlaybackUsagesChanged(usages: Collection<Int>) {
        if (!isAtLeastSdk(Build.VERSION_CODES.S, sdkIntProvider)) {
            pollAudioMode()
        }
        val usagesList = usages.toList()
        lastObservedUsages = usagesList
        dispatchTrackedTransitionEvent(tracker.onExternalPlaybackUsagesChanged(usagesList))
        evaluateMediaConflict(usagesList, fromConfirmTimer = false)
        syncLegacyModePolling()
    }

    internal open fun readCurrentOutputDeviceTypes(): List<Int> {
        val am = audioManager ?: return emptyList()
        return try {
            am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).map { it.type }
        } catch (err: SecurityException) {
            logger.warn("readCurrentOutputDeviceTypes", "Permission denied while querying audio output devices", err)
            emptyList()
        } catch (err: IllegalStateException) {
            logger.warn("readCurrentOutputDeviceTypes", "AudioManager unavailable while querying audio output devices", err)
            emptyList()
        }
    }

    internal fun handleOutputDevicesRemoved(
        removedOutputDeviceTypes: Collection<Int>,
        remainingOutputDeviceTypes: Collection<Int> = readCurrentOutputDeviceTypes(),
    ): Boolean {
        if (!isAppPlaybackActive() && !tracker.isExternalInterruptionActive()) {
            return false
        }
        if (!AudioInterruptionPolicy.shouldTriggerBecomingNoisyOnOutputDevicesRemoved(
                removedOutputDeviceTypes = removedOutputDeviceTypes,
                remainingOutputDeviceTypes = remainingOutputDeviceTypes,
            )
        ) {
            return false
        }
        recordBecomingNoisy()
        return true
    }

    fun recordBecomingNoisy(): AudioInterruptionEvent {
        val eventToDispatch: AudioInterruptionEvent
        val shouldDispatch: Boolean
        synchronized(noisyDedupeLock) {
            val nowMs = clock()
            val previousEvent = lastBecomingNoisyEvent
            val elapsedSinceLastMs = if (lastBecomingNoisyAtMs == Long.MIN_VALUE) {
                Long.MAX_VALUE
            } else {
                nowMs - lastBecomingNoisyAtMs
            }
            val isDuplicate = previousEvent != null &&
                elapsedSinceLastMs in 0L until BECOMING_NOISY_DEDUPE_WINDOW_MS
            if (isDuplicate) {
                eventToDispatch = previousEvent
                shouldDispatch = false
            } else {
                eventToDispatch = tracker.onBecomingNoisy()
                lastBecomingNoisyAtMs = nowMs
                lastBecomingNoisyEvent = eventToDispatch
                shouldDispatch = true
            }
        }
        if (shouldDispatch) {
            onEvent(eventToDispatch)
        }
        return eventToDispatch
    }

    fun currentEvent(): AudioInterruptionEvent = tracker.currentEvent()

    fun isExternalInterruptionActive(): Boolean = tracker.isExternalInterruptionActive()

    internal open fun registerAudioDeviceCallbackApi23() {
        val am = audioManager ?: return
        val callback = object : AudioDeviceCallback() {
            override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
                val removedOutputTypes = removedDevices.orEmpty()
                    .filter { it.isSink }
                    .map { it.type }
                if (removedOutputTypes.isEmpty()) return
                handleOutputDevicesRemoved(removedOutputTypes)
            }
        }
        try {
            am.registerAudioDeviceCallback(callback, mainHandler)
            audioDeviceCallback = callback
        } catch (err: SecurityException) {
            logger.warn("registerAudioDeviceCallback", "Permission denied while registering audio device callback", err)
            audioDeviceCallback = null
        } catch (err: IllegalArgumentException) {
            logger.warn("registerAudioDeviceCallback", "Invalid argument while registering audio device callback", err)
            audioDeviceCallback = null
        } catch (err: IllegalStateException) {
            logger.warn("registerAudioDeviceCallback", "AudioManager rejected audio device callback registration", err)
            audioDeviceCallback = null
        }
    }

    internal open fun unregisterAudioDeviceCallbackApi23() {
        val am = audioManager ?: return
        val callback = audioDeviceCallback as? AudioDeviceCallback ?: return
        audioDeviceCallback = null
        try {
            am.unregisterAudioDeviceCallback(callback)
        } catch (err: SecurityException) {
            logger.debug("unregisterAudioDeviceCallback", "Ignored error while unregistering audio device callback", err)
        } catch (err: IllegalArgumentException) {
            logger.debug("unregisterAudioDeviceCallback", "Ignored error while unregistering audio device callback", err)
        } catch (err: IllegalStateException) {
            logger.debug("unregisterAudioDeviceCallback", "Ignored error while unregistering audio device callback", err)
        }
    }

    @RequiresApi(Build.VERSION_CODES.S)
    @Suppress("TooGenericExceptionCaught")
    internal open fun registerModeChangedListenerApi31() {
        val am = audioManager ?: return
        val handler = mainHandler ?: return
        val listener = AudioManager.OnModeChangedListener { mode ->
            dispatchTrackedTransitionEvent(tracker.onAudioModeChanged(mode))
        }
        val executor = Executor { command -> handler.post(command) }
        try {
            am.addOnModeChangedListener(executor, listener)
            modeChangedListener = listener
        } catch (err: Exception) {
            logger.warn("registerModeChangedListener", "Failed to register audio mode changed listener", err)
            modeChangedListener = null
        }
    }

    @RequiresApi(Build.VERSION_CODES.S)
    @Suppress("TooGenericExceptionCaught")
    internal open fun unregisterModeChangedListenerApi31() {
        val am = audioManager ?: return
        val listener = modeChangedListener as? AudioManager.OnModeChangedListener ?: return
        modeChangedListener = null
        try {
            am.removeOnModeChangedListener(listener)
        } catch (err: Exception) {
            logger.debug("unregisterModeChangedListener", "Ignored error while unregistering audio mode changed listener", err)
        }
    }

    @RequiresApi(Build.VERSION_CODES.O)
    @Suppress("TooGenericExceptionCaught")
    internal open fun registerPlaybackCallbackApi26() {
        val am = audioManager ?: return
        val callback = object : AudioManager.AudioPlaybackCallback() {
            override fun onPlaybackConfigChanged(configs: MutableList<AudioPlaybackConfiguration>?) {
                val usages = configs.orEmpty().map { cfg ->
                    cfg.audioAttributes?.usage ?: AudioAttributes.USAGE_UNKNOWN
                }
                handlePlaybackUsagesChanged(usages)
            }
        }
        try {
            am.registerAudioPlaybackCallback(callback, mainHandler)
            playbackCallback = callback
        } catch (err: Exception) {
            logger.warn("registerPlaybackCallback", "Failed to register audio playback callback", err)
            playbackCallback = null
        }
    }

    @RequiresApi(Build.VERSION_CODES.O)
    @Suppress("TooGenericExceptionCaught")
    internal open fun unregisterPlaybackCallbackApi26() {
        val am = audioManager ?: return
        val callback = playbackCallback as? AudioManager.AudioPlaybackCallback ?: return
        playbackCallback = null
        try {
            am.unregisterAudioPlaybackCallback(callback)
        } catch (err: Exception) {
            logger.debug("unregisterPlaybackCallback", "Ignored error while unregistering audio playback callback", err)
        }
    }
}
