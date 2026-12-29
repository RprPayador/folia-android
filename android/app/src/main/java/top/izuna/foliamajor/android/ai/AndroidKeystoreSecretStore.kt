package top.izuna.foliamajor.android.ai

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Log
import top.izuna.foliamajor.android.Base64Compat
import java.nio.charset.StandardCharsets
import java.security.InvalidKeyException
import java.security.KeyStore
import java.security.KeyStoreException
import java.security.ProviderException
import java.security.SecureRandom
import java.security.UnrecoverableKeyException
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val KEYSTORE_LOG_TAG = "FoliaKeystoreSecret"

/**
 * Thrown when Android Keystore encryption/key recovery fails persistently even after
 * deleting and regenerating the invalidated alias. Never includes plaintext secrets.
 */
class KeystoreStorageException(
    message: String,
    cause: Throwable? = null,
) : RuntimeException(message, cause)

/**
 * Encrypted storage for Android AI provider API keys backed by Android Keystore AES-256-GCM.
 * Keys never leave native storage; JS callers only receive boolean presence flags and endpoint metadata.
 */
interface SecretCipher {
    fun encrypt(plaintext: String): String
    fun decrypt(ciphertext: String): String?
}

interface KeyValueStorage {
    fun getString(key: String): String?
    fun putString(key: String, value: String)
    fun remove(key: String)
}

class SharedPrefsKeyValueStorage(
    private val prefs: SharedPreferences,
) : KeyValueStorage {
    override fun getString(key: String): String? = prefs.getString(key, null)

    override fun putString(key: String, value: String) {
        prefs.edit().putString(key, value).apply()
    }

    override fun remove(key: String) {
        prefs.edit().remove(key).apply()
    }
}

internal interface KeystoreKeyBackend {
    fun getKey(alias: String): SecretKey?
    fun generateKey(alias: String): SecretKey
    fun deleteKey(alias: String)

    fun encrypt(plaintextBytes: ByteArray, key: SecretKey): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val iv = cipher.iv
        val encrypted = cipher.doFinal(plaintextBytes)
        val combined = ByteArray(iv.size + encrypted.size)
        System.arraycopy(iv, 0, combined, 0, iv.size)
        System.arraycopy(encrypted, 0, combined, iv.size, encrypted.size)
        return Base64Compat.encodeToString(combined)
    }

    fun decrypt(iv: ByteArray, payload: ByteArray, key: SecretKey): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_LENGTH_BITS, iv))
        return String(cipher.doFinal(payload), StandardCharsets.UTF_8)
    }

    companion object {
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val TAG_LENGTH_BITS = 128
    }
}

private object AndroidKeystoreBackend : KeystoreKeyBackend {
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"

    override fun getKey(alias: String): SecretKey? {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        return keyStore.getKey(alias, null) as? SecretKey
    }

