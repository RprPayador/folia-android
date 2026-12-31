package top.izuna.foliamajor.android

import android.app.Notification
import android.content.Intent
import android.media.AudioManager
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.PlaybackStateCompat
import android.view.KeyEvent
import com.getcapacitor.JSObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.media.AudioInterruptionEvent
import top.izuna.foliamajor.android.media.AudioInterruptionKind
import top.izuna.foliamajor.android.media.AudioInterruptionPhase
import top.izuna.foliamajor.android.media.MediaKeyPress
import top.izuna.foliamajor.android.media.MediaPlaybackService
import top.izuna.foliamajor.android.media.MediaPlaybackStateSnapshot
import top.izuna.foliamajor.android.media.PendingResumeCommand
import top.izuna.foliamajor.android.media.SleepTimerExpiredEvent
import top.izuna.foliamajor.android.media.SleepTimerSpec
import top.izuna.foliamajor.android.media.WifiLockHandle
import java.util.concurrent.Future

// MediaPlaybackService 与 PluginMediaBridgeHandler 的纯 JVM 跨组件联动单元测试（零 Robolectric/Mockito/Thread.sleep）。
class MediaServiceBridgeIntegrationTest {

    private data class DispatchedEvent(
        val eventName: String,
        val payload: JSObject,
        val retainUntilConsumed: Boolean,
    )

    private data class DelayedTask(
        val runAtMs: Long,
        val task: Runnable,
    )

    private class FakeWifiLockHandle(
        initialHeld: Boolean = false,
    ) : WifiLockHandle {
        private var held: Boolean = initialHeld
        var acquireCount: Int = 0
        var releaseCount: Int = 0

        override val isHeld: Boolean
            get() = held

        override fun acquire() {
            if (!held) {
                held = true
                acquireCount++
            }
        }

        override fun release() {
            if (held) {
                held = false
                releaseCount++
            }
        }
    }

    private class RecordingIntent(
        private var recordedAction: String? = null,
    ) : Intent() {
        private val stringExtras = LinkedHashMap<String, String?>()
        private val boolExtras = LinkedHashMap<String, Boolean>()

        override fun setAction(action: String?): Intent {
            recordedAction = action
            return this
        }

        override fun getAction(): String? = recordedAction

        override fun putExtra(name: String?, value: String?): Intent {
            if (name != null) stringExtras[name] = value
            return this
        }

        override fun getStringExtra(name: String?): String? =
            if (name != null) stringExtras[name] else null

        override fun putExtra(name: String?, value: Boolean): Intent {
            if (name != null) boolExtras[name] = value
            return this
        }

        override fun getBooleanExtra(name: String?, defaultValue: Boolean): Boolean =
            if (name != null && boolExtras.containsKey(name)) boolExtras.getValue(name) else defaultValue
    }

    private class HarnessMediaPlaybackService : MediaPlaybackService() {
        var elapsedRealtimeMs: Long = 10_000L
        var sleepTimerWallTimeMs: Long = 1_700_000_000_000L
        val delayedTasks = mutableListOf<DelayedTask>()
        val events = mutableListOf<String>()
        var testWifiLockHandle: FakeWifiLockHandle = FakeWifiLockHandle()
        var pausedByExternalInterruptionOverride: Boolean = false
        var mediaKeyPressResolver: ((Intent?) -> MediaKeyPress?)? = null
        var startForegroundCount: Int = 0
        var stopForegroundCount: Int = 0
        var detachForegroundCount: Int = 0
        var stopSelfCount: Int = 0
        var releaseLocksCount: Int = 0

        fun runDueDelayedTasks(nowMs: Long) {
            elapsedRealtimeMs = nowMs
            while (true) {
                val next = delayedTasks.filter { it.runAtMs <= elapsedRealtimeMs }.minByOrNull { it.runAtMs } ?: break
                delayedTasks.remove(next)
                next.task.run()
            }
        }

        fun scheduledRunAtMs(runnable: Runnable): List<Long> =
            delayedTasks.filter { it.task === runnable }.map { it.runAtMs }

