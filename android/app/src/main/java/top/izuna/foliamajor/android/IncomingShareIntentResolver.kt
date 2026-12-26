package top.izuna.foliamajor.android

import top.izuna.foliamajor.android.source.DetectedVerificationLink
import top.izuna.foliamajor.android.source.SourceWebViewLoginDialog
import java.net.URI
import java.util.Locale

/** Pure-Kotlin representation of an incoming Android `ACTION_SEND` Intent for JVM unit testing. */
internal data class IncomingShareInput(
    val action: String?,
    val mimeType: String?,
    val flags: Int = 0,
    val extraText: String?,
    val extraSubject: String? = null,
)

/** Structured payload for non-verification shared links/text forwarded from `MainActivity` to the WebView. */
internal data class SharedContentPayload(
    val text: String,
    val url: String?,
    val subject: String?,
    val queryHint: String,
    val seq: Long,
)

internal sealed class IncomingShareResolution {
    data object Ignored : IncomingShareResolution()
    data class VerificationLink(val detected: DetectedVerificationLink) : IncomingShareResolution()
    data class SharedContent(val payload: SharedContentPayload) : IncomingShareResolution()
}

internal sealed class IncomingShareDispatchOutcome {
    data object Ignored : IncomingShareDispatchOutcome()
    data object Duplicate : IncomingShareDispatchOutcome()
    data class DeliverVerificationLink(val detected: DetectedVerificationLink) : IncomingShareDispatchOutcome()
    data class DeliverSharedContent(val payload: SharedContentPayload) : IncomingShareDispatchOutcome()
}

/**
 * Pure-Kotlin parser, classifier, deduplicator, and WebView JS script builder for Android `ACTION_SEND` intents.
 *
 * Login verification links (Bandcamp / SoundCloud) continue to route into the native login dialog, while
 * ordinary shared music/playlist/platform links or text are parsed and forwarded to the frontend instead of
 * being silently dropped.
 */
internal object IncomingShareIntentResolver {
    const val ACTION_SEND = "android.intent.action.SEND"
    const val FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY = 0x00100000
    const val WEB_EVENT_NAME = "folia-android-shared-content"
    const val WEB_PENDING_GLOBAL = "__foliaPendingSharedContent"

    private const val MAX_TEXT_LENGTH = 2048
    private const val MAX_SUBJECT_LENGTH = 256

    private val HTTP_URL_REGEX = Regex(
        """https?://[^\s<>"'()\[\]{}（），。！？；：《》【】]+""",
        RegexOption.IGNORE_CASE,
    )

    private val TRAILING_URL_PUNCTUATION = charArrayOf(
        '.', ',', ';', ':', '!', '?', ')', ']', '}', '>', '"', '\'',
        '。', '，', '；', '：', '！', '？', '）', '】', '》', '”', '’', '、',
    )

    private val HINT_TRIM_CHARS = charArrayOf(
        ' ', '\t', '\n', '\r', ':', '：', '-', '—', '–', '|', '·', '/',
        ',', '，', '.', '。', ';', '；', '!', '！', '?', '？', '"', '\'', '“', '”', '‘', '’',
    )

    /** Extracts the first valid `http://` or `https://` URL from arbitrary shared text. */
    fun extractFirstHttpUrl(rawText: String?): String? {
        val text = rawText?.trim().orEmpty()
        if (text.isEmpty()) return null
        for (match in HTTP_URL_REGEX.findAll(text)) {
            val cleaned = match.value.trimEnd(*TRAILING_URL_PUNCTUATION)
            if (isValidHttpUrl(cleaned)) {
                return cleaned
            }
        }
        return null
    }

    private fun isValidHttpUrl(rawUrl: String): Boolean {
        if (rawUrl.isEmpty()) return false
        return try {
            val uri = URI(rawUrl)
            val scheme = uri.scheme?.lowercase(Locale.US).orEmpty()
            (scheme == "https" || scheme == "http") && !uri.host.isNullOrBlank()
        } catch (_: Exception) {
            false
        }
    }

    /** Derives a concise search/display hint from shared text, extracted URL, and optional subject. */
    fun deriveQueryHint(text: String, url: String?, subject: String?): String {
        val cleanSubject = subject?.trim().orEmpty()
        if (url == null) {
            return text.trim().ifEmpty { cleanSubject }
        }
        val withoutUrl = text.replace(url, " ")
            .replace(Regex("""[：:]\s+"""), " ")
            .replace(Regex("""\s+"""), " ")
            .trim(*HINT_TRIM_CHARS)
        if (withoutUrl.isNotEmpty()) {
            return withoutUrl
        }
        if (cleanSubject.isNotEmpty()) {
            return cleanSubject
        }
        return url
    }