    override fun generateKey(alias: String): SecretKey {
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    override fun deleteKey(alias: String) {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        if (keyStore.containsAlias(alias)) {
            keyStore.deleteEntry(alias)
        }
    }
}

class AndroidKeystoreAesGcmCipher internal constructor(
    private val keyAlias: String,
    private val backend: KeystoreKeyBackend,
) : SecretCipher {

    constructor(keyAlias: String = DEFAULT_KEY_ALIAS) : this(keyAlias, AndroidKeystoreBackend)

    companion object {
        private const val DEFAULT_KEY_ALIAS = "folia_android_ai_secret_v1"
        private const val IV_LENGTH_BYTES = 12
        private val aliasLocks = ConcurrentHashMap<String, Any>()

        internal fun lockForAlias(alias: String): Any =
            aliasLocks.computeIfAbsent(alias) { Any() }

        internal fun isKeyInvalidationError(err: Throwable): Boolean {
            var current: Throwable? = err
            var depth = 0
            while (current != null && depth < 5) {
                if (
                    current is KeyPermanentlyInvalidatedException ||
                    current is InvalidKeyException ||
                    current is UnrecoverableKeyException ||
                    current is KeyStoreException ||
                    current is ProviderException
                ) {
                    return true
                }
                current = current.cause
                depth += 1
            }
            return false
        }
    }

    @Volatile
    private var cachedKey: SecretKey? = null
    private val keyLock: Any = lockForAlias(keyAlias)

    internal fun getOrCreateKey(): SecretKey {
        cachedKey?.let { return it }
        return synchronized(keyLock) {
            cachedKey?.let { return@synchronized it }
            try {
                val existing = backend.getKey(keyAlias)
                val resolved = existing ?: backend.generateKey(keyAlias)
                cachedKey = resolved
                resolved
            } catch (err: Exception) {
                if (!isKeyInvalidationError(err)) throw err
                resetKeyLocked(err)
            }
        }
    }

    private fun invalidateCachedKeyLocked(deleteFromKeystore: Boolean) {
        cachedKey = null
        if (deleteFromKeystore) {
            try {
                backend.deleteKey(keyAlias)
            } catch (err: Exception) {
                // Best-effort cleanup of permanently invalidated Keystore entry.
                Log.w(
                    KEYSTORE_LOG_TAG,
                    "[AndroidKeystoreSecretStore] Failed to delete invalidated key alias='$keyAlias' (${err.javaClass.simpleName})",
                )
            }
        }
    }

    private fun resetKeyLocked(trigger: Exception): SecretKey {
        invalidateCachedKeyLocked(deleteFromKeystore = true)
        return try {
            backend.generateKey(keyAlias).also { cachedKey = it }
        } catch (regenErr: Exception) {
            throw KeystoreStorageException(
                "Failed to recreate Android Keystore key for alias '$keyAlias' (${regenErr.javaClass.simpleName})",
                regenErr,
            ).apply {
                if (regenErr !== trigger) {
                    addSuppressed(trigger)
                }
            }
        }
    }

    override fun encrypt(plaintext: String): String {
        val plaintextBytes = plaintext.toByteArray(StandardCharsets.UTF_8)
        return synchronized(keyLock) {
            var hasReset = false
            val initialKey = try {
                cachedKey ?: (backend.getKey(keyAlias) ?: backend.generateKey(keyAlias)).also {
                    cachedKey = it
                }
            } catch (err: Exception) {
                if (!isKeyInvalidationError(err)) {
                    throw KeystoreStorageException(
                        "Failed to access Android Keystore key for alias '$keyAlias' (${err.javaClass.simpleName})",
                        err,
                    )
                }
                hasReset = true
                resetKeyLocked(err)
            }

            try {
                backend.encrypt(plaintextBytes, initialKey)
            } catch (err: Exception) {
                if (!isKeyInvalidationError(err) || hasReset) {
                    throw KeystoreStorageException(
                        "Failed to encrypt secret with Android Keystore alias '$keyAlias' (${err.javaClass.simpleName})",
                        err,
                    )
                }
                val regeneratedKey = resetKeyLocked(err)
                try {
                    backend.encrypt(plaintextBytes, regeneratedKey)
                } catch (retryErr: Exception) {
                    throw KeystoreStorageException(
                        "Failed to encrypt secret after Keystore key recovery for alias '$keyAlias' (${retryErr.javaClass.simpleName})",
                        retryErr,
                    )
                }
            }
        }
    }

    override fun decrypt(ciphertext: String): String? {
        val combined = try {
            Base64Compat.decode(ciphertext)
        } catch (err: Exception) {
            Log.w(
                KEYSTORE_LOG_TAG,
                "[AndroidKeystoreSecretStore] Failed to decode Base64 ciphertext for alias='$keyAlias' (${err.javaClass.simpleName})",
            )
            return null
        }
        if (combined.size <= IV_LENGTH_BYTES) return null
        val iv = combined.copyOfRange(0, IV_LENGTH_BYTES)
        val payload = combined.copyOfRange(IV_LENGTH_BYTES, combined.size)
        return synchronized(keyLock) {
            val key = try {
                cachedKey ?: backend.getKey(keyAlias)?.also { cachedKey = it }
            } catch (err: Exception) {
                val invalidated = isKeyInvalidationError(err)
                Log.w(
                    KEYSTORE_LOG_TAG,
                    "[AndroidKeystoreSecretStore] Failed to load key for alias='$keyAlias' (invalidated=$invalidated, ${err.javaClass.simpleName})",
                )
                if (invalidated) {
                    invalidateCachedKeyLocked(deleteFromKeystore = true)
                }
                return@synchronized null
            } ?: return@synchronized null

            try {
                backend.decrypt(iv, payload, key)
            } catch (err: Exception) {
                val invalidated = isKeyInvalidationError(err)
                Log.w(
                    KEYSTORE_LOG_TAG,
                    "[AndroidKeystoreSecretStore] Failed to decrypt secret for alias='$keyAlias' (invalidated=$invalidated, ${err.javaClass.simpleName})",
                )
                if (invalidated) {
                    invalidateCachedKeyLocked(deleteFromKeystore = true)
                }
                null
            }
        }
    }
}

data class AiCredentialStatus(
    val geminiConfigured: Boolean,
    val openaiConfigured: Boolean,
    val openaiEndpoint: String?,
)

class AndroidKeystoreSecretStore(
    private val storage: KeyValueStorage,
    private val cipher: SecretCipher,
) {
    companion object {
        private const val PREFS_NAME = "folia_android_ai_secrets"
        const val KEY_GEMINI = "GEMINI_API_KEY"
        const val KEY_OPENAI = "OPENAI_API_KEY"
        private const val PREF_GEMINI_ENC = "enc_gemini_api_key"
        private const val PREF_OPENAI_ENC = "enc_openai_api_key"
        private const val PREF_OPENAI_ENDPOINT = "openai_api_key_endpoint"
        private const val MIN_CIPHERTEXT_BYTES = 12 // AES-GCM 12-byte IV minimum

        internal fun hasValidCiphertextPayload(encoded: String?): Boolean {
            val trimmed = encoded?.trim().orEmpty()
            if (trimmed.isEmpty()) return false
            return try {
                Base64Compat.decode(trimmed).size > MIN_CIPHERTEXT_BYTES
            } catch (err: Exception) {
                Log.w(
                    KEYSTORE_LOG_TAG,
                    "[AndroidKeystoreSecretStore] Invalid Base64 ciphertext payload (${err.javaClass.simpleName})",
                )
                false
            }
        }

        @Volatile
        private var sharedInstance: AndroidKeystoreSecretStore? = null
        private val instanceLock = Any()

        fun create(context: Context): AndroidKeystoreSecretStore {
            sharedInstance?.let { return it }
            return synchronized(instanceLock) {
                sharedInstance?.let { return@synchronized it }
                val appContext = context.applicationContext ?: context
                val prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                AndroidKeystoreSecretStore(
                    storage = SharedPrefsKeyValueStorage(prefs),
                    cipher = AndroidKeystoreAesGcmCipher(),
                ).also { sharedInstance = it }
            }
        }

        internal fun resetSharedInstanceForTest() {
            synchronized(instanceLock) {
                sharedInstance = null
            }
        }

        fun isValidKeyName(keyName: String): Boolean = keyName == KEY_GEMINI || keyName == KEY_OPENAI

        /**
         * Validates that a trimmed API key contains only printable ASCII characters (0x20..0x7E),
         * rejecting newlines, control characters, zero-width characters, and non-ASCII characters
         * that would cause OkHttp header construction to throw IllegalArgumentException.
         */
        fun isValidApiKeyValue(apiKey: String): Boolean =
            apiKey.isNotEmpty() && apiKey.all { it in '\u0020'..'\u007e' }

        fun normalizeEndpoint(rawUrl: String?): String? {
            val trimmed = rawUrl?.trim().orEmpty()
            if (trimmed.isEmpty()) return "https://api.openai.com"
            return try {
                val uri = java.net.URI(trimmed)
                val scheme = uri.scheme?.lowercase() ?: return null
                val host = uri.host?.lowercase() ?: return null
                val isDefaultPort = (scheme == "https" && uri.port == 443) || (scheme == "http" && uri.port == 80)
                val portPart = if (uri.port > 0 && !isDefaultPort) ":${uri.port}" else ""
                "$scheme://$host$portPart"
            } catch (err: Exception) {
                Log.w(
                    KEYSTORE_LOG_TAG,
                    "[AndroidKeystoreSecretStore] Failed to parse AI endpoint URI; falling back to trimmed value (${err.javaClass.simpleName})",
                )
                trimmed.replace(Regex("/+$"), "")
            }
        }
    }

    private fun prefKeyFor(keyName: String): String = when (keyName) {
        KEY_GEMINI -> PREF_GEMINI_ENC
        KEY_OPENAI -> PREF_OPENAI_ENC
        else -> throw IllegalArgumentException("Unsupported AI key name: $keyName")
    }

    @Synchronized
    fun saveApiKey(keyName: String, rawApiKey: String, endpointUrl: String? = null): AiCredentialStatus {
        require(isValidKeyName(keyName)) { "Unsupported AI key name: $keyName" }
        val trimmed = rawApiKey.trim()
        val prefKey = prefKeyFor(keyName)
        if (trimmed.isEmpty()) {
            return clearApiKey(keyName)
        }
        if (!isValidApiKeyValue(trimmed)) {
            throw IllegalArgumentException(
                "API key contains invalid characters. Only printable ASCII characters are allowed.",
            )
        }
        val encrypted = cipher.encrypt(trimmed)
        storage.putString(prefKey, encrypted)
        if (keyName == KEY_OPENAI) {
            val normalized = normalizeEndpoint(endpointUrl)
            if (normalized != null) {
                storage.putString(PREF_OPENAI_ENDPOINT, normalized)
            } else {
                storage.remove(PREF_OPENAI_ENDPOINT)
            }
        }
        return getStatus()
    }

    @Synchronized
    fun clearApiKey(keyName: String): AiCredentialStatus {
        require(isValidKeyName(keyName)) { "Unsupported AI key name: $keyName" }
        storage.remove(prefKeyFor(keyName))
        if (keyName == KEY_OPENAI) {
            storage.remove(PREF_OPENAI_ENDPOINT)
        }
        return getStatus()
    }

    @Synchronized
    fun readApiKey(keyName: String): String? {
        if (!isValidKeyName(keyName)) return null
        val prefKey = prefKeyFor(keyName)
        val encoded = storage.getString(prefKey) ?: return null
        val decoded = cipher.decrypt(encoded)?.trim().orEmpty()
        if (decoded.isEmpty()) {
            // Self-heal corrupted or undecryptable ciphertext so subsequent getStatus() accurately reports unconfigured.
            storage.remove(prefKey)
            if (keyName == KEY_OPENAI) {
                storage.remove(PREF_OPENAI_ENDPOINT)
            }
            return null
        }
        return decoded
    }

    @Synchronized
    fun readOpenAiBoundEndpoint(): String? = storage.getString(PREF_OPENAI_ENDPOINT)?.trim()?.ifEmpty { null }

    @Synchronized
    fun getStatus(): AiCredentialStatus {
        val geminiOk = hasValidCiphertextPayload(storage.getString(PREF_GEMINI_ENC))
        val openaiOk = hasValidCiphertextPayload(storage.getString(PREF_OPENAI_ENC))
        return AiCredentialStatus(
            geminiConfigured = geminiOk,
            openaiConfigured = openaiOk,
            openaiEndpoint = if (openaiOk) readOpenAiBoundEndpoint() else null,
        )
    }
}

/** Utility AES-GCM cipher using a supplied in-memory key (used in JVM unit tests). */
class InMemoryAesGcmCipher(
    private val secretKey: SecretKey,
    private val random: SecureRandom = SecureRandom(),
) : SecretCipher {
    companion object {
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val IV_LENGTH_BYTES = 12
        private const val TAG_LENGTH_BITS = 128
    }

    override fun encrypt(plaintext: String): String {
        val iv = ByteArray(IV_LENGTH_BYTES).also { random.nextBytes(it) }
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey, GCMParameterSpec(TAG_LENGTH_BITS, iv))
        val encrypted = cipher.doFinal(plaintext.toByteArray(StandardCharsets.UTF_8))
        val combined = ByteArray(iv.size + encrypted.size)
        System.arraycopy(iv, 0, combined, 0, iv.size)
        System.arraycopy(encrypted, 0, combined, iv.size, encrypted.size)
        return Base64Compat.encodeToString(combined)
    }

    override fun decrypt(ciphertext: String): String? {
        return try {
            val combined = Base64Compat.decode(ciphertext)
            if (combined.size <= IV_LENGTH_BYTES) return null
            val iv = combined.copyOfRange(0, IV_LENGTH_BYTES)
            val payload = combined.copyOfRange(IV_LENGTH_BYTES, combined.size)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, secretKey, GCMParameterSpec(TAG_LENGTH_BITS, iv))
            String(cipher.doFinal(payload), StandardCharsets.UTF_8)
        } catch (err: Exception) {
            Log.w(
                KEYSTORE_LOG_TAG,
                "[InMemoryAesGcmCipher] Failed to decrypt ciphertext (${err.javaClass.simpleName})",
            )
            null
        }
    }
}
