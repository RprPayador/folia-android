package top.izuna.foliamajor.android

import android.app.Notification
import android.app.PendingIntent
import android.content.ComponentName
import android.content.ContextWrapper
import android.content.Intent
import android.graphics.Bitmap
import android.media.AudioAttributes
import android.net.TestUri
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Process
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import android.view.KeyEvent
import androidx.core.app.NotificationCompat
import androidx.media.MediaBrowserServiceCompat
import androidx.media.session.MediaButtonReceiver
import okhttp3.Call
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.BufferedSource
import okio.buffer
import okio.source
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.media.AudioInterruptionEvent
import top.izuna.foliamajor.android.media.AudioInterruptionKind
import top.izuna.foliamajor.android.media.AudioInterruptionPhase
import top.izuna.foliamajor.android.media.MediaArtworkCache
import top.izuna.foliamajor.android.media.MediaBrowserAccessPolicy
import top.izuna.foliamajor.android.media.MediaButtonClickStateMachine
import top.izuna.foliamajor.android.media.MediaKeyPress
import top.izuna.foliamajor.android.media.MediaNotificationVisualKey
import top.izuna.foliamajor.android.media.MediaPlaybackService
import top.izuna.foliamajor.android.media.MediaPlaybackStateSnapshot
import top.izuna.foliamajor.android.media.NotificationActionDeliveryMode
import top.izuna.foliamajor.android.media.PendingResumeCommand
import top.izuna.foliamajor.android.media.PlaybackPowerLockPolicy
import top.izuna.foliamajor.android.media.PlaybackWakeLockController
import top.izuna.foliamajor.android.media.RecentPlaybackStorage
import top.izuna.foliamajor.android.media.RecentPlaybackStore
import top.izuna.foliamajor.android.media.RecentPlaybackTrack
import top.izuna.foliamajor.android.media.WakeLockHandle
import top.izuna.foliamajor.android.media.WakeLockScheduler
import top.izuna.foliamajor.android.media.WifiLockHandle
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.charset.StandardCharsets
import java.util.concurrent.CancellationException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Future
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class MediaPlaybackServicePolicyTest {

    @Test
    fun delegatesAudioFocusToWebViewAndDoesNotClaimNativeAudioFocus() {
        assertFalse(MediaPlaybackService.MANAGES_NATIVE_AUDIO_FOCUS)

        // Guard via reflection so a competing AudioFocusRequest cannot silently return and
        // cause Android MediaFocusControl to self-evict WebView <audio> playback.
        val fieldNames = MediaPlaybackService::class.java.declaredFields.map { it.name }.toSet()
        assertFalse(fieldNames.contains("audioFocusRequest"))
        assertFalse(fieldNames.contains("audioFocusListener"))
    }

    @Test
    fun artworkHostAllowlistRemainsStrictHttpsKnownStreamingCdnsOnly() {
        assertTrue(MediaPlaybackService.isAllowedArtworkUrl("https://p1.music.126.net/cover.jpg"))
        assertTrue(MediaPlaybackService.isAllowedArtworkUrl("https://f4.bcbits.com/img/a101010_10.jpg"))
        assertTrue(MediaPlaybackService.isAllowedArtworkUrl("https://i1.sndcdn.com/artworks-0001-t500x500.jpg"))
        assertFalse(MediaPlaybackService.isAllowedArtworkUrl("http://p1.music.126.net/cover.jpg"))
        assertFalse(MediaPlaybackService.isAllowedArtworkUrl("http://f4.bcbits.com/img/a101010_10.jpg"))
        assertFalse(MediaPlaybackService.isAllowedArtworkUrl("https://evil.example.com/cover.jpg"))
    }

    @Test
    fun playbackStateAdvertisesCompleteAndroidMediaSessionControlActions() {
        val actions = MediaPlaybackService.SUPPORTED_PLAYBACK_ACTIONS
        assertTrue((actions and PlaybackStateCompat.ACTION_PLAY) != 0L)
        assertTrue((actions and PlaybackStateCompat.ACTION_PAUSE) != 0L)
        assertTrue((actions and PlaybackStateCompat.ACTION_PLAY_PAUSE) != 0L)
        assertTrue((actions and PlaybackStateCompat.ACTION_SKIP_TO_NEXT) != 0L)
        assertTrue((actions and PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS) != 0L)
        assertTrue((actions and PlaybackStateCompat.ACTION_SEEK_TO) != 0L)
        assertTrue((actions and PlaybackStateCompat.ACTION_STOP) != 0L)
    }

    @Test
    fun resolvesNotificationIntentAndHardwareMediaButtonActionsAccurately() {
        assertEquals("play", MediaPlaybackService.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_PLAY))
        assertEquals("pause", MediaPlaybackService.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_PAUSE))
        assertEquals("toggle", MediaPlaybackService.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_TOGGLE))
        assertEquals("next", MediaPlaybackService.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_NEXT))
        assertEquals("previous", MediaPlaybackService.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_PREVIOUS))
        assertNull(MediaPlaybackService.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_UPDATE))
        assertNull(MediaPlaybackService.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_CLEAR))
        assertNull(MediaPlaybackService.resolveControlActionFromIntentAction(null))

        assertEquals("play", MediaPlaybackService.resolveMediaButtonAction(KeyEvent.KEYCODE_MEDIA_PLAY, currentlyPlaying = false))
        assertEquals("pause", MediaPlaybackService.resolveMediaButtonAction(KeyEvent.KEYCODE_MEDIA_PAUSE, currentlyPlaying = true))
        assertEquals("pause", MediaPlaybackService.resolveMediaButtonAction(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, currentlyPlaying = true))
        assertEquals("play", MediaPlaybackService.resolveMediaButtonAction(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, currentlyPlaying = false))
        assertEquals("pause", MediaPlaybackService.resolveMediaButtonAction(KeyEvent.KEYCODE_HEADSETHOOK, currentlyPlaying = true))
        assertEquals("next", MediaPlaybackService.resolveMediaButtonAction(KeyEvent.KEYCODE_MEDIA_NEXT, currentlyPlaying = true))
        assertEquals("previous", MediaPlaybackService.resolveMediaButtonAction(KeyEvent.KEYCODE_MEDIA_PREVIOUS, currentlyPlaying = true))
        assertEquals("stop", MediaPlaybackService.resolveMediaButtonAction(KeyEvent.KEYCODE_MEDIA_STOP, currentlyPlaying = true))
        assertNull(MediaPlaybackService.resolveMediaButtonAction(KeyEvent.KEYCODE_VOLUME_UP, currentlyPlaying = true))
    }

    @Test
    fun clampsSeekPositionsWithinTrackDuration() {
        assertEquals(0L, MediaPlaybackService.clampSeekPosition(-500L, 180_000L))
        assertEquals(42_500L, MediaPlaybackService.clampSeekPosition(42_500L, 180_000L))
        assertEquals(180_000L, MediaPlaybackService.clampSeekPosition(250_000L, 180_000L))
        assertEquals(95_000L, MediaPlaybackService.clampSeekPosition(95_000L, 0L))
    }

    @Test
    fun skipsRedundantNotificationRepostsWhenOnlyPlaybackPositionChanges() {
        val playingKey = MediaNotificationVisualKey(
            title = "Song A",
            artist = "Artist A",
            album = "Album A",
            coverUrl = "https://p1.music.126.net/a.jpg",
            artworkIdentity = 101,
            isPlaying = true,
            hasDuration = true,
        )
        // Already foreground and visually identical -> do not spam NotificationManager.notify().
        assertFalse(MediaPlaybackService.shouldRepostNotification(true, playingKey, playingKey))
        // Not yet foreground -> must post to call startForeground().
        assertTrue(MediaPlaybackService.shouldRepostNotification(false, playingKey, playingKey))
        // Play/pause state changed -> must repost to flip button icon & ongoing flag.
        assertTrue(MediaPlaybackService.shouldRepostNotification(true, playingKey, playingKey.copy(isPlaying = false)))
        // Track title or artwork changed -> must repost.
        assertTrue(MediaPlaybackService.shouldRepostNotification(true, playingKey, playingKey.copy(title = "Song B")))
        assertTrue(MediaPlaybackService.shouldRepostNotification(true, playingKey, playingKey.copy(artworkIdentity = 202)))
        // Explicit force always reposts.
        assertTrue(MediaPlaybackService.shouldRepostNotification(true, playingKey, playingKey, force = true))
    }

    @Test
    fun holdsTransitionLockGracePeriodLongEnoughForBackgroundTrackSwitch() {
        assertTrue(MediaPlaybackService.LOCK_RELEASE_GRACE_MS >= 10_000L)
        assertTrue(MediaPlaybackService.TRANSITION_ONGOING_GRACE_MS >= 5_000L)
        assertTrue(MediaPlaybackService.resolveEffectiveOngoing(isPlaying = true, nowElapsedMs = 10_000L, transitionGraceUntilMs = 0L))
        assertTrue(MediaPlaybackService.resolveEffectiveOngoing(isPlaying = false, nowElapsedMs = 10_000L, transitionGraceUntilMs = 14_000L))
        assertFalse(MediaPlaybackService.resolveEffectiveOngoing(isPlaying = false, nowElapsedMs = 14_000L, transitionGraceUntilMs = 14_000L))
        // Safe no-op when service is not running.
        MediaPlaybackService.activeInstance = null
        MediaPlaybackService.ensureForegroundForBackground()
    }

    @Test
    fun buildsValidDirectWebViewDispatchScriptsForMediaActionsAndBackgroundEvents() {
        val seq1 = FoliaAndroidPlugin.nextMediaActionSeq()
        val seq2 = FoliaAndroidPlugin.nextMediaActionSeq()
        assertTrue(seq2 > seq1)

        val seekScript = FoliaAndroidPlugin.buildMediaActionDispatchScript(seq2, "seekTo", 65_432L)
        assertTrue(seekScript.contains(FoliaAndroidPlugin.MEDIA_ACTION_BROWSER_EVENT))
        val detailStart = seekScript.indexOf("{detail:") + "{detail:".length
        val detailEnd = seekScript.lastIndexOf("}));")
        val parsed = JSONObject(seekScript.substring(detailStart, detailEnd))
        assertEquals(seq2, parsed.getLong("seq"))
        assertEquals("seekTo", parsed.getString("action"))
        assertEquals(65_432L, parsed.getLong("positionMs"))

        val pauseScript = FoliaAndroidPlugin.buildMediaActionDispatchScript(seq1, "pause", null)
        val pauseDetail = JSONObject(
            pauseScript.substring(
                pauseScript.indexOf("{detail:") + "{detail:".length,
                pauseScript.lastIndexOf("}));"),
            ),
        )
        assertEquals("pause", pauseDetail.getString("action"))
        assertFalse(pauseDetail.has("positionMs"))

        val bgScript = FoliaAndroidPlugin.buildBackgroundStateDispatchScript(true)
        assertTrue(bgScript.contains(FoliaAndroidPlugin.BACKGROUND_BROWSER_EVENT))
        val bgDetail = JSONObject(
            bgScript.substring(
                bgScript.indexOf("{detail:") + "{detail:".length,
                bgScript.lastIndexOf("}));"),
            ),
        )
        assertTrue(bgDetail.getBoolean("background"))
    }

    @Test
    fun stalePluginInstanceDestroyDoesNotWipeActiveActionListener() {
        val previousActive = FoliaAndroidPlugin.activeInstance
        val previousListener = MediaPlaybackService.actionListener
        try {
            val olderPlugin = FoliaAndroidPlugin()
            val newerPlugin = FoliaAndroidPlugin()
            val liveListener: (String, Long?, String?) -> Unit = { _, _, _ -> }

            FoliaAndroidPlugin.activeInstance = newerPlugin
            MediaPlaybackService.actionListener = liveListener

            // Invoking handleOnDestroy on an older plugin instance must not clear newerPlugin's listener.
            val destroyMethod = FoliaAndroidPlugin::class.java.getDeclaredMethod("handleOnDestroy")
            destroyMethod.isAccessible = true
            destroyMethod.invoke(olderPlugin)

            assertEquals(newerPlugin, FoliaAndroidPlugin.activeInstance)
            assertNotNull(MediaPlaybackService.actionListener)
        } finally {
            FoliaAndroidPlugin.activeInstance = previousActive
            MediaPlaybackService.actionListener = previousListener
        }
    }

    private class InMemoryRecentPlaybackStorage : RecentPlaybackStorage {
        var raw: String? = null
        override fun read(): String? = raw
        override fun write(rawJson: String) {
            raw = rawJson
        }
        override fun clear() {
            raw = null
        }
    }

    private class FakeWifiLockHandle : WifiLockHandle {
        override var isHeld: Boolean = false
        var acquireCount: Int = 0
        var releaseCount: Int = 0

        override fun acquire() {
            isHeld = true
            acquireCount++
        }

        override fun release() {
            isHeld = false
            releaseCount++
        }
    }

    private class TestMediaPlaybackService : MediaPlaybackService() {
        data class DelayedTask(val runAtMs: Long, val task: Runnable)

        var onMainThread: Boolean = true
        var elapsedRealtimeMs: Long = 10_000L
        var doubleTapTimeoutMs: Long = 300L
        val postedRunnables = CopyOnWriteArrayList<Runnable>()
        val postedRunnableQueue = LinkedBlockingQueue<Runnable>()
        val inlineArtworkDecodeFutures = CopyOnWriteArrayList<Future<*>>()
        val delayedTasks = mutableListOf<DelayedTask>()
        val events = mutableListOf<String>()
        val playbackStates = mutableListOf<PlaybackStateCompat>()
        val repeatModes = mutableListOf<Int>()
        val shuffleModes = mutableListOf<Int>()
        val sessionActiveChanges = mutableListOf<Boolean>()
        var startForegroundFailure: Exception? = null
        var startForegroundCount: Int = 0
        var stopForegroundCount: Int = 0
        var detachForegroundCount: Int = 0
        var notifyCount: Int = 0
        var cancelNotificationCount: Int = 0
        var stopSelfCount: Int = 0
        var acquireLocksCount: Int = 0
        var releaseLocksCount: Int = 0
        var clearMainCallbacksCount: Int = 0
        var setMetadataCount: Int = 0
        var cancelArtworkRequestsCount: Int = 0
        var dispatchMediaButtonIntentCount: Int = 0
        var onStopSelfCallback: (() -> Unit)? = null
        var customCallFactory: Call.Factory? = null
        var onDecodeBytes: ((ByteArray) -> Bitmap?)? = null
        var artworkConnectivitySnapshotResolver: (() -> top.izuna.foliamajor.android.media.ArtworkConnectivitySnapshot?)? = null
        var mediaKeyPressResolver: ((Intent?) -> MediaKeyPress?)? = null
        var useRealLockPolicy: Boolean = false
        var testWakeLockHandle: FakeWakeLockHandle? = null
        var testWifiLockHandle: FakeWifiLockHandle? = null
        var pausedByExternalInterruptionOverride: Boolean = false
        var activeAudioUsagesApi26Override: List<Int>? = null
        var legacyIsMusicActiveOverride: Boolean = false
        var nativeMediaAudioActiveOverride: Boolean? = null
        var testRecentStore: RecentPlaybackStore? = null
        var testArtworkCache: MediaArtworkCache? = null
        var artworkContentUriResolver: ((File) -> Uri?)? = null
        val grantedArtworkUris = mutableListOf<Pair<String, Uri>>()
        var launchHostForResumeResult: Boolean = true
        val launchedResumeMediaIds = mutableListOf<String?>()
        val balFallbackNotificationMediaIds = mutableListOf<String?>()
        val publishedQueues = mutableListOf<List<MediaSessionCompat.QueueItem>>()
        val publishedQueueTitles = mutableListOf<String>()
        var registerNoisyReceiverCount: Int = 0
        var unregisterNoisyReceiverCount: Int = 0
        var noisyReceiverRegisteredInTest: Boolean = false
        var ownPackageNameOverride: String = "top.izuna.foliamajor.android"
        var ownUidOverride: Int = 10_123
        val platformSignaturePackages = mutableSetOf<String>()

        fun runDueDelayedTasks(nowMs: Long = elapsedRealtimeMs) {
            elapsedRealtimeMs = nowMs
            while (true) {
                val next = delayedTasks.filter { it.runAtMs <= elapsedRealtimeMs }.minByOrNull { it.runAtMs } ?: break
                delayedTasks.remove(next)
                next.task.run()
            }
        }

        override fun artworkCallFactory(): Call.Factory = customCallFactory ?: super.artworkCallFactory()

        override fun readArtworkConnectivitySnapshot(): top.izuna.foliamajor.android.media.ArtworkConnectivitySnapshot? =
            artworkConnectivitySnapshotResolver?.invoke() ?: super.readArtworkConnectivitySnapshot()

        override fun decodeSampledArtwork(bytes: ByteArray): Bitmap? = onDecodeBytes?.invoke(bytes) ?: super.decodeSampledArtwork(bytes)

        override fun extractMediaKeyPress(intent: Intent?): MediaKeyPress? =
            mediaKeyPressResolver?.invoke(intent) ?: super.extractMediaKeyPress(intent)

        override fun mediaButtonDoubleTapTimeoutMs(): Long = doubleTapTimeoutMs

        override fun dispatchMediaButtonIntent(intent: Intent): Boolean {
            dispatchMediaButtonIntentCount++
            return super.dispatchMediaButtonIntent(intent)
        }

        override fun wakeLockHandle(): WakeLockHandle = testWakeLockHandle ?: super.wakeLockHandle()

        override fun wifiLockHandle(): WifiLockHandle? = testWifiLockHandle ?: super.wifiLockHandle()

        override fun isPausedByExternalInterruption(): Boolean = pausedByExternalInterruptionOverride

        override fun readActiveAudioPlaybackUsagesApi26(): List<Int>? = activeAudioUsagesApi26Override

        override fun readLegacyIsMusicActive(): Boolean = legacyIsMusicActiveOverride

        override fun isNativeMediaAudioActive(): Boolean =
            nativeMediaAudioActiveOverride ?: super.isNativeMediaAudioActive()

        override fun mediaArtworkCache(): MediaArtworkCache? = testArtworkCache

        override fun recentPlaybackStore(): RecentPlaybackStore? = testRecentStore

        override fun submitInlineArtworkDecodeTask(task: Runnable): Future<*>? =
            super.submitInlineArtworkDecodeTask(task)?.also { inlineArtworkDecodeFutures.add(it) }

        fun awaitPostedRunnable(timeoutMs: Long = 5_000L): Runnable? =
            postedRunnableQueue.poll(timeoutMs, TimeUnit.MILLISECONDS)

        fun awaitInlineArtworkTasks(timeoutMs: Long = 5_000L) {
            for (future in inlineArtworkDecodeFutures.toList()) {
                try {
                    future.get(timeoutMs, TimeUnit.MILLISECONDS)
                } catch (_: CancellationException) {
                    // shutdownNow() cancelling a queued/in-flight task during stop is expected.
                }
            }
        }

        override fun submitStateSyncTask(task: Runnable): java.util.concurrent.Future<*>? {
            task.run()
            return null
        }

        override fun resolveArtworkContentUri(file: File): Uri? = artworkContentUriResolver?.invoke(file)

        override fun grantArtworkUriReadPermission(clientPackageName: String, uri: Uri) {
            grantedArtworkUris.add(clientPackageName to uri)
        }

        override fun createBalResumePendingIntent(mediaId: String?): PendingIntent? = null

        override fun buildBalResumeFallbackNotification(
            pending: PendingResumeCommand,
            resumePendingIntent: PendingIntent?,
        ): Notification {
            balFallbackNotificationMediaIds.add(pending.mediaId)
            events.add("balFallbackNotification:${pending.mediaId}")
            return Notification()
        }

        override fun ownPackageNameForBrowser(): String? = ownPackageNameOverride

        override fun ownUidForBrowser(): Int = ownUidOverride

        override fun hasPlatformSignatureForBrowser(clientPackageName: String): Boolean =
            clientPackageName in platformSignaturePackages

        override fun performLaunchHostForResume(mediaId: String?): Boolean {
            launchedResumeMediaIds.add(mediaId)
            events.add("launchHostForResume:$mediaId")
            return launchHostForResumeResult
        }

        override fun registerNoisyReceiver() {
            if (noisyReceiverRegisteredInTest) return
            noisyReceiverRegisteredInTest = true
            registerNoisyReceiverCount++
        }

        override fun unregisterNoisyReceiver() {
            if (!noisyReceiverRegisteredInTest) return
            noisyReceiverRegisteredInTest = false
            unregisterNoisyReceiverCount++
        }

        override fun isOnMainThread(): Boolean = onMainThread

        override fun onCancelArtworkRequests(scopeTag: Any) {
            cancelArtworkRequestsCount++
            events.add("cancelArtworkRequests")
        }

        override fun currentElapsedRealtimeMs(): Long = elapsedRealtimeMs

        override fun postToMain(runnable: Runnable) {
            postedRunnables.add(runnable)
            postedRunnableQueue.offer(runnable)
        }

        override fun postDelayedOnMain(runnable: Runnable, delayMs: Long) {
            delayedTasks.add(DelayedTask(elapsedRealtimeMs + delayMs, runnable))
        }

        override fun removeMainCallback(runnable: Runnable) {
            delayedTasks.removeAll { it.task === runnable }
        }

        override fun clearMainCallbacks() {
            clearMainCallbacksCount++
            postedRunnables.clear()
            postedRunnableQueue.clear()
            delayedTasks.clear()
            events.add("clearMainCallbacks")
        }

        override fun performBuildNotification(): Notification = Notification()

        override fun performStartForeground(notification: Notification) {
            startForegroundFailure?.let { throw it }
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

        override fun performNotify(notification: Notification) {
            notifyCount++
            events.add("notify")
        }

        override fun performCancelNotification() {
            cancelNotificationCount++
            events.add("cancelNotification")
        }

        override fun performStopSelf() {
            stopSelfCount++
            events.add("stopSelf")
            onStopSelfCallback?.invoke()
        }

        override fun acquireLocks() {
            acquireLocksCount++
            events.add("acquireLocks")
            if (useRealLockPolicy) {
                super.acquireLocks()
            }
        }

        override fun releaseLocks() {
            releaseLocksCount++
            events.add("releaseLocks")
            if (useRealLockPolicy) {
                super.releaseLocks()
            }
        }

        override fun performSetMetadata(metadata: MediaMetadataCompat) {
            setMetadataCount++
            events.add("setMetadata")
        }

        override fun performSetPlaybackState(state: PlaybackStateCompat) {
            playbackStates.add(state)
            events.add("setPlaybackState")
        }

        override fun performSetRepeatMode(repeatMode: Int) {
            repeatModes.add(repeatMode)
            events.add("setRepeatMode:$repeatMode")
        }

        override fun performSetShuffleMode(shuffleMode: Int) {
            shuffleModes.add(shuffleMode)
            events.add("setShuffleMode:$shuffleMode")
        }

        override fun performSetMediaSessionActive(active: Boolean) {
            sessionActiveChanges.add(active)
            events.add("setSessionActive:$active")
        }

        override fun performSetQueue(queue: List<MediaSessionCompat.QueueItem>) {
            publishedQueues.add(queue)
            events.add("setQueue:${queue.size}")
        }

        override fun performSetQueueTitle(title: CharSequence) {
            publishedQueueTitles.add(title.toString())
            events.add("setQueueTitle:$title")
        }
    }

    @Test
    fun manifestDeclaresExportedMediaBrowserServiceAndAndroidAutoMetadata() {
        val manifestFile = listOf(
            File("src/main/AndroidManifest.xml"),
            File("app/src/main/AndroidManifest.xml"),
            File("android/app/src/main/AndroidManifest.xml"),
        ).firstOrNull { it.exists() }
        assertNotNull("Expected AndroidManifest.xml to exist", manifestFile)
        val content = manifestFile!!.readText()
        val serviceBlock = Regex("<service[\\s\\S]*?</service>")
            .findAll(content)
            .map { it.value }
            .firstOrNull { it.contains(".media.MediaPlaybackService") }
        assertNotNull("Expected MediaPlaybackService declaration in AndroidManifest.xml", serviceBlock)
        assertTrue(
            "Expected android:exported=\"true\" on MediaPlaybackService",
            serviceBlock!!.contains("android:exported=\"true\""),
        )
        assertTrue(
            "Expected android:stopWithTask=\"false\" on MediaPlaybackService for EXTRA_RECENT resumption",
            serviceBlock.contains("android:stopWithTask=\"false\""),
        )
        assertTrue(
            "Expected android.media.browse.MediaBrowserService intent-filter",
            serviceBlock.contains("android.media.browse.MediaBrowserService"),
        )
        assertTrue(
            "Expected Android Auto com.google.android.gms.car.application metadata",
            content.contains("com.google.android.gms.car.application") &&
                content.contains("@xml/automotive_app_desc"),
        )
        val autoDescFile = listOf(
            File("src/main/res/xml/automotive_app_desc.xml"),
            File("app/src/main/res/xml/automotive_app_desc.xml"),
            File("android/app/src/main/res/xml/automotive_app_desc.xml"),
        ).firstOrNull { it.exists() }
        assertNotNull("Expected res/xml/automotive_app_desc.xml to exist", autoDescFile)
        assertTrue(autoDescFile!!.readText().contains("""<uses name="media""""))
    }

    @Test
    fun onTaskRemovedClearsForegroundStateLocksCallbacksAndStopsSelfWhenPaused() {
        val previousPending = MediaPlaybackService.pendingForegroundStart
        val previousListener = MediaPlaybackService.actionListener
        try {
            MediaPlaybackService.pendingForegroundStart = false
            val dispatched = mutableListOf<String>()
            MediaPlaybackService.actionListener = { action, _, _ -> dispatched.add(action) }
            val service = TestMediaPlaybackService().apply {
                isPlaying = false
                isBuffering = false
                isForeground = true
                currentCoverUrl = "https://p1.music.126.net/cover.jpg"
            }

            service.onTaskRemoved(null)

            assertEquals(listOf("close"), dispatched)
            assertFalse(service.isPlaying)
            assertFalse(service.isForeground)
            assertEquals("", service.currentCoverUrl)
            assertNull(service.currentArtwork)
            assertEquals(1, service.clearMainCallbacksCount)
            assertEquals(1, service.releaseLocksCount)
            assertEquals(1, service.stopForegroundCount)
            assertEquals(1, service.stopSelfCount)
        } finally {
            MediaPlaybackService.pendingForegroundStart = previousPending
            MediaPlaybackService.actionListener = previousListener
        }
    }

    @Test
    fun activePluginDestroyDispatchesClearBeforeClearingActionListener() {
        val previousPlugin = FoliaAndroidPlugin.activeInstance
        val previousService = MediaPlaybackService.activeInstance
        val previousListener = MediaPlaybackService.actionListener
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.pendingForegroundStart = false
            val plugin = FoliaAndroidPlugin()
            val service = TestMediaPlaybackService().apply {
                isPlaying = true
                isForeground = true
            }
            var listenerWasNonNullDuringClear = false
            service.onStopSelfCallback = {
                listenerWasNonNullDuringClear = MediaPlaybackService.actionListener != null
            }

            FoliaAndroidPlugin.activeInstance = plugin
            MediaPlaybackService.activeInstance = service
            MediaPlaybackService.actionListener = { _, _, _ -> }

            val destroyMethod = FoliaAndroidPlugin::class.java.getDeclaredMethod("handleOnDestroy")
            destroyMethod.isAccessible = true
            destroyMethod.invoke(plugin)

            assertTrue(
                "Expected dispatchClear to run before actionListener is nulled",
                listenerWasNonNullDuringClear,
            )
            assertEquals(1, service.stopForegroundCount)
            assertEquals(1, service.releaseLocksCount)
            assertEquals(1, service.stopSelfCount)
            assertNull(FoliaAndroidPlugin.activeInstance)
            assertNull(MediaPlaybackService.actionListener)
        } finally {
            FoliaAndroidPlugin.activeInstance = previousPlugin
            MediaPlaybackService.activeInstance = previousService
            MediaPlaybackService.actionListener = previousListener
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    @Test
    fun detachedControlsStopServiceWithoutMutatingIsPlayingOrAcquiringLocks() {
        val previousListener = MediaPlaybackService.actionListener
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.actionListener = null
            MediaPlaybackService.pendingForegroundStart = false
            val service = TestMediaPlaybackService().apply {
                isPlaying = false
                isForeground = true
            }

            service.handleControlAction("play")

            assertFalse(service.isPlaying)
            assertFalse(service.isForeground)
            assertEquals(0, service.acquireLocksCount)
            assertEquals(0, service.notifyCount)
            assertEquals(1, service.releaseLocksCount)
            assertEquals(1, service.stopForegroundCount)
            assertEquals(1, service.stopSelfCount)
        } finally {
            MediaPlaybackService.actionListener = previousListener
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    @Test
    fun ensureForegroundForBackgroundPostsNonBlockingOnAllThreadsAndSkipsFastPathWhenUnneeded() {
        val previousService = MediaPlaybackService.activeInstance
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false

            // 1. Main thread with active playback not yet foreground: posts non-blocking runnable instead of running synchronously.
            val mainThreadService = TestMediaPlaybackService().apply {
                onMainThread = true
                isPlaying = true
                isForeground = false
            }
            MediaPlaybackService.activeInstance = mainThreadService

            MediaPlaybackService.ensureForegroundForBackground()
            // Duplicate call before queue drains (e.g. onPause + onStop) also posts non-blocking.
            MediaPlaybackService.ensureForegroundForBackground()

            assertFalse(mainThreadService.isForeground)
            assertEquals(0, mainThreadService.startForegroundCount)
            assertEquals(0, mainThreadService.notifyCount)
            assertEquals(2, mainThreadService.postedRunnables.size)

            mainThreadService.postedRunnables.removeAt(0).run()
            assertTrue(mainThreadService.isForeground)
            assertEquals(1, mainThreadService.startForegroundCount)
            assertEquals(0, mainThreadService.notifyCount)

            // Second queued runnable observes isForeground == true and skips without re-notifying.
            mainThreadService.postedRunnables.removeAt(0).run()
            assertEquals(1, mainThreadService.startForegroundCount)
            assertEquals(0, mainThreadService.notifyCount)

            // 2. Already foreground fast path: returns immediately without allocating/posting a Runnable or calling notify.
            MediaPlaybackService.ensureForegroundForBackground()
            assertTrue(mainThreadService.postedRunnables.isEmpty())
            assertEquals(1, mainThreadService.startForegroundCount)
            assertEquals(0, mainThreadService.notifyCount)

            // 3. Off-main thread with active playback not yet foreground: posts runnable and promotes when executed.
            val bgThreadService = TestMediaPlaybackService().apply {
                onMainThread = false
                isPlaying = true
                isForeground = false
            }
            MediaPlaybackService.activeInstance = bgThreadService

            MediaPlaybackService.ensureForegroundForBackground()

            assertFalse(bgThreadService.isForeground)
            assertEquals(0, bgThreadService.startForegroundCount)
            assertEquals(1, bgThreadService.postedRunnables.size)

            bgThreadService.postedRunnables.removeAt(0).run()
            assertTrue(bgThreadService.isForeground)
            assertEquals(1, bgThreadService.startForegroundCount)
            assertEquals(0, bgThreadService.notifyCount)

            // 4. Inactive playback fast path: skips without posting.
            val pausedService = TestMediaPlaybackService().apply {
                onMainThread = true
                isPlaying = false
                isBuffering = false
                isForeground = false
            }
            MediaPlaybackService.activeInstance = pausedService

            MediaPlaybackService.ensureForegroundForBackground()
            assertTrue(pausedService.postedRunnables.isEmpty())
            assertEquals(0, pausedService.startForegroundCount)
            assertEquals(0, pausedService.notifyCount)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = previousService
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    @Test
    fun actionClearAfterForegroundServiceStartSatisfiesStartForegroundBeforeStopping() {
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.pendingForegroundStart = true
            val service = TestMediaPlaybackService().apply {
                isPlaying = false
                isForeground = false
            }
            val clearIntent = fakeIntent(action = MediaPlaybackService.ACTION_CLEAR)

            service.onStartCommand(clearIntent, 0, 1)

            assertFalse(MediaPlaybackService.pendingForegroundStart)
            assertFalse(service.isForeground)
            assertEquals(1, service.startForegroundCount)
            assertEquals(1, service.stopForegroundCount)
            assertEquals(1, service.stopSelfCount)
            val startIdx = service.events.indexOf("startForeground")
            val stopFgIdx = service.events.indexOf("stopForeground")
            val stopSelfIdx = service.events.indexOf("stopSelf")
            assertTrue("Expected startForeground before stopForeground", startIdx in 0 until stopFgIdx)
            assertTrue("Expected stopForeground before stopSelf", stopFgIdx < stopSelfIdx)
        } finally {
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    @Test
    fun mandatoryStartForegroundFailureReleasesLocksAndStopsSelfWithoutNotifyFallback() {
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.pendingForegroundStart = true
            val mandatoryService = TestMediaPlaybackService().apply {
                isPlaying = true
                isForeground = false
                startForegroundFailure = IllegalStateException("ForegroundServiceStartNotAllowedException")
            }

            mandatoryService.publishNotification()

            assertFalse(MediaPlaybackService.pendingForegroundStart)
            assertFalse(mandatoryService.isForeground)
            assertFalse(mandatoryService.isPlaying)
            assertEquals(0, mandatoryService.notifyCount)
            assertEquals(1, mandatoryService.releaseLocksCount)
            assertEquals(1, mandatoryService.stopSelfCount)

            val nonMandatoryService = TestMediaPlaybackService().apply {
                isPlaying = false
                isForeground = false
                startForegroundFailure = IllegalStateException("ForegroundServiceStartNotAllowedException")
            }

            nonMandatoryService.publishNotification(force = false)

            assertEquals(0, nonMandatoryService.startForegroundCount)
            assertFalse(nonMandatoryService.isForeground)
            assertEquals(1, nonMandatoryService.notifyCount)
            assertEquals(0, nonMandatoryService.stopSelfCount)
        } finally {
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    @Test
    fun artworkCallbacksAfterStopOrDestroyDoNotTouchMediaSessionOrRepostNotifications() {
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.pendingForegroundStart = false
            val coverUrl = "https://p1.music.126.net/cover.jpg"

            val stoppedService = TestMediaPlaybackService().apply {
                isPlaying = true
                isForeground = true
                currentCoverUrl = coverUrl
            }
            stoppedService.stopForegroundAndRelease()
            stoppedService.applyFetchedArtwork(coverUrl, null)
            stoppedService.applyFetchedArtwork("", null)

            assertEquals(0, stoppedService.setMetadataCount)
            assertEquals(0, stoppedService.startForegroundCount)
            assertEquals(0, stoppedService.notifyCount)

            val destroyedService = TestMediaPlaybackService().apply {
                isPlaying = true
                isForeground = true
                currentCoverUrl = coverUrl
            }
            destroyedService.onDestroy()
            destroyedService.applyFetchedArtwork(coverUrl, null)

            assertTrue(destroyedService.isDestroyed)
            assertEquals(0, destroyedService.setMetadataCount)
            assertEquals(0, destroyedService.startForegroundCount)
            assertEquals(0, destroyedService.notifyCount)
        } finally {
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    @Test
    fun notificationSmallIconReflectsActivePlayPauseState() {
        assertEquals(android.R.drawable.ic_media_play, MediaPlaybackService.resolveNotificationSmallIcon(isPlaying = true))
        assertEquals(android.R.drawable.ic_media_pause, MediaPlaybackService.resolveNotificationSmallIcon(isPlaying = false))
    }

    private class RecordingServiceContext : ContextWrapper(null) {
        val startedServices = mutableListOf<Intent>()
        val startedForegroundServices = mutableListOf<Intent>()

        override fun startService(service: Intent?): ComponentName? {
            if (service != null) startedServices.add(service)
            return null
        }

        override fun startForegroundService(service: Intent?): ComponentName? {
            if (service != null) startedForegroundServices.add(service)
            return null
        }
    }

    private fun allocateTestBitmap(): Bitmap {
        val unsafeClass = Class.forName("sun.misc.Unsafe")
        val theUnsafeField = unsafeClass.getDeclaredField("theUnsafe").apply { isAccessible = true }
        val unsafe = theUnsafeField.get(null)
        val allocateInstance = unsafeClass.getMethod("allocateInstance", Class::class.java)
        return allocateInstance.invoke(unsafe, Bitmap::class.java) as Bitmap
    }

    @Test
    fun allSixStopPathsDetachActiveInstanceBeforeOnDestroySoImmediateRestartStartsNewService() {
        val previousActive = MediaPlaybackService.activeInstance
        val previousListener = MediaPlaybackService.actionListener
        val previousPendingFg = MediaPlaybackService.pendingForegroundStart
        val previousPendingSvc = MediaPlaybackService.pendingServiceStart

        val stopPaths: List<Pair<String, (TestMediaPlaybackService) -> Unit>> = listOf(
            "controlActionReceiver_ACTION_CLEAR" to { service ->
                val field = MediaPlaybackService::class.java.getDeclaredField("controlActionReceiver")
                field.isAccessible = true
                val receiver = field.get(service) as android.content.BroadcastReceiver
                val clearIntent = object : Intent() {
                    override fun getAction(): String = MediaPlaybackService.ACTION_CLEAR
                }
                receiver.onReceive(null, clearIntent)
            },
            "postClear" to { service ->
                service.postClear()
            },
            "handleControlAction_nullListener" to { service ->
                MediaPlaybackService.actionListener = null
                service.handleControlAction("play")
            },
            "onStartCommand_ACTION_CLEAR" to { service ->
                val clearIntent = fakeIntent(action = MediaPlaybackService.ACTION_CLEAR)
                service.onStartCommand(clearIntent, 0, 1)
            },
            "mandatoryStartForegroundFailure" to { service ->
                MediaPlaybackService.pendingForegroundStart = true
                service.isPlaying = true
                service.isForeground = false
                service.startForegroundFailure = IllegalStateException("ForegroundServiceStartNotAllowedException")
                service.publishNotification()
            },
            "onTaskRemoved" to { service ->
                service.isPlaying = false
                service.isBuffering = false
                service.onTaskRemoved(null)
            },
        )

        try {
            for ((name, triggerStop) in stopPaths) {
                MediaPlaybackService.pendingForegroundStart = false
                MediaPlaybackService.pendingServiceStart = false
                MediaPlaybackService.actionListener = { _, _, _ -> }

                val dyingService = TestMediaPlaybackService().apply {
                    onMainThread = true
                    isPlaying = true
                    isForeground = true
                }
                MediaPlaybackService.activeInstance = dyingService

                triggerStop(dyingService)

                assertTrue("[$name] Expected isStopping=true immediately", dyingService.isStopping)
                assertNull("[$name] Expected activeInstance detached before onDestroy()", MediaPlaybackService.activeInstance)
                assertEquals("[$name] Expected stopSelf called once", 1, dyingService.stopSelfCount)

                // Immediate dispatchStateUpdate() before onDestroy() must NOT post to dyingService;
                // it must fall back to starting a new service via Context.startService().
                val ctx = RecordingServiceContext()
                val nextState = MediaPlaybackStateSnapshot(
                    title = "Next Song",
                    artist = "Next Artist",
                    album = "Next Album",
                    coverUrl = "",
                    isPlaying = false,
                    durationMs = 120_000L,
                    positionMs = 0L,
                )
                assertTrue("[$name] Expected dispatchStateUpdate to succeed", MediaPlaybackService.dispatchStateUpdate(ctx, nextState))
                assertTrue("[$name] Dying service must not receive new posted state", dyingService.postedRunnables.isEmpty())
                assertEquals("[$name] Expected fallback startService() call", 1, ctx.startedServices.size)
            }
        } finally {
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.actionListener = previousListener
            MediaPlaybackService.pendingForegroundStart = previousPendingFg
            MediaPlaybackService.pendingServiceStart = previousPendingSvc
        }
    }

    @Test
    fun nonForegroundPendingStartAllowsDispatchClearWithoutCallingStartForeground() {
        val previousActive = MediaPlaybackService.activeInstance
        val previousPendingFg = MediaPlaybackService.pendingForegroundStart
        val previousPendingSvc = MediaPlaybackService.pendingServiceStart
        try {
            MediaPlaybackService.activeInstance = null
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.pendingServiceStart = false

            val ctx = RecordingServiceContext()
            val pausedState = MediaPlaybackStateSnapshot(
                title = "Paused Track",
                artist = "Artist",
                album = "Album",
                coverUrl = "",
                isPlaying = false,
                durationMs = 60_000L,
                positionMs = 1_000L,
            )

            assertTrue(MediaPlaybackService.dispatchStateUpdate(ctx, pausedState))
            assertTrue(MediaPlaybackService.pendingServiceStart)
            assertFalse(MediaPlaybackService.pendingForegroundStart)
            assertEquals(1, ctx.startedServices.size)
            assertEquals(0, ctx.startedForegroundServices.size)

            // dispatchClear() before onCreate() must send ACTION_CLEAR via startService().
            MediaPlaybackService.dispatchClear(ctx)
            assertEquals(2, ctx.startedServices.size)

            // When the service processes ACTION_CLEAR with pendingForegroundStart == false,
            // it stops cleanly without calling startForeground().
            val service = TestMediaPlaybackService().apply {
                isPlaying = false
                isForeground = false
            }
            val clearIntent = fakeIntent(action = MediaPlaybackService.ACTION_CLEAR)
            service.onStartCommand(clearIntent, 0, 1)

            assertFalse(MediaPlaybackService.pendingServiceStart)
            assertFalse(MediaPlaybackService.pendingForegroundStart)
            assertFalse(MediaPlaybackService.pendingClear)
            assertEquals(0, service.startForegroundCount)
            assertEquals(1, service.stopSelfCount)
        } finally {
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.pendingForegroundStart = previousPendingFg
            MediaPlaybackService.pendingServiceStart = previousPendingSvc
            MediaPlaybackService.pendingClear = false
        }
    }

    @Test
    fun dispatchClearDuringForegroundStartupWindowRacePreventsStaleStartAndSatisfiesFgsContract() {
        val previousActive = MediaPlaybackService.activeInstance
        val previousPendingFg = MediaPlaybackService.pendingForegroundStart
        val previousPendingSvc = MediaPlaybackService.pendingServiceStart
        val previousPendingClear = MediaPlaybackService.pendingClear
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = null
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.pendingServiceStart = false
            MediaPlaybackService.pendingClear = false

            val playingState = MediaPlaybackStateSnapshot(
                title = "Startup Window Track",
                artist = "Artist",
                album = "Album",
                coverUrl = "",
                isPlaying = true,
                durationMs = 120_000L,
                positionMs = 0L,
            )
            val backgroundRestrictedCtx = object : ContextWrapper(null) {
                override fun startService(service: Intent?): ComponentName? =
                    error("BackgroundServiceStartNotAllowedException")
            }
            val startedFgIntents = mutableListOf<Intent>()
            assertTrue(
                MediaPlaybackService.dispatchStateUpdate(
                    context = backgroundRestrictedCtx,
                    state = playingState,
                    sdkIntProvider = { Build.VERSION_CODES.S },
                    foregroundServiceStarter = { _, intent -> startedFgIntents.add(intent) },
                    intentFactory = { fakeIntent(action = null) },
                ),
            )
            assertTrue(MediaPlaybackService.pendingForegroundStart)
            assertTrue(MediaPlaybackService.isCurrentPlaybackActive())

            MediaPlaybackService.dispatchClear(backgroundRestrictedCtx) { fakeIntent(action = null) }
            assertTrue(MediaPlaybackService.pendingClear)
            assertTrue(MediaPlaybackService.pendingForegroundStart)
            assertFalse(MediaPlaybackService.isCurrentPlaybackActive())

            val service = TestMediaPlaybackService().apply {
                isPlaying = false
                isForeground = false
            }
            val queuedUpdate = fakeIntent(
                action = MediaPlaybackService.ACTION_UPDATE,
                booleans = mapOf(
                    MediaPlaybackService.EXTRA_STARTED_FOREGROUND to true,
                    MediaPlaybackService.EXTRA_IS_PLAYING to true,
                ),
                strings = mapOf(
                    MediaPlaybackService.EXTRA_TITLE to "Startup Window Track",
                ),
            )
            service.onStartCommand(queuedUpdate, 0, 1)
            assertFalse(MediaPlaybackService.pendingClear)
            assertFalse(MediaPlaybackService.pendingForegroundStart)
            assertEquals(1, service.startForegroundCount)
            assertEquals(1, service.stopForegroundCount)
            assertEquals(1, service.stopSelfCount)
            assertFalse(service.isPlaying)
            assertEquals(0, service.acquireLocksCount)
        } finally {
            MediaPlaybackService.clearPendingColdStartQueue()
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.pendingForegroundStart = previousPendingFg
            MediaPlaybackService.pendingServiceStart = previousPendingSvc
            MediaPlaybackService.pendingClear = previousPendingClear
        }
    }

    @Test
    fun dispatchClearPendingFlagHandlesNonForegroundStopAndResetsOnNewStateUpdate() {
        val previousActive = MediaPlaybackService.activeInstance
        val previousPendingFg = MediaPlaybackService.pendingForegroundStart
        val previousPendingSvc = MediaPlaybackService.pendingServiceStart
        val previousPendingClear = MediaPlaybackService.pendingClear
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = null
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.pendingServiceStart = true
            MediaPlaybackService.pendingClear = false

            val backgroundRestrictedCtx = object : ContextWrapper(null) {
                override fun startService(service: Intent?): ComponentName? =
                    error("BackgroundServiceStartNotAllowedException")
            }
            MediaPlaybackService.dispatchClear(backgroundRestrictedCtx) { fakeIntent(action = null) }
            assertTrue(MediaPlaybackService.pendingClear)

            val nonFgService = TestMediaPlaybackService().apply {
                isPlaying = false
                isForeground = false
            }
            nonFgService.onStartCommand(fakeIntent(action = MediaPlaybackService.ACTION_UPDATE), 0, 2)
            assertFalse(MediaPlaybackService.pendingClear)
            assertEquals(0, nonFgService.startForegroundCount)
            assertEquals(1, nonFgService.stopSelfCount)

            MediaPlaybackService.pendingForegroundStart = true
            MediaPlaybackService.dispatchClear(null)
            assertTrue(MediaPlaybackService.pendingClear)
            assertFalse(MediaPlaybackService.isCurrentPlaybackActive())

            val playingState = MediaPlaybackStateSnapshot(
                title = "Restarted Track",
                artist = "Artist",
                album = "Album",
                coverUrl = "",
                isPlaying = true,
                durationMs = 120_000L,
                positionMs = 0L,
            )
            val restarted = MediaPlaybackService.dispatchStateUpdate(
                context = backgroundRestrictedCtx,
                state = playingState,
                sdkIntProvider = { Build.VERSION_CODES.S },
                foregroundServiceStarter = { _, _ -> },
                intentFactory = { fakeIntent(action = null) },
            )
            assertTrue(restarted)
            assertFalse(MediaPlaybackService.pendingClear)
            assertTrue(MediaPlaybackService.isCurrentPlaybackActive())
        } finally {
            MediaPlaybackService.clearPendingColdStartQueue()
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.pendingForegroundStart = previousPendingFg
            MediaPlaybackService.pendingServiceStart = previousPendingSvc
            MediaPlaybackService.pendingClear = previousPendingClear
        }
    }

    @Test
    fun trackSwitchUnconditionallyResetsPreviousArtworkOnNonAllowlistedBlankOrFailedFetch() {
        val previousPendingFg = MediaPlaybackService.pendingForegroundStart
        val previousPendingSvc = MediaPlaybackService.pendingServiceStart
        val failingClient = okhttp3.OkHttpClient.Builder()
            .addInterceptor { throw java.io.IOException("Simulated CDN failure") }
            .build()
        try {
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.pendingServiceStart = false

            val service = TestMediaPlaybackService().apply {
                onMainThread = true
                customCallFactory = failingClient
            }

            // (a) Track with loaded artwork -> switch to non-allowlisted HTTPS URL.
            service.currentCoverUrl = "https://p1.music.126.net/track-a.jpg"
            service.currentArtwork = allocateTestBitmap()
            val metadataBeforeA = service.setMetadataCount
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Track B",
                    artist = "Artist B",
                    album = "Album B",
                    coverUrl = "https://untrusted.example.com/cover.jpg",
                    isPlaying = false,
                    durationMs = 100_000L,
                    positionMs = 0L,
                ),
            )
            assertNull("Expected stale artwork cleared on non-allowlisted URL", service.currentArtwork)
            assertTrue(service.setMetadataCount > metadataBeforeA)

            // (b) Track with loaded artwork -> switch to blank URL.
            service.currentCoverUrl = "https://p1.music.126.net/track-b.jpg"
            service.currentArtwork = allocateTestBitmap()
            val metadataBeforeB = service.setMetadataCount
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Track C",
                    artist = "Artist C",
                    album = "Album C",
                    coverUrl = "",
                    isPlaying = false,
                    durationMs = 100_000L,
                    positionMs = 0L,
                ),
            )
            assertNull("Expected stale artwork cleared on blank URL", service.currentArtwork)
            assertTrue(service.setMetadataCount > metadataBeforeB)

            // (c) Track with loaded artwork -> switch to allowlisted URL whose fetch fails.
            service.currentCoverUrl = "https://p1.music.126.net/track-c.jpg"
            service.currentArtwork = allocateTestBitmap()
            val metadataBeforeC = service.setMetadataCount
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Track D",
                    artist = "Artist D",
                    album = "Album D",
                    coverUrl = "https://p1.music.126.net/track-d-fails.jpg",
                    isPlaying = false,
                    durationMs = 100_000L,
                    positionMs = 0L,
                ),
            )
            assertNull("Expected stale artwork cleared immediately when coverChanged even before/after failed fetch", service.currentArtwork)
            assertTrue(service.setMetadataCount > metadataBeforeC)
        } finally {
            failingClient.dispatcher.executorService.shutdownNow()
            MediaPlaybackService.pendingForegroundStart = previousPendingFg
            MediaPlaybackService.pendingServiceStart = previousPendingSvc
        }
    }

    @Test
    fun onDestroyCancelsInFlightArtworkRequestsAndSuppressesLateCallbacks() {
        val previousPendingFg = MediaPlaybackService.pendingForegroundStart
        val previousPendingSvc = MediaPlaybackService.pendingServiceStart
        try {
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.pendingServiceStart = false

            val service = TestMediaPlaybackService().apply {
                isPlaying = true
                isForeground = true
                currentCoverUrl = "https://p1.music.126.net/in-flight.jpg"
            }

            service.onDestroy()

            assertTrue(service.isDestroyed)
            assertTrue(service.isStopping)
            assertEquals(1, service.cancelArtworkRequestsCount)

            val bitmap = allocateTestBitmap()
            service.applyFetchedArtwork("https://p1.music.126.net/in-flight.jpg", bitmap)
            assertNull(service.currentArtwork)
            assertEquals(0, service.setMetadataCount)
            assertEquals(0, service.notifyCount)
        } finally {
            MediaPlaybackService.pendingForegroundStart = previousPendingFg
            MediaPlaybackService.pendingServiceStart = previousPendingSvc
        }
    }

    private fun allocateStubBitmap(): Bitmap = allocateTestBitmap()

    private fun snapshotForCover(title: String, coverUrl: String): MediaPlaybackStateSnapshot =
        MediaPlaybackStateSnapshot(
            title = title,
            artist = "Artist",
            album = "Album",
            coverUrl = coverUrl,
            isPlaying = true,
            durationMs = 180_000L,
            positionMs = 0L,
        )

    private fun cancellableCallFactory(
        delegate: Call.Factory,
        onCancel: (String) -> Unit,
    ): Call.Factory = Call.Factory { request ->
        val inner = delegate.newCall(request)
        val url = request.url.toString()
        object : Call by inner {
            override fun cancel() {
                onCancel(url)
                inner.cancel()
            }
        }
    }

    @Test
    fun trackSwitchCancelsSlowInFlightArtworkAndCompletesNewArtworkWithoutHeadOfLineBlocking() {
        val urlA = "https://p1.music.126.net/slow-cover-a.jpg"
        val urlB = "https://p1.music.126.net/fast-cover-b.jpg"

        val callAStarted = CountDownLatch(1)
        val callACancelled = CountDownLatch(1)
        val callBDecoded = CountDownLatch(1)
        val decodedPayloads = CopyOnWriteArrayList<String>()

        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val url = req.url.toString()
                if (url == urlA) {
                    callAStarted.countDown()
                    try {
                        callACancelled.await(5, TimeUnit.SECONDS)
                    } catch (_: InterruptedException) {
                        callACancelled.countDown()
                        throw IOException("Interrupted")
                    }
                    if (chain.call().isCanceled() || callACancelled.count == 0L) {
                        throw IOException("Canceled")
                    }
                    Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .body("cover-a".toResponseBody("image/jpeg".toMediaType()))
                        .build()
                } else {
                    Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .body("cover-b".toResponseBody("image/jpeg".toMediaType()))
                        .build()
                }
            })
            .build()

        val service = TestMediaPlaybackService().apply {
            customCallFactory = cancellableCallFactory(client) { cancelledUrl ->
                if (cancelledUrl == urlA) {
                    callACancelled.countDown()
                }
            }
            onDecodeBytes = { bytes ->
                decodedPayloads.add(String(bytes, StandardCharsets.UTF_8))
                callBDecoded.countDown()
                null
            }
        }

        try {
            service.applyStateUpdate(snapshotForCover("Song A", urlA))
            assertTrue("Expected slow request A to start", callAStarted.await(5, TimeUnit.SECONDS))

            service.applyStateUpdate(snapshotForCover("Song B", urlB))

            assertTrue("Expected slow request A to be cancelled immediately on track switch", callACancelled.await(5, TimeUnit.SECONDS))
            assertTrue("Expected fast request B to complete without waiting for A", callBDecoded.await(5, TimeUnit.SECONDS))

            assertEquals(listOf("cover-b"), decodedPayloads.toList())
            assertEquals(urlB, service.currentCoverUrl)

            // Late callback for stale track A must be ignored and never overwrite track B.
            val metadataCountBeforeStale = service.setMetadataCount
            service.applyFetchedArtwork(urlA, null)
            assertEquals(metadataCountBeforeStale, service.setMetadataCount)
        } finally {
            callACancelled.countDown()
            service.onDestroy()
            client.dispatcher.executorService.shutdownNow()
        }
    }

    @Test
    fun artworkInFlightCallIsPreservedOnSameCoverAndCancelledOnBlankInvalidStopOrDestroy() {
        val urlA = "https://p1.music.126.net/track-a.jpg"
        val urlB = "https://p1.music.126.net/track-b.jpg"
        val urlC = "https://p1.music.126.net/track-c.jpg"
        val urlD = "https://p1.music.126.net/track-d.jpg"

        val startedMap = mapOf(
            urlA to CountDownLatch(1),
            urlB to CountDownLatch(1),
            urlC to CountDownLatch(1),
            urlD to CountDownLatch(1),
        )
        val cancelledMap = mapOf(
            urlA to CountDownLatch(1),
            urlB to CountDownLatch(1),
            urlC to CountDownLatch(1),
            urlD to CountDownLatch(1),
        )

        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val url = req.url.toString()
                startedMap[url]?.countDown()
                val cancelLatch = cancelledMap[url]
                if (cancelLatch != null) {
                    try {
                        cancelLatch.await(5, TimeUnit.SECONDS)
                    } catch (_: InterruptedException) {
                        cancelLatch.countDown()
                        throw IOException("Interrupted")
                    }
                    if (chain.call().isCanceled() || cancelLatch.count == 0L) {
                        throw IOException("Canceled")
                    }
                }
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body("late".toResponseBody("image/jpeg".toMediaType()))
                    .build()
            })
            .build()

        val service = TestMediaPlaybackService().apply {
            customCallFactory = cancellableCallFactory(client) { cancelledUrl ->
                cancelledMap[cancelledUrl]?.countDown()
            }
        }

        try {
            // 1) Duplicate update with same coverUrl must NOT cancel in-flight request.
            service.applyStateUpdate(snapshotForCover("Track A", urlA))
            assertTrue(startedMap[urlA]!!.await(5, TimeUnit.SECONDS))
            service.applyStateUpdate(snapshotForCover("Track A", urlA).copy(positionMs = 5_000L))
            assertEquals("Same coverUrl update must not cancel active artwork call", 1L, cancelledMap[urlA]!!.count)

            // 2) Switching to blank coverUrl cancels active call.
            service.applyStateUpdate(snapshotForCover("No Cover", ""))
            assertTrue("Blank coverUrl must cancel active artwork call", cancelledMap[urlA]!!.await(5, TimeUnit.SECONDS))

            // 3) Switching to non-allowlisted URL cancels active call and clears stale artwork.
            val staleArtwork = allocateStubBitmap()
            service.applyStateUpdate(snapshotForCover("Track B", urlB))
            assertTrue(startedMap[urlB]!!.await(5, TimeUnit.SECONDS))
            service.applyFetchedArtwork(urlB, staleArtwork)
            assertEquals(staleArtwork, service.currentArtwork)
            val metadataCountBeforeUntrusted = service.setMetadataCount
            val notifyCountBeforeUntrusted = service.notifyCount
            service.applyStateUpdate(snapshotForCover("Disallowed", "https://evil.example.com/cover.jpg"))
            assertTrue("Disallowed coverUrl must cancel active artwork call", cancelledMap[urlB]!!.await(5, TimeUnit.SECONDS))
            assertNull("Switching to untrusted coverUrl must clear stale currentArtwork", service.currentArtwork)
            assertEquals("https://evil.example.com/cover.jpg", service.currentCoverUrl)
            assertTrue("Clearing stale artwork must update MediaSession metadata", service.setMetadataCount > metadataCountBeforeUntrusted)
            assertTrue("Clearing stale artwork must repost notification", service.notifyCount > notifyCountBeforeUntrusted)

            // 3b) Switching to non-HTTPS untrusted URL on same track metadata also clears stale artwork.
            val staleArtwork2 = allocateStubBitmap()
            service.currentCoverUrl = urlB
            service.currentArtwork = staleArtwork2
            service.applyStateUpdate(snapshotForCover("Track B", "http://p1.music.126.net/insecure-cover.jpg"))
            assertNull("Switching to non-HTTPS coverUrl must clear stale currentArtwork", service.currentArtwork)

            // 4) stopForegroundAndRelease() cancels active call.
            service.applyStateUpdate(snapshotForCover("Track C", urlC))
            assertTrue(startedMap[urlC]!!.await(5, TimeUnit.SECONDS))
            service.stopForegroundAndRelease()
            assertTrue("stopForegroundAndRelease must cancel active artwork call", cancelledMap[urlC]!!.await(5, TimeUnit.SECONDS))

            // 5) onDestroy() cancels active call.
            service.applyStateUpdate(snapshotForCover("Track D", urlD))
            assertTrue(startedMap[urlD]!!.await(5, TimeUnit.SECONDS))
            service.onDestroy()
            assertTrue("onDestroy must cancel active artwork call", cancelledMap[urlD]!!.await(5, TimeUnit.SECONDS))
        } finally {
            cancelledMap.values.forEach { it.countDown() }
            service.onDestroy()
            client.dispatcher.executorService.shutdownNow()
        }
    }

    @Test
    fun artworkStreamingReadEnforcesTwoMiBCapForChunkedUnknownLengthResponses() {
        val exactLimit = ByteArray(MediaPlaybackService.MAX_ARTWORK_BYTES) { 0x2A }
        val exactResult = MediaPlaybackService.readBoundedBytes(ByteArrayInputStream(exactLimit))
        assertNotNull("Exact 2 MiB artwork must be accepted", exactResult)
        assertEquals(MediaPlaybackService.MAX_ARTWORK_BYTES, exactResult!!.size)

        // Streaming 10 MiB chunked payload (contentLength == -1L) must abort right after 2 MiB.
        val totalStreamBytes = 10 * 1024 * 1024
        val bytesReadDirect = AtomicInteger(0)
        val countingOversizedStream = object : InputStream() {
            private var remaining = totalStreamBytes
            override fun read(): Int {
                if (remaining <= 0) return -1
                remaining--
                bytesReadDirect.incrementAndGet()
                return 0x55
            }

            override fun read(b: ByteArray, off: Int, len: Int): Int {
                if (remaining <= 0) return -1
                val chunk = minOf(len, remaining)
                b.fill(0x55, off, off + chunk)
                remaining -= chunk
                bytesReadDirect.addAndGet(chunk)
                return chunk
            }
        }
        val oversizedResult = MediaPlaybackService.readBoundedBytes(countingOversizedStream)
        assertNull("Artwork exceeding 2 MiB by even 1 byte must be rejected", oversizedResult)
        assertTrue(
            "Streaming read must stop shortly after 2 MiB instead of reading full 10 MiB (read=${bytesReadDirect.get()})",
            bytesReadDirect.get() <= MediaPlaybackService.MAX_ARTWORK_BYTES + 16 * 1024,
        )

        // End-to-end check via fetchArtworkAsync with OkHttp contentLength() == -1L (chunked).
        val bytesReadHttp = AtomicInteger(0)
        val responseClosed = CountDownLatch(1)
        val decodeCalls = AtomicInteger(0)
        val chunkedClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val rawStream = object : InputStream() {
                    private var remaining = totalStreamBytes
                    override fun read(): Int {
                        if (remaining <= 0) return -1
                        remaining--
                        bytesReadHttp.incrementAndGet()
                        return 0x7F
                    }

                    override fun read(b: ByteArray, off: Int, len: Int): Int {
                        if (remaining <= 0) return -1
                        val chunk = minOf(len, remaining)
                        b.fill(0x7F, off, off + chunk)
                        remaining -= chunk
                        bytesReadHttp.addAndGet(chunk)
                        return chunk
                    }

                    override fun close() {
                        responseClosed.countDown()
                    }
                }
                val chunkedBody = object : ResponseBody() {
                    override fun contentType() = "image/jpeg".toMediaType()
                    override fun contentLength(): Long = -1L
                    override fun source(): BufferedSource = rawStream.source().buffer()
                }
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body(chunkedBody)
                    .build()
            })
            .build()

        val service = TestMediaPlaybackService().apply {
            customCallFactory = chunkedClient
            onDecodeBytes = {
                decodeCalls.incrementAndGet()
                null
            }
        }

        try {
            service.applyStateUpdate(snapshotForCover("Chunked Oversized", "https://p1.music.126.net/oversized.jpg"))
            assertTrue("Oversized chunked response body must be closed promptly", responseClosed.await(2, TimeUnit.SECONDS))
            assertEquals("Oversized artwork must never reach bitmap decoding", 0, decodeCalls.get())
            assertTrue(
                "HTTP chunked stream must abort right after 2 MiB (read=${bytesReadHttp.get()})",
                bytesReadHttp.get() <= MediaPlaybackService.MAX_ARTWORK_BYTES + 64 * 1024,
            )
            println("[Benchmark] Oversized 10 MiB chunked artwork aborted after ${bytesReadHttp.get()} bytes")
        } finally {
            service.onDestroy()
            chunkedClient.dispatcher.executorService.shutdownNow()
        }
    }

    @Test
    fun repostNotificationAfterPermissionGrantForcesNotifyEvenWhenVisualKeyUnchanged() {
        val previousService = MediaPlaybackService.activeInstance
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.pendingForegroundStart = false
            val service = TestMediaPlaybackService().apply {
                onMainThread = true
                isPlaying = true
                isForeground = false
            }
            MediaPlaybackService.activeInstance = service

            // Initial publish promotes to foreground and caches lastPublishedVisualKey.
            service.publishNotification()
            assertTrue(service.isForeground)
            assertEquals(1, service.startForegroundCount)
            assertEquals(0, service.notifyCount)

            // Regular publish with identical visual key is skipped.
            service.publishNotification()
            assertEquals(0, service.notifyCount)

            // Permission grant forces notification repost via performNotify().
            MediaPlaybackService.repostNotificationAfterPermissionGrant()
            assertEquals(1, service.notifyCount)
            assertEquals(1, service.startForegroundCount)
        } finally {
            MediaPlaybackService.activeInstance = previousService
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    @Test
    fun repostNotificationAfterPermissionGrantPostsOffMainThreadAndPromotesPlayingSession() {
        val previousService = MediaPlaybackService.activeInstance
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.pendingForegroundStart = false
            val bgService = TestMediaPlaybackService().apply {
                onMainThread = false
                isPlaying = true
                isForeground = true
            }
            MediaPlaybackService.activeInstance = bgService

            MediaPlaybackService.repostNotificationAfterPermissionGrant()

            assertEquals(0, bgService.notifyCount)
            assertEquals(1, bgService.postedRunnables.size)

            bgService.postedRunnables.removeAt(0).run()
            assertEquals(1, bgService.notifyCount)

            // Active playing session not yet in foreground should promote via startForeground.
            val nonForegroundPlaying = TestMediaPlaybackService().apply {
                onMainThread = true
                isPlaying = true
                isForeground = false
            }
            MediaPlaybackService.activeInstance = nonForegroundPlaying

            MediaPlaybackService.repostNotificationAfterPermissionGrant()
            assertTrue(nonForegroundPlaying.isForeground)
            assertEquals(1, nonForegroundPlaying.startForegroundCount)
        } finally {
            MediaPlaybackService.activeInstance = previousService
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    @Test
    fun repostNotificationAfterPermissionGrantIsSafeNoOpWhenInactiveOrDestroyed() {
        val previousService = MediaPlaybackService.activeInstance
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.pendingForegroundStart = false

            // No running service.
            MediaPlaybackService.activeInstance = null
            MediaPlaybackService.repostNotificationAfterPermissionGrant()

            // Idle service (neither foreground nor playing).
            val idleService = TestMediaPlaybackService().apply {
                onMainThread = true
                isPlaying = false
                isForeground = false
            }
            MediaPlaybackService.activeInstance = idleService
            MediaPlaybackService.repostNotificationAfterPermissionGrant()
            assertEquals(0, idleService.startForegroundCount)
            assertEquals(0, idleService.notifyCount)

            // Destroyed service.
            val destroyedService = TestMediaPlaybackService().apply {
                onMainThread = true
                isPlaying = true
                isForeground = true
                isDestroyed = true
            }
            MediaPlaybackService.activeInstance = destroyedService
            MediaPlaybackService.repostNotificationAfterPermissionGrant()
            assertEquals(0, destroyedService.startForegroundCount)
            assertEquals(0, destroyedService.notifyCount)
        } finally {
            MediaPlaybackService.activeInstance = previousService
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    @Test
    fun mainActivityOnlyTriggersNotificationRepostOnDeniedToGrantedTransition() {
        assertTrue(
            MainActivity.shouldRepostNotificationOnPermissionChange(
                previouslyGranted = false,
                currentlyGranted = true,
            ),
        )
        assertFalse(
            MainActivity.shouldRepostNotificationOnPermissionChange(
                previouslyGranted = true,
                currentlyGranted = true,
            ),
        )
        assertFalse(
            MainActivity.shouldRepostNotificationOnPermissionChange(
                previouslyGranted = true,
                currentlyGranted = false,
            ),
        )
        assertFalse(
            MainActivity.shouldRepostNotificationOnPermissionChange(
                previouslyGranted = false,
                currentlyGranted = false,
            ),
        )
    }

    @Test
    fun playbackStateExposesDurationSeekActionSpeedPositionUpdateTimeAndAndroid13CloseCustomAction() {
        val previousListener = MediaPlaybackService.actionListener
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false
            val dispatched = mutableListOf<Pair<String, Long?>>()
            MediaPlaybackService.actionListener = { action, pos, _ -> dispatched.add(action to pos) }

            val service = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 12_345L
            }
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "夜曲",
                    artist = "周杰伦",
                    album = "十一月的萧邦",
                    coverUrl = "",
                    isPlaying = true,
                    durationMs = 226_000L,
                    positionMs = 45_000L,
                ),
            )

            val metadataSpec = service.buildMediaMetadataSpec()
            assertEquals("夜曲", metadataSpec.title)
            assertEquals("周杰伦", metadataSpec.artist)
            assertEquals("十一月的萧邦", metadataSpec.album)
            assertEquals(226_000L, metadataSpec.durationMs)
            assertNotNull(service.buildMediaMetadata(metadataSpec))

            val playingState = service.playbackStates.last()
            assertEquals(PlaybackStateCompat.STATE_PLAYING, playingState.state)
            assertEquals(45_000L, playingState.position)
            assertEquals(1.0f, playingState.playbackSpeed, 0.001f)
            assertEquals(12_345L, playingState.lastPositionUpdateTime)
            assertTrue((playingState.actions and PlaybackStateCompat.ACTION_SEEK_TO) != 0L)
            assertEquals(1, playingState.customActions.size)
            assertEquals(MediaPlaybackService.CUSTOM_ACTION_CLOSE, playingState.customActions[0].action)
            assertEquals("Close", playingState.customActions[0].name.toString())
            assertEquals(R.drawable.ic_media_close, playingState.customActions[0].icon)

            // Pausing 8 seconds later snapshots interpolated live position instead of jumping backwards.
            service.elapsedRealtimeMs = 20_345L
            service.handleControlAction("pause")

            val pausedState = service.playbackStates.last()
            assertEquals(PlaybackStateCompat.STATE_PAUSED, pausedState.state)
            assertEquals(53_000L, pausedState.position)
            assertEquals(0.0f, pausedState.playbackSpeed, 0.001f)
            assertEquals(20_345L, pausedState.lastPositionUpdateTime)
            assertEquals(1, pausedState.customActions.size)
            assertEquals(MediaPlaybackService.CUSTOM_ACTION_CLOSE, pausedState.customActions[0].action)
            assertEquals(listOf("pause" to null), dispatched)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.actionListener = previousListener
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    @Test
    fun mediaSessionCallbackDispatchesSeekToAndCustomCloseActionAndClearsSession() {
        val previousListener = MediaPlaybackService.actionListener
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false
            val dispatched = mutableListOf<Pair<String, Long?>>()
            MediaPlaybackService.actionListener = { action, pos, _ -> dispatched.add(action to pos) }

            val service = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 50_000L
            }
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Track",
                    artist = "Artist",
                    album = "Album",
                    coverUrl = "",
                    isPlaying = true,
                    durationMs = 200_000L,
                    positionMs = 10_000L,
                ),
            )
            val callback = service.createMediaSessionCallback()

            // Seek callback updates native position/PlaybackState and forwards clamped ms to frontend.
            callback.onSeekTo(123_456L)
            assertEquals(123_456L, service.positionMs)
            assertEquals(123_456L, service.playbackStates.last().position)
            callback.onSeekTo(999_000L)
            assertEquals(200_000L, service.positionMs)

            // Unknown custom actions are ignored cleanly.
            callback.onCustomAction("top.izuna.foliamajor.android.custom_action.UNKNOWN", null)
            assertTrue(service.isPlaying)
            assertEquals(0, service.stopSelfCount)

            // Android 13+ CustomAction Close pauses frontend, clears PlaybackState, deactivates session, and stops service.
            val genBefore = MediaPlaybackService.currentCloseGeneration()
            callback.onCustomAction(MediaPlaybackService.CUSTOM_ACTION_CLOSE, null)

            assertTrue(MediaPlaybackService.dismissedByUser)
            assertEquals(genBefore + 1L, MediaPlaybackService.currentCloseGeneration())
            assertFalse(service.isPlaying)
            assertFalse(service.isForeground)
            assertEquals(PlaybackStateCompat.STATE_NONE, service.playbackStates.last().state)
            assertEquals(0L, service.playbackStates.last().actions)
            assertTrue(service.playbackStates.last().customActions.isEmpty())
            assertEquals(false, service.sessionActiveChanges.last())
            assertEquals(1, service.stopForegroundCount)
            assertEquals(1, service.releaseLocksCount)
            assertEquals(1, service.stopSelfCount)
            assertEquals(
                listOf(
                    "seekTo" to 123_456L,
                    "seekTo" to 200_000L,
                    "close" to null,
                ),
                dispatched,
            )
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.actionListener = previousListener
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    @Test
    fun notificationLayoutSpecConfiguresLegacyCloseActionCancelButtonAndMediaStyleDefaults() {
        assertEquals("close", MediaPlaybackService.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_CLOSE))
        assertEquals("close", MediaPlaybackService.resolveCustomAction(MediaPlaybackService.CUSTOM_ACTION_CLOSE))
        assertNull(MediaPlaybackService.resolveCustomAction("unknown"))

        val service = TestMediaPlaybackService().apply {
            isPlaying = true
            elapsedRealtimeMs = 15_000L
        }
        val playingLayout = service.buildNotificationLayoutSpec()
        assertEquals(listOf("previous", "pause", "next", "close"), playingLayout.actions.map { it.id })
        assertEquals(R.drawable.ic_media_close, playingLayout.actions[3].iconRes)
        assertEquals(MediaPlaybackService.ACTION_CLOSE, playingLayout.actions[3].intentAction)
        assertEquals(listOf(0, 1, 2), playingLayout.compactActionIndices)
        assertTrue(playingLayout.showCancelButton)
        assertEquals(MediaPlaybackService.ACTION_CLOSE, playingLayout.cancelIntentAction)
        assertEquals(MediaPlaybackService.ACTION_CLOSE, playingLayout.deleteIntentAction)
        assertEquals(NotificationCompat.VISIBILITY_PUBLIC, playingLayout.visibility)
        assertEquals(NotificationCompat.CATEGORY_TRANSPORT, playingLayout.category)
        assertTrue(playingLayout.ongoing)

        service.isPlaying = false
        val pausedLayout = service.buildNotificationLayoutSpec()
        assertEquals(listOf("previous", "play", "next", "close"), pausedLayout.actions.map { it.id })
        assertFalse(pausedLayout.ongoing)
    }

    @Test
    fun closeDismissalPreventsStaleOrPausedResurrectionUntilAcknowledgedResume() {
        val previousService = MediaPlaybackService.activeInstance
        val previousListener = MediaPlaybackService.actionListener
        val previousPending = MediaPlaybackService.pendingForegroundStart
        val previousPendingService = MediaPlaybackService.pendingServiceStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.pendingServiceStart = false
            MediaPlaybackService.actionListener = { _, _, _ -> }

            val service = TestMediaPlaybackService().apply {
                onMainThread = true
                isPlaying = true
                isForeground = true
            }
            MediaPlaybackService.activeInstance = service

            service.handleControlAction("close")
            val closeGen = MediaPlaybackService.currentCloseGeneration()
            assertTrue(MediaPlaybackService.dismissedByUser)
            assertTrue(service.isStopping)
            assertNull(MediaPlaybackService.activeInstance)
            assertTrue(closeGen > 0L)

            // Direct WebView dispatch script for close carries closeGeneration and omits positionMs.
            val closeSeq = FoliaAndroidPlugin.nextMediaActionSeq()
            val closeScript = FoliaAndroidPlugin.buildMediaActionDispatchScript(closeSeq, "close", null, closeGen)
            val closeDetail = JSONObject(
                closeScript.substring(
                    closeScript.indexOf("{detail:") + "{detail:".length,
                    closeScript.lastIndexOf("}));"),
                ),
            )
            assertEquals("close", closeDetail.getString("action"))
            assertEquals(closeGen, closeDetail.getLong("closeGeneration"))
            assertFalse(closeDetail.has("positionMs"))

            val nextService = TestMediaPlaybackService().apply {
                onMainThread = true
            }
            MediaPlaybackService.activeInstance = nextService

            // 1) Stale in-flight playing update from before close must be suppressed.
            val stalePlaying = MediaPlaybackStateSnapshot(
                title = "Song",
                artist = "Artist",
                album = "Album",
                coverUrl = "",
                isPlaying = true,
                durationMs = 180_000L,
                positionMs = 30_000L,
                closeAckGeneration = closeGen - 1L,
            )
            assertTrue(MediaPlaybackService.shouldSuppressStateUpdate(true, closeGen, stalePlaying))
            nextService.applyStateUpdate(stalePlaying)
            assertEquals(0, nextService.startForegroundCount)
            assertEquals(0, nextService.notifyCount)
            assertTrue(MediaPlaybackService.dismissedByUser)

            // 2) Paused update even with matching closeAckGeneration must stay suppressed.
            val pausedAfterClose = stalePlaying.copy(isPlaying = false, closeAckGeneration = closeGen)
            assertTrue(MediaPlaybackService.shouldSuppressStateUpdate(true, closeGen, pausedAfterClose))
            nextService.applyStateUpdate(pausedAfterClose)
            assertEquals(0, nextService.startForegroundCount)
            assertEquals(0, nextService.notifyCount)

            // 3) Permission grant repost and background foreground promotion must not resurrect a closed notification.
            nextService.isPlaying = true
            MediaPlaybackService.repostNotificationAfterPermissionGrant()
            MediaPlaybackService.ensureForegroundForBackground()
            assertEquals(0, nextService.startForegroundCount)
            assertEquals(0, nextService.notifyCount)
            nextService.isPlaying = false

            // 4) Suppressed update with pendingForegroundStart satisfies startForeground before stopping cleanly.
            val suppressedFgService = TestMediaPlaybackService().apply {
                onMainThread = true
            }
            MediaPlaybackService.pendingForegroundStart = true
            suppressedFgService.applyStateUpdate(stalePlaying)
            assertFalse(MediaPlaybackService.pendingForegroundStart)
            assertTrue(suppressedFgService.isStopping)
            assertEquals(1, suppressedFgService.startForegroundCount)
            assertEquals(1, suppressedFgService.stopSelfCount)

            // 5) Genuine resumed playback acknowledging closeGen clears dismissal and shows notification again.
            val resumedPlaying = stalePlaying.copy(isPlaying = true, closeAckGeneration = closeGen)
            assertFalse(MediaPlaybackService.shouldSuppressStateUpdate(true, closeGen, resumedPlaying))
            nextService.applyStateUpdate(resumedPlaying)
            assertFalse(MediaPlaybackService.dismissedByUser)
            assertTrue(nextService.isPlaying)
            assertTrue(nextService.isForeground)
            assertEquals(1, nextService.startForegroundCount)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = previousService
            MediaPlaybackService.actionListener = previousListener
            MediaPlaybackService.pendingForegroundStart = previousPending
            MediaPlaybackService.pendingServiceStart = previousPendingService
        }
    }

    @Test
    fun inlineLocalArtworkDataUrlDecodesBoundedImagesAndPopulatesNotificationArtwork() {
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false

            val rawBytes = byteArrayOf(0xff.toByte(), 0xd8.toByte(), 0xff.toByte(), 0xd9.toByte())
            val jpegDataUrl = "data:image/jpeg;base64,${Base64Compat.encodeToString(rawBytes)}"
            val pngDataUrl = "data:image/png;base64,${Base64Compat.encodeToString(rawBytes)}"

            assertNotNull(MediaPlaybackService.decodeInlineArtworkDataUrl(jpegDataUrl))
            assertNotNull(MediaPlaybackService.decodeInlineArtworkDataUrl(pngDataUrl))
            assertFalse("Network allowlist must remain strictly HTTPS CDNs", MediaPlaybackService.isAllowedArtworkUrl(jpegDataUrl))
            assertNull(MediaPlaybackService.decodeInlineArtworkDataUrl("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="))
            assertNull(MediaPlaybackService.decodeInlineArtworkDataUrl("data:image/jpeg;base64,!!!invalid!!!"))
            val oversized = "data:image/jpeg;base64," + "A".repeat(MediaPlaybackService.MAX_INLINE_ARTWORK_BASE64_CHARS + 4)
            assertNull(MediaPlaybackService.decodeInlineArtworkDataUrl(oversized))

            val decodedBitmap = allocateStubBitmap()
            val decodeThreadName = java.util.concurrent.atomic.AtomicReference<String?>()
            val decodeFinished = CountDownLatch(1)
            val service = TestMediaPlaybackService().apply {
                onDecodeBytes = {
                    decodeThreadName.set(Thread.currentThread().name)
                    decodeFinished.countDown()
                    decodedBitmap
                }
            }
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Local Track",
                    artist = "Local Artist",
                    album = "Local Album",
                    coverUrl = jpegDataUrl,
                    isPlaying = true,
                    durationMs = 190_000L,
                    positionMs = 0L,
                ),
            )
            // Initial notification posts immediately without blocking main thread on inline decode.
            assertEquals(1, service.startForegroundCount)
            assertTrue("Inline artwork decode must complete on background thread", decodeFinished.await(5, TimeUnit.SECONDS))
            assertTrue(
                "Expected decode on folia-media-artwork worker, was ${decodeThreadName.get()}",
                decodeThreadName.get().orEmpty().startsWith("folia-media-artwork-"),
            )
            val posted = service.awaitPostedRunnable(5_000L)
            assertNotNull("Expected main-thread artwork update runnable", posted)
            service.awaitInlineArtworkTasks(5_000L)
            service.postedRunnables.toList().forEach { it.run() }
            assertEquals(decodedBitmap, service.currentArtwork)
            assertTrue(service.buildMediaMetadataSpec().hasArtwork)
            assertTrue(service.setMetadataCount > 0)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    @Test
    fun inlineArtworkAsyncDecodeDropsStaleTrackAndStoppedServiceResults() {
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false

            val track1Bytes = byteArrayOf(1, 2, 3, 4)
            val track2Bytes = byteArrayOf(5, 6, 7, 8)
            val track1Url = "data:image/jpeg;base64,${Base64Compat.encodeToString(track1Bytes)}"
            val track2Url = "data:image/jpeg;base64,${Base64Compat.encodeToString(track2Bytes)}"
            val bitmap1 = allocateStubBitmap()
            val bitmap2 = allocateStubBitmap()

            val track1DecodeStarted = CountDownLatch(1)
            val allowTrack1DecodeFinish = CountDownLatch(1)
            val track2Decoded = CountDownLatch(1)
            val service = TestMediaPlaybackService().apply {
                onDecodeBytes = { bytes ->
                    if (bytes.contentEquals(track1Bytes)) {
                        track1DecodeStarted.countDown()
                        allowTrack1DecodeFinish.await(2, TimeUnit.SECONDS)
                        bitmap1
                    } else {
                        track2Decoded.countDown()
                        bitmap2
                    }
                }
            }

            service.applyStateUpdate(
                MediaPlaybackStateSnapshot("Track 1", "A", "Alb", track1Url, true, 120_000L, 0L),
            )
            assertTrue(track1DecodeStarted.await(5, TimeUnit.SECONDS))

            // Rapidly switch to Track 2 while Track 1 is still decoding.
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot("Track 2", "A", "Alb", track2Url, true, 120_000L, 0L),
            )
            allowTrack1DecodeFinish.countDown()
            assertTrue(track2Decoded.await(5, TimeUnit.SECONDS))

            service.awaitInlineArtworkTasks(5_000L)
            assertNotNull("Expected main-thread artwork update runnable", service.awaitPostedRunnable(5_000L))
            service.postedRunnables.toList().forEach { it.run() }
            assertEquals("Stale Track 1 artwork must not overwrite Track 2", bitmap2, service.currentArtwork)

            // Stopping the service discards late decode results.
            val track3Bytes = byteArrayOf(9, 10, 11, 12)
            val track3Url = "data:image/png;base64,${Base64Compat.encodeToString(track3Bytes)}"
            val track3Started = CountDownLatch(1)
            val allowTrack3Finish = CountDownLatch(1)
            val service2 = TestMediaPlaybackService().apply {
                onDecodeBytes = {
                    track3Started.countDown()
                    allowTrack3Finish.await(5, TimeUnit.SECONDS)
                    bitmap1
                }
            }
            try {
                service2.applyStateUpdate(
                    MediaPlaybackStateSnapshot("Track 3", "A", "Alb", track3Url, true, 120_000L, 0L),
                )
                assertTrue(track3Started.await(5, TimeUnit.SECONDS))
                service2.initiateStop(satisfyPendingForeground = true)
                allowTrack3Finish.countDown()
                service2.awaitInlineArtworkTasks(5_000L)
                service2.postedRunnables.toList().forEach { it.run() }
                assertNull("Stopped service must never apply late inline artwork", service2.currentArtwork)
            } finally {
                allowTrack3Finish.countDown()
            }
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    private fun fakeIntent(
        action: String?,
        booleans: Map<String, Boolean> = emptyMap(),
        strings: Map<String, String> = emptyMap(),
        longs: Map<String, Long> = emptyMap(),
        authorized: Boolean = true,
    ): Intent {
        val mergedStrings = LinkedHashMap(strings)
        return object : Intent() {
            override fun getAction(): String? = action
            override fun putExtra(name: String?, value: String?): Intent {
                if (name != null && value != null) {
                    mergedStrings[name] = value
                }
                return this
            }
            override fun getBooleanExtra(name: String?, defaultValue: Boolean): Boolean =
                if (name != null && booleans.containsKey(name)) booleans.getValue(name) else defaultValue
            override fun getStringExtra(name: String?): String? =
                if (name != null) mergedStrings[name] else null
            override fun getLongExtra(name: String?, defaultValue: Long): Long =
                if (name != null && longs.containsKey(name)) longs.getValue(name) else defaultValue
        }.also { intent ->
            if (authorized && !mergedStrings.containsKey(MediaPlaybackService.EXTRA_INTERNAL_COMMAND_TOKEN)) {
                MediaPlaybackService.attachInternalCommandToken(intent)
            }
        }
    }

    @Test
    fun onStartCommandSatisfiesForegroundContractAcrossStopFinalizedNullUnknownAndMediaButtonUpPaths() {
        val previousPending = MediaPlaybackService.pendingForegroundStart
        val previousListener = MediaPlaybackService.actionListener
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.actionListener = { _, _, _ -> }

            // 1) stopFinalized == true followed by another startForegroundService(ACTION_UPDATE)
            val finalizedService = TestMediaPlaybackService()
            MediaPlaybackService.pendingForegroundStart = false
            finalizedService.initiateStop(satisfyPendingForeground = true)
            assertEquals(1, finalizedService.stopSelfCount)
            assertEquals(0, finalizedService.startForegroundCount)

            val lateUpdateIntent = fakeIntent(
                action = MediaPlaybackService.ACTION_UPDATE,
                booleans = mapOf(
                    MediaPlaybackService.EXTRA_STARTED_FOREGROUND to true,
                    MediaPlaybackService.EXTRA_IS_PLAYING to true,
                ),
                strings = mapOf(MediaPlaybackService.EXTRA_TITLE to "Late Track"),
            )
            finalizedService.onStartCommand(lateUpdateIntent, 0, 2)
            assertFalse("pendingForegroundStart must be cleared after stopFinalized race", MediaPlaybackService.pendingForegroundStart)
            assertEquals("Must still call startForeground even after stopFinalized", 1, finalizedService.startForegroundCount)
            assertEquals("Must stopForeground after satisfying contract", 1, finalizedService.stopForegroundCount)
            assertEquals("Must call stopSelf again after satisfying late foreground start", 2, finalizedService.stopSelfCount)

            // 2) Null intent with pendingForegroundStart == true
            val nullIntentService = TestMediaPlaybackService()
            MediaPlaybackService.pendingForegroundStart = true
            nullIntentService.onStartCommand(null, 0, 3)
            assertFalse(MediaPlaybackService.pendingForegroundStart)
            assertEquals(1, nullIntentService.startForegroundCount)
            assertTrue(nullIntentService.isForeground)

            // 3) Unknown action with EXTRA_STARTED_FOREGROUND == true
            val unknownActionService = TestMediaPlaybackService()
            MediaPlaybackService.pendingForegroundStart = false
            val unknownIntent = fakeIntent(
                action = "top.izuna.foliamajor.android.action.UNKNOWN",
                booleans = mapOf(MediaPlaybackService.EXTRA_STARTED_FOREGROUND to true),
            )
            unknownActionService.onStartCommand(unknownIntent, 0, 4)
            assertFalse(MediaPlaybackService.pendingForegroundStart)
            assertEquals(1, unknownActionService.startForegroundCount)
            assertTrue(unknownActionService.isForeground)

            // 4) ACTION_MEDIA_BUTTON with KeyEvent.ACTION_UP while not foreground (no actionListener -> satisfy + stop)
            MediaPlaybackService.actionListener = null
            val mediaUpNoListenerService = TestMediaPlaybackService().apply {
                mediaKeyPressResolver = { MediaKeyPress(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_MEDIA_PLAY) }
            }
            MediaPlaybackService.pendingForegroundStart = false
            val mediaUpIntent = fakeIntent(action = Intent.ACTION_MEDIA_BUTTON)
            mediaUpNoListenerService.onStartCommand(mediaUpIntent, 0, 5)
            assertFalse(MediaPlaybackService.pendingForegroundStart)
            assertEquals(1, mediaUpNoListenerService.startForegroundCount)
            assertEquals(1, mediaUpNoListenerService.stopForegroundCount)
            assertEquals(1, mediaUpNoListenerService.stopSelfCount)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = previousPending
            MediaPlaybackService.actionListener = previousListener
        }
    }

    @Test
    fun mediaButtonReceiverComponentManifestAndOnStartCommandDispatchWorkTogether() {
        val previousPending = MediaPlaybackService.pendingForegroundStart
        val previousListener = MediaPlaybackService.actionListener
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false

            // 1) Verify AndroidManifest.xml registers MediaButtonReceiver, service filter, and configChanges
            val manifestFile = listOf(
                File("src/main/AndroidManifest.xml"),
                File("app/src/main/AndroidManifest.xml"),
                File("android/app/src/main/AndroidManifest.xml"),
            ).first { it.exists() }
            val manifestXml = manifestFile.readText(StandardCharsets.UTF_8)
            assertTrue(
                "AndroidManifest.xml must declare androidx.media.session.MediaButtonReceiver",
                manifestXml.contains("""android:name="androidx.media.session.MediaButtonReceiver""""),
            )
            assertTrue(
                "AndroidManifest.xml must declare android.intent.action.MEDIA_BUTTON",
                manifestXml.contains("""android:name="android.intent.action.MEDIA_BUTTON""""),
            )
            for (
                configFlag in listOf(
                    "fontScale",
                    "layoutDirection",
                    "mcc",
                    "mnc",
                    "fontWeightAdjustment",
                    "colorMode",
                    "touchscreen",
                )
            ) {
                assertTrue(
                    "MainActivity android:configChanges must include $configFlag",
                    manifestXml.contains(configFlag),
                )
            }

            // 2) Verify MediaPlaybackService binds MediaButtonReceiver component class
            val service = TestMediaPlaybackService()
            assertEquals(MediaButtonReceiver::class.java, service.mediaButtonReceiverClass())
            assertNotNull(service.createMediaButtonReceiverComponent())

            // 3) Verify onStartCommand dispatches ACTION_MEDIA_BUTTON ACTION_DOWN events to actionListener
            val dispatched = mutableListOf<String>()
            MediaPlaybackService.actionListener = { action, _, _ -> dispatched.add(action) }

            val playIntent = fakeIntent(action = Intent.ACTION_MEDIA_BUTTON)
            service.mediaKeyPressResolver = { MediaKeyPress(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_PLAY) }
            service.onStartCommand(playIntent, 0, 1)
            assertEquals(listOf("play"), dispatched)
            assertTrue(service.isForeground)
            assertFalse(MediaPlaybackService.pendingForegroundStart)

            val nextIntent = fakeIntent(action = Intent.ACTION_MEDIA_BUTTON)
            service.mediaKeyPressResolver = { MediaKeyPress(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_NEXT) }
            service.onStartCommand(nextIntent, 0, 2)
            assertEquals(listOf("play", "next"), dispatched)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = previousPending
            MediaPlaybackService.actionListener = previousListener
        }
    }

    private class FakeWakeLockHandle(private val nowProvider: () -> Long) : WakeLockHandle {
        var heldUntilMs: Long = Long.MIN_VALUE
        var acquireCount: Int = 0
        var releaseCount: Int = 0
        var acquiredTimeouts = mutableListOf<Long>()
        var throwOnAcquire: Exception? = null
        var throwOnRelease: Exception? = null

        override val isHeld: Boolean
            get() = heldUntilMs > nowProvider()

        override fun acquire(timeoutMs: Long) {
            throwOnAcquire?.let { throw it }
            acquireCount++
            acquiredTimeouts.add(timeoutMs)
            heldUntilMs = nowProvider() + timeoutMs
        }

        override fun release() {
            throwOnRelease?.let { throw it }
            releaseCount++
            heldUntilMs = Long.MIN_VALUE
        }
    }

    private class FakeWakeLockScheduler(private val nowProvider: () -> Long) : WakeLockScheduler {
        data class ScheduledTask(val runAtMs: Long, val task: Runnable)

        val scheduled = mutableListOf<ScheduledTask>()
        var cancelCount: Int = 0

        override fun schedule(delayMs: Long, task: Runnable) {
            scheduled.add(ScheduledTask(nowProvider() + delayMs, task))
        }

        override fun cancel(task: Runnable) {
            cancelCount++
            scheduled.removeAll { it.task === task }
        }

        fun runDueTasks(nowMs: Long) {
            while (true) {
                val next = scheduled.filter { it.runAtMs <= nowMs }.minByOrNull { it.runAtMs } ?: break
                scheduled.remove(next)
                next.task.run()
            }
        }
    }

    @Test
    fun wakeLockControllerRenewsPartialWakeLockAcrossLongScreenOffPlaybackWithoutExpiring() {
        assertTrue(MediaPlaybackService.WAKE_LOCK_LEASE_MS > MediaPlaybackService.WAKE_LOCK_RENEW_INTERVAL_MS)
        assertTrue(MediaPlaybackService.WAKE_LOCK_RENEW_INTERVAL_MS >= 60_000L)

        var nowMs = 1_000L
        var aliveAndPlaying = true
        val handle = FakeWakeLockHandle { nowMs }
        val scheduler = FakeWakeLockScheduler { nowMs }
        val controller = PlaybackWakeLockController(
            handle = handle,
            scheduler = scheduler,
            nowElapsedMs = { nowMs },
            shouldKeepRenewing = { aliveAndPlaying },
        )

        // Start playback: acquires bounded lease and schedules renewal before expiry.
        controller.acquireForPlayback()
        assertTrue(handle.isHeld)
        assertTrue(controller.isRenewalScheduled)
        assertEquals(1, handle.acquireCount)
        assertEquals(MediaPlaybackService.WAKE_LOCK_LEASE_MS, handle.acquiredTimeouts.last())

        // Simulate 5 hours of continuous screen-off playback with periodic 10s state heartbeats.
        val totalDurationMs = 5 * 60 * 60 * 1000L
        val stepMs = 10_000L
        val endMs = nowMs + totalDurationMs
        while (nowMs < endMs) {
            nowMs += stepMs
            scheduler.runDueTasks(nowMs)
            assertTrue("WakeLock must never expire during continuous playback at t=$nowMs", handle.isHeld)
            // Heartbeat acquireForPlayback() calls must not spam acquire() or starve renewal.
            controller.acquireForPlayback()
        }

        val expectedMinimumRenewals = (totalDurationMs / MediaPlaybackService.WAKE_LOCK_RENEW_INTERVAL_MS).toInt()
        assertTrue(
            "Expected at least $expectedMinimumRenewals renewals across 5h, got ${handle.acquireCount}",
            handle.acquireCount >= expectedMinimumRenewals,
        )
        // Must not have spammed acquire() on every 10s heartbeat (1800 ticks).
        assertTrue("Expected bounded acquire count, got ${handle.acquireCount}", handle.acquireCount <= expectedMinimumRenewals + 2)
    }

    @Test
    fun wakeLockControllerRecoversFromExternalReleaseAndStopsRenewingOnPauseStopOrDestroy() {
        var nowMs = 5_000L
        var aliveAndPlaying = true
        val handle = FakeWakeLockHandle { nowMs }
        val scheduler = FakeWakeLockScheduler { nowMs }
        val controller = PlaybackWakeLockController(
            handle = handle,
            scheduler = scheduler,
            nowElapsedMs = { nowMs },
            shouldKeepRenewing = { aliveAndPlaying },
        )

        controller.acquireForPlayback()
        assertEquals(1, handle.acquireCount)
        assertTrue(handle.isHeld)

        // Simulate OEM/OS prematurely releasing the WakeLock before renewal interval elapses.
        handle.heldUntilMs = Long.MIN_VALUE
        assertFalse(handle.isHeld)
        nowMs += 30_000L
        controller.acquireForPlayback()
        assertTrue("Expected WakeLock re-acquired after external drop", handle.isHeld)
        assertEquals(2, handle.acquireCount)

        // Pause cancels scheduled renewal immediately without releasing during grace window.
        controller.onPlaybackPaused()
        assertFalse(controller.isRenewalScheduled)
        assertTrue(scheduler.scheduled.isEmpty())
        assertTrue(handle.isHeld)

        // Even if a stale renew tick fires after pause, it must not re-acquire.
        val acquiresBeforeStaleTick = handle.acquireCount
        controller.onRenewTick()
        assertEquals(acquiresBeforeStaleTick, handle.acquireCount)
        assertFalse(controller.isRenewalScheduled)

        // Release on grace expiry / stop / destroy releases WakeLock idempotently (no double release).
        controller.release()
        assertFalse(handle.isHeld)
        assertEquals(1, handle.releaseCount)
        controller.release()
        assertEquals(1, handle.releaseCount)

        // If service dies while a renew tick was queued, tick must not re-acquire.
        controller.acquireForPlayback()
        assertEquals(3, handle.acquireCount)
        aliveAndPlaying = false
        nowMs += MediaPlaybackService.WAKE_LOCK_RENEW_INTERVAL_MS
        scheduler.runDueTasks(nowMs)
        assertEquals(3, handle.acquireCount)
        assertFalse(controller.isRenewalScheduled)

        // Transition hold while paused acquires bounded lease without scheduling indefinite renewal.
        controller.release()
        assertFalse(handle.isHeld)
        controller.acquireForTransition()
        assertTrue(handle.isHeld)
        assertFalse(controller.isRenewalScheduled)
        assertTrue(scheduler.scheduled.isEmpty())
    }

    // --- Pillar 1: Unified MediaButtonReceiver dispatch, multi-click state machine, and fast-forward/rewind ---

    @Test
    fun singleButtonMultiClickStateMachineHandlesSingleDoubleTripleWindowResetAndStopCleanup() {
        var nowMs = 1_000L
        val scheduler = FakeWakeLockScheduler { nowMs }
        val actions = mutableListOf<String>()
        val machine = MediaButtonClickStateMachine(
            scheduler = scheduler,
            nowElapsedMs = { nowMs },
            doubleTapTimeoutMsProvider = { 300L },
            onAction = { actions.add(it) },
        )

        // Single click -> toggle after 300ms window
        machine.onSingleButtonDown()
        assertTrue(actions.isEmpty())
        nowMs += 300L
        scheduler.runDueTasks(nowMs)
        assertEquals(listOf("toggle"), actions)

        // Double click within window -> next (no pause/play jitter)
        nowMs += 500L
        machine.onSingleButtonDown()
        nowMs += 120L
        machine.onSingleButtonDown()
        assertEquals(listOf("toggle"), actions)
        nowMs += 300L
        scheduler.runDueTasks(nowMs)
        assertEquals(listOf("toggle", "next"), actions)

        // Triple click -> immediate previous & cancels pending task
        nowMs += 500L
        machine.onSingleButtonDown()
        nowMs += 80L
        machine.onSingleButtonDown()
        nowMs += 80L
        machine.onSingleButtonDown()
        assertEquals(listOf("toggle", "next", "previous"), actions)
        assertTrue(scheduler.scheduled.isEmpty())

        // Window expiry resets tap counter cleanly
        nowMs += 1_000L
        machine.onSingleButtonDown()
        nowMs += 400L
        scheduler.runDueTasks(nowMs)
        assertEquals(listOf("toggle", "next", "previous", "toggle"), actions)

        // Cancel clears pending task so stopped service never fires stale taps
        nowMs += 500L
        machine.onSingleButtonDown()
        machine.cancel()
        nowMs += 500L
        scheduler.runDueTasks(nowMs)
        assertEquals(listOf("toggle", "next", "previous", "toggle"), actions)
    }

    @Test
    fun mediaSessionCallbackSupportsFastForwardRewindSingleButtonMultiClickAndIgnoresLongPressRepeats() {
        val previousListener = MediaPlaybackService.actionListener
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false
            val dispatched = mutableListOf<Pair<String, Long?>>()
            MediaPlaybackService.actionListener = { action, pos, _ -> dispatched.add(action to pos) }

            assertTrue((MediaPlaybackService.SUPPORTED_PLAYBACK_ACTIONS and PlaybackStateCompat.ACTION_FAST_FORWARD) != 0L)
            assertTrue((MediaPlaybackService.SUPPORTED_PLAYBACK_ACTIONS and PlaybackStateCompat.ACTION_REWIND) != 0L)

            val service = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 10_000L
                doubleTapTimeoutMs = 300L
            }
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Track",
                    artist = "Artist",
                    album = "Album",
                    coverUrl = "",
                    isPlaying = true,
                    durationMs = 100_000L,
                    positionMs = 5_000L,
                ),
            )
            val callback = service.createMediaSessionCallback()

            // Fast-forward after 2s of playback: 5_000 + 2_000 + 10_000 = 17_000
            service.elapsedRealtimeMs = 12_000L
            callback.onFastForward()
            assertEquals(17_000L, service.positionMs)
            assertEquals(17_000L, service.playbackStates.last().position)

            // Rewind clamps at 0ms when stepping past beginning
            service.elapsedRealtimeMs = 13_000L
            callback.onRewind()
            assertEquals(8_000L, service.positionMs)
            callback.onRewind()
            assertEquals(0L, service.positionMs)

            // Fast-forward clamps at durationMs when stepping past end
            service.positionMs = 95_000L
            service.positionUpdatedAtElapsedMs = 13_000L
            callback.onFastForward()
            assertEquals(100_000L, service.positionMs)

            assertEquals(
                listOf(
                    "seekTo" to 17_000L,
                    "seekTo" to 8_000L,
                    "seekTo" to 0L,
                    "seekTo" to 100_000L,
                ),
                dispatched,
            )

            // Repeat presses (long press, repeatCount > 0) must not trigger multi-click next/previous
            dispatched.clear()
            val mediaBtnIntent = fakeIntent(action = Intent.ACTION_MEDIA_BUTTON)
            service.mediaKeyPressResolver = { MediaKeyPress(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_HEADSETHOOK, repeatCount = 0) }
            service.onStartCommand(mediaBtnIntent, 0, 1)
            assertEquals(1, service.dispatchMediaButtonIntentCount)

            service.mediaKeyPressResolver = { MediaKeyPress(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_HEADSETHOOK, repeatCount = 1) }
            service.onStartCommand(mediaBtnIntent, 0, 2)
            service.mediaKeyPressResolver = { MediaKeyPress(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_HEADSETHOOK, repeatCount = 2) }
            service.onStartCommand(mediaBtnIntent, 0, 3)

            service.runDueDelayedTasks(service.elapsedRealtimeMs + 300L)
            assertEquals(listOf("pause" to null), dispatched)

            // Pending single-button clicks are cancelled on stopForegroundAndRelease()
            dispatched.clear()
            service.mediaKeyPressResolver = { MediaKeyPress(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, repeatCount = 0) }
            service.onStartCommand(mediaBtnIntent, 0, 4)
            service.stopForegroundAndRelease()
            service.runDueDelayedTasks(service.elapsedRealtimeMs + 500L)
            assertTrue(dispatched.isEmpty())
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.actionListener = previousListener
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    // --- Pillar 2: Ongoing visual key, transition grace expiry, and paused foreground detach ---

    @Test
    fun ongoingFlagChangeTriggersNotificationRepostAndTransitionGraceExpiryClearsOngoing() {
        val previousListener = MediaPlaybackService.actionListener
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.actionListener = { _, _, _ -> }

            val keyOngoing = MediaNotificationVisualKey(
                title = "Song",
                artist = "Artist",
                album = "Album",
                coverUrl = "",
                artworkIdentity = 0,
                isPlaying = false,
                hasDuration = true,
                ongoing = true,
            )
            val keyDismissible = keyOngoing.copy(ongoing = false)
            assertTrue(
                "Changing only ongoing from true to false must trigger notification repost",
                MediaPlaybackService.shouldRepostNotification(true, keyOngoing, keyDismissible),
            )

            val service = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 10_000L
                isPlaying = false
                isForeground = true
            }
            service.handleControlAction("next")
            assertTrue(
                "During 6s transition grace, ongoing must stay true",
                service.buildNotificationLayoutSpec().ongoing,
            )
            service.publishNotification()
            val notifyCountDuringGrace = service.notifyCount

            // Advance 6 seconds: transition grace expiry callback clears ongoing and reposts notification.
            service.runDueDelayedTasks(10_000L + MediaPlaybackService.TRANSITION_ONGOING_GRACE_MS)
            assertFalse(
                "After transition grace expires while paused, ongoing must become false",
                service.buildNotificationLayoutSpec().ongoing,
            )
            assertTrue(
                "Expiry callback must repost notification with ongoing=false",
                service.notifyCount > notifyCountDuringGrace,
            )
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.actionListener = previousListener
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    @Test
    fun pausedForegroundDetachUsesStopForegroundDetachAndCancelsOrSafelyRepromotesOnResume() {
        val previousListener = MediaPlaybackService.actionListener
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.actionListener = { _, _, _ -> }

            val service = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 20_000L
            }
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Track",
                    artist = "Artist",
                    album = "Album",
                    coverUrl = "",
                    isPlaying = true,
                    durationMs = 180_000L,
                    positionMs = 10_000L,
                ),
            )
            assertTrue(service.isForeground)
            assertEquals(1, service.startForegroundCount)

            // Pause then resume BEFORE grace expiry -> detach task is cancelled.
            service.handleControlAction("pause")
            service.runDueDelayedTasks(20_000L + 5_000L)
            assertTrue(service.isForeground)
            assertEquals(0, service.detachForegroundCount)
            service.handleControlAction("play")
            service.runDueDelayedTasks(20_000L + MediaPlaybackService.PAUSED_FOREGROUND_DETACH_GRACE_MS + 5_000L)
            assertTrue(service.isForeground)
            assertEquals(0, service.detachForegroundCount)

            // Pause and let full grace expire -> calls STOP_FOREGROUND_DETACH (not REMOVE) and keeps notification.
            val pauseAtMs = service.elapsedRealtimeMs
            service.handleControlAction("pause")
            service.runDueDelayedTasks(pauseAtMs + MediaPlaybackService.PAUSED_FOREGROUND_DETACH_GRACE_MS)
            assertFalse(service.isForeground)
            assertEquals(1, service.detachForegroundCount)
            assertEquals(0, service.stopForegroundCount)
            assertEquals(0, service.cancelNotificationCount)

            // Resuming after detach re-promotes to foreground.
            service.handleControlAction("play")
            assertTrue(service.isForeground)
            assertEquals(2, service.startForegroundCount)

            // If Android 12+ blocks background re-promotion when pendingForegroundStart==false,
            // roll back to paused state, release locks, and dispatch "pause" instead of silently
            // degrading to non-foreground active playback.
            val dispatched = mutableListOf<String>()
            MediaPlaybackService.actionListener = { action, _, _ -> dispatched.add(action) }
            val pauseAgainMs = service.elapsedRealtimeMs
            service.handleControlAction("pause")
            service.runDueDelayedTasks(pauseAgainMs + MediaPlaybackService.PAUSED_FOREGROUND_DETACH_GRACE_MS)
            assertFalse(service.isForeground)

            dispatched.clear()
            service.startForegroundFailure = IllegalStateException("ForegroundServiceStartNotAllowedException")
            val releaseCountBefore = service.releaseLocksCount
            service.handleControlAction("play")
            assertFalse("Active playback must roll back to paused when startForeground is rejected", service.isPlaying)
            assertFalse(service.isBuffering)
            assertFalse(service.isForeground)
            assertEquals(0, service.stopSelfCount)
            assertTrue(service.releaseLocksCount > releaseCountBefore)
            assertEquals(PlaybackStateCompat.STATE_PAUSED, service.playbackStates.last().state)
            assertEquals(listOf("pause"), dispatched)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.actionListener = previousListener
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    // --- Pillar 3: Heartbeat-driven sliding WakeLock lease & on-demand WifiLock ---

    @Test
    fun powerLockPolicySkipsWifiLockOfflineReleasesOnSwitchAndExpiresWakeLockWhenHeartbeatsStop() {
        // Default requiresNetwork is true for backward compatibility
        val defaultSnapshot = MediaPlaybackStateSnapshot("T", "A", "Alb", "", true, 100_000L, 0L)
        assertTrue(defaultSnapshot.requiresNetwork)

        // API 29..33 uses WIFI_MODE_FULL_HIGH_PERF; API 34+ uses WIFI_MODE_FULL_LOW_LATENCY
        @Suppress("DEPRECATION")
        assertEquals(WifiManager.WIFI_MODE_FULL_HIGH_PERF, PlaybackPowerLockPolicy.resolveWifiLockMode(Build.VERSION_CODES.Q))
        @Suppress("DEPRECATION")
        assertEquals(WifiManager.WIFI_MODE_FULL_HIGH_PERF, PlaybackPowerLockPolicy.resolveWifiLockMode(Build.VERSION_CODES.TIRAMISU))
        assertEquals(WifiManager.WIFI_MODE_FULL_LOW_LATENCY, PlaybackPowerLockPolicy.resolveWifiLockMode(Build.VERSION_CODES.UPSIDE_DOWN_CAKE))

        // On-demand WifiLock integration in MediaPlaybackService
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false
            val fakeWifi = FakeWifiLockHandle()
            val service = TestMediaPlaybackService().apply {
                useRealLockPolicy = true
                testWifiLockHandle = fakeWifi
            }

            // Local/offline playback -> never acquires WifiLock
            service.applyStateUpdate(defaultSnapshot.copy(title = "Local Track", requiresNetwork = false))
            assertFalse(fakeWifi.isHeld)
            assertEquals(0, fakeWifi.acquireCount)

            // Online stream -> acquires WifiLock
            service.applyStateUpdate(defaultSnapshot.copy(title = "Online Track", requiresNetwork = true))
            assertTrue(fakeWifi.isHeld)
            assertEquals(1, fakeWifi.acquireCount)

            // Switch back to local/offline -> immediately releases WifiLock
            service.applyStateUpdate(defaultSnapshot.copy(title = "Local Track 2", requiresNetwork = false))
            assertFalse(fakeWifi.isHeld)
            assertEquals(1, fakeWifi.releaseCount)

            // Frozen renderer (heartbeats stop): WakeLock stops renewing and expires within one lease window
            var nowMs = 1_000L
            val wakeHandle = FakeWakeLockHandle { nowMs }
            val scheduler = FakeWakeLockScheduler { nowMs }
            val controller = PlaybackWakeLockController(
                handle = wakeHandle,
                scheduler = scheduler,
                nowElapsedMs = { nowMs },
                shouldKeepRenewing = { true },
            )
            controller.acquireForPlayback()
            assertTrue(wakeHandle.isHeld)
            // Advance 25 minutes without any heartbeats -> must stop renewing and expire
            nowMs += 25 * 60 * 1000L
            scheduler.runDueTasks(nowMs)
            assertFalse("WakeLock must auto-expire if renderer stops sending heartbeats", wakeHandle.isHeld)
            assertFalse(controller.isRenewalScheduled)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    // --- Pillar 4: MediaBrowserServiceCompat, RecentPlaybackStore, cold-start resume, STATE_BUFFERING, full metadata ---

    @Test
    fun mediaBrowserServiceCompatEnforcesAllowlistServesRecentAndQueueAndPreservesSnapshotOnTaskRemoved() {
        assertTrue(MediaBrowserServiceCompat::class.java.isAssignableFrom(MediaPlaybackService::class.java))

        val storage = InMemoryRecentPlaybackStorage()
        val noNetworkClient = okhttp3.OkHttpClient.Builder()
            .addInterceptor { throw java.io.IOException("No network in JVM unit test") }
            .build()
        val store = RecentPlaybackStore(storage)
        val service = TestMediaPlaybackService().apply {
            testRecentStore = store
            customCallFactory = noNetworkClient
            ownPackageNameOverride = "top.izuna.foliamajor.android"
            ownUidOverride = 10_123
            platformSignaturePackages.add("com.oem.system.media")
        }

        // Caller allowlist verification
        assertNotNull(service.resolveBrowserRoot("com.android.systemui", 10_200, isRecentHint = true))
        assertEquals(
            MediaBrowserAccessPolicy.MEDIA_ROOT_RECENT,
            service.resolveBrowserRoot("com.android.systemui", 10_200, isRecentHint = true)?.rootId,
        )
        assertEquals(
            MediaBrowserAccessPolicy.MEDIA_ROOT_BROWSABLE,
            service.resolveBrowserRoot("com.google.android.projection.gearhead", 10_201, isRecentHint = false)?.rootId,
        )
        assertNotNull(service.resolveBrowserRoot("com.android.bluetooth", 10_202, isRecentHint = false))
        assertNotNull(service.resolveBrowserRoot("top.izuna.foliamajor.android", 10_123, isRecentHint = false))
        assertNotNull(service.resolveBrowserRoot("com.oem.system.media", 10_203, isRecentHint = false))
        assertNotNull(service.resolveBrowserRoot("any.system.uid", Process.SYSTEM_UID, isRecentHint = false))
        assertNull(
            "Untrusted third-party package must be rejected by onGetRoot",
            service.resolveBrowserRoot("com.evil.scraper", 10_999, isRecentHint = false),
        )

        // State updates persist recent track and queue across onTaskRemoved
        service.applyStateUpdate(
            MediaPlaybackStateSnapshot(
                title = "Track One",
                artist = "Artist One",
                album = "Album One",
                coverUrl = "https://p1.music.126.net/one.jpg",
                isPlaying = true,
                durationMs = 200_000L,
                positionMs = 30_000L,
                mediaId = "netease:101",
            ),
        )
        service.applyStateUpdate(
            MediaPlaybackStateSnapshot(
                title = "Track Two",
                artist = "Artist Two",
                album = "Album Two",
                coverUrl = "https://p1.music.126.net/two.jpg",
                isPlaying = true,
                durationMs = 210_000L,
                positionMs = 15_000L,
                mediaId = "netease:202",
            ),
        )

        // Task removal while paused stops service and keeps persisted recent playback snapshot intact
        service.isPlaying = false
        service.isBuffering = false
        service.onTaskRemoved(null)
        assertFalse(service.isForeground)
        assertEquals(1, service.stopSelfCount)

        // Fresh service reading same storage still exposes EXTRA_RECENT & browsable queue
        val coldService = TestMediaPlaybackService().apply {
            testRecentStore = RecentPlaybackStore(storage)
        }
        val recentItems = coldService.buildBrowseChildrenSpecs(MediaBrowserAccessPolicy.MEDIA_ROOT_RECENT)
        assertEquals(1, recentItems.size)
        assertEquals("netease:202", recentItems[0].mediaId)
        assertEquals("Track Two", recentItems[0].title)
        assertEquals("Artist Two", recentItems[0].subtitle)
        assertTrue(recentItems[0].playable)

        val rootNodes = coldService.buildBrowseChildrenSpecs(MediaBrowserAccessPolicy.MEDIA_ROOT_BROWSABLE)
        assertEquals(
            listOf(MediaBrowserAccessPolicy.MEDIA_NODE_RECENT, MediaBrowserAccessPolicy.MEDIA_NODE_QUEUE),
            rootNodes.map { it.mediaId },
        )
        val queueItems = coldService.buildBrowseChildrenSpecs(MediaBrowserAccessPolicy.MEDIA_NODE_QUEUE)
        assertEquals(listOf("netease:202", "netease:101"), queueItems.map { it.mediaId })
        assertEquals(2, coldService.buildBrowseChildren(MediaBrowserAccessPolicy.MEDIA_NODE_QUEUE).size)
    }

    @Test
    fun coldStartResumeQueuesPendingCommandLaunchesHostFlushesOnAttachAndStopsOnTimeout() {
        val previousListener = MediaPlaybackService.actionListener
        val previousActive = MediaPlaybackService.activeInstance
        val previousPendingResume = MediaPlaybackService.pendingResumeCommand
        val previousPendingFg = MediaPlaybackService.pendingForegroundStart
        val previousFrontendReady = MediaPlaybackService.frontendBridgeReady
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.actionListener = null
            MediaPlaybackService.pendingResumeCommand = null
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.frontendBridgeReady = false

            val storage = InMemoryRecentPlaybackStorage()
            val store = RecentPlaybackStore(storage)
            store.recordState(
                MediaPlaybackStateSnapshot(
                    title = "Last Song",
                    artist = "Last Artist",
                    album = "Last Album",
                    coverUrl = "",
                    isPlaying = false,
                    durationMs = 180_000L,
                    positionMs = 40_000L,
                    mediaId = "netease:555",
                ),
            )

            // 1) Cold-start play queues command, launches host, waits for frontend readiness, and flushes once ready
            val service = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 1_000L
                testRecentStore = store
            }
            MediaPlaybackService.activeInstance = service

            service.handleControlAction("play")
            assertNotNull(MediaPlaybackService.pendingResumeCommand)
            assertEquals("netease:555", MediaPlaybackService.pendingResumeCommand?.mediaId)
            assertEquals(listOf("netease:555"), service.launchedResumeMediaIds)
            assertEquals(0, service.stopSelfCount)

            val dispatched = mutableListOf<Pair<String, String?>>()
            MediaPlaybackService.actionListener = { action, _, mediaId -> dispatched.add(action to mediaId) }
            // Plugin attached before JS bridge is ready must NOT prematurely flush
            assertFalse(MediaPlaybackService.flushPendingResumeCommandIfNeeded())
            assertNotNull(MediaPlaybackService.pendingResumeCommand)
            assertTrue(dispatched.isEmpty())

            // Once JS reports readiness, pending command is flushed with action and mediaId preserved
            MediaPlaybackService.onFrontendBridgeReady()
            assertTrue(MediaPlaybackService.flushPendingResumeCommandIfNeeded())
            assertNull(MediaPlaybackService.pendingResumeCommand)
            assertEquals(listOf("play" to "netease:555"), dispatched)

            // 2) Cold-start onPlayFromMediaId without frontend readiness times out into BAL fallback (no silent stop)
            MediaPlaybackService.actionListener = null
            MediaPlaybackService.frontendBridgeReady = false
            val timeoutService = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 5_000L
                testRecentStore = store
            }
            MediaPlaybackService.activeInstance = timeoutService
            timeoutService.createMediaSessionCallback().onPlayFromMediaId("netease:777", null)
            assertNotNull(MediaPlaybackService.pendingResumeCommand)
            assertEquals("playFromMediaId", MediaPlaybackService.pendingResumeCommand?.action)
            assertEquals("netease:777", MediaPlaybackService.pendingResumeCommand?.mediaId)

            timeoutService.runDueDelayedTasks(5_000L + MediaPlaybackService.COLD_START_RESUME_TIMEOUT_MS)
            assertEquals(0, timeoutService.stopSelfCount)
            assertEquals(listOf("netease:777"), timeoutService.balFallbackNotificationMediaIds)
            val fallbackState = timeoutService.playbackStates.lastOrNull()
            assertNotNull(fallbackState)
            assertEquals(PlaybackStateCompat.STATE_ERROR, fallbackState?.state)
            assertEquals(PlaybackStateCompat.ERROR_CODE_ACTION_ABORTED, fallbackState?.errorCode)
        } finally {
            MediaPlaybackService.pendingResumeCommand = previousPendingResume
            MediaPlaybackService.actionListener = previousListener
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.pendingForegroundStart = previousPendingFg
            MediaPlaybackService.frontendBridgeReady = previousFrontendReady
            MediaPlaybackService.resetCloseDismissal()
        }
    }

    @Test
    fun bufferingStateReportsStateBufferingAtZeroSpeedWithFullDisplayMetadataAndOngoingProtection() {
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false

            val artwork = allocateStubBitmap()
            val service = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 30_000L
            }
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "晴天",
                    artist = "周杰伦",
                    album = "叶惠美",
                    coverUrl = "",
                    isPlaying = false,
                    isBuffering = true,
                    durationMs = 269_000L,
                    positionMs = 12_000L,
                    mediaId = "netease:186016",
                ),
            )
            service.currentArtwork = artwork

            val bufferingState = service.playbackStates.last()
            assertEquals(PlaybackStateCompat.STATE_BUFFERING, bufferingState.state)
            assertEquals(0.0f, bufferingState.playbackSpeed, 0.001f)
            assertEquals(12_000L, bufferingState.position)
            assertTrue("Buffering must keep foreground ongoing active", service.buildNotificationLayoutSpec().ongoing)
            assertTrue("Buffering must promote service to foreground", service.isForeground)
            assertEquals(1, service.acquireLocksCount)

            val metadataSpec = service.buildMediaMetadataSpec()
            assertEquals("netease:186016", metadataSpec.mediaId)
            assertEquals("晴天", metadataSpec.displayTitle)
            assertEquals("周杰伦", metadataSpec.displaySubtitle)
            assertTrue(metadataSpec.hasArtwork)
            assertTrue(metadataSpec.hasArt)
            assertNotNull(service.buildMediaMetadata(metadataSpec, artwork))
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    @Test
    fun wakeLockController_survivesAcquireAndReleaseExceptions() {
        val throwingHandle = object : WakeLockHandle {
            override var isHeld: Boolean = true
            override fun acquire(timeoutMs: Long) {
                throw SecurityException("Simulated OEM wake lock acquire denial")
            }

            override fun release() {
                throw RuntimeException("Simulated OEM wake lock release failure")
            }
        }
        val scheduledTasks = mutableListOf<Runnable>()
        val scheduler = object : WakeLockScheduler {
            override fun schedule(delayMs: Long, task: Runnable) {
                scheduledTasks.add(task)
            }

            override fun cancel(task: Runnable) {
                scheduledTasks.remove(task)
            }
        }
        val controller = PlaybackWakeLockController(
            handle = throwingHandle,
            scheduler = scheduler,
            nowElapsedMs = { 10_000L },
            shouldKeepRenewing = { true },
        )

        controller.acquireForPlayback()
        assertTrue(controller.isRenewalScheduled)
        controller.release()
        assertFalse(controller.isRenewalScheduled)
        assertTrue(scheduledTasks.isEmpty())
        assertNull(MediaPlaybackService.decodeInlineArtworkDataUrl("data:image/png;base64,!!!invalid-base64!!!"))
    }

    @Test
    fun isCurrentPlaybackActiveReflectsPendingForegroundAndDismissedState() {
        val previousInstance = MediaPlaybackService.activeInstance
        val previousPending = MediaPlaybackService.pendingForegroundStart
        val previousDismissed = MediaPlaybackService.dismissedByUser
        try {
            MediaPlaybackService.activeInstance = null
            MediaPlaybackService.dismissedByUser = false
            MediaPlaybackService.pendingForegroundStart = false
            assertFalse(MediaPlaybackService.isCurrentPlaybackActive())

            MediaPlaybackService.pendingForegroundStart = true
            assertTrue(MediaPlaybackService.isCurrentPlaybackActive())

            MediaPlaybackService.dismissedByUser = true
            assertFalse(MediaPlaybackService.isCurrentPlaybackActive())
        } finally {
            MediaPlaybackService.activeInstance = previousInstance
            MediaPlaybackService.pendingForegroundStart = previousPending
            MediaPlaybackService.dismissedByUser = previousDismissed
        }
    }

    @Test
    fun wakeLockControllerContinuesRenewingViaNativeAudioProbeWhenHeartbeatsThrottleAndReleasesWhenInactive() {
        var nowMs = 1_000L
        var nativeAudioActive = true
        val handle = FakeWakeLockHandle { nowMs }
        val scheduler = FakeWakeLockScheduler { nowMs }
        val controller = PlaybackWakeLockController(
            handle = handle,
            scheduler = scheduler,
            nowElapsedMs = { nowMs },
            shouldKeepRenewing = { true },
            isNativeAudioActive = { nativeAudioActive },
        )

        controller.acquireForPlayback()
        assertTrue(handle.isHeld)
        assertEquals(1, handle.acquireCount)

        // Advance 25 minutes with ZERO frontend heartbeats while native audio probe reports active.
        val endActiveMs = nowMs + 25 * 60 * 1000L
        while (nowMs < endActiveMs) {
            nowMs += MediaPlaybackService.WAKE_LOCK_RENEW_INTERVAL_MS
            scheduler.runDueTasks(nowMs)
            assertTrue("WakeLock must keep renewing via native audio probe at t=$nowMs", handle.isHeld)
            assertTrue(controller.isRenewalScheduled)
        }
        assertTrue(handle.acquireCount >= 25)
        assertEquals(0, handle.releaseCount)

        // Once native audio stops outputting, the next renewal tick stops renewing and releases the lock immediately.
        nativeAudioActive = false
        nowMs += MediaPlaybackService.WAKE_LOCK_RENEW_INTERVAL_MS
        scheduler.runDueTasks(nowMs)
        assertFalse("WakeLock must be released immediately when heartbeat expired and native audio is inactive", handle.isHeld)
        assertFalse(controller.isRenewalScheduled)
        assertEquals(1, handle.releaseCount)
    }

    @Test
    fun nativeAudioActiveProbeUsesApi26PlaybackConfigsAndFallsBackToLegacyIsMusicActive() {
        val service = TestMediaPlaybackService()

        // API 26+: uses activePlaybackConfigurations USAGE_MEDIA
        service.sdkIntProvider = { Build.VERSION_CODES.O }
        service.activeAudioUsagesApi26Override = listOf(AudioAttributes.USAGE_MEDIA)
        service.legacyIsMusicActiveOverride = false
        assertTrue(service.isNativeMediaAudioActive())

        service.activeAudioUsagesApi26Override = listOf(AudioAttributes.USAGE_ALARM)
        assertFalse(service.isNativeMediaAudioActive())

        // API 26+ fallback to legacy isMusicActive if activePlaybackConfigurations returns null
        service.activeAudioUsagesApi26Override = null
        service.legacyIsMusicActiveOverride = true
        assertTrue(service.isNativeMediaAudioActive())

        // API < 26: uses legacy isMusicActive directly
        service.sdkIntProvider = { Build.VERSION_CODES.N_MR1 }
        service.activeAudioUsagesApi26Override = listOf(AudioAttributes.USAGE_MEDIA)
        service.legacyIsMusicActiveOverride = false
        assertFalse(service.isNativeMediaAudioActive())
        service.legacyIsMusicActiveOverride = true
        assertTrue(service.isNativeMediaAudioActive())
    }

    @Test
    fun bufferingLockBudgetReleasesWakeAndWifiLocksAfterCapAndResetsOnPlayTrackSwitchOrSeek() {
        val previousPending = MediaPlaybackService.pendingForegroundStart
        val previousListener = MediaPlaybackService.actionListener
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.actionListener = { _, _, _ -> }

            lateinit var service: TestMediaPlaybackService
            val fakeWake = FakeWakeLockHandle { service.elapsedRealtimeMs }
            val fakeWifi = FakeWifiLockHandle()
            service = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 10_000L
                useRealLockPolicy = true
                testWakeLockHandle = fakeWake
                testWifiLockHandle = fakeWifi
            }

            val bufferingTrackA = MediaPlaybackStateSnapshot(
                title = "Stream A",
                artist = "Artist A",
                album = "Album A",
                coverUrl = "",
                isPlaying = false,
                isBuffering = true,
                requiresNetwork = true,
                durationMs = 240_000L,
                positionMs = 0L,
                mediaId = "stream:a",
            )
            service.applyStateUpdate(bufferingTrackA)
            assertTrue(fakeWake.isHeld)
            assertTrue(fakeWifi.isHeld)
            assertFalse(service.bufferingLockTimedOut)

            // Heartbeat mid-buffering (45s) must NOT reset the buffering cap timer.
            service.runDueDelayedTasks(10_000L + 45_000L)
            service.applyStateUpdate(bufferingTrackA)
            assertTrue(fakeWake.isHeld)
            assertTrue(fakeWifi.isHeld)

            // Reaching 90s cap releases both PARTIAL_WAKE_LOCK and WifiLock.
            service.runDueDelayedTasks(10_000L + MediaPlaybackService.BUFFERING_LOCK_BUDGET_MS)
            assertTrue(service.bufferingLockTimedOut)
            assertFalse("WakeLock must be released after buffering budget exceeded", fakeWake.isHeld)
            assertFalse("WifiLock must be released after buffering budget exceeded", fakeWifi.isHeld)

            // Repeated stalled buffering heartbeats on same track must NOT re-acquire locks.
            service.elapsedRealtimeMs += 10_000L
            service.applyStateUpdate(bufferingTrackA)
            assertFalse(fakeWake.isHeld)
            assertFalse(fakeWifi.isHeld)

            // Manual seek while buffering resets the buffering budget and re-acquires locks.
            service.handleControlAction("seekTo", 30_000L)
            assertFalse(service.bufferingLockTimedOut)
            assertTrue(fakeWake.isHeld)
            assertTrue(fakeWifi.isHeld)

            // Expire again, then switch track -> resets buffering budget and re-acquires locks.
            service.runDueDelayedTasks(service.elapsedRealtimeMs + MediaPlaybackService.BUFFERING_LOCK_BUDGET_MS)
            assertFalse(fakeWake.isHeld)
            assertFalse(fakeWifi.isHeld)

            service.applyStateUpdate(bufferingTrackA.copy(title = "Stream B", mediaId = "stream:b"))
            assertFalse(service.bufferingLockTimedOut)
            assertTrue(fakeWake.isHeld)
            assertTrue(fakeWifi.isHeld)

            // Expire again, then transition to isPlaying = true -> re-acquires both locks cleanly.
            service.runDueDelayedTasks(service.elapsedRealtimeMs + MediaPlaybackService.BUFFERING_LOCK_BUDGET_MS)
            assertFalse(fakeWake.isHeld)
            assertFalse(fakeWifi.isHeld)

            service.applyStateUpdate(bufferingTrackA.copy(title = "Stream B", mediaId = "stream:b", isPlaying = true, isBuffering = false))
            assertFalse(service.bufferingLockTimedOut)
            assertTrue(fakeWake.isHeld)
            assertTrue(fakeWifi.isHeld)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = previousPending
            MediaPlaybackService.actionListener = previousListener
        }
    }

    @Test
    fun externalTransientInterruptionImmediatelyReleasesWifiLockWhileRetainingForegroundDetachGrace() {
        val previousPending = MediaPlaybackService.pendingForegroundStart
        val previousListener = MediaPlaybackService.actionListener
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.actionListener = { _, _, _ -> }

            lateinit var service: TestMediaPlaybackService
            val fakeWake = FakeWakeLockHandle { service.elapsedRealtimeMs }
            val fakeWifi = FakeWifiLockHandle()
            service = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 20_000L
                useRealLockPolicy = true
                testWakeLockHandle = fakeWake
                testWifiLockHandle = fakeWifi
            }

            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Online Stream",
                    artist = "Artist",
                    album = "Album",
                    coverUrl = "",
                    isPlaying = true,
                    requiresNetwork = true,
                    durationMs = 180_000L,
                    positionMs = 15_000L,
                ),
            )
            assertTrue(fakeWake.isHeld)
            assertTrue(fakeWifi.isHeld)
            assertTrue(service.isForeground)

            // Incoming call / alarm pauses playback: WifiLock must release immediately, while
            // foreground service stays attached for the 120s transient interruption grace window.
            service.pausedByExternalInterruptionOverride = true
            service.handleControlAction("pause")
            assertFalse("WifiLock must release immediately on external transient interruption pause", fakeWifi.isHeld)
            assertEquals(1, fakeWifi.releaseCount)
            assertTrue("Foreground service remains attached during transient interruption grace", service.isForeground)

            // Still foreground after 60s (< 120s grace).
            service.runDueDelayedTasks(20_000L + 60_000L)
            assertTrue(service.isForeground)

            // Detaches after full 120s transient interruption grace.
            service.runDueDelayedTasks(20_000L + MediaPlaybackService.TRANSIENT_INTERRUPTION_LOCK_GRACE_MS)
            assertFalse(service.isForeground)
            assertFalse(fakeWake.isHeld)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = previousPending
            MediaPlaybackService.actionListener = previousListener
        }
    }

    @Test
    fun notificationActionDeliveryModeUsesForegroundServiceForResumeActionsAndBroadcastForPauseOrClose() {
        val api26: SdkIntProvider = { Build.VERSION_CODES.O }
        val api25: SdkIntProvider = { Build.VERSION_CODES.N_MR1 }

        // ACTION_PLAY & ACTION_TOGGLE always use FOREGROUND_SERVICE on API 26+ and SERVICE on API < 26.
        assertEquals(
            NotificationActionDeliveryMode.FOREGROUND_SERVICE,
            MediaPlaybackService.resolveNotificationActionDeliveryMode(MediaPlaybackService.ACTION_PLAY, isForeground = false, sdkIntProvider = api26),
        )
        assertEquals(
            NotificationActionDeliveryMode.FOREGROUND_SERVICE,
            MediaPlaybackService.resolveNotificationActionDeliveryMode(MediaPlaybackService.ACTION_TOGGLE, isForeground = true, sdkIntProvider = api26),
        )
        assertEquals(
            NotificationActionDeliveryMode.SERVICE,
            MediaPlaybackService.resolveNotificationActionDeliveryMode(MediaPlaybackService.ACTION_PLAY, isForeground = false, sdkIntProvider = api25),
        )

        // ACTION_NEXT & ACTION_PREVIOUS use BROADCAST while foreground, FOREGROUND_SERVICE when detached on API 26+.
        assertEquals(
            NotificationActionDeliveryMode.BROADCAST,
            MediaPlaybackService.resolveNotificationActionDeliveryMode(MediaPlaybackService.ACTION_NEXT, isForeground = true, sdkIntProvider = api26),
        )
        assertEquals(
            NotificationActionDeliveryMode.FOREGROUND_SERVICE,
            MediaPlaybackService.resolveNotificationActionDeliveryMode(MediaPlaybackService.ACTION_NEXT, isForeground = false, sdkIntProvider = api26),
        )
        assertEquals(
            NotificationActionDeliveryMode.FOREGROUND_SERVICE,
            MediaPlaybackService.resolveNotificationActionDeliveryMode(MediaPlaybackService.ACTION_PREVIOUS, isForeground = false, sdkIntProvider = api26),
        )

        // ACTION_PAUSE & ACTION_CLOSE always remain lightweight BROADCAST intents.
        assertEquals(
            NotificationActionDeliveryMode.BROADCAST,
            MediaPlaybackService.resolveNotificationActionDeliveryMode(MediaPlaybackService.ACTION_PAUSE, isForeground = true, sdkIntProvider = api26),
        )
        assertEquals(
            NotificationActionDeliveryMode.BROADCAST,
            MediaPlaybackService.resolveNotificationActionDeliveryMode(MediaPlaybackService.ACTION_CLOSE, isForeground = false, sdkIntProvider = api26),
        )

        // Verify buildNotificationLayoutSpec reflects detached foreground state.
        val service = TestMediaPlaybackService().apply {
            sdkIntProvider = api26
            isPlaying = false
            isForeground = false
        }
        val spec = service.buildNotificationLayoutSpec()
        val byId = spec.actions.associateBy { it.id }
        assertEquals(NotificationActionDeliveryMode.FOREGROUND_SERVICE, byId["play"]?.deliveryMode)
        assertEquals(NotificationActionDeliveryMode.FOREGROUND_SERVICE, byId["next"]?.deliveryMode)
        assertEquals(NotificationActionDeliveryMode.FOREGROUND_SERVICE, byId["previous"]?.deliveryMode)
        assertEquals(NotificationActionDeliveryMode.BROADCAST, byId["close"]?.deliveryMode)
    }

    @Test
    fun resumingAfterPausedDetachViaForegroundServiceStartIntentPromotesForegroundAndDispatchesPlay() {
        val previousPending = MediaPlaybackService.pendingForegroundStart
        val previousListener = MediaPlaybackService.actionListener
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false
            val dispatched = mutableListOf<String>()
            MediaPlaybackService.actionListener = { action, _, _ -> dispatched.add(action) }

            val service = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 30_000L
                isPlaying = false
                isForeground = false
            }

            // Simulate notification play button firing PendingIntent.getForegroundService() with EXTRA_STARTED_FOREGROUND=true.
            val playIntent = fakeIntent(
                action = MediaPlaybackService.ACTION_PLAY,
                booleans = mapOf(MediaPlaybackService.EXTRA_STARTED_FOREGROUND to true),
            )
            service.onStartCommand(playIntent, 0, 1)

            assertTrue(service.isForeground)
            assertTrue(service.isPlaying)
            assertFalse(MediaPlaybackService.pendingForegroundStart)
            assertEquals(1, service.startForegroundCount)
            assertEquals(listOf("play"), dispatched)

            // Same for ACTION_TOGGLE when detached and paused.
            dispatched.clear()
            service.isPlaying = false
            service.isForeground = false
            val toggleIntent = fakeIntent(
                action = MediaPlaybackService.ACTION_TOGGLE,
                booleans = mapOf(MediaPlaybackService.EXTRA_STARTED_FOREGROUND to true),
            )
            service.onStartCommand(toggleIntent, 0, 2)

            assertTrue(service.isForeground)
            assertTrue(service.isPlaying)
            assertFalse(MediaPlaybackService.pendingForegroundStart)
            assertEquals(2, service.startForegroundCount)
            assertEquals(listOf("play"), dispatched)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = previousPending
            MediaPlaybackService.actionListener = previousListener
        }
    }

    @Test
    fun onTaskRemovedPreservesActiveForegroundPlaybackAndDispatchesCloseBeforeStoppingWhenPaused() {
        val previousPending = MediaPlaybackService.pendingForegroundStart
        val previousListener = MediaPlaybackService.actionListener
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false
            val storage = InMemoryRecentPlaybackStorage()
            val store = RecentPlaybackStore(storage)
            val dispatched = mutableListOf<String>()
            MediaPlaybackService.actionListener = { action, _, _ -> dispatched.add(action) }

            // 1) Active foreground playback -> onTaskRemoved keeps service alive (respects stopWithTask="false").
            val playingService = TestMediaPlaybackService().apply {
                testRecentStore = store
                isPlaying = true
                isForeground = true
            }
            playingService.onTaskRemoved(null)
            assertTrue(playingService.isPlaying)
            assertTrue(playingService.isForeground)
            assertEquals(0, playingService.stopForegroundCount)
            assertEquals(0, playingService.stopSelfCount)
            assertTrue(dispatched.isEmpty())

            // 2) Paused state -> onTaskRemoved dispatches "close" to WebView, stops service, and keeps RecentPlaybackStore.
            val pausedService = TestMediaPlaybackService().apply {
                testRecentStore = store
            }
            pausedService.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Saved Song",
                    artist = "Saved Artist",
                    album = "Saved Album",
                    coverUrl = "",
                    isPlaying = false,
                    durationMs = 180_000L,
                    positionMs = 45_000L,
                    mediaId = "netease:999",
                ),
            )
            pausedService.onTaskRemoved(null)
            assertEquals(listOf("close"), dispatched)
            assertFalse(pausedService.isForeground)
            assertEquals(1, pausedService.stopSelfCount)
            assertEquals("netease:999", store.load()?.recentTrack?.mediaId)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = previousPending
            MediaPlaybackService.actionListener = previousListener
        }
    }

    @Test
    fun fetchArtworkUsesForceCacheWhenOfflineOrDataSaverAndFallsBackToCacheOnFailureOrNonSuccess() {
        val tempCacheRoot = java.nio.file.Files.createTempDirectory("folia-artwork-fallback-test").toFile()
        val serverHits = AtomicInteger(0)
        val serverMode = java.util.concurrent.atomic.AtomicReference("ok")
        val imagePayload = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4)

        val serverSocket = java.net.ServerSocket(0)
        val serverThread = Thread {
            try {
                while (!serverSocket.isClosed) {
                    val socket = serverSocket.accept()
                    socket.use { s ->
                        val hit = serverHits.incrementAndGet()
                        val reader = s.getInputStream().bufferedReader()
                        while (true) {
                            val line = reader.readLine() ?: break
                            if (line.isEmpty()) break
                        }
                        when (serverMode.get()) {
                            "fail-reset" -> {
                                // Close immediately without response to trigger IOException in OkHttp.
                                return@use
                            }
                            "http-503" -> {
                                val resp = (
                                    "HTTP/1.1 503 Service Unavailable\r\n" +
                                        "Content-Length: 0\r\n" +
                                        "Connection: close\r\n\r\n"
                                    ).toByteArray()
                                s.getOutputStream().write(resp)
                                s.getOutputStream().flush()
                            }
                            else -> {
                                val header = (
                                    "HTTP/1.1 200 OK\r\n" +
                                        "Content-Type: image/png\r\n" +
                                        "Cache-Control: public, max-age=3600\r\n" +
                                        "Content-Length: ${imagePayload.size}\r\n" +
                                        "X-Hit: $hit\r\n" +
                                        "Connection: close\r\n\r\n"
                                    ).toByteArray()
                                val out = s.getOutputStream()
                                out.write(header)
                                out.write(imagePayload)
                                out.flush()
                            }
                        }
                    }
                }
            } catch (_: Exception) {
                // Server socket closed at end of test.
            }
        }.apply {
            isDaemon = true
            start()
        }

        try {
            val coverUrl = "http://127.0.0.1:${serverSocket.localPort}/cover-fallback.png"
            val artworkClient = FoliaHttpClients.artworkClientForDir(tempCacheRoot)
            val fakeBitmap = allocateTestBitmap()

            // Warm the shared cover disk cache with an initial online fetch.
            val warmRequest = okhttp3.Request.Builder()
                .url(coverUrl)
                .header("User-Agent", "FoliaAndroid/1.0")
                .header("Accept", "image/*,*/*;q=0.8")
                .build()
            artworkClient.newCall(warmRequest).execute().use { res ->
                assertEquals(200, res.code)
                assertEquals(imagePayload.size, res.body?.bytes()?.size)
            }
            assertEquals(1, serverHits.get())

            // 1) Offline policy prefers FORCE_CACHE and renders cached bitmap with 0 upstream requests.
            val offlineLatch = CountDownLatch(1)
            val offlineService = TestMediaPlaybackService().apply {
                customCallFactory = artworkClient
                artworkNetworkPolicyProvider = {
                    top.izuna.foliamajor.android.media.ArtworkNetworkPolicy(
                        online = false,
                        dataSaverRestricted = false,
                    )
                }
                onDecodeBytes = { bytes ->
                    if (bytes.contentEquals(imagePayload)) {
                        offlineLatch.countDown()
                        fakeBitmap
                    } else {
                        null
                    }
                }
                currentCoverUrl = coverUrl
            }
            offlineService.fetchArtworkAsync(coverUrl)
            assertTrue("Expected offline FORCE_CACHE hit", offlineLatch.await(3, TimeUnit.SECONDS))
            assertEquals(1, serverHits.get())

            // 2) Data Saver restricted policy also prefers FORCE_CACHE when forceRefresh=false.
            val dataSaverLatch = CountDownLatch(1)
            val dataSaverService = TestMediaPlaybackService().apply {
                customCallFactory = artworkClient
                artworkNetworkPolicyProvider = {
                    top.izuna.foliamajor.android.media.ArtworkNetworkPolicy(
                        online = true,
                        dataSaverRestricted = true,
                    )
                }
                onDecodeBytes = { bytes ->
                    if (bytes.contentEquals(imagePayload)) {
                        dataSaverLatch.countDown()
                        fakeBitmap
                    } else {
                        null
                    }
                }
                currentCoverUrl = coverUrl
            }
            dataSaverService.fetchArtworkAsync(coverUrl)
            assertTrue("Expected Data Saver FORCE_CACHE hit", dataSaverLatch.await(3, TimeUnit.SECONDS))
            assertEquals(1, serverHits.get())

            // 3) Online network failure (IOException) triggers single FORCE_CACHE fallback and hits cache.
            val observedCacheControls = CopyOnWriteArrayList<String>()
            val failureFallbackLatch = CountDownLatch(1)
            val failingFirstClient = artworkClient.newBuilder()
                .addInterceptor(Interceptor { chain ->
                    val req = chain.request()
                    observedCacheControls.add(req.cacheControl.toString())
                    if (!req.cacheControl.onlyIfCached) {
                        throw IOException("Simulated transient network failure")
                    }
                    chain.proceed(req)
                })
                .build()
            val failureFallbackService = TestMediaPlaybackService().apply {
                customCallFactory = failingFirstClient
                artworkNetworkPolicyProvider = {
                    top.izuna.foliamajor.android.media.ArtworkNetworkPolicy(
                        online = true,
                        dataSaverRestricted = false,
                    )
                }
                onDecodeBytes = { bytes ->
                    if (bytes.contentEquals(imagePayload)) {
                        failureFallbackLatch.countDown()
                        fakeBitmap
                    } else {
                        null
                    }
                }
                currentCoverUrl = coverUrl
            }
            failureFallbackService.fetchArtworkAsync(coverUrl)
            assertTrue("Expected IOException -> FORCE_CACHE fallback hit", failureFallbackLatch.await(3, TimeUnit.SECONDS))
            assertEquals(2, observedCacheControls.size)
            assertTrue(observedCacheControls[1].contains("only-if-cached"))

            // 4) Non-2xx upstream response triggers single FORCE_CACHE fallback and hits cache.
            val nonSuccessObserved = CopyOnWriteArrayList<String>()
            val nonSuccessLatch = CountDownLatch(1)
            val nonSuccessClient = artworkClient.newBuilder()
                .addInterceptor(Interceptor { chain ->
                    val req = chain.request()
                    nonSuccessObserved.add(req.cacheControl.toString())
                    if (!req.cacheControl.onlyIfCached) {
                        return@Interceptor Response.Builder()
                            .request(req)
                            .protocol(Protocol.HTTP_1_1)
                            .code(503)
                            .message("Service Unavailable")
                            .body("".toResponseBody("text/plain".toMediaType()))
                            .build()
                    }
                    chain.proceed(req)
                })
                .build()
            val nonSuccessService = TestMediaPlaybackService().apply {
                customCallFactory = nonSuccessClient
                artworkNetworkPolicyProvider = {
                    top.izuna.foliamajor.android.media.ArtworkNetworkPolicy(
                        online = true,
                        dataSaverRestricted = false,
                    )
                }
                onDecodeBytes = { bytes ->
                    if (bytes.contentEquals(imagePayload)) {
                        nonSuccessLatch.countDown()
                        fakeBitmap
                    } else {
                        null
                    }
                }
                currentCoverUrl = coverUrl
            }
            nonSuccessService.fetchArtworkAsync(coverUrl)
            assertTrue("Expected 503 -> FORCE_CACHE fallback hit", nonSuccessLatch.await(3, TimeUnit.SECONDS))
            assertEquals(2, nonSuccessObserved.size)
            assertTrue(nonSuccessObserved[1].contains("only-if-cached"))
        } finally {
            serverSocket.close()
            serverThread.join(1_000L)
            FoliaHttpClients.evictCoverCacheForDir(tempCacheRoot)
            tempCacheRoot.deleteRecursively()
        }
    }

    @Test
    fun artworkNetworkPolicyForceRefreshAndResolveArtworkNetworkPolicyCoverAllBranches() {
        // 1) ArtworkNetworkPolicy.shouldPreferCacheOnly(forceRefresh = false / true)
        val onlineUnrestricted = top.izuna.foliamajor.android.media.ArtworkNetworkPolicy(
            online = true,
            dataSaverRestricted = false,
        )
        val offlinePolicy = top.izuna.foliamajor.android.media.ArtworkNetworkPolicy(
            online = false,
            dataSaverRestricted = false,
        )
        val dataSaverPolicy = top.izuna.foliamajor.android.media.ArtworkNetworkPolicy(
            online = true,
            dataSaverRestricted = true,
        )
        val offlineAndDataSaver = top.izuna.foliamajor.android.media.ArtworkNetworkPolicy(
            online = false,
            dataSaverRestricted = true,
        )

        assertFalse(onlineUnrestricted.shouldPreferCacheOnly(forceRefresh = false))
        assertFalse(onlineUnrestricted.shouldPreferCacheOnly(forceRefresh = true))
        assertTrue(offlinePolicy.shouldPreferCacheOnly(forceRefresh = false))
        assertFalse(offlinePolicy.shouldPreferCacheOnly(forceRefresh = true))
        assertTrue(dataSaverPolicy.shouldPreferCacheOnly(forceRefresh = false))
        assertFalse(dataSaverPolicy.shouldPreferCacheOnly(forceRefresh = true))
        assertTrue(offlineAndDataSaver.shouldPreferCacheOnly(forceRefresh = false))
        assertFalse(offlineAndDataSaver.shouldPreferCacheOnly(forceRefresh = true))

        // 2) resolveArtworkNetworkPolicy default path (artworkNetworkPolicyProvider == null)
        val service = TestMediaPlaybackService()
        service.artworkNetworkPolicyProvider = null

        // Offline snapshot on API 24+
        service.sdkIntProvider = { 24 }
        service.artworkConnectivitySnapshotResolver = {
            top.izuna.foliamajor.android.media.ArtworkConnectivitySnapshot(
                hasInternetCapability = false,
                restrictBackgroundStatus = android.net.ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED,
            )
        }
        assertEquals(
            top.izuna.foliamajor.android.media.ArtworkNetworkPolicy(online = false, dataSaverRestricted = false),
            service.resolveArtworkNetworkPolicy(),
        )

        // Online + unrestricted on API 24+
        service.artworkConnectivitySnapshotResolver = {
            top.izuna.foliamajor.android.media.ArtworkConnectivitySnapshot(
                hasInternetCapability = true,
                restrictBackgroundStatus = android.net.ConnectivityManager.RESTRICT_BACKGROUND_STATUS_WHITELISTED,
            )
        }
        assertEquals(
            top.izuna.foliamajor.android.media.ArtworkNetworkPolicy(online = true, dataSaverRestricted = false),
            service.resolveArtworkNetworkPolicy(),
        )

        // Online + Data Saver restricted on API 24+
        service.artworkConnectivitySnapshotResolver = {
            top.izuna.foliamajor.android.media.ArtworkConnectivitySnapshot(
                hasInternetCapability = true,
                restrictBackgroundStatus = android.net.ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED,
            )
        }
        assertEquals(
            top.izuna.foliamajor.android.media.ArtworkNetworkPolicy(online = true, dataSaverRestricted = true),
            service.resolveArtworkNetworkPolicy(),
        )

        // Below API 24 ignores Data Saver status
        service.sdkIntProvider = { 23 }
        service.artworkConnectivitySnapshotResolver = {
            top.izuna.foliamajor.android.media.ArtworkConnectivitySnapshot(
                hasInternetCapability = true,
                restrictBackgroundStatus = android.net.ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED,
            )
        }
        assertEquals(
            top.izuna.foliamajor.android.media.ArtworkNetworkPolicy(online = true, dataSaverRestricted = false),
            service.resolveArtworkNetworkPolicy(),
        )

        // Missing ConnectivityManager (null snapshot) -> falls back to default policy
        service.sdkIntProvider = { 34 }
        service.artworkConnectivitySnapshotResolver = { null }
        assertEquals(
            top.izuna.foliamajor.android.media.ArtworkNetworkPolicy(online = true, dataSaverRestricted = false),
            service.resolveArtworkNetworkPolicy(),
        )

        // Exception while reading connectivity -> falls back to default policy
        service.artworkConnectivitySnapshotResolver = {
            throw SecurityException("Missing ACCESS_NETWORK_STATE")
        }
        assertEquals(
            top.izuna.foliamajor.android.media.ArtworkNetworkPolicy(online = true, dataSaverRestricted = false),
            service.resolveArtworkNetworkPolicy(),
        )
    }

    @Test
    fun mediaSessionCallbackOnMediaButtonEventRoutesHeadsetSingleDoubleClicksFiltersRepeatsAndMapsDiscreteKeys() {
        val previousListener = MediaPlaybackService.actionListener
        val previousReady = MediaPlaybackService.frontendBridgeReady
        val previousPending = MediaPlaybackService.pendingResumeCommand
        try {
            val dispatched = mutableListOf<Pair<String, Long?>>()
            MediaPlaybackService.frontendBridgeReady = true
            MediaPlaybackService.pendingResumeCommand = null
            MediaPlaybackService.actionListener = { action, posMs, _ -> dispatched.add(action to posMs) }

            var nextPress: MediaKeyPress? = null
            val service = TestMediaPlaybackService().apply {
                doubleTapTimeoutMs = 300L
                mediaKeyPressResolver = { nextPress }
            }
            val callback = service.createMediaSessionCallback()
            val dummyIntent = Intent(Intent.ACTION_MEDIA_BUTTON)

            // 1) KEYCODE_HEADSETHOOK single ACTION_DOWN -> click state machine -> "toggle" (resolved to "play" while paused).
            nextPress = MediaKeyPress(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_HEADSETHOOK, repeatCount = 0)
            assertTrue(callback.onMediaButtonEvent(dummyIntent))
            assertTrue("Single tap should wait for double-tap window", dispatched.isEmpty())
            service.runDueDelayedTasks(service.elapsedRealtimeMs + 300L)
            assertEquals(listOf("play"), dispatched.map { it.first })
            dispatched.clear()

            // 2) KEYCODE_MEDIA_PLAY_PAUSE double ACTION_DOWN within window -> "next".
            nextPress = MediaKeyPress(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, repeatCount = 0)
            assertTrue(callback.onMediaButtonEvent(dummyIntent))
            service.elapsedRealtimeMs += 100L
            assertTrue(callback.onMediaButtonEvent(dummyIntent))
            service.runDueDelayedTasks(service.elapsedRealtimeMs + 300L)
            assertEquals(listOf("next"), dispatched.map { it.first })
            dispatched.clear()

            // 3) repeatCount != 0 and ACTION_UP on HEADSETHOOK / PLAY_PAUSE are consumed (return true) but ignored.
            nextPress = MediaKeyPress(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_HEADSETHOOK, repeatCount = 1)
            assertTrue(callback.onMediaButtonEvent(dummyIntent))
            nextPress = MediaKeyPress(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, repeatCount = 0)
            assertTrue(callback.onMediaButtonEvent(dummyIntent))
            service.runDueDelayedTasks(service.elapsedRealtimeMs + 500L)
            assertTrue(dispatched.isEmpty())

            // 4) Discrete media keys fallback routing on ACTION_DOWN with repeatCount == 0.
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Song",
                    artist = "Artist",
                    album = "Album",
                    coverUrl = "",
                    isPlaying = false,
                    durationMs = 120_000L,
                    positionMs = 30_000L,
                ),
            )
            dispatched.clear()

            val simpleMappings = listOf(
                KeyEvent.KEYCODE_MEDIA_PLAY to "play",
                KeyEvent.KEYCODE_MEDIA_PAUSE to "pause",
                KeyEvent.KEYCODE_MEDIA_NEXT to "next",
                KeyEvent.KEYCODE_MEDIA_PREVIOUS to "previous",
                // onStop() -> handleControlAction("stop") pauses playback on the frontend.
                KeyEvent.KEYCODE_MEDIA_STOP to "pause",
            )
            for ((keyCode, expectedAction) in simpleMappings) {
                dispatched.clear()
                nextPress = MediaKeyPress(KeyEvent.ACTION_DOWN, keyCode, repeatCount = 0)
                assertTrue("Expected keyCode=$keyCode to be handled", callback.onMediaButtonEvent(dummyIntent))
                assertEquals(listOf(expectedAction), dispatched.map { it.first })
            }

            // FAST_FORWARD (+SEEK_STEP_MS) and REWIND (-SEEK_STEP_MS) translate to seekTo.
            dispatched.clear()
            nextPress = MediaKeyPress(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_FAST_FORWARD, repeatCount = 0)
            assertTrue(callback.onMediaButtonEvent(dummyIntent))
            assertEquals(listOf("seekTo" to (30_000L + MediaPlaybackService.SEEK_STEP_MS)), dispatched)

            dispatched.clear()
            nextPress = MediaKeyPress(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_REWIND, repeatCount = 0)
            assertTrue(callback.onMediaButtonEvent(dummyIntent))
            assertEquals(listOf("seekTo" to 30_000L), dispatched)
            dispatched.clear()

            // 5) Discrete key with repeatCount != 0 or ACTION_UP returns false and dispatches nothing.
            nextPress = MediaKeyPress(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_NEXT, repeatCount = 2)
            assertFalse(callback.onMediaButtonEvent(dummyIntent))
            nextPress = MediaKeyPress(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_MEDIA_PLAY, repeatCount = 0)
            assertFalse(callback.onMediaButtonEvent(dummyIntent))
            assertTrue(dispatched.isEmpty())

            // 6) Unrecognized keyCode and null keyPress return false and dispatch nothing.
            nextPress = MediaKeyPress(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_VOLUME_UP, repeatCount = 0)
            assertFalse(callback.onMediaButtonEvent(dummyIntent))
            nextPress = null
            assertFalse(callback.onMediaButtonEvent(dummyIntent))
            assertTrue(dispatched.isEmpty())
        } finally {
            MediaPlaybackService.actionListener = previousListener
            MediaPlaybackService.frontendBridgeReady = previousReady
            MediaPlaybackService.pendingResumeCommand = previousPending
        }
    }

    @Test
    fun applyFetchedArtworkAfterPausedForegroundDetachOnlyNotifiesWithoutRepromotingForeground() {
        val previousListener = MediaPlaybackService.actionListener
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.actionListener = { _, _, _ -> }

            val coverUrl = "https://p1.music.126.net/detached-cover.jpg"
            val service = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 20_000L
            }
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Track",
                    artist = "Artist",
                    album = "Album",
                    coverUrl = "",
                    isPlaying = true,
                    durationMs = 180_000L,
                    positionMs = 10_000L,
                ),
            )
            service.currentCoverUrl = coverUrl
            assertTrue(service.isForeground)
            assertEquals(1, service.startForegroundCount)

            // Pause and let foreground detach grace expire.
            service.handleControlAction("pause")
            service.runDueDelayedTasks(20_000L + MediaPlaybackService.PAUSED_FOREGROUND_DETACH_GRACE_MS)
            assertFalse(service.isForeground)
            assertEquals(1, service.detachForegroundCount)

            val startFgBeforeArtwork = service.startForegroundCount
            val notifyBeforeArtwork = service.notifyCount

            // Async artwork callback after detach must only call performNotify(), never startForeground().
            service.applyFetchedArtwork(coverUrl, null)
            assertFalse("Async artwork refresh while paused and detached must not re-promote foreground", service.isForeground)
            assertEquals(startFgBeforeArtwork, service.startForegroundCount)
            assertEquals(notifyBeforeArtwork + 1, service.notifyCount)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.actionListener = previousListener
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    @Test
    fun transitionGraceExpiryWhilePausedAndDetachedNotifiesDirectlyEvenWhenStartForegroundIsBlocked() {
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false

            val service = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 30_000L
                isPlaying = false
                isBuffering = false
                isForeground = false
                transitionGraceUntilMs = 35_000L
                startForegroundFailure = IllegalStateException("ForegroundServiceStartNotAllowedException")
            }

            service.deferredTransitionGraceExpiryRunnable.run()

            assertEquals(0L, service.transitionGraceUntilMs)
            assertFalse(service.isForeground)
            assertEquals(0, service.startForegroundCount)
            assertEquals(1, service.notifyCount)
            assertEquals(0, service.releaseLocksCount)
            assertEquals(0, service.stopSelfCount)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    @Test
    fun wakeLockControllerOnLeaseExpiredFiresOnceOnExpiryAndNotOnActiveAudioReleaseOrPause() {
        var nowMs = 1_000L
        var nativeAudioActive = true
        var keepRenewing = true
        var expiredCount = 0
        val handle = FakeWakeLockHandle { nowMs }
        val scheduler = FakeWakeLockScheduler { nowMs }
        val controller = PlaybackWakeLockController(
            handle = handle,
            scheduler = scheduler,
            nowElapsedMs = { nowMs },
            shouldKeepRenewing = { keepRenewing },
            isNativeAudioActive = { nativeAudioActive },
            onLeaseExpired = { expiredCount++ },
        )

        // 1) Active native audio keeps renewing and never triggers onLeaseExpired.
        controller.acquireForPlayback()
        nowMs += MediaPlaybackService.WAKE_LOCK_LEASE_MS + MediaPlaybackService.WAKE_LOCK_RENEW_INTERVAL_MS
        scheduler.runDueTasks(nowMs)
        assertTrue(handle.isHeld)
        assertEquals(0, expiredCount)

        // 2) Heartbeat expired & native audio inactive -> releases and invokes onLeaseExpired exactly once.
        nativeAudioActive = false
        nowMs += MediaPlaybackService.WAKE_LOCK_RENEW_INTERVAL_MS
        scheduler.runDueTasks(nowMs)
        assertFalse(handle.isHeld)
        assertEquals(1, expiredCount)

        // 3) Explicit release() does NOT trigger onLeaseExpired.
        controller.acquireForPlayback()
        controller.release()
        assertFalse(handle.isHeld)
        assertEquals(1, expiredCount)

        // 4) Normal pause / !shouldKeepRenewing() path does NOT trigger onLeaseExpired.
        controller.acquireForPlayback()
        controller.onPlaybackPaused()
        controller.onRenewTick()
        assertEquals(1, expiredCount)

        controller.acquireForPlayback()
        keepRenewing = false
        nowMs += MediaPlaybackService.WAKE_LOCK_RENEW_INTERVAL_MS
        scheduler.runDueTasks(nowMs)
        assertEquals(1, expiredCount)
    }

    @Test
    fun wakeLockLeaseExpiryReleasesWifiLockInMediaPlaybackService() {
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false

            lateinit var service: TestMediaPlaybackService
            val fakeWake = FakeWakeLockHandle { service.elapsedRealtimeMs }
            val fakeWifi = FakeWifiLockHandle()
            service = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 10_000L
                useRealLockPolicy = true
                testWakeLockHandle = fakeWake
                testWifiLockHandle = fakeWifi
                sdkIntProvider = { Build.VERSION_CODES.O }
                activeAudioUsagesApi26Override = listOf(AudioAttributes.USAGE_MEDIA)
            }

            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Online Track",
                    artist = "Artist",
                    album = "Album",
                    coverUrl = "",
                    isPlaying = true,
                    requiresNetwork = true,
                    durationMs = 300_000L,
                    positionMs = 0L,
                ),
            )
            assertTrue(fakeWake.isHeld)
            assertTrue(fakeWifi.isHeld)
            assertEquals(0, fakeWifi.releaseCount)

            // Advance past lease while native audio is active -> both locks stay held.
            val activeEndMs = service.elapsedRealtimeMs + MediaPlaybackService.WAKE_LOCK_LEASE_MS + MediaPlaybackService.WAKE_LOCK_RENEW_INTERVAL_MS
            while (service.elapsedRealtimeMs < activeEndMs) {
                service.runDueDelayedTasks(service.elapsedRealtimeMs + MediaPlaybackService.WAKE_LOCK_RENEW_INTERVAL_MS)
            }
            assertTrue(fakeWake.isHeld)
            assertTrue(fakeWifi.isHeld)
            assertEquals(0, fakeWifi.releaseCount)

            // Native audio stops outputting (stalled WebView) -> lease expires and releases both WakeLock & WifiLock.
            service.activeAudioUsagesApi26Override = emptyList()
            service.legacyIsMusicActiveOverride = false
            service.runDueDelayedTasks(service.elapsedRealtimeMs + MediaPlaybackService.WAKE_LOCK_RENEW_INTERVAL_MS)
            assertFalse("WakeLock must be released on lease expiry", fakeWake.isHeld)
            assertFalse("WifiLock must be released on WakeLock lease expiry", fakeWifi.isHeld)
            assertEquals(1, fakeWifi.releaseCount)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = previousPending
        }
    }

    private class RecordingAudioInterruptionObserver : top.izuna.foliamajor.android.media.AudioInterruptionObserver(
        context = null,
        mainHandler = null,
        onEvent = {},
    ) {
        var pauseDrainGraceCount: Int = 0
        val playbackActiveTransitions = mutableListOf<Boolean>()

        override fun markPauseDrainGrace(durationMs: Long) {
            pauseDrainGraceCount++
            super.markPauseDrainGrace(durationMs)
        }

        override fun onAppPlaybackStateChanged(isActive: Boolean) {
            playbackActiveTransitions.add(isActive)
            super.onAppPlaybackStateChanged(isActive)
        }
    }

    @Test
    fun optimisticPlayAndPlayFromMediaIdRollBackToPausedOnConfirmTimeout() {
        val previousActionListener = MediaPlaybackService.actionListener
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false

            for (action in listOf("play", "playFromMediaId")) {
                lateinit var service: TestMediaPlaybackService
                val fakeWake = FakeWakeLockHandle { service.elapsedRealtimeMs }
                val fakeWifi = FakeWifiLockHandle()
                val observer = RecordingAudioInterruptionObserver()
                service = TestMediaPlaybackService().apply {
                    elapsedRealtimeMs = 20_000L
                    useRealLockPolicy = true
                    testWakeLockHandle = fakeWake
                    testWifiLockHandle = fakeWifi
                    audioInterruptionObserver = observer
                    sdkIntProvider = { Build.VERSION_CODES.O }
                }
                val dispatched = mutableListOf<Triple<String, Long?, String?>>()
                MediaPlaybackService.actionListener = { a, pos, id ->
                    dispatched.add(Triple(a, pos, id))
                }

                service.handleControlAction(
                    rawAction = action,
                    requestedMediaId = if (action == "playFromMediaId") "netease:42" else null,
                )

                assertTrue("$action should optimistically set isPlaying=true", service.isPlaying)
                assertTrue("$action should arm optimistic play watchdog", service.awaitingOptimisticPlayConfirm)
                assertTrue(fakeWake.isHeld)
                assertTrue(fakeWifi.isHeld)
                assertEquals(1, dispatched.size)
                assertEquals(action, dispatched.single().first)

                // Watchdog fires after OPTIMISTIC_PLAY_CONFIRM_TIMEOUT_MS with no frontend applyStateUpdate.
                service.runDueDelayedTasks(service.elapsedRealtimeMs + MediaPlaybackService.OPTIMISTIC_PLAY_CONFIRM_TIMEOUT_MS)
                assertFalse("$action should roll back isPlaying=false on timeout", service.isPlaying)
                assertFalse(service.isBuffering)
                assertFalse(service.awaitingOptimisticPlayConfirm)
                assertEquals(PlaybackStateCompat.STATE_PAUSED, service.playbackStates.last().state)
                assertTrue("Observer must receive pause drain grace", observer.pauseDrainGraceCount >= 1)
                assertEquals(false, observer.playbackActiveTransitions.lastOrNull())
                // After pause grace window, WakeLock & WifiLock release and foreground detaches.
                service.runDueDelayedTasks(service.elapsedRealtimeMs + MediaPlaybackService.LOCK_RELEASE_GRACE_MS)
                assertFalse("WakeLock must release after pause grace", fakeWake.isHeld)
                assertFalse("WifiLock must release after pause grace", fakeWifi.isHeld)
                assertEquals(1, service.detachForegroundCount)
                assertFalse(service.isForeground)
            }
        } finally {
            MediaPlaybackService.actionListener = previousActionListener
            MediaPlaybackService.pendingForegroundStart = previousPending
            MediaPlaybackService.resetCloseDismissal()
        }
    }

    @Test
    fun optimisticPlayWatchdogCancelsOnFrontendConfirmationOrControlActions() {
        val previousActionListener = MediaPlaybackService.actionListener
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.actionListener = { _, _, _ -> }

            // 1. Confirmed by applyStateUpdate (playing) -> watchdog cancelled, stays playing past timeout.
            val playingService = TestMediaPlaybackService().apply { elapsedRealtimeMs = 10_000L }
            playingService.handleControlAction("play")
            assertTrue(playingService.awaitingOptimisticPlayConfirm)
            playingService.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Song A",
                    artist = "Artist A",
                    album = "Album A",
                    coverUrl = "",
                    isPlaying = true,
                    durationMs = 180_000L,
                    positionMs = 1_000L,
                ),
            )
            assertFalse(playingService.awaitingOptimisticPlayConfirm)
            playingService.runDueDelayedTasks(playingService.elapsedRealtimeMs + MediaPlaybackService.OPTIMISTIC_PLAY_CONFIRM_TIMEOUT_MS + 1_000L)
            assertTrue("Confirmed playing state must not roll back", playingService.isPlaying)

            // 2. Confirmed by applyStateUpdate (buffering) -> watchdog cancelled, remains buffering.
            val bufferingService = TestMediaPlaybackService().apply { elapsedRealtimeMs = 10_000L }
            bufferingService.handleControlAction("play")
            bufferingService.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Song B",
                    artist = "Artist B",
                    album = "Album B",
                    coverUrl = "",
                    isPlaying = false,
                    isBuffering = true,
                    durationMs = 180_000L,
                    positionMs = 0L,
                ),
            )
            assertFalse(bufferingService.awaitingOptimisticPlayConfirm)
            bufferingService.runDueDelayedTasks(bufferingService.elapsedRealtimeMs + MediaPlaybackService.OPTIMISTIC_PLAY_CONFIRM_TIMEOUT_MS)
            assertTrue(bufferingService.isBuffering)

            // 3. Cancelled by pause/stop/next/previous/close before timeout.
            for (cancelAction in listOf("pause", "stop", "next", "previous", "close")) {
                MediaPlaybackService.resetCloseDismissal()
                val svc = TestMediaPlaybackService().apply { elapsedRealtimeMs = 10_000L }
                svc.handleControlAction("play")
                assertTrue(svc.awaitingOptimisticPlayConfirm)
                svc.handleControlAction(cancelAction)
                assertFalse("$cancelAction must cancel optimistic play watchdog", svc.awaitingOptimisticPlayConfirm)
            }
        } finally {
            MediaPlaybackService.actionListener = previousActionListener
            MediaPlaybackService.resetCloseDismissal()
        }
    }

    @Test
    fun rollbackFailedForegroundPromotionNotifiesAudioInterruptionObserverAndKeepsFocusContract() {
        val previousActionListener = MediaPlaybackService.actionListener
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false
            val dispatched = mutableListOf<String>()
            MediaPlaybackService.actionListener = { action, _, _ -> dispatched.add(action) }

            val observer = RecordingAudioInterruptionObserver()
            val service = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 15_000L
                audioInterruptionObserver = observer
                startForegroundFailure = IllegalStateException("ForegroundServiceStartNotAllowed")
            }

            service.handleControlAction("play")

            assertFalse(MediaPlaybackService.MANAGES_NATIVE_AUDIO_FOCUS)
            assertFalse(service.isPlaying)
            assertFalse(service.isBuffering)
            assertFalse(service.awaitingOptimisticPlayConfirm)
            assertTrue("rollbackFailedForegroundPromotion must call markPauseDrainGrace", observer.pauseDrainGraceCount >= 1)
            assertEquals(false, observer.playbackActiveTransitions.lastOrNull())
            assertEquals(listOf("pause"), dispatched)
        } finally {
            MediaPlaybackService.actionListener = previousActionListener
            MediaPlaybackService.pendingForegroundStart = previousPending
            MediaPlaybackService.resetCloseDismissal()
        }
    }

    @Test
    fun advertisesAndMapsRepeatAndShuffleModesBidirectionally() {
        val actions = MediaPlaybackService.SUPPORTED_PLAYBACK_ACTIONS
        assertTrue((actions and PlaybackStateCompat.ACTION_SET_REPEAT_MODE) != 0L)
        assertTrue((actions and PlaybackStateCompat.ACTION_SET_SHUFFLE_MODE) != 0L)

        val service = TestMediaPlaybackService()
        val playbackState = service.buildPlaybackState(updateTimeMs = 1_000L)
        assertTrue((playbackState.actions and PlaybackStateCompat.ACTION_SET_REPEAT_MODE) != 0L)
        assertTrue((playbackState.actions and PlaybackStateCompat.ACTION_SET_SHUFFLE_MODE) != 0L)

        // Repeat mode mapping & normalization
        assertEquals(PlaybackStateCompat.REPEAT_MODE_NONE, MediaPlaybackService.mapLoopModeToSessionRepeatMode("off"))
        assertEquals(PlaybackStateCompat.REPEAT_MODE_ALL, MediaPlaybackService.mapLoopModeToSessionRepeatMode("all"))
        assertEquals(PlaybackStateCompat.REPEAT_MODE_ONE, MediaPlaybackService.mapLoopModeToSessionRepeatMode("one"))
        assertEquals(PlaybackStateCompat.REPEAT_MODE_ALL, MediaPlaybackService.mapLoopModeToSessionRepeatMode("group"))
        assertEquals(PlaybackStateCompat.REPEAT_MODE_NONE, MediaPlaybackService.mapLoopModeToSessionRepeatMode("invalid"))
        assertEquals(PlaybackStateCompat.REPEAT_MODE_NONE, MediaPlaybackService.mapLoopModeToSessionRepeatMode(null))

        assertEquals("off", MediaPlaybackService.mapSessionRepeatModeToLoopMode(PlaybackStateCompat.REPEAT_MODE_NONE))
        assertEquals("all", MediaPlaybackService.mapSessionRepeatModeToLoopMode(PlaybackStateCompat.REPEAT_MODE_ALL))
        assertEquals("all", MediaPlaybackService.mapSessionRepeatModeToLoopMode(PlaybackStateCompat.REPEAT_MODE_GROUP))
        assertEquals("one", MediaPlaybackService.mapSessionRepeatModeToLoopMode(PlaybackStateCompat.REPEAT_MODE_ONE))
        assertEquals("off", MediaPlaybackService.mapSessionRepeatModeToLoopMode(PlaybackStateCompat.REPEAT_MODE_INVALID))

        // Shuffle mode mapping & normalization
        assertEquals(PlaybackStateCompat.SHUFFLE_MODE_NONE, MediaPlaybackService.mapShuffleModeToSessionShuffleMode("none"))
        assertEquals(PlaybackStateCompat.SHUFFLE_MODE_ALL, MediaPlaybackService.mapShuffleModeToSessionShuffleMode("all"))
        assertEquals(PlaybackStateCompat.SHUFFLE_MODE_ALL, MediaPlaybackService.mapShuffleModeToSessionShuffleMode("group"))
        assertEquals(PlaybackStateCompat.SHUFFLE_MODE_NONE, MediaPlaybackService.mapShuffleModeToSessionShuffleMode("bogus"))
        assertEquals(PlaybackStateCompat.SHUFFLE_MODE_ALL, MediaPlaybackService.mapShuffleEnabledToSessionShuffleMode(true))
        assertEquals(PlaybackStateCompat.SHUFFLE_MODE_NONE, MediaPlaybackService.mapShuffleEnabledToSessionShuffleMode(false))

        assertEquals("none", MediaPlaybackService.mapSessionShuffleModeToWire(PlaybackStateCompat.SHUFFLE_MODE_NONE))
        assertEquals("all", MediaPlaybackService.mapSessionShuffleModeToWire(PlaybackStateCompat.SHUFFLE_MODE_ALL))
        assertEquals("all", MediaPlaybackService.mapSessionShuffleModeToWire(PlaybackStateCompat.SHUFFLE_MODE_GROUP))
        assertEquals("none", MediaPlaybackService.mapSessionShuffleModeToWire(PlaybackStateCompat.SHUFFLE_MODE_INVALID))
    }

    @Test
    fun syncsRepeatAndShuffleModesOnStateUpdateAndColdStartIntent() {
        val previousInstance = MediaPlaybackService.activeInstance
        val previousPending = MediaPlaybackService.pendingForegroundStart
        val previousServiceStart = MediaPlaybackService.pendingServiceStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = null
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.pendingServiceStart = false

            // 1. Cold-start dispatchStateUpdate preserves repeatMode & shuffleMode in Intent extras.
            val capturedExtras = mutableMapOf<String, Any?>()
            val fakeIntent = object : Intent() {
                override fun putExtra(name: String?, value: String?): Intent {
                    if (name != null) capturedExtras[name] = value
                    return this
                }

                override fun putExtra(name: String?, value: Boolean): Intent {
                    if (name != null) capturedExtras[name] = value
                    return this
                }

                override fun putExtra(name: String?, value: Long): Intent {
                    if (name != null) capturedExtras[name] = value
                    return this
                }

                override fun putExtra(name: String?, value: Int): Intent {
                    if (name != null) capturedExtras[name] = value
                    return this
                }

                override fun getStringExtra(name: String?): String? = capturedExtras[name] as? String
                override fun getBooleanExtra(name: String?, defaultValue: Boolean): Boolean =
                    (capturedExtras[name] as? Boolean) ?: defaultValue
                override fun getLongExtra(name: String?, defaultValue: Long): Long =
                    (capturedExtras[name] as? Long) ?: defaultValue
                override fun getIntExtra(name: String?, defaultValue: Int): Int =
                    (capturedExtras[name] as? Int) ?: defaultValue
                override fun getAction(): String? = MediaPlaybackService.ACTION_UPDATE
            }

            val snapshot = MediaPlaybackStateSnapshot(
                title = "Cold Start Track",
                artist = "Artist",
                album = "Album",
                coverUrl = "",
                isPlaying = true,
                durationMs = 200_000L,
                positionMs = 5_000L,
                repeatMode = "one",
                shuffleMode = "all",
            )
            var startedIntent: Intent? = null
            val ok = MediaPlaybackService.dispatchStateUpdate(
                context = ContextWrapper(null),
                state = snapshot,
                sdkIntProvider = { Build.VERSION_CODES.O },
                foregroundServiceStarter = { _, intent -> startedIntent = intent },
                intentFactory = { fakeIntent },
            )
            assertTrue(ok)
            assertNotNull(startedIntent)
            assertEquals("one", capturedExtras[MediaPlaybackService.EXTRA_REPEAT_MODE])
            assertEquals("all", capturedExtras[MediaPlaybackService.EXTRA_SHUFFLE_MODE])

            // 2. Service onStartCommand(ACTION_UPDATE) restores repeat & shuffle modes and deduplicates identical updates.
            val service = TestMediaPlaybackService()
            service.onStartCommand(fakeIntent, 0, 1)
            assertEquals(listOf(PlaybackStateCompat.REPEAT_MODE_ONE), service.repeatModes)
            assertEquals(listOf(PlaybackStateCompat.SHUFFLE_MODE_ALL), service.shuffleModes)

            service.applyStateUpdate(snapshot)
            assertEquals("Duplicate repeatMode must not re-invoke performSetRepeatMode", 1, service.repeatModes.size)
            assertEquals("Duplicate shuffleMode must not re-invoke performSetShuffleMode", 1, service.shuffleModes.size)

            service.applyStateUpdate(snapshot.copy(repeatMode = "all", shuffleMode = "none"))
            assertEquals(
                listOf(PlaybackStateCompat.REPEAT_MODE_ONE, PlaybackStateCompat.REPEAT_MODE_ALL),
                service.repeatModes,
            )
            assertEquals(
                listOf(PlaybackStateCompat.SHUFFLE_MODE_ALL, PlaybackStateCompat.SHUFFLE_MODE_NONE),
                service.shuffleModes,
            )
        } finally {
            MediaPlaybackService.activeInstance = previousInstance
            MediaPlaybackService.pendingForegroundStart = previousPending
            MediaPlaybackService.pendingServiceStart = previousServiceStart
            MediaPlaybackService.resetCloseDismissal()
        }
    }

    @Test
    fun mediaSessionCallbackHandlesRepeatAndShuffleModesAndIgnoresWhenDetachedOrDismissed() {
        val previousActionListener = MediaPlaybackService.actionListener
        val previousModeListener = MediaPlaybackService.modeActionListener
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.actionListener = null
            MediaPlaybackService.modeActionListener = null

            // 1. No frontend listener -> safely ignored without stopping service or launching host.
            val detachedService = TestMediaPlaybackService()
            val detachedCallback = detachedService.createMediaSessionCallback()
            detachedCallback.onSetRepeatMode(PlaybackStateCompat.REPEAT_MODE_ALL)
            detachedCallback.onSetShuffleMode(PlaybackStateCompat.SHUFFLE_MODE_ALL)
            assertEquals(0, detachedService.stopSelfCount)
            assertTrue(detachedService.launchedResumeMediaIds.isEmpty())
            assertTrue(detachedService.repeatModes.isEmpty())
            assertTrue(detachedService.shuffleModes.isEmpty())

            // 2. Active frontend listener -> updates session and forwards normalized wire values.
            val modeEvents = mutableListOf<Pair<String, String>>()
            MediaPlaybackService.modeActionListener = { action, mode ->
                modeEvents.add(action to mode)
            }
            val activeService = TestMediaPlaybackService()
            val activeCallback = activeService.createMediaSessionCallback()
            activeCallback.onSetRepeatMode(PlaybackStateCompat.REPEAT_MODE_GROUP)
            activeCallback.onSetShuffleMode(PlaybackStateCompat.SHUFFLE_MODE_GROUP)
            assertEquals(listOf(PlaybackStateCompat.REPEAT_MODE_ALL), activeService.repeatModes)
            assertEquals(listOf(PlaybackStateCompat.SHUFFLE_MODE_ALL), activeService.shuffleModes)
            assertEquals(
                listOf("setRepeatMode" to "all", "setShuffleMode" to "all"),
                modeEvents,
            )

            // 3. Dismissed state -> safely ignored without invoking listener.
            modeEvents.clear()
            MediaPlaybackService.dismissedByUser = true
            activeCallback.onSetRepeatMode(PlaybackStateCompat.REPEAT_MODE_ONE)
            activeCallback.onSetShuffleMode(PlaybackStateCompat.SHUFFLE_MODE_NONE)
            assertTrue(modeEvents.isEmpty())

            // 4. FoliaAndroidPlugin dispatch script includes repeatMode and shuffleMode fields.
            val repeatScript = FoliaAndroidPlugin.buildMediaActionDispatchScript(
                seq = 77L,
                action = "setRepeatMode",
                positionMs = null,
                repeatMode = "one",
            )
            val repeatDetail = JSONObject(
                repeatScript.substring(
                    repeatScript.indexOf("{detail:") + "{detail:".length,
                    repeatScript.lastIndexOf("}));"),
                ),
            )
            assertEquals("setRepeatMode", repeatDetail.getString("action"))
            assertEquals("one", repeatDetail.getString("repeatMode"))
            assertFalse(repeatDetail.has("shuffleMode"))

            val shuffleScript = FoliaAndroidPlugin.buildMediaActionDispatchScript(
                seq = 78L,
                action = "setShuffleMode",
                positionMs = null,
                shuffleMode = "all",
            )
            val shuffleDetail = JSONObject(
                shuffleScript.substring(
                    shuffleScript.indexOf("{detail:") + "{detail:".length,
                    shuffleScript.lastIndexOf("}));"),
                ),
            )
            assertEquals("setShuffleMode", shuffleDetail.getString("action"))
            assertEquals("all", shuffleDetail.getString("shuffleMode"))
            assertFalse(shuffleDetail.has("repeatMode"))
        } finally {
            MediaPlaybackService.actionListener = previousActionListener
            MediaPlaybackService.modeActionListener = previousModeListener
            MediaPlaybackService.resetCloseDismissal()
        }
    }

    @Test
    fun detachedNextPreviousAndPlayFromSearchPromoteSynchronouslyAndHoldTransitionLocks() {
        val previousActionListener = MediaPlaybackService.actionListener
        val previousSearchListener = MediaPlaybackService.searchActionListener
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false

            // 1. Detached onSkipToNext, onSkipToPrevious, onPlayFromSearch promote synchronously & hold locks.
            for (kind in listOf("next", "previous", "playFromSearch")) {
                lateinit var service: TestMediaPlaybackService
                val fakeWake = FakeWakeLockHandle { service.elapsedRealtimeMs }
                val fakeWifi = FakeWifiLockHandle()
                val dispatched = mutableListOf<Triple<String, Long?, String?>>()
                val dispatchedSearches = mutableListOf<String>()
                MediaPlaybackService.actionListener = { action, pos, extra ->
                    dispatched.add(Triple(action, pos, extra))
                }
                MediaPlaybackService.searchActionListener = { req ->
                    dispatchedSearches.add(req.query)
                }
                service = TestMediaPlaybackService().apply {
                    elapsedRealtimeMs = 20_000L
                    isPlaying = false
                    isBuffering = false
                    isForeground = false
                    useRealLockPolicy = true
                    testWakeLockHandle = fakeWake
                    testWifiLockHandle = fakeWifi
                    sdkIntProvider = { Build.VERSION_CODES.O }
                }
                val callback = service.createMediaSessionCallback()

                when (kind) {
                    "next" -> callback.onSkipToNext()
                    "previous" -> callback.onSkipToPrevious()
                    "playFromSearch" -> callback.onPlayFromSearch("ambient piano", null)
                }

                assertEquals("$kind must synchronously call startForeground", 1, service.startForegroundCount)
                assertTrue("$kind must set isForeground=true", service.isForeground)
                assertTrue("$kind must hold transition WakeLock", fakeWake.isHeld)
                assertTrue("$kind must hold transition WifiLock", fakeWifi.isHeld)
                assertTrue("$kind must arm transitionGraceUntilMs", service.transitionGraceUntilMs > service.elapsedRealtimeMs)
                if (kind == "playFromSearch") {
                    assertEquals(listOf("ambient piano"), dispatchedSearches)
                } else {
                    assertEquals(1, dispatched.size)
                    assertEquals(kind, dispatched.single().first)
                }
            }

            // 2. If synchronous startForeground fails, abort dispatch to frontend and roll back cleanly.
            for (kind in listOf("next", "previous", "playFromSearch")) {
                lateinit var service: TestMediaPlaybackService
                val fakeWake = FakeWakeLockHandle { service.elapsedRealtimeMs }
                val fakeWifi = FakeWifiLockHandle()
                val dispatched = mutableListOf<String>()
                val dispatchedSearches = mutableListOf<String>()
                MediaPlaybackService.actionListener = { action, _, _ -> dispatched.add(action) }
                MediaPlaybackService.searchActionListener = { req -> dispatchedSearches.add(req.query) }
                service = TestMediaPlaybackService().apply {
                    elapsedRealtimeMs = 30_000L
                    isPlaying = false
                    isBuffering = false
                    isForeground = false
                    useRealLockPolicy = true
                    testWakeLockHandle = fakeWake
                    testWifiLockHandle = fakeWifi
                    sdkIntProvider = { Build.VERSION_CODES.O }
                    startForegroundFailure = IllegalStateException("ForegroundServiceStartNotAllowed")
                }
                val callback = service.createMediaSessionCallback()

                when (kind) {
                    "next" -> callback.onSkipToNext()
                    "previous" -> callback.onSkipToPrevious()
                    "playFromSearch" -> callback.onPlayFromSearch("ambient piano", null)
                }

                assertFalse("$kind must not remain foreground on FGS failure", service.isForeground)
                assertFalse("$kind must release WakeLock on FGS failure", fakeWake.isHeld)
                assertFalse("$kind must release WifiLock on FGS failure", fakeWifi.isHeld)
                assertEquals("$kind must only dispatch rollback pause, not original action", listOf("pause"), dispatched)
                assertTrue("$kind must not dispatch search on FGS failure", dispatchedSearches.isEmpty())
                assertTrue("$kind must activate fallback prompt on FGS failure", service.foregroundPromotionFallbackPromptActive)
            }
        } finally {
            MediaPlaybackService.actionListener = previousActionListener
            MediaPlaybackService.searchActionListener = previousSearchListener
            MediaPlaybackService.pendingForegroundStart = previousPending
            MediaPlaybackService.resetCloseDismissal()
        }
    }

    @Test
    fun playFromSearchAndPausedTrackSwitchExpireTransitionGraceAndDetachForeground() {
        val previousActionListener = MediaPlaybackService.actionListener
        val previousSearchListener = MediaPlaybackService.searchActionListener
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.actionListener = { _, _, _ -> }
            MediaPlaybackService.searchActionListener = { _ -> }

            // 1. playFromSearch without applyStateUpdate expires after VOICE_SEARCH_TRANSITION_GRACE_MS and detaches FGS.
            lateinit var searchService: TestMediaPlaybackService
            val searchWake = FakeWakeLockHandle { searchService.elapsedRealtimeMs }
            val searchWifi = FakeWifiLockHandle()
            searchService = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 10_000L
                isPlaying = false
                isForeground = false
                useRealLockPolicy = true
                testWakeLockHandle = searchWake
                testWifiLockHandle = searchWifi
                sdkIntProvider = { Build.VERSION_CODES.O }
            }
            searchService.createMediaSessionCallback().onPlayFromSearch("lo-fi beats", null)
            assertTrue(searchService.isForeground)
            assertTrue(searchWake.isHeld)
            assertTrue(searchWifi.isHeld)
            assertEquals(10_000L + MediaPlaybackService.VOICE_SEARCH_TRANSITION_GRACE_MS, searchService.transitionGraceUntilMs)

            // Transition grace expires -> ongoing clears, locks release, and paused FGS detach is scheduled.
            searchService.runDueDelayedTasks(10_000L + MediaPlaybackService.VOICE_SEARCH_TRANSITION_GRACE_MS)
            assertEquals(0L, searchService.transitionGraceUntilMs)
            assertFalse(
                MediaPlaybackService.resolveEffectiveOngoing(
                    isPlaying = searchService.isPlaying,
                    nowElapsedMs = searchService.elapsedRealtimeMs,
                    transitionGraceUntilMs = searchService.transitionGraceUntilMs,
                ),
            )
            assertFalse("WakeLock must release on voice search timeout", searchWake.isHeld)
            assertFalse("WifiLock must release on voice search timeout", searchWifi.isHeld)

            searchService.runDueDelayedTasks(searchService.elapsedRealtimeMs + MediaPlaybackService.LOCK_RELEASE_GRACE_MS)
            assertEquals(1, searchService.detachForegroundCount)
            assertFalse(searchService.isForeground)

            // 2. Paused next without applyStateUpdate expires after TRANSITION_ONGOING_GRACE_MS and detaches FGS.
            lateinit var nextService: TestMediaPlaybackService
            val nextWake = FakeWakeLockHandle { nextService.elapsedRealtimeMs }
            val nextWifi = FakeWifiLockHandle()
            nextService = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 10_000L
                isPlaying = false
                isForeground = false
                useRealLockPolicy = true
                testWakeLockHandle = nextWake
                testWifiLockHandle = nextWifi
                sdkIntProvider = { Build.VERSION_CODES.O }
            }
            nextService.handleControlAction("next")
            assertTrue(nextService.isForeground)
            nextService.runDueDelayedTasks(10_000L + MediaPlaybackService.TRANSITION_ONGOING_GRACE_MS)
            assertEquals(0L, nextService.transitionGraceUntilMs)
            nextService.runDueDelayedTasks(nextService.elapsedRealtimeMs + MediaPlaybackService.LOCK_RELEASE_GRACE_MS)
            assertFalse(nextWake.isHeld)
            assertFalse(nextWifi.isHeld)
            assertEquals(1, nextService.detachForegroundCount)
            assertFalse(nextService.isForeground)
        } finally {
            MediaPlaybackService.actionListener = previousActionListener
            MediaPlaybackService.searchActionListener = previousSearchListener
            MediaPlaybackService.pendingForegroundStart = previousPending
            MediaPlaybackService.resetCloseDismissal()
        }
    }

    @Test
    fun satisfyPendingForegroundStartWhenPausedSchedulesDetachButFinishStopDoesNot() {
        val previousActionListener = MediaPlaybackService.actionListener
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.actionListener = { _, _, _ -> }

            // 1. Detached paused ACTION_MEDIA_BUTTON with EXTRA_STARTED_FOREGROUND promotes to satisfy
            //    Android's 5s startForeground contract, then detaches after LOCK_RELEASE_GRACE_MS.
            MediaPlaybackService.pendingForegroundStart = true
            val mediaButtonService = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 10_000L
                isPlaying = false
                isBuffering = false
                isForeground = false
                mediaKeyPressResolver = { null }
            }
            val mediaButtonIntent = object : Intent() {
                override fun getAction(): String = Intent.ACTION_MEDIA_BUTTON
                override fun getBooleanExtra(name: String?, defaultValue: Boolean): Boolean =
                    if (name == MediaPlaybackService.EXTRA_STARTED_FOREGROUND) true else defaultValue
            }
            mediaButtonService.onStartCommand(mediaButtonIntent, 0, 1)
            assertEquals(1, mediaButtonService.startForegroundCount)
            assertTrue(mediaButtonService.isForeground)
            assertEquals(0, mediaButtonService.detachForegroundCount)

            mediaButtonService.runDueDelayedTasks(10_000L + MediaPlaybackService.LOCK_RELEASE_GRACE_MS)
            assertEquals(1, mediaButtonService.detachForegroundCount)
            assertFalse(mediaButtonService.isForeground)

            // 2. ACTION_CLEAR enters finishStop (isStopping=true), satisfies startForeground, stops self,
            //    and does NOT schedule deferredForegroundDetachRunnable.
            MediaPlaybackService.pendingForegroundStart = true
            val clearService = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 10_000L
                isPlaying = false
                isForeground = false
            }
            val clearIntent = fakeIntent(action = MediaPlaybackService.ACTION_CLEAR)
            clearService.onStartCommand(clearIntent, 0, 2)
            assertEquals(1, clearService.startForegroundCount)
            assertEquals(1, clearService.stopForegroundCount)
            assertEquals(1, clearService.stopSelfCount)
            clearService.runDueDelayedTasks(10_000L + MediaPlaybackService.LOCK_RELEASE_GRACE_MS)
            assertEquals(0, clearService.detachForegroundCount)
        } finally {
            MediaPlaybackService.actionListener = previousActionListener
            MediaPlaybackService.pendingForegroundStart = previousPending
            MediaPlaybackService.resetCloseDismissal()
        }
    }

    @Test
    fun externalInterruptionReleasesPowerLocksAfter120sWhileRetainingForegroundAndDetachesWhenEndedWithoutResume() {
        val previousActionListener = MediaPlaybackService.actionListener
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.actionListener = { _, _, _ -> }

            lateinit var service: TestMediaPlaybackService
            val fakeWake = FakeWakeLockHandle { service.elapsedRealtimeMs }
            val fakeWifi = FakeWifiLockHandle()
            service = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 10_000L
                useRealLockPolicy = true
                testWakeLockHandle = fakeWake
                testWifiLockHandle = fakeWifi
                sdkIntProvider = { Build.VERSION_CODES.O }
                activeAudioUsagesApi26Override = listOf(AudioAttributes.USAGE_MEDIA)
            }

            val baseSnapshot = MediaPlaybackStateSnapshot(
                title = "Call Interruption Track",
                artist = "Artist",
                album = "Album",
                coverUrl = "",
                isPlaying = true,
                requiresNetwork = true,
                durationMs = 240_000L,
                positionMs = 30_000L,
            )
            service.applyStateUpdate(baseSnapshot)
            assertTrue(service.isForeground)
            assertEquals(1, service.startForegroundCount)
            assertTrue(fakeWake.isHeld)
            assertTrue(fakeWifi.isHeld)

            // External call interrupts playback -> WifiLock releases immediately, WakeLock held for 120s, FGS stays attached.
            service.pausedByExternalInterruptionOverride = true
            service.applyStateUpdate(baseSnapshot.copy(isPlaying = false))
            assertFalse("WifiLock must release immediately during external interruption", fakeWifi.isHeld)
            assertTrue("WakeLock should remain held during 120s grace", fakeWake.isHeld)
            assertTrue("FGS must remain attached during external interruption", service.isForeground)
            assertEquals(0, service.detachForegroundCount)

            // Advance past TRANSIENT_INTERRUPTION_LOCK_GRACE_MS (120s): WakeLock releases, FGS STILL remains attached.
            service.runDueDelayedTasks(service.elapsedRealtimeMs + MediaPlaybackService.TRANSIENT_INTERRUPTION_LOCK_GRACE_MS + 1_000L)
            assertFalse("WakeLock must release after 120s interruption grace", fakeWake.isHeld)
            assertFalse("WifiLock must remain released", fakeWifi.isHeld)
            assertTrue("Lightweight FGS must remain attached while external interruption is active", service.isForeground)
            assertEquals(0, service.detachForegroundCount)

            // Case A: Call ends after >120s and frontend resumes -> uses performNotify without startForeground!
            service.pausedByExternalInterruptionOverride = false
            val startFgBeforeResume = service.startForegroundCount
            val notifyBeforeResume = service.notifyCount
            service.applyStateUpdate(baseSnapshot.copy(isPlaying = true))
            assertEquals("Resuming from retained FGS must not call startForeground again", startFgBeforeResume, service.startForegroundCount)
            assertTrue("Resuming from retained FGS should update notification via notify", service.notifyCount > notifyBeforeResume)
            assertTrue(service.isForeground)
            assertTrue(fakeWake.isHeld)
            assertTrue(fakeWifi.isHeld)

            // Case B: Another interruption ends WITHOUT resuming -> FGS detaches after normal LOCK_RELEASE_GRACE_MS.
            service.pausedByExternalInterruptionOverride = true
            service.applyStateUpdate(baseSnapshot.copy(isPlaying = false))
            service.runDueDelayedTasks(service.elapsedRealtimeMs + MediaPlaybackService.TRANSIENT_INTERRUPTION_LOCK_GRACE_MS + 1_000L)
            assertTrue(service.isForeground)
            assertEquals(0, service.detachForegroundCount)

            service.pausedByExternalInterruptionOverride = false
            service.applyStateUpdate(baseSnapshot.copy(isPlaying = false))
            service.runDueDelayedTasks(service.elapsedRealtimeMs + MediaPlaybackService.LOCK_RELEASE_GRACE_MS)
            assertEquals(1, service.detachForegroundCount)
            assertFalse(service.isForeground)
        } finally {
            MediaPlaybackService.actionListener = previousActionListener
            MediaPlaybackService.pendingForegroundStart = previousPending
            MediaPlaybackService.resetCloseDismissal()
        }
    }

    @Test
    fun pendingNetworkRecoveryReleasesPowerLocksAt15sWhileRetainingForegroundUpToBoundedCap() {
        val previousActionListener = MediaPlaybackService.actionListener
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.actionListener = { _, _, _ -> }

            lateinit var service: TestMediaPlaybackService
            val fakeWake = FakeWakeLockHandle { service.elapsedRealtimeMs }
            val fakeWifi = FakeWifiLockHandle()
            service = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 10_000L
                useRealLockPolicy = true
                testWakeLockHandle = fakeWake
                testWifiLockHandle = fakeWifi
                sdkIntProvider = { Build.VERSION_CODES.O }
                activeAudioUsagesApi26Override = listOf(AudioAttributes.USAGE_MEDIA)
            }

            val playingSnapshot = MediaPlaybackStateSnapshot(
                title = "Subway Track",
                artist = "Artist",
                album = "Album",
                coverUrl = "",
                isPlaying = true,
                requiresNetwork = true,
                durationMs = 200_000L,
                positionMs = 45_000L,
            )
            service.applyStateUpdate(playingSnapshot)
            assertTrue(service.isForeground)
            assertEquals(1, service.startForegroundCount)

            // Offline pause with pendingNetworkRecovery=true -> locks release at 15s, FGS stays attached.
            service.applyStateUpdate(playingSnapshot.copy(isPlaying = false, pendingNetworkRecovery = true))
            service.runDueDelayedTasks(service.elapsedRealtimeMs + MediaPlaybackService.LOCK_RELEASE_GRACE_MS)
            assertFalse("WakeLock must release at 15s during network recovery pause", fakeWake.isHeld)
            assertFalse("WifiLock must release at 15s during network recovery pause", fakeWifi.isHeld)
            assertTrue("Lightweight FGS must stay attached for pending network recovery", service.isForeground)
            assertEquals(0, service.detachForegroundCount)

            // Resuming within NETWORK_RECOVERY_FOREGROUND_GRACE_MS uses performNotify without startForeground.
            val startFgBefore = service.startForegroundCount
            service.applyStateUpdate(playingSnapshot.copy(isPlaying = true, pendingNetworkRecovery = false))
            assertEquals(startFgBefore, service.startForegroundCount)
            assertTrue(service.isForeground)

            // Reaching NETWORK_RECOVERY_FOREGROUND_GRACE_MS cap detaches FGS.
            service.applyStateUpdate(playingSnapshot.copy(isPlaying = false, pendingNetworkRecovery = true))
            service.runDueDelayedTasks(service.elapsedRealtimeMs + MediaPlaybackService.NETWORK_RECOVERY_FOREGROUND_GRACE_MS)
            assertEquals(1, service.detachForegroundCount)
            assertFalse(service.isForeground)
            assertFalse(service.isNetworkRecoveryForegroundRetentionActive())

            // Explicit user pause cancels network recovery retention and detaches after LOCK_RELEASE_GRACE_MS.
            service.applyStateUpdate(playingSnapshot)
            service.applyStateUpdate(playingSnapshot.copy(isPlaying = false, pendingNetworkRecovery = true))
            service.handleControlAction("pause")
            assertFalse(service.pendingNetworkRecoveryActive)
            service.runDueDelayedTasks(service.elapsedRealtimeMs + MediaPlaybackService.LOCK_RELEASE_GRACE_MS)
            assertEquals(2, service.detachForegroundCount)
            assertFalse(service.isForeground)

            // Track switch while paused cancels stale network recovery retention.
            service.applyStateUpdate(playingSnapshot)
            service.applyStateUpdate(playingSnapshot.copy(isPlaying = false, pendingNetworkRecovery = true))
            service.applyStateUpdate(playingSnapshot.copy(title = "Different Track", isPlaying = false, pendingNetworkRecovery = false))
            service.runDueDelayedTasks(service.elapsedRealtimeMs + MediaPlaybackService.LOCK_RELEASE_GRACE_MS)
            assertEquals(3, service.detachForegroundCount)
            assertFalse(service.isForeground)
        } finally {
            MediaPlaybackService.actionListener = previousActionListener
            MediaPlaybackService.pendingForegroundStart = previousPending
            MediaPlaybackService.resetCloseDismissal()
        }
    }

    @Test
    fun rollbackFailedForegroundPromotionActivatesFallbackPromptClearsPendingRecoveryAndReusesForegroundPlayAction() {
        val previousActionListener = MediaPlaybackService.actionListener
        val previousPending = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false
            val dispatched = mutableListOf<String>()
            MediaPlaybackService.actionListener = { action, _, _ -> dispatched.add(action) }

            val observer = RecordingAudioInterruptionObserver()
            val service = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 15_000L
                audioInterruptionObserver = observer
                pendingNetworkRecoveryActive = true
                startForegroundFailure = IllegalStateException("ForegroundServiceStartNotAllowed")
            }

            // Verify ACTION_PLAY continues to use FOREGROUND_SERVICE delivery mode on API 26+.
            assertEquals(
                NotificationActionDeliveryMode.FOREGROUND_SERVICE,
                MediaPlaybackService.resolveNotificationActionDeliveryMode(
                    MediaPlaybackService.ACTION_PLAY,
                    isForeground = false,
                    sdkIntProvider = { Build.VERSION_CODES.O },
                ),
            )
            // Verify visual key distinguishes fallback prompt state so NotificationManager reposts.
            val normalKey = MediaNotificationVisualKey(
                title = "Song A",
                artist = "Artist A",
                album = "Album A",
                coverUrl = "",
                artworkIdentity = 0,
                isPlaying = false,
                hasDuration = true,
                hasFallbackPrompt = false,
            )
            val fallbackKey = normalKey.copy(hasFallbackPrompt = true)
            assertTrue(MediaPlaybackService.shouldRepostNotification(true, normalKey, fallbackKey))

            // Trigger rollback via failed foreground promotion.
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Song A",
                    artist = "Artist A",
                    album = "Album A",
                    coverUrl = "",
                    isPlaying = true,
                    durationMs = 180_000L,
                    positionMs = 10_000L,
                    pendingNetworkRecovery = true,
                ),
            )

            assertFalse(MediaPlaybackService.MANAGES_NATIVE_AUDIO_FOCUS)
            assertFalse(service.isPlaying)
            assertFalse(service.pendingNetworkRecoveryActive)
            assertTrue("Fallback prompt must activate on FGS rollback", service.foregroundPromotionFallbackPromptActive)
            assertTrue(observer.pauseDrainGraceCount >= 1)
            assertEquals(listOf("pause"), dispatched)

            // Frontend echo of paused state for the same track must preserve the fallback prompt.
            service.startForegroundFailure = null
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Song A",
                    artist = "Artist A",
                    album = "Album A",
                    coverUrl = "",
                    isPlaying = false,
                    durationMs = 180_000L,
                    positionMs = 10_000L,
                ),
            )
            assertTrue("Same-track paused echo must preserve fallback prompt", service.foregroundPromotionFallbackPromptActive)

            // Resuming playback clears the fallback prompt.
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Song A",
                    artist = "Artist A",
                    album = "Album A",
                    coverUrl = "",
                    isPlaying = true,
                    durationMs = 180_000L,
                    positionMs = 10_000L,
                ),
            )
            assertFalse("Active playback must clear fallback prompt", service.foregroundPromotionFallbackPromptActive)
        } finally {
            MediaPlaybackService.actionListener = previousActionListener
            MediaPlaybackService.pendingForegroundStart = previousPending
            MediaPlaybackService.resetCloseDismissal()
        }
    }

    @Test
    fun expectedAppMediaStreamCountGatesDualDeckQuotaAndDecouplesTransitionGraceWithoutNativeFocus() {
        val previousActionListener = MediaPlaybackService.actionListener
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.actionListener = { _, _, _ -> }

            assertFalse(MediaPlaybackService.MANAGES_NATIVE_AUDIO_FOCUS)
            val fieldNames = MediaPlaybackService::class.java.declaredFields.map { it.name }.toSet()
            assertFalse(fieldNames.contains("audioFocusRequest"))
            assertFalse(fieldNames.contains("audioFocusListener"))

            val service = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 10_000L
            }

            // 1. Single-track playback and single-track auto-advance keep quota at 1.
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Single A",
                    artist = "Artist",
                    album = "Album",
                    coverUrl = "",
                    isPlaying = true,
                    durationMs = 180_000L,
                    positionMs = 1_000L,
                    mediaId = "single-a",
                    activeMediaStreamCount = 1,
                ),
            )
            assertEquals(1, service.expectedAppMediaStreamCount())

            service.elapsedRealtimeMs = 11_000L
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Single B",
                    artist = "Artist",
                    album = "Album",
                    coverUrl = "",
                    isPlaying = true,
                    durationMs = 180_000L,
                    positionMs = 0L,
                    mediaId = "single-b",
                    activeMediaStreamCount = 1,
                ),
            )
            assertEquals(
                "Single-track switch must not blindly inflate quota to 2",
                1,
                service.expectedAppMediaStreamCount(),
            )

            // 2. Notification ongoing transition grace (next) must NOT inflate single-track stream quota.
            service.elapsedRealtimeMs = 12_000L
            service.handleControlAction("next")
            assertEquals(
                "transitionGraceUntilMs must remain decoupled from expectedAppMediaStreamCount",
                1,
                service.expectedAppMediaStreamCount(),
            )

            // 3. Automix dual-deck blend (activeMediaStreamCount = 2) raises quota to 2 and carries
            // a 3s grace across the handoff back to 1 stream.
            service.elapsedRealtimeMs = 15_000L
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Blend A",
                    artist = "Artist",
                    album = "Album",
                    coverUrl = "",
                    isPlaying = true,
                    durationMs = 180_000L,
                    positionMs = 170_000L,
                    mediaId = "blend-a",
                    activeMediaStreamCount = 2,
                ),
            )
            assertEquals(2, service.expectedAppMediaStreamCount())

            service.elapsedRealtimeMs = 16_000L
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Blend B",
                    artist = "Artist",
                    album = "Album",
                    coverUrl = "",
                    isPlaying = true,
                    durationMs = 180_000L,
                    positionMs = 0L,
                    mediaId = "blend-b",
                    activeMediaStreamCount = 1,
                ),
            )
            assertEquals(
                "Transitioning from active dual-deck playback should keep quota at 2 during 3s drain window",
                2,
                service.expectedAppMediaStreamCount(),
            )

            // After 3s dual-deck grace expires, quota returns to 1.
            service.elapsedRealtimeMs = 16_000L + MediaPlaybackService.DUAL_DECK_TRANSITION_QUOTA_GRACE_MS
            assertEquals(1, service.expectedAppMediaStreamCount())
        } finally {
            MediaPlaybackService.actionListener = previousActionListener
            MediaPlaybackService.resetCloseDismissal()
        }
    }

    @Test
    fun buildPlaybackStateExtrapolatesPlayingPositionWithoutMutatingAnchorAndRespectsBufferingAndDurationClamp() {
        val service = TestMediaPlaybackService().apply {
            elapsedRealtimeMs = 10_000L
        }
        service.applyStateUpdate(
            MediaPlaybackStateSnapshot(
                title = "Extrapolation Song",
                artist = "Artist",
                album = "Album",
                coverUrl = "",
                isPlaying = true,
                isBuffering = false,
                durationMs = 45_000L,
                positionMs = 30_000L,
                mediaId = "track-extrap",
            ),
        )
        assertEquals(30_000L, service.positionMs)
        assertEquals(10_000L, service.positionUpdatedAtElapsedMs)

        // Playing for 8.5s without a new heartbeat -> extrapolated position advances without mutating anchor.
        service.elapsedRealtimeMs = 18_500L
        val playingState = service.buildPlaybackState()
        assertEquals(PlaybackStateCompat.STATE_PLAYING, playingState.state)
        assertEquals(38_500L, playingState.position)
        assertEquals(18_500L, playingState.lastPositionUpdateTime)
        assertEquals(30_000L, service.positionMs)
        assertEquals(10_000L, service.positionUpdatedAtElapsedMs)

        // Elapsed time past track end -> clamped to durationMs.
        service.elapsedRealtimeMs = 40_000L
        val clampedState = service.buildPlaybackState()
        assertEquals(45_000L, clampedState.position)
        assertEquals(30_000L, service.positionMs)

        // Buffering must not extrapolate position (speed = 0.0f).
        service.isBuffering = true
        service.elapsedRealtimeMs = 18_500L
        val bufferingState = service.buildPlaybackState()
        assertEquals(PlaybackStateCompat.STATE_BUFFERING, bufferingState.state)
        assertEquals(30_000L, bufferingState.position)

        // Paused must not extrapolate position.
        service.isBuffering = false
        service.isPlaying = false
        service.elapsedRealtimeMs = 25_000L
        val pausedState = service.buildPlaybackState()
        assertEquals(PlaybackStateCompat.STATE_PAUSED, pausedState.state)
        assertEquals(30_000L, pausedState.position)
    }

    @Test
    fun asyncArtworkAndQueueSyncPublishExtrapolatedPositionAndPersistLatestRecentCheckpoint() {
        val tempCacheDir = java.nio.file.Files.createTempDirectory("folia-artwork-extrap-test").toFile()
        try {
            val artworkCache = MediaArtworkCache(tempCacheDir)
            val store = RecentPlaybackStore(InMemoryRecentPlaybackStorage(), positionPersistThrottleMs = 0L)
            val coverA = "https://p1.music.126.net/cover-a.jpg"
            val coverB = "https://p1.music.126.net/cover-b.jpg"
            val queue = listOf(
                RecentPlaybackTrack("track-a", "Track A", "Artist A", "Album A", coverA, 180_000L),
                RecentPlaybackTrack("track-b", "Track B", "Artist B", "Album B", coverB, 200_000L),
            )
            val service = TestMediaPlaybackService().apply {
                elapsedRealtimeMs = 10_000L
                testRecentStore = store
                testArtworkCache = artworkCache
                artworkContentUriResolver = { file -> TestUri("content://top.izuna.foliamajor.android.fileprovider/media_artwork/${file.name}") }
                customCallFactory = OkHttpClient.Builder().addInterceptor { throw IOException("No network") }.build()
            }
            fun drainPosted() {
                while (service.postedRunnables.isNotEmpty()) service.postedRunnables.removeAt(0).run()
            }
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Track A", artist = "Artist A", album = "Album A", coverUrl = coverA,
                    isPlaying = true, durationMs = 180_000L, positionMs = 20_000L, mediaId = "track-a",
                    queue = queue, queueProvided = true,
                ),
            )
            drainPosted()
            assertEquals(20_000L, store.load()?.recentTrack?.positionMs)
            val initialStateCount = service.playbackStates.size

            // 7s later, async cover artwork finishes caching: snapshot & republished playback state must reflect 27_000L.
            artworkCache.storeRemoteArtwork(coverA, byteArrayOf(1, 2, 3, 4), "image/jpeg")
            service.elapsedRealtimeMs = 17_000L
            assertEquals(27_000L, service.buildCurrentStateSnapshot(queue).positionMs)
            service.applyFetchedArtwork(coverA, null)
            drainPosted()
            assertTrue(service.playbackStates.size > initialStateCount)
            assertEquals(27_000L, service.playbackStates.last().position)
            assertEquals(17_000L, service.playbackStates.last().lastPositionUpdateTime)
            assertEquals(20_000L, service.positionMs)

            // 2.5s later (9.5s from anchor), queue artwork finishes caching: snapshot & playback state reflect 29_500L.
            val afterCoverACount = service.playbackStates.size
            artworkCache.storeRemoteArtwork(coverB, byteArrayOf(5, 6, 7, 8), "image/jpeg")
            service.elapsedRealtimeMs = 19_500L
            assertEquals(29_500L, service.buildCurrentStateSnapshot(queue).positionMs)
            service.onQueueArtworkCached(coverB)
            drainPosted()
            assertTrue(service.playbackStates.size > afterCoverACount)
            assertEquals(29_500L, service.playbackStates.last().position)
            assertEquals(19_500L, service.playbackStates.last().lastPositionUpdateTime)
            assertEquals(20_000L, service.positionMs)
            assertEquals(10_000L, service.positionUpdatedAtElapsedMs)
        } finally {
            tempCacheDir.deleteRecursively()
        }
    }

    @Test
    fun externalInterruptionPauseRetainsNoisyReceiverReportsNoisyWithoutDoublePauseAndUnregistersOnEnd() {
        val previousActionListener = MediaPlaybackService.actionListener
        val previousInterruptionListener = MediaPlaybackService.audioInterruptionListener
        try {
            MediaPlaybackService.resetCloseDismissal()
            assertFalse(MediaPlaybackService.MANAGES_NATIVE_AUDIO_FOCUS)

            val dispatchedActions = mutableListOf<String>()
            val dispatchedInterruptions = mutableListOf<AudioInterruptionEvent>()
            MediaPlaybackService.actionListener = { action, _, _ -> dispatchedActions.add(action) }
            MediaPlaybackService.audioInterruptionListener = { event -> dispatchedInterruptions.add(event) }

            val service = TestMediaPlaybackService().apply { elapsedRealtimeMs = 10_000L }
            val playingSnap = MediaPlaybackStateSnapshot(
                title = "Song A", artist = "Artist", album = "Album", coverUrl = "",
                isPlaying = true, durationMs = 180_000L, positionMs = 15_000L, mediaId = "song-a",
            )
            service.applyStateUpdate(playingSnap)
            assertTrue(service.noisyReceiverRegisteredInTest)

            // External interruption pauses playback -> noisyReceiver must remain registered.
            service.pausedByExternalInterruptionOverride = true
            service.applyStateUpdate(playingSnap.copy(isPlaying = false, positionMs = 16_000L))
            assertTrue(service.shouldListenForBecomingNoisy())
            assertTrue(service.noisyReceiverRegisteredInTest)

            // ACTION_AUDIO_BECOMING_NOISY during external interruption emits NOISY without dispatching duplicate pause.
            val noisyIntent = object : Intent() {
                override fun getAction(): String = android.media.AudioManager.ACTION_AUDIO_BECOMING_NOISY
            }
            service.noisyReceiver.onReceive(null, noisyIntent)
            assertEquals(1, dispatchedInterruptions.size)
            assertEquals(AudioInterruptionPhase.NOISY, dispatchedInterruptions[0].phase)
            assertEquals(AudioInterruptionKind.BECOMING_NOISY, dispatchedInterruptions[0].kind)
            assertTrue(dispatchedInterruptions[0].active)
            assertTrue(dispatchedActions.isEmpty())

            // External interruption ends while still paused -> noisyReceiver is unregistered.
            service.pausedByExternalInterruptionOverride = false
            service.onAudioInterruptionObserved(
                AudioInterruptionEvent(10L, false, AudioInterruptionPhase.ENDED, AudioInterruptionKind.CALL, timestampMs = 12_000L),
            )
            assertFalse(service.shouldListenForBecomingNoisy())
            assertFalse(service.noisyReceiverRegisteredInTest)

            // Race condition: pause arrives before BEGAN -> onAudioInterruptionObserved(BEGAN) re-registers noisyReceiver.
            service.pausedByExternalInterruptionOverride = true
            service.onAudioInterruptionObserved(
                AudioInterruptionEvent(11L, true, AudioInterruptionPhase.BEGAN, AudioInterruptionKind.CALL, timestampMs = 13_000L),
            )
            assertTrue(service.noisyReceiverRegisteredInTest)

            // Explicit user pause always unregisters noisyReceiver even if external interruption is active.
            service.handleControlAction("pause")
            assertFalse(service.shouldListenForBecomingNoisy())
            assertFalse(service.noisyReceiverRegisteredInTest)
        } finally {
            MediaPlaybackService.actionListener = previousActionListener
            MediaPlaybackService.audioInterruptionListener = previousInterruptionListener
            MediaPlaybackService.resetCloseDismissal()
        }
    }

    @Test
    fun bufferingNotificationRepostsOnPlayTransitionAndDispatchesToggleAsPause() {
        val previousActionListener = MediaPlaybackService.actionListener
        try {
            MediaPlaybackService.resetCloseDismissal()
            assertFalse(MediaPlaybackService.MANAGES_NATIVE_AUDIO_FOCUS)

            val dispatchedActions = mutableListOf<String>()
            MediaPlaybackService.actionListener = { action, _, _ -> dispatchedActions.add(action) }

            val service = TestMediaPlaybackService().apply { elapsedRealtimeMs = 10_000L }
            val bufferingSnap = MediaPlaybackStateSnapshot(
                title = "Song A",
                artist = "Artist A",
                album = "Album A",
                coverUrl = "",
                isPlaying = false,
                isBuffering = true,
                durationMs = 180_000L,
                positionMs = 0L,
                mediaId = "song-a",
            )
            service.applyStateUpdate(bufferingSnap)
            assertEquals(1, service.startForegroundCount)
            assertEquals(0, service.notifyCount)
            assertTrue(service.isPlaybackActive)
            assertEquals(
                MediaPlaybackService.ACTION_PAUSE,
                service.buildNotificationLayoutSpec().actions[1].intentAction,
            )
            assertEquals(
                android.R.drawable.ic_media_play,
                MediaPlaybackService.resolveNotificationSmallIcon(service.isPlaybackActive),
            )

            // Steady-state buffering progress heartbeat must be deduplicated.
            service.elapsedRealtimeMs = 11_000L
            service.applyStateUpdate(bufferingSnap.copy(positionMs = 1_000L))
            assertEquals(0, service.notifyCount)

            // Transition from buffering to playing on the same track must repost notification once.
            service.elapsedRealtimeMs = 12_000L
            service.applyStateUpdate(bufferingSnap.copy(isPlaying = true, isBuffering = false, positionMs = 2_000L))
            assertEquals(1, service.notifyCount)

            // Steady-state playing progress heartbeat remains deduplicated.
            service.elapsedRealtimeMs = 13_000L
            service.applyStateUpdate(bufferingSnap.copy(isPlaying = true, isBuffering = false, positionMs = 3_000L))
            assertEquals(1, service.notifyCount)

            // Toggle while buffering must dispatch "pause" instead of "play".
            service.elapsedRealtimeMs = 14_000L
            service.applyStateUpdate(bufferingSnap.copy(positionMs = 3_000L))
            service.handleControlAction("toggle")
            assertEquals(listOf("pause"), dispatchedActions)

            // Pure paused state uses ACTION_PLAY, ic_media_pause small icon, and toggle -> "play".
            service.elapsedRealtimeMs = 25_000L
            service.applyStateUpdate(bufferingSnap.copy(isPlaying = false, isBuffering = false, positionMs = 3_000L))
            assertFalse(service.isPlaybackActive)
            assertEquals(
                MediaPlaybackService.ACTION_PLAY,
                service.buildNotificationLayoutSpec().actions[1].intentAction,
            )
            assertEquals(
                android.R.drawable.ic_media_pause,
                MediaPlaybackService.resolveNotificationSmallIcon(service.isPlaybackActive),
            )
            service.handleControlAction("toggle")
            assertEquals(listOf("pause", "play"), dispatchedActions)
        } finally {
            MediaPlaybackService.actionListener = previousActionListener
            MediaPlaybackService.resetCloseDismissal()
        }
    }
}