        override fun isOnMainThread(): Boolean = true
        override fun currentElapsedRealtimeMs(): Long = elapsedRealtimeMs
        override fun currentSleepTimerWallTimeMs(): Long = sleepTimerWallTimeMs
        override fun postToMain(runnable: Runnable) = runnable.run()
        override fun postDelayedOnMain(runnable: Runnable, delayMs: Long) {
            delayedTasks.add(DelayedTask(elapsedRealtimeMs + delayMs, runnable))
        }
        override fun removeMainCallback(runnable: Runnable) {
            delayedTasks.removeAll { it.task === runnable }
        }
        override fun clearMainCallbacks() {
            delayedTasks.clear()
        }
        override fun wifiLockHandle(): WifiLockHandle = testWifiLockHandle
        override fun isPausedByExternalInterruption(): Boolean = pausedByExternalInterruptionOverride
        override fun extractMediaKeyPress(intent: Intent?): MediaKeyPress? =
            mediaKeyPressResolver?.invoke(intent) ?: super.extractMediaKeyPress(intent)
        override fun registerNoisyReceiver() = Unit
        override fun unregisterNoisyReceiver() = Unit
        override fun scheduleInexactSleepTimerAlarm(triggerAtElapsedMs: Long, token: String) = Unit
        override fun cancelInexactSleepTimerAlarm() = Unit
        override fun submitStateSyncTask(task: Runnable): Future<*>? {
            task.run()
            return null
        }
        override fun performBuildNotification(): Notification = Notification()
        override fun performStartForeground(notification: Notification) {
            startForegroundCount++
            events.add("startForeground")
        }
        override fun performStopForeground() {
            stopForegroundCount++
            events.add("stopForeground")
        }
        override fun performDetachForeground() {
            detachForegroundCount++
            events.add("detachForeground")
        }
        override fun performNotify(notification: Notification) = Unit
        override fun performCancelNotification() = Unit
        override fun performStopSelf() {
            stopSelfCount++
            events.add("stopSelf")
        }
        override fun acquireLocks() = Unit
        override fun releaseLocks() {
            releaseLocksCount++
            events.add("releaseLocks")
        }
        override fun performSetMetadata(metadata: MediaMetadataCompat) = Unit
        override fun performSetPlaybackState(state: PlaybackStateCompat) = Unit
        override fun performSetMediaSessionActive(active: Boolean) = Unit
    }

    private fun withIsolatedServiceCompanionState(block: () -> Unit) {
        val prevActive = MediaPlaybackService.activeInstance
        val prevAction = MediaPlaybackService.actionListener
        val prevSearch = MediaPlaybackService.searchActionListener
        val prevMode = MediaPlaybackService.modeActionListener
        val prevAudioInterruption = MediaPlaybackService.audioInterruptionListener
        val prevSleepTimer = MediaPlaybackService.sleepTimerExpiredListener
        val prevFrontendReady = MediaPlaybackService.frontendBridgeReady
        val prevPendingFg = MediaPlaybackService.pendingForegroundStart
        val prevPendingSvc = MediaPlaybackService.pendingServiceStart
        val prevPendingResume = MediaPlaybackService.pendingResumeCommand
        try {
            MediaPlaybackService.activeInstance = null
            MediaPlaybackService.actionListener = null
            MediaPlaybackService.searchActionListener = null
            MediaPlaybackService.modeActionListener = null
            MediaPlaybackService.audioInterruptionListener = null
            MediaPlaybackService.sleepTimerExpiredListener = null
            MediaPlaybackService.frontendBridgeReady = false
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.pendingServiceStart = false
            MediaPlaybackService.pendingResumeCommand = null
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.clearPendingColdStartQueue()
            block()
        } finally {
            MediaPlaybackService.clearPendingColdStartQueue()
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = prevActive
            MediaPlaybackService.actionListener = prevAction
            MediaPlaybackService.searchActionListener = prevSearch
            MediaPlaybackService.modeActionListener = prevMode
            MediaPlaybackService.audioInterruptionListener = prevAudioInterruption
            MediaPlaybackService.sleepTimerExpiredListener = prevSleepTimer
            MediaPlaybackService.frontendBridgeReady = prevFrontendReady
            MediaPlaybackService.pendingForegroundStart = prevPendingFg
            MediaPlaybackService.pendingServiceStart = prevPendingSvc
            MediaPlaybackService.pendingResumeCommand = prevPendingResume
        }
    }

    private fun newRuntime(dispatched: MutableList<DispatchedEvent>): PluginBridgeRuntime =
        PluginBridgeRuntime(
            notifyListenersInvoker = { eventName, payload, retain ->
                dispatched.add(DispatchedEvent(eventName, payload, retain))
            },
            warnLogger = { _, _ -> },
            errorLogger = { _, _ -> },
        ).apply {
            isOnMainThreadOverride = { true }
            mainThreadPosterOverride = { it.run() }
        }