    /** Parses and classifies an `ACTION_SEND` intent payload into verification link, shared content, or ignored. */
    fun resolve(
        input: IncomingShareInput?,
        verificationLinkExtractor: (String?) -> DetectedVerificationLink? = {
            SourceWebViewLoginDialog.extractVerificationLink(it)
        },
        nextSeq: () -> Long = { 1L },
    ): IncomingShareResolution {
        if (input == null) return IncomingShareResolution.Ignored
        if (input.action != ACTION_SEND) return IncomingShareResolution.Ignored
        if ((input.flags and FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return IncomingShareResolution.Ignored

        val mime = input.mimeType?.trim()?.lowercase(Locale.US).orEmpty()
        if (!mime.startsWith("text/")) return IncomingShareResolution.Ignored

        val rawText = input.extraText?.trim().orEmpty().take(MAX_TEXT_LENGTH)
        val subject = input.extraSubject?.trim()?.takeIf { it.isNotEmpty() }?.take(MAX_SUBJECT_LENGTH)
        val effectiveText = rawText.ifEmpty { subject.orEmpty() }
        if (effectiveText.isEmpty()) return IncomingShareResolution.Ignored

        val detected = verificationLinkExtractor(effectiveText)
        if (detected != null) {
            return IncomingShareResolution.VerificationLink(detected)
        }

        val extractedUrl = extractFirstHttpUrl(effectiveText) ?: extractFirstHttpUrl(subject)
        val queryHint = deriveQueryHint(effectiveText, extractedUrl, subject)
        return IncomingShareResolution.SharedContent(
            SharedContentPayload(
                text = effectiveText,
                url = extractedUrl,
                subject = subject,
                queryHint = queryHint,
                seq = nextSeq(),
            ),
        )
    }

    /** Resolves an `ACTION_SEND` intent and applies fingerprint deduplication via [MainActivityIntentState]. */
    fun dispatch(
        input: IncomingShareInput?,
        intentState: MainActivityIntentState,
        verificationLinkExtractor: (String?) -> DetectedVerificationLink? = {
            SourceWebViewLoginDialog.extractVerificationLink(it)
        },
        nextSeq: () -> Long = { 1L },
    ): IncomingShareDispatchOutcome {
        return when (val resolved = resolve(input, verificationLinkExtractor, nextSeq)) {
            IncomingShareResolution.Ignored -> IncomingShareDispatchOutcome.Ignored
            is IncomingShareResolution.VerificationLink -> {
                if (!intentState.markConsumedIfNew(MainActivityIntentState.KIND_SHARE_VERIFICATION, resolved.detected.url)) {
                    IncomingShareDispatchOutcome.Duplicate
                } else {
                    IncomingShareDispatchOutcome.DeliverVerificationLink(resolved.detected)
                }
            }
            is IncomingShareResolution.SharedContent -> {
                val dedupeKey = resolved.payload.url
                    ?: "${resolved.payload.subject.orEmpty()}\n${resolved.payload.text}"
                if (!intentState.markConsumedIfNew(MainActivityIntentState.KIND_SHARE_CONTENT, dedupeKey)) {
                    IncomingShareDispatchOutcome.Duplicate
                } else {
                    IncomingShareDispatchOutcome.DeliverSharedContent(resolved.payload)
                }
            }
        }
    }

    /** Escapes arbitrary untrusted text for safe inclusion inside a double-quoted JS string literal. */
    fun escapeJsString(value: String): String {
        val out = StringBuilder(value.length + 16)
        for (ch in value) {
            when (ch) {
                '\\' -> out.append("\\\\")
                '"' -> out.append("\\\"")
                '\'' -> out.append("\\'")
                '\n' -> out.append("\\n")
                '\r' -> out.append("\\r")
                '\t' -> out.append("\\t")
                '<' -> out.append("\\u003c")
                '>' -> out.append("\\u003e")
                '&' -> out.append("\\u0026")
                '\u2028' -> out.append("\\u2028")
                '\u2029' -> out.append("\\u2029")
                else -> {
                    if (ch.code < 0x20) {
                        out.append(String.format(Locale.US, "\\u%04x", ch.code))
                    } else {
                        out.append(ch)
                    }
                }
            }
        }
        return out.toString()
    }

    private fun jsNullableString(value: String?): String =
        if (value == null) "null" else "\"${escapeJsString(value)}\""

    /**
     * Builds a WebView JS snippet that stores the payload on `window.__foliaPendingSharedContent` (for cold-start
     * mount pickup) and dispatches `folia-android-shared-content` immediately (for warm-start listeners).
     */
    fun buildWebDispatchScript(payload: SharedContentPayload): String {
        val textJs = "\"${escapeJsString(payload.text)}\""
        val urlJs = jsNullableString(payload.url)
        val subjectJs = jsNullableString(payload.subject)
        val queryHintJs = "\"${escapeJsString(payload.queryHint)}\""
        return """
            (function(){
                var detail = {
                    text: $textJs,
                    url: $urlJs,
                    subject: $subjectJs,
                    queryHint: $queryHintJs,
                    seq: ${payload.seq}
                };
                window.$WEB_PENDING_GLOBAL = detail;
                window.dispatchEvent(new CustomEvent('$WEB_EVENT_NAME', { detail: detail }));
            })();
        """.trimIndent()
    }
}
