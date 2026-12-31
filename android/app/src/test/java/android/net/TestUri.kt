package android.net

import android.os.Parcel
import java.net.URLDecoder
import java.nio.charset.StandardCharsets

/**
 * Minimal JVM unit-test stub for [Uri], whose constructor is package-private in Android SDK stubs.
 */
open class TestUri(private val raw: String) : Uri() {
    private val withoutFragment: String = raw.substringBefore('#')
    private val rawFragment: String? = raw.indexOf('#').let { idx ->
        if (idx >= 0) raw.substring(idx + 1) else null
    }
    private val withoutQueryOrFragment: String = withoutFragment.substringBefore('?')
    private val rawQuery: String? = withoutFragment.indexOf('?').let { idx ->
        if (idx >= 0) withoutFragment.substring(idx + 1) else null
    }

    private fun decodeQueryPart(value: String): String =
        runCatching { URLDecoder.decode(value, StandardCharsets.UTF_8.name()) }.getOrDefault(value)

    override fun isHierarchical(): Boolean = true
    override fun isRelative(): Boolean = false
    override fun getScheme(): String = raw.substringBefore(':', "")
    override fun getSchemeSpecificPart(): String = raw.substringAfter(':', "")
    override fun getEncodedSchemeSpecificPart(): String = getSchemeSpecificPart()
    override fun getAuthority(): String = withoutQueryOrFragment.substringAfter("://", "").substringBefore('/')
    override fun getEncodedAuthority(): String = getAuthority()
    override fun getUserInfo(): String? = null
    override fun getEncodedUserInfo(): String? = null
    override fun getHost(): String = getAuthority().substringBefore(':')
    override fun getPort(): Int = -1
    override fun getPath(): String = "/" + withoutQueryOrFragment.substringAfter("://", "").substringAfter('/', "")
    override fun getEncodedPath(): String = getPath()
    override fun getQuery(): String? = rawQuery?.let { decodeQueryPart(it) }
    override fun getEncodedQuery(): String? = rawQuery
    override fun getQueryParameter(key: String): String? {
        val query = rawQuery ?: return null
        if (query.isEmpty() || key.isEmpty()) return null
        for (part in query.split('&')) {
            if (part.isEmpty()) continue
            val eqIndex = part.indexOf('=')
            val partKey = if (eqIndex >= 0) part.substring(0, eqIndex) else part
            if (partKey == key || decodeQueryPart(partKey) == key) {
                val rawValue = if (eqIndex >= 0) part.substring(eqIndex + 1) else ""
                return decodeQueryPart(rawValue)
            }
        }
        return null
    }
    override fun getFragment(): String? = rawFragment?.let { decodeQueryPart(it) }
    override fun getEncodedFragment(): String? = rawFragment
    override fun getPathSegments(): MutableList<String> =
        getPath().split('/').filter { it.isNotEmpty() }.toMutableList()
    override fun getLastPathSegment(): String? = getPathSegments().lastOrNull()
    override fun buildUpon(): Builder = throw UnsupportedOperationException()
    override fun toString(): String = raw
    override fun writeToParcel(dest: Parcel, flags: Int) = Unit
    override fun describeContents(): Int = 0
}
