package top.izuna.foliamajor.android

// 外部音频分层保护淘汰、失败回滚保活与 application/ogg 清单及解析集成单元测试。
import android.content.Intent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import top.izuna.foliamajor.android.local.ExternalAudioStagingStore
import top.izuna.foliamajor.android.local.ExtractedExternalAudioMetadata
import java.io.ByteArrayInputStream
import java.io.File
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicLong

class ExternalAudioTieredEvictionAndOggTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private fun resolveManifestFile(): File {
        val candidates = listOf(
            File("src/main/AndroidManifest.xml"),
            File("app/src/main/AndroidManifest.xml"),
            File("android/app/src/main/AndroidManifest.xml"),
        )
        return candidates.firstOrNull { it.isFile }
            ?: error("Unable to locate AndroidManifest.xml from ${File(".").absolutePath}")
    }

    @Test
    fun manifestDeclaresApplicationOggForAllExternalAudioFiltersAndParserAcceptsOpaqueOgg() {
        val manifest = resolveManifestFile().readText()
        val intentFilters = Regex("""<intent-filter>[\s\S]*?</intent-filter>""")
            .findAll(manifest)
            .map { it.value }
            .toList()

        val sendAudioFilter = intentFilters.firstOrNull {
            it.contains("android.intent.action.SEND\"") && it.contains("audio/*")
        }
        val sendMultipleAudioFilter = intentFilters.firstOrNull {
            it.contains("android.intent.action.SEND_MULTIPLE\"") && it.contains("audio/*")
        }
        val viewContentAudioFilter = intentFilters.firstOrNull {
            it.contains("android.intent.action.VIEW\"") && it.contains("android:scheme=\"content\"") && it.contains("audio/*")
        }

        assertNotNull("Expected SEND audio intent-filter in AndroidManifest.xml", sendAudioFilter)
        assertNotNull("Expected SEND_MULTIPLE audio intent-filter in AndroidManifest.xml", sendMultipleAudioFilter)
        assertNotNull("Expected content VIEW audio intent-filter in AndroidManifest.xml", viewContentAudioFilter)
        assertTrue(sendAudioFilter?.contains("android:mimeType=\"application/ogg\"") == true)
        assertTrue(sendMultipleAudioFilter?.contains("android:mimeType=\"application/ogg\"") == true)
        assertTrue(viewContentAudioFilter?.contains("android:mimeType=\"application/ogg\"") == true)

        val opaqueOggUri = "content://com.android.providers.downloads.documents/document/88"
        val extracted = MainActivityExternalAudioCoordinator.extractCandidateIntent(
            input = ExternalAudioIntentExtractInput(
                action = IncomingIntentParser.ACTION_VIEW,
                mimeType = null,
                dataUri = ExternalAudioUriCandidate(rawUri = opaqueOggUri, scheme = "content", lastPathSegment = "88"),
            ),
            mimeTypeResolver = { "application/ogg" },
        )
        assertNotNull(extracted)
        assertEquals(listOf(opaqueOggUri), extracted?.candidateUris)
        assertEquals("application/ogg", extracted?.resolvedMimeType)

        val parsed = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_VIEW,
                dataUri = opaqueOggUri,
                mimeType = extracted?.resolvedMimeType,
            ),
        )
        assertTrue(parsed is ParsedIncomingIntent.ExternalIntent)
        val payload = (parsed as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals(IncomingIntentParser.KIND_AUDIO, payload.kind)
        assertEquals("application/ogg", payload.mimeType)
    }

    @Test
    fun extractCandidateIntentAcceptsApplicationOggAcrossViewSendAndSendMultiple() {
        val opaqueUri = "content://com.whatsapp.provider.media/item/77"
        val extractedView = MainActivityExternalAudioCoordinator.extractCandidateIntent(
            input = ExternalAudioIntentExtractInput(
                action = IncomingIntentParser.ACTION_VIEW,
                mimeType = null,
                dataUri = ExternalAudioUriCandidate(rawUri = opaqueUri, scheme = "content", lastPathSegment = "77"),
            ),
            mimeTypeResolver = { "APPLICATION/OGG; codecs=opus" },
        )
        assertEquals(listOf(opaqueUri), extractedView?.candidateUris)
        assertEquals("application/ogg", extractedView?.resolvedMimeType)

        val extractedSend = MainActivityExternalAudioCoordinator.extractCandidateIntent(
            input = ExternalAudioIntentExtractInput(
                action = IncomingIntentParser.ACTION_SEND,
                mimeType = "application/ogg",
            ),
        )
        assertEquals(emptyList<String>(), extractedSend?.candidateUris)
        assertEquals("application/ogg", extractedSend?.resolvedMimeType)

        val extractedSendMultiple = MainActivityExternalAudioCoordinator.extractCandidateIntent(
            input = ExternalAudioIntentExtractInput(
                action = IncomingIntentParser.ACTION_SEND_MULTIPLE,
                mimeType = "application/ogg; codecs=vorbis",
                streamUris = listOf(ExternalAudioUriCandidate(opaqueUri)),
            ),
        )
        assertEquals(listOf(opaqueUri), extractedSendMultiple?.candidateUris)
    }

    @Test
    fun handleIncomingExternalAudioPreservesPreviousActiveStateOnFullFailureAndReplacesFullQuotaOnSuccess() {
        val cacheDir = tempFolder.newFolder("coord-full-quota-and-rollback")
        var clock = 1_000L
        val store = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            maxFileCount = 32,
            maxTotalBytes = ExternalAudioStagingStore.DEFAULT_MAX_TOTAL_BYTES,
            maxFileBytes = ExternalAudioStagingStore.DEFAULT_MAX_FILE_BYTES,
            clockMs = { clock },
            metadataExtractor = { ExtractedExternalAudioMetadata(durationMs = 60_000L) },
            coverExtractor = { null },
        )
        val seq = AtomicLong(0L)
        val delivered = mutableListOf<ExternalIntentPayload>()
        FoliaAndroidPlugin.clearActiveExternalAudioIds()
        try {
            fun runBatch(uris: List<String>, failAll: Boolean = false) {
                MainActivityExternalAudioCoordinator.handleIncomingExternalAudio(
                    action = IncomingIntentParser.ACTION_SEND_MULTIPLE,
                    mimeType = "audio/*",
                    candidateUris = uris,
                    nextSeq = { seq.incrementAndGet() },
                    onClearConsumedIntent = {},
                    activeProtectedIdsProvider = { FoliaAndroidPlugin.activeExternalAudioIdsSnapshot() },
                    activePlayingIdProvider = { FoliaAndroidPlugin.activePlayingExternalAudioIdSnapshot() },
                    stageUri = { rawUri, fallbackMime, hard, soft, softPlaying ->
                        clock += 10L
                        store.stageStream(
                            sourceUri = rawUri,
                            displayName = rawUri.substringAfterLast('/'),
                            mimeType = fallbackMime,
                            openInputStream = {
                                if (failAll) null else ByteArrayInputStream("audio-$rawUri".toByteArray(StandardCharsets.UTF_8))
                            },
                            protectedIds = hard,
                            softProtectedIds = soft,
                            softProtectedPlayingIds = softPlaying,
                        )
                    },
                    isStagedUriAvailable = { store.isStagedUriAvailable(it) },
                    onUpdateActiveExternalAudioIds = { FoliaAndroidPlugin.setActiveExternalAudioIds(it) },
                    executeAsync = { it.run() },
                    runOnUiThread = { it.run() },
                    isHostDestroyedOrFinishing = { false },
                    onDeliverPayload = { delivered.add(it) },
                )
            }

            // 1) Stage full 32-track batch A.
            runBatch((1..32).map { "content://media/audio/a-$it.mp3" })
            val batchAActive = FoliaAndroidPlugin.activeExternalAudioIdsSnapshot()
            assertEquals(32, batchAActive.size)
            assertEquals(32, store.listEntries().size)

            // 2) Full-failure corrupt batch must NOT clear active IDs or delete any batch A files.
            runBatch(listOf("content://media/audio/corrupt.mp3"), failAll = true)
            assertEquals(batchAActive, FoliaAndroidPlugin.activeExternalAudioIdsSnapshot())
            assertEquals(32, store.listEntries().size)
            assertEquals(IncomingIntentParser.KIND_UNSUPPORTED, delivered.last().kind)
            assertEquals(ExternalAudioStagingStore.REASON_UNREADABLE_AUDIO, delivered.last().reason)

            // 3) New full 32-track batch B succeeds and replaces active external audio IDs without deadlock.
            runBatch((1..32).map { "content://media/audio/b-$it.mp3" })
            val batchBActive = FoliaAndroidPlugin.activeExternalAudioIdsSnapshot()
            assertEquals(32, batchBActive.size)
            assertTrue(batchBActive.intersect(batchAActive).isEmpty())
            assertEquals(IncomingIntentParser.KIND_AUDIO, delivered.last().kind)
            assertEquals(32, delivered.last().audioItems?.size)
        } finally {
            FoliaAndroidPlugin.clearActiveExternalAudioIds()
        }
    }
}
