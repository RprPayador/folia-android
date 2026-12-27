package top.izuna.foliamajor.android.media

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.FoliaAndroidPlugin

class AudioInterruptionObserverTest {

    @After
    fun tearDown() {
        MediaPlaybackService.actionListener = null
        MediaPlaybackService.audioInterruptionListener = null
        MediaPlaybackService.activeInstance = null
        MediaPlaybackService.resetCloseDismissal()
    }

    @Test
    fun policyClassifiesCallModesAndExcludesMediaUsageFromSelfTriggering() {
        assertFalse(AudioInterruptionPolicy.isInterruptionAudioMode(0)) // MODE_NORMAL
        assertTrue(AudioInterruptionPolicy.isInterruptionAudioMode(1))  // MODE_RINGTONE
        assertTrue(AudioInterruptionPolicy.isInterruptionAudioMode(2))  // MODE_IN_CALL
        assertTrue(AudioInterruptionPolicy.isInterruptionAudioMode(3))  // MODE_IN_COMMUNICATION
        assertTrue(AudioInterruptionPolicy.isInterruptionAudioMode(4))  // MODE_CALL_SCREENING

        // WebView's own <audio> uses USAGE_MEDIA (1) and must never self-trigger.
        assertFalse(AudioInterruptionPolicy.isExternalInterruptionUsage(1))
        assertFalse(AudioInterruptionPolicy.isExternalInterruptionUsage(0))
        assertFalse(AudioInterruptionPolicy.isExternalInterruptionUsage(14))

        // Calls, alarms, ringtones, navigation, assistant are external interruptions.
        assertTrue(AudioInterruptionPolicy.isExternalInterruptionUsage(2))
        assertTrue(AudioInterruptionPolicy.isExternalInterruptionUsage(4))
        assertTrue(AudioInterruptionPolicy.isExternalInterruptionUsage(6))
        assertTrue(AudioInterruptionPolicy.isExternalInterruptionUsage(12))
        assertTrue(AudioInterruptionPolicy.isExternalInterruptionUsage(16))
    }

    @Test
    fun policyDifferentiatesTransientInterruptionGraceFromExplicitPauseGrace() {
        val defaultGrace = MediaPlaybackService.LOCK_RELEASE_GRACE_MS
        val transientGrace = MediaPlaybackService.TRANSIENT_INTERRUPTION_LOCK_GRACE_MS
        assertTrue(transientGrace > defaultGrace)

        assertEquals(
            defaultGrace,
            AudioInterruptionPolicy.resolveLockReleaseGraceMs(
                pausedByExternalInterruption = false,
                defaultGraceMs = defaultGrace,
                transientInterruptionGraceMs = transientGrace,
            ),
        )
        assertEquals(
            transientGrace,
            AudioInterruptionPolicy.resolveLockReleaseGraceMs(
                pausedByExternalInterruption = true,
                defaultGraceMs = defaultGrace,
                transientInterruptionGraceMs = transientGrace,
            ),
        )
    }

