package top.izuna.foliamajor.android

// MainActivityExternalAudioCoordinator 候选提取与批量暂存编排的纯 Kotlin JVM 单元测试。
import android.net.TestUri
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.local.AndroidLocalLibraryHelper
import top.izuna.foliamajor.android.local.ExternalAudioStageResult
import top.izuna.foliamajor.android.local.ExternalAudioStagingStore
import top.izuna.foliamajor.android.local.StagedExternalAudioEntry
import java.io.File
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

class MainActivityExternalAudioCoordinatorTest {

    private fun stagedEntry(
        id: String,
        displayName: String = "track.mp3",
        mimeType: String = "audio/mpeg",
    ): StagedExternalAudioEntry = StagedExternalAudioEntry(
        id = id,
        fileName = "$id.mp3",
        displayName = displayName,
        mimeType = mimeType,
        fileSize = 2048L,
        durationMs = 180_000L,
        title = "Title-$id",
        artist = "Artist-$id",
        album = "Album-$id",
        hasEmbeddedCover = true,
        createdAtMs = 1_000L,
        lastAccessedAtMs = 1_000L,
    )

    @Test
    fun extractCandidateUrisHandlesActionViewSchemeMimeAndExtensionRules() {
        // content:// + audio/* MIME -> accepted
        assertEquals(
            listOf("content://media/external/audio/1"),
            MainActivityExternalAudioCoordinator.extractCandidateUris(
                ExternalAudioIntentExtractInput(
                    action = IncomingIntentParser.ACTION_VIEW,
                    mimeType = " AUDIO/FLAC ",
                    dataUri = ExternalAudioUriCandidate(
                        rawUri = "content://media/external/audio/1",
                        scheme = "CONTENT",
                        lastPathSegment = "opaque-id",
                    ),
                ),
            ),
        )

        // file:// + supported audio extension without audio/* MIME -> accepted (later rejected at staging)
        assertEquals(
            listOf("file:///sdcard/Music/demo.mp3"),
            MainActivityExternalAudioCoordinator.extractCandidateUris(
                ExternalAudioIntentExtractInput(
                    action = IncomingIntentParser.ACTION_VIEW,
                    mimeType = "application/octet-stream",
                    dataUri = ExternalAudioUriCandidate(
                        rawUri = "file:///sdcard/Music/demo.mp3",
                        scheme = "file",
                        lastPathSegment = "demo.mp3",
                    ),
                ),
            ),
        )

        // https:// or folia:// scheme -> null (falls through to Deep Link / OAuth router)
        assertNull(
            MainActivityExternalAudioCoordinator.extractCandidateUris(
                ExternalAudioIntentExtractInput(
                    action = IncomingIntentParser.ACTION_VIEW,
                    mimeType = "audio/mpeg",
                    dataUri = ExternalAudioUriCandidate(
                        rawUri = "https://example.com/song.mp3",
                        scheme = "https",
                        lastPathSegment = "song.mp3",
                    ),
                ),
            ),
        )

        // content:// without audio MIME or audio extension -> null
        assertNull(
            MainActivityExternalAudioCoordinator.extractCandidateUris(
                ExternalAudioIntentExtractInput(
                    action = IncomingIntentParser.ACTION_VIEW,
                    mimeType = "application/pdf",
                    dataUri = ExternalAudioUriCandidate(
                        rawUri = "content://docs/1",
                        scheme = "content",
                        lastPathSegment = "report.pdf",
                    ),
                ),
            ),
        )

        // Missing dataUri -> null
        assertNull(
            MainActivityExternalAudioCoordinator.extractCandidateUris(
                ExternalAudioIntentExtractInput(
                    action = IncomingIntentParser.ACTION_VIEW,
                    mimeType = "audio/mpeg",
                    dataUri = null,
                ),
            ),
        )
    }