    private fun playingSnapshot(isPlaying: Boolean = true): MediaPlaybackStateSnapshot =
        MediaPlaybackStateSnapshot(
            title = "Test Song",
            artist = "Test Artist",
            album = "Test Album",
            coverUrl = "",
            isPlaying = isPlaying,
            durationMs = 180_000L,
            positionMs = 15_000L,
        )

    @Test
    fun onAudioInterruptionObservedShortCircuitsWhenNotAliveAndKeepsWifiLockWhilePlaying() =
        withIsolatedServiceCompanionState {
            val observed = mutableListOf<AudioInterruptionEvent>()
            MediaPlaybackService.audioInterruptionListener = { observed.add(it) }

            val activeEvent = AudioInterruptionEvent(
                seq = 1L,
                active = true,
                phase = AudioInterruptionPhase.BEGAN,
                kind = AudioInterruptionKind.CALL,
                audioMode = AudioManager.MODE_IN_CALL,
                timestampMs = 1_700_000_001_000L,
                serviceGeneration = 7L,
            )

            // 1. Non-alive short-circuit (stopping and destroyed).
            val stoppingService = HarnessMediaPlaybackService().apply {
                isStopping = true
                testWifiLockHandle = FakeWifiLockHandle(initialHeld = true)
            }
            stoppingService.onAudioInterruptionObserved(activeEvent)
            assertTrue(observed.isEmpty())
            assertTrue(stoppingService.testWifiLockHandle.isHeld)
            assertTrue(stoppingService.delayedTasks.isEmpty())

            val destroyedService = HarnessMediaPlaybackService().apply {
                isDestroyed = true
                testWifiLockHandle = FakeWifiLockHandle(initialHeld = true)
            }
            destroyedService.onAudioInterruptionObserved(activeEvent)
            assertTrue(observed.isEmpty())
            assertTrue(destroyedService.testWifiLockHandle.isHeld)

            // 2. While playback is active, interruption delivers event without releasing WiFi lock or scheduling detach.
            val playingService = HarnessMediaPlaybackService().apply {
                isPlaying = true
                isForeground = true
                testWifiLockHandle = FakeWifiLockHandle(initialHeld = true)
            }
            playingService.onAudioInterruptionObserved(activeEvent)
            assertEquals(listOf(activeEvent), observed)
            assertTrue(playingService.testWifiLockHandle.isHeld)
            assertTrue(playingService.delayedTasks.isEmpty())

            val endedEvent = activeEvent.copy(seq = 2L, active = false, phase = AudioInterruptionPhase.ENDED)
            playingService.onAudioInterruptionObserved(endedEvent)
            assertEquals(listOf(activeEvent, endedEvent), observed)
            assertTrue(playingService.delayedTasks.isEmpty())
        }

