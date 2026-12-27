package top.izuna.foliamajor.android.media

import android.net.TestUri
import androidx.media.TestMediaBrowserResult
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.R
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.FutureTask
import java.util.concurrent.RejectedExecutionException

// MediaBrowserTreeBuilder 的独立轻量 JVM 单元测试，覆盖根节点权限、浏览节点、URI 授权/补授权、队列去重与异步单次交付。

class MediaBrowserTreeBuilderTest {

    private class InMemoryRecentPlaybackStorage : RecentPlaybackStorage {
        private var raw: String? = null
        override fun read(): String? = raw
        override fun write(rawJson: String) {
            this.raw = rawJson
        }

        override fun clear() {
            raw = null
        }
    }

    @Test
    fun resolveBrowserRootEnforcesAccessPolicyAndRecentHint() {
        val builder = MediaBrowserTreeBuilder(
            ownPackageName = { "top.izuna.foliamajor.android" },
            ownUid = { 10050 },
            hasPlatformSignature = { it == "com.android.systemui" },
            recentPlaybackStore = { null },
            mediaArtworkCache = { null },
            resolveArtworkContentUri = { null },
            grantArtworkUriReadPermission = { _, _ -> },
            resolveActionLabel = { _, fallback -> fallback },
            resolveQuantityLabel = { _, _, fallback -> fallback },
        )

        val ownRecent = builder.resolveBrowserRoot("top.izuna.foliamajor.android", 10050, isRecentHint = true)
        assertEquals(MediaBrowserAccessPolicy.MEDIA_ROOT_RECENT, ownRecent?.rootId)
        assertEquals(true, ownRecent?.isRecent)

        val systemUiBrowsable = builder.resolveBrowserRoot("com.android.systemui", 1000, isRecentHint = false)
        assertEquals(MediaBrowserAccessPolicy.MEDIA_ROOT_BROWSABLE, systemUiBrowsable?.rootId)
        assertEquals(false, systemUiBrowsable?.isRecent)

        val untrusted = builder.resolveBrowserRoot("com.untrusted.scraper", 10999, isRecentHint = false)
        assertNull(untrusted)
    }

    @Test
    fun buildBrowseChildrenSpecsUsesLocalizedAndPluralLabels() {
        val store = RecentPlaybackStore(InMemoryRecentPlaybackStorage())
        store.recordState(
            MediaPlaybackStateSnapshot(
                title = "Current Track",
                artist = "Singer",
                album = "LP",
                coverUrl = "",
                isPlaying = true,
                durationMs = 200_000L,
                positionMs = 10_000L,
                mediaId = "track-1",
                queue = listOf(
                    RecentPlaybackTrack(mediaId = "track-1", title = "Current Track", artist = "Singer", album = "LP"),
                ),
                queueProvided = true,
            ),
        )

        val builder = MediaBrowserTreeBuilder(
            ownPackageName = { "top.izuna.foliamajor.android" },
            ownUid = { 10050 },
            hasPlatformSignature = { false },
            recentPlaybackStore = { store },
            mediaArtworkCache = { null },
            resolveArtworkContentUri = { null },
            grantArtworkUriReadPermission = { _, _ -> },
            resolveActionLabel = { resId, fallback ->
                when (resId) {
                    R.string.media_browse_recently_played -> "最近播放"
                    R.string.media_queue_title -> "待播队列"
                    else -> fallback
                }
            },
            resolveQuantityLabel = { _, qty, _ -> "$qty 首歌曲" },
        )

        val browsable = builder.buildBrowseChildrenSpecs(MediaBrowserAccessPolicy.MEDIA_ROOT_BROWSABLE)
        assertEquals(2, browsable.size)
        assertEquals("最近播放", browsable[0].title)
        assertEquals("Current Track", browsable[0].subtitle)
        assertTrue(browsable[0].browsable)
        assertFalse(browsable[0].playable)
        assertEquals("待播队列", browsable[1].title)
        assertEquals("1 首歌曲", browsable[1].subtitle)

        val queueNodes = builder.buildBrowseChildrenSpecs(MediaBrowserAccessPolicy.MEDIA_NODE_QUEUE)
        assertEquals(1, queueNodes.size)
        assertEquals("track-1", queueNodes[0].mediaId)
        assertTrue(queueNodes[0].playable)
    }

