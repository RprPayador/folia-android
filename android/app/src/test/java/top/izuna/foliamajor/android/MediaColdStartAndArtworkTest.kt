package top.izuna.foliamajor.android

import android.app.Notification
import android.app.PendingIntent
import android.content.Intent
import android.net.TestUri
import android.net.Uri
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.core.app.NotificationCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.media.MediaArtworkCache
import top.izuna.foliamajor.android.media.MediaBrowserAccessPolicy
import top.izuna.foliamajor.android.media.MediaPlaybackService
import top.izuna.foliamajor.android.media.MediaPlaybackStateSnapshot
import top.izuna.foliamajor.android.media.PendingResumeCommand
import top.izuna.foliamajor.android.media.RecentPlaybackStorage
import top.izuna.foliamajor.android.media.RecentPlaybackStore
import top.izuna.foliamajor.android.media.RecentPlaybackTrack
import java.io.File
import java.nio.file.Files
import java.util.Base64

class MediaColdStartAndArtworkTest {

    private class InMemoryRecentStorage : RecentPlaybackStorage {
        private var raw: String? = null
        override fun read(): String? = raw
        override fun write(rawJson: String) {
            raw = rawJson
        }
        override fun clear() {
            raw = null
        }
    }

    private class HarnessMediaPlaybackService : MediaPlaybackService() {
        var elapsedRealtimeMs: Long = 10_000L
        var testRecentStore: RecentPlaybackStore? = null
        var testArtworkCache: MediaArtworkCache? = null
        var artworkContentUriResolver: ((File) -> Uri?)? = null
        var launchHostResult: Boolean = true
        val launchedMediaIds = mutableListOf<String?>()
        val balNotifications = mutableListOf<PendingResumeCommand>()
        val playbackStates = mutableListOf<PlaybackStateCompat>()
        val grantedUris = mutableListOf<Pair<String, Uri>>()
        val publishedQueues = mutableListOf<List<MediaSessionCompat.QueueItem>>()
        val publishedQueueTitles = mutableListOf<String>()
        var stopSelfCount: Int = 0
        var notifyCount: Int = 0
        var startForegroundCount: Int = 0
        var detachForegroundCount: Int = 0
        val sessionActiveStates = mutableListOf<Boolean>()
        var startForegroundFailure: Exception? = null
        var notifyFailure: Exception? = null

        override fun isOnMainThread(): Boolean = true
        override fun currentElapsedRealtimeMs(): Long = elapsedRealtimeMs
        override fun postToMain(runnable: Runnable) = runnable.run()
        override fun postDelayedOnMain(runnable: Runnable, delayMs: Long) {}
        override fun removeMainCallback(runnable: Runnable) {}
        override fun clearMainCallbacks() {}
        override fun registerNoisyReceiver() {}
        override fun unregisterNoisyReceiver() {}
        override fun acquireLocks() {}
        override fun releaseLocks() {}
        override fun onCancelArtworkRequests(scopeTag: Any) {}
        override fun recentPlaybackStore(): RecentPlaybackStore? = testRecentStore
        override fun mediaArtworkCache(): MediaArtworkCache? = testArtworkCache
        override fun resolveArtworkContentUri(file: File): Uri? = artworkContentUriResolver?.invoke(file)
        override fun grantArtworkUriReadPermission(clientPackageName: String, uri: Uri) {
            grantedUris.add(clientPackageName to uri)
        }
        override fun performLaunchHostForResume(mediaId: String?): Boolean {
            launchedMediaIds.add(mediaId)
            return launchHostResult
        }
        override fun createBalResumePendingIntent(mediaId: String?): PendingIntent? = null
        override fun buildBalResumeFallbackNotification(
            pending: PendingResumeCommand,
            resumePendingIntent: PendingIntent?,
        ): Notification {
            balNotifications.add(pending)
            return Notification()
        }
        override fun performBuildNotification(): Notification = Notification()
        override fun performStartForeground(notification: Notification) {
            startForegroundCount++
            startForegroundFailure?.let { throw it }
        }
        override fun performStopForeground() {}
        override fun performDetachForeground() {
            detachForegroundCount++
        }
        override fun performNotify(notification: Notification) {
            notifyCount++
            notifyFailure?.let { throw it }
        }
        override fun performCancelNotification() {}
        override fun performStopSelf() {
            stopSelfCount++
        }
        override fun performSetMetadata(metadata: MediaMetadataCompat) {}
        override fun performSetPlaybackState(state: PlaybackStateCompat) {
            playbackStates.add(state)
        }
        override fun performSetMediaSessionActive(active: Boolean) {
            sessionActiveStates.add(active)
        }
        override fun performSetQueue(queue: List<MediaSessionCompat.QueueItem>) {
            publishedQueues.add(queue)
        }
        override fun performSetQueueTitle(title: CharSequence) {
            publishedQueueTitles.add(title.toString())
        }
    }

