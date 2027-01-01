package top.izuna.foliamajor.android

// 纯 Kotlin 统一外部 Intent 路由器：按严格优先级解析 SoundCloud OAuth、验证链接、folia:// Deep Link、本地音频与通用分享。
import org.json.JSONArray
import org.json.JSONObject
import top.izuna.foliamajor.android.local.AndroidLocalLibraryHelper
import top.izuna.foliamajor.android.local.ExternalAudioStagingStore
import top.izuna.foliamajor.android.media.VoiceSearchQueryResolver
import top.izuna.foliamajor.android.source.DetectedVerificationLink
import top.izuna.foliamajor.android.source.SoundCloudOAuthManager
import top.izuna.foliamajor.android.source.SourceWebLoginPolicy
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.util.Locale

internal data class ExternalAudioIntentItem(
    val audioUri: String,
    val audioProxyUrl: String,
    val mimeType: String,
    val displayName: String,
    val durationMs: Long = 0L,
    val fileSize: Long = 0L,
    val title: String? = null,
    val artist: String? = null,
    val album: String? = null,
    val hasEmbeddedCover: Boolean = false,
) {
    fun toJsonObject(): JSONObject = JSONObject().apply {
        put("audioUri", audioUri)
        put("audioProxyUrl", audioProxyUrl)
        put("mimeType", mimeType)
        put("displayName", displayName)
        put("durationMs", durationMs)
        put("fileSize", fileSize)
        title?.let { put("title", it) }
        artist?.let { put("artist", it) }
        album?.let { put("album", it) }
        put("hasEmbeddedCover", hasEmbeddedCover)
    }
}

internal data class IncomingIntentInput(
    val action: String?,
    val dataUri: String? = null,
    val mimeType: String? = null,
    val flags: Int = 0,
    val extraText: String? = null,
    val extraSubject: String? = null,
    val displayName: String? = null,
    val extraStreamUris: List<String> = emptyList(),
    val stagedAudioItems: List<ExternalAudioIntentItem> = emptyList(),
    val audioStageFailureReason: String? = null,
    val skippedAudioCount: Int = 0,
    val expectedOAuthRedirectUri: String = "",
    val coldStartResumeMediaId: String? = null,
    val coldStartResumeQuery: String? = null,
    val hasColdStartResumeExtra: Boolean = false,
    val searchQuery: String? = null,
    val mediaFocus: String? = null,
    val mediaTitle: String? = null,
    val mediaArtist: String? = null,
    val mediaAlbum: String? = null,
)

/**
 * Unified external intent payload forwarded from Android `MainActivity` / `FoliaAndroidPlugin`
 * to the frontend bridge (`folia-android-external-intent` / `externalIntent` / `consumePendingExternalIntent`).
 */
internal data class ExternalIntentPayload(
    val seq: Long,
    val kind: String,
    val action: String? = null,
    val text: String? = null,
    val url: String? = null,
    val subject: String? = null,
    val queryHint: String? = null,
    val route: String? = null,
    val query: String? = null,
    val mediaFocus: String? = null,
    val target: String? = null,
    val sourceId: String? = null,
    val trackId: String? = null,
    val audioUri: String? = null,
    val audioProxyUrl: String? = null,
    val mimeType: String? = null,
    val displayName: String? = null,
    val durationMs: Long? = null,
    val fileSize: Long? = null,
    val title: String? = null,
    val artist: String? = null,
    val album: String? = null,
    val hasEmbeddedCover: Boolean? = null,
    val audioItems: List<ExternalAudioIntentItem>? = null,
    val skippedCount: Int? = null,
    val reason: String? = null,
) {
    fun toJsonObject(): JSONObject = JSONObject().apply {
        put("seq", seq)
        put("kind", kind)
        action?.let { put("action", it) }
        text?.let { put("text", it) }
        url?.let { put("url", it) }
        subject?.let { put("subject", it) }
        queryHint?.let { put("queryHint", it) }
        route?.let { put("route", it) }
        query?.let { put("query", it) }
        mediaFocus?.let { put("mediaFocus", it) }
        target?.let { put("target", it) }
        sourceId?.let { put("sourceId", it) }
        trackId?.let { put("trackId", it) }
        audioUri?.let { put("audioUri", it) }
        audioProxyUrl?.let { put("audioProxyUrl", it) }
        mimeType?.let { put("mimeType", it) }
        displayName?.let { put("displayName", it) }
        durationMs?.let { put("durationMs", it) }
        fileSize?.let { put("fileSize", it) }
        title?.let { put("title", it) }
        artist?.let { put("artist", it) }
        album?.let { put("album", it) }
        hasEmbeddedCover?.let { put("hasEmbeddedCover", it) }
        audioItems?.takeIf { it.isNotEmpty() }?.let { items ->
            val arr = JSONArray()
            for (item in items) {
                arr.put(item.toJsonObject())
            }
            put("audioItems", arr)
        }
        skippedCount?.takeIf { it > 0 }?.let { put("skippedCount", it) }
        reason?.let { put("reason", it) }
    }
}

