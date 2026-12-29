package top.izuna.foliamajor.android

import android.app.Notification
import android.app.PendingIntent
import android.content.Intent
import android.graphics.Bitmap
import android.net.TestUri
import android.net.Uri
import android.os.Bundle
import android.provider.MediaStore
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Timeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.media.ArtworkConnectivitySnapshot
import top.izuna.foliamajor.android.media.MediaArtworkCache
import top.izuna.foliamajor.android.media.MediaBrowserAccessPolicy
import top.izuna.foliamajor.android.media.MediaNotificationBuilder
import top.izuna.foliamajor.android.media.MediaPlaybackService
import top.izuna.foliamajor.android.media.MediaPlaybackStateSnapshot
import top.izuna.foliamajor.android.media.PendingResumeCommand
import top.izuna.foliamajor.android.media.RecentPlaybackStorage
import top.izuna.foliamajor.android.media.RecentPlaybackStore
import top.izuna.foliamajor.android.media.RecentPlaybackTrack
import top.izuna.foliamajor.android.media.VoiceSearchRequest
import java.io.File
import java.nio.file.Files

class AndroidAutoVoiceSearchAndAvrcpSyncTest {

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

    private class FakeCall(
        private val request: Request,
        private val responseProvider: (Request) -> Response,
    ) : Call {
        @Volatile
        private var canceled = false
        override fun request(): Request = request
        override fun execute(): Response = responseProvider(request)
        override fun enqueue(responseCallback: okhttp3.Callback) {
            if (canceled) return
            responseCallback.onResponse(this, responseProvider(request))
        }
        override fun cancel() {
            canceled = true
        }
        override fun isExecuted(): Boolean = false
        override fun isCanceled(): Boolean = canceled
        override fun timeout(): Timeout = Timeout.NONE
        override fun clone(): Call = FakeCall(request, responseProvider)
    }

    private class HarnessService : MediaPlaybackService() {
        var elapsedRealtimeMs: Long = 10_000L
        var testRecentStore: RecentPlaybackStore? = null
        var testArtworkCache: MediaArtworkCache? = null
        var artworkContentUriResolver: ((File) -> Uri?)? = null
        var launchHostResult: Boolean = true
        val launchedMediaIds = mutableListOf<String?>()
        val launchedPendingCommands = mutableListOf<PendingResumeCommand>()
        val balPendingIntentCommands = mutableListOf<PendingResumeCommand>()
        val balNotifications = mutableListOf<PendingResumeCommand>()
        val playbackStates = mutableListOf<PlaybackStateCompat>()
        val publishedMetadata = mutableListOf<MediaMetadataCompat>()
        val publishedQueues = mutableListOf<List<MediaSessionCompat.QueueItem>>()
        val publishedQueueTitles = mutableListOf<String>()
        val grantedUris = mutableListOf<Pair<String, Uri>>()
        val notifiedChildParents = mutableListOf<String>()
        var stopSelfCount: Int = 0
        var customCallFactory: Call.Factory? = null
        var connectivitySnapshot: ArtworkConnectivitySnapshot? = ArtworkConnectivitySnapshot(
            hasInternetCapability = true,
            restrictBackgroundStatus = null,
            isMetered = false,
        )
        var actionLabelOverrides: Map<Int, String> = emptyMap()
        var quantityLabelOverrides: Map<Pair<Int, Int>, String> = emptyMap()
        var throwOnLabelLookup: Boolean = false
        var ownPackageNameOverride: String = "top.izuna.foliamajor.android"
        var ownUidOverride: Int = 10_001

