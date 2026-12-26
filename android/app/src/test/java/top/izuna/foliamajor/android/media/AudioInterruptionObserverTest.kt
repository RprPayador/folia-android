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
        val tracker = AudioInterruptionTracker(clock = { now })

        // Normal mode when already idle -> no transition
        assertNull(tracker.onAudioModeChanged(0))
        assertFalse(tracker.isExternalInterruptionActive())

        // Incoming call begins
        now = 2000L
        val began = tracker.onAudioModeChanged(2)
        assertNotNull(began)
        assertEquals(1L, began!!.seq)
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
        assertEquals(AudioInterruptionPhase.NOISY, noisy.phase)
        assertEquals(AudioInterruptionKind.BECOMING_NOISY, noisy.kind)
    }

    @Test
    fun becomingNoisyDuringBufferingEmitsEventAndPausesWithoutClaimingAudioFocus() {
        assertFalse(MediaPlaybackService.MANAGES_NATIVE_AUDIO_FOCUS)
        val fieldNames = MediaPlaybackService::class.java.declaredFields.map { it.name }.toSet()
        assertFalse(fieldNames.contains("audioFocusRequest"))
        assertFalse(fieldNames.contains("audioFocusListener"))

        val dispatchedActions = mutableListOf<String>()
        val dispatchedInterruptions = mutableListOf<AudioInterruptionEvent>()
        MediaPlaybackService.actionListener = { action, _ -> dispatchedActions.add(action) }
        MediaPlaybackService.audioInterruptionListener = { event -> dispatchedInterruptions.add(event) }

        val service = object : MediaPlaybackService() {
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
        service.isPlaying = false
        service.isBuffering = true

        service.handleBecomingNoisyBroadcast()

        assertEquals(1, dispatchedInterruptions.size)
        assertEquals(AudioInterruptionPhase.NOISY, dispatchedInterruptions[0].phase)
        assertEquals(AudioInterruptionKind.BECOMING_NOISY, dispatchedInterruptions[0].kind)
        assertEquals(listOf("pause"), dispatchedActions)

        val script = FoliaAndroidPlugin.buildAudioInterruptionDispatchScript(dispatchedInterruptions[0])
        assertTrue(script.contains(FoliaAndroidPlugin.AUDIO_INTERRUPTION_BROWSER_EVENT))
        assertTrue(script.contains("\"becoming_noisy\""))
    }
}
