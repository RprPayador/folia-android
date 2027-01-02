package top.izuna.foliamajor.android

// MainActivity 的纯 Kotlin 外部音频 Intent 候选提取与批量暂存编排协作者，便于在 JVM 单测中覆盖全部路径。
import top.izuna.foliamajor.android.local.AndroidLocalLibraryHelper
import top.izuna.foliamajor.android.local.ExternalAudioStageResult
import top.izuna.foliamajor.android.local.ExternalAudioStagingStore
import java.util.Locale
import java.util.concurrent.RejectedExecutionException

internal data class ExternalAudioUriCandidate(
    val rawUri: String,
    val scheme: String? = null,
    val lastPathSegment: String? = null,
)

internal data class ExternalAudioIntentExtractInput(
    val action: String,
    val mimeType: String? = null,
    val dataUri: ExternalAudioUriCandidate? = null,
    val streamUris: List<ExternalAudioUriCandidate> = emptyList(),
    val clipDataUris: List<ExternalAudioUriCandidate> = emptyList(),
)

internal data class ExtractedExternalAudioIntent(
    val candidateUris: List<String>,
    val resolvedMimeType: String?,
)

internal object MainActivityExternalAudioCoordinator {

    internal fun normalizeAudioMimeType(rawMimeType: String?): String? =
        ExternalAudioStagingStore.normalizeSupportedAudioMimeType(rawMimeType)

    /**
     * 从系统 `ACTION_VIEW` / `ACTION_SEND` / `ACTION_SEND_MULTIPLE` Intent 值对象中提取去重后的外部音频候选 URI 列表
     * 及规范化后的有效音频 MIME（支持对不透明 `content://` URI 回退调用 [mimeTypeResolver]）。
     * 返回 `null` 表示当前 Intent 不应按外部音频路径处理，应继续回落给通用 Intent 路由。
     */
    @Suppress("ReturnCount", "CyclomaticComplexMethod")
    fun extractCandidateIntent(
        input: ExternalAudioIntentExtractInput,
        mimeTypeResolver: (rawUri: String) -> String? = { null },
        logger: FoliaNativeLogger = FoliaNativeLogger.NOOP,
    ): ExtractedExternalAudioIntent? {
        val normalizedMime = input.mimeType
            ?.substringBefore(';')
            ?.trim()
            ?.lowercase(Locale.US)
            .orEmpty()
        if (input.action == IncomingIntentParser.ACTION_VIEW) {
            val dataUri = input.dataUri ?: return null
            val scheme = dataUri.scheme?.lowercase(Locale.US).orEmpty()
            if (scheme != "content" && scheme != "file") return null
            val pathName = dataUri.lastPathSegment
            val normalizedAudioMime = normalizeAudioMimeType(input.mimeType)
            val hasAudioExtension = pathName != null && AndroidLocalLibraryHelper.isSupportedAudioFileName(pathName)
            if (normalizedAudioMime != null || hasAudioExtension) {
                return ExtractedExternalAudioIntent(
                    candidateUris = listOf(dataUri.rawUri),
                    resolvedMimeType = normalizedAudioMime ?: input.mimeType,
                )
            }
            if (scheme == "content") {
                val fallbackMime = try {
                    mimeTypeResolver(dataUri.rawUri)
                } catch (err: SecurityException) {
                    logger.debug("extractCandidateIntent", "Permission denied while resolving fallback audio MIME type", err)
                    null
                } catch (err: IllegalArgumentException) {
                    logger.debug("extractCandidateIntent", "Invalid URI while resolving fallback audio MIME type", err)
                    null
                }
                val normalizedFallbackAudioMime = normalizeAudioMimeType(fallbackMime) ?: return null
                return ExtractedExternalAudioIntent(
                    candidateUris = listOf(dataUri.rawUri),
                    resolvedMimeType = normalizedFallbackAudioMime,
                )
            }
            return null
        }

        if (input.action == IncomingIntentParser.ACTION_SEND) {
            if (normalizedMime.startsWith("text/")) return null
            val uris = LinkedHashSet<String>()
            input.streamUris.forEach { uris.add(it.rawUri) }
            input.clipDataUris.forEach { uris.add(it.rawUri) }
            input.dataUri?.let { uris.add(it.rawUri) }
            if (normalizeAudioMimeType(input.mimeType) != null || uris.isNotEmpty()) {
                return ExtractedExternalAudioIntent(
                    candidateUris = uris.toList(),
                    resolvedMimeType = input.mimeType,
                )
            }
            return null
        }

        if (input.action == IncomingIntentParser.ACTION_SEND_MULTIPLE) {
            val uris = LinkedHashSet<String>()
            input.streamUris.forEach { uris.add(it.rawUri) }
            input.clipDataUris.forEach { uris.add(it.rawUri) }
            if (normalizeAudioMimeType(input.mimeType) != null || uris.isNotEmpty()) {
                return ExtractedExternalAudioIntent(
                    candidateUris = uris.toList(),
                    resolvedMimeType = input.mimeType,
                )
            }
            return null
        }

        return null
    }