    @Test
    fun foliaPluginBuffersMediaActionUntilFrontendBridgeReadyAndConsumesOnce() {
        val previousPending = MediaPlaybackService.pendingResumeCommand
        val previousReady = MediaPlaybackService.frontendBridgeReady
        try {
            MediaPlaybackService.pendingResumeCommand = null
            MediaPlaybackService.frontendBridgeReady = false

            val plugin = FoliaAndroidPlugin()
            // Before readiness, dispatchMediaAction buffers instead of dropping
            plugin.dispatchMediaAction("playFromMediaId", null, "netease:4242")
            assertFalse(MediaPlaybackService.frontendBridgeReady)

            // Calling markMediaBridgeReadyAndConsumePending returns the buffered payload once
            val firstConsume = plugin.markMediaBridgeReadyAndConsumePending()
            assertTrue(MediaPlaybackService.frontendBridgeReady)
            assertNotNull(firstConsume)
            assertEquals("playFromMediaId", firstConsume?.getString("action"))
            assertEquals("netease:4242", firstConsume?.getString("mediaId"))

            // Second readiness notification does not replay the consumed action
            val secondConsume = plugin.markMediaBridgeReadyAndConsumePending()
            assertNull(secondConsume)
        } finally {
            MediaPlaybackService.pendingResumeCommand = previousPending
            MediaPlaybackService.frontendBridgeReady = previousReady
        }
    }

