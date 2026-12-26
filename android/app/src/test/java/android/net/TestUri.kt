package android.net

import android.os.Parcel

/**
 * Minimal JVM unit-test stub for [Uri], whose constructor is package-private in Android SDK stubs.
 */
class TestUri(private val raw: String) : Uri() {
    override fun isHierarchical(): Boolean = true
    override fun isRelative(): Boolean = false
    override fun getScheme(): String = raw.substringBefore(':', "")
    override fun getSchemeSpecificPart(): String = raw.substringAfter(':', "")
    override fun getEncodedSchemeSpecificPart(): String = getSchemeSpecificPart()
    override fun getAuthority(): String = raw.substringAfter("://", "").substringBefore('/')
    override fun getEncodedAuthority(): String = getAuthority()
    override fun getUserInfo(): String? = null
    override fun getEncodedUserInfo(): String? = null
    override fun getHost(): String = getAuthority()
    override fun getPort(): Int = -1
    override fun getPath(): String = "/" + raw.substringAfter("://", "").substringAfter('/', "")
    override fun getEncodedPath(): String = getPath()
    override fun getQuery(): String? = null
    override fun getEncodedQuery(): String? = null
    override fun getFragment(): String? = null
    override fun getEncodedFragment(): String? = null
    override fun getPathSegments(): MutableList<String> =
        getPath().split('/').filter { it.isNotEmpty() }.toMutableList()
    override fun getLastPathSegment(): String? = getPathSegments().lastOrNull()
    override fun buildUpon(): Builder = throw UnsupportedOperationException()
    override fun toString(): String = raw
    override fun writeToParcel(dest: Parcel, flags: Int) = Unit
    override fun describeContents(): Int = 0
}