    /**
     * 从系统 `ACTION_VIEW` / `ACTION_SEND` / `ACTION_SEND_MULTIPLE` Intent 值对象中提取去重后的外部音频候选 URI 列表。
     * 返回 `null` 表示当前 Intent 不应按外部音频路径处理，应继续回落给通用 Intent 路由。
     */
    fun extractCandidateUris(
        input: ExternalAudioIntentExtractInput,
        mimeTypeResolver: (rawUri: String) -> String? = { null },
        logger: FoliaNativeLogger = FoliaNativeLogger.NOOP,
    ): List<String>? = extractCandidateIntent(input, mimeTypeResolver, logger)?.candidateUris

    private data class StagedBatchOutcome(
        val survivingItems: List<ExternalAudioIntentItem>,
        val survivingIds: Set<String>,
        val skippedCount: Int,
        val lastFailureReason: String?,
    )

    private fun stageCandidateBatch(
        mimeType: String?,
        candidateUris: List<String>,
        softProtectedIds: Set<String>,
        softProtectedPlayingIds: Set<String>,
        stageUri: (
            rawUri: String,
            fallbackMimeType: String?,
            hardProtectedIds: Set<String>,
            softProtectedIds: Set<String>,
            softProtectedPlayingIds: Set<String>,
        ) -> ExternalAudioStageResult,
        isStagedUriAvailable: (stagedUri: String) -> Boolean,
    ): StagedBatchOutcome {
        val stagedItems = ArrayList<ExternalAudioIntentItem>(candidateUris.size)
        var skippedCount = 0
        var lastFailureReason: String? = null
        val batchHardProtectedIds = LinkedHashSet<String>()

        for (rawUri in candidateUris) {
            when (
                val result = stageUri(
                    rawUri,
                    mimeType,
                    batchHardProtectedIds,
                    softProtectedIds,
                    softProtectedPlayingIds,
                )
            ) {
                is ExternalAudioStageResult.Success -> {
                    val entry = result.entry
                    batchHardProtectedIds.add(entry.id)
                    val stagedUri = entry.stagedUri
                    stagedItems.add(
                        ExternalAudioIntentItem(
                            audioUri = stagedUri,
                            audioProxyUrl = AndroidLocalLibraryHelper.buildExternalAudioMediaUrl(stagedUri, "audio"),
                            mimeType = entry.mimeType,
                            displayName = entry.displayName,
                            durationMs = entry.durationMs,
                            fileSize = entry.fileSize,
                            title = entry.title,
                            artist = entry.artist,
                            album = entry.album,
                            hasEmbeddedCover = entry.hasEmbeddedCover,
                        ),
                    )
                }

                is ExternalAudioStageResult.Failure -> {
                    skippedCount += 1
                    lastFailureReason = result.reason
                }
            }
        }

        val survivingItems = ArrayList<ExternalAudioIntentItem>(stagedItems.size)
        val survivingIds = LinkedHashSet<String>(stagedItems.size)
        for (item in stagedItems) {
            if (isStagedUriAvailable(item.audioUri)) {
                survivingItems.add(item)
                AndroidLocalLibraryHelper.parseStagedExternalAudioId(item.audioUri)?.let { survivingIds.add(it) }
            } else {
                skippedCount += 1
                if (lastFailureReason == null) {
                    lastFailureReason = ExternalAudioStagingStore.REASON_QUOTA_EXCEEDED
                }
            }
        }
        return StagedBatchOutcome(
            survivingItems = survivingItems,
            survivingIds = survivingIds,
            skippedCount = skippedCount,
            lastFailureReason = lastFailureReason,
        )
    }