    @Test
    fun onAudioInterruptionObservedReleasesWifiLockAndRespectsExplicitlyPausedByUserFlag() =
        withIsolatedServiceCompanionState {
            val observed = mutableListOf<AudioInterruptionEvent>()
            MediaPlaybackService.audioInterruptionListener = { observed.add(it) }
            MediaPlaybackService.actionListener = { _, _, _ -> }

            val activeEvent = AudioInterruptionEvent(
                seq = 10L,
                active = true,
                phase = AudioInterruptionPhase.BEGAN,
                kind = AudioInterruptionKind.EXTERNAL_PLAYBACK,
                audioMode = AudioManager.MODE_NORMAL,
                timestampMs = 1_700_000_010_000L,
                serviceGeneration = 3L,
            )

            // 1. Paused NOT explicitly by user -> releases WiFi lock AND cancels paused foreground detach.
            val implicitPauseService = HarnessMediaPlaybackService().apply {
                elapsedRealtimeMs = 20_000L
                testWifiLockHandle = FakeWifiLockHandle(initialHeld = true)
            }
            implicitPauseService.applyStateUpdate(playingSnapshot(isPlaying = true))
            implicitPauseService.applyStateUpdate(playingSnapshot(isPlaying = false))
            assertEquals(1, implicitPauseService.scheduledRunAtMs(implicitPauseService.deferredForegroundDetachRunnable).size)

            implicitPauseService.onAudioInterruptionObserved(activeEvent)
            assertEquals(listOf(activeEvent), observed)
            assertFalse(implicitPauseService.testWifiLockHandle.isHeld)
            assertEquals(1, implicitPauseService.testWifiLockHandle.releaseCount)
            assertTrue(implicitPauseService.scheduledRunAtMs(implicitPauseService.deferredForegroundDetachRunnable).isEmpty())

            implicitPauseService.runDueDelayedTasks(20_000L + MediaPlaybackService.LOCK_RELEASE_GRACE_MS + 1_000L)
            assertEquals(0, implicitPauseService.detachForegroundCount)
            assertTrue(implicitPauseService.isForeground)

            // 2. Paused explicitly by user (via handleControlAction("pause")) -> releases WiFi lock,
            //    but MUST NOT cancel paused foreground detach.
            val explicitPauseService = HarnessMediaPlaybackService().apply {
                elapsedRealtimeMs = 30_000L
                testWifiLockHandle = FakeWifiLockHandle(initialHeld = true)
            }
            explicitPauseService.applyStateUpdate(playingSnapshot(isPlaying = true))
            explicitPauseService.handleControlAction("pause")
            assertEquals(1, explicitPauseService.scheduledRunAtMs(explicitPauseService.deferredForegroundDetachRunnable).size)

            explicitPauseService.onAudioInterruptionObserved(activeEvent.copy(seq = 11L))
            assertFalse(explicitPauseService.testWifiLockHandle.isHeld)
            assertEquals(1, explicitPauseService.testWifiLockHandle.releaseCount)
            assertEquals(
                listOf(30_000L + MediaPlaybackService.LOCK_RELEASE_GRACE_MS),
                explicitPauseService.scheduledRunAtMs(explicitPauseService.deferredForegroundDetachRunnable),
            )

            explicitPauseService.runDueDelayedTasks(30_000L + MediaPlaybackService.LOCK_RELEASE_GRACE_MS)
            assertEquals(1, explicitPauseService.detachForegroundCount)
            assertFalse(explicitPauseService.isForeground)
        }

    @Test
    fun onAudioInterruptionObservedReschedulesLockReleaseAndForegroundDetachWhenEndedWhilePaused() =
        withIsolatedServiceCompanionState {
            val observed = mutableListOf<AudioInterruptionEvent>()
            MediaPlaybackService.audioInterruptionListener = { observed.add(it) }

            val service = HarnessMediaPlaybackService().apply {
                elapsedRealtimeMs = 50_000L
                isPlaying = false
                isBuffering = false
                isForeground = true
                pausedByExternalInterruptionOverride = false
            }
            // Pre-schedule an older long-horizon deferred lock release that must be replaced.
            service.postDelayedOnMain(
                service.deferredLockReleaseRunnable,
                MediaPlaybackService.TRANSIENT_INTERRUPTION_LOCK_GRACE_MS,
            )
            assertTrue(service.scheduledRunAtMs(service.deferredForegroundDetachRunnable).isEmpty())

            val endedEvent = AudioInterruptionEvent(
                seq = 20L,
                active = false,
                phase = AudioInterruptionPhase.ENDED,
                kind = AudioInterruptionKind.CALL,
                audioMode = AudioManager.MODE_NORMAL,
                timestampMs = 1_700_000_020_000L,
                serviceGeneration = 5L,
            )
            service.onAudioInterruptionObserved(endedEvent)

            val expectedDeadline = 50_000L + MediaPlaybackService.LOCK_RELEASE_GRACE_MS
            assertEquals(listOf(endedEvent), observed)
            assertEquals(listOf(expectedDeadline), service.scheduledRunAtMs(service.deferredLockReleaseRunnable))
            assertEquals(listOf(expectedDeadline), service.scheduledRunAtMs(service.deferredForegroundDetachRunnable))

            service.runDueDelayedTasks(expectedDeadline - 1L)
            assertEquals(0, service.releaseLocksCount)
            assertEquals(0, service.detachForegroundCount)
            assertTrue(service.isForeground)

            service.runDueDelayedTasks(expectedDeadline)
            assertEquals(1, service.releaseLocksCount)
            assertEquals(1, service.detachForegroundCount)
            assertFalse(service.isForeground)
        }

