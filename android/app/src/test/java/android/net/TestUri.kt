package android.net

import android.os.Parcel
import java.net.URLDecoder
import java.nio.charset.StandardCharsets

/**
 * Minimal JVM unit-test stub for [Uri], whose constructor is package-private in Android SDK stubs.
 */
open class TestUri(private val raw: String) : Uri() {
    private val withoutFragment: String = raw.substringBefore('#')
    private val afterScheme: String = withoutFragment.substringAfter("://", "")

    override fun isHierarchical(): Boolean = true
    override fun isRelative(): Boolean = false
    override fun getScheme(): String = raw.substringBefore(':', "")
    override fun getSchemeSpecificPart(): String = withoutFragment.substringAfter(':', "")
    override fun getEncodedSchemeSpecificPart(): String = getSchemeSpecificPart()
    override fun getAuthority(): String = afterScheme.substringBefore('/').substringBefore('?')
    override fun getEncodedAuthority(): String = getAuthority()
    override fun getUserInfo(): String? = null
    override fun getEncodedUserInfo(): String? = null
    override fun getHost(): String = getAuthority()
    override fun getPort(): Int = -1
    override fun getPath(): String = "/" + afterScheme.substringAfter('/', "").substringBefore('?')
    override fun getEncodedPath(): String = getPath()
    override fun getQuery(): String? = getEncodedQuery()?.let(::decodeQueryComponent)
    override fun getEncodedQuery(): String? {
        val queryIndex = withoutFragment.indexOf('?')
        return if (queryIndex >= 0) withoutFragment.substring(queryIndex + 1) else null
    }
    override fun getFragment(): String? = getEncodedFragment()?.let(::decodeQueryComponent)
    override fun getEncodedFragment(): String? {
        val fragmentIndex = raw.indexOf('#')
        return if (fragmentIndex >= 0) raw.substring(fragmentIndex + 1) else null
    }
    override fun getQueryParameter(key: String): String? {
        val query = getEncodedQuery() ?: return null
        for (part in query.split('&')) {
            if (part.isEmpty()) continue
            val eqIndex = part.indexOf('=')
            val rawName = if (eqIndex >= 0) part.substring(0, eqIndex) else part
            if (decodeQueryComponent(rawName) == key) {
                val rawValue = if (eqIndex >= 0) part.substring(eqIndex + 1) else ""
                return decodeQueryComponent(rawValue)
            }
        }
        return null
    }
    override fun getPathSegments(): MutableList<String> =
        getPath().split('/').filter { it.isNotEmpty() }.toMutableList()
    override fun getLastPathSegment(): String? = getPathSegments().lastOrNull()
    override fun buildUpon(): Builder = throw UnsupportedOperationException()
    override fun toString(): String = raw
    override fun writeToParcel(dest: Parcel, flags: Int) = Unit
    override fun describeContents(): Int = 0

    private fun decodeQueryComponent(value: String): String = try {
        URLDecoder.decode(value, StandardCharsets.UTF_8.name())
    } catch (_: IllegalArgumentException) {
        value
    }
}
