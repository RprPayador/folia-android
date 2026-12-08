package top.izuna.foliamajor.android.source

import android.content.Context
import top.izuna.foliamajor.android.ai.AndroidKeystoreAesGcmCipher
import top.izuna.foliamajor.android.ai.KeyValueStorage
import top.izuna.foliamajor.android.ai.SecretCipher
import top.izuna.foliamajor.android.ai.SharedPrefsKeyValueStorage

/**
 * Encrypted Keystore-backed cookie storage for Android streaming sources (e.g. Bandcamp, SoundCloud).
 * Raw cookies stay strictly inside native memory/Keystore and are never returned to JS or logged.
 */
data class SourceCredentialStatus(
    val sourceId: String,
    val hasCookie: Boolean,
    val updatedAt: Long? = null,
)

class AndroidSourceSecretStore(
    private val storage: KeyValueStorage,
    private val cipher: SecretCipher,
    private val clock: () -> Long = { System.currentTimeMillis() },
) {
    companion object {
        private const val PREFS_NAME = "folia_android_source_secrets"
        private const val KEY_ALIAS = "folia_android_source_secret_v1"
        private val SOURCE_ID_REGEX = Regex("^[a-z][a-z0-9_-]{0,31}$")

        fun create(context: Context): AndroidSourceSecretStore {
            val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            return AndroidSourceSecretStore(
                storage = SharedPrefsKeyValueStorage(prefs),
                cipher = AndroidKeystoreAesGcmCipher(KEY_ALIAS),
            )
        }

        fun isValidSourceId(sourceId: String): Boolean = SOURCE_ID_REGEX.matches(sourceId.trim())

        fun normalizeCookieHeader(raw: String): String {
            // Strip CR/LF control chars to prevent HTTP header injection and collapse repeated semicolons.
            return raw
                .replace("\r", " ")
                .replace("\n", " ")
                .trim()
                .removePrefix("Cookie:")
                .removePrefix("cookie:")
                .trim()
        }
    }

    private fun cookiePrefKey(sourceId: String): String = "enc_source_cookie_${sourceId.trim()}"
    private fun updatedPrefKey(sourceId: String): String = "source_cookie_updated_${sourceId.trim()}"

    @Synchronized
    fun saveCookie(sourceId: String, rawCookie: String): SourceCredentialStatus {
        val cleanId = sourceId.trim()
        require(isValidSourceId(cleanId)) { "Unsupported source id: $sourceId" }
        val normalized = normalizeCookieHeader(rawCookie)
        if (normalized.isEmpty()) {
            return clearCookie(cleanId)
        }
        val encrypted = cipher.encrypt(normalized)
        val now = clock()
        storage.putString(cookiePrefKey(cleanId), encrypted)
        storage.putString(updatedPrefKey(cleanId), now.toString())
        return SourceCredentialStatus(sourceId = cleanId, hasCookie = true, updatedAt = now)
    }

    @Synchronized
    fun clearCookie(sourceId: String): SourceCredentialStatus {
        val cleanId = sourceId.trim()
        require(isValidSourceId(cleanId)) { "Unsupported source id: $sourceId" }
        storage.remove(cookiePrefKey(cleanId))
        storage.remove(updatedPrefKey(cleanId))
        return SourceCredentialStatus(sourceId = cleanId, hasCookie = false, updatedAt = null)
    }

    @Synchronized
    fun readCookie(sourceId: String): String? {
        val cleanId = sourceId.trim()
        if (!isValidSourceId(cleanId)) return null
        val encoded = storage.getString(cookiePrefKey(cleanId)) ?: return null
        val decoded = cipher.decrypt(encoded)?.trim().orEmpty()
        return decoded.ifEmpty { null }
    }

    @Synchronized
    fun hasCookie(sourceId: String): Boolean = readCookie(sourceId) != null

    @Synchronized
    fun getStatus(sourceId: String): SourceCredentialStatus {
        val cleanId = sourceId.trim()
        if (!isValidSourceId(cleanId)) {
            return SourceCredentialStatus(sourceId = cleanId, hasCookie = false, updatedAt = null)
        }
        val has = readCookie(cleanId) != null
        val updated = if (has) storage.getString(updatedPrefKey(cleanId))?.toLongOrNull() else null
        return SourceCredentialStatus(sourceId = cleanId, hasCookie = has, updatedAt = updated)
    }
}