    @Test
    fun extractCandidateUrisHandlesActionSendTextExclusionAndDeduplication() {
        // text/* MIME must be excluded so plain-text share flows stay on text share path
        assertNull(
            MainActivityExternalAudioCoordinator.extractCandidateUris(
                ExternalAudioIntentExtractInput(
                    action = IncomingIntentParser.ACTION_SEND,
                    mimeType = "text/plain",
                    streamUris = listOf(ExternalAudioUriCandidate("content://media/audio/1")),
                ),
            ),
        )

        // Merges streamUris, clipDataUris, and dataUri in order with deduplication
        assertEquals(
            listOf(
                "content://media/audio/1",
                "content://media/audio/2",
                "content://media/audio/3",
            ),
            MainActivityExternalAudioCoordinator.extractCandidateUris(
                ExternalAudioIntentExtractInput(
                    action = IncomingIntentParser.ACTION_SEND,
                    mimeType = "audio/mpeg",
                    streamUris = listOf(ExternalAudioUriCandidate("content://media/audio/1")),
                    clipDataUris = listOf(
                        ExternalAudioUriCandidate("content://media/audio/1"),
                        ExternalAudioUriCandidate("content://media/audio/2"),
                    ),
                    dataUri = ExternalAudioUriCandidate("content://media/audio/3"),
                ),
            ),
        )

        // audio/* MIME with empty URI list still returns empty list (handled as invalid_audio_uri downstream)
        assertEquals(
            emptyList<String>(),
            MainActivityExternalAudioCoordinator.extractCandidateUris(
                ExternalAudioIntentExtractInput(
                    action = IncomingIntentParser.ACTION_SEND,
                    mimeType = "audio/mpeg",
                ),
            ),
        )

        // Non-audio MIME with no URIs -> null
        assertNull(
            MainActivityExternalAudioCoordinator.extractCandidateUris(
                ExternalAudioIntentExtractInput(
                    action = IncomingIntentParser.ACTION_SEND,
                    mimeType = "application/octet-stream",
                ),
            ),
        )
    }

    @Test
    fun extractCandidateUrisHandlesActionSendMultipleAndUnknownAction() {
        assertEquals(
            listOf("content://media/audio/10", "content://media/audio/11", "content://media/audio/12"),
            MainActivityExternalAudioCoordinator.extractCandidateUris(
                ExternalAudioIntentExtractInput(
                    action = IncomingIntentParser.ACTION_SEND_MULTIPLE,
                    mimeType = "audio/*",
                    streamUris = listOf(
                        ExternalAudioUriCandidate("content://media/audio/10"),
                        ExternalAudioUriCandidate("content://media/audio/11"),
                    ),
                    clipDataUris = listOf(
                        ExternalAudioUriCandidate("content://media/audio/11"),
                        ExternalAudioUriCandidate("content://media/audio/12"),
                    ),
                ),
            ),
        )

        assertNull(
            MainActivityExternalAudioCoordinator.extractCandidateUris(
                ExternalAudioIntentExtractInput(
                    action = IncomingIntentParser.ACTION_SEND_MULTIPLE,
                    mimeType = "application/octet-stream",
                ),
            ),
        )

        assertNull(
            MainActivityExternalAudioCoordinator.extractCandidateUris(
                ExternalAudioIntentExtractInput(
                    action = "android.intent.action.MAIN",
                    mimeType = "audio/mpeg",
                    dataUri = ExternalAudioUriCandidate("content://media/audio/1", "content", "a.mp3"),
                ),
            ),
        )
    }

