package top.izuna.foliamajor.android

// 纯 Kotlin 统一外部 Intent 路由器：按严格优先级解析 SoundCloud OAuth、验证链接、folia:// Deep Link、本地音频与通用分享。
import org.json.JSONObject
import top.izuna.foliamajor.android.local.AndroidLocalLibraryHelper
import top.izuna.foliamajor.android.source.DetectedVerificationLink
import top.izuna.foliamajor.android.source.SoundCloudOAuthManager
import top.izuna.foliamajor.android.source.SourceWebLoginPolicy
import java.net.URI
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.util.Locale

internal data class IncomingIntentInput(
    val action: String?,
    val dataUri: String? = null,
    val mimeType: String? = null,
    val flags: Int = 0,
    val extraText: String? = null,
    val extraSubject: String? = null,
    val displayName: String? = null,
    val expectedOAuthRedirectUri: String = "",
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
    val target: String? = null,
    val sourceId: String? = null,
    val trackId: String? = null,
    val audioUri: String? = null,
    val audioProxyUrl: String? = null,
    val mimeType: String? = null,
    val displayName: String? = null,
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
        target?.let { put("target", it) }
        sourceId?.let { put("sourceId", it) }
        trackId?.let { put("trackId", it) }
        audioUri?.let { put("audioUri", it) }
        audioProxyUrl?.let { put("audioProxyUrl", it) }
        mimeType?.let { put("mimeType", it) }
        displayName?.let { put("displayName", it) }
        reason?.let { put("reason", it) }
    }
}

internal sealed class ParsedIncomingIntent {
    data object Ignored : ParsedIncomingIntent()
    data class OAuthCallback(val rawUrl: String) : ParsedIncomingIntent()
    data class VerificationLink(val detected: DetectedVerificationLink) : ParsedIncomingIntent()
    data class ExternalIntent(
        val dedupeKind: String,
        val dedupeKey: String,
        val payload: ExternalIntentPayload,
    ) : ParsedIncomingIntent()
}

internal object IncomingIntentParser {
    const val ACTION_VIEW = "android.intent.action.VIEW"
    const val ACTION_SEND = IncomingShareIntentResolver.ACTION_SEND
    const val FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY = IncomingShareIntentResolver.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY

    const val KIND_SHARE = "share"
    const val KIND_DEEPLINK = "deeplink"
    const val KIND_AUDIO = "audio"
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

        return ParsedIncomingIntent.Ignored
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

        val parsedUri = try {
            URI(rawUri)
        } catch (_: Exception) {
            null
        }
        val scheme = parsedUri?.scheme?.lowercase(Locale.US).orEmpty()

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
                val trackId = (queryParams["id"] ?: queryParams["trackId"])
                    ?.trim()
                    ?.takeIf { it.isNotEmpty() }
                val pathTarget = parsedUri?.path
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

        // Priority 4: External local audio file (content:// or file://).
        if (scheme == "content" || scheme == "file") {
            val normalizedMime = input.mimeType?.trim()?.lowercase(Locale.US).orEmpty()
            val candidateName = input.displayName?.trim()?.takeIf { it.isNotEmpty() }
                ?: extractFileNameFromUri(parsedUri)
            val isAudioIntent = normalizedMime.startsWith("audio/") ||
                (candidateName != null && AndroidLocalLibraryHelper.isSupportedAudioFileName(candidateName))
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
                        reason = "invalid_audio_uri",
                    ),
                )
            }
            val resolvedMime = AndroidLocalLibraryHelper.guessMimeType(candidateName, normalizedMime)
            val proxyUrl = AndroidLocalLibraryHelper.buildExternalAudioMediaUrl(rawUri, "audio")
            val payload = ExternalIntentPayload(
                seq = nextSeq(),
                kind = KIND_AUDIO,
                action = ACTION_VIEW,
                audioUri = rawUri,
                audioProxyUrl = proxyUrl,
                mimeType = resolvedMime,
                displayName = candidateName ?: "Audio",
            )
            return ParsedIncomingIntent.ExternalIntent(
                dedupeKind = MainActivityIntentState.KIND_EXTERNAL_AUDIO,
                dedupeKey = rawUri,
                payload = payload,
            )
        }

        return ParsedIncomingIntent.Ignored
    }

    private fun parseActionSend(
        input: IncomingIntentInput,
        verificationLinkExtractor: (String?) -> DetectedVerificationLink?,
        nextSeq: () -> Long,
    ): ParsedIncomingIntent {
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
                val mime = input.mimeType?.trim()?.lowercase(Locale.US).orEmpty()
                if (mime.startsWith("text/")) {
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

    private fun extractFileNameFromUri(uri: URI?): String? {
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
