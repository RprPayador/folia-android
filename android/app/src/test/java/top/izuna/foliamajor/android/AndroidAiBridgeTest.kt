package top.izuna.foliamajor.android

import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.ai.AiProxyRequest
import top.izuna.foliamajor.android.ai.AndroidAiHttpProxy
import top.izuna.foliamajor.android.ai.AndroidKeystoreSecretStore
import top.izuna.foliamajor.android.ai.InMemoryAesGcmCipher
import top.izuna.foliamajor.android.ai.KeyValueStorage
import javax.crypto.KeyGenerator

class AndroidAiBridgeTest {

    private class MapStorage : KeyValueStorage {
        val backing = LinkedHashMap<String, String>()
        override fun getString(key: String): String? = backing[key]
        override fun putString(key: String, value: String) {
            backing[key] = value
        }
        override fun remove(key: String) {
            backing.remove(key)
        }
    }

    private fun createSecretStore(): Pair<AndroidKeystoreSecretStore, MapStorage> {
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        val storage = MapStorage()
        val store = AndroidKeystoreSecretStore(storage, InMemoryAesGcmCipher(keyGen.generateKey()))
        return store to storage
    }

    @Test
    fun secretStoreEncryptsAtRestBindsEndpointAndClearsCleanly() {
        val (store, raw) = createSecretStore()

        assertFalse(store.getStatus().geminiConfigured)
        assertFalse(store.getStatus().openaiConfigured)

        val savedStatus = store.saveApiKey(
            AndroidKeystoreSecretStore.KEY_OPENAI,
            "sk-unit-secret-value-998877",
            "https://api.deepseek.com/v1/chat/completions",
        )
        assertTrue(savedStatus.openaiConfigured)
        assertEquals("https://api.deepseek.com", savedStatus.openaiEndpoint)

        // Plaintext secret must never appear in backing SharedPreferences storage.
        for ((_, v) in raw.backing) {
            assertFalse("Plaintext API key leaked into storage", v.contains("sk-unit-secret-value-998877"))
        }
        assertEquals("sk-unit-secret-value-998877", store.readApiKey(AndroidKeystoreSecretStore.KEY_OPENAI))

        val cleared = store.clearApiKey(AndroidKeystoreSecretStore.KEY_OPENAI)
        assertFalse(cleared.openaiConfigured)
        assertNull(cleared.openaiEndpoint)
        assertNull(store.readApiKey(AndroidKeystoreSecretStore.KEY_OPENAI))
    }

    @Test
    fun httpProxyInjectsHeadersEnforcesEndpointBindingAndRedactsSecrets() {
        val (store, _) = createSecretStore()
        store.saveApiKey(
            AndroidKeystoreSecretStore.KEY_OPENAI,
            "sk-secret-alpha-12345",
            "https://api.openai.com/v1",
        )
        store.saveApiKey(
            AndroidKeystoreSecretStore.KEY_GEMINI,
            "AIza-secret-gemini-67890",
        )

        val seenAuthHeaders = ArrayList<String>()
        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val header = req.header("Authorization")
                    ?: req.header("x-goog-api-key")
                    ?: req.header("x-api-key")
                    ?: ""
                seenAuthHeaders.add(header)
                val body = if (req.url.host == "api.openai.com") {
                    """{"error":{"message":"Rejected key sk-secret-alpha-12345"}}"""
                } else {
                    """{"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}"""
                }
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(if (req.url.host == "api.openai.com") 401 else 200)
                    .message("OK")
                    .body(body.toResponseBody("application/json".toMediaType()))
                    .build()
            })
            .build()

        val proxy = AndroidAiHttpProxy(store, client)

        // 1. OpenAI call to bound endpoint injects Bearer header and redacts any echoed key from error body.
        val openaiRes = proxy.execute(
            AiProxyRequest(
                method = "POST",
                url = "https://api.openai.com/v1/chat/completions",
                body = """{"model":"gpt-4o-mini","messages":[]}""",
                authSlot = AndroidKeystoreSecretStore.KEY_OPENAI,
                authScheme = "bearer",
                endpointUrl = "https://api.openai.com/v1",
            ),
        )
        assertEquals(401, openaiRes.status)
        assertEquals("Bearer sk-secret-alpha-12345", seenAuthHeaders[0])
        assertFalse(openaiRes.bodyText.contains("sk-secret-alpha-12345"))
        assertTrue(openaiRes.bodyText.contains("[REDACTED]"))

        // 2. Mismatched host must be rejected before hitting the network.
        val mismatchRes = proxy.execute(
            AiProxyRequest(
                method = "POST",
                url = "https://evil.example.com/v1/chat/completions",
                body = "{}",
                authSlot = AndroidKeystoreSecretStore.KEY_OPENAI,
                authScheme = "bearer",
                endpointUrl = "https://evil.example.com/v1",
            ),
        )
        assertFalse(mismatchRes.ok)
        assertEquals("endpoint-mismatch", mismatchRes.errorCode)
        assertEquals(1, seenAuthHeaders.size)

        // 3. Gemini call injects x-goog-api-key header natively.
        val geminiRes = proxy.execute(
            AiProxyRequest(
                method = "POST",
                url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
                body = "{}",
                authSlot = AndroidKeystoreSecretStore.KEY_GEMINI,
                authScheme = "x-goog-api-key",
            ),
        )
        assertTrue(geminiRes.ok)
        assertEquals("AIza-secret-gemini-67890", seenAuthHeaders[1])

        // 4. URL hygiene rejects non-HTTPS remote URLs and non-HTTP schemes, while allowing localhost HTTP.
        assertFalse(AndroidAiHttpProxy.isAllowedAiUrl("http://api.openai.com/v1"))
        assertFalse(AndroidAiHttpProxy.isAllowedAiUrl("file:///etc/passwd"))
        assertTrue(AndroidAiHttpProxy.isAllowedAiUrl("http://127.0.0.1:11434/v1/chat/completions"))
        assertTrue(AndroidAiHttpProxy.isAllowedAiUrl("http://192.168.1.5:8080/v1/chat/completions"))
        assertNotEquals(
            AndroidKeystoreSecretStore.normalizeEndpoint("https://api.openai.com/v1"),
            AndroidKeystoreSecretStore.normalizeEndpoint("https://api.deepseek.com/v1"),
        )
    }
}