    @Test
    fun handleIncomingExternalAudioAllowsRepeatedDeliveryAndRejectsInvalidUris() {
        val seq = AtomicLong(0L)
        val clearedCount = AtomicInteger(0)
        val asyncExecuted = AtomicInteger(0)
        val delivered = mutableListOf<ExternalIntentPayload>()

        // No valid content:// URI (only file://) -> immediate unsupported payload without launching async task
        MainActivityExternalAudioCoordinator.handleIncomingExternalAudio(
            action = IncomingIntentParser.ACTION_VIEW,
            mimeType = "audio/mpeg",
            candidateUris = listOf("file:///sdcard/song.mp3"),
            nextSeq = { seq.incrementAndGet() },
            onClearConsumedIntent = { clearedCount.incrementAndGet() },
            activeProtectedIdsProvider = { emptySet() },
            stageUri = { _, _, _, _, _ -> error("stageUri should not be called for invalid URIs") },
            executeAsync = { asyncExecuted.incrementAndGet() },
            runOnUiThread = { it.run() },
            isHostDestroyedOrFinishing = { false },
            onDeliverPayload = { delivered.add(it) },
        )

        assertEquals(1, clearedCount.get())
        assertEquals(0, asyncExecuted.get())
        assertEquals(1, delivered.size)
        assertEquals(IncomingIntentParser.KIND_UNSUPPORTED, delivered[0].kind)
        assertEquals(ExternalAudioStagingStore.REASON_INVALID_AUDIO_URI, delivered[0].reason)
        assertEquals("file:///sdcard/song.mp3", delivered[0].audioUri)

        // Repeated external audio intent with same action & URI list -> clears intent and redelivers with a newer seq
        MainActivityExternalAudioCoordinator.handleIncomingExternalAudio(
            action = IncomingIntentParser.ACTION_VIEW,
            mimeType = "audio/mpeg",
            candidateUris = listOf("file:///sdcard/song.mp3"),
            nextSeq = { seq.incrementAndGet() },
            onClearConsumedIntent = { clearedCount.incrementAndGet() },
            activeProtectedIdsProvider = { emptySet() },
            stageUri = { _, _, _, _, _ -> error("stageUri should not be called for invalid URIs") },
            executeAsync = { asyncExecuted.incrementAndGet() },
            runOnUiThread = { it.run() },
            isHostDestroyedOrFinishing = { false },
            onDeliverPayload = { delivered.add(it) },
        )
        assertEquals(2, clearedCount.get())
        assertEquals(0, asyncExecuted.get())
        assertEquals(2, delivered.size)
        assertTrue(delivered[1].seq > delivered[0].seq)
    }

    @Test
    fun handleIncomingExternalAudioStagesBatchTracksSkippedCountAndForwardsHardAndSoftProtectedIds() {
        val seq = AtomicLong(0L)
        val delivered = mutableListOf<ExternalIntentPayload>()
        val seenHardProtectedIds = mutableListOf<Set<String>>()
        val seenSoftProtectedIds = mutableListOf<Set<String>>()
        val seenSoftPlayingIds = mutableListOf<Set<String>>()
        val updatedActiveIds = mutableListOf<Set<String>>()
        val existingPlayingId = "00000000000000000000000000000001"
        val existingQueueId = "00000000000000000000000000000002"
        val stagedId1 = "11111111111111111111111111111111"
        val stagedId3 = "33333333333333333333333333333333"
        val protectedSnapshot = setOf(existingPlayingId, existingQueueId)
        val entry1 = stagedEntry(stagedId1, displayName = "one.mp3", mimeType = "audio/mpeg")
        val entry3 = stagedEntry(stagedId3, displayName = "three.flac", mimeType = "audio/flac")

        MainActivityExternalAudioCoordinator.handleIncomingExternalAudio(
            action = IncomingIntentParser.ACTION_SEND_MULTIPLE,
            mimeType = "audio/*",
            candidateUris = listOf(
                "content://media/audio/1",
                "content://media/audio/2",
                "content://media/audio/3",
            ),
            nextSeq = { seq.incrementAndGet() },
            onClearConsumedIntent = {},
            activeProtectedIdsProvider = { protectedSnapshot },
            activePlayingIdProvider = { existingPlayingId },
            stageUri = { rawUri, _, hardProtectedIds, softProtectedIds, softPlayingIds ->
                seenHardProtectedIds.add(hardProtectedIds.toSet())
                seenSoftProtectedIds.add(softProtectedIds.toSet())
                seenSoftPlayingIds.add(softPlayingIds.toSet())
                when (rawUri) {
                    "content://media/audio/1" -> ExternalAudioStageResult.Success(entry1, File("one.mp3"))
                    "content://media/audio/2" -> ExternalAudioStageResult.Failure(ExternalAudioStagingStore.REASON_FILE_TOO_LARGE)
                    "content://media/audio/3" -> ExternalAudioStageResult.Success(entry3, File("three.flac"))
                    else -> ExternalAudioStageResult.Failure(ExternalAudioStagingStore.REASON_UNREADABLE_AUDIO)
                }
            },
            isStagedUriAvailable = { true },
            onUpdateActiveExternalAudioIds = { updatedActiveIds.add(it.toSet()) },
            executeAsync = { it.run() },
            runOnUiThread = { it.run() },
            isHostDestroyedOrFinishing = { false },
            onDeliverPayload = { delivered.add(it) },
        )

        assertEquals(
            listOf(
                emptySet<String>(),
                setOf(stagedId1),
                setOf(stagedId1),
            ),
            seenHardProtectedIds,
        )
        assertEquals(
            listOf(protectedSnapshot, protectedSnapshot, protectedSnapshot),
            seenSoftProtectedIds,
        )
        assertEquals(
            listOf(setOf(existingPlayingId), setOf(existingPlayingId), setOf(existingPlayingId)),
            seenSoftPlayingIds,
        )
        assertEquals(listOf(setOf(stagedId1, stagedId3)), updatedActiveIds)
        assertEquals(1, delivered.size)
        val payload = delivered[0]
        assertEquals(IncomingIntentParser.KIND_AUDIO, payload.kind)
        assertEquals(1, payload.skippedCount)
        assertEquals(2, payload.audioItems?.size)
        assertEquals(entry1.stagedUri, payload.audioItems?.get(0)?.audioUri)
        assertEquals(
            AndroidLocalLibraryHelper.buildExternalAudioMediaUrl(entry1.stagedUri, "audio"),
            payload.audioItems?.get(0)?.audioProxyUrl,
        )
        assertEquals(entry3.stagedUri, payload.audioItems?.get(1)?.audioUri)
        assertNull(payload.reason)
    }