    @Test
    fun controlActionReceiverHandlesSleepTimerExpiredValidAndBlankTokensAndIgnoresMalformedIntents() =
        withIsolatedServiceCompanionState {
            val expiredEvents = mutableListOf<SleepTimerExpiredEvent>()
            MediaPlaybackService.sleepTimerExpiredListener = { expiredEvents.add(it) }

            val service = HarnessMediaPlaybackService().apply {
                elapsedRealtimeMs = 10_000L
                sleepTimerWallTimeMs = 1_700_000_000_000L
                isPlaying = true
                isForeground = true
            }
            service.applySleepTimerSpec(
                SleepTimerSpec(
                    deadlineWallMs = service.sleepTimerWallTimeMs + 60_000L,
                    triggerAtElapsedMs = service.elapsedRealtimeMs + 60_000L,
                    token = "sleep-token-valid",
                ),
            )

            // Advance virtual clock to the sleep timer deadline so any valid trigger will expire immediately.
            service.elapsedRealtimeMs += 60_000L
            service.sleepTimerWallTimeMs += 60_000L

            // Null intent, null action, and unknown action must be safe no-ops.
            service.controlActionReceiver.onReceive(null, null)
            service.controlActionReceiver.onReceive(null, RecordingIntent(null))
            service.controlActionReceiver.onReceive(null, RecordingIntent("top.izuna.foliamajor.android.UNKNOWN"))
            assertTrue(service.isPlaying)
            assertTrue(expiredEvents.isEmpty())

            // Missing, empty, and whitespace-only sleep timer tokens must be ignored.
            service.controlActionReceiver.onReceive(
                null,
                RecordingIntent(MediaPlaybackService.ACTION_SLEEP_TIMER_EXPIRED),
            )
            service.controlActionReceiver.onReceive(
                null,
                RecordingIntent(MediaPlaybackService.ACTION_SLEEP_TIMER_EXPIRED)
                    .putExtra(MediaPlaybackService.EXTRA_SLEEP_TIMER_TOKEN, ""),
            )
            service.controlActionReceiver.onReceive(
                null,
                RecordingIntent(MediaPlaybackService.ACTION_SLEEP_TIMER_EXPIRED)
                    .putExtra(MediaPlaybackService.EXTRA_SLEEP_TIMER_TOKEN, "   "),
            )
            assertTrue(service.isPlaying)
            assertTrue(expiredEvents.isEmpty())

            // Valid matching token triggers sleep timer expiration and pauses playback.
            service.controlActionReceiver.onReceive(
                null,
                RecordingIntent(MediaPlaybackService.ACTION_SLEEP_TIMER_EXPIRED)
                    .putExtra(MediaPlaybackService.EXTRA_SLEEP_TIMER_TOKEN, "sleep-token-valid"),
            )
            assertFalse(service.isPlaying)
            assertEquals(1, expiredEvents.size)
            assertEquals("sleep-token-valid", expiredEvents.single().token)
        }

    @Test
    fun controlActionReceiverRoutesAllPlaybackControlBroadcastsAndClearAction() =
        withIsolatedServiceCompanionState {
            val dispatched = mutableListOf<String>()
            MediaPlaybackService.actionListener = { action, _, _ -> dispatched.add(action) }

            val service = HarnessMediaPlaybackService().apply {
                isPlaying = false
                isForeground = true
            }

            service.controlActionReceiver.onReceive(null, RecordingIntent(MediaPlaybackService.ACTION_PLAY))
            assertTrue(service.isPlaying)

            service.controlActionReceiver.onReceive(null, RecordingIntent(MediaPlaybackService.ACTION_PAUSE))
            assertFalse(service.isPlaying)

            // ACTION_TOGGLE -> "play" when paused, then "pause" when playing.
            service.controlActionReceiver.onReceive(null, RecordingIntent(MediaPlaybackService.ACTION_TOGGLE))
            assertTrue(service.isPlaying)
            service.controlActionReceiver.onReceive(null, RecordingIntent(MediaPlaybackService.ACTION_TOGGLE))
            assertFalse(service.isPlaying)

            service.controlActionReceiver.onReceive(null, RecordingIntent(MediaPlaybackService.ACTION_NEXT))
            service.controlActionReceiver.onReceive(null, RecordingIntent(MediaPlaybackService.ACTION_PREVIOUS))
            service.controlActionReceiver.onReceive(null, RecordingIntent(MediaPlaybackService.ACTION_CLOSE))

            assertEquals(
                listOf("play", "pause", "play", "pause", "next", "previous", "close"),
                dispatched,
            )
            assertEquals(1, service.stopSelfCount)
            assertTrue(service.isStopping)

            // ACTION_CLEAR routes directly to initiateStop(satisfyPendingForeground = true).
            val clearService = HarnessMediaPlaybackService().apply {
                isForeground = false
            }
            MediaPlaybackService.pendingForegroundStart = true
            MediaPlaybackService.activeInstance = clearService
            clearService.controlActionReceiver.onReceive(null, RecordingIntent(MediaPlaybackService.ACTION_CLEAR))
            assertNull(MediaPlaybackService.activeInstance)
            assertFalse(MediaPlaybackService.pendingForegroundStart)
            assertEquals(1, clearService.startForegroundCount)
            assertEquals(1, clearService.stopForegroundCount)
            assertEquals(1, clearService.stopSelfCount)
        }