internal sealed class ParsedIncomingIntent {
    data object Ignored : ParsedIncomingIntent()
    data class OAuthCallback(val rawUrl: String) : ParsedIncomingIntent()
    data class VerificationLink(val detected: DetectedVerificationLink) : ParsedIncomingIntent()
    data class ColdStartMediaResume(
        val mediaId: String? = null,
        val query: String? = null,
        val mediaFocus: String? = null,
        val title: String? = null,
        val artist: String? = null,
        val album: String? = null,
    ) : ParsedIncomingIntent()
    data class ExternalIntent(
        val dedupeKind: String,
        val dedupeKey: String,
        val payload: ExternalIntentPayload,
    ) : ParsedIncomingIntent()
}

internal object IncomingIntentParser {
    const val ACTION_VIEW = "android.intent.action.VIEW"
    const val ACTION_SEND = IncomingShareIntentResolver.ACTION_SEND
    const val ACTION_SEND_MULTIPLE = "android.intent.action.SEND_MULTIPLE"
    const val ACTION_MEDIA_PLAY_FROM_SEARCH = "android.media.action.MEDIA_PLAY_FROM_SEARCH"
    const val FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY = IncomingShareIntentResolver.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY

    const val KIND_SHARE = "share"
    const val KIND_DEEPLINK = "deeplink"
    const val KIND_AUDIO = "audio"
    const val KIND_VOICE_SEARCH = "voice_search"
    const val KIND_UNSUPPORTED = "unsupported"

    const val WEB_EVENT_NAME = "folia-android-external-intent"
    const val WEB_PENDING_GLOBAL = "__foliaPendingExternalIntent"

    private const val MAX_QUERY_LENGTH = 512
    private val ALLOWED_DEEPLINK_HOSTS = setOf("search", "play", "open")