    @Test
    fun handleIncomingExternalAudioFiltersUnavailableStagedItemsAndFallsBackToQuotaExceeded() {
        val seq = AtomicLong(0L)
        val delivered = mutableListOf<ExternalIntentPayload>()
        val updatedActiveIds = mutableListOf<Set<String>>()
        val entry1 = stagedEntry("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", displayName = "one.mp3")
        val entry2 = stagedEntry("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", displayName = "two.mp3")

        // 1. One staged item vanishes before delivery -> excluded from payload, counted in skippedCount, surviving ID registered
        MainActivityExternalAudioCoordinator.handleIncomingExternalAudio(
            action = IncomingIntentParser.ACTION_SEND_MULTIPLE,
            mimeType = "audio/*",
            candidateUris = listOf("content://media/audio/survive-1", "content://media/audio/evicted-2"),
            nextSeq = { seq.incrementAndGet() },
            onClearConsumedIntent = {},
            activeProtectedIdsProvider = { emptySet() },
            stageUri = { rawUri, _, _, _, _ ->
                if (rawUri.endsWith("survive-1")) {
                    ExternalAudioStageResult.Success(entry1, File("one.mp3"))
                } else {
                    ExternalAudioStageResult.Success(entry2, File("two.mp3"))
                }
            },
            isStagedUriAvailable = { stagedUri -> stagedUri == entry1.stagedUri },
            onUpdateActiveExternalAudioIds = { updatedActiveIds.add(it.toSet()) },
            executeAsync = { it.run() },
            runOnUiThread = { it.run() },
            isHostDestroyedOrFinishing = { false },
            onDeliverPayload = { delivered.add(it) },
        )

        assertEquals(listOf(setOf(entry1.id)), updatedActiveIds)
        assertEquals(1, delivered.size)
        assertEquals(IncomingIntentParser.KIND_AUDIO, delivered[0].kind)
        assertEquals(1, delivered[0].audioItems?.size)
        assertEquals(entry1.stagedUri, delivered[0].audioItems?.get(0)?.audioUri)
        assertEquals(1, delivered[0].skippedCount)

        // 2. All staged items vanish before delivery -> REASON_QUOTA_EXCEEDED and no active IDs update
        MainActivityExternalAudioCoordinator.handleIncomingExternalAudio(
            action = IncomingIntentParser.ACTION_VIEW,
            mimeType = "audio/mpeg",
            candidateUris = listOf("content://media/audio/all-evicted"),
            nextSeq = { seq.incrementAndGet() },
            onClearConsumedIntent = {},
            activeProtectedIdsProvider = { emptySet() },
            stageUri = { _, _, _, _, _ -> ExternalAudioStageResult.Success(entry2, File("two.mp3")) },
            isStagedUriAvailable = { false },
            onUpdateActiveExternalAudioIds = { updatedActiveIds.add(it.toSet()) },
            executeAsync = { it.run() },
            runOnUiThread = { it.run() },
            isHostDestroyedOrFinishing = { false },
            onDeliverPayload = { delivered.add(it) },
        )

        assertEquals(1, updatedActiveIds.size)
        assertEquals(2, delivered.size)
        assertEquals(IncomingIntentParser.KIND_UNSUPPORTED, delivered[1].kind)
        assertEquals(ExternalAudioStagingStore.REASON_QUOTA_EXCEEDED, delivered[1].reason)
    }