    @Test
    fun trackerDeduplicatesTransitionsAndEmitsBecomingNoisy() {
        var now = 1000L
        var localSeq = 0L
        val tracker = AudioInterruptionTracker(
            clock = { now },
            nextSeq = { ++localSeq },
            serviceGeneration = 1L,
        )

        // Normal mode when already idle -> no transition
        assertNull(tracker.onAudioModeChanged(0))
        assertFalse(tracker.isExternalInterruptionActive())

        // Incoming call begins
        now = 2000L
        val began = tracker.onAudioModeChanged(2)
        assertNotNull(began)
        assertEquals(1L, began!!.seq)
        assertEquals(1L, began.serviceGeneration)
        assertTrue(began.active)
        assertEquals(AudioInterruptionPhase.BEGAN, began.phase)
        assertEquals(AudioInterruptionKind.CALL, began.kind)
        assertTrue(tracker.isExternalInterruptionActive())

        // Duplicate call mode -> deduplicated
        assertNull(tracker.onAudioModeChanged(3))

        // Call ends
        now = 3000L
        val ended = tracker.onAudioModeChanged(0)
        assertNotNull(ended)
        assertEquals(2L, ended!!.seq)
        assertEquals(1L, ended.serviceGeneration)
        assertFalse(ended.active)
        assertEquals(AudioInterruptionPhase.ENDED, ended.phase)
        assertEquals(AudioInterruptionKind.CALL, ended.kind)
        assertFalse(tracker.isExternalInterruptionActive())

        // Media-only playback config does not trigger external interruption
        assertNull(tracker.onExternalPlaybackUsagesChanged(listOf(1)))
        assertFalse(tracker.isExternalInterruptionActive())

        // Alarm playback triggers external interruption
        now = 4000L
        val alarmBegan = tracker.onExternalPlaybackUsagesChanged(listOf(1, 4))
        assertNotNull(alarmBegan)
        assertEquals(3L, alarmBegan!!.seq)
        assertTrue(alarmBegan.active)
        assertEquals(AudioInterruptionKind.EXTERNAL_PLAYBACK, alarmBegan.kind)

        // Becoming noisy emits one-shot NOISY event
        now = 5000L
        val noisy = tracker.onBecomingNoisy()
        assertEquals(4L, noisy.seq)
        assertEquals(1L, noisy.serviceGeneration)
        assertEquals(AudioInterruptionPhase.NOISY, noisy.phase)
        assertEquals(AudioInterruptionKind.BECOMING_NOISY, noisy.kind)
    }

    @Test
    fun processLevelSequenceIsStrictlyMonotonicAcrossRecreatedTrackersAndObservers() {
        val tracker1 = AudioInterruptionTracker(serviceGeneration = 1L)
        val tracker2 = AudioInterruptionTracker(serviceGeneration = 2L)

        val e1 = tracker1.onBecomingNoisy()
        val e2 = tracker2.onBecomingNoisy()
        assertEquals(1L, e1.serviceGeneration)
        assertEquals(2L, e2.serviceGeneration)
        assertTrue("Expected seq to keep increasing across tracker instances", e2.seq > e1.seq)

        val observerEvents = mutableListOf<AudioInterruptionEvent>()
        val observer1 = AudioInterruptionObserver(
            context = null,
            mainHandler = null,
            serviceGeneration = 10L,
            onEvent = { observerEvents.add(it) },
        )
        val observer2 = AudioInterruptionObserver(
            context = null,
            mainHandler = null,
            serviceGeneration = 11L,
            onEvent = { observerEvents.add(it) },
        )

        val o1 = observer1.recordBecomingNoisy()
        val o2 = observer2.recordBecomingNoisy()
        assertEquals(10L, o1.serviceGeneration)
        assertEquals(11L, o2.serviceGeneration)
        assertTrue("Expected seq to keep increasing across observer instances", o1.seq > e2.seq)
        assertTrue("Expected seq to keep increasing across recreated observers", o2.seq > o1.seq)
    }

