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
        val dispatchTimeline = mutableListOf<String>()
        MediaPlaybackService.actionListener = { action, _, _ ->
            dispatchedActions.add(action)
            dispatchTimeline.add("action:$action")
        }
        MediaPlaybackService.audioInterruptionListener = { event ->
            dispatchedInterruptions.add(event)
            dispatchTimeline.add("interruption:${event.kind.name}")
        }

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
        assertEquals(
            listOf(
                "interruption:BECOMING_NOISY",
                "action:pause",
                "interruption:BECOMING_NOISY",
                "action:pause",
            ),
            dispatchTimeline,
        )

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
        assertFalse(AudioInterruptionPolicy.isExternalMediaConflict(activeMediaConfigCount = 0, isAppPlaybackActive = false, isMusicActive = true))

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

    @Test
    fun dualDeckStreamQuotaAllowsTwoOwnStreamsAndDetectsThirdPartyOverflow() {
        assertFalse(
            AudioInterruptionPolicy.isExternalMediaConflict(
                activeMediaConfigCount = 2,
                isAppPlaybackActive = true,
                expectedAppMediaStreamCount = AudioInterruptionPolicy.DUAL_DECK_APP_MEDIA_STREAM_QUOTA,
            ),
        )
        assertTrue(
            AudioInterruptionPolicy.isExternalMediaConflict(
                activeMediaConfigCount = 3,
                isAppPlaybackActive = true,
                expectedAppMediaStreamCount = AudioInterruptionPolicy.DUAL_DECK_APP_MEDIA_STREAM_QUOTA,
            ),
        )

        var now = 10_000L
        var localSeq = 0L
        val tracker = AudioInterruptionTracker(
            clock = { now },
            nextSeq = { ++localSeq },
            serviceGeneration = 5L,
        )

        // Two USAGE_MEDIA configs while dual-deck quota is 2 must NOT trigger conflict.
        assertNull(
            tracker.onMediaPlaybackConfigsChanged(
                activeUsages = listOf(1, 1),
                isAppPlaybackActive = true,
                expectedAppMediaStreamCount = AudioInterruptionPolicy.DUAL_DECK_APP_MEDIA_STREAM_QUOTA,
            ),
        )

        // Third concurrent USAGE_MEDIA config exceeds dual-deck quota -> triggers single CONFLICT.
        val conflict = tracker.onMediaPlaybackConfigsChanged(
            activeUsages = listOf(1, 1, 1),
            isAppPlaybackActive = true,
            expectedAppMediaStreamCount = AudioInterruptionPolicy.DUAL_DECK_APP_MEDIA_STREAM_QUOTA,
        )
        assertNotNull(conflict)
        assertEquals(AudioInterruptionPhase.CONFLICT, conflict!!.phase)
        assertEquals(AudioInterruptionKind.EXTERNAL_MEDIA_CONFLICT, conflict.kind)
    }

    @Test
    fun trackerSeparatesPersistentInterruptionSnapshotFromOneShotConflictAndNoisyPulses() {
        var now = 1_000L
        var localSeq = 0L
        val tracker = AudioInterruptionTracker(
            clock = { now },
            nextSeq = { ++localSeq },
            serviceGeneration = 9L,
        )

        // Idle initially.
        assertEquals(AudioInterruptionPhase.IDLE, tracker.currentEvent().phase)
        assertEquals(AudioInterruptionKind.NONE, tracker.currentEvent().kind)

        // Emitting CONFLICT while idle must NOT overwrite currentEvent() snapshot.
        now = 2_000L
        val conflict = tracker.onMediaPlaybackConfigsChanged(listOf(1), isAppPlaybackActive = false)
        assertNotNull(conflict)
        assertEquals(AudioInterruptionPhase.CONFLICT, conflict!!.phase)
        assertEquals(AudioInterruptionPhase.IDLE, tracker.currentEvent().phase)
        assertEquals(AudioInterruptionKind.NONE, tracker.currentEvent().kind)

        // Emitting NOISY while idle must NOT overwrite currentEvent() snapshot.
        now = 3_000L
        val noisy = tracker.onBecomingNoisy()
        assertEquals(AudioInterruptionPhase.NOISY, noisy.phase)
        assertEquals(AudioInterruptionPhase.IDLE, tracker.currentEvent().phase)
        assertEquals(AudioInterruptionKind.NONE, tracker.currentEvent().kind)

        // Call begins -> persistent snapshot updates to BEGAN/CALL.
        now = 4_000L
        val callBegan = tracker.onAudioModeChanged(2)
        assertNotNull(callBegan)
        assertEquals(AudioInterruptionPhase.BEGAN, tracker.currentEvent().phase)
        assertEquals(AudioInterruptionKind.CALL, tracker.currentEvent().kind)
        assertTrue(tracker.currentEvent().active)

        // NOISY during call still leaves persistent snapshot at BEGAN/CALL.
        now = 5_000L
        tracker.onBecomingNoisy()
        assertEquals(AudioInterruptionPhase.BEGAN, tracker.currentEvent().phase)
        assertEquals(AudioInterruptionKind.CALL, tracker.currentEvent().kind)
        assertTrue(tracker.currentEvent().active)

        // Call ends -> persistent snapshot updates to ENDED/CALL.
        now = 6_000L
        val callEnded = tracker.onAudioModeChanged(0)
        assertNotNull(callEnded)
        assertEquals(AudioInterruptionPhase.ENDED, tracker.currentEvent().phase)
        assertEquals(AudioInterruptionKind.CALL, tracker.currentEvent().kind)
        assertFalse(tracker.currentEvent().active)
    }

    @Test
    fun observerSuppressesConflictDuringPauseDrainAndPostCallResumeGraceAndDebouncesRealConflicts() {
        var nowMs = 10_000L
        var appPlaying = false
        var expectedStreams = 1
        var musicActive = false
        var currentMode = 0
        val scheduledTasks = mutableListOf<Pair<Runnable, Long>>()
        val emittedEvents = mutableListOf<AudioInterruptionEvent>()

        val observer = object : AudioInterruptionObserver(
            context = null,
            mainHandler = null,
            sdkIntProvider = { 33 },
            serviceGeneration = 12L,
            isAppPlaybackActive = { appPlaying },
            expectedAppMediaStreamCount = { expectedStreams },
            clock = { nowMs },
            onEvent = { emittedEvents.add(it) },
        ) {
            override fun hasAudioManager(): Boolean = true
            override fun readCurrentAudioMode(): Int = currentMode
            override fun isMusicActive(): Boolean = musicActive
            override fun registerModeChangedListenerApi31() {}
            override fun unregisterModeChangedListenerApi31() {}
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

        // 1. Pause drain grace suppresses draining USAGE_MEDIA + isMusicActive while !appPlaying,
        // scheduling only the pause-grace expiry recheck (and NOT a 200ms conflict confirm timer).
        observer.markPauseDrainGrace(2_000L)
        assertEquals(1, scheduledTasks.size)
        assertEquals(2_000L, scheduledTasks[0].second)
        musicActive = true
        observer.handlePlaybackUsagesChanged(listOf(1))
        assertTrue("Expected no conflict during pause drain grace", emittedEvents.isEmpty())
        assertEquals("Expected no conflict confirm timer during pause drain grace", 1, scheduledTasks.size)
        assertEquals(2_000L, scheduledTasks[0].second)

        // 2. Call ends -> automatically opens start-sync grace so WebView AudioTrack starting before
        // updateMediaState(isPlaying=true) does not false-trigger conflict (and cancels pause recheck).
        nowMs = 20_000L
        currentMode = 2
        observer.pollAudioMode()
        assertEquals(1, emittedEvents.size)
        assertEquals(AudioInterruptionPhase.BEGAN, emittedEvents[0].phase)

        nowMs = 25_000L
        currentMode = 0
        observer.pollAudioMode()
        assertEquals(2, emittedEvents.size)
        assertEquals(AudioInterruptionPhase.ENDED, emittedEvents[1].phase)
        assertTrue("Expected start-sync grace to cancel pending pause-grace recheck", scheduledTasks.isEmpty())

        // AudioTrack starts 200ms after call ended while appPlaying is still false.
        nowMs = 25_200L
        musicActive = true
        observer.handlePlaybackUsagesChanged(listOf(1))
        assertEquals(2, emittedEvents.size)
        assertTrue(scheduledTasks.isEmpty())

        // 3. Normal foreground start outside grace: AudioTrack starts before updateMediaState(isPlaying=true).
        // Conflict confirmation is debounced at 600ms, and cancelled as soon as appPlaying flips true.
        nowMs = 30_000L
        musicActive = true
        observer.handlePlaybackUsagesChanged(listOf(1))
        assertEquals(2, emittedEvents.size)
        assertEquals(1, scheduledTasks.size)
        assertEquals(AudioInterruptionObserver.CONFLICT_CONFIRM_DEBOUNCE_MS, scheduledTasks[0].second)
        assertEquals(600L, scheduledTasks[0].second)

        appPlaying = true
        observer.onAppPlaybackStateChanged(isActive = true)
        assertTrue("Expected pending conflict confirm to be cancelled once app becomes active", scheduledTasks.isEmpty())
        assertEquals(2, emittedEvents.size)

        // 4. Real third-party media player while paused outside grace: confirmed after 600ms debounce once.
        appPlaying = false
        nowMs = 40_000L
        musicActive = true
        observer.handlePlaybackUsagesChanged(listOf(1))
        assertEquals(2, emittedEvents.size)
        assertEquals(1, scheduledTasks.size)
        assertEquals(AudioInterruptionObserver.CONFLICT_CONFIRM_DEBOUNCE_MS, scheduledTasks[0].second)

        nowMs += AudioInterruptionObserver.CONFLICT_CONFIRM_DEBOUNCE_MS
        val confirmTask = scheduledTasks.removeAt(0).first
        confirmTask.run()
        assertEquals(3, emittedEvents.size)
        assertEquals(AudioInterruptionPhase.CONFLICT, emittedEvents[2].phase)
        assertEquals(AudioInterruptionKind.EXTERNAL_MEDIA_CONFLICT, emittedEvents[2].kind)
        // Snapshot still reflects persistent ENDED/CALL, NOT CONFLICT.
        assertEquals(AudioInterruptionPhase.ENDED, observer.currentEvent().phase)
        assertEquals(AudioInterruptionKind.CALL, observer.currentEvent().kind)
    }

    @Test
    fun mediaPlaybackServiceWiresPauseDrainGraceAndDualDeckQuotaWithoutNativeAudioFocus() {
        assertFalse(MediaPlaybackService.MANAGES_NATIVE_AUDIO_FOCUS)
        var elapsedNowMs = 5_000L
        var wallNowMs = 50_000L
        val emittedEvents = mutableListOf<AudioInterruptionEvent>()
        val scheduledTasks = mutableListOf<Pair<Runnable, Long>>()
        MediaPlaybackService.actionListener = { _, _, _ -> }

        val service = object : MediaPlaybackService() {
            override fun currentElapsedRealtimeMs(): Long = elapsedNowMs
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

        val observer = object : AudioInterruptionObserver(
            context = null,
            mainHandler = null,
            sdkIntProvider = { 33 },
            serviceGeneration = service.serviceGeneration,
            isAppPlaybackActive = { service.isPlaybackActive },
            expectedAppMediaStreamCount = { service.expectedAppMediaStreamCount() },
            clock = { wallNowMs },
            onEvent = { emittedEvents.add(it) },
        ) {
            override fun hasAudioManager(): Boolean = true
            override fun isMusicActive(): Boolean = true
            override fun postDelayedOnMain(task: Runnable, delayMs: Long): Boolean {
                scheduledTasks.add(task to delayMs)
                return true
            }

            override fun removeMainCallback(task: Runnable) {
                scheduledTasks.removeAll { it.first === task }
            }
        }
        service.audioInterruptionObserver = observer

        // Dual-deck playback reported via updateMediaState allows two concurrent USAGE_MEDIA streams.
        service.applyStateUpdate(
            MediaPlaybackStateSnapshot(
                title = "Track A",
                artist = "Artist",
                album = "Album",
                coverUrl = "",
                isPlaying = true,
                durationMs = 180_000L,
                positionMs = 10_000L,
                mediaId = "track-a",
                activeMediaStreamCount = 2,
            ),
        )
        assertEquals(2, service.expectedAppMediaStreamCount())
        observer.handlePlaybackUsagesChanged(listOf(1, 1))
        assertTrue(emittedEvents.isEmpty())
        assertTrue(scheduledTasks.isEmpty())

        // Transitioning directly from active dual-deck playback to Track B keeps dual-deck grace for 3s.
        elapsedNowMs = 6_000L
        service.applyStateUpdate(
            MediaPlaybackStateSnapshot(
                title = "Track B",
                artist = "Artist",
                album = "Album",
                coverUrl = "",
                isPlaying = true,
                durationMs = 200_000L,
                positionMs = 0L,
                mediaId = "track-b",
                activeMediaStreamCount = 1,
            ),
        )
        assertEquals(2, service.expectedAppMediaStreamCount())
        observer.handlePlaybackUsagesChanged(listOf(1, 1))
        assertTrue(emittedEvents.isEmpty())

        // After dual-deck grace expires, a single-deck track switch keeps quota at 1 and detects concurrent external media.
        elapsedNowMs = 10_000L
        wallNowMs = 55_000L
        service.applyStateUpdate(
            MediaPlaybackStateSnapshot(
                title = "Track C",
                artist = "Artist",
                album = "Album",
                coverUrl = "",
                isPlaying = true,
                durationMs = 210_000L,
                positionMs = 0L,
                mediaId = "track-c",
                activeMediaStreamCount = 1,
            ),
        )
        assertEquals(1, service.expectedAppMediaStreamCount())
        observer.handlePlaybackUsagesChanged(listOf(1, 1))
        assertEquals(1, scheduledTasks.size)
        assertEquals(AudioInterruptionObserver.CONFLICT_CONFIRM_DEBOUNCE_MS, scheduledTasks[0].second)
        wallNowMs += AudioInterruptionObserver.CONFLICT_CONFIRM_DEBOUNCE_MS
        scheduledTasks.removeAt(0).first.run()
        assertEquals(1, emittedEvents.size)
        assertEquals(AudioInterruptionPhase.CONFLICT, emittedEvents[0].phase)
        assertEquals(AudioInterruptionKind.EXTERNAL_MEDIA_CONFLICT, emittedEvents[0].kind)

        // Notification pause enters pause-drain grace before flipping isPlaying=false, suppressing drain false conflict
        // while scheduling only the 2000ms pause-grace expiry recheck.
        service.handleControlAction("pause")
        assertFalse(service.isPlaybackActive)
        assertTrue(observer.isInConflictTransitionGrace(wallNowMs))
        assertEquals(1, scheduledTasks.size)
        assertEquals(AudioInterruptionObserver.PAUSE_DRAIN_CONFLICT_GRACE_MS, scheduledTasks[0].second)
        observer.handlePlaybackUsagesChanged(listOf(1))
        assertEquals(1, emittedEvents.size)
        assertEquals(1, scheduledTasks.size)
    }

    @Test
    fun pauseDrainGracePreservesHighConfidenceConflictAndRechecksSteadyExternalMediaOnExpiry() {
        var nowMs = 10_000L
        var appPlaying = true
        var musicActive = true
        var livePlaybackUsages: List<Int> = listOf(1, 1)
        val scheduledTasks = mutableListOf<Pair<Runnable, Long>>()
        val emittedEvents = mutableListOf<AudioInterruptionEvent>()

        val observer = object : AudioInterruptionObserver(
            context = null,
            mainHandler = null,
            sdkIntProvider = { 33 },
            serviceGeneration = 20L,
            isAppPlaybackActive = { appPlaying },
            expectedAppMediaStreamCount = { 1 },
            clock = { nowMs },
            onEvent = { emittedEvents.add(it) },
        ) {
            override fun hasAudioManager(): Boolean = true
            override fun isMusicActive(): Boolean = musicActive
            override fun readCurrentPlaybackUsages(): List<Int> = livePlaybackUsages
            override fun registerModeChangedListenerApi31() {}
            override fun unregisterModeChangedListenerApi31() {}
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

        // Case 1: Third-party USAGE_MEDIA overlaps single-track playback -> 600ms confirm scheduled.
        // WebView pauses and invokes markPauseDrainGrace() before 600ms elapses; high-confidence conflict
        // (activeMediaConfigCount=2 > allowedStreams=1) MUST be preserved instead of cancelled.
        observer.handlePlaybackUsagesChanged(listOf(1, 1))
        assertEquals(1, scheduledTasks.size)
        assertEquals(AudioInterruptionObserver.CONFLICT_CONFIRM_DEBOUNCE_MS, scheduledTasks[0].second)

        nowMs += 50L
        appPlaying = false
        observer.markPauseDrainGrace(AudioInterruptionObserver.PAUSE_DRAIN_CONFLICT_GRACE_MS)
        assertEquals(
            "Expected both pending conflict confirm and 2000ms grace-expiry recheck",
            2,
            scheduledTasks.size,
        )
        assertEquals(AudioInterruptionObserver.CONFLICT_CONFIRM_DEBOUNCE_MS, scheduledTasks[0].second)
        assertEquals(AudioInterruptionObserver.PAUSE_DRAIN_CONFLICT_GRACE_MS, scheduledTasks[1].second)

        // Confirm timer fires at 600ms while still inside pause-drain grace -> emits CONFLICT immediately.
        nowMs += AudioInterruptionObserver.CONFLICT_CONFIRM_DEBOUNCE_MS - 50L
        scheduledTasks.removeAt(0).first.run()
        assertEquals(1, emittedEvents.size)
        assertEquals(AudioInterruptionPhase.CONFLICT, emittedEvents[0].phase)
        assertEquals(AudioInterruptionKind.EXTERNAL_MEDIA_CONFLICT, emittedEvents[0].kind)

        // Grace-expiry recheck fires at +2000ms while third-party is still playing -> schedules debounce,
        // and confirming still deduplicates with no duplicate pulse.
        nowMs += AudioInterruptionObserver.PAUSE_DRAIN_CONFLICT_GRACE_MS
        livePlaybackUsages = listOf(1)
        scheduledTasks.removeAt(0).first.run()
        assertEquals(1, emittedEvents.size)
        assertEquals(1, scheduledTasks.size)
        assertEquals(AudioInterruptionObserver.CONFLICT_CONFIRM_DEBOUNCE_MS, scheduledTasks[0].second)
        nowMs += AudioInterruptionObserver.CONFLICT_CONFIRM_DEBOUNCE_MS
        scheduledTasks.removeAt(0).first.run()
        assertEquals(1, emittedEvents.size)

        // Case 2: App resumes (clears conflict state), then WebView pauses BEFORE onPlaybackConfigChanged reports overlap.
        // Third-party plays steadily as a single USAGE_MEDIA stream with no further callbacks after grace expires.
        appPlaying = true
        observer.onAppPlaybackStateChanged(isActive = true)
        assertTrue(scheduledTasks.isEmpty())

        nowMs = 30_000L
        appPlaying = false
        livePlaybackUsages = listOf(1)
        musicActive = true
        observer.handlePlaybackUsagesChanged(emptyList())
        observer.markPauseDrainGrace(AudioInterruptionObserver.PAUSE_DRAIN_CONFLICT_GRACE_MS)
        assertEquals(1, scheduledTasks.size)
        assertEquals(AudioInterruptionObserver.PAUSE_DRAIN_CONFLICT_GRACE_MS, scheduledTasks[0].second)

        // During grace, single USAGE_MEDIA stream is suppressed.
        nowMs = 30_500L
        observer.handlePlaybackUsagesChanged(listOf(1))
        assertEquals(1, emittedEvents.size)
        assertEquals(1, scheduledTasks.size)

        // When grace expires with no new callbacks, recheck reads live configs and schedules 600ms debounce first.
        nowMs = 32_000L
        scheduledTasks.removeAt(0).first.run()
        assertEquals(1, emittedEvents.size)
        assertEquals(1, scheduledTasks.size)
        assertEquals(AudioInterruptionObserver.CONFLICT_CONFIRM_DEBOUNCE_MS, scheduledTasks[0].second)

        // After debounce elapses with third-party media still active, emits CONFLICT once.
        nowMs += AudioInterruptionObserver.CONFLICT_CONFIRM_DEBOUNCE_MS
        scheduledTasks.removeAt(0).first.run()
        assertEquals(2, emittedEvents.size)
        assertEquals(AudioInterruptionPhase.CONFLICT, emittedEvents[1].phase)
        assertEquals(AudioInterruptionKind.EXTERNAL_MEDIA_CONFLICT, emittedEvents[1].kind)
    }

    @Test
    fun pauseGraceRecheckIsCancelledWhenAppResumesOrObserverStops() {
        var nowMs = 50_000L
        var appPlaying = false
        val scheduledTasks = mutableListOf<Pair<Runnable, Long>>()
        val emittedEvents = mutableListOf<AudioInterruptionEvent>()

        val observer = object : AudioInterruptionObserver(
            context = null,
            mainHandler = null,
            sdkIntProvider = { 33 },
            serviceGeneration = 21L,
            isAppPlaybackActive = { appPlaying },
            expectedAppMediaStreamCount = { 1 },
            clock = { nowMs },
            onEvent = { emittedEvents.add(it) },
        ) {
            override fun hasAudioManager(): Boolean = true
            override fun isMusicActive(): Boolean = true
            override fun readCurrentPlaybackUsages(): List<Int> = listOf(1)
            override fun registerModeChangedListenerApi31() {}
            override fun unregisterModeChangedListenerApi31() {}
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

        observer.start()
        observer.markPauseDrainGrace(2_000L)
        assertEquals(1, scheduledTasks.size)

        // Resuming playback immediately cancels the pending recheck.
        appPlaying = true
        observer.onAppPlaybackStateChanged(isActive = true)
        assertTrue("Expected onAppPlaybackStateChanged(true) to cancel pause-grace recheck", scheduledTasks.isEmpty())

        // Stopping observer also cancels any pending pause-grace recheck.
        appPlaying = false
        observer.markPauseDrainGrace(2_000L)
        assertEquals(1, scheduledTasks.size)
        observer.stop()
        assertTrue("Expected stop() to cancel pause-grace recheck", scheduledTasks.isEmpty())
        assertTrue(emittedEvents.isEmpty())
    }

    @Test
    fun pauseGraceExpiryWithOnlyMusicActiveAndNoMediaConfigsDoesNotEmitConflict() {
        var nowMs = 60_000L
        val scheduledTasks = mutableListOf<Pair<Runnable, Long>>()
        val emittedEvents = mutableListOf<AudioInterruptionEvent>()

        val observer = object : AudioInterruptionObserver(
            context = null,
            mainHandler = null,
            sdkIntProvider = { 33 },
            serviceGeneration = 22L,
            isAppPlaybackActive = { false },
            expectedAppMediaStreamCount = { 1 },
            clock = { nowMs },
            onEvent = { emittedEvents.add(it) },
        ) {
            override fun hasAudioManager(): Boolean = true
            override fun isMusicActive(): Boolean = true
            override fun readCurrentPlaybackUsages(): List<Int> = emptyList()
            override fun postDelayedOnMain(task: Runnable, delayMs: Long): Boolean {
                scheduledTasks.add(task to delayMs)
                return true
            }

            override fun removeMainCallback(task: Runnable) {
                scheduledTasks.removeAll { it.first === task }
            }
        }

        observer.markPauseDrainGrace(AudioInterruptionObserver.PAUSE_DRAIN_CONFLICT_GRACE_MS)
        assertEquals(1, scheduledTasks.size)
        assertEquals(AudioInterruptionObserver.PAUSE_DRAIN_CONFLICT_GRACE_MS, scheduledTasks[0].second)

        nowMs += AudioInterruptionObserver.PAUSE_DRAIN_CONFLICT_GRACE_MS
        scheduledTasks.removeAt(0).first.run()
        assertTrue("Expected no conflict confirm timer when only isMusicActive is true", scheduledTasks.isEmpty())
        assertTrue("Expected no EXTERNAL_MEDIA_CONFLICT when activeMediaConfigCount is 0", emittedEvents.isEmpty())
    }

    @Test
    fun resumingWithinDebounceWindowCancelsPendingConflictAfterPauseGraceExpiry() {
        var nowMs = 70_000L
        var appPlaying = false
        val scheduledTasks = mutableListOf<Pair<Runnable, Long>>()
        val emittedEvents = mutableListOf<AudioInterruptionEvent>()

        val observer = object : AudioInterruptionObserver(
            context = null,
            mainHandler = null,
            sdkIntProvider = { 33 },
            serviceGeneration = 23L,
            isAppPlaybackActive = { appPlaying },
            expectedAppMediaStreamCount = { 1 },
            clock = { nowMs },
            onEvent = { emittedEvents.add(it) },
        ) {
            override fun hasAudioManager(): Boolean = true
            override fun isMusicActive(): Boolean = true
            override fun readCurrentPlaybackUsages(): List<Int> = listOf(1)
            override fun postDelayedOnMain(task: Runnable, delayMs: Long): Boolean {
                scheduledTasks.add(task to delayMs)
                return true
            }

            override fun removeMainCallback(task: Runnable) {
                scheduledTasks.removeAll { it.first === task }
            }
        }

        observer.markPauseDrainGrace(AudioInterruptionObserver.PAUSE_DRAIN_CONFLICT_GRACE_MS)
        assertEquals(1, scheduledTasks.size)

        // Grace expires while own WebView track is starting -> schedules 600ms debounce instead of emitting immediately.
        nowMs += AudioInterruptionObserver.PAUSE_DRAIN_CONFLICT_GRACE_MS
        scheduledTasks.removeAt(0).first.run()
        assertTrue("Expected no immediate CONFLICT on pause-grace recheck", emittedEvents.isEmpty())
        assertEquals(1, scheduledTasks.size)
        assertEquals(AudioInterruptionObserver.CONFLICT_CONFIRM_DEBOUNCE_MS, scheduledTasks[0].second)

        // App becomes active within the 600ms debounce window -> pending confirmation is cancelled with zero false conflict.
        nowMs += 300L
        appPlaying = true
        observer.onAppPlaybackStateChanged(isActive = true)
        assertTrue("Expected pending conflict confirm to be cancelled when playback resumes", scheduledTasks.isEmpty())
        assertTrue("Expected no EXTERNAL_MEDIA_CONFLICT when resuming within 600ms debounce", emittedEvents.isEmpty())
    }
}

class AudioInterruptionDeviceCallbackTest {
    @Test
    fun policyClassifiesRemovableExternalOutputDevicesAndChecksRemainingOutputs() {
        // Built-in outputs must never be classified as removable external output devices.
        assertFalse(AudioInterruptionPolicy.isRemovableExternalOutputDeviceType(0))  // TYPE_UNKNOWN
        assertFalse(AudioInterruptionPolicy.isRemovableExternalOutputDeviceType(1))  // TYPE_BUILTIN_EARPIECE
        assertFalse(AudioInterruptionPolicy.isRemovableExternalOutputDeviceType(2))  // TYPE_BUILTIN_SPEAKER
        assertFalse(AudioInterruptionPolicy.isRemovableExternalOutputDeviceType(18)) // TYPE_TELEPHONY
        assertFalse(AudioInterruptionPolicy.isRemovableExternalOutputDeviceType(24)) // TYPE_BUILTIN_SPEAKER_SAFE

        // Wired, Bluetooth, USB, hearing aid, and BLE external outputs must be recognized.
        assertTrue(AudioInterruptionPolicy.isRemovableExternalOutputDeviceType(3))   // TYPE_WIRED_HEADSET
        assertTrue(AudioInterruptionPolicy.isRemovableExternalOutputDeviceType(4))   // TYPE_WIRED_HEADPHONES
        assertTrue(AudioInterruptionPolicy.isRemovableExternalOutputDeviceType(7))   // TYPE_BLUETOOTH_SCO
        assertTrue(AudioInterruptionPolicy.isRemovableExternalOutputDeviceType(8))   // TYPE_BLUETOOTH_A2DP
        assertTrue(AudioInterruptionPolicy.isRemovableExternalOutputDeviceType(11))  // TYPE_USB_DEVICE
        assertTrue(AudioInterruptionPolicy.isRemovableExternalOutputDeviceType(22))  // TYPE_USB_HEADSET
        assertTrue(AudioInterruptionPolicy.isRemovableExternalOutputDeviceType(23))  // TYPE_HEARING_AID
        assertTrue(AudioInterruptionPolicy.isRemovableExternalOutputDeviceType(26))  // TYPE_BLE_HEADSET
        assertTrue(AudioInterruptionPolicy.isRemovableExternalOutputDeviceType(27))  // TYPE_BLE_SPEAKER

        // Removing the sole external output device triggers becoming noisy.
        assertTrue(
            AudioInterruptionPolicy.shouldTriggerBecomingNoisyOnOutputDevicesRemoved(
                removedOutputDeviceTypes = listOf(8),
                remainingOutputDeviceTypes = listOf(1, 2),
            ),
        )
        // Switching between two external headsets must not trigger becoming noisy while another remains connected.
        assertFalse(
            AudioInterruptionPolicy.shouldTriggerBecomingNoisyOnOutputDevicesRemoved(
                removedOutputDeviceTypes = listOf(8),
                remainingOutputDeviceTypes = listOf(2, 4),
            ),
        )
        assertFalse(
            AudioInterruptionPolicy.shouldTriggerBecomingNoisyOnOutputDevicesRemoved(
                removedOutputDeviceTypes = listOf(3),
                remainingOutputDeviceTypes = listOf(2, 26),
            ),
        )
        // Removing non-external devices never triggers becoming noisy.
        assertFalse(
            AudioInterruptionPolicy.shouldTriggerBecomingNoisyOnOutputDevicesRemoved(
                removedOutputDeviceTypes = listOf(2),
                remainingOutputDeviceTypes = emptyList(),
            ),
        )
    }

    @Test
    fun audioDeviceCallbackRegistersDetectsCallRouteHeadsetRemovalAndDeduplicatesNoisyWindow() {
        var nowMs = 80_000L
        var appPlaying = false
        var currentAudioMode = 0
        var deviceCallbackRegisteredCount = 0
        var deviceCallbackUnregisteredCount = 0
        val emittedEvents = mutableListOf<AudioInterruptionEvent>()

        val observer = object : AudioInterruptionObserver(
            context = null,
            mainHandler = null,
            sdkIntProvider = { 33 },
            serviceGeneration = 30L,
            isAppPlaybackActive = { appPlaying },
            clock = { nowMs },
            onEvent = { emittedEvents.add(it) },
        ) {
            override fun hasAudioManager(): Boolean = true
            override fun readCurrentAudioMode(): Int = currentAudioMode
            override fun registerAudioDeviceCallbackApi23() {
                deviceCallbackRegisteredCount++
            }

            override fun unregisterAudioDeviceCallbackApi23() {
                deviceCallbackUnregisteredCount++
            }
        }

        observer.start()
        assertEquals(1, deviceCallbackRegisteredCount)

        // Idle (neither playing nor in external interruption) -> removing headphones does not emit NOISY.
        assertFalse(observer.handleOutputDevicesRemoved(listOf(8), listOf(2)))
        assertTrue(emittedEvents.isEmpty())

        // Enter call mode (MODE_IN_CALL = 2): external interruption active while playback is paused.
        currentAudioMode = 2
        observer.pollAudioMode()
        assertEquals(1, emittedEvents.size)
        assertEquals(AudioInterruptionPhase.BEGAN, emittedEvents[0].phase)

        // Removing BT A2DP while wired headset is still attached -> must NOT emit NOISY.
        assertFalse(observer.handleOutputDevicesRemoved(listOf(8), listOf(2, 3)))
        assertEquals(1, emittedEvents.size)

        // Removing the last external headset during call route -> emits NOISY.
        nowMs += 1_000L
        assertTrue(observer.handleOutputDevicesRemoved(listOf(3), listOf(1, 2)))
        assertEquals(2, emittedEvents.size)
        val firstNoisy = emittedEvents[1]
        assertEquals(AudioInterruptionPhase.NOISY, firstNoisy.phase)
        assertEquals(AudioInterruptionKind.BECOMING_NOISY, firstNoisy.kind)
        assertTrue(firstNoisy.active)
        assertEquals(2, firstNoisy.audioMode)

        // Simultaneous ACTION_AUDIO_BECOMING_NOISY within 500ms dedupe window -> suppressed (no duplicate dispatch).
        nowMs += 200L
        val dedupedNoisy = observer.recordBecomingNoisy()
        assertEquals(firstNoisy.seq, dedupedNoisy.seq)
        assertEquals(2, emittedEvents.size)

        // After 500ms cooldown expires while actively playing -> new NOISY event is emitted.
        nowMs += AudioInterruptionObserver.BECOMING_NOISY_DEDUPE_WINDOW_MS
        appPlaying = true
        assertTrue(observer.handleOutputDevicesRemoved(listOf(26), listOf(2)))
        assertEquals(3, emittedEvents.size)
        assertEquals(AudioInterruptionPhase.NOISY, emittedEvents[2].phase)
        assertTrue(emittedEvents[2].seq > firstNoisy.seq)

        observer.stop()
        assertEquals(1, deviceCallbackUnregisteredCount)
    }
}