    @Test
    fun sessionQueueSyncDeduplicatesAndOnGetRootRegrantsPublishedArtworkUris() {
        val tempDir = Files.createTempDirectory("media_browser_tree_test").toFile()
        try {
            val cache = MediaArtworkCache(tempDir)
            val coverUrl1 = "https://p1.music.126.net/track1.jpg"
            val coverUrl2 = "https://p1.music.126.net/track2.jpg"
            val file1 = cache.storeRemoteArtwork(coverUrl1, byteArrayOf(1, 2, 3), "image/jpeg")
            val file2 = cache.storeRemoteArtwork(coverUrl2, byteArrayOf(4, 5, 6), "image/jpeg")
            assertNotNull(file1)
            assertNotNull(file2)

            val granted = CopyOnWriteArrayList<Pair<String, String>>()
            val builder = MediaBrowserTreeBuilder(
                ownPackageName = { "top.izuna.foliamajor.android" },
                ownUid = { 10050 },
                hasPlatformSignature = { it == "com.android.systemui" || it == "com.google.android.projection.gearhead" },
                recentPlaybackStore = { null },
                mediaArtworkCache = { cache },
                resolveArtworkContentUri = { file -> TestUri("content://folia.fileprovider/${file.name}") },
                grantArtworkUriReadPermission = { pkg, uri -> granted.add(pkg to uri.toString()) },
                resolveActionLabel = { _, fallback -> fallback },
                resolveQuantityLabel = { _, _, fallback -> fallback },
            )

            val tracks = listOf(
                RecentPlaybackTrack(mediaId = "m1", title = "T1", artist = "A1", album = "Al1", coverUrl = coverUrl1),
                RecentPlaybackTrack(mediaId = "m2", title = "T2", artist = "A2", album = "Al2", coverUrl = coverUrl2),
            )

            val firstSync = builder.buildSessionQueueIfChanged(tracks)
            assertNotNull(firstSync)
            assertEquals(2, firstSync!!.queueItems.size)
            assertEquals("m1", firstSync.queueItemIdToMediaId[1L])
            assertEquals("m2", firstSync.queueItemIdToMediaId[2L])
            assertTrue(granted.any { it.first == "com.android.systemui" && it.second.endsWith(file1!!.name) })

            // Identical queue is deduplicated unless forced.
            assertNull(builder.buildSessionQueueIfChanged(tracks))
            assertNotNull(builder.buildSessionQueueIfChanged(tracks, force = true))

            // Resolve metadata URI and verify onGetRoot regrants both metadata & queue URIs to the connecting browser.
            val metadataUri = builder.resolveCurrentTrackArtworkUri(
                currentCoverUrl = coverUrl1,
                currentMediaId = "m1",
                currentTitle = "T1",
                currentArtist = "A1",
                currentAlbum = "Al1",
            )
            assertTrue(metadataUri.endsWith(file1!!.name))

            granted.clear()
            val root = builder.onGetRoot("com.google.android.projection.gearhead", 10100, rootHints = null)
            assertNotNull(root)
            assertEquals(MediaBrowserAccessPolicy.MEDIA_ROOT_BROWSABLE, root!!.rootId)
            val regrantedUris = granted.filter { it.first == "com.google.android.projection.gearhead" }.map { it.second }.toSet()
            assertEquals(2, regrantedUris.size)
            assertTrue(regrantedUris.any { it.endsWith(file1.name) })
            assertTrue(regrantedUris.any { it.endsWith(file2!!.name) })
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun loadChildrenAsyncDeliversOnceOnDestroyedAndRejectedExecutor() {
        val builder = MediaBrowserTreeBuilder(
            ownPackageName = { "top.izuna.foliamajor.android" },
            ownUid = { 10050 },
            hasPlatformSignature = { false },
            recentPlaybackStore = { null },
            mediaArtworkCache = { null },
            resolveArtworkContentUri = { null },
            grantArtworkUriReadPermission = { _, _ -> },
            resolveActionLabel = { _, fallback -> fallback },
            resolveQuantityLabel = { _, _, fallback -> fallback },
        )

        // Rejected executor still delivers empty list once without throwing.
        val rejectedResult = TestMediaBrowserResult()
        builder.loadChildrenAsync(
            parentId = MediaBrowserAccessPolicy.MEDIA_ROOT_BROWSABLE,
            callerPkg = "com.android.systemui",
            result = rejectedResult,
            isDestroyed = { false },
            submitTask = { throw RejectedExecutionException("full") },
        )
        assertEquals(1, rejectedResult.detachCount)
        assertEquals(1, rejectedResult.sendResultCount)
        assertTrue(rejectedResult.deliveredItems.orEmpty().isEmpty())

        // Destroyed service short-circuits without submitting task.
        var submitted = false
        val destroyedResult = TestMediaBrowserResult()
        builder.loadChildrenAsync(
            parentId = MediaBrowserAccessPolicy.MEDIA_ROOT_BROWSABLE,
            callerPkg = "com.android.systemui",
            result = destroyedResult,
            isDestroyed = { true },
            submitTask = { task ->
                submitted = true
                FutureTask(task, null)
            },
        )
        assertFalse(submitted)
        assertEquals(1, destroyedResult.detachCount)
        assertEquals(1, destroyedResult.sendResultCount)
    }
}
