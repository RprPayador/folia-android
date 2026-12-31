package top.izuna.foliamajor.android

import java.util.Locale

// 纯 Kotlin 宽松 Android URI 解析器：兼容含未编码空格、方括号与非 ASCII 字符的 content:// 与 folia:// URI，同时严格拦截控制字符与非法 scheme/authority。

internal data class ParsedAndroidUri(
    val scheme: String,
    val rawAuthority: String?,
    val host: String?,
    val rawPath: String,
    val rawQuery: String?,
    val rawFragment: String?,
)

internal object AndroidUriParser {

    fun containsAsciiControlChar(value: String): Boolean {
        for (index in 0 until value.length) {
            val code = value[index].code
            if (code <= 0x1F || code == 0x7F) {
                return true
            }
        }
        return false
    }

    /**
     * Parses a hierarchical or opaque Android URI without Android framework dependencies.
     * Rejects blank inputs, ASCII control characters (including CR/LF/NUL), invalid RFC 3986 schemes,
     * and whitespace/backslashes in authority while permitting unencoded spaces, square brackets,
     * and non-ASCII Unicode characters in path, query, and fragment components.
     */
    fun parse(rawUri: String?): ParsedAndroidUri? {
        if (rawUri == null || containsAsciiControlChar(rawUri)) return null
        val trimmed = rawUri.trim()
        if (trimmed.isEmpty()) return null

        val colonIndex = trimmed.indexOf(':')
        if (colonIndex <= 0) return null
        val rawScheme = trimmed.substring(0, colonIndex)
        if (!isValidScheme(rawScheme)) return null
        val scheme = rawScheme.lowercase(Locale.US)

        val schemeSpecific = trimmed.substring(colonIndex + 1)
        val hashIndex = schemeSpecific.indexOf('#')
        val beforeFragment = if (hashIndex >= 0) schemeSpecific.substring(0, hashIndex) else schemeSpecific
        val rawFragment = if (hashIndex >= 0) schemeSpecific.substring(hashIndex + 1) else null

        val queryIndex = beforeFragment.indexOf('?')
        val beforeQuery = if (queryIndex >= 0) beforeFragment.substring(0, queryIndex) else beforeFragment
        val rawQuery = if (queryIndex >= 0) beforeFragment.substring(queryIndex + 1) else null

        val rawAuthority: String?
        val host: String?
        val rawPath: String

        if (beforeQuery.startsWith("//")) {
            val afterSlashes = beforeQuery.substring(2)
            val slashIndex = afterSlashes.indexOf('/')
            val parsedAuthority = if (slashIndex >= 0) afterSlashes.substring(0, slashIndex) else afterSlashes
            if (containsDisallowedAuthorityChar(parsedAuthority)) return null
            rawAuthority = parsedAuthority
            host = extractHost(parsedAuthority)
            rawPath = if (slashIndex >= 0) afterSlashes.substring(slashIndex) else ""
        } else {
            rawAuthority = null
            host = null
            rawPath = beforeQuery
        }

        return ParsedAndroidUri(
            scheme = scheme,
            rawAuthority = rawAuthority,
            host = host,
            rawPath = rawPath,
            rawQuery = rawQuery,
            rawFragment = rawFragment,
        )
    }

    private fun isValidScheme(rawScheme: String): Boolean {
        if (rawScheme.isEmpty() || !isAsciiAlpha(rawScheme[0])) return false
        for (index in 1 until rawScheme.length) {
            if (!isSchemeContinuationChar(rawScheme[index])) {
                return false
            }
        }
        return true
    }

    private fun isSchemeContinuationChar(ch: Char): Boolean =
        isAsciiAlpha(ch) || isAsciiDigit(ch) || ch == '+' || ch == '-' || ch == '.'

    private fun containsDisallowedAuthorityChar(authority: String): Boolean {
        for (index in 0 until authority.length) {
            val ch = authority[index]
            if (ch.isWhitespace() || ch == '\\') {
                return true
            }
        }
        return false
    }

    private fun extractHost(rawAuthority: String): String? {
        if (rawAuthority.isEmpty()) return null
        val hostPort = rawAuthority.substringAfterLast('@')
        if (hostPort.isEmpty()) return null
        return when {
            hostPort.startsWith('[') -> extractIpv6Host(hostPort)
            hostPort.contains(':') -> extractHostBeforePort(hostPort)
            else -> hostPort
        }
    }

    private fun extractIpv6Host(hostPort: String): String? {
        val closingIndex = hostPort.indexOf(']')
        if (closingIndex <= 1) return null
        val trailing = hostPort.substring(closingIndex + 1)
        if (trailing.isNotEmpty() && !isValidPortSuffix(trailing)) return null
        return hostPort.substring(0, closingIndex + 1)
    }

    private fun extractHostBeforePort(hostPort: String): String? {
        val colonIndex = hostPort.indexOf(':')
        val hostPart = hostPort.substring(0, colonIndex)
        val portSuffix = hostPort.substring(colonIndex)
        if (hostPart.isEmpty() || !isValidPortSuffix(portSuffix)) return null
        return hostPart
    }

    private fun isValidPortSuffix(portSuffix: String): Boolean {
        if (!portSuffix.startsWith(':')) return false
        for (index in 1 until portSuffix.length) {
            if (!isAsciiDigit(portSuffix[index])) return false
        }
        return true
    }

    private fun isAsciiAlpha(ch: Char): Boolean = (ch in 'a'..'z') || (ch in 'A'..'Z')

    private fun isAsciiDigit(ch: Char): Boolean = ch in '0'..'9'
}