        override fun isOnMainThread(): Boolean = true
        override fun currentElapsedRealtimeMs(): Long = elapsedRealtimeMs
        override fun submitStateSyncTask(task: Runnable): java.util.concurrent.Future<*>? {
            task.run()
            return null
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
        override fun resolveArtworkContentUri(file: File): Uri? = artworkContentUriResolver?.invoke(file)
        override fun grantArtworkUriReadPermission(clientPackageName: String, uri: Uri) {
            grantedUris.add(clientPackageName to uri)
        }
        override fun performLaunchHostForResume(mediaId: String?): Boolean {
            launchedMediaIds.add(mediaId)
            return launchHostResult
        }
        override fun performLaunchHostForResume(pending: PendingResumeCommand): Boolean {
            launchedPendingCommands.add(pending)
            launchedMediaIds.add(pending.mediaId)
            return launchHostResult
        }
        override fun createBalResumePendingIntent(mediaId: String?): PendingIntent? = null
        override fun createBalResumePendingIntent(pending: PendingResumeCommand): PendingIntent? {
            balPendingIntentCommands.add(pending)
            return null
        }
        override fun buildBalResumeFallbackNotification(
            pending: PendingResumeCommand,
            resumePendingIntent: PendingIntent?,
        ): Notification {
            balNotifications.add(pending)
            return Notification()
        }
        override fun performBuildNotification(): Notification = Notification()
        override fun performStartForeground(notification: Notification) {}
        override fun performStopForeground() {}
        override fun performDetachForeground() {}
        override fun performNotify(notification: Notification) {}
        override fun performCancelNotification() {}
        override fun performStopSelf() {
            stopSelfCount++
        }
        override fun performSetMetadata(metadata: MediaMetadataCompat) {
            publishedMetadata.add(metadata)
        }
        override fun performSetPlaybackState(state: PlaybackStateCompat) {
            playbackStates.add(state)
        }
        override fun performSetMediaSessionActive(active: Boolean) {}
        override fun performSetQueue(queue: List<MediaSessionCompat.QueueItem>) {
            publishedQueues.add(queue)
        }
        override fun performSetQueueTitle(title: CharSequence) {
            publishedQueueTitles.add(title.toString())
        }
        override fun performNotifyChildrenChanged(parentId: String) {
            notifiedChildParents.add(parentId)
        }
        override fun artworkCallFactory(): Call.Factory = customCallFactory ?: super.artworkCallFactory()
        override fun readArtworkConnectivitySnapshot(): ArtworkConnectivitySnapshot? = connectivitySnapshot
        override fun ownPackageNameForBrowser(): String? = ownPackageNameOverride
        override fun ownUidForBrowser(): Int = ownUidOverride
        override fun hasPlatformSignatureForBrowser(clientPackageName: String): Boolean = false
        override fun resolveActionLabel(resId: Int, fallback: String): String {
            if (throwOnLabelLookup) return fallback
            return actionLabelOverrides[resId] ?: fallback
        }
        override fun resolveQuantityLabel(resId: Int, quantity: Int, fallback: String): String {
            if (throwOnLabelLookup) return fallback
            return quantityLabelOverrides[resId to quantity] ?: fallback
        }
        override fun decodeSampledArtwork(bytes: ByteArray): Bitmap? = null
    }

    private class RecordingIntent : Intent() {
        private var recordedAction: String? = null
        private val stringExtras = LinkedHashMap<String, String?>()
        private val boolExtras = LinkedHashMap<String, Boolean>()
        private val longExtras = LinkedHashMap<String, Long>()
        private val intExtras = LinkedHashMap<String, Int>()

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
        override fun getBooleanExtra(name: String, defaultValue: Boolean): Boolean = boolExtras[name] ?: defaultValue
        override fun putExtra(name: String, value: Long): Intent {
            longExtras[name] = value
            return this
        }
        override fun getLongExtra(name: String, defaultValue: Long): Long = longExtras[name] ?: defaultValue
        override fun putExtra(name: String, value: Int): Intent {
            intExtras[name] = value
            return this
        }
        override fun getIntExtra(name: String, defaultValue: Int): Int = intExtras[name] ?: defaultValue
    }

    @Test
    fun supportedPlaybackActionsAndPlaybackStateIncludeActionPlayFromSearch() {
        assertTrue(
            (MediaPlaybackService.SUPPORTED_PLAYBACK_ACTIONS and PlaybackStateCompat.ACTION_PLAY_FROM_SEARCH) != 0L,
        )
        val service = HarnessService()
        val state = service.buildPlaybackState()
        assertTrue((state.actions and PlaybackStateCompat.ACTION_PLAY_FROM_SEARCH) != 0L)
    }