    @Test
    fun onStartCommandColdStartUnhandledMediaButtonAutoStopsWithPendingForegroundSatisfaction() =
        withIsolatedServiceCompanionState {
            val service = HarnessMediaPlaybackService().apply {
                isPlaying = false
                isBuffering = false
                isForeground = false
                mediaKeyPressResolver = { null }
            }
            MediaPlaybackService.activeInstance = service

            val intent = RecordingIntent(Intent.ACTION_MEDIA_BUTTON)
            service.onStartCommand(intent, 0, 1)

            assertTrue(service.isStopping)
            assertNull(MediaPlaybackService.activeInstance)
            assertFalse(MediaPlaybackService.pendingForegroundStart)
            assertEquals(1, service.startForegroundCount)
            assertEquals(1, service.stopForegroundCount)
            assertEquals(1, service.stopSelfCount)
            val startIdx = service.events.indexOf("startForeground")
            val stopFgIdx = service.events.indexOf("stopForeground")
            val stopSelfIdx = service.events.indexOf("stopSelf")
            assertTrue("Expected startForeground before stopForeground", startIdx in 0 until stopFgIdx)
            assertTrue("Expected stopForeground before stopSelf", stopFgIdx < stopSelfIdx)
        }

    @Test
    fun onStartCommandUnhandledMediaButtonDoesNotAutoStopWhenAnyGuardPreconditionFails() =
        withIsolatedServiceCompanionState {
            val unhandledIntent = RecordingIntent(Intent.ACTION_MEDIA_BUTTON)

            // 1. actionListener != null -> must not stop.
            MediaPlaybackService.actionListener = { _, _, _ -> }
            val withListener = HarnessMediaPlaybackService().apply {
                isForeground = false
                mediaKeyPressResolver = { null }
            }
            withListener.onStartCommand(unhandledIntent, 0, 1)
            assertEquals(0, withListener.stopSelfCount)
            assertFalse(withListener.isStopping)
            MediaPlaybackService.actionListener = null

            // 2. isPlaybackActive == true (buffering or playing) -> must not stop.
            val activePlayback = HarnessMediaPlaybackService().apply {
                isBuffering = true
                isForeground = true
                mediaKeyPressResolver = { null }
            }
            activePlayback.onStartCommand(unhandledIntent, 0, 2)
            assertEquals(0, activePlayback.stopSelfCount)
            assertFalse(activePlayback.isStopping)

            // 3. pendingResumeCommand != null -> must not stop.
            MediaPlaybackService.pendingResumeCommand = PendingResumeCommand(
                action = "play",
                mediaId = "track-1",
                requestedAtElapsedMs = 10_000L,
            )
            val withPendingResume = HarnessMediaPlaybackService().apply {
                isForeground = false
                mediaKeyPressResolver = { null }
            }
            withPendingResume.onStartCommand(unhandledIntent, 0, 3)
            assertEquals(0, withPendingResume.stopSelfCount)
            assertFalse(withPendingResume.isStopping)
            MediaPlaybackService.pendingResumeCommand = null

            // 4. !isAliveForUpdates() (destroyed) -> must not stop.
            val destroyed = HarnessMediaPlaybackService().apply {
                isDestroyed = true
                isForeground = false
                mediaKeyPressResolver = { null }
            }
            destroyed.onStartCommand(unhandledIntent, 0, 4)
            assertEquals(0, destroyed.stopSelfCount)

            // 5. handled == true -> must not trigger unhandled auto-stop.
            val dispatched = mutableListOf<String>()
            MediaPlaybackService.actionListener = { action, _, _ -> dispatched.add(action) }
            val handledService = HarnessMediaPlaybackService().apply {
                isForeground = false
                mediaKeyPressResolver = { MediaKeyPress(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_PLAY) }
            }
            handledService.onStartCommand(unhandledIntent, 0, 5)
            assertEquals(listOf("play"), dispatched)
            assertEquals(0, handledService.stopSelfCount)
            assertFalse(handledService.isStopping)
        }