    fun parse(
        input: IncomingIntentInput?,
        oauthCallbackMatcher: (rawUrl: String, expectedRedirectUri: String) -> Boolean = { rawUrl, expected ->
            SoundCloudOAuthManager.isCallbackUrl(rawUrl, expected)
        },
        verificationLinkExtractor: (String?) -> DetectedVerificationLink? = {
            SourceWebLoginPolicy.extractVerificationLink(it)
        },
        nextSeq: () -> Long = { 1L },
    ): ParsedIncomingIntent {
        if (input == null) return ParsedIncomingIntent.Ignored
        if ((input.flags and FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) {
            return ParsedIncomingIntent.Ignored
        }

        val normalizedColdStartMediaId = input.coldStartResumeMediaId?.trim()?.takeIf { it.isNotEmpty() }
        val coldStartSearch = if (input.hasColdStartResumeExtra || !input.coldStartResumeQuery.isNullOrBlank()) {
            VoiceSearchQueryResolver.parse(
                rawQuery = input.coldStartResumeQuery,
                mediaFocus = input.mediaFocus,
                title = input.mediaTitle,
                artist = input.mediaArtist,
                album = input.mediaAlbum,
            )
        } else {
            null
        }
        val normalizedColdStartQuery = coldStartSearch?.query?.takeIf { it.isNotEmpty() }
        if (input.hasColdStartResumeExtra || normalizedColdStartMediaId != null || normalizedColdStartQuery != null) {
            return ParsedIncomingIntent.ColdStartMediaResume(
                mediaId = if (normalizedColdStartQuery != null) null else normalizedColdStartMediaId,
                query = normalizedColdStartQuery,
                mediaFocus = if (normalizedColdStartQuery != null) coldStartSearch.mediaFocus else null,
                title = if (normalizedColdStartQuery != null) coldStartSearch.title else null,
                artist = if (normalizedColdStartQuery != null) coldStartSearch.artist else null,
                album = if (normalizedColdStartQuery != null) coldStartSearch.album else null,
            )
        }

        val action = input.action?.trim().orEmpty()
        if (action.isEmpty()) return ParsedIncomingIntent.Ignored

        if (action == ACTION_VIEW) {
            return parseActionView(
                input = input,
                oauthCallbackMatcher = oauthCallbackMatcher,
                nextSeq = nextSeq,
            )
        }

        if (action == ACTION_SEND) {
            return parseActionSend(
                input = input,
                verificationLinkExtractor = verificationLinkExtractor,
                nextSeq = nextSeq,
            )
        }

        if (action == ACTION_SEND_MULTIPLE) {
            return parseActionSendMultiple(
                input = input,
                nextSeq = nextSeq,
            )
        }

        if (action == ACTION_MEDIA_PLAY_FROM_SEARCH) {
            return parseMediaPlayFromSearch(
                input = input,
                nextSeq = nextSeq,
            )
        }

        return ParsedIncomingIntent.Ignored
    }

    private fun parseMediaPlayFromSearch(
        input: IncomingIntentInput,
        nextSeq: () -> Long,
    ): ParsedIncomingIntent {
        val resolved = VoiceSearchQueryResolver.parse(
            rawQuery = input.searchQuery,
            mediaFocus = input.mediaFocus,
            title = input.mediaTitle,
            artist = input.mediaArtist,
            album = input.mediaAlbum,
        )
        val normalizedQuery = resolved.query.takeIf { it.isNotEmpty() }
        val payload = ExternalIntentPayload(
            seq = nextSeq(),
            kind = KIND_VOICE_SEARCH,
            action = ACTION_MEDIA_PLAY_FROM_SEARCH,
            query = normalizedQuery,
            mediaFocus = resolved.mediaFocus,
            title = resolved.title,
            artist = resolved.artist,
            album = resolved.album,
        )
        val dedupeKey = listOfNotNull(
            ACTION_MEDIA_PLAY_FROM_SEARCH,
            normalizedQuery,
            resolved.mediaFocus,
            resolved.title,
            resolved.artist,
            resolved.album,
        ).joinToString("|")
        return ParsedIncomingIntent.ExternalIntent(
            dedupeKind = MainActivityIntentState.KIND_DEEP_LINK,
            dedupeKey = dedupeKey,
            payload = payload,
        )
    }

    private fun parseActionView(
        input: IncomingIntentInput,
        oauthCallbackMatcher: (rawUrl: String, expectedRedirectUri: String) -> Boolean,
        nextSeq: () -> Long,
    ): ParsedIncomingIntent {
        val rawUri = input.dataUri?.trim().orEmpty()
        if (rawUri.isEmpty()) return ParsedIncomingIntent.Ignored

        // Priority 1: SoundCloud OAuth callback (strictly preserved).
        if (input.expectedOAuthRedirectUri.isNotBlank() &&
            oauthCallbackMatcher(rawUri, input.expectedOAuthRedirectUri)
        ) {
            return ParsedIncomingIntent.OAuthCallback(rawUri)
        }

        val parsedUri = AndroidUriParser.parse(rawUri)
        val scheme = parsedUri?.scheme.orEmpty()

        // Priority 3: Universal folia:// Deep Link (excluding folia://auth/* which is OAuth-only).
        if (scheme == "folia") {
            val host = parsedUri?.host?.lowercase(Locale.US).orEmpty()
            if (host == "auth") {
                return ParsedIncomingIntent.Ignored
            }
            val queryParams = parseQueryParams(parsedUri?.rawQuery)
            if (host in ALLOWED_DEEPLINK_HOSTS) {
                val query = (queryParams["q"] ?: queryParams["query"])
                    ?.trim()
                    ?.takeIf { it.isNotEmpty() }
                    ?.take(MAX_QUERY_LENGTH)
                val targetUrl = queryParams["url"]?.trim()?.takeIf { it.isNotEmpty() }
                val sourceId = (queryParams["source"] ?: queryParams["provider"])
                    ?.trim()
                    ?.takeIf { it.isNotEmpty() }
                val trackId = queryParams["id"]?.trim()?.takeIf { it.isNotEmpty() }
                    ?: queryParams["trackid"]?.trim()?.takeIf { it.isNotEmpty() }
                val pathTarget = parsedUri?.rawPath
                    ?.let { AndroidLocalLibraryHelper.decodePercent(it) }
                    ?.trim('/')
                    ?.takeIf { it.isNotEmpty() }
                val target = (queryParams["view"] ?: queryParams["target"] ?: pathTarget)
                    ?.trim()
                    ?.lowercase(Locale.US)
                    ?.takeIf { it.isNotEmpty() }
                val payload = ExternalIntentPayload(
                    seq = nextSeq(),
                    kind = KIND_DEEPLINK,
                    action = ACTION_VIEW,
                    url = targetUrl ?: rawUri,
                    route = host,
                    query = query,
                    target = target,
                    sourceId = sourceId,
                    trackId = trackId,
                )
                return ParsedIncomingIntent.ExternalIntent(
                    dedupeKind = MainActivityIntentState.KIND_DEEP_LINK,
                    dedupeKey = rawUri,
                    payload = payload,
                )
            }
            return ParsedIncomingIntent.ExternalIntent(
                dedupeKind = MainActivityIntentState.KIND_DEEP_LINK,
                dedupeKey = "unsupported:$rawUri",
                payload = ExternalIntentPayload(
                    seq = nextSeq(),
                    kind = KIND_UNSUPPORTED,
                    action = ACTION_VIEW,
                    url = rawUri,
                    reason = "unsupported_deeplink",
                ),
            )
        }

        // Priority 4: External local audio file (strictly content:// or pre-staged opaque URI; file:// is rejected).
        if (input.stagedAudioItems.isNotEmpty() || input.audioStageFailureReason != null) {
            return buildAudioIntentResult(
                action = ACTION_VIEW,
                stagedItems = input.stagedAudioItems,
                failureReason = input.audioStageFailureReason,
                skippedCount = input.skippedAudioCount,
                fallbackUri = rawUri,
                dedupeKey = rawUri.ifEmpty { input.stagedAudioItems.joinToString("|") { it.audioUri } },
                nextSeq = nextSeq,
            )
        }

        if (scheme == "content" || scheme == "file" || rawUri.startsWith(AndroidLocalLibraryHelper.EXTERNAL_AUDIO_STAGED_URI_PREFIX, ignoreCase = true)) {
            val normalizedMime = input.mimeType?.trim()?.lowercase(Locale.US).orEmpty()
            val candidateName = input.displayName?.trim()?.takeIf { it.isNotEmpty() }
                ?: extractFileNameFromUri(parsedUri)
            val isAudioIntent = ExternalAudioStagingStore.isSupportedAudioMimeType(input.mimeType) ||
                (candidateName != null && AndroidLocalLibraryHelper.isSupportedAudioFileName(candidateName)) ||
                rawUri.startsWith(AndroidLocalLibraryHelper.EXTERNAL_AUDIO_STAGED_URI_PREFIX, ignoreCase = true)
            if (!isAudioIntent) {
                return ParsedIncomingIntent.Ignored
            }
            if (!AndroidLocalLibraryHelper.isValidExternalAudioUri(rawUri)) {
                return ParsedIncomingIntent.ExternalIntent(
                    dedupeKind = MainActivityIntentState.KIND_EXTERNAL_AUDIO,
                    dedupeKey = "invalid:$rawUri",
                    payload = ExternalIntentPayload(
                        seq = nextSeq(),
                        kind = KIND_UNSUPPORTED,
                        action = ACTION_VIEW,
                        audioUri = rawUri,
                        reason = ExternalAudioStagingStore.REASON_INVALID_AUDIO_URI,
                    ),
                )
            }
            val resolvedMime = AndroidLocalLibraryHelper.guessMimeType(candidateName, normalizedMime)
            val proxyUrl = AndroidLocalLibraryHelper.buildExternalAudioMediaUrl(rawUri, "audio")
            val item = ExternalAudioIntentItem(
                audioUri = rawUri,
                audioProxyUrl = proxyUrl,
                mimeType = resolvedMime,
                displayName = candidateName ?: "Audio",
            )
            return buildAudioIntentResult(
                action = ACTION_VIEW,
                stagedItems = listOf(item),
                failureReason = null,
                skippedCount = 0,
                fallbackUri = rawUri,
                dedupeKey = rawUri,
                nextSeq = nextSeq,
            )
        }

        return ParsedIncomingIntent.Ignored
    }

    private fun parseActionSend(
        input: IncomingIntentInput,
        verificationLinkExtractor: (String?) -> DetectedVerificationLink?,
        nextSeq: () -> Long,
    ): ParsedIncomingIntent {
        val normalizedMime = input.mimeType?.trim()?.lowercase(Locale.US).orEmpty()
        val hasAudioSendPayload = ExternalAudioStagingStore.isSupportedAudioMimeType(input.mimeType) ||
            input.stagedAudioItems.isNotEmpty() ||
            input.audioStageFailureReason != null ||
            input.extraStreamUris.isNotEmpty()
        if (hasAudioSendPayload && !normalizedMime.startsWith("text/")) {
            return parseAudioShareIntent(
                action = ACTION_SEND,
                input = input,
                nextSeq = nextSeq,
            )
        }

        val shareInput = IncomingShareInput(
            action = input.action,
            mimeType = input.mimeType,
            flags = input.flags,
            extraText = input.extraText,
            extraSubject = input.extraSubject,
        )
        return when (
            val resolved = IncomingShareIntentResolver.resolve(
                input = shareInput,
                verificationLinkExtractor = verificationLinkExtractor,
                nextSeq = nextSeq,
            )
        ) {
            is IncomingShareResolution.VerificationLink ->
                ParsedIncomingIntent.VerificationLink(resolved.detected)

            is IncomingShareResolution.SharedContent -> {
                val p = resolved.payload
                val dedupeKey = p.url ?: "${p.subject.orEmpty()}\n${p.text}"
                ParsedIncomingIntent.ExternalIntent(
                    dedupeKind = MainActivityIntentState.KIND_SHARE_CONTENT,
                    dedupeKey = dedupeKey,
                    payload = ExternalIntentPayload(
                        seq = p.seq,
                        kind = KIND_SHARE,
                        action = ACTION_SEND,
                        text = p.text,
                        url = p.url,
                        subject = p.subject,
                        queryHint = p.queryHint,
                    ),
                )
            }

            IncomingShareResolution.Ignored -> {
                if (normalizedMime.startsWith("text/")) {
                    ParsedIncomingIntent.ExternalIntent(
                        dedupeKind = MainActivityIntentState.KIND_SHARE_CONTENT,
                        dedupeKey = "empty_share:${nextSeq()}",
                        payload = ExternalIntentPayload(
                            seq = nextSeq(),
                            kind = KIND_UNSUPPORTED,
                            action = ACTION_SEND,
                            reason = "empty_share",
                        ),
                    )
                } else {
                    ParsedIncomingIntent.Ignored
                }
            }
        }
    }

    private fun parseActionSendMultiple(
        input: IncomingIntentInput,
        nextSeq: () -> Long,
    ): ParsedIncomingIntent {
        val normalizedMime = input.mimeType?.trim()?.lowercase(Locale.US).orEmpty()
        val hasAudioPayload = ExternalAudioStagingStore.isSupportedAudioMimeType(input.mimeType) ||
            input.stagedAudioItems.isNotEmpty() ||
            input.audioStageFailureReason != null ||
            input.extraStreamUris.isNotEmpty()
        if (!hasAudioPayload) {
            return ParsedIncomingIntent.Ignored
        }
        return parseAudioShareIntent(
            action = ACTION_SEND_MULTIPLE,
            input = input,
            nextSeq = nextSeq,
        )
    }

    private fun parseAudioShareIntent(
        action: String,
        input: IncomingIntentInput,
        nextSeq: () -> Long,
    ): ParsedIncomingIntent {
        val candidateUris = buildList {
            for (u in input.extraStreamUris) {
                val clean = u.trim()
                if (clean.isNotEmpty()) add(clean)
            }
            input.dataUri?.trim()?.takeIf { it.isNotEmpty() && !contains(it) }?.let { add(it) }
        }
        if (input.stagedAudioItems.isNotEmpty() || input.audioStageFailureReason != null) {
            val dedupeKey = candidateUris.joinToString("|").ifEmpty {
                input.stagedAudioItems.joinToString("|") { it.audioUri }
            }
            return buildAudioIntentResult(
                action = action,
                stagedItems = input.stagedAudioItems,
                failureReason = input.audioStageFailureReason,
                skippedCount = input.skippedAudioCount,
                fallbackUri = candidateUris.firstOrNull(),
                dedupeKey = dedupeKey,
                nextSeq = nextSeq,
            )
        }
        if (candidateUris.isEmpty()) {
            return ParsedIncomingIntent.ExternalIntent(
                dedupeKind = MainActivityIntentState.KIND_EXTERNAL_AUDIO,
                dedupeKey = "empty_audio:$action:${nextSeq()}",
                payload = ExternalIntentPayload(
                    seq = nextSeq(),
                    kind = KIND_UNSUPPORTED,
                    action = action,
                    reason = ExternalAudioStagingStore.REASON_INVALID_AUDIO_URI,
                ),
            )
        }
        val normalizedMime = input.mimeType?.trim()?.lowercase(Locale.US).orEmpty()
        val validItems = ArrayList<ExternalAudioIntentItem>(candidateUris.size)
        var skipped = 0
        for ((idx, rawUri) in candidateUris.withIndex()) {
            if (!AndroidLocalLibraryHelper.isValidExternalAudioUri(rawUri)) {
                skipped += 1
                continue
            }
            val parsedUri = AndroidUriParser.parse(rawUri)
            val candidateName = (if (idx == 0) input.displayName?.trim()?.takeIf { it.isNotEmpty() } else null)
                ?: extractFileNameFromUri(parsedUri)
                ?: "Audio ${idx + 1}"
            val isSupported = ExternalAudioStagingStore.isSupportedAudioMimeType(input.mimeType) ||
                AndroidLocalLibraryHelper.isSupportedAudioFileName(candidateName) ||
                rawUri.startsWith(AndroidLocalLibraryHelper.EXTERNAL_AUDIO_STAGED_URI_PREFIX, ignoreCase = true)
            if (!isSupported) {
                skipped += 1
                continue
            }
            val resolvedMime = AndroidLocalLibraryHelper.guessMimeType(candidateName, normalizedMime)
            validItems.add(
                ExternalAudioIntentItem(
                    audioUri = rawUri,
                    audioProxyUrl = AndroidLocalLibraryHelper.buildExternalAudioMediaUrl(rawUri, "audio"),
                    mimeType = resolvedMime,
                    displayName = candidateName,
                ),
            )
        }
        val dedupeKey = candidateUris.joinToString("|")
        return buildAudioIntentResult(
            action = action,
            stagedItems = validItems,
            failureReason = if (validItems.isEmpty()) ExternalAudioStagingStore.REASON_INVALID_AUDIO_URI else null,
            skippedCount = skipped,
            fallbackUri = candidateUris.firstOrNull(),
            dedupeKey = dedupeKey,
            nextSeq = nextSeq,
        )
    }

    private fun buildAudioIntentResult(
        action: String,
        stagedItems: List<ExternalAudioIntentItem>,
        failureReason: String?,
        skippedCount: Int,
        fallbackUri: String?,
        dedupeKey: String,
        nextSeq: () -> Long,
    ): ParsedIncomingIntent.ExternalIntent {
        if (stagedItems.isEmpty()) {
            val reason = failureReason?.trim()?.takeIf { it.isNotEmpty() }
                ?: ExternalAudioStagingStore.REASON_UNREADABLE_AUDIO
            return ParsedIncomingIntent.ExternalIntent(
                dedupeKind = MainActivityIntentState.KIND_EXTERNAL_AUDIO,
                dedupeKey = "invalid:$action:$dedupeKey",
                payload = ExternalIntentPayload(
                    seq = nextSeq(),
                    kind = KIND_UNSUPPORTED,
                    action = action,
                    audioUri = fallbackUri,
                    reason = reason,
                ),
            )
        }
        val first = stagedItems.first()
        val payload = ExternalIntentPayload(
            seq = nextSeq(),
            kind = KIND_AUDIO,
            action = action,
            audioUri = first.audioUri,
            audioProxyUrl = first.audioProxyUrl,
            mimeType = first.mimeType,
            displayName = first.displayName,
            durationMs = first.durationMs,
            fileSize = first.fileSize,
            title = first.title,
            artist = first.artist,
            album = first.album,
            hasEmbeddedCover = first.hasEmbeddedCover,
            audioItems = stagedItems,
            skippedCount = skippedCount.takeIf { it > 0 },
        )
        return ParsedIncomingIntent.ExternalIntent(
            dedupeKind = MainActivityIntentState.KIND_EXTERNAL_AUDIO,
            dedupeKey = "$action:$dedupeKey",
            payload = payload,
        )
    }

    private fun parseQueryParams(rawQuery: String?): Map<String, String> {
        if (rawQuery.isNullOrBlank()) return emptyMap()
        val result = LinkedHashMap<String, String>()
        for (pair in rawQuery.split('&')) {
            if (pair.isEmpty()) continue
            val eqIdx = pair.indexOf('=')
            val rawKey = if (eqIdx >= 0) pair.substring(0, eqIdx) else pair
            val rawVal = if (eqIdx >= 0) pair.substring(eqIdx + 1) else ""
            val key = decodeQueryComponent(rawKey).trim().lowercase(Locale.US)
            if (key.isEmpty()) continue
            val value = decodeQueryComponent(rawVal)
            if (!result.containsKey(key)) {
                result[key] = value
            }
        }
        return result
    }

    private fun decodeQueryComponent(raw: String): String {
        return try {
            URLDecoder.decode(raw, StandardCharsets.UTF_8.name())
        } catch (_: Exception) {
            raw
        }
    }

    private fun extractFileNameFromUri(uri: ParsedAndroidUri?): String? {
        val rawPath = uri?.rawPath?.trim().orEmpty()
        if (rawPath.isEmpty()) return null
        val lastSegment = rawPath.substringAfterLast('/').trim()
        if (lastSegment.isEmpty()) return null
        val decoded = AndroidLocalLibraryHelper.decodePercent(lastSegment)
            .substringAfterLast('/')
            .substringAfterLast(':')
            .trim()
        return decoded.takeIf { it.isNotEmpty() }
    }

    fun buildWebDispatchScript(payload: ExternalIntentPayload): String {
        val detailJson = payload.toJsonObject().toString()
        return "(function(){var detail=$detailJson;window.$WEB_PENDING_GLOBAL=detail;window.dispatchEvent(new CustomEvent('$WEB_EVENT_NAME',{detail:detail}));})();"
    }
}
