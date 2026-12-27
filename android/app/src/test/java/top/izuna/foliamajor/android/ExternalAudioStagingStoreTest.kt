package top.izuna.foliamajor.android

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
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
import java.nio.charset.StandardCharsets
import java.nio.file.Files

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
}
