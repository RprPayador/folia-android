package top.izuna.foliamajor.android.ai

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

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

class AndroidKeystoreAesGcmCipher(
    private val keyAlias: String = DEFAULT_KEY_ALIAS,
) : SecretCipher {

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val DEFAULT_KEY_ALIAS = "folia_android_ai_secret_v1"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val IV_LENGTH_BYTES = 12
        private const val TAG_LENGTH_BITS = 128
    }

    private fun getOrCreateKey(): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = keyStore.getKey(keyAlias, null) as? SecretKey
        if (existing != null) return existing

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            keyAlias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    override fun encrypt(plaintext: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val iv = cipher.iv
        val encrypted = cipher.doFinal(plaintext.toByteArray(StandardCharsets.UTF_8))
        val combined = ByteArray(iv.size + encrypted.size)
        System.arraycopy(iv, 0, combined, 0, iv.size)
        System.arraycopy(encrypted, 0, combined, iv.size, encrypted.size)
        return Base64.getEncoder().encodeToString(combined)
    }

    override fun decrypt(ciphertext: String): String? {
        return try {
            val combined = Base64.getDecoder().decode(ciphertext)
            if (combined.size <= IV_LENGTH_BYTES) return null
            val iv = combined.copyOfRange(0, IV_LENGTH_BYTES)
            val payload = combined.copyOfRange(IV_LENGTH_BYTES, combined.size)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(TAG_LENGTH_BITS, iv))
            String(cipher.doFinal(payload), StandardCharsets.UTF_8)
        } catch (_: Exception) {
            null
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

        fun create(context: Context): AndroidKeystoreSecretStore {
            val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            return AndroidKeystoreSecretStore(
                storage = SharedPrefsKeyValueStorage(prefs),
                cipher = AndroidKeystoreAesGcmCipher(),
            )
        }

        fun isValidKeyName(keyName: String): Boolean = keyName == KEY_GEMINI || keyName == KEY_OPENAI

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
            } catch (_: Exception) {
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
        val encoded = storage.getString(prefKeyFor(keyName)) ?: return null
        val decoded = cipher.decrypt(encoded)?.trim().orEmpty()
        return decoded.ifEmpty { null }
    }

    @Synchronized
    fun readOpenAiBoundEndpoint(): String? = storage.getString(PREF_OPENAI_ENDPOINT)?.trim()?.ifEmpty { null }

    @Synchronized
    fun getStatus(): AiCredentialStatus {
        val geminiOk = readApiKey(KEY_GEMINI) != null
        val openaiOk = readApiKey(KEY_OPENAI) != null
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
        return Base64.getEncoder().encodeToString(combined)
    }

    override fun decrypt(ciphertext: String): String? {
        return try {
            val combined = Base64.getDecoder().decode(ciphertext)
            if (combined.size <= IV_LENGTH_BYTES) return null
            val iv = combined.copyOfRange(0, IV_LENGTH_BYTES)
            val payload = combined.copyOfRange(IV_LENGTH_BYTES, combined.size)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, secretKey, GCMParameterSpec(TAG_LENGTH_BITS, iv))
            String(cipher.doFinal(payload), StandardCharsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }
}