    @Test
    fun becomingNoisyDuringBufferingEmitsEventAndPausesWithoutClaimingAudioFocus() {
        assertFalse(MediaPlaybackService.MANAGES_NATIVE_AUDIO_FOCUS)
        val fieldNames = MediaPlaybackService::class.java.declaredFields.map { it.name }.toSet()
        assertFalse(fieldNames.contains("audioFocusRequest"))
        assertFalse(fieldNames.contains("audioFocusListener"))

        val dispatchedActions = mutableListOf<String>()
        val dispatchedInterruptions = mutableListOf<AudioInterruptionEvent>()
        MediaPlaybackService.actionListener = { action, _, _ -> dispatchedActions.add(action) }
        MediaPlaybackService.audioInterruptionListener = { event -> dispatchedInterruptions.add(event) }

        fun createTestService(): MediaPlaybackService = object : MediaPlaybackService() {
            override fun currentElapsedRealtimeMs(): Long = 10_000L
            override fun performSetPlaybackState(state: android.support.v4.media.session.PlaybackStateCompat) {}
            override fun performSetMetadata(metadata: android.support.v4.media.MediaMetadataCompat) {}
            override fun performBuildNotification(): android.app.Notification = android.app.Notification()
            override fun performStartForeground(notification: android.app.Notification) {}
            override fun performNotify(notification: android.app.Notification) {}
            override fun performDetachForeground() {}
            override fun performStopForeground() {}
            override fun performCancelNotification() {}
            override fun acquireLocks() {}
            override fun releaseLocks() {}
            override fun registerNoisyReceiver() {}
            override fun unregisterNoisyReceiver() {}
            override fun postDelayedOnMain(task: Runnable, delayMs: Long) {}
            override fun removeMainCallback(task: Runnable) {}
        }

        // Track is buffering/loading (isPlaying = false, isBuffering = true)
        val service1 = createTestService()
        service1.isPlaying = false
        service1.isBuffering = true
        service1.handleBecomingNoisyBroadcast()

        // Second fallback trigger on a recreated service instance must have strictly higher seq and generation
        val service2 = createTestService()
        service2.isPlaying = true
        service2.isBuffering = false
        service2.handleBecomingNoisyBroadcast()

        assertEquals(2, dispatchedInterruptions.size)
        assertEquals(AudioInterruptionPhase.NOISY, dispatchedInterruptions[0].phase)
        assertEquals(AudioInterruptionKind.BECOMING_NOISY, dispatchedInterruptions[0].kind)
        assertTrue(dispatchedInterruptions[0].serviceGeneration > 0L)
        assertTrue(dispatchedInterruptions[1].serviceGeneration > dispatchedInterruptions[0].serviceGeneration)
        assertTrue(
            "Fallback becoming noisy seq must increment instead of hardcoding 1L",
            dispatchedInterruptions[1].seq > dispatchedInterruptions[0].seq,
        )
        assertEquals(listOf("pause", "pause"), dispatchedActions)

        val script = FoliaAndroidPlugin.buildAudioInterruptionDispatchScript(dispatchedInterruptions[0])
        assertTrue(script.contains(FoliaAndroidPlugin.AUDIO_INTERRUPTION_BROWSER_EVENT))
        assertTrue(script.contains("\"becoming_noisy\""))
        assertTrue(script.contains("\"serviceGeneration\":${dispatchedInterruptions[0].serviceGeneration}"))
    }

    @Test
    fun concurrentMediaPlaybackTriggersConflictWithoutSelfTriggeringOnSingleMediaOrAutoResuming() {
        assertFalse(AudioInterruptionPolicy.isExternalInterruptionUsage(1))
        assertFalse(AudioInterruptionPolicy.isExternalMediaConflict(activeMediaConfigCount = 1, isAppPlaybackActive = true))
        assertTrue(AudioInterruptionPolicy.isExternalMediaConflict(activeMediaConfigCount = 2, isAppPlaybackActive = true))
        assertTrue(AudioInterruptionPolicy.isExternalMediaConflict(activeMediaConfigCount = 1, isAppPlaybackActive = false))
        assertTrue(AudioInterruptionPolicy.isExternalMediaConflict(activeMediaConfigCount = 0, isAppPlaybackActive = false, isMusicActive = true))

        var localSeq = 0L
        val tracker = AudioInterruptionTracker(
            clock = { 5000L },
            nextSeq = { ++localSeq },
            serviceGeneration = 3L,
        )

        // Single USAGE_MEDIA while our app is playing must never self-trigger.
        assertNull(tracker.onMediaPlaybackConfigsChanged(listOf(1), isAppPlaybackActive = true))
        assertFalse(tracker.isExternalInterruptionActive())

        // Concurrent USAGE_MEDIA (two active media configs) triggers one-shot CONFLICT event.
        val conflict = tracker.onMediaPlaybackConfigsChanged(listOf(1, 1), isAppPlaybackActive = true)
        assertNotNull(conflict)
        assertEquals(AudioInterruptionPhase.CONFLICT, conflict!!.phase)
        assertEquals(AudioInterruptionKind.EXTERNAL_MEDIA_CONFLICT, conflict.kind)
        assertFalse(conflict.active)
        assertEquals(3L, conflict.serviceGeneration)
        assertFalse(tracker.isExternalInterruptionActive())

        // Continued conflict is deduplicated.
        assertNull(tracker.onMediaPlaybackConfigsChanged(listOf(1, 1), isAppPlaybackActive = true))

        // When third-party media stops, no ENDED event is emitted (must not trigger auto-resume).
        assertNull(tracker.onMediaPlaybackConfigsChanged(emptyList(), isAppPlaybackActive = false))
    }

