package top.izuna.foliamajor.android.source

import android.content.Context
import top.izuna.foliamajor.android.ai.AndroidKeystoreAesGcmCipher
import top.izuna.foliamajor.android.ai.AndroidKeystoreSecretStore
import top.izuna.foliamajor.android.ai.KeyValueStorage
import top.izuna.foliamajor.android.ai.SecretCipher
import top.izuna.foliamajor.android.ai.SharedPrefsKeyValueStorage
import java.util.concurrent.ConcurrentHashMap

/**
 * Encrypted Keystore-backed cookie storage for Android streaming sources (e.g. Bandcamp, SoundCloud).
 * Raw cookies stay strictly inside native memory/Keystore and are never returned to JS or logged.
 */
data class SourceCredentialStatus(
    val sourceId: String,
    val hasCookie: Boolean,
    val updatedAt: Long? = null,
)

data class SourceOAuthMetadata(
    val refreshToken: String?,
    val expiresAtMs: Long?,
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

        @Volatile
        private var sharedInstance: AndroidSourceSecretStore? = null
        private val instanceLock = Any()

        fun create(context: Context): AndroidSourceSecretStore {
            sharedInstance?.let { return it }
            return synchronized(instanceLock) {
                sharedInstance?.let { return@synchronized it }
                val appContext = context.applicationContext ?: context
                val prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                AndroidSourceSecretStore(
                    storage = SharedPrefsKeyValueStorage(prefs),
                    cipher = AndroidKeystoreAesGcmCipher(KEY_ALIAS),
                ).also { sharedInstance = it }
            }
        }

        internal fun resetSharedInstanceForTest() {
            synchronized(instanceLock) {
                sharedInstance = null
            }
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

    private data class CacheEntry<T>(val value: T)

    private val storeLock = Any()
    private val cookieCache = ConcurrentHashMap<String, CacheEntry<String?>>()
    private val updatedAtCache = ConcurrentHashMap<String, CacheEntry<Long?>>()
    private val oauthMetaCache = ConcurrentHashMap<String, CacheEntry<SourceOAuthMetadata?>>()

    private fun cookiePrefKey(sourceId: String): String = "enc_source_cookie_${sourceId.trim()}"
    private fun updatedPrefKey(sourceId: String): String = "source_cookie_updated_${sourceId.trim()}"
    private fun oauthMetaPrefKey(sourceId: String): String = "enc_source_oauth_meta_${sourceId.trim()}"

    fun saveCookie(sourceId: String, rawCookie: String): SourceCredentialStatus {
        val cleanId = sourceId.trim()
        require(isValidSourceId(cleanId)) { "Unsupported source id: $sourceId" }
        val normalized = normalizeCookieHeader(rawCookie)
        if (normalized.isEmpty()) {
            return clearCookie(cleanId)
        }
        return synchronized(storeLock) {
            val encrypted = cipher.encrypt(normalized)
            val now = clock()
            storage.putString(cookiePrefKey(cleanId), encrypted)
            storage.putString(updatedPrefKey(cleanId), now.toString())
            cookieCache[cleanId] = CacheEntry(normalized)
            updatedAtCache[cleanId] = CacheEntry(now)
            SourceCredentialStatus(sourceId = cleanId, hasCookie = true, updatedAt = now)
        }
    }

    fun saveCookieWithOAuthMetadata(
        sourceId: String,
        rawCookie: String,
        refreshToken: String?,
        expiresAtMs: Long?,
    ): SourceCredentialStatus {
        val cleanId = sourceId.trim()
        require(isValidSourceId(cleanId)) { "Unsupported source id: $sourceId" }
        val normalized = normalizeCookieHeader(rawCookie)
        if (normalized.isEmpty()) {
            return clearCookie(cleanId)
        }
        val cleanRefresh = refreshToken?.trim()?.takeIf { it.isNotEmpty() }
        return synchronized(storeLock) {
            val encryptedCookie = cipher.encrypt(normalized)
            val encryptedMeta = if (cleanRefresh == null && expiresAtMs == null) {
                null
            } else {
                val payload = org.json.JSONObject().apply {
                    if (cleanRefresh != null) put("refreshToken", cleanRefresh)
                    if (expiresAtMs != null) put("expiresAtMs", expiresAtMs)
                }.toString()
                cipher.encrypt(payload)
            }
            val now = clock()
            storage.putString(cookiePrefKey(cleanId), encryptedCookie)
            storage.putString(updatedPrefKey(cleanId), now.toString())
            if (encryptedMeta == null) {
                storage.remove(oauthMetaPrefKey(cleanId))
                oauthMetaCache[cleanId] = CacheEntry(null)
            } else {
                storage.putString(oauthMetaPrefKey(cleanId), encryptedMeta)
                oauthMetaCache[cleanId] = CacheEntry(SourceOAuthMetadata(cleanRefresh, expiresAtMs))
            }
            cookieCache[cleanId] = CacheEntry(normalized)
            updatedAtCache[cleanId] = CacheEntry(now)
            SourceCredentialStatus(sourceId = cleanId, hasCookie = true, updatedAt = now)
        }
    }

    fun clearCookie(sourceId: String): SourceCredentialStatus {
        val cleanId = sourceId.trim()
        require(isValidSourceId(cleanId)) { "Unsupported source id: $sourceId" }
        return synchronized(storeLock) {
            cookieCache[cleanId] = CacheEntry(null)
            updatedAtCache[cleanId] = CacheEntry(null)
            oauthMetaCache[cleanId] = CacheEntry(null)
            storage.remove(cookiePrefKey(cleanId))
            storage.remove(updatedPrefKey(cleanId))
            storage.remove(oauthMetaPrefKey(cleanId))
            SourceCredentialStatus(sourceId = cleanId, hasCookie = false, updatedAt = null)
        }
    }

    fun saveOAuthMetadata(sourceId: String, refreshToken: String?, expiresAtMs: Long?) {
        val cleanId = sourceId.trim()
        require(isValidSourceId(cleanId)) { "Unsupported source id: $sourceId" }
        val cleanRefresh = refreshToken?.trim()?.takeIf { it.isNotEmpty() }
        synchronized(storeLock) {
            if (cleanRefresh == null && expiresAtMs == null) {
                oauthMetaCache[cleanId] = CacheEntry(null)
                storage.remove(oauthMetaPrefKey(cleanId))
                return
            }
            val payload = org.json.JSONObject().apply {
                if (cleanRefresh != null) put("refreshToken", cleanRefresh)
                if (expiresAtMs != null) put("expiresAtMs", expiresAtMs)
            }.toString()
            storage.putString(oauthMetaPrefKey(cleanId), cipher.encrypt(payload))
            oauthMetaCache[cleanId] = CacheEntry(SourceOAuthMetadata(cleanRefresh, expiresAtMs))
        }
    }

    fun readOAuthMetadata(sourceId: String): SourceOAuthMetadata? {
        val cleanId = sourceId.trim()
        if (!isValidSourceId(cleanId)) return null
        oauthMetaCache[cleanId]?.let { return it.value }
        return synchronized(storeLock) {
            oauthMetaCache[cleanId]?.let { return@synchronized it.value }
            val encoded = storage.getString(oauthMetaPrefKey(cleanId))
            val parsed = if (encoded == null) {
                null
            } else {
                val decoded = cipher.decrypt(encoded)?.trim().orEmpty()
                if (decoded.isEmpty()) {
                    storage.remove(oauthMetaPrefKey(cleanId))
                    null
                } else {
                    try {
                        val json = org.json.JSONObject(decoded)
                        val refresh = json.optString("refreshToken", "").trim().ifEmpty { null }
                        val expiresAt = if (json.has("expiresAtMs")) json.optLong("expiresAtMs", 0L).takeIf { it > 0L } else null
                        if (refresh == null && expiresAt == null) {
                            storage.remove(oauthMetaPrefKey(cleanId))
                            null
                        } else {
                            SourceOAuthMetadata(refresh, expiresAt)
                        }
                    } catch (_: Exception) {
                        storage.remove(oauthMetaPrefKey(cleanId))
                        null
                    }
                }
            }
            oauthMetaCache[cleanId] = CacheEntry(parsed)
            parsed
        }
    }

    fun clearOAuthMetadata(sourceId: String) {
        val cleanId = sourceId.trim()
        if (!isValidSourceId(cleanId)) return
        synchronized(storeLock) {
            oauthMetaCache[cleanId] = CacheEntry(null)
            storage.remove(oauthMetaPrefKey(cleanId))
        }
    }

    fun readCookie(sourceId: String): String? {
        val cleanId = sourceId.trim()
        if (!isValidSourceId(cleanId)) return null
        cookieCache[cleanId]?.let { return it.value }
        return synchronized(storeLock) {
            cookieCache[cleanId]?.let { return@synchronized it.value }
            val encoded = storage.getString(cookiePrefKey(cleanId))
            val decoded = if (encoded == null) {
                null
            } else {
                val decrypted = cipher.decrypt(encoded)?.trim()?.ifEmpty { null }
                if (decrypted == null) {
                    // Self-heal corrupted or undecryptable cookie entry so subsequent getStatus() returns false.
                    storage.remove(cookiePrefKey(cleanId))
                    storage.remove(updatedPrefKey(cleanId))
                    updatedAtCache[cleanId] = CacheEntry(null)
                }
                decrypted
            }
            cookieCache[cleanId] = CacheEntry(decoded)
            decoded
        }
    }

    fun hasCookie(sourceId: String): Boolean = getStatus(sourceId).hasCookie

    fun getStatus(sourceId: String): SourceCredentialStatus {
        val cleanId = sourceId.trim()
        if (!isValidSourceId(cleanId)) {
            return SourceCredentialStatus(sourceId = cleanId, hasCookie = false, updatedAt = null)
        }
        val encoded = synchronized(storeLock) {
            storage.getString(cookiePrefKey(cleanId))
        }
        val has = AndroidKeystoreSecretStore.hasValidCiphertextPayload(encoded)
        val updated = if (has) readUpdatedAt(cleanId) else null
        return SourceCredentialStatus(sourceId = cleanId, hasCookie = has, updatedAt = updated)
    }

    private fun readUpdatedAt(cleanId: String): Long? {
        updatedAtCache[cleanId]?.let { return it.value }
        return synchronized(storeLock) {
            updatedAtCache[cleanId]?.let { return@synchronized it.value }
            val loaded = storage.getString(updatedPrefKey(cleanId))?.toLongOrNull()
            updatedAtCache[cleanId] = CacheEntry(loaded)
            loaded
        }
    }
}