    @Test
    fun onPlayFromSearchRoutesEmptyQueryToPlayLocalMatchToPlayFromMediaIdAndMissToPlayFromSearch() {
        val previousActionListener = MediaPlaybackService.actionListener
        val previousSearchListener = MediaPlaybackService.searchActionListener
        val previousReady = MediaPlaybackService.frontendBridgeReady
        val previousPending = MediaPlaybackService.pendingResumeCommand
        try {
            MediaPlaybackService.frontendBridgeReady = true
            MediaPlaybackService.pendingResumeCommand = null
            val store = RecentPlaybackStore(InMemoryRecentStorage())
            store.recordState(
                MediaPlaybackStateSnapshot(
                    title = "Clair de Lune",
                    artist = "Debussy",
                    album = "Suite bergamasque",
                    coverUrl = "",
                    isPlaying = false,
                    durationMs = 300_000L,
                    positionMs = 0L,
                    mediaId = "netease:202",
                ),
            )
            val service = HarnessService().apply {
                testRecentStore = store
            }

            val dispatchedActions = mutableListOf<Pair<String, String?>>()
            val dispatchedSearches = mutableListOf<VoiceSearchRequest>()
            MediaPlaybackService.actionListener = { action, _, mediaId ->
                dispatchedActions.add(action to mediaId)
            }
            MediaPlaybackService.searchActionListener = { req ->
                dispatchedSearches.add(req)
            }

            val callback = service.createMediaSessionCallback()

            // 1. Blank query -> play
            callback.onPlayFromSearch("   ", null)
            assertEquals(listOf("play" to null), dispatchedActions)
            assertTrue(dispatchedSearches.isEmpty())

            // 2. Local recent match -> playFromMediaId
            callback.onPlayFromSearch("clair de lune", null)
            assertEquals(listOf("play" to null, "playFromMediaId" to "netease:202"), dispatchedActions)
            assertTrue(dispatchedSearches.isEmpty())

            // 3. Miss -> playFromSearch with structured request
            callback.onPlayFromSearch("Bohemian Rhapsody", null)
            assertEquals(1, dispatchedSearches.size)
            assertEquals("Bohemian Rhapsody", dispatchedSearches.first().query)
        } finally {
            MediaPlaybackService.actionListener = previousActionListener
            MediaPlaybackService.searchActionListener = previousSearchListener
            MediaPlaybackService.frontendBridgeReady = previousReady
            MediaPlaybackService.pendingResumeCommand = previousPending
        }
    }

    @Test
    fun coldStartPlayFromSearchStagesCommandAndEntersBalFallbackOnFailureWithoutStopSelf() {
        val previousActionListener = MediaPlaybackService.actionListener
        val previousSearchListener = MediaPlaybackService.searchActionListener
        val previousReady = MediaPlaybackService.frontendBridgeReady
        val previousPending = MediaPlaybackService.pendingResumeCommand
        try {
            MediaPlaybackService.actionListener = null
            MediaPlaybackService.searchActionListener = null
            MediaPlaybackService.frontendBridgeReady = false
            MediaPlaybackService.pendingResumeCommand = null

            val service = HarnessService().apply {
                launchHostResult = false
            }
            service.createMediaSessionCallback().onPlayFromSearch("Nujabes Aruarian Dance", null)

            val staged = MediaPlaybackService.pendingResumeCommand
            assertNotNull(staged)
            assertEquals("playFromSearch", staged?.action)
            assertEquals("Nujabes Aruarian Dance", staged?.query)
            assertEquals(1, service.balNotifications.size)
            assertEquals("playFromSearch", service.balNotifications.first().action)
            assertEquals(0, service.stopSelfCount)
            assertEquals(PlaybackStateCompat.STATE_ERROR, service.playbackStates.last().state)
        } finally {
            MediaPlaybackService.actionListener = previousActionListener
            MediaPlaybackService.searchActionListener = previousSearchListener
            MediaPlaybackService.frontendBridgeReady = previousReady
            MediaPlaybackService.pendingResumeCommand = previousPending
        }
    }