    @Test
    fun handleIncomingExternalAudioPropagatesFailureReasonWhenAllItemsFail() {
        val seq = AtomicLong(0L)
        val delivered = mutableListOf<ExternalIntentPayload>()

        MainActivityExternalAudioCoordinator.handleIncomingExternalAudio(
            action = IncomingIntentParser.ACTION_SEND_MULTIPLE,
            mimeType = "audio/*",
            candidateUris = listOf("content://media/audio/1", "content://media/audio/2"),
            nextSeq = { seq.incrementAndGet() },
            onClearConsumedIntent = {},
            activeProtectedIdsProvider = { emptySet() },
            stageUri = { rawUri, _, _, _, _ ->
                if (rawUri.endsWith("/1")) {
                    ExternalAudioStageResult.Failure(ExternalAudioStagingStore.REASON_UNSUPPORTED_AUDIO_FORMAT)
                } else {
                    ExternalAudioStageResult.Failure(ExternalAudioStagingStore.REASON_FILE_TOO_LARGE)
                }
            },
            executeAsync = { it.run() },
            runOnUiThread = { it.run() },
            isHostDestroyedOrFinishing = { false },
            onDeliverPayload = { delivered.add(it) },
        )

        assertEquals(1, delivered.size)
        assertEquals(IncomingIntentParser.KIND_UNSUPPORTED, delivered[0].kind)
        assertEquals(ExternalAudioStagingStore.REASON_FILE_TOO_LARGE, delivered[0].reason)
    }

    @Test
    fun handleIncomingExternalAudioFallsBackOnRejectedExecutionAndDropsAfterDestroy() {
        val seq = AtomicLong(0L)
        val delivered = mutableListOf<ExternalIntentPayload>()

        // 1. RejectedExecutionException -> immediate unsupported payload with REASON_UNREADABLE_AUDIO
        MainActivityExternalAudioCoordinator.handleIncomingExternalAudio(
            action = IncomingIntentParser.ACTION_VIEW,
            mimeType = "audio/mpeg",
            candidateUris = listOf("content://media/audio/rejected"),
            nextSeq = { seq.incrementAndGet() },
            onClearConsumedIntent = {},
            activeProtectedIdsProvider = { emptySet() },
            stageUri = { _, _, _, _, _ -> error("stageUri should not run when executor rejects") },
            executeAsync = { throw RejectedExecutionException("executor saturated") },
            runOnUiThread = { it.run() },
            isHostDestroyedOrFinishing = { false },
            onDeliverPayload = { delivered.add(it) },
        )

        assertEquals(1, delivered.size)
        assertEquals(IncomingIntentParser.KIND_UNSUPPORTED, delivered[0].kind)
        assertEquals(ExternalAudioStagingStore.REASON_UNREADABLE_AUDIO, delivered[0].reason)
        assertEquals("content://media/audio/rejected", delivered[0].audioUri)

        // 2. Host finishes/destroys before UI callback runs -> payload must be dropped silently
        val pendingUiTasks = mutableListOf<Runnable>()
        var hostDestroyed = false
        val entry = stagedEntry("staged_id_destroy")

        MainActivityExternalAudioCoordinator.handleIncomingExternalAudio(
            action = IncomingIntentParser.ACTION_VIEW,
            mimeType = "audio/mpeg",
            candidateUris = listOf("content://media/audio/destroyed"),
            nextSeq = { seq.incrementAndGet() },
            onClearConsumedIntent = {},
            activeProtectedIdsProvider = { emptySet() },
            stageUri = { _, _, _, _, _ -> ExternalAudioStageResult.Success(entry, File("ok.mp3")) },
            executeAsync = { it.run() },
            runOnUiThread = { pendingUiTasks.add(it) },
            isHostDestroyedOrFinishing = { hostDestroyed },
            onDeliverPayload = { delivered.add(it) },
        )

        assertEquals(1, pendingUiTasks.size)
        hostDestroyed = true
        pendingUiTasks.forEach { it.run() }
        assertTrue("Payload must not be delivered after host is finishing/destroyed", delivered.size == 1)
    }

