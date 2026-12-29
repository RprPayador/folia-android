package top.izuna.foliamajor.android

import okhttp3.Request
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import top.izuna.foliamajor.android.local.ExternalAudioStageResult
import top.izuna.foliamajor.android.local.ExternalAudioStagingStore
import top.izuna.foliamajor.android.local.ExtractedExternalAudioMetadata
import top.izuna.foliamajor.android.media.MediaArtworkCache
import java.io.ByteArrayInputStream
import java.io.File
import java.net.ServerSocket
import java.nio.charset.StandardCharsets
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

class NativeCacheCleanupTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun skipsChromiumWebViewDirectoriesAndDeletesAppOwnedEntries() {
        val cacheDir = tempFolder.newFolder("app-cache")
        val chromiumDirs = listOf(
            "WebView",
            "org.chromium.android_webview",
            "Cache",
            "Code Cache",
            "GPUCache",
            "GrShaderCache",
            "GraphiteDawnCache",
            "ShaderCache",
        )

        val preservedFiles = chromiumDirs.map { name ->
            val dir = File(cacheDir, name).apply { mkdirs() }
            File(dir, "live_entry.bin").apply { writeText("chromium-live-data") }
        }

        val appTempFile = File(cacheDir, "temp_cover.jpg").apply { writeText("temp-image") }
        val appSubDir = File(cacheDir, "folia_exports").apply { mkdirs() }
        val appSubFile = File(appSubDir, "export.json").apply { writeText("{}") }
        // A regular file named like a Chromium dir is app-owned (not a Chromium cache directory).
        val appFileNamedCache = File(cacheDir, "Cache.tmp").apply { writeText("tmp") }

        FoliaAndroidPlugin.clearAppOwnedCacheDirectory(cacheDir)

