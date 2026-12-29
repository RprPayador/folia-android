package top.izuna.foliamajor.android

// AndroidSourceSecretStore 的纯 JVM 边界单测：覆盖 normalizeCookieHeader 清洗防注入与 readOAuthMetadata 损坏自愈及缓存行为。
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.ai.KeyValueStorage
import top.izuna.foliamajor.android.ai.SecretCipher
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

class AndroidSourceSecretStoreTest {

    private class RecordingMapStorage : KeyValueStorage {
        val values = ConcurrentHashMap<String, String>()
        val removedKeys = mutableListOf<String>()

        override fun getString(key: String): String? = values[key]

        override fun putString(key: String, value: String) {
            values[key] = value
        }

        override fun remove(key: String) {
            removedKeys.add(key)
            values.remove(key)
        }
    }

    private class CountingPrefixCipher : SecretCipher {
        val decryptCount = AtomicInteger(0)
        var decryptOverride: ((String) -> String?)? = null

        override fun encrypt(plaintext: String): String = "enc:$plaintext"

        override fun decrypt(ciphertext: String): String? {
            decryptCount.incrementAndGet()
            decryptOverride?.let { return it(ciphertext) }
            return if (ciphertext.startsWith("enc:")) ciphertext.removePrefix("enc:") else null
        }
    }

    @Test
    fun normalizeCookieHeaderStripsCrLfPrefixesAndTrimsWhitespace() {
        assertEquals(
            "session=placeholder-1;  X-Injected: evil",
            AndroidSourceSecretStore.normalizeCookieHeader("session=placeholder-1;\r\nX-Injected: evil"),
        )
        assertEquals(
            "a=1 b=2 c=3",
            AndroidSourceSecretStore.normalizeCookieHeader("a=1\rb=2\nc=3"),
        )
        assertEquals(
            "oauth_token=placeholder-cookie",
            AndroidSourceSecretStore.normalizeCookieHeader("  Cookie:  oauth_token=placeholder-cookie  "),
        )
        assertEquals(
            "oauth_token=lower-placeholder",
            AndroidSourceSecretStore.normalizeCookieHeader("\tcookie: oauth_token=lower-placeholder \r\n"),
        )
        assertEquals("", AndroidSourceSecretStore.normalizeCookieHeader("   \r\n\t  "))
        assertEquals("", AndroidSourceSecretStore.normalizeCookieHeader("Cookie:   "))
    }

    @Test
    fun readOAuthMetadataReturnsNullForInvalidSourceIdWithoutTouchingStorage() {
        val storage = RecordingMapStorage()
        val cipher = CountingPrefixCipher()
        val store = AndroidSourceSecretStore(storage, cipher)

        assertNull(store.readOAuthMetadata(""))
        assertNull(store.readOAuthMetadata("   "))
        assertNull(store.readOAuthMetadata("INVALID_UPPER"))
        assertNull(store.readOAuthMetadata("bad source"))
        assertEquals(0, cipher.decryptCount.get())
        assertTrue(storage.removedKeys.isEmpty())
    }

    @Test
    fun readOAuthMetadataSelfHealsEmptyDecryptedPayloadAndCachesNull() {
        val storage = RecordingMapStorage()
        val cipher = CountingPrefixCipher().apply {
            decryptOverride = { "   \t  " }
        }
        storage.putString("enc_source_oauth_meta_soundcloud", "enc:blank")
        val store = AndroidSourceSecretStore(storage, cipher)

        assertNull(store.readOAuthMetadata("soundcloud"))
        assertEquals(1, cipher.decryptCount.get())
        assertFalse(storage.values.containsKey("enc_source_oauth_meta_soundcloud"))
        assertEquals(listOf("enc_source_oauth_meta_soundcloud"), storage.removedKeys)

        // Second read must hit in-memory null cache without decrypting again.
        assertNull(store.readOAuthMetadata("soundcloud"))
        assertEquals(1, cipher.decryptCount.get())
    }

    @Test
    fun readOAuthMetadataSelfHealsCorruptJsonAndCachesNull() {
        val storage = RecordingMapStorage()
        val cipher = CountingPrefixCipher()
        storage.putString("enc_source_oauth_meta_soundcloud", "enc:{corrupt-json")
        val store = AndroidSourceSecretStore(storage, cipher)

        assertNull(store.readOAuthMetadata("soundcloud"))
        assertEquals(1, cipher.decryptCount.get())
        assertFalse(storage.values.containsKey("enc_source_oauth_meta_soundcloud"))
        assertEquals(listOf("enc_source_oauth_meta_soundcloud"), storage.removedKeys)

        assertNull(store.readOAuthMetadata("soundcloud"))
        assertEquals(1, cipher.decryptCount.get())
    }

    @Test
    fun readOAuthMetadataSelfHealsEmptyRefreshTokenAndNonPositiveOrMissingExpiryAndCachesNull() {
        val cases = listOf(
            """{"refreshToken":"   ","expiresAtMs":0}""",
            """{"refreshToken":"","expiresAtMs":-500}""",
            """{}""",
        )
        for ((index, payload) in cases.withIndex()) {
            val sourceId = "src$index"
            val prefKey = "enc_source_oauth_meta_$sourceId"
            val storage = RecordingMapStorage()
            val cipher = CountingPrefixCipher()
            storage.putString(prefKey, "enc:$payload")
            val store = AndroidSourceSecretStore(storage, cipher)

            assertNull("Case $index should self-heal to null", store.readOAuthMetadata(sourceId))
            assertEquals(1, cipher.decryptCount.get())
            assertFalse(storage.values.containsKey(prefKey))
            assertEquals(listOf(prefKey), storage.removedKeys)

            // Cached null prevents repeated decryption.
            assertNull(store.readOAuthMetadata(sourceId))
            assertEquals(1, cipher.decryptCount.get())
        }
    }

    @Test
    fun readOAuthMetadataParsesValidPayloadAndCachesResult() {
        val storage = RecordingMapStorage()
        val cipher = CountingPrefixCipher()
        val store = AndroidSourceSecretStore(storage, cipher)
        store.saveOAuthMetadata("soundcloud", "refresh-placeholder-token", 1_900_000_000_000L)

        // Fresh store instance reads from storage once and caches result.
        val coldStore = AndroidSourceSecretStore(storage, cipher)
        val first = coldStore.readOAuthMetadata("soundcloud")
        assertEquals("refresh-placeholder-token", first?.refreshToken)
        assertEquals(1_900_000_000_000L, first?.expiresAtMs)
        assertEquals(1, cipher.decryptCount.get())

        val second = coldStore.readOAuthMetadata("soundcloud")
        assertEquals(first, second)
        assertEquals(1, cipher.decryptCount.get())
    }
}