    @Test
    fun pluginMediaBridgeHandlerDispatchesAudioInterruptionAndNetworkStateAndSuppressesWhenDestroyed() {
        val dispatched = mutableListOf<DispatchedEvent>()
        val runtime = newRuntime(dispatched)
        val handler = PluginMediaBridgeHandler(runtime = runtime)
        try {
            val interruption = AudioInterruptionEvent(
                seq = 42L,
                active = true,
                phase = AudioInterruptionPhase.BEGAN,
                kind = AudioInterruptionKind.CALL,
                audioMode = AudioManager.MODE_IN_CALL,
                timestampMs = 1_700_000_042_000L,
                serviceGeneration = 9L,
            )
            handler.dispatchAudioInterruption(interruption)

            assertEquals(1, dispatched.size)
            val audioEvent = dispatched[0]
            assertEquals("audioInterruption", audioEvent.eventName)
            assertFalse(audioEvent.retainUntilConsumed)
            assertEquals(42L, audioEvent.payload.getLong("seq"))
            assertEquals(9L, audioEvent.payload.getLong("serviceGeneration"))
            assertEquals(true, audioEvent.payload.getBoolean("active"))
            assertEquals("began", audioEvent.payload.getString("phase"))
            assertEquals("call", audioEvent.payload.getString("kind"))
            assertEquals(AudioManager.MODE_IN_CALL, audioEvent.payload.getInt("audioMode"))
            assertEquals(1_700_000_042_000L, audioEvent.payload.getLong("timestampMs"))

            val network = NetworkSnapshot(
                connected = true,
                validated = true,
                transport = NetworkTransportKind.CELLULAR,
                metered = true,
                dataSaver = true,
                networkHandle = 987_654_321L,
                seq = 17L,
                reason = "transport-switch",
                generation = 4L,
            )
            handler.emitNetworkState(network)

            assertEquals(2, dispatched.size)
            val netEvent = dispatched[1]
            assertEquals("networkStateChanged", netEvent.eventName)
            assertFalse(netEvent.retainUntilConsumed)
            assertEquals(17L, netEvent.payload.getLong("seq"))
            assertEquals(true, netEvent.payload.getBoolean("connected"))
            assertEquals(true, netEvent.payload.getBoolean("validated"))
            assertEquals("cellular", netEvent.payload.getString("transport"))
            assertEquals(true, netEvent.payload.getBoolean("metered"))
            assertEquals(true, netEvent.payload.getBoolean("dataSaver"))
            assertEquals("987654321", netEvent.payload.getString("networkHandle"))
            assertEquals(4L, netEvent.payload.getLong("generation"))
            assertEquals("transport-switch", netEvent.payload.getString("reason"))

            // When runtime.isDestroyed is true, both dispatchers must suppress all events.
            runtime.isDestroyed.set(true)
            handler.dispatchAudioInterruption(interruption.copy(seq = 43L))
            handler.emitNetworkState(network.copy(seq = 18L))
            assertEquals(2, dispatched.size)
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun pluginMediaBridgeHandlerDetachServiceListenersAndResetStateOnDestroyClearAllBindingsAndPendingState() =
        withIsolatedServiceCompanionState {
            val dispatched = mutableListOf<DispatchedEvent>()
            val runtime = newRuntime(dispatched)
            val handler = PluginMediaBridgeHandler(runtime = runtime)
            try {
                handler.registerServiceListeners()
                MediaPlaybackService.onFrontendBridgeReady()
                assertTrue(MediaPlaybackService.frontendBridgeReady)
                assertNotNull(MediaPlaybackService.actionListener)
                assertNotNull(MediaPlaybackService.searchActionListener)
                assertNotNull(MediaPlaybackService.modeActionListener)
                assertNotNull(MediaPlaybackService.audioInterruptionListener)
                assertNotNull(MediaPlaybackService.sleepTimerExpiredListener)

                // Buffer a pending media action while mediaBridgeReady is false, then destroy.
                handler.dispatchMediaAction(action = "playFromMediaId", positionMs = null, mediaId = "track-99")
                assertFalse(handler.isMediaBridgeReady())

                handler.detachServiceListeners()
                assertFalse(MediaPlaybackService.frontendBridgeReady)
                assertNull(MediaPlaybackService.actionListener)
                assertNull(MediaPlaybackService.searchActionListener)
                assertNull(MediaPlaybackService.modeActionListener)
                assertNull(MediaPlaybackService.audioInterruptionListener)
                assertNull(MediaPlaybackService.sleepTimerExpiredListener)

                handler.resetStateOnDestroy()
                assertFalse(handler.isMediaBridgeReady())
                // Pending action must have been cleared by resetStateOnDestroy.
                assertNull(handler.markMediaBridgeReadyAndConsumePending())
                assertTrue(handler.isMediaBridgeReady())

                // Calling resetStateOnDestroy when already ready resets mediaBridgeReady back to false.
                handler.resetStateOnDestroy()
                assertFalse(handler.isMediaBridgeReady())
            } finally {
                runtime.shutdownExecutors()
            }
        }

    @Test
    fun crossComponentLinkageDeliversServiceEventsWhenRegisteredAndStopsDeliveryAfterDetach() =
        withIsolatedServiceCompanionState {
            val dispatched = mutableListOf<DispatchedEvent>()
            val runtime = newRuntime(dispatched)
            val handler = PluginMediaBridgeHandler(runtime = runtime)
            try {
                handler.registerServiceListeners()
                handler.markMediaBridgeReadyAndConsumePending()

                val service = HarnessMediaPlaybackService().apply {
                    elapsedRealtimeMs = 40_000L
                    sleepTimerWallTimeMs = 1_700_000_000_000L
                    isPlaying = true
                    isForeground = true
                }
                service.applySleepTimerSpec(
                    SleepTimerSpec(
                        deadlineWallMs = service.sleepTimerWallTimeMs + 30_000L,
                        triggerAtElapsedMs = service.elapsedRealtimeMs + 30_000L,
                        token = "cross-link-token",
                    ),
                )

                // 1. Registered: audio interruption, playback control, and sleep timer all reach the handler.
                val interruption = AudioInterruptionEvent(
                    seq = 100L,
                    active = true,
                    phase = AudioInterruptionPhase.BEGAN,
                    kind = AudioInterruptionKind.CALL,
                    audioMode = AudioManager.MODE_IN_CALL,
                    timestampMs = 1_700_000_100_000L,
                    serviceGeneration = 11L,
                )
                service.onAudioInterruptionObserved(interruption)
                service.controlActionReceiver.onReceive(null, RecordingIntent(MediaPlaybackService.ACTION_NEXT))
                service.elapsedRealtimeMs += 30_000L
                service.sleepTimerWallTimeMs += 30_000L
                service.controlActionReceiver.onReceive(
                    null,
                    RecordingIntent(MediaPlaybackService.ACTION_SLEEP_TIMER_EXPIRED)
                        .putExtra(MediaPlaybackService.EXTRA_SLEEP_TIMER_TOKEN, "cross-link-token"),
                )

                assertEquals(
                    listOf("audioInterruption", "mediaAction", "sleepTimerExpired", "mediaAction"),
                    dispatched.map { it.eventName },
                )
                assertEquals(100L, dispatched[0].payload.getLong("seq"))
                assertEquals("next", dispatched[1].payload.getString("action"))
                assertEquals("cross-link-token", dispatched[2].payload.getString("token"))
                assertEquals("pause", dispatched[3].payload.getString("action"))

                // 2. After detach + destroy reset: service callbacks must no longer reach the handler.
                handler.detachServiceListeners()
                handler.resetStateOnDestroy()

                service.onAudioInterruptionObserved(interruption.copy(seq = 101L, active = false, phase = AudioInterruptionPhase.ENDED))
                service.controlActionReceiver.onReceive(null, RecordingIntent(MediaPlaybackService.ACTION_NEXT))

                assertEquals(4, dispatched.size)
                assertTrue(service.isStopping)
            } finally {
                runtime.shutdownExecutors()
            }
        }
}
