package top.izuna.foliamajor.android

import android.media.MediaMetadataRetriever
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Assume
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import top.izuna.foliamajor.android.local.AndroidLocalLibraryHelper
import top.izuna.foliamajor.android.local.ExternalAudioStageResult
import top.izuna.foliamajor.android.local.ExternalAudioStagingStore
import top.izuna.foliamajor.android.local.ExtractedExternalAudioMetadata
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class ExternalAudioStagingStoreTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private fun makeMetadataExtractor(
        durationMs: Long = 215_000L,
        title: String? = "Night Dancer",
        artist: String? = "imase",
        album: String? = "POP CUBE",
        hasEmbeddedCover: Boolean = true,
    ): (File) -> ExtractedExternalAudioMetadata = {
        ExtractedExternalAudioMetadata(
            durationMs = durationMs,
            title = title,
            artist = artist,
            album = album,
            hasEmbeddedCover = hasEmbeddedCover,
        )
    }

    @Test
    fun stagesAudioStreamPersistsMetadataAndSurvivesStoreRestart() {
        val cacheDir = tempFolder.newFolder("staging-restart")
        val audioBytes = "ID3-fake-mp3-audio-payload".toByteArray(StandardCharsets.UTF_8)
        val coverBytes = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(), 0x11)
        val clock = 10_000L

        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            clockMs = { clock },
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = true),
            coverExtractor = { coverBytes },
        )

        val result = store.stageStream(
            sourceUri = "content://com.android.providers.downloads.documents/document/42",
            displayName = "01 - Night Dancer.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream(audioBytes) },
        )
        assertTrue(result is ExternalAudioStageResult.Success)
        val entry = (result as ExternalAudioStageResult.Success).entry
        assertTrue(entry.stagedUri.startsWith(AndroidLocalLibraryHelper.EXTERNAL_AUDIO_STAGED_URI_PREFIX))
        assertEquals(audioBytes.size.toLong(), entry.fileSize)
        assertEquals(215_000L, entry.durationMs)
        assertEquals("Night Dancer", entry.title)
        assertEquals("imase", entry.artist)
        assertEquals("POP CUBE", entry.album)
        assertTrue(entry.hasEmbeddedCover)
        assertEquals("audio/mpeg", entry.mimeType)

        // Simulate Activity recreation / process restart with a brand new store instance.
        val restartedStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            clockMs = { clock + 5_000L },
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = true),
            coverExtractor = { coverBytes },
        )
        val resolved = restartedStore.resolveStagedEntry(entry.stagedUri)
        assertNotNull(resolved)
        assertEquals(entry.id, resolved?.entry?.id)
        assertEquals("Night Dancer", resolved?.entry?.title)
        assertEquals(215_000L, resolved?.entry?.durationMs)
        assertArrayEquals(audioBytes, resolved?.file?.readBytes())
        assertArrayEquals(coverBytes, restartedStore.extractEmbeddedCover(entry.stagedUri))
    }

    private fun createSymlinkOrSkip(link: File, target: File) {
        try {
            Files.createSymbolicLink(link.toPath(), target.toPath())
        } catch (err: Exception) {
            Assume.assumeTrue(
                "Skipping symlink assertion without OS symlink privileges: ${err.message}",
                false,
            )
        }
    }

    @Test
    fun rejectsFileUrisAndTraversalIds() {
        val cacheDir = tempFolder.newFolder("staging-security")
        val secretFile = tempFolder.newFile("secret.txt").apply { writeText("top-secret-data") }

        assertFalse(AndroidLocalLibraryHelper.isValidExternalAudioSourceUri("file:///data/data/app/shared_prefs/secrets.xml"))
        assertFalse(AndroidLocalLibraryHelper.isValidExternalAudioUri("file:///sdcard/song.mp3"))
        assertNull(AndroidLocalLibraryHelper.parseStagedExternalAudioId("content://media/audio/1"))
        assertTrue(AndroidLocalLibraryHelper.isValidExternalAudioSourceUri("content://com.android.providers.downloads.documents/document/42"))

        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )

        // Staging a file:// URI must be rejected immediately with invalid_audio_uri.
        val rejectedFileUri = store.stageStream(
            sourceUri = "file://${secretFile.absolutePath}",
            displayName = "secret.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("audio-bytes".toByteArray()) },
        )
        assertTrue(rejectedFileUri is ExternalAudioStageResult.Failure)
        assertEquals(
            ExternalAudioStagingStore.REASON_INVALID_AUDIO_URI,
            (rejectedFileUri as ExternalAudioStageResult.Failure).reason,
        )

        // Path traversal in staged URI must also be rejected.
        assertNull(store.resolveStagedEntry("folia-external-audio://staged/../../secret.txt"))
        assertNull(store.resolveStagedEntry("file://${secretFile.absolutePath}"))
    }

    @Test
    fun rejectsSymlinkEscapesOnLegacyAndModernSdkPaths() {
        val secretFile = tempFolder.newFile("secret-symlink.txt").apply { writeText("top-secret-data") }

        for (sdkInt in listOf(24, 26)) {
            val cacheDir = tempFolder.newFolder("staging-symlink-sdk-$sdkInt")
            val store = ExternalAudioStagingStore(
                cacheDir = cacheDir,
                metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
                coverExtractor = { null },
                sdkIntProvider = { sdkInt },
            )

            val stageResult = store.stageStream(
                sourceUri = "content://com.android.providers.media.documents/document/101",
                displayName = "song.mp3",
                mimeType = "audio/mpeg",
                openInputStream = { ByteArrayInputStream("audio-bytes".toByteArray()) },
            ) as ExternalAudioStageResult.Success

            // Replace staged file with a symlink pointing outside cacheDir/external_audio.
            val stagedFile = File(File(cacheDir, ExternalAudioStagingStore.STAGING_CACHE_SUBDIR), stageResult.entry.fileName)
            assertTrue(stagedFile.delete())
            createSymlinkOrSkip(stagedFile, secretFile)

            // Resolving a symlinked file must be rejected on both API 24-25 fallback and API 26+.
            assertNull("Expected symlink rejection on sdkInt=$sdkInt", store.resolveStagedEntry(stageResult.entry.stagedUri))
            assertNull("Expected cover symlink rejection on sdkInt=$sdkInt", store.extractEmbeddedCover(stageResult.entry.stagedUri))
        }
    }

    @Test
    fun stagesAndRestartsCleanlyOnBothApi24FallbackAndApi26Paths() {
        for (sdkInt in listOf(24, 26)) {
            val cacheDir = tempFolder.newFolder("staging-sdk-$sdkInt")
            val audioBytes = "audio-payload-sdk-$sdkInt".toByteArray(StandardCharsets.UTF_8)
            val store = ExternalAudioStagingStore(
                cacheDir = cacheDir,
                metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
                coverExtractor = { null },
                sdkIntProvider = { sdkInt },
            )
            val result = store.stageStream(
                sourceUri = "content://com.android.providers.media.documents/document/$sdkInt",
                displayName = "track-$sdkInt.mp3",
                mimeType = "audio/mpeg",
                openInputStream = { ByteArrayInputStream(audioBytes) },
            ) as ExternalAudioStageResult.Success

            val restarted = ExternalAudioStagingStore(
                cacheDir = cacheDir,
                metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
                coverExtractor = { null },
                sdkIntProvider = { sdkInt },
            )
            val resolved = restarted.resolveStagedEntry(result.entry.stagedUri)
            assertNotNull("Expected persisted staged entry on sdkInt=$sdkInt", resolved)
            assertArrayEquals(audioBytes, resolved?.file?.readBytes())
        }
    }

    @Test
    fun enforcesSingleFileSizeLimitUnsupportedFormatAndCleansTmpFiles() {
        val cacheDir = tempFolder.newFolder("staging-limits")
        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            maxFileBytes = 16L,
            maxTotalBytes = 64L,
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )

        // Oversized file -> file_too_large and no leftover .tmp files.
        val tooLarge = store.stageStream(
            sourceUri = "content://com.android.providers.downloads.documents/document/10",
            displayName = "huge.flac",
            mimeType = "audio/flac",
            openInputStream = { ByteArrayInputStream(ByteArray(24) { 1 }) },
        )
        assertTrue(tooLarge is ExternalAudioStageResult.Failure)
        assertEquals(ExternalAudioStagingStore.REASON_FILE_TOO_LARGE, (tooLarge as ExternalAudioStageResult.Failure).reason)
        val stagingDir = File(cacheDir, ExternalAudioStagingStore.STAGING_CACHE_SUBDIR)
        val leftoverTmp = stagingDir.listFiles()?.filter { it.name.endsWith(".tmp") }.orEmpty()
        assertTrue("Expected no leftover .tmp files", leftoverTmp.isEmpty())

        // Unsupported format -> unsupported_audio_format.
        val unsupported = store.stageStream(
            sourceUri = "content://com.android.providers.downloads.documents/document/11",
            displayName = "notes.txt",
            mimeType = "text/plain",
            openInputStream = { ByteArrayInputStream("plain-text".toByteArray()) },
        )
        assertTrue(unsupported is ExternalAudioStageResult.Failure)
        assertEquals(
            ExternalAudioStagingStore.REASON_UNSUPPORTED_AUDIO_FORMAT,
            (unsupported as ExternalAudioStageResult.Failure).reason,
        )

        // Empty stream -> unreadable_audio.
        val empty = store.stageStream(
            sourceUri = "content://com.android.providers.downloads.documents/document/12",
            displayName = "empty.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream(ByteArray(0)) },
        )
        assertTrue(empty is ExternalAudioStageResult.Failure)
        assertEquals(ExternalAudioStagingStore.REASON_UNREADABLE_AUDIO, (empty as ExternalAudioStageResult.Failure).reason)
    }

    @Test
    fun enforcesLruQuotaByCountAndBytesWhilePreservingProtectedEntries() {
        val cacheDir = tempFolder.newFolder("staging-lru")
        var clock = 1_000L
        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            maxFileCount = 3,
            maxTotalBytes = 30L,
            maxFileBytes = 20L,
            clockMs = { clock },
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )

        val e1 = (store.stageStream(
            sourceUri = "content://media/audio/1",
            displayName = "a.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream(ByteArray(10) { 1 }) },
        ) as ExternalAudioStageResult.Success).entry
        clock += 100
        val e2 = (store.stageStream(
            sourceUri = "content://media/audio/2",
            displayName = "b.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream(ByteArray(10) { 2 }) },
        ) as ExternalAudioStageResult.Success).entry
        clock += 100
        val e3 = (store.stageStream(
            sourceUri = "content://media/audio/3",
            displayName = "c.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream(ByteArray(10) { 3 }) },
        ) as ExternalAudioStageResult.Success).entry

        // Adding e4 with e1 protected should evict e2 (oldest unprotected), keeping e1, e3, e4.
        clock += 100
        val e4 = (store.stageStream(
            sourceUri = "content://media/audio/4",
            displayName = "d.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream(ByteArray(10) { 4 }) },
            protectedIds = setOf(e1.id),
        ) as ExternalAudioStageResult.Success).entry

        assertNotNull("Protected oldest entry e1 must survive LRU eviction", store.resolveStagedEntry(e1.stagedUri))
        assertNull("Oldest unprotected entry e2 must be evicted", store.resolveStagedEntry(e2.stagedUri))
        assertNotNull(store.resolveStagedEntry(e3.stagedUri))
        assertNotNull(store.resolveStagedEntry(e4.stagedUri))
    }

    @Test
    fun rejectsTailEntriesBeyondMaxFileCountWhenBatchProtectedIdsAccumulate() {
        val cacheDir = tempFolder.newFolder("staging-batch-count-quota")
        var clock = 10_000L
        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            maxFileCount = ExternalAudioStagingStore.DEFAULT_MAX_FILE_COUNT, // 32
            maxTotalBytes = ExternalAudioStagingStore.DEFAULT_MAX_TOTAL_BYTES,
            maxFileBytes = ExternalAudioStagingStore.DEFAULT_MAX_FILE_BYTES,
            clockMs = { clock },
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )

        val batchProtectedIds = LinkedHashSet<String>()
        val succeededEntries = ArrayList<top.izuna.foliamajor.android.local.StagedExternalAudioEntry>()
        val failedReasons = ArrayList<String>()

        for (i in 1..35) {
            clock += 100L
            val result = store.stageStream(
                sourceUri = "content://media/audio/batch/$i",
                displayName = "track-$i.mp3",
                mimeType = "audio/mpeg",
                openInputStream = { ByteArrayInputStream("track-payload-$i".toByteArray(StandardCharsets.UTF_8)) },
                protectedIds = batchProtectedIds,
            )
            when (result) {
                is ExternalAudioStageResult.Success -> {
                    batchProtectedIds.add(result.entry.id)
                    succeededEntries.add(result.entry)
                }
                is ExternalAudioStageResult.Failure -> {
                    failedReasons.add(result.reason)
                }
            }
        }

        assertEquals(32, succeededEntries.size)
        assertEquals(3, failedReasons.size)
        assertTrue(failedReasons.all { it == ExternalAudioStagingStore.REASON_QUOTA_EXCEEDED })
        assertEquals(32, store.listEntries().size)

        // First track and all 32 staged entries must remain intact on disk and resolvable.
        val firstEntry = succeededEntries.first()
        val resolvedFirst = store.resolveStagedEntry(firstEntry.stagedUri, touchLru = false)
        assertNotNull("First track must never be self-evicted by later items in the same batch", resolvedFirst)
        assertArrayEquals(
            "track-payload-1".toByteArray(StandardCharsets.UTF_8),
            resolvedFirst?.file?.readBytes(),
        )
        for (entry in succeededEntries) {
            assertTrue("Expected staged URI to remain available: ${entry.id}", store.isStagedUriAvailable(entry.stagedUri))
        }
        val stagingDir = File(cacheDir, ExternalAudioStagingStore.STAGING_CACHE_SUBDIR)
        val leftoverTmp = stagingDir.listFiles()?.filter { it.name.endsWith(".tmp") }.orEmpty()
        assertTrue("Expected no leftover .tmp files after quota rejection", leftoverTmp.isEmpty())
    }

    @Test
    fun rejectsTailEntriesBeyondMaxTotalBytesWithoutEvictingProtectedBatchPrefix() {
        val cacheDir = tempFolder.newFolder("staging-batch-bytes-quota")
        var clock = 20_000L
        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            maxFileCount = 32,
            maxTotalBytes = 100L,
            maxFileBytes = 60L,
            clockMs = { clock },
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )

        val batchProtectedIds = LinkedHashSet<String>()
        val first = (store.stageStream(
            sourceUri = "content://media/audio/lossless/1",
            displayName = "01.flac",
            mimeType = "audio/flac",
            openInputStream = { ByteArrayInputStream(ByteArray(40) { 1 }) },
            protectedIds = batchProtectedIds,
        ) as ExternalAudioStageResult.Success).entry
        batchProtectedIds.add(first.id)

        clock += 100L
        val second = (store.stageStream(
            sourceUri = "content://media/audio/lossless/2",
            displayName = "02.flac",
            mimeType = "audio/flac",
            openInputStream = { ByteArrayInputStream(ByteArray(40) { 2 }) },
            protectedIds = batchProtectedIds,
        ) as ExternalAudioStageResult.Success).entry
        batchProtectedIds.add(second.id)

        // Third file (30 bytes) would push protected total to 110 > 100 bytes; must fail with quota_exceeded.
        clock += 100L
        val third = store.stageStream(
            sourceUri = "content://media/audio/lossless/3",
            displayName = "03.flac",
            mimeType = "audio/flac",
            openInputStream = { ByteArrayInputStream(ByteArray(30) { 3 }) },
            protectedIds = batchProtectedIds,
        )
        assertTrue(third is ExternalAudioStageResult.Failure)
        assertEquals(ExternalAudioStagingStore.REASON_QUOTA_EXCEEDED, (third as ExternalAudioStageResult.Failure).reason)

        // First and second tracks remain intact and total stored entries remain 2.
        assertNotNull("First track must remain intact when total byte quota is hit", store.resolveStagedEntry(first.stagedUri, touchLru = false))
        assertNotNull("Second track must remain intact when total byte quota is hit", store.resolveStagedEntry(second.stagedUri, touchLru = false))
        assertEquals(2, store.listEntries().size)

        // A smaller 20-byte track still fits within the remaining 20-byte budget (40 + 40 + 20 = 100).
        clock += 100L
        val fourth = store.stageStream(
            sourceUri = "content://media/audio/lossless/4",
            displayName = "04.flac",
            mimeType = "audio/flac",
            openInputStream = { ByteArrayInputStream(ByteArray(20) { 4 }) },
            protectedIds = batchProtectedIds,
        )
        assertTrue(fourth is ExternalAudioStageResult.Success)
        assertEquals(3, store.listEntries().size)
        assertNotNull(store.resolveStagedEntry(first.stagedUri, touchLru = false))
    }

    @Test
    fun extractsStagedIdFromMediaIdFormats() {
        val stagedId = "0123456789abcdef0123456789abcdef"
        assertEquals(
            stagedId,
            ExternalAudioStagingStore.extractStagedIdFromMediaId(
                "local:android-external-audio:folia-external-audio://staged/$stagedId",
            ),
        )
        assertEquals(
            stagedId,
            ExternalAudioStagingStore.extractStagedIdFromMediaId(
                "android-external-audio:folia-external-audio://staged/$stagedId",
            ),
        )
        assertNull(ExternalAudioStagingStore.extractStagedIdFromMediaId("netease:186016"))
        assertNull(ExternalAudioStagingStore.extractStagedIdFromMediaId("folia-external-audio://staged/../escape"))
    }

    @Test
    fun resolvesAudioExtensionByFilenamePrecedenceThenNormalizedMimeAndFallback() {
        // Valid filename extension takes precedence over MIME type.
        assertEquals("flac", ExternalAudioStagingStore.resolveAudioExtension("01. Track.FLAC ", "audio/mpeg"))
        assertEquals("mp3", ExternalAudioStagingStore.resolveAudioExtension("song.MP3", null))

        // No supported filename extension -> fall back to normalized MIME (trim, lowercase, strip ;params).
        assertEquals("mp3", ExternalAudioStagingStore.resolveAudioExtension("stream", " AUDIO/MPEG; charset=utf-8 "))
        assertEquals("mp3", ExternalAudioStagingStore.resolveAudioExtension(null, "audio/mp3"))
        assertEquals("flac", ExternalAudioStagingStore.resolveAudioExtension("blob.bin", "audio/x-flac"))
        assertEquals("m4a", ExternalAudioStagingStore.resolveAudioExtension("clip", "audio/x-m4a; codecs=mp4a"))
        assertEquals("m4a", ExternalAudioStagingStore.resolveAudioExtension("clip", "audio/aac"))
        assertEquals("wav", ExternalAudioStagingStore.resolveAudioExtension("clip", "audio/vnd.wave"))
        assertEquals("ogg", ExternalAudioStagingStore.resolveAudioExtension("clip", "audio/vorbis"))
        assertEquals("opus", ExternalAudioStagingStore.resolveAudioExtension("clip", "AUDIO/OPUS"))

        // Unknown audio/* subtype falls back to generic "audio".
        assertEquals("audio", ExternalAudioStagingStore.resolveAudioExtension("clip", "audio/webm; codecs=opus"))

        // Non-audio MIME and unsupported/blank filename -> null.
        assertNull(ExternalAudioStagingStore.resolveAudioExtension("notes.txt", "text/plain"))
        assertNull(ExternalAudioStagingStore.resolveAudioExtension(" ", "application/pdf"))
        assertNull(ExternalAudioStagingStore.resolveAudioExtension(null, null))
    }

    @Test
    fun detectsSupportedExternalAudioByMimeOrFilenameExtension() {
        assertTrue(ExternalAudioStagingStore.isSupportedExternalAudio(null, "AUDIO/FLAC; charset=binary"))
        assertTrue(ExternalAudioStagingStore.isSupportedExternalAudio("untitled", "audio/ogg"))
        assertTrue(ExternalAudioStagingStore.isSupportedExternalAudio("demo.mp3", null))
        assertTrue(ExternalAudioStagingStore.isSupportedExternalAudio("demo.FLAC", "application/octet-stream"))

        assertFalse(ExternalAudioStagingStore.isSupportedExternalAudio("readme.txt", "text/plain"))
        assertFalse(ExternalAudioStagingStore.isSupportedExternalAudio("   ", "application/octet-stream"))
        assertFalse(ExternalAudioStagingStore.isSupportedExternalAudio(null, null))
    }

    @Test
    fun isStagedUriAvailableDoesNotTouchLruAndListEntriesReturnsFullIndex() {
        val cacheDir = tempFolder.newFolder("staging-availability-and-list")
        var clock = 5_000L
        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            clockMs = { clock },
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )

        assertTrue(store.listEntries().isEmpty())

        val e1 = (store.stageStream(
            sourceUri = "content://media/audio/1",
            displayName = "first.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("first-bytes".toByteArray()) },
        ) as ExternalAudioStageResult.Success).entry
        clock = 6_000L
        val e2 = (store.stageStream(
            sourceUri = "content://media/audio/2",
            displayName = "second.flac",
            mimeType = "audio/flac",
            openInputStream = { ByteArrayInputStream("second-bytes".toByteArray()) },
        ) as ExternalAudioStageResult.Success).entry

        val entries = store.listEntries()
        assertEquals(2, entries.size)
        assertEquals(setOf(e1.id, e2.id), entries.map { it.id }.toSet())

        // Advance clock and check availability: must return true without bumping lastAccessedAtMs.
        clock = 99_000L
        assertTrue(store.isStagedUriAvailable(e1.stagedUri))
        assertTrue(store.isStagedUriAvailable(e2.id))
        assertFalse(store.isStagedUriAvailable("folia-external-audio://staged/missing_entry_id"))
        assertFalse(store.isStagedUriAvailable(null))

        val afterAvailability = store.listEntries().associateBy { it.id }
        assertEquals(5_000L, afterAvailability[e1.id]?.lastAccessedAtMs)
        assertEquals(6_000L, afterAvailability[e2.id]?.lastAccessedAtMs)

        // Delete backing file on disk -> isStagedUriAvailable returns false.
        val stagingDir = ExternalAudioStagingStore.stagingDirFor(cacheDir)
        assertTrue(File(stagingDir, e2.fileName).delete())
        assertFalse(store.isStagedUriAvailable(e2.stagedUri))
    }

    @Test
    fun clearExceptProtectedPreservesValidProtectedFilesRemovesOrphansAndCleansIndexWhenEmpty() {
        val cacheDir = tempFolder.newFolder("staging-clear-protected")
        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )

        // Safe no-op when staging directory does not exist yet.
        store.clearExceptProtected(emptySet())

        val kept = (store.stageStream(
            sourceUri = "content://media/audio/10",
            displayName = "kept.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("kept-audio".toByteArray()) },
        ) as ExternalAudioStageResult.Success).entry
        val removed = (store.stageStream(
            sourceUri = "content://media/audio/11",
            displayName = "removed.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("removed-audio".toByteArray()) },
        ) as ExternalAudioStageResult.Success).entry

        val stagingDir = ExternalAudioStagingStore.stagingDirFor(cacheDir)
        val orphanFile = File(stagingDir, "orphan_unindexed.bin").apply { writeText("orphan") }

        store.clearExceptProtected(setOf(kept.id))

        assertTrue(File(stagingDir, kept.fileName).exists())
        assertFalse(File(stagingDir, removed.fileName).exists())
        assertFalse("Orphan file outside index must be deleted", orphanFile.exists())
        assertTrue(File(stagingDir, ExternalAudioStagingStore.INDEX_FILE_NAME).exists())
        assertEquals(listOf(kept.id), store.listEntries().map { it.id })

        // Clearing with empty protected set deletes remaining files, index.json, and index.json.tmp.
        val tempIndex = File(stagingDir, ExternalAudioStagingStore.INDEX_TEMP_FILE_NAME).apply {
            writeText("stale-tmp")
        }
        store.clearExceptProtected(emptySet())

        assertFalse(File(stagingDir, kept.fileName).exists())
        assertFalse(File(stagingDir, ExternalAudioStagingStore.INDEX_FILE_NAME).exists())
        assertFalse(tempIndex.exists())
        assertTrue(store.listEntries().isEmpty())
    }

    @Test
    fun cleanStagingCacheForNativeClearHandlesMissingDirEmptyInvalidAndValidProtectedIds() {
        // 1. Missing staging directory -> safe no-op.
        val emptyCacheDir = tempFolder.newFolder("native-clear-missing")
        ExternalAudioStagingStore.cleanStagingCacheForNativeClear(emptyCacheDir, emptySet())
        assertFalse(ExternalAudioStagingStore.stagingDirFor(emptyCacheDir).exists())

        // 2. Empty protectedIds -> deletes entire staging directory recursively.
        val cacheDirEmpty = tempFolder.newFolder("native-clear-empty-protected")
        val storeEmpty = ExternalAudioStagingStore(
            cacheDir = cacheDirEmpty,
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )
        storeEmpty.stageStream(
            sourceUri = "content://media/audio/1",
            displayName = "a.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("a-bytes".toByteArray()) },
        )
        assertTrue(ExternalAudioStagingStore.stagingDirFor(cacheDirEmpty).exists())
        ExternalAudioStagingStore.cleanStagingCacheForNativeClear(cacheDirEmpty, emptySet())
        assertFalse(ExternalAudioStagingStore.stagingDirFor(cacheDirEmpty).exists())

        // 3. Invalid protected IDs are filtered out -> treated as empty -> deletes entire staging dir.
        val cacheDirInvalid = tempFolder.newFolder("native-clear-invalid-protected")
        val storeInvalid = ExternalAudioStagingStore(
            cacheDir = cacheDirInvalid,
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )
        storeInvalid.stageStream(
            sourceUri = "content://media/audio/2",
            displayName = "b.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("b-bytes".toByteArray()) },
        )
        ExternalAudioStagingStore.cleanStagingCacheForNativeClear(
            cacheDir = cacheDirInvalid,
            protectedIds = setOf("../escape", "", "bad/id"),
        )
        assertFalse(ExternalAudioStagingStore.stagingDirFor(cacheDirInvalid).exists())

        // 4. Mix of valid and invalid protected IDs -> preserves valid protected entry, deletes unprotected.
        val cacheDirValid = tempFolder.newFolder("native-clear-valid-protected")
        val storeValid = ExternalAudioStagingStore(
            cacheDir = cacheDirValid,
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )
        val kept = (storeValid.stageStream(
            sourceUri = "content://media/audio/3",
            displayName = "keep.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("keep-bytes".toByteArray()) },
        ) as ExternalAudioStageResult.Success).entry
        val dropped = (storeValid.stageStream(
            sourceUri = "content://media/audio/4",
            displayName = "drop.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("drop-bytes".toByteArray()) },
        ) as ExternalAudioStageResult.Success).entry

        ExternalAudioStagingStore.cleanStagingCacheForNativeClear(
            cacheDir = cacheDirValid,
            protectedIds = setOf("../escape", kept.id),
        )

        val validDir = ExternalAudioStagingStore.stagingDirFor(cacheDirValid)
        assertTrue(validDir.exists())
        assertTrue(File(validDir, kept.fileName).exists())
        assertFalse(File(validDir, dropped.fileName).exists())
        assertTrue(storeValid.isStagedUriAvailable(kept.stagedUri))
        assertFalse(storeValid.isStagedUriAvailable(dropped.stagedUri))
    }

    @Test
    fun concurrentStagingDoesNotDeleteInFlightFileDuringMetadataExtraction() {
        val cacheDir = tempFolder.newFolder("staging-concurrent-race")
        val bytesA = "thread-a-flac-audio-payload".toByteArray(StandardCharsets.UTF_8)
        val bytesB = "thread-b-mp3-audio-payload".toByteArray(StandardCharsets.UTF_8)
        val threadAInMetadata = CountDownLatch(1)
        val releaseThreadA = CountDownLatch(1)
        val metadataFileNames = mutableListOf<String>()
        val metadataNamesLock = Any()

        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            maxFileCount = 4,
            maxTotalBytes = 1024L,
            maxFileBytes = 512L,
            metadataExtractor = { file ->
                synchronized(metadataNamesLock) {
                    metadataFileNames.add(file.name)
                }
                if (file.readBytes().contentEquals(bytesA)) {
                    threadAInMetadata.countDown()
                    assertTrue(
                        "Timed out waiting to release Thread A metadata extraction",
                        releaseThreadA.await(5, TimeUnit.SECONDS),
                    )
                    ExtractedExternalAudioMetadata(
                        durationMs = 123_000L,
                        title = "Track A",
                        artist = "Artist A",
                    )
                } else {
                    ExtractedExternalAudioMetadata(
                        durationMs = 45_000L,
                        title = "Track B",
                        artist = "Artist B",
                    )
                }
            },
            coverExtractor = { null },
        )

        val resultARef = AtomicReference<ExternalAudioStageResult?>()
        val errorARef = AtomicReference<Throwable?>()
        val threadA = Thread {
            try {
                resultARef.set(
                    store.stageStream(
                        sourceUri = "content://media/external/audio/media/101",
                        displayName = "track-a.flac",
                        mimeType = "audio/flac",
                        openInputStream = { ByteArrayInputStream(bytesA) },
                    ),
                )
            } catch (t: Throwable) {
                errorARef.set(t)
            }
        }
        threadA.start()

        assertTrue(
            "Timed out waiting for Thread A to reach metadata extraction",
            threadAInMetadata.await(5, TimeUnit.SECONDS),
        )

        // Thread B stages concurrently and runs evictLruLocked while Thread A is paused in metadataExtractor.
        val resultB = store.stageStream(
            sourceUri = "content://media/external/audio/media/102",
            displayName = "track-b.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream(bytesB) },
        )
        assertTrue("Expected Thread B staging to succeed", resultB is ExternalAudioStageResult.Success)

        releaseThreadA.countDown()
        threadA.join(5_000L)
        assertFalse("Thread A did not finish in time", threadA.isAlive)
        assertNull("Unexpected exception in Thread A: ${errorARef.get()}", errorARef.get())

        val resultA = resultARef.get()
        assertTrue("Expected Thread A staging to succeed", resultA is ExternalAudioStageResult.Success)
        val entryA = (resultA as ExternalAudioStageResult.Success).entry
        val entryB = (resultB as ExternalAudioStageResult.Success).entry

        // Metadata extraction must have inspected .tmp files prior to atomic commit.
        synchronized(metadataNamesLock) {
            assertEquals(2, metadataFileNames.size)
            assertTrue(
                "Expected metadataExtractor to run on .tmp files, got: $metadataFileNames",
                metadataFileNames.all { it.endsWith(".tmp") },
            )
        }

        val resolvedA = store.resolveStagedEntry(entryA.stagedUri, touchLru = false)
        val resolvedB = store.resolveStagedEntry(entryB.stagedUri, touchLru = false)
        assertNotNull("Thread A entry must survive concurrent evictLruLocked", resolvedA)
        assertNotNull("Thread B entry must be present in index and on disk", resolvedB)
        assertEquals("Track A", resolvedA?.entry?.title)
        assertEquals("Track B", resolvedB?.entry?.title)
        assertArrayEquals(bytesA, resolvedA?.file?.readBytes())
        assertArrayEquals(bytesB, resolvedB?.file?.readBytes())

        val stagingDir = ExternalAudioStagingStore.stagingDirFor(cacheDir)
        val leftoverTmp = stagingDir.listFiles()?.filter { it.name.endsWith(".tmp") }.orEmpty()
        assertTrue("Expected no leftover .tmp files after concurrent staging", leftoverTmp.isEmpty())
    }

    @Test
    fun concurrentClearExceptProtectedPreservesInFlightTempFile() {
        val cacheDir = tempFolder.newFolder("staging-concurrent-clear")
        val bytesA = "in-flight-audio-bytes".toByteArray(StandardCharsets.UTF_8)
        val threadAInMetadata = CountDownLatch(1)
        val releaseThreadA = CountDownLatch(1)
        val inFlightTempFileRef = AtomicReference<File?>()

        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = { file ->
                inFlightTempFileRef.set(file)
                threadAInMetadata.countDown()
                assertTrue(
                    "Timed out waiting to release Thread A after clearExceptProtected",
                    releaseThreadA.await(5, TimeUnit.SECONDS),
                )
                ExtractedExternalAudioMetadata(durationMs = 60_000L, title = "In-Flight Track")
            },
            coverExtractor = { null },
        )

        val resultARef = AtomicReference<ExternalAudioStageResult?>()
        val errorARef = AtomicReference<Throwable?>()
        val threadA = Thread {
            try {
                resultARef.set(
                    store.stageStream(
                        sourceUri = "content://media/external/audio/media/201",
                        displayName = "inflight.mp3",
                        mimeType = "audio/mpeg",
                        openInputStream = { ByteArrayInputStream(bytesA) },
                    ),
                )
            } catch (t: Throwable) {
                errorARef.set(t)
            }
        }
        threadA.start()

        assertTrue(
            "Timed out waiting for Thread A to enter metadataExtractor",
            threadAInMetadata.await(5, TimeUnit.SECONDS),
        )

        val stagingDir = ExternalAudioStagingStore.stagingDirFor(cacheDir)
        val staleTmp = File(stagingDir, "stale_orphan.tmp").apply { writeText("stale") }

        // Clear all unprotected entries while Thread A is in-flight.
        store.clearExceptProtected(emptySet())

        assertFalse("Stale unreferenced .tmp file must still be removed", staleTmp.exists())
        val inFlightTempFile = inFlightTempFileRef.get()
        assertNotNull(inFlightTempFile)
        assertTrue("Active in-flight .tmp file must be preserved during clearExceptProtected", inFlightTempFile!!.exists())

        releaseThreadA.countDown()
        threadA.join(5_000L)
        assertFalse("Thread A did not finish in time", threadA.isAlive)
        assertNull("Unexpected exception in Thread A: ${errorARef.get()}", errorARef.get())

        val resultA = resultARef.get()
        assertTrue("Expected in-flight staging to succeed after clearExceptProtected", resultA is ExternalAudioStageResult.Success)
        val entryA = (resultA as ExternalAudioStageResult.Success).entry
        val resolvedA = store.resolveStagedEntry(entryA.stagedUri, touchLru = false)
        assertNotNull(resolvedA)
        assertArrayEquals(bytesA, resolvedA?.file?.readBytes())
    }

    @Test
    fun crossInstanceCleanStagingCacheForNativeClearPreservesInFlightStreamAndDirectory() {
        val cacheDir = tempFolder.newFolder("staging-cross-instance-empty-clear")
        val payload = "cross-instance-in-flight-audio-bytes".toByteArray(StandardCharsets.UTF_8)
        val streamWriting = CountDownLatch(1)
        val releaseStream = CountDownLatch(1)
        val inMetadata = CountDownLatch(1)
        val releaseMetadata = CountDownLatch(1)
        val inFlightTempFileRef = AtomicReference<File?>()

        val stagingStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = { file ->
                inFlightTempFileRef.set(file)
                inMetadata.countDown()
                assertTrue(
                    "Timed out waiting to release metadata extraction",
                    releaseMetadata.await(5, TimeUnit.SECONDS),
                )
                ExtractedExternalAudioMetadata(durationMs = 90_000L, title = "Cross Instance Track")
            },
            coverExtractor = { null },
        )

        val resultRef = AtomicReference<ExternalAudioStageResult?>()
        val errorRef = AtomicReference<Throwable?>()
        val worker = Thread {
            try {
                resultRef.set(
                    stagingStore.stageStream(
                        sourceUri = "content://media/external/audio/media/301",
                        displayName = "cross-instance.flac",
                        mimeType = "audio/flac",
                        openInputStream = {
                            object : InputStream() {
                                private var offset = 0
                                override fun read(): Int {
                                    if (offset >= payload.size) return -1
                                    if (offset == 4) {
                                        streamWriting.countDown()
                                        assertTrue(
                                            "Timed out waiting to release stream write",
                                            releaseStream.await(5, TimeUnit.SECONDS),
                                        )
                                    }
                                    return payload[offset++].toInt() and 0xFF
                                }
                            }
                        },
                    ),
                )
            } catch (t: Throwable) {
                errorRef.set(t)
            }
        }
        worker.start()

        assertTrue(
            "Timed out waiting for stream copy to start",
            streamWriting.await(5, TimeUnit.SECONDS),
        )
        val stagingDir = ExternalAudioStagingStore.stagingDirFor(cacheDir)
        assertTrue("Staging directory must exist while streaming", stagingDir.exists())

        // Simulate FoliaAndroidPlugin.clearNativeCache with empty protectedIds while streaming.
        ExternalAudioStagingStore.cleanStagingCacheForNativeClear(cacheDir, emptySet())
        assertTrue("Staging directory must survive native clear during active stream copy", stagingDir.exists())

        releaseStream.countDown()
        assertTrue(
            "Timed out waiting for metadata extraction",
            inMetadata.await(5, TimeUnit.SECONDS),
        )

        val staleTmp = File(stagingDir, "stale_cross_instance.tmp").apply { writeText("stale") }
        // Call native clear again while in metadata extraction.
        ExternalAudioStagingStore.cleanStagingCacheForNativeClear(cacheDir, emptySet())
        assertFalse("Stale unreferenced .tmp file must be removed", staleTmp.exists())
        assertTrue("Staging directory must remain while in-flight file is active", stagingDir.exists())
        assertTrue("Active in-flight .tmp file must survive native clear", inFlightTempFileRef.get()!!.exists())

        releaseMetadata.countDown()
        worker.join(5_000L)
        assertFalse("Staging thread did not finish in time", worker.isAlive)
        assertNull("Unexpected exception during staging: ${errorRef.get()}", errorRef.get())

        val result = resultRef.get()
        assertTrue("Expected cross-instance staging to succeed, got $result", result is ExternalAudioStageResult.Success)
        val entry = (result as ExternalAudioStageResult.Success).entry

        // Verify a fresh store instance sees an intact index.json and file payload.
        val readerStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = { ExtractedExternalAudioMetadata() },
            coverExtractor = { null },
        )
        val resolved = readerStore.resolveStagedEntry(entry.stagedUri, touchLru = false)
        assertNotNull("Staged entry must be persisted cleanly in index.json", resolved)
        assertEquals("Cross Instance Track", resolved?.entry?.title)
        assertArrayEquals(payload, resolved?.file?.readBytes())

        // Once idle (no in-flight staging and no protected IDs), native clear removes the empty directory.
        ExternalAudioStagingStore.cleanStagingCacheForNativeClear(cacheDir, emptySet())
        assertFalse("Idle native clear with empty protectedIds should remove staging directory", stagingDir.exists())
    }

    @Test
    fun crossInstanceCleanStagingCacheWithProtectedIdsDoesNotCorruptIndexOrInFlightCommit() {
        val cacheDir = tempFolder.newFolder("staging-cross-instance-protected-clear")
        val setupStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )
        val protectedEntry = (setupStore.stageStream(
            sourceUri = "content://media/external/audio/media/401",
            displayName = "protected.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("protected-audio".toByteArray()) },
        ) as ExternalAudioStageResult.Success).entry
        val staleEntry = (setupStore.stageStream(
            sourceUri = "content://media/external/audio/media/402",
            displayName = "stale.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("stale-audio".toByteArray()) },
        ) as ExternalAudioStageResult.Success).entry

        val incomingBytes = "incoming-audio-payload".toByteArray(StandardCharsets.UTF_8)
        val inMetadata = CountDownLatch(1)
        val releaseMetadata = CountDownLatch(1)
        val stagingStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = {
                inMetadata.countDown()
                assertTrue(
                    "Timed out waiting to release metadata extraction",
                    releaseMetadata.await(5, TimeUnit.SECONDS),
                )
                ExtractedExternalAudioMetadata(durationMs = 75_000L, title = "Incoming Track")
            },
            coverExtractor = { null },
        )

        val resultRef = AtomicReference<ExternalAudioStageResult?>()
        val worker = Thread {
            resultRef.set(
                stagingStore.stageStream(
                    sourceUri = "content://media/external/audio/media/403",
                    displayName = "incoming.mp3",
                    mimeType = "audio/mpeg",
                    openInputStream = { ByteArrayInputStream(incomingBytes) },
                    protectedIds = setOf(protectedEntry.id),
                ),
            )
        }
        worker.start()

        assertTrue("Timed out waiting for incoming staging metadata phase", inMetadata.await(5, TimeUnit.SECONDS))

        // Concurrently clean cache with protectedEntry.id while stagingStore is in-flight.
        ExternalAudioStagingStore.cleanStagingCacheForNativeClear(cacheDir, setOf(protectedEntry.id))

        releaseMetadata.countDown()
        worker.join(5_000L)
        assertFalse("Staging thread did not finish in time", worker.isAlive)

        val incomingResult = resultRef.get()
        assertTrue("Expected incoming staging to succeed, got $incomingResult", incomingResult is ExternalAudioStageResult.Success)
        val incomingEntry = (incomingResult as ExternalAudioStageResult.Success).entry

        val verifierStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = { ExtractedExternalAudioMetadata() },
            coverExtractor = { null },
        )
        assertNotNull("Protected entry must remain in index", verifierStore.resolveStagedEntry(protectedEntry.stagedUri, touchLru = false))
        assertNull("Unprotected stale entry must have been removed", verifierStore.resolveStagedEntry(staleEntry.stagedUri, touchLru = false))
        val resolvedIncoming = verifierStore.resolveStagedEntry(incomingEntry.stagedUri, touchLru = false)
        assertNotNull("Incoming entry must be persisted cleanly in index", resolvedIncoming)
        assertArrayEquals(incomingBytes, resolvedIncoming?.file?.readBytes())
    }

    @Test
    fun failedStageStreamReleasesInFlightRegistrationSoEmptyDirCanBeRemoved() {
        val cacheDir = tempFolder.newFolder("staging-failed-stream-cleanup")
        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = { ExtractedExternalAudioMetadata() },
            coverExtractor = { null },
        )

        val failure = store.stageStream(
            sourceUri = "content://media/external/audio/media/501",
            displayName = "broken.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { throw IOException("simulated read error") },
        )
        assertTrue("Expected Failure on stream IOException", failure is ExternalAudioStageResult.Failure)

        ExternalAudioStagingStore.cleanStagingCacheForNativeClear(cacheDir, emptySet())
        assertFalse(
            "Empty staging dir should be removed once failed staging releases its in-flight registration",
            ExternalAudioStagingStore.stagingDirFor(cacheDir).exists(),
        )
    }

    @Test
    fun rethrowsVirtualMachineErrorAndLogsNonFatalErrorsInMetadataAndCoverExtractors() {
        val cacheDir = tempFolder.newFolder("staging-vm-error-and-logs")
        val warnings = mutableListOf<String>()

        // 1. stageStream: non-fatal Throwable from metadataExtractor degrades and logs warning.
        val nonFatalStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = { throw IllegalStateException("decoder-error-secret-path") },
            coverExtractor = { throw IllegalArgumentException("cover-decode-error") },
            warningLogger = { warnings.add(it) },
        )
        val staged = nonFatalStore.stageStream(
            sourceUri = "content://media/external/audio/media/701",
            displayName = "track.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("mp3-bytes".toByteArray()) },
        ) as ExternalAudioStageResult.Success
        assertTrue(
            "Expected metadataExtractor warning log, got: $warnings",
            warnings.any { it.contains("metadataExtractor failed: IllegalStateException") },
        )
        assertFalse(
            "Warning log must not leak raw exception message",
            warnings.any { it.contains("decoder-error-secret-path") },
        )

        // 2. extractEmbeddedCover: non-fatal Throwable returns null and logs warning.
        warnings.clear()
        assertNull(nonFatalStore.extractEmbeddedCover(staged.entry.stagedUri))
        assertTrue(
            "Expected coverExtractor warning log, got: $warnings",
            warnings.any { it.contains("coverExtractor failed: IllegalArgumentException") },
        )

        // 3. stageStream: VirtualMachineError from metadataExtractor must be rethrown.
        val oomMetadataStore = ExternalAudioStagingStore(
            cacheDir = tempFolder.newFolder("staging-oom-metadata"),
            metadataExtractor = { throw OutOfMemoryError("simulated-oom-metadata") },
            coverExtractor = { null },
            warningLogger = { warnings.add(it) },
        )
        try {
            oomMetadataStore.stageStream(
                sourceUri = "content://media/external/audio/media/702",
                displayName = "oom.mp3",
                mimeType = "audio/mpeg",
                openInputStream = { ByteArrayInputStream("mp3-bytes".toByteArray()) },
            )
            fail("Expected OutOfMemoryError to be rethrown from stageStream")
        } catch (_: OutOfMemoryError) {
            // Expected.
        }

        // 4. extractEmbeddedCover: VirtualMachineError from coverExtractor must be rethrown.
        val oomCoverStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { throw OutOfMemoryError("simulated-oom-cover") },
            warningLogger = { warnings.add(it) },
        )
        try {
            oomCoverStore.extractEmbeddedCover(staged.entry.stagedUri)
            fail("Expected OutOfMemoryError to be rethrown from extractEmbeddedCover")
        } catch (_: OutOfMemoryError) {
            // Expected.
        }

        // 5. Companion MediaMetadataRetriever helpers rethrow VirtualMachineError and log non-fatal errors.
        val dummyFile = tempFolder.newFile("dummy-audio.mp3").apply { writeText("bytes") }
        warnings.clear()
        val fallbackMeta = ExternalAudioStagingStore.extractMetadataWithMediaMetadataRetriever(
            file = dummyFile,
            warningLogger = { warnings.add(it) },
            retrieverFactory = {
                object : MediaMetadataRetriever() {
                    override fun setDataSource(path: String?) {
                        throw RuntimeException("bad-media")
                    }

                    override fun release() {
                        throw IllegalStateException("release-failed")
                    }
                }
            },
        )
        assertEquals(0L, fallbackMeta.durationMs)
        assertTrue(warnings.any { it.contains("extractMetadata failed: RuntimeException") })
        assertTrue(warnings.any { it.contains("extractMetadata retriever.release failed: IllegalStateException") })

        try {
            ExternalAudioStagingStore.extractMetadataWithMediaMetadataRetriever(
                file = dummyFile,
                warningLogger = { warnings.add(it) },
                retrieverFactory = {
                    object : MediaMetadataRetriever() {
                        override fun setDataSource(path: String?) {
                            throw OutOfMemoryError("oom-in-metadata")
                        }
                    }
                },
            )
            fail("Expected OutOfMemoryError from extractMetadataWithMediaMetadataRetriever")
        } catch (_: OutOfMemoryError) {
            // Expected.
        }

        warnings.clear()
        assertNull(
            ExternalAudioStagingStore.extractEmbeddedCoverWithMediaMetadataRetriever(
                file = dummyFile,
                warningLogger = { warnings.add(it) },
                retrieverFactory = {
                    object : MediaMetadataRetriever() {
                        override fun setDataSource(path: String?) {
                            throw RuntimeException("cover-read-failed")
                        }

                        override fun release() {
                            throw IllegalStateException("cover-release-failed")
                        }
                    }
                },
            ),
        )
        assertTrue(warnings.any { it.contains("extractEmbeddedCover failed: RuntimeException") })
        assertTrue(warnings.any { it.contains("extractEmbeddedCover retriever.release failed: IllegalStateException") })

        try {
            ExternalAudioStagingStore.extractEmbeddedCoverWithMediaMetadataRetriever(
                file = dummyFile,
                warningLogger = { warnings.add(it) },
                retrieverFactory = {
                    object : MediaMetadataRetriever() {
                        override fun setDataSource(path: String?) {
                            throw OutOfMemoryError("oom-in-cover")
                        }
                    }
                },
            )
            fail("Expected OutOfMemoryError from extractEmbeddedCoverWithMediaMetadataRetriever")
        } catch (_: OutOfMemoryError) {
            // Expected.
        }
    }

    @Test
    fun logsSanitizedWarningsOnCorruptIndexAndContentUriFailuresAndPropagatesOpenStreamErrorDetail() {
        val cacheDir = tempFolder.newFolder("staging-corrupt-index-and-uri")
        val stagingDir = ExternalAudioStagingStore.stagingDirFor(cacheDir).apply { mkdirs() }
        File(stagingDir, ExternalAudioStagingStore.INDEX_FILE_NAME).writeText("{corrupt-json")

        val warnings = mutableListOf<String>()
        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
            warningLogger = { warnings.add(it) },
        )

        assertTrue(store.listEntries().isEmpty())
        assertTrue(
            "Expected readIndexLocked warning log, got: $warnings",
            warnings.any { it.contains("readIndexLocked failed: JSONException") },
        )
        assertFalse(
            "Index warning log must not leak absolute cache path",
            warnings.any { it.contains(cacheDir.absolutePath) },
        )

        val uriString = "content://com.android.providers.downloads.documents/document/99?token=secret_query"

        // 1. SecurityException on openInputStream propagates class name in Failure.detail and logs sanitized warnings.
        warnings.clear()
        val secResult = store.stageContentUriWithResolvers(
            uriString = uriString,
            fallbackMimeType = "audio/mpeg",
            getType = { throw IllegalArgumentException("secret-uri-token=123") },
            queryDisplayNameAndSize = { throw IllegalStateException("secret-query-error") },
            openStream = { throw SecurityException("/data/user/0/private/secret.mp3") },
        )
        assertTrue(secResult is ExternalAudioStageResult.Failure)
        val secFailure = secResult as ExternalAudioStageResult.Failure
        assertEquals(ExternalAudioStagingStore.REASON_UNREADABLE_AUDIO, secFailure.reason)
        assertEquals("SecurityException", secFailure.detail)
        assertTrue(warnings.any { it.contains("stageContentUri getType failed: IllegalArgumentException") })
        assertTrue(warnings.any { it.contains("stageContentUri query failed: IllegalStateException") })
        assertTrue(warnings.any { it.contains("stageContentUri openInputStream failed: SecurityException") })
        assertFalse(warnings.any { it.contains("secret_query") || it.contains("/data/user/0/private") })

        // 2. FileNotFoundException on openInputStream is distinguished in Failure.detail.
        warnings.clear()
        val notFoundResult = store.stageContentUriWithResolvers(
            uriString = uriString,
            fallbackMimeType = "audio/mpeg",
            getType = { "audio/mpeg" },
            queryDisplayNameAndSize = { "missing.mp3" to -1L },
            openStream = { throw FileNotFoundException("/sdcard/private/missing.mp3") },
        )
        assertTrue(notFoundResult is ExternalAudioStageResult.Failure)
        val notFoundFailure = notFoundResult as ExternalAudioStageResult.Failure
        assertEquals(ExternalAudioStagingStore.REASON_UNREADABLE_AUDIO, notFoundFailure.reason)
        assertEquals("FileNotFoundException", notFoundFailure.detail)
        assertTrue(warnings.any { it.contains("stageContentUri openInputStream failed: FileNotFoundException") })
    }

    @Test
    fun stagesContentUrisWithUnencodedSpacesBracketsCjkPlusAndRejectsEncodedControlOrTraversal() {
        val cacheDir = tempFolder.newFolder("staging-lenient-uri")
        val audioBytes = "FLAC-AUDIO-BYTES".toByteArray(StandardCharsets.UTF_8)
        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = makeMetadataExtractor(title = "晴天", artist = "周杰伦", hasEmbeddedCover = false),
            coverExtractor = { null },
        )

        val lenientUri = "content://com.example.files/external/[FLAC] 周杰伦 - 晴天 + Live (2024).flac"
        val resolverResult = store.stageContentUriWithResolvers(
            uriString = lenientUri,
            fallbackMimeType = "audio/flac",
            getType = { "audio/flac" },
            queryDisplayNameAndSize = { "[FLAC] 周杰伦 - 晴天 + Live (2024).flac" to audioBytes.size.toLong() },
            openStream = { ByteArrayInputStream(audioBytes) },
        )
        assertTrue("Expected staging success for lenient content:// URI", resolverResult is ExternalAudioStageResult.Success)
        val stagedEntry = (resolverResult as ExternalAudioStageResult.Success).entry
        assertEquals("[FLAC] 周杰伦 - 晴天 + Live (2024).flac", stagedEntry.displayName)
        assertEquals("audio/flac", stagedEntry.mimeType)

        val maliciousUris = listOf(
            "content://com.example.files/external/song%00.flac",
            "content://com.example.files/external/song\r\n.flac",
            "content://com.example.files/external/%2e%2e/secret.flac",
            "file:///sdcard/Music/[FLAC] 周杰伦 - 晴天.flac",
        )
        for (badUri in maliciousUris) {
            val result = store.stageStream(
                sourceUri = badUri,
                displayName = "song.flac",
                mimeType = "audio/flac",
                openInputStream = { ByteArrayInputStream(audioBytes) },
            )
            assertTrue("Expected rejection for $badUri", result is ExternalAudioStageResult.Failure)
            assertEquals(
                ExternalAudioStagingStore.REASON_INVALID_AUDIO_URI,
                (result as ExternalAudioStageResult.Failure).reason,
            )
        }
    }

    @Test
    fun throttlesLruDiskWritesWithinWindowAndPersistsAfterThrottleExpires() {
        val cacheDir = tempFolder.newFolder("staging-lru-throttle")
        var clock = 100_000L
        val setupStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            clockMs = { clock },
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )
        val entry = (setupStore.stageStream(
            sourceUri = "content://media/audio/throttle/1",
            displayName = "throttle.flac",
            mimeType = "audio/flac",
            openInputStream = { ByteArrayInputStream("flac-bytes".toByteArray(StandardCharsets.UTF_8)) },
        ) as ExternalAudioStageResult.Success).entry

        // Simulate cold start on a fresh store instance.
        setupStore.invalidateIndexCacheForTesting()
        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            clockMs = { clock },
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )

        // 50 consecutive Range-like touches within the 60s throttle window -> 1 cold read, 0 disk writes.
        for (i in 1..50) {
            clock = 100_000L + i * 1_000L
            val resolved = store.resolveStagedEntry(entry.stagedUri, touchLru = true)
            assertNotNull(resolved)
            assertEquals(100_000L, resolved?.entry?.lastAccessedAtMs)
        }
        assertEquals(1, store.indexDiskReadCount.get())
        assertEquals(0, store.indexDiskWriteCount.get())

        // Advancing 60s triggers exactly 1 atomic write and persists updated lastAccessedAtMs.
        clock = 160_000L
        val refreshed = store.resolveStagedEntry(entry.stagedUri, touchLru = true)
        assertNotNull(refreshed)
        assertEquals(160_000L, refreshed?.entry?.lastAccessedAtMs)
        assertEquals(1, store.indexDiskReadCount.get())
        assertEquals(1, store.indexDiskWriteCount.get())

        // Verify persistence after simulated process restart.
        store.invalidateIndexCacheForTesting()
        val restartedStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            clockMs = { clock },
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )
        val persisted = restartedStore.resolveStagedEntry(entry.stagedUri, touchLru = false)
        assertEquals(160_000L, persisted?.entry?.lastAccessedAtMs)
        assertEquals(1, restartedStore.indexDiskReadCount.get())
        assertEquals(0, restartedStore.indexDiskWriteCount.get())

        // Clock rollback (now < lastAccessedAtMs) also triggers a write to realign LRU timestamp.
        clock = 150_000L
        val rolledBack = store.resolveStagedEntry(entry.stagedUri, touchLru = true)
        assertEquals(150_000L, rolledBack?.entry?.lastAccessedAtMs)
        assertEquals(2, store.indexDiskWriteCount.get())
    }

    @Test
    fun purgesDeletedOrSymlinkedBackingFileEvenWhenMemoryCacheIsWarm() {
        val cacheDir = tempFolder.newFolder("staging-warm-cache-purge")
        val outsideSecret = tempFolder.newFile("outside-secret.txt").apply { writeText("secret") }
        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )
        val entryDeleted = (store.stageStream(
            sourceUri = "content://media/audio/purge/1",
            displayName = "deleted.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("deleted-bytes".toByteArray(StandardCharsets.UTF_8)) },
        ) as ExternalAudioStageResult.Success).entry
        val entrySymlink = (store.stageStream(
            sourceUri = "content://media/audio/purge/2",
            displayName = "symlink.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("symlink-bytes".toByteArray(StandardCharsets.UTF_8)) },
        ) as ExternalAudioStageResult.Success).entry

        // Warm memory cache.
        assertNotNull(store.resolveStagedEntry(entryDeleted.stagedUri, touchLru = false))
        assertNotNull(store.resolveStagedEntry(entrySymlink.stagedUri, touchLru = false))

        // Delete backing file while memory cache is warm -> immediate null + purge from memory & disk.
        val stagingDir = ExternalAudioStagingStore.stagingDirFor(cacheDir)
        assertTrue(File(stagingDir, entryDeleted.fileName).delete())
        assertNull(store.resolveStagedEntry(entryDeleted.stagedUri, touchLru = true))
        assertFalse(store.listEntries().any { it.id == entryDeleted.id })

        store.invalidateIndexCacheForTesting()
        assertFalse(store.listEntries().any { it.id == entryDeleted.id })

        // Re-warm cache and replace second entry with an external symlink -> immediate null + purge.
        assertNotNull(store.resolveStagedEntry(entrySymlink.stagedUri, touchLru = false))
        val symlinkFile = File(stagingDir, entrySymlink.fileName)
        assertTrue(symlinkFile.delete())
        createSymlinkOrSkip(symlinkFile, outsideSecret)

        assertNull(store.resolveStagedEntry(entrySymlink.stagedUri, touchLru = true))
        assertTrue(store.listEntries().isEmpty())
        store.invalidateIndexCacheForTesting()
        assertTrue(store.listEntries().isEmpty())
    }

    @Test
    fun synchronizesIndexCacheAcrossInstancesNativeClearAndExternalDiskMutations() {
        val cacheDir = tempFolder.newFolder("staging-cache-sync")
        val storeA = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )
        val storeB = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )
        val e1 = (storeA.stageStream(
            sourceUri = "content://media/audio/sync/1",
            displayName = "one.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("one".toByteArray()) },
        ) as ExternalAudioStageResult.Success).entry
        val e2 = (storeB.stageStream(
            sourceUri = "content://media/audio/sync/2",
            displayName = "two.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("two".toByteArray()) },
        ) as ExternalAudioStageResult.Success).entry

        // storeA immediately sees storeB's staged entry via shared directory cache without disk reads.
        val readsBefore = storeA.indexDiskReadCount.get()
        assertNotNull(storeA.resolveStagedEntry(e2.stagedUri, touchLru = false))
        assertEquals(readsBefore, storeA.indexDiskReadCount.get())

        // Native clear via companion helper immediately invalidates removed entries in storeA.
        ExternalAudioStagingStore.cleanStagingCacheForNativeClear(cacheDir, setOf(e1.id))
        assertNotNull(storeA.resolveStagedEntry(e1.stagedUri, touchLru = false))
        assertNull(storeA.resolveStagedEntry(e2.stagedUri, touchLru = false))
        assertEquals(listOf(e1.id), storeA.listEntries().map { it.id })

        // External overwrite of index.json is detected via fingerprint and safely reloaded.
        val indexFile = File(ExternalAudioStagingStore.stagingDirFor(cacheDir), ExternalAudioStagingStore.INDEX_FILE_NAME)
        val prevLastModified = indexFile.lastModified()
        indexFile.writeText("""{"version":1,"entries":[]}""", StandardCharsets.UTF_8)
        indexFile.setLastModified(prevLastModified + 2_000L)
        assertTrue(storeA.listEntries().isEmpty())
        assertTrue(storeA.indexDiskReadCount.get() > readsBefore)

        // External deletion of index.json after re-staging is also detected via fingerprint.
        val e3 = (storeA.stageStream(
            sourceUri = "content://media/audio/sync/3",
            displayName = "three.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("three".toByteArray()) },
        ) as ExternalAudioStageResult.Success).entry
        assertNotNull(storeA.resolveStagedEntry(e3.stagedUri, touchLru = false))
        assertTrue(indexFile.delete())
        assertNull(storeA.resolveStagedEntry(e3.stagedUri, touchLru = false))
        assertTrue(storeA.listEntries().isEmpty())
    }

    @Test
    fun supportsConcurrentReadsAndMixedReadWriteWithoutDeadlockOrCorruption() {
        val cacheDir = tempFolder.newFolder("staging-concurrent-rw")
        val coverBytes = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47)
        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = true),
            coverExtractor = { coverBytes },
        )
        val initialEntries = (1..8).map { i ->
            (store.stageStream(
                sourceUri = "content://media/audio/rw/$i",
                displayName = "rw-$i.flac",
                mimeType = "audio/flac",
                openInputStream = { ByteArrayInputStream("rw-payload-$i".toByteArray(StandardCharsets.UTF_8)) },
            ) as ExternalAudioStageResult.Success).entry
        }

        val startLatch = CountDownLatch(1)
        val errorRef = AtomicReference<Throwable?>()
        val readers = (0 until 4).map { tid ->
            Thread {
                try {
                    assertTrue(startLatch.await(5, TimeUnit.SECONDS))
                    for (iter in 0 until 40) {
                        val target = initialEntries[(tid + iter) % initialEntries.size]
                        val resolved = store.resolveStagedEntry(target.stagedUri, touchLru = true)
                        assertNotNull(resolved)
                        assertArrayEquals(coverBytes, store.extractEmbeddedCover(target.stagedUri))
                        assertTrue(store.listEntries().size >= initialEntries.size)
                    }
                } catch (t: Throwable) {
                    errorRef.compareAndSet(null, t)
                }
            }
        }
        val writer = Thread {
            try {
                assertTrue(startLatch.await(5, TimeUnit.SECONDS))
                for (i in 9..16) {
                    val res = store.stageStream(
                        sourceUri = "content://media/audio/rw/$i",
                        displayName = "rw-$i.flac",
                        mimeType = "audio/flac",
                        openInputStream = { ByteArrayInputStream("rw-payload-$i".toByteArray(StandardCharsets.UTF_8)) },
                        protectedIds = initialEntries.map { it.id }.toSet(),
                    )
                    assertTrue(res is ExternalAudioStageResult.Success)
                }
            } catch (t: Throwable) {
                errorRef.compareAndSet(null, t)
            }
        }

        readers.forEach { it.start() }
        writer.start()
        startLatch.countDown()
        readers.forEach { it.join(15_000L) }
        writer.join(15_000L)

        assertNull("Unexpected concurrent error: ${errorRef.get()}", errorRef.get())
        assertEquals(16, store.listEntries().size)
    }

    @Test
    fun benchmarkSequentialAndConcurrentRangeResolutionWithFullQuotaIndex() {
        val cacheDir = tempFolder.newFolder("staging-bench-optimized")
        var clock = 100_000L
        val setupStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            clockMs = { clock },
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = true),
            coverExtractor = { byteArrayOf(1, 2, 3, 4) },
        )
        val stagedUris = (1..32).map { i ->
            clock += 100L
            (setupStore.stageStream(
                sourceUri = "content://media/audio/bench/$i",
                displayName = "track-$i.flac",
                mimeType = "audio/flac",
                openInputStream = { ByteArrayInputStream("audio-payload-$i".toByteArray(StandardCharsets.UTF_8)) },
            ) as ExternalAudioStageResult.Success).entry.stagedUri
        }
        val targetUri = stagedUris.first()

        // Cold start for sequential 200 Range resolves (500ms step -> 100s span -> <= 2 LRU writes, 1 cold read).
        setupStore.invalidateIndexCacheForTesting()
        val benchStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            clockMs = { clock },
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = true),
            coverExtractor = { byteArrayOf(1, 2, 3, 4) },
        )

        val seqLatenciesNs = LongArray(200)
        val seqStartNs = System.nanoTime()
        for (i in 0 until 200) {
            clock += 500L
            val t0 = System.nanoTime()
            assertNotNull(benchStore.resolveStagedEntry(targetUri, touchLru = true))
            seqLatenciesNs[i] = System.nanoTime() - t0
        }
        val seqTotalMs = (System.nanoTime() - seqStartNs) / 1_000_000.0
        val seqReads = benchStore.indexDiskReadCount.get()
        val seqWrites = benchStore.indexDiskWriteCount.get()
        seqLatenciesNs.sort()
        val seqP95Ms = seqLatenciesNs[(seqLatenciesNs.size * 95) / 100] / 1_000_000.0

        assertTrue("Expected <= 1 cold disk read for 200 sequential resolves, got $seqReads", seqReads <= 1)
        assertTrue("Expected <= 2 throttled disk writes for 200 sequential resolves, got $seqWrites", seqWrites <= 2)

        // 4 threads x 50 calls = 200 concurrent Range resolves on active track within the throttle window.
        val readsBeforeConc = benchStore.indexDiskReadCount.get()
        val writesBeforeConc = benchStore.indexDiskWriteCount.get()
        val concLatenciesNs = LongArray(200)
        val concError = AtomicReference<Throwable?>()
        val concStartNs = System.nanoTime()
        val threads = (0 until 4).map { tid ->
            Thread {
                try {
                    for (j in 0 until 50) {
                        val idx = tid * 50 + j
                        val t0 = System.nanoTime()
                        assertNotNull(benchStore.resolveStagedEntry(targetUri, touchLru = true))
                        concLatenciesNs[idx] = System.nanoTime() - t0
                    }
                } catch (t: Throwable) {
                    concError.compareAndSet(null, t)
                }
            }
        }
        threads.forEach { it.start() }
        threads.forEach { it.join(15_000L) }
        val concTotalMs = (System.nanoTime() - concStartNs) / 1_000_000.0
        assertNull("Unexpected concurrent benchmark error: ${concError.get()}", concError.get())
        val concReads = benchStore.indexDiskReadCount.get() - readsBeforeConc
        val concWrites = benchStore.indexDiskWriteCount.get() - writesBeforeConc
        concLatenciesNs.sort()
        val concP95Ms = concLatenciesNs[(concLatenciesNs.size * 95) / 100] / 1_000_000.0

        assertEquals(0, concReads)
        assertEquals(0, concWrites)
        println(
            "OPTIMIZED_BENCH seqTotalMs=%.2f seqP95Ms=%.3f seqReads=%d seqWrites=%d "
                .format(java.util.Locale.US, seqTotalMs, seqP95Ms, seqReads, seqWrites) +
                "concTotalMs=%.2f concP95Ms=%.3f concReads=%d concWrites=%d"
                    .format(java.util.Locale.US, concTotalMs, concP95Ms, concReads, concWrites),
        )
    }

    @Test
    fun evictsInThreeTiersUnprotectedThenSoftQueueThenSoftPlayingAndNeverHardProtected() {
        val cacheDir = tempFolder.newFolder("staging-three-tier-eviction")
        var clock = 1_000L
        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            maxFileCount = 3,
            maxTotalBytes = 300L,
            maxFileBytes = 200L,
            clockMs = { clock },
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )

        fun stage(name: String, size: Int = 50, hard: Set<String> = emptySet(), soft: Set<String> = emptySet(), playing: Set<String> = emptySet()) =
            (store.stageStream(
                sourceUri = "content://media/audio/$name",
                displayName = "$name.mp3",
                mimeType = "audio/mpeg",
                openInputStream = { ByteArrayInputStream(ByteArray(size) { 1 }) },
                protectedIds = hard,
                softProtectedIds = soft,
                softProtectedPlayingIds = playing,
            ) as ExternalAudioStageResult.Success).entry

        // Oldest is soft-playing (t=1000), next is soft-queue (t=2000), newest is unprotected stale cache (t=3000).
        val oldPlaying = stage("old-playing")
        clock = 2_000L
        val oldQueue = stage("old-queue")
        clock = 3_000L
        val unprotectedStale = stage("unprotected-stale")

        val softQueue = setOf(oldPlaying.id, oldQueue.id)
        val softPlaying = setOf(oldPlaying.id)

        // New track 1: even though unprotectedStale is newest, Tier 0 (unprotected) must be evicted first.
        clock = 4_000L
        val new1 = stage("new-1", hard = emptySet(), soft = softQueue, playing = softPlaying)
        assertNull("Unprotected stale entry must be evicted before any soft-protected entry", store.resolveStagedEntry(unprotectedStale.stagedUri, false))
        assertNotNull("Soft-protected queue entry must survive while unprotected cache can be evicted", store.resolveStagedEntry(oldQueue.stagedUri, false))
        assertNotNull("Soft-protected playing entry must survive", store.resolveStagedEntry(oldPlaying.stagedUri, false))

        // New track 2: Tier 1 (oldQueue) must be evicted before Tier 2 (oldPlaying).
        clock = 5_000L
        val new2 = stage("new-2", hard = setOf(new1.id), soft = softQueue, playing = softPlaying)
        assertNull("Soft-protected non-playing queue entry must be evicted before playing entry", store.resolveStagedEntry(oldQueue.stagedUri, false))
        assertNotNull("Soft-protected playing entry must survive when non-playing queue entry suffices", store.resolveStagedEntry(oldPlaying.stagedUri, false))
        assertNotNull(store.resolveStagedEntry(new1.stagedUri, false))
        assertNotNull(store.resolveStagedEntry(new2.stagedUri, false))

        // New track 3: now only Tier 2 (oldPlaying) can be evicted; hard-protected new1 & new2 must never be evicted.
        clock = 6_000L
        val new3 = stage("new-3", hard = setOf(new1.id, new2.id), soft = softQueue, playing = softPlaying)
        assertNull("Soft-protected playing entry must be evicted when quota is still needed", store.resolveStagedEntry(oldPlaying.stagedUri, false))
        assertNotNull(store.resolveStagedEntry(new1.stagedUri, false))
        assertNotNull(store.resolveStagedEntry(new2.stagedUri, false))
        assertNotNull(store.resolveStagedEntry(new3.stagedUri, false))

        // New track 4 in the same batch exceeds hard-protected maxFileCount=3 -> must fail without evicting new1..new3.
        clock = 7_000L
        val overflow = store.stageStream(
            sourceUri = "content://media/audio/new-4",
            displayName = "new-4.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream(ByteArray(50) { 2 }) },
            protectedIds = setOf(new1.id, new2.id, new3.id),
            softProtectedIds = softQueue,
            softProtectedPlayingIds = softPlaying,
        )
        assertTrue(overflow is ExternalAudioStageResult.Failure)
        assertEquals(ExternalAudioStagingStore.REASON_QUOTA_EXCEEDED, (overflow as ExternalAudioStageResult.Failure).reason)
        assertNotNull(store.resolveStagedEntry(new1.stagedUri, false))
        assertNotNull(store.resolveStagedEntry(new2.stagedUri, false))
        assertNotNull(store.resolveStagedEntry(new3.stagedUri, false))
    }

    @Test
    fun replacesFull32TrackQuotaWithSingleTrackAndFullNew32TrackBatchWithoutDeadlock() {
        val cacheDir = tempFolder.newFolder("staging-full-32-replacement")
        var clock = 10_000L
        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            maxFileCount = ExternalAudioStagingStore.DEFAULT_MAX_FILE_COUNT,
            maxTotalBytes = ExternalAudioStagingStore.DEFAULT_MAX_TOTAL_BYTES,
            maxFileBytes = ExternalAudioStagingStore.DEFAULT_MAX_FILE_BYTES,
            clockMs = { clock },
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )

        // Stage full 32-track batch A.
        val batchAIds = LinkedHashSet<String>()
        for (i in 1..32) {
            clock += 10L
            val res = store.stageStream(
                sourceUri = "content://media/audio/a/$i",
                displayName = "a-$i.mp3",
                mimeType = "audio/mpeg",
                openInputStream = { ByteArrayInputStream("batch-a-$i".toByteArray(StandardCharsets.UTF_8)) },
                protectedIds = batchAIds,
            ) as ExternalAudioStageResult.Success
            batchAIds.add(res.entry.id)
        }
        assertEquals(32, store.listEntries().size)
        val batchAPlaying = batchAIds.first()

        // Open 1 new track while batch A (32 tracks) is soft-protected: must succeed and keep batchAPlaying alive.
        clock += 10L
        val singleResult = store.stageStream(
            sourceUri = "content://media/audio/single/1",
            displayName = "single.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("single-track".toByteArray(StandardCharsets.UTF_8)) },
            protectedIds = emptySet(),
            softProtectedIds = batchAIds,
            softProtectedPlayingIds = setOf(batchAPlaying),
        )
        assertTrue("Expected single new track to replace 1 non-playing old track", singleResult is ExternalAudioStageResult.Success)
        assertTrue("Old playing track should survive when only 1 slot is needed", store.isStagedUriAvailable(batchAPlaying))
        assertEquals(32, store.listEntries().size)

        // Now stage a full 32-track batch B while previous active set is soft-protected: all 32 must succeed.
        val batchBIds = LinkedHashSet<String>()
        for (i in 1..32) {
            clock += 10L
            val res = store.stageStream(
                sourceUri = "content://media/audio/b/$i",
                displayName = "b-$i.mp3",
                mimeType = "audio/mpeg",
                openInputStream = { ByteArrayInputStream("batch-b-$i".toByteArray(StandardCharsets.UTF_8)) },
                protectedIds = batchBIds,
                softProtectedIds = batchAIds,
                softProtectedPlayingIds = setOf(batchAPlaying),
            )
            assertTrue("Expected batch B track $i to succeed without quota deadlock", res is ExternalAudioStageResult.Success)
            batchBIds.add((res as ExternalAudioStageResult.Success).entry.id)
        }
        assertEquals(32, batchBIds.size)
        assertEquals(batchBIds, store.listEntries().map { it.id }.toSet())
    }

    @Test
    fun replacesNearFullTotalByteQuotaWithoutDeadlockAndPreservesPlayingWhenPartialEvictionSuffices() {
        val cacheDir = tempFolder.newFolder("staging-full-bytes-replacement")
        var clock = 20_000L
        // Proportional to 512 MiB total / 256 MiB per file.
        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            maxFileCount = 32,
            maxTotalBytes = 512L,
            maxFileBytes = 256L,
            clockMs = { clock },
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )

        val oldPlaying = (store.stageStream(
            sourceUri = "content://media/audio/big/1",
            displayName = "big1.flac",
            mimeType = "audio/flac",
            expectedSizeBytes = 250L,
            openInputStream = { ByteArrayInputStream(ByteArray(250) { 1 }) },
        ) as ExternalAudioStageResult.Success).entry
        clock += 100L
        val oldQueue = (store.stageStream(
            sourceUri = "content://media/audio/big/2",
            displayName = "big2.flac",
            mimeType = "audio/flac",
            expectedSizeBytes = 250L,
            openInputStream = { ByteArrayInputStream(ByteArray(250) { 2 }) },
            protectedIds = setOf(oldPlaying.id),
        ) as ExternalAudioStageResult.Success).entry
        // Total is now 500 / 512 bytes.

        // Incoming 200-byte track needs 188 bytes freed -> evicts oldQueue (250 bytes), keeps oldPlaying (250 bytes).
        clock += 100L
        val partial = store.stageStream(
            sourceUri = "content://media/audio/big/3",
            displayName = "big3.flac",
            mimeType = "audio/flac",
            expectedSizeBytes = 200L,
            openInputStream = { ByteArrayInputStream(ByteArray(200) { 3 }) },
            protectedIds = emptySet(),
            softProtectedIds = setOf(oldPlaying.id, oldQueue.id),
            softProtectedPlayingIds = setOf(oldPlaying.id),
        )
        assertTrue(partial is ExternalAudioStageResult.Success)
        assertFalse(store.isStagedUriAvailable(oldQueue.stagedUri))
        assertTrue(store.isStagedUriAvailable(oldPlaying.stagedUri))
        val partialEntry = (partial as ExternalAudioStageResult.Success).entry

        // Second 250-byte track in same batch -> total would be 250 + 200 + 250 = 700 > 512 -> evicts oldPlaying (Tier 2).
        clock += 100L
        val full = store.stageStream(
            sourceUri = "content://media/audio/big/4",
            displayName = "big4.flac",
            mimeType = "audio/flac",
            expectedSizeBytes = 250L,
            openInputStream = { ByteArrayInputStream(ByteArray(250) { 4 }) },
            protectedIds = setOf(partialEntry.id),
            softProtectedIds = setOf(oldPlaying.id, oldQueue.id),
            softProtectedPlayingIds = setOf(oldPlaying.id),
        )
        assertTrue(full is ExternalAudioStageResult.Success)
        assertFalse(store.isStagedUriAvailable(oldPlaying.stagedUri))
        assertTrue(store.isStagedUriAvailable(partialEntry.stagedUri))
        assertTrue(store.isStagedUriAvailable((full as ExternalAudioStageResult.Success).entry.stagedUri))
    }

    @Test
    fun recognizesAndStagesApplicationOggWithExtensionlessOpaqueUriWhileRejectingOctetStream() {
        assertEquals("ogg", ExternalAudioStagingStore.resolveAudioExtension(null, "application/ogg"))
        assertEquals("ogg", ExternalAudioStagingStore.resolveAudioExtension("opaque-42", " APPLICATION/OGG; codecs=opus "))
        assertTrue(ExternalAudioStagingStore.isSupportedExternalAudio(null, "application/ogg"))
        assertTrue(ExternalAudioStagingStore.isSupportedExternalAudio("opaque-42", "APPLICATION/OGG; codecs=vorbis"))
        assertFalse(ExternalAudioStagingStore.isSupportedExternalAudio("opaque-42", "application/octet-stream"))

        val cacheDir = tempFolder.newFolder("staging-application-ogg")
        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = makeMetadataExtractor(hasEmbeddedCover = false),
            coverExtractor = { null },
        )
        val oggBytes = "OggS-fake-vorbis-payload".toByteArray(StandardCharsets.UTF_8)
        val result = store.stageStream(
            sourceUri = "content://com.android.providers.downloads.documents/document/999",
            displayName = null,
            mimeType = "application/ogg",
            openInputStream = { ByteArrayInputStream(oggBytes) },
        )
        assertTrue("Expected application/ogg stream to stage successfully", result is ExternalAudioStageResult.Success)
        val entry = (result as ExternalAudioStageResult.Success).entry
        assertTrue("Expected .ogg staged file name, got ${entry.fileName}", entry.fileName.endsWith(".ogg"))
        assertEquals("Audio.ogg", entry.displayName)
        assertEquals("audio/ogg", entry.mimeType)
        assertArrayEquals(oggBytes, result.file.readBytes())
    }
}