    @Test
    fun extractCandidateIntentResolvesOpaqueContentUriViaFallbackAndForwardsMimeToStageUri() {
        val opaqueUri = "content://media/external/audio/media/42"
        val resolverCalls = AtomicInteger(0)

        val extracted = MainActivityExternalAudioCoordinator.extractCandidateIntent(
            input = ExternalAudioIntentExtractInput(
                action = IncomingIntentParser.ACTION_VIEW,
                mimeType = null,
                dataUri = ExternalAudioUriCandidate(
                    rawUri = opaqueUri,
                    scheme = "content",
                    lastPathSegment = "42",
                ),
            ),
            mimeTypeResolver = { raw ->
                resolverCalls.incrementAndGet()
                assertEquals(opaqueUri, raw)
                "audio/flac; profile=lossless"
            },
        )
        assertEquals(1, resolverCalls.get())
        assertEquals(listOf(opaqueUri), extracted?.candidateUris)
        assertEquals("audio/flac", extracted?.resolvedMimeType)

        // Forwarded resolvedMimeType reaches stageUri as fallbackMimeType.
        val seenFallbackMimes = mutableListOf<String?>()
        val delivered = mutableListOf<ExternalIntentPayload>()
        val staged = stagedEntry("cccccccccccccccccccccccccccccccc", displayName = "Audio.flac", mimeType = "audio/flac")
        MainActivityExternalAudioCoordinator.handleIncomingExternalAudio(
            action = IncomingIntentParser.ACTION_VIEW,
            mimeType = extracted?.resolvedMimeType,
            candidateUris = extracted!!.candidateUris,
            nextSeq = { 1L },
            onClearConsumedIntent = {},
            activeProtectedIdsProvider = { emptySet() },
            stageUri = { _, fallbackMime, _, _, _ ->
                seenFallbackMimes.add(fallbackMime)
                ExternalAudioStageResult.Success(staged, File("Audio.flac"))
            },
            executeAsync = { it.run() },
            runOnUiThread = { it.run() },
            isHostDestroyedOrFinishing = { false },
            onDeliverPayload = { delivered.add(it) },
        )

        assertEquals(listOf<String?>("audio/flac"), seenFallbackMimes)
        assertEquals(1, delivered.size)
        assertEquals(IncomingIntentParser.KIND_AUDIO, delivered[0].kind)
        assertEquals("audio/flac", delivered[0].mimeType)

        // When intent already has explicit audio/* MIME or audio extension, mimeTypeResolver is not called.
        val explicitCalls = AtomicInteger(0)
        val explicitExtracted = MainActivityExternalAudioCoordinator.extractCandidateIntent(
            input = ExternalAudioIntentExtractInput(
                action = IncomingIntentParser.ACTION_VIEW,
                mimeType = "audio/mpeg",
                dataUri = ExternalAudioUriCandidate(
                    rawUri = opaqueUri,
                    scheme = "content",
                    lastPathSegment = "42",
                ),
            ),
            mimeTypeResolver = {
                explicitCalls.incrementAndGet()
                "audio/flac"
            },
        )
        assertEquals(0, explicitCalls.get())
        assertEquals("audio/mpeg", explicitExtracted?.resolvedMimeType)
    }