        for (file in preservedFiles) {
            assertTrue("Expected Chromium cache file to be preserved: ${file.path}", file.exists())
            assertTrue(
                "Expected Chromium directory to be recognized: ${file.parentFile?.name}",
                FoliaAndroidPlugin.isChromiumWebViewCacheDirectory(file.parentFile!!),
            )
        }
        assertFalse("Expected app temp file to be deleted", appTempFile.exists())
        assertFalse("Expected app subdirectory to be deleted", appSubDir.exists())
        assertFalse("Expected nested app file to be deleted", appSubFile.exists())
        assertFalse("Expected app temp file Cache.tmp to be deleted", appFileNamedCache.exists())
        assertTrue("Expected root cacheDir to remain", cacheDir.exists())
    }

    @Test
    fun preservesSharedCoverHttpCacheDirectoryAndDeletesSameNamedRegularFile() {
        val cacheDir = tempFolder.newFolder("app-cache-cover-protected")
        val coverCacheDir = File(cacheDir, FoliaHttpClients.COVER_CACHE_DIR_NAME).apply { mkdirs() }
        val journalFile = File(coverCacheDir, "journal").apply { writeText("libcore.io.DiskLruCache\n") }
        val appTempFile = File(cacheDir, "temp.bin").apply { writeText("temp") }
        val appSubDir = File(cacheDir, "misc_cache").apply { mkdirs() }
        File(appSubDir, "item.dat").apply { writeText("data") }

        assertTrue(FoliaAndroidPlugin.isProtectedCacheDirectory(coverCacheDir))
        assertFalse(FoliaAndroidPlugin.isChromiumWebViewCacheDirectory(coverCacheDir))

        FoliaAndroidPlugin.clearAppOwnedCacheDirectory(cacheDir)

        assertTrue("Expected cover HTTP cache directory to be preserved", coverCacheDir.exists())
        assertTrue("Expected cover HTTP cache journal to be preserved", journalFile.exists())
        assertFalse("Expected app temp file to be deleted", appTempFile.exists())
        assertFalse("Expected app subdirectory to be deleted", appSubDir.exists())

        // A regular file named folia-cover-http-cache must not be exempted.
        val fileCacheRoot = tempFolder.newFolder("app-cache-cover-file")
        val sameNamedFile = File(fileCacheRoot, FoliaHttpClients.COVER_CACHE_DIR_NAME).apply {
            writeText("not-a-directory")
        }
        assertFalse(FoliaAndroidPlugin.isProtectedCacheDirectory(sameNamedFile))

        FoliaAndroidPlugin.clearAppOwnedCacheDirectory(fileCacheRoot)

        assertFalse("Expected regular file with cover cache dir name to be deleted", sameNamedFile.exists())
    }

    @Test
    fun activeOkHttpCoverCacheRemainsWritableAndHittableAfterNativeCacheCleanup() {
        val cacheDir = tempFolder.newFolder("app-cache-okhttp-live")
        val coverCacheDir = File(cacheDir, FoliaHttpClients.COVER_CACHE_DIR_NAME)
        val coverClient = FoliaHttpClients.coverClientForDir(cacheDir)
        val payload = "cover-image-bytes-v1".toByteArray()
        val serverHits = AtomicInteger(0)
        val serverSocket = ServerSocket(0)
        val serverThread = Thread {
            try {
                while (!serverSocket.isClosed) {
                    val socket = serverSocket.accept()
                    socket.use { s ->
                        serverHits.incrementAndGet()
                        val reader = s.getInputStream().bufferedReader()
                        while (true) {
                            val line = reader.readLine() ?: break
                            if (line.isEmpty()) break
                        }
                        val header = (
                            "HTTP/1.1 200 OK\r\n" +
                                "Content-Type: image/jpeg\r\n" +
                                "Cache-Control: public, max-age=3600\r\n" +
                                "Content-Length: ${payload.size}\r\n" +
                                "Connection: close\r\n\r\n"
                            ).toByteArray()
                        val out = s.getOutputStream()
                        out.write(header)
                        out.write(payload)
                        out.flush()
                    }
                }
            } catch (_: Exception) {
                // Server closed at end of test
            }
        }.apply {
            isDaemon = true
            start()
        }

        try {
            val url = "http://127.0.0.1:${serverSocket.localPort}/cover.jpg"

            // Populate disk cache.
            coverClient.newCall(Request.Builder().url(url).get().build()).execute().use { res ->
                assertEquals(200, res.code)
                assertNotNull(res.networkResponse)
                assertEquals(payload.size, res.body!!.bytes().size)
            }
            assertEquals(1, serverHits.get())

            // Verify disk cache hit before cleanup.
            coverClient.newCall(Request.Builder().url(url).get().build()).execute().use { res ->
                assertEquals(200, res.code)
                assertNotNull("Expected disk cache hit before cleanup", res.cacheResponse)
                assertNull("Expected no network call on cache hit before cleanup", res.networkResponse)
                assertEquals(payload.size, res.body!!.bytes().size)
            }
            assertEquals(1, serverHits.get())

            // Simulate clearNativeCache: evict via OkHttp then clean app-owned cache entries.
            val staleTemp = File(cacheDir, "stale.tmp").apply { writeText("stale") }
            FoliaHttpClients.evictCoverCacheForDir(cacheDir)
            FoliaAndroidPlugin.clearAppOwnedCacheDirectory(cacheDir)

            assertFalse("Expected unrelated temp file to be deleted", staleTemp.exists())
            assertTrue("Expected live cover cache directory to remain", coverCacheDir.exists())
            assertTrue("Expected OkHttp DiskLruCache journal to remain", File(coverCacheDir, "journal").exists())

            // Old entry must have been evicted, so next fetch goes to network and re-populates cache.
            coverClient.newCall(Request.Builder().url(url).get().build()).execute().use { res ->
                assertEquals(200, res.code)
                assertNotNull("Expected network fetch after cache eviction", res.networkResponse)
                assertEquals(payload.size, res.body!!.bytes().size)
            }
            assertEquals(2, serverHits.get())

            // Subsequent fetch must hit disk cache again, proving the cache stayed healthy and writable.
            coverClient.newCall(Request.Builder().url(url).get().build()).execute().use { res ->
                assertEquals(200, res.code)
                assertNotNull("Expected disk cache hit after cleanup and repopulation", res.cacheResponse)
                assertNull("Expected zero upstream hits on post-cleanup cache hit", res.networkResponse)
                assertEquals(payload.size, res.body!!.bytes().size)
            }
            assertEquals(2, serverHits.get())
        } finally {
            serverSocket.close()
            serverThread.join(1_000)
            FoliaHttpClients.evictCoverCacheForDir(cacheDir)
        }
    }

    @Test
    fun evictCoverCacheForDirDeletesColdStartResidualDirectoryWhenUninitialized() {
        val coldCacheRoot = tempFolder.newFolder("app-cache-cold-start")
        val residualCoverDir = File(coldCacheRoot, FoliaHttpClients.COVER_CACHE_DIR_NAME).apply { mkdirs() }
        val residualEntry = File(residualCoverDir, "stale_entry.0").apply { writeText("old-session-cover") }
        val residualJournal = File(residualCoverDir, "journal").apply { writeText("old-journal") }

        assertTrue(residualEntry.exists())
        assertTrue(residualJournal.exists())

        FoliaHttpClients.evictCoverCacheForDir(coldCacheRoot)

        assertFalse("Expected cold-start residual cover cache dir to be removed", residualCoverDir.exists())
    }

    @Test
    fun handlesNullMissingAndEmptyCacheDirectoriesWithoutThrowing() {
        FoliaAndroidPlugin.clearAppOwnedCacheDirectory(null)

        val missingDir = File(tempFolder.root, "does-not-exist")
        assertFalse(missingDir.exists())
        FoliaAndroidPlugin.clearAppOwnedCacheDirectory(missingDir)

        val emptyDir = tempFolder.newFolder("empty-cache")
        FoliaAndroidPlugin.clearAppOwnedCacheDirectory(emptyDir)
        assertTrue(emptyDir.exists())
    }

    @Test
    fun preservesActivePendingAndRecentShareExportsWhileCleaningExpiredExports() {
        val cacheDir = tempFolder.newFolder("export-aware-cache")
        val nowMs = 20_000_000_000L
        val activePendingId = "activePending123"
        val inactivePendingId = "inactivePend456"

        val activePending = AndroidFileExportHelper.stagePendingExportBytes(cacheDir, activePendingId, byteArrayOf(1, 2, 3))
        val inactivePending = AndroidFileExportHelper.stagePendingExportBytes(cacheDir, inactivePendingId, byteArrayOf(4, 5, 6))

        val recentShare = AndroidFileExportHelper.stageCacheExportFile(cacheDir, "recent.zip", byteArrayOf(7, 8), "recentShareId01")
        recentShare.setLastModified(nowMs - 5L * 60L * 1000L) // 5 min ago (< 15 min window)
        recentShare.parentFile?.setLastModified(nowMs - 5L * 60L * 1000L)

        val expiredShare = AndroidFileExportHelper.stageCacheExportFile(cacheDir, "expired.zip", byteArrayOf(9, 10), "expiredShareId2")
        expiredShare.setLastModified(nowMs - 20L * 60L * 1000L) // 20 min ago (> 15 min window)
        expiredShare.parentFile?.setLastModified(nowMs - 20L * 60L * 1000L)

        FoliaAndroidPlugin.clearAppOwnedCacheDirectory(
            cacheDir = cacheDir,
            activePendingExportIds = setOf(activePendingId),
            nowMs = nowMs,
        )

        assertTrue("Active pending export file must be preserved", activePending.exists())
        assertFalse("Inactive pending export file must be deleted", inactivePending.exists())
        assertTrue("Share file within 15-minute protection window must be preserved", recentShare.exists())
        assertFalse("Share file past 15-minute protection window must be deleted", expiredShare.exists())
    }

    @Test
    fun preservesActiveExternalAudioStagedFilesWhileCleaningInactiveEntries() {
        val cacheDir = tempFolder.newFolder("external-audio-aware-cache")
        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = { ExtractedExternalAudioMetadata(durationMs = 120_000L, title = "Track") },
            coverExtractor = { null },
        )

        val active = (store.stageStream(
            sourceUri = "content://media/audio/active",
            displayName = "active.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("active-audio-bytes".toByteArray()) },
        ) as ExternalAudioStageResult.Success).entry

        val inactive = (store.stageStream(
            sourceUri = "content://media/audio/inactive",
            displayName = "inactive.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("inactive-audio-bytes".toByteArray()) },
        ) as ExternalAudioStageResult.Success).entry

        FoliaAndroidPlugin.clearAppOwnedCacheDirectory(
            cacheDir = cacheDir,
            activeExternalAudioIds = setOf(active.id),
        )

        val stagingDir = File(cacheDir, ExternalAudioStagingStore.STAGING_CACHE_SUBDIR)
        assertTrue("Active external audio staged file must be preserved", File(stagingDir, active.fileName).exists())
        assertFalse("Inactive external audio staged file must be deleted", File(stagingDir, inactive.fileName).exists())

        val reloadedStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = { ExtractedExternalAudioMetadata() },
            coverExtractor = { null },
        )
        assertNotNull("Active external audio entry must remain resolvable", reloadedStore.resolveStagedEntry(active.stagedUri))
        assertNull("Inactive external audio entry must be removed from index", reloadedStore.resolveStagedEntry(inactive.stagedUri))
    }

    @Test
    fun protectsEntireExternalAudioQueueAndReleasesWhenSwitchingAwayOrClearing() {
        val cacheDir = tempFolder.newFolder("external-audio-queue-cache")
        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = { ExtractedExternalAudioMetadata(durationMs = 120_000L, title = "Track") },
            coverExtractor = { null },
        )

        val batchProtectedIds = LinkedHashSet<String>()
        val queueEntries = (1..3).map { idx ->
            val entry = (store.stageStream(
                sourceUri = "content://media/audio/queue/$idx",
                displayName = "queue-$idx.mp3",
                mimeType = "audio/mpeg",
                openInputStream = { ByteArrayInputStream("queue-bytes-$idx".toByteArray()) },
                protectedIds = batchProtectedIds,
            ) as ExternalAudioStageResult.Success).entry
            batchProtectedIds.add(entry.id)
            entry
        }
        val staleEntry = (store.stageStream(
            sourceUri = "content://media/audio/stale/1",
            displayName = "stale.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("stale-bytes".toByteArray()) },
            protectedIds = batchProtectedIds,
        ) as ExternalAudioStageResult.Success).entry

        try {
            // 1) Importing a new batch protects all tracks in the batch.
            FoliaAndroidPlugin.setActiveExternalAudioIds(queueEntries.map { it.id })
            // 2) Receiving a partial sliding window updateMediaState still keeps the full batch protected.
            FoliaAndroidPlugin.updateActiveExternalAudioFromMediaState(
                activeMediaId = "local:android-external-audio:${queueEntries[0].stagedUri}",
                queueMediaIds = listOf(
                    "local:android-external-audio:${queueEntries[0].stagedUri}",
                    "local:android-external-audio:${queueEntries[1].stagedUri}",
                ),
            )

            FoliaAndroidPlugin.clearAppOwnedCacheDirectory(
                cacheDir = cacheDir,
                activeExternalAudioIds = FoliaAndroidPlugin.activeExternalAudioIdsSnapshot(),
            )

            val reloadedStore = ExternalAudioStagingStore(
                cacheDir = cacheDir,
                metadataExtractor = { ExtractedExternalAudioMetadata() },
                coverExtractor = { null },
            )
            for (entry in queueEntries) {
                assertNotNull(
                    "Protected external queue track ${entry.id} must survive cache cleanup",
                    reloadedStore.resolveStagedEntry(entry.stagedUri, touchLru = false),
                )
            }
            assertNull(
                "Unprotected external track must be deleted by cache cleanup",
                reloadedStore.resolveStagedEntry(staleEntry.stagedUri, touchLru = false),
            )

            // 3) Switching playback away to a non-external track releases the protected queue set.
            FoliaAndroidPlugin.updateActiveExternalAudioFromMediaState(
                activeMediaId = "netease:186016",
                queueMediaIds = listOf("netease:186016", "netease:186017"),
            )
            assertTrue(
                "Protected external audio IDs should be cleared when switching away from external audio",
                FoliaAndroidPlugin.activeExternalAudioIdsSnapshot().isEmpty(),
            )

            FoliaAndroidPlugin.clearAppOwnedCacheDirectory(
                cacheDir = cacheDir,
                activeExternalAudioIds = FoliaAndroidPlugin.activeExternalAudioIdsSnapshot(),
            )
            for (entry in queueEntries) {
                assertNull(
                    "Released external queue track ${entry.id} should be cleaned once no longer active",
                    reloadedStore.resolveStagedEntry(entry.stagedUri, touchLru = false),
                )
            }
        } finally {
            FoliaAndroidPlugin.clearActiveExternalAudioIds()
        }
    }

    @Test
    fun clearAppOwnedCacheDirectoryPreservesInFlightExternalAudioStagingAcrossInstances() {
        val cacheDir = tempFolder.newFolder("native-clear-inflight-external-audio")
        val existingStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = { ExtractedExternalAudioMetadata(durationMs = 100_000L, title = "Existing") },
            coverExtractor = { null },
        )
        val activeEntry = (existingStore.stageStream(
            sourceUri = "content://media/audio/active-existing",
            displayName = "active.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("active-existing-bytes".toByteArray()) },
        ) as ExternalAudioStageResult.Success).entry

        val incomingBytes = "inflight-external-audio-bytes".toByteArray(StandardCharsets.UTF_8)
        val enteredMetadata = CountDownLatch(1)
        val releaseMetadata = CountDownLatch(1)

        // Separate store instance (mirroring MainActivity's externalAudioStagingStore).
        val activityStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = {
                enteredMetadata.countDown()
                assertTrue(
                    "Timed out waiting to release metadata extraction",
                    releaseMetadata.await(5, TimeUnit.SECONDS),
                )
                ExtractedExternalAudioMetadata(durationMs = 180_000L, title = "Shared Track")
            },
            coverExtractor = { null },
        )

        val stageResultRef = AtomicReference<ExternalAudioStageResult?>()
        val stageThread = Thread {
            stageResultRef.set(
                activityStore.stageStream(
                    sourceUri = "content://media/audio/shared-incoming",
                    displayName = "shared.mp3",
                    mimeType = "audio/mpeg",
                    openInputStream = { ByteArrayInputStream(incomingBytes) },
                    protectedIds = setOf(activeEntry.id),
                ),
            )
        }
        stageThread.start()

        assertTrue(
            "Timed out waiting for activityStore to enter metadata extraction",
            enteredMetadata.await(5, TimeUnit.SECONDS),
        )

        // 1) Native cache clear with protected active ID while another track is in-flight.
        FoliaAndroidPlugin.clearAppOwnedCacheDirectory(
            cacheDir = cacheDir,
            activeExternalAudioIds = setOf(activeEntry.id),
        )
        // 2) Native cache clear with empty protected IDs while track is still in-flight.
        FoliaAndroidPlugin.clearAppOwnedCacheDirectory(
            cacheDir = cacheDir,
            activeExternalAudioIds = emptySet(),
        )

        val stagingDir = ExternalAudioStagingStore.stagingDirFor(cacheDir)
        assertTrue("Staging directory must remain while in-flight staging is active", stagingDir.exists())

        releaseMetadata.countDown()
        stageThread.join(5_000L)
        assertFalse("Staging thread did not finish in time", stageThread.isAlive)

        val stageResult = stageResultRef.get()
        assertTrue("Expected in-flight staging to succeed after clearAppOwnedCacheDirectory", stageResult is ExternalAudioStageResult.Success)
        val stagedEntry = (stageResult as ExternalAudioStageResult.Success).entry

        val verifyStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = { ExtractedExternalAudioMetadata() },
            coverExtractor = { null },
        )
        val resolved = verifyStore.resolveStagedEntry(stagedEntry.stagedUri, touchLru = false)
        assertNotNull("Newly staged entry must be resolvable with intact index.json", resolved)
        assertEquals("Shared Track", resolved?.entry?.title)
        assertTrue(incomingBytes.contentEquals(resolved?.file?.readBytes() ?: ByteArray(0)))
        assertNull("Unprotected activeEntry should have been removed by empty clear", verifyStore.resolveStagedEntry(activeEntry.stagedUri, touchLru = false))
    }

    @Test
    fun clearAppOwnedCacheDirectoryPreservesInlineArtworkAndTmpFilesWhileCleaningRemoteArtwork() {
        val cacheDir = tempFolder.newFolder("artwork-aware-cache")
        val artworkCache = MediaArtworkCache(rootCacheDir = cacheDir)

        val inlineBytes = "fake-png-inline-cover-bytes".toByteArray(StandardCharsets.UTF_8)
        val inlineDataUrl = "data:image/png;base64,${Base64.getEncoder().encodeToString(inlineBytes)}"
        val inlineKey = artworkCache.storeInlineDataUrl(inlineDataUrl)
        assertNotNull("Expected inline artwork to be cached", inlineKey)

        val remoteUrl = "https://p1.music.126.net/album/cover.jpg"
        val remoteBytes = "remote-jpeg-cover-bytes".toByteArray(StandardCharsets.UTF_8)
        val remoteFile = artworkCache.storeRemoteArtwork(remoteUrl, remoteBytes, "image/jpeg")
        assertNotNull("Expected remote artwork to be cached", remoteFile)
        assertTrue(remoteFile!!.isFile)

        val protectedRemoteUrl = "https://p1.music.126.net/album/protected.jpg"
        val protectedRemoteFile = artworkCache.storeRemoteArtwork(protectedRemoteUrl, remoteBytes, "image/jpeg")
        assertNotNull(protectedRemoteFile)

        val artworkDir = File(cacheDir, MediaArtworkCache.ARTWORK_CACHE_SUBDIR)
        val inFlightTmp = File(artworkDir, ".tmp_inline_in_progress_12345").apply {
            writeBytes("partial".toByteArray(StandardCharsets.UTF_8))
        }
        val unrelatedCacheFile = File(cacheDir, "unrelated.tmp").apply { writeText("bye") }

        // 1. Direct cleanArtworkCacheForNativeClear honors protectedFileNames.
        MediaArtworkCache.cleanArtworkCacheForNativeClear(
            cacheDir = cacheDir,
            protectedFileNames = setOf(protectedRemoteFile!!.name),
        )
        assertTrue("Protected remote file must survive targeted native clear", protectedRemoteFile.isFile)
        assertFalse("Unprotected remote file must be deleted", remoteFile.exists())
        assertTrue("In-flight .tmp_* file must be preserved", inFlightTmp.isFile)
        assertNotNull("Inline artwork key must remain resolvable", artworkCache.resolveCachedFile(inlineKey))

        // 2. Full clearAppOwnedCacheDirectory routes media_artwork through controlled cleanup.
        FoliaAndroidPlugin.clearAppOwnedCacheDirectory(cacheDir = cacheDir)

        assertFalse("Unrelated cache file must be deleted", unrelatedCacheFile.exists())
        assertTrue("media_artwork directory must remain while protected files exist", artworkDir.isDirectory)
        assertTrue("In-flight .tmp_* file must remain", inFlightTmp.isFile)
        assertFalse("Unprotected remote file must be deleted by full native clear", protectedRemoteFile.exists())
        val resolvedInline = MediaArtworkCache(rootCacheDir = cacheDir).resolveCachedFile(inlineKey)
        assertNotNull("Inline artwork must remain resolvable after clearAppOwnedCacheDirectory", resolvedInline)
        assertTrue(inlineBytes.contentEquals(resolvedInline!!.readBytes()))
    }

    @Test
    fun cleanArtworkCacheForNativeClearHandlesMissingAndEmptyDirsWithoutCreatingDirectory() {
        val freshCacheDir = tempFolder.newFolder("artwork-missing-cache")
        val missingArtworkDir = File(freshCacheDir, MediaArtworkCache.ARTWORK_CACHE_SUBDIR)
        assertFalse(missingArtworkDir.exists())

        MediaArtworkCache.cleanArtworkCacheForNativeClear(freshCacheDir)
        assertFalse("cleanArtworkCacheForNativeClear must not create missing media_artwork dir", missingArtworkDir.exists())

        assertTrue(missingArtworkDir.mkdirs())
        MediaArtworkCache.cleanArtworkCacheForNativeClear(freshCacheDir)
        assertTrue(missingArtworkDir.isDirectory)
    }

    @Test
    fun concurrentStoreInlineArtworkAndNativeCacheClearShareDirectoryLockWithoutCorruption() {
        val cacheDir = tempFolder.newFolder("artwork-concurrent-cache")
        val lock1 = MediaArtworkCache.directoryLockFor(cacheDir)
        val lock2 = MediaArtworkCache.directoryLockFor(File(cacheDir.path))
        assertTrue("Expected canonical directory lock to be shared", lock1 === lock2)

        val writerCache = MediaArtworkCache(rootCacheDir = cacheDir)
        val storedKeys = java.util.concurrent.CopyOnWriteArrayList<Pair<String, ByteArray>>()
        val failureRef = AtomicReference<Throwable?>(null)
        val startLatch = CountDownLatch(1)

        val writerThread = Thread {
            try {
                startLatch.await(5, TimeUnit.SECONDS)
                for (i in 0 until 25) {
                    val bytes = "inline-concurrent-payload-$i".toByteArray(StandardCharsets.UTF_8)
                    val dataUrl = "data:image/png;base64,${Base64.getEncoder().encodeToString(bytes)}"
                    val key = writerCache.storeInlineDataUrl(dataUrl)
                    assertNotNull("Expected storeInlineDataUrl to succeed under concurrent clear", key)
                    storedKeys.add(key!! to bytes)
                    writerCache.storeRemoteArtwork(
                        url = "https://p1.music.126.net/concurrent/$i.jpg",
                        bytes = "remote-$i".toByteArray(StandardCharsets.UTF_8),
                        contentType = "image/jpeg",
                    )
                }
            } catch (t: Throwable) {
                failureRef.compareAndSet(null, t)
            }
        }

        val cleanerThread = Thread {
            try {
                startLatch.await(5, TimeUnit.SECONDS)
                repeat(25) {
                    FoliaAndroidPlugin.clearAppOwnedCacheDirectory(cacheDir)
                }
            } catch (t: Throwable) {
                failureRef.compareAndSet(null, t)
            }
        }

        writerThread.start()
        cleanerThread.start()
        startLatch.countDown()
        writerThread.join(10_000L)
        cleanerThread.join(10_000L)

        assertFalse("Writer thread did not finish in time", writerThread.isAlive)
        assertFalse("Cleaner thread did not finish in time", cleanerThread.isAlive)
        assertNull("Unexpected concurrent error: ${failureRef.get()}", failureRef.get())
        assertEquals(25, storedKeys.size)

        val verifyCache = MediaArtworkCache(rootCacheDir = cacheDir)
        for ((key, expectedBytes) in storedKeys) {
            val file = verifyCache.resolveCachedFile(key)
            assertNotNull("Inline artwork $key must survive concurrent native cache clears", file)
            assertTrue(expectedBytes.contentEquals(file!!.readBytes()))
        }
    }
}