    @Test
    fun api26To30LinksPlaybackCallbackToAudioModeAndRunsBoundedPollingOnlyWhileActiveOrInterrupted() {
        var currentMode = 0
        var appPlaying = false
        val scheduledTasks = mutableListOf<Pair<Runnable, Long>>()
        val emittedEvents = mutableListOf<AudioInterruptionEvent>()

        val observer = object : AudioInterruptionObserver(
            context = null,
            mainHandler = null,
            sdkIntProvider = { 29 },
            serviceGeneration = 7L,
            isAppPlaybackActive = { appPlaying },
            legacyModePollIntervalMs = 1_000L,
            onEvent = { emittedEvents.add(it) },
        ) {
            override fun hasAudioManager(): Boolean = true
            override fun readCurrentAudioMode(): Int = currentMode
            override fun registerPlaybackCallbackApi26() {}
            override fun unregisterPlaybackCallbackApi26() {}
            override fun postDelayedOnMain(task: Runnable, delayMs: Long): Boolean {
                scheduledTasks.add(task to delayMs)
                return true
            }

            override fun removeMainCallback(task: Runnable) {
                scheduledTasks.removeAll { it.first === task }
            }
        }

        // Starting while idle must not schedule background polling.
        observer.start()
        assertTrue(scheduledTasks.isEmpty())

        // Becoming active starts bounded 1000ms polling.
        appPlaying = true
        observer.syncLegacyModePolling()
        assertEquals(1, scheduledTasks.size)
        assertEquals(1_000L, scheduledTasks[0].second)

        // Incoming call detected on polling tick emits BEGAN and keeps polling while interrupted even if app pauses.
        currentMode = 2
        val tick1 = scheduledTasks.removeAt(0).first
        tick1.run()
        assertEquals(1, emittedEvents.size)
        assertEquals(AudioInterruptionPhase.BEGAN, emittedEvents[0].phase)
        assertEquals(AudioInterruptionKind.CALL, emittedEvents[0].kind)
        assertEquals(7L, emittedEvents[0].serviceGeneration)
        assertEquals(1, scheduledTasks.size)

        appPlaying = false
        observer.syncLegacyModePolling()
        assertEquals(1, scheduledTasks.size)

        // Call ends on next polling tick -> emits ENDED and immediately stops polling because app is idle.
        currentMode = 0
        val tick2 = scheduledTasks.removeAt(0).first
        tick2.run()
        assertEquals(2, emittedEvents.size)
        assertEquals(AudioInterruptionPhase.ENDED, emittedEvents[1].phase)
        assertEquals(AudioInterruptionKind.CALL, emittedEvents[1].kind)
        assertTrue("Expected polling to stop when idle after interruption ends", scheduledTasks.isEmpty())

        // PlaybackConfigChanged on API 26-30 links directly to pollAudioMode().
        currentMode = 2
        observer.handlePlaybackUsagesChanged(emptyList())
        assertEquals(3, emittedEvents.size)
        assertEquals(AudioInterruptionPhase.BEGAN, emittedEvents[2].phase)
        assertEquals(AudioInterruptionKind.CALL, emittedEvents[2].kind)
        assertEquals(1, scheduledTasks.size)

        // stop() must remove all pending polling tasks.
        observer.stop()
        assertTrue("Expected stop() to clear all scheduled polling callbacks", scheduledTasks.isEmpty())
        assertFalse(observer.shouldRunLegacyModePolling())
    }
}
