package top.izuna.foliamajor.android

import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.net.TestUri
import android.net.Uri
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.core.app.NotificationCompat
import androidx.media.TestMediaBrowserResult
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.local.AndroidLocalCoverStore
import top.izuna.foliamajor.android.local.LocalCoverThumbnailResult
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
import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException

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
        var testLocalCoverStore: AndroidLocalCoverStore? = null
        var decodeSampledArtworkFileOverride: ((File) -> android.graphics.Bitmap?)? = null
        var inlineDecodeTaskSubmitter: ((Runnable) -> Future<*>?)? = null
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
        var browseTaskSubmitter: ((Runnable) -> Future<*>?)? = null
        var currentBrowserPackageNameOverride: String? = null
        val platformSignatureChecks = mutableListOf<String>()
        var platformSignatureResolver: ((String) -> Boolean)? = null
        var artworkCallFactoryOverride: okhttp3.Call.Factory? = null

        override fun artworkCallFactory(): okhttp3.Call.Factory =
            artworkCallFactoryOverride ?: super.artworkCallFactory()

        override fun isOnMainThread(): Boolean = true
        override fun currentElapsedRealtimeMs(): Long = elapsedRealtimeMs
        override fun submitBrowseLoadTask(task: Runnable): Future<*>? {
            val custom = browseTaskSubmitter
            return if (custom != null) custom.invoke(task) else super.submitBrowseLoadTask(task)
        }
        override fun submitStateSyncTask(task: Runnable): Future<*>? {
            task.run()
            return null
        }
        override fun resolveCurrentBrowserPackageName(): String? = currentBrowserPackageNameOverride
        override fun hasPlatformSignatureForBrowser(clientPackageName: String): Boolean {
            platformSignatureChecks.add(clientPackageName)
            return platformSignatureResolver?.invoke(clientPackageName) ?: false
        }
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
        override fun localCoverStore(): AndroidLocalCoverStore? = testLocalCoverStore
        override fun decodeSampledArtworkFile(file: File): android.graphics.Bitmap? {
            val override = decodeSampledArtworkFileOverride
            return if (override != null) override.invoke(file) else super.decodeSampledArtworkFile(file)
        }
        override fun submitInlineArtworkDecodeTask(task: Runnable): Future<*>? {
            val submitter = inlineDecodeTaskSubmitter
            return if (submitter != null) submitter.invoke(task) else super.submitInlineArtworkDecodeTask(task)
        }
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

    private class RecordingIntent : Intent() {
        private var recordedAction: String? = null
        private val stringExtras = LinkedHashMap<String, String?>()
        private val boolExtras = LinkedHashMap<String, Boolean>()
        private val longExtras = LinkedHashMap<String, Long>()

        override fun setAction(action: String?): Intent {
            recordedAction = action
            return this
        }

        override fun getAction(): String? = recordedAction

        override fun putExtra(name: String, value: String?): Intent {
            stringExtras[name] = value
            return this
        }

        override fun getStringExtra(name: String): String? = stringExtras[name]

        override fun putExtra(name: String, value: Boolean): Intent {
            boolExtras[name] = value
            return this
        }

        override fun getBooleanExtra(name: String, defaultValue: Boolean): Boolean =
            boolExtras[name] ?: defaultValue

        override fun putExtra(name: String, value: Long): Intent {
            longExtras[name] = value
            return this
        }

        override fun getLongExtra(name: String, defaultValue: Long): Long =
            longExtras[name] ?: defaultValue
    }

    private class ImmediatePluginCall(
        methodName: String,
        data: JSObject = JSObject(),
    ) : PluginCall(null, "FoliaAndroid", "cb-media-state", methodName, data) {
        var resolved: Boolean = false
        override fun resolve() {
            resolved = true
        }
        override fun resolve(data: JSObject?) {
            resolved = true
        }
    }

    @Test
    fun coldStartDispatchStateUpdatePreservesQueueAcrossActionUpdateIntentWithoutDiskBackfill() {
        val previousActive = MediaPlaybackService.activeInstance
        val previousDismissed = MediaPlaybackService.dismissedByUser
        val previousPendingFg = MediaPlaybackService.pendingForegroundStart
        val previousPendingSvc = MediaPlaybackService.pendingServiceStart
        try {
            MediaPlaybackService.activeInstance = null
            MediaPlaybackService.dismissedByUser = false
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.pendingServiceStart = false
            MediaPlaybackService.clearPendingColdStartQueue()

            val storage = InMemoryRecentStorage()
            val store = RecentPlaybackStore(storage)
            // Seed stale history from a previous session
            store.recordState(
                MediaPlaybackStateSnapshot(
                    title = "Old Song",
                    artist = "Old Artist",
                    album = "Old Album",
                    coverUrl = "",
                    isPlaying = false,
                    durationMs = 120_000L,
                    positionMs = 0L,
                    mediaId = "netease:old-1",
                    queue = listOf(
                        RecentPlaybackTrack("netease:old-1", "Old Song", "Old Artist", "Old Album"),
                        RecentPlaybackTrack("netease:old-2", "Old Song 2", "Old Artist", "Old Album"),
                    ),
                    queueProvided = true,
                ),
            )

            val freshQueue = listOf(
                RecentPlaybackTrack("netease:new-1", "New Song 1", "New Artist", "New Album"),
                RecentPlaybackTrack("netease:new-2", "New Song 2", "New Artist", "New Album"),
            )
            var capturedIntent: Intent? = null
            val fakeContext = object : ContextWrapper(null) {
                override fun startService(service: Intent?): android.content.ComponentName? {
                    capturedIntent = service
                    return null
                }
            }

            val dispatched = MediaPlaybackService.dispatchStateUpdate(
                context = fakeContext,
                state = MediaPlaybackStateSnapshot(
                    title = "New Song 1",
                    artist = "New Artist",
                    album = "New Album",
                    coverUrl = "",
                    isPlaying = true,
                    durationMs = 200_000L,
                    positionMs = 1_000L,
                    mediaId = "netease:new-1",
                    queue = freshQueue,
                    queueProvided = true,
                ),
                foregroundServiceStarter = { _, intent -> capturedIntent = intent },
                intentFactory = { RecordingIntent() },
            )
            assertTrue(dispatched)
            assertNotNull(capturedIntent)

            val service = HarnessMediaPlaybackService().apply {
                testRecentStore = store
            }
            MediaPlaybackService.activeInstance = service
            service.onStartCommand(capturedIntent, 0, 1)

            assertEquals(listOf("netease:new-1", "netease:new-2"), store.load()?.queue?.map { it.mediaId })
            assertEquals(listOf("netease:new-1", "netease:new-2"), service.currentQueueItems.map { it.mediaId })
        } finally {
            MediaPlaybackService.clearPendingColdStartQueue()
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.dismissedByUser = previousDismissed
            MediaPlaybackService.pendingForegroundStart = previousPendingFg
            MediaPlaybackService.pendingServiceStart = previousPendingSvc
        }
    }

    @Test
    fun updateMediaStateDistinguishesExplicitEmptyQueueFromOmittedQueue() {
        val capturedSnapshots = mutableListOf<MediaPlaybackStateSnapshot>()
        val plugin = FoliaAndroidPlugin().apply {
            mediaStateDispatcherOverride = { snapshot -> capturedSnapshots.add(snapshot) }
        }
        try {
            val explicitEmptyCall = ImmediatePluginCall(
                "updateMediaState",
                JSObject().apply {
                    put("title", "Current Song")
                    put("mediaId", "netease:10")
                    put("queue", JSArray())
                },
            )
            plugin.updateMediaState(explicitEmptyCall)
            assertTrue(explicitEmptyCall.resolved)

            val omittedQueueCall = ImmediatePluginCall(
                "updateMediaState",
                JSObject().apply {
                    put("title", "Current Song")
                    put("mediaId", "netease:10")
                },
            )
            plugin.updateMediaState(omittedQueueCall)
            assertTrue(omittedQueueCall.resolved)

            assertEquals(2, capturedSnapshots.size)
            assertTrue(capturedSnapshots[0].queueProvided)
            assertTrue(capturedSnapshots[0].queue.isEmpty())
            assertFalse(capturedSnapshots[1].queueProvided)
            assertTrue(capturedSnapshots[1].queue.isEmpty())
        } finally {
            plugin.aiExecutor.shutdownNow()
            plugin.pluginIoExecutor.shutdownNow()
            plugin.stagedExportExecutor.shutdownNow()
        }
    }

    @Test
    fun recentPlaybackStoreAndServiceClearQueueOnExplicitEmptyAndKeepLegacyMergeWhenOmitted() {
        val previousActive = MediaPlaybackService.activeInstance
        try {
            val storage = InMemoryRecentStorage()
            val store = RecentPlaybackStore(storage)
            val service = HarnessMediaPlaybackService().apply {
                testRecentStore = store
            }
            MediaPlaybackService.activeInstance = service

            // 1. Seed a 2-track queue
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Track A",
                    artist = "Artist A",
                    album = "Album A",
                    coverUrl = "",
                    isPlaying = true,
                    durationMs = 180_000L,
                    positionMs = 5_000L,
                    mediaId = "netease:1",
                    queue = listOf(
                        RecentPlaybackTrack("netease:1", "Track A", "Artist A", "Album A"),
                        RecentPlaybackTrack("netease:2", "Track B", "Artist B", "Album B"),
                    ),
                    queueProvided = true,
                ),
            )
            assertEquals(2, service.currentQueueItems.size)
            assertEquals("netease:2", service.resolveMediaIdForQueueItemId(2L))

            // 2. Omitted queue (queueProvided = false, queue = empty) preserves legacy merge
            store.recordState(
                MediaPlaybackStateSnapshot(
                    title = "Track A",
                    artist = "Artist A",
                    album = "Album A",
                    coverUrl = "",
                    isPlaying = true,
                    durationMs = 180_000L,
                    positionMs = 6_000L,
                    mediaId = "netease:1",
                    queue = emptyList(),
                    queueProvided = false,
                ),
            )
            assertEquals(listOf("netease:1", "netease:2"), store.load()?.queue?.map { it.mediaId })

            // 3. Explicit empty queue (queueProvided = true, queue = empty) clears both store queue & MediaSession queue
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Track A",
                    artist = "Artist A",
                    album = "Album A",
                    coverUrl = "",
                    isPlaying = true,
                    durationMs = 180_000L,
                    positionMs = 7_000L,
                    mediaId = "netease:1",
                    queue = emptyList(),
                    queueProvided = true,
                ),
            )
            assertEquals("netease:1", store.load()?.recentTrack?.mediaId)
            assertTrue(store.load()?.queue.orEmpty().isEmpty())
            // Reloading from serialized JSON also preserves the explicit empty queue
            val reloadedStore = RecentPlaybackStore(storage)
            assertTrue(reloadedStore.load()?.queue.orEmpty().isEmpty())
            assertTrue(service.currentQueueItems.isEmpty())
            assertNull(service.resolveMediaIdForQueueItemId(1L))
            assertNull(service.resolveMediaIdForQueueItemId(2L))
            assertTrue(service.publishedQueues.last().isEmpty())
        } finally {
            MediaPlaybackService.activeInstance = previousActive
        }
    }

    @Test
    fun recentPlaybackStorePreservesCachedLocalArtworkAcrossTrackSwitchAndAllowsValidOverride() {
        val tempRoot = Files.createTempDirectory("folia-cover-merge-test").toFile()
        try {
            val cache = MediaArtworkCache(tempRoot)
            val jpegPayloadA = Base64.getEncoder().encodeToString(ByteArray(32) { 11 })
            val inlineCoverA = "data:image/jpeg;base64,$jpegPayloadA"
            val store = RecentPlaybackStore(
                storage = InMemoryRecentStorage(),
                inlineCoverPersister = { dataUrl -> cache.storeInlineDataUrl(dataUrl) },
            )

            // 1. Play local track A with inline cover -> persisted as artwork-cache://...
            val firstSnapshot = store.recordState(
                MediaPlaybackStateSnapshot(
                    title = "Local Track A",
                    artist = "Local Artist",
                    album = "Local Album",
                    coverUrl = inlineCoverA,
                    isPlaying = true,
                    durationMs = 180_000L,
                    positionMs = 1_000L,
                    requiresNetwork = false,
                    mediaId = "local:track-a",
                    queue = listOf(
                        RecentPlaybackTrack("local:track-a", "Local Track A", "Local Artist", "Local Album", ""),
                        RecentPlaybackTrack("local:track-b", "Local Track B", "Local Artist", "Local Album", ""),
                    ),
                    queueProvided = true,
                ),
            )
            val persistedKeyA = firstSnapshot?.recentTrack?.coverUrl.orEmpty()
            assertTrue(MediaArtworkCache.isValidCacheKey(persistedKeyA))

            // 2. Switch to track B while queue includes track A with empty coverUrl -> track A keeps artwork-cache://
            val secondSnapshot = store.recordState(
                MediaPlaybackStateSnapshot(
                    title = "Local Track B",
                    artist = "Local Artist",
                    album = "Local Album",
                    coverUrl = "",
                    isPlaying = true,
                    durationMs = 200_000L,
                    positionMs = 0L,
                    requiresNetwork = false,
                    mediaId = "local:track-b",
                    queue = listOf(
                        RecentPlaybackTrack("local:track-a", "Local Track A", "Local Artist", "Local Album", ""),
                        RecentPlaybackTrack("local:track-b", "Local Track B", "Local Artist", "Local Album", ""),
                    ),
                    queueProvided = true,
                ),
            )
            val preservedTrackA = secondSnapshot?.queue?.firstOrNull { it.mediaId == "local:track-a" }
            assertEquals(persistedKeyA, preservedTrackA?.coverUrl)

            // 3. Explicit new valid cover URL overrides the previously preserved cover
            val newValidCover = "https://p1.music.126.net/updated-cover-a.jpg"
            val thirdSnapshot = store.recordState(
                MediaPlaybackStateSnapshot(
                    title = "Local Track B",
                    artist = "Local Artist",
                    album = "Local Album",
                    coverUrl = "",
                    isPlaying = true,
                    durationMs = 200_000L,
                    positionMs = 5_000L,
                    requiresNetwork = false,
                    mediaId = "local:track-b",
                    queue = listOf(
                        RecentPlaybackTrack("local:track-a", "Local Track A", "Local Artist", "Local Album", newValidCover),
                        RecentPlaybackTrack("local:track-b", "Local Track B", "Local Artist", "Local Album", ""),
                    ),
                    queueProvided = true,
                ),
            )
            val updatedTrackA = thirdSnapshot?.queue?.firstOrNull { it.mediaId == "local:track-a" }
            assertEquals(newValidCover, updatedTrackA?.coverUrl)
        } finally {
            tempRoot.deleteRecursively()
        }
    }

    @Test
    fun resetMediaBridgeForPageReloadResetsReadinessBuffersActionsAndPreservesColdStartPendingAction() {
        val previousReady = MediaPlaybackService.frontendBridgeReady
        val previousPending = MediaPlaybackService.pendingResumeCommand
        val previousPlugin = FoliaAndroidPlugin.activeInstance
        val plugin = FoliaAndroidPlugin()
        try {
            MediaPlaybackService.pendingResumeCommand = null
            MediaPlaybackService.frontendBridgeReady = false
            FoliaAndroidPlugin.activeInstance = plugin

            // 1. Cold-start resume writes pendingMediaAction before first onPageStarted
            plugin.handleColdStartMediaResume("navidrome:tr-cold-1")
            assertFalse(plugin.isMediaBridgeReady())
            // First onPageStarted triggers resetMediaBridgeForPageReload -> must NOT discard cold-start pending action
            FoliaAndroidPlugin.resetActiveMediaBridgeForPageReload()
            assertFalse(plugin.isMediaBridgeReady())
            assertFalse(MediaPlaybackService.frontendBridgeReady)

            val coldStartConsumed = plugin.markMediaBridgeReadyAndConsumePending()
            assertTrue(plugin.isMediaBridgeReady())
            assertTrue(MediaPlaybackService.frontendBridgeReady)
            assertEquals("playFromMediaId", coldStartConsumed?.getString("action"))
            assertEquals("navidrome:tr-cold-1", coldStartConsumed?.getString("mediaId"))

            // 2. Subsequent in-container page reload resets readiness to false on both plugin and service
            FoliaAndroidPlugin.resetActiveMediaBridgeForPageReload()
            assertFalse(plugin.isMediaBridgeReady())
            assertFalse(MediaPlaybackService.frontendBridgeReady)

            // Media command arriving during reload window is buffered instead of dropped
            plugin.dispatchMediaAction("next", null, null)
            val reloadConsumed = plugin.markMediaBridgeReadyAndConsumePending()
            assertTrue(plugin.isMediaBridgeReady())
            assertTrue(MediaPlaybackService.frontendBridgeReady)
            assertEquals("next", reloadConsumed?.getString("action"))
        } finally {
            FoliaAndroidPlugin.activeInstance = previousPlugin
            MediaPlaybackService.frontendBridgeReady = previousReady
            MediaPlaybackService.pendingResumeCommand = previousPending
            plugin.aiExecutor.shutdownNow()
            plugin.pluginIoExecutor.shutdownNow()
            plugin.stagedExportExecutor.shutdownNow()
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

    @Test
    fun onLoadChildrenOffloadsToBackgroundExecutorAndSafelyDeliversEmptyListOnRejectionDestroyOrError() {
        assertFalse(MediaPlaybackService.MANAGES_NATIVE_AUDIO_FOCUS)

        val tempRoot = Files.createTempDirectory("folia-async-browse-test").toFile()
        try {
            val cache = MediaArtworkCache(tempRoot)
            val coverUrl = "https://p1.music.126.net/async-browse.jpg"
            val cachedFile = cache.storeRemoteArtwork(coverUrl, ByteArray(20) { 3 }, "image/jpeg")
            assertNotNull(cachedFile)

            val store = RecentPlaybackStore(InMemoryRecentStorage())
            store.recordState(
                MediaPlaybackStateSnapshot(
                    title = "Async Song",
                    artist = "Async Artist",
                    album = "Async Album",
                    coverUrl = coverUrl,
                    isPlaying = false,
                    durationMs = 180_000L,
                    positionMs = 0L,
                    mediaId = "netease:async-1",
                ),
            )

            val expectedUri = TestUri("content://top.izuna.foliamajor.android.fileprovider/media_artwork/${cachedFile!!.name}")
            val capturedTasks = mutableListOf<Runnable>()
            val service = HarnessMediaPlaybackService().apply {
                testRecentStore = store
                testArtworkCache = cache
                currentBrowserPackageNameOverride = "com.google.android.projection.gearhead"
                artworkContentUriResolver = { file ->
                    if (file.canonicalPath == cachedFile.canonicalPath) expectedUri else null
                }
                browseTaskSubmitter = { task ->
                    capturedTasks.add(task)
                    null
                }
            }

            // 1) Normal async path: detach() called immediately, sendResult() deferred until background task runs.
            val asyncResult = TestMediaBrowserResult()
            service.onLoadChildren(MediaBrowserAccessPolicy.MEDIA_NODE_RECENT, asyncResult)
            assertEquals(1, asyncResult.detachCount)
            assertEquals(0, asyncResult.sendResultCount)
            assertEquals(1, capturedTasks.size)

            // Even if main-thread browser info changes before background task runs, captured callerPkg is used.
            service.currentBrowserPackageNameOverride = "com.evil.untrusted"
            capturedTasks.removeAt(0).run()

            assertEquals(1, asyncResult.sendResultCount)
            assertEquals(1, asyncResult.deliveredItems?.size)
            assertEquals("netease:async-1", asyncResult.deliveredItems?.first()?.mediaId)
            assertEquals(
                listOf("com.google.android.projection.gearhead" to expectedUri.toString()),
                service.grantedUris.map { (pkg, uri) -> pkg to uri.toString() },
            )

            // 2) Executor rejection -> safely delivers empty list once.
            service.browseTaskSubmitter = { _ -> throw RejectedExecutionException("queue full") }
            val rejectedResult = TestMediaBrowserResult()
            service.onLoadChildren(MediaBrowserAccessPolicy.MEDIA_NODE_RECENT, rejectedResult)
            assertEquals(1, rejectedResult.detachCount)
            assertEquals(1, rejectedResult.sendResultCount)
            assertTrue(rejectedResult.deliveredItems.orEmpty().isEmpty())

            // 3) Build exception inside worker -> safely delivers empty list once.
            val failingStore = RecentPlaybackStore(object : RecentPlaybackStorage {
                override fun read(): String = throw IllegalStateException("corrupted storage")
                override fun write(rawJson: String) {}
                override fun clear() {}
            })
            service.testRecentStore = failingStore
            service.browseTaskSubmitter = { task ->
                capturedTasks.add(task)
                null
            }
            val errorResult = TestMediaBrowserResult()
            service.onLoadChildren(MediaBrowserAccessPolicy.MEDIA_NODE_RECENT, errorResult)
            assertEquals(1, errorResult.detachCount)
            assertEquals(0, errorResult.sendResultCount)
            capturedTasks.removeAt(0).run()
            assertEquals(1, errorResult.sendResultCount)
            assertTrue(errorResult.deliveredItems.orEmpty().isEmpty())

            // 4) Already destroyed service -> safely delivers empty list without submitting task.
            service.isDestroyed = true
            val destroyedResult = TestMediaBrowserResult()
            service.onLoadChildren(MediaBrowserAccessPolicy.MEDIA_NODE_RECENT, destroyedResult)
            assertEquals(1, destroyedResult.detachCount)
            assertEquals(1, destroyedResult.sendResultCount)
            assertTrue(destroyedResult.deliveredItems.orEmpty().isEmpty())
            assertTrue(capturedTasks.isEmpty())
        } finally {
            tempRoot.deleteRecursively()
        }
    }

    @Test
    fun buildBrowseChildrenSpecsDeduplicatesSignatureChecksAndArtworkGrantsAcross20TrackQueue() {
        assertFalse(MediaPlaybackService.MANAGES_NATIVE_AUDIO_FOCUS)

        val tempRoot = Files.createTempDirectory("folia-browse-dedup-test").toFile()
        try {
            val cache = MediaArtworkCache(tempRoot)
            val coverA = "https://p1.music.126.net/album-a.jpg"
            val coverB = "https://p1.music.126.net/album-b.jpg"
            val fileA = cache.storeRemoteArtwork(coverA, ByteArray(16) { 1 }, "image/jpeg")!!
            val fileB = cache.storeRemoteArtwork(coverB, ByteArray(16) { 2 }, "image/jpeg")!!

            val uriA = TestUri("content://top.izuna.foliamajor.android.fileprovider/media_artwork/${fileA.name}")
            val uriB = TestUri("content://top.izuna.foliamajor.android.fileprovider/media_artwork/${fileB.name}")

            val queue = (1..20).map { idx ->
                val cover = when {
                    idx % 3 == 0 -> ""
                    idx % 2 == 0 -> coverB
                    else -> coverA
                }
                RecentPlaybackTrack(
                    mediaId = "netease:$idx",
                    title = "Track $idx",
                    artist = "Artist $idx",
                    album = "Album",
                    coverUrl = cover,
                    durationMs = 180_000L,
                    positionMs = 0L,
                    requiresNetwork = true,
                )
            }
            val store = RecentPlaybackStore(InMemoryRecentStorage())
            store.recordState(
                MediaPlaybackStateSnapshot(
                    title = "Track 1",
                    artist = "Artist 1",
                    album = "Album",
                    coverUrl = coverA,
                    isPlaying = false,
                    durationMs = 180_000L,
                    positionMs = 0L,
                    mediaId = "netease:1",
                    queue = queue,
                ),
            )

            var resolveContentUriCalls = 0
            val service = HarnessMediaPlaybackService().apply {
                testRecentStore = store
                testArtworkCache = cache
                artworkContentUriResolver = { file ->
                    resolveContentUriCalls++
                    when (file.canonicalPath) {
                        fileA.canonicalPath -> uriA
                        fileB.canonicalPath -> uriB
                        else -> null
                    }
                }
            }

            val callerPkg = "com.google.android.projection.gearhead"
            val specs = service.buildBrowseChildrenSpecs(
                MediaBrowserAccessPolicy.MEDIA_NODE_QUEUE,
                clientPackageName = callerPkg,
            )

            assertEquals(20, specs.size)
            assertEquals(
                "hasPlatformSignatureForBrowser must be called only once per unique package across 20 tracks",
                listOf(callerPkg),
                service.platformSignatureChecks,
            )
            assertEquals(
                "Duplicate cover URLs must reuse cached content URI without repeated FileProvider resolution",
                2,
                resolveContentUriCalls,
            )
            assertEquals(
                "Duplicate cover URLs must only trigger grantUriPermission once per unique cover",
                listOf(
                    callerPkg to uriA.toString(),
                    callerPkg to uriB.toString(),
                ),
                service.grantedUris.map { (pkg, uri) -> pkg to uri.toString() },
            )
            assertEquals(uriA.toString(), specs[0].iconUri)
            assertEquals(uriB.toString(), specs[1].iconUri)
            assertEquals("", specs[2].iconUri)
            assertEquals(uriA.toString(), specs[4].iconUri)
        } finally {
            tempRoot.deleteRecursively()
        }
    }

    @Test
    fun genericBufferedPlayDoesNotOverrideSpecificServicePendingOrBufferedResumeAction() {
        val previousPending = MediaPlaybackService.pendingResumeCommand
        val previousReady = MediaPlaybackService.frontendBridgeReady
        val plugin = FoliaAndroidPlugin()
        try {
            // 1. Generic buffered "play" must NOT clobber servicePending playFromSearch
            MediaPlaybackService.frontendBridgeReady = false
            MediaPlaybackService.pendingResumeCommand = PendingResumeCommand(
                action = "playFromSearch",
                mediaId = null,
                requestedAtElapsedMs = 1_000L,
                query = "Nujabes Feather",
                mediaFocus = "vnd.android.cursor.item/audio",
                searchTitle = "Feather",
                searchArtist = "Nujabes",
                searchAlbum = "Modal Soul",
            )
            plugin.handleColdStartMediaResume(null)
            val searchConsumed = plugin.markMediaBridgeReadyAndConsumePending()
            assertNotNull(searchConsumed)
            assertEquals("playFromSearch", searchConsumed?.getString("action"))
            assertEquals("Nujabes Feather", searchConsumed?.getString("query"))
            assertEquals("vnd.android.cursor.item/audio", searchConsumed?.getString("mediaFocus"))
            assertEquals("Feather", searchConsumed?.getString("title"))
            assertEquals("Nujabes", searchConsumed?.getString("artist"))
            assertEquals("Modal Soul", searchConsumed?.getString("album"))

            // 2. Generic buffered "play" must NOT clobber servicePending playFromMediaId
            plugin.resetMediaBridgeForPageReload()
            MediaPlaybackService.pendingResumeCommand = PendingResumeCommand(
                action = "playFromMediaId",
                mediaId = "netease:8888",
                requestedAtElapsedMs = 2_000L,
            )
            plugin.handleColdStartMediaResume("")
            val mediaIdConsumed = plugin.markMediaBridgeReadyAndConsumePending()
            assertNotNull(mediaIdConsumed)
            assertEquals("playFromMediaId", mediaIdConsumed?.getString("action"))
            assertEquals("netease:8888", mediaIdConsumed?.getString("mediaId"))

            // 3. Subsequent generic "play" before bridge ready must NOT overwrite already-buffered playFromSearch
            plugin.resetMediaBridgeForPageReload()
            MediaPlaybackService.pendingResumeCommand = null
            plugin.dispatchMediaAction(
                action = "playFromSearch",
                positionMs = null,
                query = "Clair de Lune",
                title = "Clair de Lune",
                artist = "Debussy",
            )
            plugin.handleColdStartMediaResume(null)
            val preserved = plugin.markMediaBridgeReadyAndConsumePending()
            assertNotNull(preserved)
            assertEquals("playFromSearch", preserved?.getString("action"))
            assertEquals("Clair de Lune", preserved?.getString("query"))
            assertEquals("Debussy", preserved?.getString("artist"))
        } finally {
            MediaPlaybackService.pendingResumeCommand = previousPending
            MediaPlaybackService.frontendBridgeReady = previousReady
            plugin.aiExecutor.shutdownNow()
            plugin.pluginIoExecutor.shutdownNow()
            plugin.stagedExportExecutor.shutdownNow()
        }
    }

    @Test
    fun balFallbackActivityResumeRecoversVoiceSearchWhenServiceProcessWasKilled() {
        val previousPending = MediaPlaybackService.pendingResumeCommand
        val previousReady = MediaPlaybackService.frontendBridgeReady
        val plugin = FoliaAndroidPlugin()
        try {
            // Simulate service process death: MediaPlaybackService.consumePendingResumeCommand() returns null
            MediaPlaybackService.pendingResumeCommand = null
            MediaPlaybackService.frontendBridgeReady = false

            val coordinator = MainActivityPendingHandoffCoordinator(MainActivityIntentState())
            coordinator.handleIncomingIntent(
                input = IncomingIntentInput(
                    action = "android.intent.action.MAIN",
                    coldStartResumeMediaId = "",
                    coldStartResumeQuery = "  Joe Hisaishi Summer  ",
                    hasColdStartResumeExtra = true,
                    mediaFocus = "vnd.android.cursor.item/audio",
                    mediaTitle = "Summer",
                    mediaArtist = "Joe Hisaishi",
                    mediaAlbum = "Kikujiro",
                ),
                isPluginReady = false,
                isWebViewLoaded = false,
                nextSeq = { 1L },
                onClearConsumedIntent = {},
                onDeliverOAuthImmediately = {},
                onDeliverVerificationImmediately = {},
                onDeliverExternalIntentImmediately = {},
            )
            assertTrue(coordinator.hasPendingColdStartMediaResume())
            val stagedResume = coordinator.consumePendingColdStartMediaResumeRequest()
            assertNotNull(stagedResume)
            assertEquals("Joe Hisaishi Summer", stagedResume?.query)
            assertEquals("Summer", stagedResume?.title)
            assertEquals("Joe Hisaishi", stagedResume?.artist)
            assertEquals("Kikujiro", stagedResume?.album)

            val consumed = plugin.markMediaBridgeReadyAndConsumePending(activityResumeOverride = stagedResume)
            assertNotNull(consumed)
            assertEquals("playFromSearch", consumed?.getString("action"))
            assertEquals("Joe Hisaishi Summer", consumed?.getString("query"))
            assertEquals("vnd.android.cursor.item/audio", consumed?.getString("mediaFocus"))
            assertEquals("Summer", consumed?.getString("title"))
            assertEquals("Joe Hisaishi", consumed?.getString("artist"))
            assertEquals("Kikujiro", consumed?.getString("album"))

            // Verify ACTION_MEDIA_PLAY_FROM_SEARCH external intent still parses as ExternalIntent(KIND_VOICE_SEARCH)
            val externalSearch = IncomingIntentParser.parse(
                IncomingIntentInput(
                    action = IncomingIntentParser.ACTION_MEDIA_PLAY_FROM_SEARCH,
                    searchQuery = "Daft Punk One More Time",
                    mediaTitle = "One More Time",
                    mediaArtist = "Daft Punk",
                ),
            )
            assertTrue(externalSearch is ParsedIncomingIntent.ExternalIntent)
            val extPayload = (externalSearch as ParsedIncomingIntent.ExternalIntent).payload
            assertEquals(IncomingIntentParser.KIND_VOICE_SEARCH, extPayload.kind)
            assertEquals("Daft Punk One More Time", extPayload.query)
        } finally {
            MediaPlaybackService.pendingResumeCommand = previousPending
            MediaPlaybackService.frontendBridgeReady = previousReady
            plugin.aiExecutor.shutdownNow()
            plugin.pluginIoExecutor.shutdownNow()
            plugin.stagedExportExecutor.shutdownNow()
        }
    }

    @Test
    fun coldStartProgressOnlyIntentPreservesCoverAndLongQueueWhileExplicitEmptyClearsThem() {
        val previousActive = MediaPlaybackService.activeInstance
        val previousDismissed = MediaPlaybackService.dismissedByUser
        val previousPendingFg = MediaPlaybackService.pendingForegroundStart
        val previousPendingSvc = MediaPlaybackService.pendingServiceStart
        try {
            MediaPlaybackService.activeInstance = null
            MediaPlaybackService.dismissedByUser = false
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.pendingServiceStart = false
            MediaPlaybackService.clearPendingColdStartQueue()

            val padding = "x".repeat(1600)
            val longQueue = (1..RecentPlaybackStore.MAX_QUEUE_ITEMS).map { idx ->
                RecentPlaybackTrack(
                    mediaId = "netease:long-$idx",
                    title = "Long Cold Start Queue Track $idx $padding",
                    artist = "Artist $idx",
                    album = "Album $idx",
                    coverUrl = "https://p1.music.126.net/cover-long-queue-item-$idx-600x600.jpg",
                    durationMs = 210_000L,
                    requiresNetwork = true,
                )
            }
            val capturedIntents = mutableListOf<Intent>()
            val fakeContext = object : ContextWrapper(null) {
                override fun startService(service: Intent?): android.content.ComponentName? {
                    if (service != null) capturedIntents.add(service)
                    return null
                }
            }
            val coverUrl = "https://p1.music.126.net/cold-start-cover.jpg"

            // 1. Cold-start full update (with cover + long queue exceeding Intent JSON cap)
            val firstDispatched = MediaPlaybackService.dispatchStateUpdate(
                context = fakeContext,
                state = MediaPlaybackStateSnapshot(
                    title = "Long Cold Start Queue Track 1 $padding",
                    artist = "Artist 1",
                    album = "Album 1",
                    coverUrl = coverUrl,
                    coverProvided = true,
                    isPlaying = true,
                    durationMs = 210_000L,
                    positionMs = 1_000L,
                    mediaId = "netease:long-1",
                    queue = longQueue,
                    queueProvided = true,
                ),
                foregroundServiceStarter = { _, intent -> capturedIntents.add(intent) },
                intentFactory = { RecordingIntent() },
            )
            assertTrue(firstDispatched)

            // 2. Immediate progressOnly incremental update while service is still cold-starting
            // (coverProvided = false, queueProvided = false).
            val secondDispatched = MediaPlaybackService.dispatchStateUpdate(
                context = fakeContext,
                state = MediaPlaybackStateSnapshot(
                    title = "Long Cold Start Queue Track 1 $padding",
                    artist = "Artist 1",
                    album = "Album 1",
                    coverUrl = "",
                    coverProvided = false,
                    isPlaying = true,
                    durationMs = 210_000L,
                    positionMs = 3_500L,
                    mediaId = "netease:long-1",
                    queue = emptyList(),
                    queueProvided = false,
                ),
                foregroundServiceStarter = { _, intent -> capturedIntents.add(intent) },
                intentFactory = { RecordingIntent() },
            )
            assertTrue(secondDispatched)
            assertEquals(2, capturedIntents.size)
            assertTrue(capturedIntents[0].getBooleanExtra(MediaPlaybackService.EXTRA_COVER_PROVIDED, false))
            assertFalse(capturedIntents[1].getBooleanExtra(MediaPlaybackService.EXTRA_COVER_PROVIDED, true))
            val fallbackSerializedCount = MediaPlaybackService.deserializeBoundedQueueFromIntent(
                capturedIntents[0].getStringExtra(MediaPlaybackService.EXTRA_QUEUE_JSON),
            ).size
            assertTrue(
                "Expected Intent JSON fallback ($fallbackSerializedCount) to be truncated below full queue (${longQueue.size})",
                fallbackSerializedCount < longQueue.size,
            )

            // 3. Deliver both Intents to onStartCommand in order: cover and full MAX_QUEUE_ITEMS queue survive.
            val store = RecentPlaybackStore(InMemoryRecentStorage())
            val noOpCallFactory = okhttp3.Call.Factory { request ->
                object : okhttp3.Call {
                    private var canceled = false
                    override fun request(): okhttp3.Request = request
                    override fun execute(): okhttp3.Response = throw UnsupportedOperationException("No network in unit test")
                    override fun enqueue(responseCallback: okhttp3.Callback) {}
                    override fun cancel() { canceled = true }
                    override fun isExecuted(): Boolean = false
                    override fun isCanceled(): Boolean = canceled
                    override fun timeout(): okio.Timeout = okio.Timeout.NONE
                    override fun clone(): okhttp3.Call = this
                }
            }
            val service = HarnessMediaPlaybackService().apply {
                testRecentStore = store
                artworkCallFactoryOverride = noOpCallFactory
            }
            MediaPlaybackService.activeInstance = service
            service.onStartCommand(capturedIntents[0], 0, 1)
            service.onStartCommand(capturedIntents[1], 0, 2)

            assertEquals(coverUrl, service.currentCoverUrl)
            assertEquals(RecentPlaybackStore.MAX_QUEUE_ITEMS, service.currentQueueItems.size)
            assertEquals("netease:long-${RecentPlaybackStore.MAX_QUEUE_ITEMS}", service.currentQueueItems.last().mediaId)

            // 4. Explicit empty cover (coverProvided = true, coverUrl = "") clears cover properly.
            MediaPlaybackService.activeInstance = null
            capturedIntents.clear()
            assertTrue(
                MediaPlaybackService.dispatchStateUpdate(
                    context = fakeContext,
                    state = MediaPlaybackStateSnapshot(
                        title = "Long Cold Start Queue Track 1 $padding",
                        artist = "Artist 1",
                        album = "Album 1",
                        coverUrl = "",
                        coverProvided = true,
                        isPlaying = true,
                        durationMs = 210_000L,
                        positionMs = 4_000L,
                        mediaId = "netease:long-1",
                        queue = emptyList(),
                        queueProvided = false,
                    ),
                    foregroundServiceStarter = { _, intent -> capturedIntents.add(intent) },
                    intentFactory = { RecordingIntent() },
                ),
            )
            MediaPlaybackService.activeInstance = service
            service.onStartCommand(capturedIntents.single(), 0, 3)
            assertEquals("", service.currentCoverUrl)
            assertNull(service.currentArtwork)

            // 5. Explicit empty queue (queueProvided = true, queue = emptyList()) during cold start
            // clears pendingColdStartQueue so stale queue does not leak.
            MediaPlaybackService.activeInstance = null
            capturedIntents.clear()
            assertTrue(
                MediaPlaybackService.dispatchStateUpdate(
                    context = fakeContext,
                    state = MediaPlaybackStateSnapshot(
                        title = "Track",
                        artist = "Artist",
                        album = "Album",
                        coverUrl = "",
                        coverProvided = false,
                        isPlaying = true,
                        durationMs = 180_000L,
                        positionMs = 0L,
                        mediaId = "netease:long-1",
                        queue = longQueue,
                        queueProvided = true,
                    ),
                    foregroundServiceStarter = { _, intent -> capturedIntents.add(intent) },
                    intentFactory = { RecordingIntent() },
                ),
            )
            assertTrue(
                MediaPlaybackService.dispatchStateUpdate(
                    context = fakeContext,
                    state = MediaPlaybackStateSnapshot(
                        title = "Track",
                        artist = "Artist",
                        album = "Album",
                        coverUrl = "",
                        coverProvided = false,
                        isPlaying = true,
                        durationMs = 180_000L,
                        positionMs = 500L,
                        mediaId = "netease:long-1",
                        queue = emptyList(),
                        queueProvided = true,
                    ),
                    foregroundServiceStarter = { _, intent -> capturedIntents.add(intent) },
                    intentFactory = { RecordingIntent() },
                ),
            )
            assertEquals(2, capturedIntents.size)
            val freshService = HarnessMediaPlaybackService().apply {
                testRecentStore = RecentPlaybackStore(InMemoryRecentStorage())
            }
            MediaPlaybackService.activeInstance = freshService
            freshService.onStartCommand(capturedIntents[0], 0, 4)
            freshService.onStartCommand(capturedIntents[1], 0, 5)
            assertTrue(freshService.currentQueueItems.isEmpty())
        } finally {
            MediaPlaybackService.clearPendingColdStartQueue()
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.dismissedByUser = previousDismissed
            MediaPlaybackService.pendingForegroundStart = previousPendingFg
            MediaPlaybackService.pendingServiceStart = previousPendingSvc
        }
    }

    @Test
    fun recentPlaybackStorePreservesValidLocalCoverPathAndRejectsInvalidOnes() {
        val assetId = "sha256:${"c".repeat(64)}"
        val canonicalPath = "/__folia_cover/$assetId"
        val encodedPath = "/__folia_cover/sha256%3A${"c".repeat(64)}"
        var inlinePersisterCalls = 0
        val storage = InMemoryRecentStorage()
        val store = RecentPlaybackStore(
            storage = storage,
            inlineCoverPersister = {
                inlinePersisterCalls += 1
                null
            },
        )

        assertEquals(canonicalPath, RecentPlaybackStore.sanitizeCoverUrl(canonicalPath))
        assertEquals(canonicalPath, RecentPlaybackStore.sanitizeCoverUrl(encodedPath))
        assertEquals("", RecentPlaybackStore.sanitizeCoverUrl("/__folia_cover/../secret.bin"))
        assertEquals("", RecentPlaybackStore.sanitizeCoverUrl("/__folia_cover/not-a-sha256"))
        assertEquals("", RecentPlaybackStore.sanitizeCoverUrl("/__folia_cover/sha256:${"C".repeat(64)}"))

        val recorded = store.recordState(
            MediaPlaybackStateSnapshot(
                title = "Local Track",
                artist = "Local Artist",
                album = "Local Album",
                coverUrl = encodedPath,
                coverProvided = true,
                isPlaying = true,
                durationMs = 180_000L,
                positionMs = 12_000L,
                mediaId = "local:track-1",
                queue = listOf(
                    RecentPlaybackTrack(
                        mediaId = "local:track-1",
                        title = "Local Track",
                        artist = "Local Artist",
                        album = "Local Album",
                        coverUrl = canonicalPath,
                        requiresNetwork = false,
                    ),
                    RecentPlaybackTrack(
                        mediaId = "local:track-bad",
                        title = "Bad Cover Track",
                        artist = "Local Artist",
                        album = "Local Album",
                        coverUrl = "/__folia_cover/../escape",
                        requiresNetwork = false,
                    ),
                ),
                queueProvided = true,
                requiresNetwork = false,
            ),
            nowWallMs = 1_000L,
        )

        assertNotNull(recorded)
        assertEquals(0, inlinePersisterCalls)
        assertEquals(canonicalPath, recorded?.recentTrack?.coverUrl)
        assertEquals(canonicalPath, recorded?.queue?.get(0)?.coverUrl)
        assertEquals("", recorded?.queue?.get(1)?.coverUrl)

        // Cold-start reload from persisted JSON retains canonical local cover path.
        val reloaded = RecentPlaybackStore(storage = storage).load()
        assertNotNull(reloaded)
        assertEquals(canonicalPath, reloaded?.recentTrack?.coverUrl)
        assertEquals(canonicalPath, reloaded?.queue?.get(0)?.coverUrl)
    }

    private fun allocateStubBitmap(): android.graphics.Bitmap {
        val unsafeClass = Class.forName("sun.misc.Unsafe")
        val unsafe = unsafeClass.getDeclaredField("theUnsafe").apply { isAccessible = true }.get(null)
        return unsafeClass.getMethod("allocateInstance", Class::class.java)
            .invoke(unsafe, android.graphics.Bitmap::class.java) as android.graphics.Bitmap
    }

    private fun buildLocalCoverPlaybackSnapshot(localPath: String): MediaPlaybackStateSnapshot =
        MediaPlaybackStateSnapshot(
            title = "Local Symphony",
            artist = "Local Composer",
            album = "Local Album",
            coverUrl = localPath,
            coverProvided = true,
            isPlaying = true,
            durationMs = 240_000L,
            positionMs = 5_000L,
            mediaId = "local:symphony-1",
            queue = listOf(
                RecentPlaybackTrack(
                    mediaId = "local:symphony-1",
                    title = "Local Symphony",
                    artist = "Local Composer",
                    album = "Local Album",
                    coverUrl = localPath,
                    requiresNetwork = false,
                ),
            ),
            queueProvided = true,
            requiresNetwork = false,
        )

    @Test
    fun mediaBrowserAndServiceResolveLocalCoverViaFileProviderWithoutCopyingToArtworkCache() {
        val tempRoot = Files.createTempDirectory("folia_local_cover_browser_test").toFile()
        val cacheDir = File(tempRoot, "cache").apply { mkdirs() }
        val localCoversDir = File(tempRoot, "local-cover-assets").apply { mkdirs() }
        try {
            val assetId = "sha256:${"d".repeat(64)}"
            val localPath = "/__folia_cover/$assetId"
            val rawCoverBytes = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(), 0x00, 0x10)
            val thumb512Bytes = "webp-512-browser".toByteArray()
            val artworkCache = MediaArtworkCache(cacheDir)
            val recentStore = RecentPlaybackStore(
                storage = InMemoryRecentStorage(),
                inlineCoverPersister = { artworkCache.storeInlineDataUrl(it) },
            )
            val resolvedFiles = mutableListOf<File>()
            val decodedFiles = mutableListOf<File>()
            val stubBitmap = allocateStubBitmap()

            AndroidLocalCoverStore(
                rootDir = localCoversDir,
                thumbnailGenerator = { _, size ->
                    if (size == 512) LocalCoverThumbnailResult(thumb512Bytes, "image/webp") else null
                },
            ).use { localStore ->
                localStore.write(assetId, rawCoverBytes, "image/jpeg")
                localStore.handleRequest(localPath, "GET", "size=512", null).stream?.close()
                assertTrue("Timed out awaiting 512 thumbnail", localStore.awaitPendingThumbnails(5_000L))
                val expectedThumbFile = File(localCoversDir, "${"d".repeat(64)}.bin.512.webp").canonicalFile
                val expectedUri = "content://top.izuna.foliamajor.android.fileprovider/local_cover_assets/${expectedThumbFile.name}"
                val uriResolver: (File) -> Uri = { file ->
                    resolvedFiles.add(file)
                    TestUri("content://top.izuna.foliamajor.android.fileprovider/local_cover_assets/${file.name}")
                }

                val service = HarnessMediaPlaybackService().apply {
                    testRecentStore = recentStore
                    testArtworkCache = artworkCache
                    testLocalCoverStore = localStore
                    inlineDecodeTaskSubmitter = { task -> task.run(); null }
                    decodeSampledArtworkFileOverride = { file -> decodedFiles.add(file); stubBitmap }
                    artworkContentUriResolver = uriResolver
                    platformSignatureResolver = { pkg -> pkg == "com.android.systemui" }
                }

                // 1. Applying state with /__folia_cover/<assetId> directly decodes from AndroidLocalCoverStore.
                service.applyStateUpdate(buildLocalCoverPlaybackSnapshot(localPath))
                assertEquals(localPath, service.currentCoverUrl)
                assertNotNull(service.currentArtwork)
                assertEquals(1, decodedFiles.size)
                assertEquals(expectedThumbFile.path, decodedFiles[0].canonicalPath)
                assertTrue(service.grantedUris.any { (pkg, uri) -> pkg == "com.android.systemui" && uri.toString() == expectedUri })

                // 2. Cold-start MediaBrowser resolves FileProvider content:// URI and grants read permission.
                resolvedFiles.clear()
                val coldStartService = HarnessMediaPlaybackService().apply {
                    testRecentStore = recentStore
                    testArtworkCache = artworkCache
                    testLocalCoverStore = localStore
                    artworkContentUriResolver = uriResolver
                }
                val browseSpecs = coldStartService.browserTreeBuilder.buildBrowseChildrenSpecs(
                    parentId = MediaBrowserAccessPolicy.MEDIA_NODE_QUEUE,
                    clientPackageName = "com.google.android.projection.gearhead",
                )
                assertEquals(1, browseSpecs.size)
                assertEquals(expectedUri, browseSpecs[0].iconUri)
                assertEquals(listOf(expectedThumbFile.path), resolvedFiles.map { it.canonicalPath })
                assertTrue(coldStartService.grantedUris.any { (pkg, uri) -> pkg == "com.google.android.projection.gearhead" && uri.toString() == expectedUri })

                // 3. Zero duplicate files were written into cacheDir/media_artwork/.
                val cachedEntries = File(cacheDir, "media_artwork").listFiles()?.toList().orEmpty()
                assertTrue("Expected zero duplicate copies in cacheDir/media_artwork, found $cachedEntries", cachedEntries.isEmpty())
            }
        } finally {
            tempRoot.deleteRecursively()
        }
    }
}