    @Test
    fun foliaPluginSerializesPlayFromSearchWithJsonObjectEscapingAndColdStartBuffer() {
        val previousPending = MediaPlaybackService.pendingResumeCommand
        val previousReady = MediaPlaybackService.frontendBridgeReady
        try {
            MediaPlaybackService.pendingResumeCommand = null
            MediaPlaybackService.frontendBridgeReady = false

            val plugin = FoliaAndroidPlugin()
            val trickyQuery = "Queen's \"Don't Stop Me Now\" \\ \n </script>"
            plugin.dispatchMediaAction(
                action = "playFromSearch",
                positionMs = null,
                query = trickyQuery,
                title = "Don't Stop Me Now",
                artist = "Queen",
            )

            // Script must safely serialize via JSONObject (no raw unescaped newlines/quotes breaking JS)
            val script = FoliaAndroidPlugin.buildMediaActionDispatchScript(
                action = "playFromSearch",
                positionMs = null,
                seq = 77L,
                query = trickyQuery,
                title = "Don't Stop Me Now",
                artist = "Queen",
            )
            assertTrue(script.contains("\"action\":\"playFromSearch\""))
            assertTrue(script.contains("\"artist\":\"Queen\""))
            assertFalse("Dispatch script must not contain raw unescaped newline", script.contains("\n"))

            val consumed = plugin.markMediaBridgeReadyAndConsumePending()
            assertNotNull(consumed)
            assertEquals("playFromSearch", consumed?.getString("action"))
            assertEquals(trickyQuery, consumed?.getString("query"))
            assertEquals("Don't Stop Me Now", consumed?.getString("title"))
            assertEquals("Queen", consumed?.getString("artist"))
            assertNull(plugin.markMediaBridgeReadyAndConsumePending())
        } finally {
            MediaPlaybackService.pendingResumeCommand = previousPending
            MediaPlaybackService.frontendBridgeReady = previousReady
        }
    }

    @Test
    fun browseRootChildrenUseLocalizedLabelsAndPluralsWithSafeFallback() {
        val store = RecentPlaybackStore(InMemoryRecentStorage())
        store.recordState(
            MediaPlaybackStateSnapshot(
                title = "Track 1",
                artist = "Artist 1",
                album = "Album 1",
                coverUrl = "",
                isPlaying = false,
                durationMs = 180_000L,
                positionMs = 0L,
                mediaId = "netease:1",
                queue = listOf(
                    RecentPlaybackTrack("netease:1", "Track 1", "Artist 1", "Album 1", "", 180_000L, 0L, true),
                    RecentPlaybackTrack("netease:2", "Track 2", "Artist 2", "Album 2", "", 180_000L, 0L, true),
                ),
            ),
        )

        val localizedService = HarnessService().apply {
            testRecentStore = store
            actionLabelOverrides = mapOf(
                R.string.media_browse_recently_played to "最近播放",
                R.string.media_queue_title to "播放队列",
            )
            quantityLabelOverrides = mapOf(
                (R.plurals.media_browse_track_count to 1) to "1 首曲目",
                (R.plurals.media_browse_track_count to 2) to "2 首曲目",
            )
        }
        val zhSpecs = localizedService.buildBrowseChildrenSpecs(MediaBrowserAccessPolicy.MEDIA_ROOT_BROWSABLE)
        assertEquals(2, zhSpecs.size)
        assertEquals("最近播放", zhSpecs[0].title)
        assertEquals("Track 1", zhSpecs[0].subtitle)
        assertEquals("播放队列", zhSpecs[1].title)
        assertEquals("2 首曲目", zhSpecs[1].subtitle)

        // Fallback when resource resolution throws / is unavailable
        val fallbackService = HarnessService().apply {
            testRecentStore = store
            throwOnLabelLookup = true
        }
        val fallbackSpecs = fallbackService.buildBrowseChildrenSpecs(MediaBrowserAccessPolicy.MEDIA_ROOT_BROWSABLE)
        assertEquals("Recently Played", fallbackSpecs[0].title)
        assertEquals("Track 1", fallbackSpecs[0].subtitle)
        assertEquals("Up Next", fallbackSpecs[1].title)
        assertEquals("2 tracks", fallbackSpecs[1].subtitle)
    }