    /**
     * 编排外部音频 Intent 的消费清理、合法 URI 预检、后台批量暂存、部分失败统计、线程池拒绝回退与宿主销毁守卫。
     */
    @Suppress("LongParameterList")
    fun handleIncomingExternalAudio(
        action: String,
        mimeType: String?,
        candidateUris: List<String>,
        nextSeq: () -> Long,
        onClearConsumedIntent: () -> Unit,
        activeProtectedIdsProvider: () -> Set<String>,
        activePlayingIdProvider: () -> String? = { null },
        stageUri: (
            rawUri: String,
            fallbackMimeType: String?,
            hardProtectedIds: Set<String>,
            softProtectedIds: Set<String>,
            softProtectedPlayingIds: Set<String>,
        ) -> ExternalAudioStageResult,
        isStagedUriAvailable: (stagedUri: String) -> Boolean = { true },
        onUpdateActiveExternalAudioIds: (Set<String>) -> Unit = {},
        executeAsync: (Runnable) -> Unit,
        runOnUiThread: (Runnable) -> Unit,
        isHostDestroyedOrFinishing: () -> Boolean,
        onDeliverPayload: (ExternalIntentPayload) -> Unit,
        logger: FoliaNativeLogger = FoliaNativeLogger.NOOP,
    ) {
        // External audio intents are repeatable user actions; clear the consumed Intent immediately
        // without permanent fingerprint blocking so reopening the same audio file always succeeds.
        onClearConsumedIntent()

        val hasAnyValidContentUri = candidateUris.any { uri ->
            AndroidLocalLibraryHelper.isValidExternalAudioSourceUri(uri)
        }
        if (!hasAnyValidContentUri) {
            val unsupported = ExternalIntentPayload(
                seq = nextSeq(),
                kind = IncomingIntentParser.KIND_UNSUPPORTED,
                action = action,
                audioUri = candidateUris.firstOrNull(),
                reason = ExternalAudioStagingStore.REASON_INVALID_AUDIO_URI,
            )
            onDeliverPayload(unsupported)
            return
        }

        val task = Runnable {
            val softProtectedIds = activeProtectedIdsProvider().toSet()
            val softProtectedPlayingIds = activePlayingIdProvider()?.let(::setOf) ?: emptySet()
            val outcome = stageCandidateBatch(
                mimeType = mimeType,
                candidateUris = candidateUris,
                softProtectedIds = softProtectedIds,
                softProtectedPlayingIds = softProtectedPlayingIds,
                stageUri = stageUri,
                isStagedUriAvailable = isStagedUriAvailable,
            )

            if (outcome.survivingIds.isNotEmpty()) {
                onUpdateActiveExternalAudioIds(outcome.survivingIds)
            }

            val parsed = IncomingIntentParser.parse(
                input = IncomingIntentInput(
                    action = action,
                    dataUri = candidateUris.firstOrNull(),
                    mimeType = mimeType,
                    extraStreamUris = candidateUris,
                    stagedAudioItems = outcome.survivingItems,
                    audioStageFailureReason = if (outcome.survivingItems.isEmpty()) {
                        outcome.lastFailureReason ?: ExternalAudioStagingStore.REASON_UNREADABLE_AUDIO
                    } else {
                        null
                    },
                    skippedAudioCount = outcome.skippedCount,
                ),
                nextSeq = nextSeq,
            )
            val payload = (parsed as? ParsedIncomingIntent.ExternalIntent)?.payload ?: return@Runnable
            runOnUiThread(
                Runnable {
                    if (isHostDestroyedOrFinishing()) return@Runnable
                    onDeliverPayload(payload)
                },
            )
        }

        try {
            executeAsync(task)
        } catch (err: RejectedExecutionException) {
            logger.warn("handleIncomingExternalAudio", "External audio staging executor rejected task", err)
            val unsupported = ExternalIntentPayload(
                seq = nextSeq(),
                kind = IncomingIntentParser.KIND_UNSUPPORTED,
                action = action,
                audioUri = candidateUris.firstOrNull(),
                reason = ExternalAudioStagingStore.REASON_UNREADABLE_AUDIO,
            )
            onDeliverPayload(unsupported)
        }
    }
}