    @Suppress("UNCHECKED_CAST")
    private fun <T> allocateJvmStub(clazz: Class<T>): T {
        val unsafeClass = Class.forName("sun.misc.Unsafe")
        val theUnsafeField = unsafeClass.getDeclaredField("theUnsafe").apply { isAccessible = true }
        val unsafe = theUnsafeField.get(null)
        val allocateMethod = unsafeClass.getMethod("allocateInstance", Class::class.java)
        return allocateMethod.invoke(unsafe, clazz) as T
    }

    @Test
    fun mainActivityResolveExternalAudioMimeTypeLogsDebugOnExceptionsWithoutLeakingUri() {
        val activity = allocateJvmStub(MainActivity::class.java)
        val fakeUri = TestUri("content://media/external/audio/42")
        val debugLogs = mutableListOf<Triple<String, String, Throwable>>()
        activity.mainLogDebug = { tag, msg, err -> debugLogs.add(Triple(tag, msg, err)) }

        val securityResult = activity.resolveExternalAudioMimeType(fakeUri) {
            throw SecurityException("permission denied for /private/user/secret.flac")
        }
        assertNull(securityResult)

        val illegalArgResult = activity.resolveExternalAudioMimeType(fakeUri) {
            throw IllegalArgumentException("bad content uri")
        }
        assertNull(illegalArgResult)

        assertEquals(2, debugLogs.size)
        assertEquals(MainActivity.TAG, debugLogs[0].first)
        assertTrue(debugLogs[0].second.contains("Missing read permission"))
        assertFalse(debugLogs[0].second.contains("secret.flac"))
        assertEquals(MainActivity.TAG, debugLogs[1].first)
        assertTrue(debugLogs[1].second.contains("Invalid URI"))
    }

    @Test
    fun handleIncomingExternalAudioPreflightAcceptsLenientContentUrisWithSpacesBracketsAndCjk() {
        val uris = listOf(
            "content://com.example.files/external/[FLAC] 周杰伦 - 晴天 (Live).flac",
            "content://com.tencent.mm.external.fileprovider/attachment/02 + Bonus [24bit].mp3",
        )
        val seq = AtomicLong(10L)
        val stagedUris = mutableListOf<String>()
        val delivered = mutableListOf<ExternalIntentPayload>()

        MainActivityExternalAudioCoordinator.handleIncomingExternalAudio(
            action = IncomingIntentParser.ACTION_SEND_MULTIPLE,
            mimeType = "audio/*",
            candidateUris = uris,
            nextSeq = { seq.incrementAndGet() },
            onClearConsumedIntent = {},
            activeProtectedIdsProvider = { emptySet() },
            stageUri = { rawUri, _, _, _, _ ->
                stagedUris.add(rawUri)
                val idx = stagedUris.size
                ExternalAudioStageResult.Success(
                    entry = stagedEntry(
                        id = "lenient_id_000$idx",
                        displayName = rawUri.substringAfterLast('/'),
                        mimeType = if (rawUri.endsWith(".flac")) "audio/flac" else "audio/mpeg",
                    ),
                    file = File("/tmp/lenient_$idx.audio"),
                )
            },
            executeAsync = { it.run() },
            runOnUiThread = { it.run() },
            isHostDestroyedOrFinishing = { false },
            onDeliverPayload = { delivered.add(it) },
        )

        assertEquals(uris, stagedUris)
        assertEquals(1, delivered.size)
        assertEquals(IncomingIntentParser.KIND_AUDIO, delivered[0].kind)
        assertEquals(2, delivered[0].audioItems?.size)
    }
}