    @Test
    fun queueArtworkPrefetchRefreshesQueueAndTrustedPackagesReceiveProactiveAndOnGetRootGrants() {
        val tempRoot = Files.createTempDirectory("folia-avrcp-sync-test").toFile()
        try {
            val cache = MediaArtworkCache(tempRoot)
            val cover1 = "https://p1.music.126.net/track-1.jpg?param=600y600"
            val cover2 = "https://p1.music.126.net/track-2.jpg?param=600y600"
            val blockedCover = "http://insecure.example/cover.jpg"

            val requestedUrls = mutableListOf<String>()
            val service = HarnessService().apply {
                testRecentStore = RecentPlaybackStore(InMemoryRecentStorage())
                testArtworkCache = cache
                artworkContentUriResolver = { file ->
                    TestUri("content://top.izuna.foliamajor.android.fileprovider/media_artwork/${file.name}")
                }
                customCallFactory = Call.Factory { req ->
                    requestedUrls.add(req.url.toString())
                    FakeCall(req) {
                        Response.Builder()
                            .request(req)
                            .protocol(Protocol.HTTP_1_1)
                            .code(200)
                            .message("OK")
                            .body(ByteArray(32) { 9 }.toResponseBody("image/jpeg".toMediaType()))
                            .build()
                    }
                }
            }

            // 1. Metered network blocks background queue prefetch
            service.connectivitySnapshot = ArtworkConnectivitySnapshot(
                hasInternetCapability = true,
                restrictBackgroundStatus = null,
                isMetered = true,
            )
            val queue = listOf(
                RecentPlaybackTrack("netease:1", "Track 1", "Artist 1", "Album", cover1, 180_000L, 0L, true),
                RecentPlaybackTrack("netease:2", "Track 2", "Artist 2", "Album", cover2, 180_000L, 0L, true),
                RecentPlaybackTrack("netease:3", "Track 3", "Artist 3", "Album", blockedCover, 180_000L, 0L, true),
            )
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Track 1",
                    artist = "Artist 1",
                    album = "Album",
                    coverUrl = cover1,
                    isPlaying = true,
                    durationMs = 180_000L,
                    positionMs = 5_000L,
                    mediaId = "netease:1",
                    queue = queue,
                ),
            )
            assertFalse("Metered network must not prefetch adjacent queue artwork", requestedUrls.contains(cover2))
            assertFalse("Non-HTTPS URL must never be prefetched", requestedUrls.contains(blockedCover))

            // 2. Active queue item ID matches current track
            val stateWithActiveId = service.buildPlaybackState()
            assertEquals(
                service.publishedQueues.last().first().queueId,
                stateWithActiveId.activeQueueItemId,
            )

            // 3. Unmetered network allows adjacent queue prefetch, caches artwork, refreshes queue signature & notifies children
            val queuesBeforePrefetch = service.publishedQueues.size
            val notifyCountBeforePrefetch = service.notifiedChildParents.size
            service.connectivitySnapshot = ArtworkConnectivitySnapshot(
                hasInternetCapability = true,
                restrictBackgroundStatus = null,
                isMetered = false,
            )
            service.prefetchAdjacentQueueArtwork(queue, "netease:1")
            assertTrue("Adjacent track cover2 should be prefetched", requestedUrls.contains(cover2))
            assertFalse("Blocked HTTP cover must never be prefetched", requestedUrls.contains(blockedCover))
            assertTrue("Prefetched artwork must trigger queue refresh", service.publishedQueues.size > queuesBeforePrefetch)
            assertTrue(
                "Queue artwork refresh must notify MediaBrowserServiceCompat children",
                service.notifiedChildParents.size > notifyCountBeforePrefetch,
            )
            assertTrue(
                service.notifiedChildParents.containsAll(
                    listOf(
                        MediaBrowserAccessPolicy.MEDIA_ROOT_BROWSABLE,
                        MediaBrowserAccessPolicy.MEDIA_ROOT_RECENT,
                        MediaBrowserAccessPolicy.MEDIA_NODE_RECENT,
                        MediaBrowserAccessPolicy.MEDIA_NODE_QUEUE,
                    ),
                ),
            )

            // 4. Proactive trusted-package URI grants occurred during headless queue sync
            val grantedPackages = service.grantedUris.map { it.first }.toSet()
            assertTrue(grantedPackages.contains("com.android.systemui"))
            assertTrue(grantedPackages.contains("com.android.bluetooth"))
            assertTrue(grantedPackages.contains("com.google.android.projection.gearhead"))