    @Test
    fun incomingIntentParserAndCoordinatorPropagateColdStartMediaResume() {
        val parsed = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = "android.intent.action.MAIN",
                coldStartResumeMediaId = "netease:9001",
                hasColdStartResumeExtra = true,
            ),
        )
        assertEquals(ParsedIncomingIntent.ColdStartMediaResume("netease:9001"), parsed)

        // History-relaunch intent must be ignored
        val fromHistory = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = "android.intent.action.MAIN",
                flags = IncomingShareIntentResolver.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY,
                coldStartResumeMediaId = "netease:9001",
                hasColdStartResumeExtra = true,
            ),
        )
        assertEquals(ParsedIncomingIntent.Ignored, fromHistory)

        // Coordinator stages cold-start mediaId before plugin attaches, then exposes it on consume
        val delivered = mutableListOf<String?>()
        var clearedCount = 0
        val coordinator = MainActivityPendingHandoffCoordinator(MainActivityIntentState())
        coordinator.handleIncomingIntent(
            input = IncomingIntentInput(
                action = "android.intent.action.MAIN",
                coldStartResumeMediaId = "bandcamp:77",
                hasColdStartResumeExtra = true,
            ),
            isPluginReady = false,
            isWebViewLoaded = false,
            nextSeq = { 1L },
            onClearConsumedIntent = { clearedCount++ },
            onDeliverOAuthImmediately = {},
            onDeliverVerificationImmediately = {},
            onDeliverExternalIntentImmediately = {},
            onDeliverColdStartMediaResumeImmediately = { delivered.add(it) },
        )
        assertEquals(1, clearedCount)
        assertTrue(delivered.isEmpty())
        assertTrue(coordinator.hasPendingColdStartMediaResume())

        assertEquals(true to "bandcamp:77", coordinator.consumePendingColdStartMediaResume())
        assertFalse(coordinator.hasPendingColdStartMediaResume())
    }

    @Test
    fun balBlockedColdStartResumePostsFallbackNotificationAndErrorPlaybackStateWithoutStopping() {
        val previousListener = MediaPlaybackService.actionListener
        val previousActive = MediaPlaybackService.activeInstance
        val previousPending = MediaPlaybackService.pendingResumeCommand
        val previousReady = MediaPlaybackService.frontendBridgeReady
        try {
            MediaPlaybackService.actionListener = null
            MediaPlaybackService.pendingResumeCommand = null
            MediaPlaybackService.frontendBridgeReady = false

            val store = RecentPlaybackStore(InMemoryRecentStorage())
            store.recordState(
                MediaPlaybackStateSnapshot(
                    title = "Nocturne",
                    artist = "Chopin",
                    album = "Op. 9",
                    coverUrl = "",
                    isPlaying = false,
                    durationMs = 240_000L,
                    positionMs = 10_000L,
                    mediaId = "local:nocturne",
                ),
            )

            val service = HarnessMediaPlaybackService().apply {
                testRecentStore = store
                launchHostResult = false
            }
            MediaPlaybackService.activeInstance = service

            service.createMediaSessionCallback().onPlayFromMediaId("local:nocturne", null)

            assertEquals(listOf("local:nocturne"), service.launchedMediaIds)
            assertEquals(0, service.stopSelfCount)
            assertEquals(1, service.balNotifications.size)
            assertEquals("playFromMediaId", service.balNotifications.first().action)
            assertEquals("local:nocturne", service.balNotifications.first().mediaId)
            assertTrue(service.notifyCount >= 1)

            val state = service.playbackStates.lastOrNull()
            assertNotNull(state)
            assertEquals(PlaybackStateCompat.STATE_ERROR, state?.state)
            assertEquals(PlaybackStateCompat.ERROR_CODE_ACTION_ABORTED, state?.errorCode)
            assertTrue(((state?.actions ?: 0L) and PlaybackStateCompat.ACTION_PLAY) != 0L)
            assertTrue(((state?.actions ?: 0L) and PlaybackStateCompat.ACTION_PLAY_FROM_MEDIA_ID) != 0L)
        } finally {
            MediaPlaybackService.actionListener = previousListener
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.pendingResumeCommand = previousPending
            MediaPlaybackService.frontendBridgeReady = previousReady
        }
    }

    @Test
    fun artworkCachePersistsInlineCoversEnforcesBoundsAndLruEviction() {
        val tempRoot = Files.createTempDirectory("folia-artwork-cache-test").toFile()
        try {
            val cache = MediaArtworkCache(
                rootCacheDir = tempRoot,
                maxTotalBytes = 128L,
                maxEntries = 2,
            )
            val jpegPayload1 = Base64.getEncoder().encodeToString(ByteArray(32) { 1 })
            val jpegPayload2 = Base64.getEncoder().encodeToString(ByteArray(32) { 2 })
            val jpegPayload3 = Base64.getEncoder().encodeToString(ByteArray(32) { 3 })

            val key1 = cache.storeInlineDataUrl("data:image/jpeg;base64,$jpegPayload1")
            assertNotNull(key1)
            assertTrue(MediaArtworkCache.isValidCacheKey(key1))
            val file1 = cache.resolveCachedFile(key1)
            assertNotNull(file1)
            assertTrue(file1!!.exists())
            assertEquals(cache.artworkDir.canonicalPath, file1.parentFile?.canonicalPath)
            file1.setLastModified(1_000L)

            val key2 = cache.storeInlineDataUrl("data:image/jpeg;base64,$jpegPayload2")
            assertNotNull(key2)
            cache.resolveCachedFile(key2)?.setLastModified(2_000L)

            // Storing a 3rd entry exceeds maxEntries=2 and evicts the oldest (key1)
            val key3 = cache.storeInlineDataUrl("data:image/jpeg;base64,$jpegPayload3")
            assertNotNull(key3)
            assertNull(cache.resolveCachedFile(key1))
            assertNotNull(cache.resolveCachedFile(key2))
            assertNotNull(cache.resolveCachedFile(key3))

            // Rejects path traversal and disallowed hosts
            assertFalse(MediaArtworkCache.isValidCacheKey("artwork-cache://../secret.jpg"))
            assertNull(cache.resolveCachedFile("artwork-cache://../secret.jpg"))
            assertNull(cache.storeRemoteArtwork("https://evil.example.com/a.jpg", ByteArray(16) { 9 }))

            // RecentPlaybackStore persists inline cover as stable artwork-cache:// key
            val store = RecentPlaybackStore(
                storage = InMemoryRecentStorage(),
                inlineCoverPersister = { dataUrl -> cache.storeInlineDataUrl(dataUrl) },
            )
            store.recordState(
                MediaPlaybackStateSnapshot(
                    title = "Inline Cover Song",
                    artist = "Local Artist",
                    album = "Album",
                    coverUrl = "data:image/jpeg;base64,$jpegPayload2",
                    isPlaying = true,
                    durationMs = 120_000L,
                    positionMs = 5_000L,
                    mediaId = "local:inline-1",
                ),
            )
            val persisted = store.load()
            assertEquals(key2, persisted?.recentTrack?.coverUrl)
        } finally {
            tempRoot.deleteRecursively()
        }
    }

    @Test
    fun browseChildrenEmitAuthorizedContentUriAndNeverRawHttpsAndFilePathsDeclaresMediaArtwork() {
        val filePathsXml = listOf(
            File("src/main/res/xml/file_paths.xml"),
            File("app/src/main/res/xml/file_paths.xml"),
            File("android/app/src/main/res/xml/file_paths.xml"),
        ).firstOrNull { it.exists() }
        assertNotNull(filePathsXml)
        val xmlContent = filePathsXml!!.readText()
        assertTrue(xmlContent.contains("name=\"media_artwork\""))
        assertTrue(xmlContent.contains("path=\"media_artwork/\""))

        val tempRoot = Files.createTempDirectory("folia-browse-uri-test").toFile()
        try {
            val cache = MediaArtworkCache(tempRoot)
            val remoteUrl = "https://p1.music.126.net/cover-123.jpg"
            val cachedFile = cache.storeRemoteArtwork(remoteUrl, ByteArray(24) { 7 }, "image/jpeg")
            assertNotNull(cachedFile)

            val store = RecentPlaybackStore(InMemoryRecentStorage())
            store.recordState(
                MediaPlaybackStateSnapshot(
                    title = "Cached Remote Cover",
                    artist = "Artist",
                    album = "Album",
                    coverUrl = remoteUrl,
                    isPlaying = false,
                    durationMs = 180_000L,
                    positionMs = 0L,
                    mediaId = "netease:123",
                ),
            )

            val expectedContentUri = TestUri("content://top.izuna.foliamajor.android.fileprovider/media_artwork/${cachedFile!!.name}")
            val service = HarnessMediaPlaybackService().apply {
                testRecentStore = store
                testArtworkCache = cache
                artworkContentUriResolver = { file ->
                    if (file.canonicalPath == cachedFile.canonicalPath) expectedContentUri else null
                }
            }

            // Without caller package, no URI permission is granted and raw https:// is never emitted
            val specsNoGrant = service.buildBrowseChildrenSpecs(
                MediaBrowserAccessPolicy.MEDIA_NODE_RECENT,
                clientPackageName = null,
            )
            assertEquals(1, specsNoGrant.size)
            assertEquals(expectedContentUri.toString(), specsNoGrant.first().iconUri)
            assertFalse(specsNoGrant.first().iconUri.startsWith("https://"))
            assertTrue(service.grantedUris.isEmpty())

            // Unauthorized caller must NOT receive grantUriPermission
            service.buildBrowseChildren(
                MediaBrowserAccessPolicy.MEDIA_NODE_RECENT,
                clientPackageName = "com.evil.untrusted",
            )
            assertTrue(service.grantedUris.isEmpty())

            // Authorized caller receives grantUriPermission for content:// URI
            val childrenWithGrant = service.buildBrowseChildren(
                MediaBrowserAccessPolicy.MEDIA_NODE_RECENT,
                clientPackageName = "com.google.android.projection.gearhead",
            )
            assertEquals(1, childrenWithGrant.size)
            assertEquals(
                listOf("com.google.android.projection.gearhead" to expectedContentUri.toString()),
                service.grantedUris.map { (pkg, uri) -> pkg to uri.toString() },
            )
        } finally {
            tempRoot.deleteRecursively()
        }
    }

    @Test
    fun mediaSessionQueueSyncsWithStateAndSkipToQueueItemDispatchesTargetMediaId() {
        val previousListener = MediaPlaybackService.actionListener
        val previousActive = MediaPlaybackService.activeInstance
        try {
            assertFalse(MediaPlaybackService.MANAGES_NATIVE_AUDIO_FOCUS)

            val store = RecentPlaybackStore(InMemoryRecentStorage())
            val service = HarnessMediaPlaybackService().apply {
                testRecentStore = store
            }
            MediaPlaybackService.activeInstance = service

            val queue = listOf(
                RecentPlaybackTrack("netease:1", "Track One", "Artist A", "Album 1", "", 180_000L, 0L, true),
                RecentPlaybackTrack("netease:2", "Track Two", "Artist B", "Album 2", "", 200_000L, 0L, true),
                RecentPlaybackTrack("local:3", "Track Three", "Artist C", "Album 3", "", 210_000L, 0L, false),
            )
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Track One",
                    artist = "Artist A",
                    album = "Album 1",
                    coverUrl = "",
                    isPlaying = true,
                    durationMs = 180_000L,
                    positionMs = 12_000L,
                    mediaId = "netease:1",
                    queue = queue,
                ),
            )

            assertTrue(service.publishedQueues.isNotEmpty())
            val latestQueue = service.publishedQueues.last()
            assertEquals(3, latestQueue.size)
            assertTrue(service.publishedQueueTitles.isNotEmpty())
            assertEquals(listOf("netease:1", "netease:2", "local:3"), store.load()?.queue?.map { it.mediaId })

            val dispatched = mutableListOf<Pair<String, String?>>()
            MediaPlaybackService.actionListener = { action, _, mediaId -> dispatched.add(action to mediaId) }

            val targetQueueId = latestQueue[1].queueId
            service.createMediaSessionCallback().onSkipToQueueItem(targetQueueId)
            assertEquals(listOf("playFromMediaId" to "netease:2"), dispatched)

            // Verify JS queue array parser in FoliaAndroidPlugin
            val plugin = FoliaAndroidPlugin()
            val jsQueue = JSArray().apply {
                put(
                    JSObject().apply {
                        put("mediaId", "netease:99")
                        put("title", "Parsed Song")
                        put("artist", "Parsed Artist")
                        put("album", "Parsed Album")
                        put("durationMs", 123_000L)
                        put("requiresNetwork", true)
                    },
                )
            }
            val parsedQueue = plugin.parseMediaQueueItems(jsQueue)
            assertEquals(1, parsedQueue.size)
            assertEquals("netease:99", parsedQueue.first().mediaId)
            assertEquals("Parsed Song", parsedQueue.first().title)
        } finally {
            MediaPlaybackService.actionListener = previousListener
            MediaPlaybackService.activeInstance = previousActive
        }
    }

    @Test
    fun buildColdStartResumeIntentSpecNormalizesFlagsAndMediaId() {
        val service = HarnessMediaPlaybackService()
        val expectedFlags = Intent.FLAG_ACTIVITY_NEW_TASK or
            Intent.FLAG_ACTIVITY_SINGLE_TOP or
            Intent.FLAG_ACTIVITY_CLEAR_TOP

        val trimmedSpec = service.buildColdStartResumeIntentSpec("  netease:12345 \t\n ")
        assertEquals(expectedFlags, trimmedSpec.flags)
        assertEquals(MediaPlaybackService.EXTRA_COLD_START_RESUME_MEDIA_ID, trimmedSpec.mediaIdExtraKey)
        assertEquals("netease:12345", trimmedSpec.mediaIdExtraValue)

        val nullSpec = service.buildColdStartResumeIntentSpec(null)
        assertEquals(expectedFlags, nullSpec.flags)
        assertEquals("", nullSpec.mediaIdExtraValue)

        val blankSpec = service.buildColdStartResumeIntentSpec("   ")
        assertEquals(expectedFlags, blankSpec.flags)
        assertEquals("", blankSpec.mediaIdExtraValue)
    }

    @Test
    fun buildBalResumeFallbackNotificationSpecResolvesTitleFallbacksAttributesAndPendingIntentActions() {
        val store = RecentPlaybackStore(InMemoryRecentStorage())
        store.recordState(
            MediaPlaybackStateSnapshot(
                title = "Recent Track Title",
                artist = "Recent Artist",
                album = "Recent Album",
                coverUrl = "",
                isPlaying = false,
                durationMs = 200_000L,
                positionMs = 5_000L,
                mediaId = "local:recent",
                queue = listOf(
                    RecentPlaybackTrack("netease:q1", "Queued Song One", "Artist 1", "Album 1", "", 180_000L, 0L, true),
                    RecentPlaybackTrack("netease:q2", "Queued Song Two", "Artist 2", "Album 2", "", 190_000L, 0L, true),
                ),
            ),
        )
        val currentTitleField = MediaPlaybackService::class.java.getDeclaredField("currentTitle").apply {
            isAccessible = true
        }
        val service = HarnessMediaPlaybackService().apply {
            testRecentStore = store
            currentTitleField.set(this, "Live Current Title")
        }

        // 1) Queue match + resumePendingIntent present -> queue title & play action attached.
        val queueSpec = service.buildBalResumeFallbackNotificationSpec(
            pending = PendingResumeCommand("playFromMediaId", "netease:q2", 1_000L),
            hasResumePendingIntent = true,
        )
        assertEquals(MediaPlaybackService.CHANNEL_ID, queueSpec.channelId)
        assertEquals(android.R.drawable.ic_media_play, queueSpec.smallIconRes)
        assertEquals("Queued Song Two", queueSpec.title)
        assertEquals("Tap to open Folia and resume playback", queueSpec.prompt)
        assertEquals("Play", queueSpec.playActionLabel)
        assertTrue(queueSpec.autoCancel)
        assertFalse(queueSpec.ongoing)
        assertTrue(queueSpec.onlyAlertOnce)
        assertEquals(NotificationCompat.VISIBILITY_PUBLIC, queueSpec.visibility)
        assertEquals(NotificationCompat.CATEGORY_TRANSPORT, queueSpec.category)
        assertTrue(queueSpec.hasContentIntent)
        assertTrue(queueSpec.hasPlayAction)
        assertEquals(android.R.drawable.ic_media_play, queueSpec.playActionIconRes)

        // 2) Recent track match when mediaId is not in queue (or blank) + resumePendingIntent null -> no action attached.
        val recentSpec = service.buildBalResumeFallbackNotificationSpec(
            pending = PendingResumeCommand("playFromMediaId", "local:recent", 1_000L),
            hasResumePendingIntent = false,
        )
        assertEquals("Recent Track Title", recentSpec.title)
        assertFalse(recentSpec.hasContentIntent)
        assertFalse(recentSpec.hasPlayAction)
        assertNull(recentSpec.playActionIconRes)

        val blankMediaIdSpec = service.buildBalResumeFallbackNotificationSpec(
            pending = PendingResumeCommand("play", null, 1_000L),
            hasResumePendingIntent = true,
        )
        assertEquals("Recent Track Title", blankMediaIdSpec.title)

        // 3) No store snapshot -> falls back to currentTitle.
        service.testRecentStore = null
        val currentTitleSpec = service.buildBalResumeFallbackNotificationSpec(
            pending = PendingResumeCommand("play", "missing:1", 1_000L),
            hasResumePendingIntent = true,
        )
        assertEquals("Live Current Title", currentTitleSpec.title)

        // 4) Blank currentTitle & no store snapshot -> falls back to "Folia".
        currentTitleField.set(service, "   ")
        val defaultTitleSpec = service.buildBalResumeFallbackNotificationSpec(
            pending = PendingResumeCommand("play", null, 1_000L),
            hasResumePendingIntent = false,
        )
        assertEquals("Folia", defaultTitleSpec.title)
    }

    @Test
    fun enterBalResumeFallbackHandlesForegroundPendingDetachExceptionsAndNotAliveGuard() {
        val previousPendingForeground = MediaPlaybackService.pendingForegroundStart
        try {
            val pending = PendingResumeCommand("playFromMediaId", "local:bal-1", 2_000L)

            // 1) isAliveForUpdates() == false -> returns early without side effects.
            MediaPlaybackService.pendingForegroundStart = true
            val stoppingService = HarnessMediaPlaybackService().apply {
                isStopping = true
            }
            stoppingService.enterBalResumeFallback(pending)
            assertFalse(stoppingService.balResumeFallbackActive)
            assertEquals(0, stoppingService.startForegroundCount)
            assertEquals(0, stoppingService.detachForegroundCount)
            assertEquals(0, stoppingService.notifyCount)
            assertTrue(stoppingService.sessionActiveStates.isEmpty())
            assertTrue(stoppingService.playbackStates.isEmpty())

            // 2) pendingForegroundStart && !isForeground -> startForeground then detachForeground.
            MediaPlaybackService.pendingForegroundStart = true
            val pendingFgService = HarnessMediaPlaybackService().apply {
                isForeground = false
            }
            pendingFgService.enterBalResumeFallback(pending)
            assertTrue(pendingFgService.balResumeFallbackActive)
            assertFalse(MediaPlaybackService.pendingForegroundStart)
            assertFalse(pendingFgService.isForeground)
            assertEquals(1, pendingFgService.startForegroundCount)
            assertEquals(1, pendingFgService.detachForegroundCount)
            assertEquals(1, pendingFgService.notifyCount)
            assertEquals(listOf(true), pendingFgService.sessionActiveStates)
            assertEquals(PlaybackStateCompat.STATE_ERROR, pendingFgService.playbackStates.last().state)

            // 3) pendingForegroundStart && !isForeground with startForeground throwing -> catches, resets flag, skips detach, still notifies & publishes error state.
            MediaPlaybackService.pendingForegroundStart = true
            val failingFgService = HarnessMediaPlaybackService().apply {
                isForeground = false
                startForegroundFailure = IllegalStateException("Foreground start blocked")
            }
            failingFgService.enterBalResumeFallback(pending)
            assertTrue(failingFgService.balResumeFallbackActive)
            assertFalse(MediaPlaybackService.pendingForegroundStart)
            assertFalse(failingFgService.isForeground)
            assertEquals(1, failingFgService.startForegroundCount)
            assertEquals(0, failingFgService.detachForegroundCount)
            assertEquals(1, failingFgService.notifyCount)
            assertEquals(listOf(true), failingFgService.sessionActiveStates)
            assertEquals(PlaybackStateCompat.STATE_ERROR, failingFgService.playbackStates.last().state)

            // 4) isForeground == true (with pendingForegroundStart == false) -> detaches directly without startForeground.
            MediaPlaybackService.pendingForegroundStart = false
            val activeFgService = HarnessMediaPlaybackService().apply {
                isForeground = true
            }
            activeFgService.enterBalResumeFallback(pending)
            assertTrue(activeFgService.balResumeFallbackActive)
            assertFalse(activeFgService.isForeground)
            assertEquals(0, activeFgService.startForegroundCount)
            assertEquals(1, activeFgService.detachForegroundCount)
            assertEquals(1, activeFgService.notifyCount)
            assertEquals(listOf(true), activeFgService.sessionActiveStates)
            assertEquals(PlaybackStateCompat.STATE_ERROR, activeFgService.playbackStates.last().state)

            // 5) performNotify throwing -> caught gracefully and session activation + error PlaybackState still complete.
            MediaPlaybackService.pendingForegroundStart = false
            val failingNotifyService = HarnessMediaPlaybackService().apply {
                isForeground = false
                notifyFailure = SecurityException("Notifications blocked")
            }
            failingNotifyService.enterBalResumeFallback(pending)
            assertTrue(failingNotifyService.balResumeFallbackActive)
            assertEquals(1, failingNotifyService.notifyCount)
            assertEquals(listOf(true), failingNotifyService.sessionActiveStates)
            assertEquals(PlaybackStateCompat.STATE_ERROR, failingNotifyService.playbackStates.last().state)
        } finally {
            MediaPlaybackService.pendingForegroundStart = previousPendingForeground
        }
    }
}