            // 5. Current track metadata spec publishes content:// artworkUri (written to METADATA_KEY_ALBUM_ART_URI & METADATA_KEY_DISPLAY_ICON_URI)
            val cachedFile1 = cache.storeRemoteArtwork(cover1, ByteArray(24) { 3 }, "image/jpeg")
            assertNotNull(cachedFile1)
            val metadataCountBefore = service.publishedMetadata.size
            service.applyFetchedArtwork(cover1, null)
            assertTrue(service.publishedMetadata.size > metadataCountBefore)
            val expectedUri1 = "content://top.izuna.foliamajor.android.fileprovider/media_artwork/${cachedFile1!!.name}"
            assertEquals(expectedUri1, service.buildMediaMetadataSpec().artworkUri)

            // 6. onGetRoot approval immediately re-grants currently published metadata & queue artwork URIs
            service.grantedUris.clear()
            val root = service.onGetRoot("com.google.android.projection.gearhead", 10_999, Bundle())
            assertNotNull(root)
            val regrantedToAuto = service.grantedUris
                .filter { it.first == "com.google.android.projection.gearhead" }
                .map { it.second.toString() }
                .toSet()
            assertTrue(regrantedToAuto.contains(expectedUri1))
            assertTrue(regrantedToAuto.size >= 2)

            // Untrusted package is still rejected by onGetRoot and receives no grants
            service.grantedUris.clear()
            val untrustedRoot = service.onGetRoot("com.evil.untrusted", 10_888, Bundle())
            assertNull(untrustedRoot)
            assertTrue(service.grantedUris.isEmpty())
        } finally {
            tempRoot.deleteRecursively()
        }
    }

    @Test
    fun activeQueueItemIdFallsBackToUnknownIdWhenCurrentTrackIsNotInQueue() {
        val service = HarnessService()
        service.applyStateUpdate(
            MediaPlaybackStateSnapshot(
                title = "Standalone Track",
                artist = "Artist",
                album = "Album",
                coverUrl = "",
                isPlaying = false,
                durationMs = 120_000L,
                positionMs = 0L,
                mediaId = "netease:999",
                queue = listOf(
                    RecentPlaybackTrack("netease:1", "Other Track", "Artist", "Album", "", 120_000L, 0L, true),
                ),
            ),
        )
        assertEquals(MediaSessionCompat.QueueItem.UNKNOWN_ID.toLong(), service.buildPlaybackState().activeQueueItemId)
    }

    @Test
    fun boundedQueueJsonSurvivesIntentRoundTripWhenInMemoryHandoffIsClearedAndStripsDataCovers() {
        val queue = listOf(
            RecentPlaybackTrack(
                mediaId = "netease:1",
                title = "Track One",
                artist = "Artist One",
                album = "Album One",
                coverUrl = "https://p1.music.126.net/track-1.jpg?param=600y600",
                durationMs = 180_000L,
                positionMs = 0L,
                requiresNetwork = true,
            ),
            RecentPlaybackTrack(
                mediaId = "local:2",
                title = "Local Track",
                artist = "Local Artist",
                album = "Local Album",
                coverUrl = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/",
                durationMs = 200_000L,
                positionMs = 0L,
                requiresNetwork = false,
            ),
        )
        val serialized = MediaPlaybackService.serializeBoundedQueueForIntent(queue)
        assertNotNull(serialized)
        assertTrue(serialized!!.toByteArray(Charsets.UTF_8).size <= 32 * 1024)
        assertFalse("data: URI must be stripped from intent EXTRA_QUEUE_JSON", serialized.contains("data:image/"))

        val deserialized = MediaPlaybackService.deserializeBoundedQueueFromIntent(serialized)
        assertNotNull(deserialized)
        assertEquals(2, deserialized!!.size)
        assertEquals("netease:1", deserialized[0].mediaId)
        assertEquals("https://p1.music.126.net/track-1.jpg?param=600y600", deserialized[0].coverUrl)
        assertEquals("local:2", deserialized[1].mediaId)
        assertEquals("", deserialized[1].coverUrl)

        // End-to-end onStartCommand fallback when pendingQueueHandoff is cleared
        val service = HarnessService()
        val intent = RecordingIntent().apply {
            action = MediaPlaybackService.ACTION_UPDATE
            MediaPlaybackService.attachInternalCommandToken(this)
            putExtra("title", "Track One")
            putExtra("artist", "Artist One")
            putExtra("album", "Album One")
            putExtra("coverUrl", "")
            putExtra("mediaId", "netease:1")
            putExtra("isPlaying", true)
            putExtra("durationMs", 180_000L)
            putExtra("positionMs", 1_000L)
            putExtra(MediaPlaybackService.EXTRA_QUEUE_JSON, serialized)
        }
        service.onStartCommand(intent, 0, 1)
        assertTrue(service.publishedQueues.isNotEmpty())
        assertEquals(2, service.publishedQueues.last().size)
    }

    @Test
    fun coldStartPlayFromSearchPropagatesFullPayloadThroughLaunchIntentParserCoordinatorAndPlugin() {
        val previousActionListener = MediaPlaybackService.actionListener
        val previousSearchListener = MediaPlaybackService.searchActionListener
        val previousReady = MediaPlaybackService.frontendBridgeReady
        val previousPending = MediaPlaybackService.pendingResumeCommand
        val plugin = FoliaAndroidPlugin()
        try {
            MediaPlaybackService.actionListener = null
            MediaPlaybackService.searchActionListener = null
            MediaPlaybackService.frontendBridgeReady = false
            MediaPlaybackService.pendingResumeCommand = null

            val service = HarnessService().apply {
                launchHostResult = true
            }
            service.handleControlAction(
                rawAction = "playFromSearch",
                requestedSearch = VoiceSearchRequest(
                    query = "Nujabes Aruarian Dance",
                    mediaFocus = "vnd.android.cursor.item/audio",
                    title = "Aruarian Dance",
                    artist = "Nujabes",
                    album = "Samurai Champloo",
                ),
            )

            assertEquals(1, service.launchedPendingCommands.size)
            val launched = service.launchedPendingCommands.single()
            assertEquals("playFromSearch", launched.action)
            assertEquals("Nujabes Aruarian Dance", launched.query)
            assertEquals("Aruarian Dance", launched.searchTitle)
            assertEquals("Nujabes", launched.searchArtist)
            assertEquals("Samurai Champloo", launched.searchAlbum)

            // Verify cold-start Intent carries normalized voice search extras
            val spec = service.buildColdStartResumeIntentSpec(launched)
            val recordedIntent = MediaNotificationBuilder.applyColdStartResumeIntentSpec(RecordingIntent(), spec)
            assertEquals("", recordedIntent.getStringExtra(MediaPlaybackService.EXTRA_COLD_START_RESUME_MEDIA_ID))
            assertEquals("Nujabes Aruarian Dance", recordedIntent.getStringExtra(MediaPlaybackService.EXTRA_COLD_START_RESUME_QUERY))
            assertEquals("vnd.android.cursor.item/audio", recordedIntent.getStringExtra(MediaStore.EXTRA_MEDIA_FOCUS))
            assertEquals("Aruarian Dance", recordedIntent.getStringExtra(MediaStore.EXTRA_MEDIA_TITLE))
            assertEquals("Nujabes", recordedIntent.getStringExtra(MediaStore.EXTRA_MEDIA_ARTIST))
            assertEquals("Samurai Champloo", recordedIntent.getStringExtra(MediaStore.EXTRA_MEDIA_ALBUM))

            // Simulate MainActivity.onCreate() parsing Intent and immediately delivering to loaded plugin while mediaBridgeReady == false
            val coordinator = MainActivityPendingHandoffCoordinator(MainActivityIntentState())
            coordinator.handleIncomingIntent(
                input = IncomingIntentInput(
                    action = "android.intent.action.MAIN",
                    coldStartResumeMediaId = recordedIntent.getStringExtra(MediaPlaybackService.EXTRA_COLD_START_RESUME_MEDIA_ID),
                    coldStartResumeQuery = recordedIntent.getStringExtra(MediaPlaybackService.EXTRA_COLD_START_RESUME_QUERY),
                    hasColdStartResumeExtra = true,
                    mediaFocus = recordedIntent.getStringExtra(MediaStore.EXTRA_MEDIA_FOCUS),
                    mediaTitle = recordedIntent.getStringExtra(MediaStore.EXTRA_MEDIA_TITLE),
                    mediaArtist = recordedIntent.getStringExtra(MediaStore.EXTRA_MEDIA_ARTIST),
                    mediaAlbum = recordedIntent.getStringExtra(MediaStore.EXTRA_MEDIA_ALBUM),
                ),
                isPluginReady = true,
                isWebViewLoaded = false,
                nextSeq = { 1L },
                onClearConsumedIntent = {},
                onDeliverOAuthImmediately = {},
                onDeliverVerificationImmediately = {},
                onDeliverExternalIntentImmediately = {},
                onDeliverColdStartMediaResumeRequestImmediately = { resume ->
                    plugin.handleColdStartMediaResume(resume)
                },
            )

            // Frontend bridge notifies ready -> must receive playFromSearch with full fields, never degraded to "play"
            val consumed = plugin.markMediaBridgeReadyAndConsumePending()
            assertNotNull(consumed)
            assertEquals("playFromSearch", consumed?.getString("action"))
            assertEquals("Nujabes Aruarian Dance", consumed?.getString("query"))
            assertEquals("vnd.android.cursor.item/audio", consumed?.getString("mediaFocus"))
            assertEquals("Aruarian Dance", consumed?.getString("title"))
            assertEquals("Nujabes", consumed?.getString("artist"))
            assertEquals("Samurai Champloo", consumed?.getString("album"))
        } finally {
            MediaPlaybackService.actionListener = previousActionListener
            MediaPlaybackService.searchActionListener = previousSearchListener
            MediaPlaybackService.frontendBridgeReady = previousReady
            MediaPlaybackService.pendingResumeCommand = previousPending
            plugin.aiExecutor.shutdownNow()
            plugin.pluginIoExecutor.shutdownNow()
            plugin.stagedExportExecutor.shutdownNow()
        }
    }

    @Test
    fun balFallbackPlayFromSearchPassesFullCommandToPendingIntentAndShowsSearchTitleOverRecentTrack() {
        val previousActionListener = MediaPlaybackService.actionListener
        val previousSearchListener = MediaPlaybackService.searchActionListener
        val previousReady = MediaPlaybackService.frontendBridgeReady
        val previousPending = MediaPlaybackService.pendingResumeCommand
        try {
            MediaPlaybackService.actionListener = null
            MediaPlaybackService.searchActionListener = null
            MediaPlaybackService.frontendBridgeReady = false
            MediaPlaybackService.pendingResumeCommand = null

            val store = RecentPlaybackStore(InMemoryRecentStorage())
            store.recordState(
                MediaPlaybackStateSnapshot(
                    title = "Previously Played Song",
                    artist = "Old Artist",
                    album = "Old Album",
                    coverUrl = "",
                    isPlaying = false,
                    durationMs = 180_000L,
                    positionMs = 0L,
                    mediaId = "netease:old-1",
                ),
            )
            val service = HarnessService().apply {
                testRecentStore = store
                launchHostResult = false
            }

            service.handleControlAction(
                rawAction = "playFromSearch",
                requestedSearch = VoiceSearchRequest(
                    query = "Bohemian Rhapsody",
                    mediaFocus = "vnd.android.cursor.item/audio",
                    title = "Bohemian Rhapsody",
                    artist = "Queen",
                ),
            )

            assertEquals(1, service.balPendingIntentCommands.size)
            val balPending = service.balPendingIntentCommands.single()
            assertEquals("playFromSearch", balPending.action)
            assertEquals("Bohemian Rhapsody", balPending.query)
            assertEquals("Queen", balPending.searchArtist)

            val spec = service.buildBalResumeFallbackNotificationSpec(balPending, hasResumePendingIntent = true)
            assertEquals("Bohemian Rhapsody", spec.title)
        } finally {
            MediaPlaybackService.actionListener = previousActionListener
            MediaPlaybackService.searchActionListener = previousSearchListener
            MediaPlaybackService.frontendBridgeReady = previousReady
            MediaPlaybackService.pendingResumeCommand = previousPending
        }
    }
}
