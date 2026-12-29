package top.izuna.foliamajor.android

import android.content.ContextWrapper
import android.content.SharedPreferences
import android.security.keystore.KeyPermanentlyInvalidatedException
import okhttp3.Interceptor
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import okio.Buffer
import okio.BufferedSource
import okio.Source
import okio.Timeout
import okio.buffer
import top.izuna.foliamajor.android.ai.AiProxyRequest
import top.izuna.foliamajor.android.ai.AndroidAiHttpProxy
import top.izuna.foliamajor.android.ai.AndroidKeystoreAesGcmCipher
import top.izuna.foliamajor.android.ai.AndroidKeystoreSecretStore
import top.izuna.foliamajor.android.ai.InMemoryAesGcmCipher
import top.izuna.foliamajor.android.ai.KeyValueStorage
import top.izuna.foliamajor.android.ai.KeystoreKeyBackend
import top.izuna.foliamajor.android.ai.KeystoreStorageException
import top.izuna.foliamajor.android.ai.SecretCipher
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import java.io.File
import java.lang.reflect.Proxy
import java.nio.charset.StandardCharsets
import java.security.InvalidKeyException
import java.security.ProviderException
import java.security.UnrecoverableKeyException
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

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

        // 4. URL hygiene allows HTTPS, LAN HTTP, and public HTTP endpoints while rejecting unsafe schemes,
        // embedded credentials, missing hosts, and malformed URLs.
        assertTrue(AndroidAiHttpProxy.isAllowedAiUrl("https://api.openai.com/v1/chat/completions"))
        assertTrue(AndroidAiHttpProxy.isAllowedAiUrl("http://localhost:11434/v1/chat/completions"))
        assertTrue(AndroidAiHttpProxy.isAllowedAiUrl("http://127.0.0.1:11434/v1/chat/completions"))
        assertTrue(AndroidAiHttpProxy.isAllowedAiUrl("http://10.0.2.2:8080/v1/chat/completions"))
        assertTrue(AndroidAiHttpProxy.isAllowedAiUrl("http://192.168.1.5:8080/v1/chat/completions"))
        assertTrue(AndroidAiHttpProxy.isAllowedAiUrl("http://203.0.113.10:7863/v1/chat/completions"))
        assertTrue(AndroidAiHttpProxy.isAllowedAiUrl("http://198.51.100.25:8080/v1/models"))
        assertTrue(AndroidAiHttpProxy.isAllowedAiUrl("http://ai-proxy.example.com:8080/v1"))
        assertTrue(AndroidAiHttpProxy.isAllowedAiUrl("HTTP://ai-proxy.example.com/v1/chat/completions"))

        assertFalse(AndroidAiHttpProxy.isAllowedAiUrl("file:///etc/passwd"))
        assertFalse(AndroidAiHttpProxy.isAllowedAiUrl("ftp://203.0.113.10/v1/models"))
        assertFalse(AndroidAiHttpProxy.isAllowedAiUrl("javascript:alert(1)"))
        assertFalse(AndroidAiHttpProxy.isAllowedAiUrl("content://top.izuna.foliamajor.android/test"))
        assertFalse(AndroidAiHttpProxy.isAllowedAiUrl("data:text/plain,hello"))
        assertFalse(AndroidAiHttpProxy.isAllowedAiUrl("http://user:pass@203.0.113.10:7863/v1/chat/completions"))
        assertFalse(AndroidAiHttpProxy.isAllowedAiUrl("https://user:pass@ai-proxy.example.com/v1/chat/completions"))
        assertFalse(AndroidAiHttpProxy.isAllowedAiUrl("http://user@203.0.113.10:7863/v1"))
        assertFalse(AndroidAiHttpProxy.isAllowedAiUrl("http://@203.0.113.10:7863/v1"))
        assertFalse(AndroidAiHttpProxy.isAllowedAiUrl("http:///v1/chat/completions"))
        assertFalse(AndroidAiHttpProxy.isAllowedAiUrl("http://:7863/v1"))
        assertFalse(AndroidAiHttpProxy.isAllowedAiUrl("https://"))
        assertFalse(AndroidAiHttpProxy.isAllowedAiUrl(""))
        assertFalse(AndroidAiHttpProxy.isAllowedAiUrl("   "))
        assertFalse(AndroidAiHttpProxy.isAllowedAiUrl("not-a-url"))
        assertFalse(AndroidAiHttpProxy.isAllowedAiUrl("http://203.0.113.10:99999/v1"))
        assertNotEquals(
            AndroidKeystoreSecretStore.normalizeEndpoint("https://api.openai.com/v1"),
            AndroidKeystoreSecretStore.normalizeEndpoint("https://api.deepseek.com/v1"),
        )
    }

    @Test
    fun httpProxyAllowsPublicHttpEndpointsWithPortsAndEnforcesStrictValidation() {
        val (store, _) = createSecretStore()
        val savedStatus = store.saveApiKey(
            AndroidKeystoreSecretStore.KEY_OPENAI,
            "sk-public-http-unit-key-12345",
            "http://203.0.113.10:7863/v1",
        )
        assertEquals("http://203.0.113.10:7863", savedStatus.openaiEndpoint)

        val capturedRequests = ArrayList<Triple<String, String, String>>()
        val capturedBodies = ArrayList<String>()
        val client = OkHttpClient.Builder()
            .followRedirects(false)
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val bodyText = req.body?.let { body ->
                    val buffer = Buffer()
                    body.writeTo(buffer)
                    buffer.readUtf8()
                }.orEmpty()
                capturedRequests.add(Triple(req.method, req.url.toString(), req.header("Authorization").orEmpty()))
                capturedBodies.add(bodyText)
                val responseBody = if (req.url.encodedPath.endsWith("/models")) {
                    """{"data":[{"id":"gpt-proxy-mini"}]}"""
                } else {
                    """{"choices":[{"message":{"content":"ok"}}]}"""
                }
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body(responseBody.toResponseBody("application/json".toMediaType()))
                    .build()
            })
            .build()

        val proxy = AndroidAiHttpProxy(store, client)

        // 1. Public IPv4 HTTP chat completions with custom port forwards Authorization & JSON body.
        val chatBody = """{"model":"gpt-proxy-mini","messages":[{"role":"user","content":"hello"}]}"""
        val chatRes = proxy.execute(
            AiProxyRequest(
                method = "POST",
                url = "http://203.0.113.10:7863/v1/chat/completions",
                headers = mapOf("Authorization" to "Bearer spoofed-token"),
                body = chatBody,
                authSlot = AndroidKeystoreSecretStore.KEY_OPENAI,
                authScheme = "bearer",
                endpointUrl = "http://203.0.113.10:7863/v1",
            ),
        )
        assertTrue(chatRes.ok)
        assertEquals(200, chatRes.status)
        assertEquals(
            Triple("POST", "http://203.0.113.10:7863/v1/chat/completions", "Bearer sk-public-http-unit-key-12345"),
            capturedRequests[0],
        )
        assertEquals(chatBody, capturedBodies[0])

        // 2. Public IPv4 HTTP models fetch with draft key and custom port succeeds.
        val modelsRes = proxy.execute(
            AiProxyRequest(
                method = "GET",
                url = "http://198.51.100.25:8080/v1/models",
                authSlot = AndroidKeystoreSecretStore.KEY_OPENAI,
                authScheme = "bearer",
                endpointUrl = "http://198.51.100.25:8080/v1",
                draftApiKey = "sk-draft-models-key-67890",
            ),
        )
        assertTrue(modelsRes.ok)
        assertEquals(
            Triple("GET", "http://198.51.100.25:8080/v1/models", "Bearer sk-draft-models-key-67890"),
            capturedRequests[1],
        )

        // 3. Port or scheme mismatch still triggers endpoint-mismatch before hitting the network.
        val wrongPortRes = proxy.execute(
            AiProxyRequest(
                method = "POST",
                url = "http://203.0.113.10:8080/v1/chat/completions",
                body = "{}",
                authSlot = AndroidKeystoreSecretStore.KEY_OPENAI,
                authScheme = "bearer",
                endpointUrl = "http://203.0.113.10:8080/v1",
            ),
        )
        assertFalse(wrongPortRes.ok)
        assertEquals("endpoint-mismatch", wrongPortRes.errorCode)

        // 4. Disallowed schemes and embedded credentials return invalid-url without hitting the network.
        val blockedUrls = listOf(
            "file:///etc/passwd",
            "ftp://203.0.113.10:7863/v1/models",
            "javascript:alert(1)",
            "http://user:pass@203.0.113.10:7863/v1/chat/completions",
            "http:///v1/chat/completions",
        )
        for (badUrl in blockedUrls) {
            val res = proxy.execute(
                AiProxyRequest(
                    method = "POST",
                    url = badUrl,
                    body = "{}",
                    authSlot = AndroidKeystoreSecretStore.KEY_OPENAI,
                    authScheme = "bearer",
                    draftApiKey = "sk-should-not-send",
                ),
            )
            assertFalse("Expected $badUrl to be rejected", res.ok)
            assertEquals("invalid-url", res.errorCode)
            assertTrue(res.errorMessage.orEmpty().contains("HTTP"))
        }
        assertEquals(2, capturedRequests.size)
    }

    @Test
    fun httpProxyRejectsSpoofedEndpointUrlLegacyUnboundKeyAndDisallowedGeminiTargets() {
        val (store, raw) = createSecretStore()
        store.saveApiKey(
            AndroidKeystoreSecretStore.KEY_OPENAI,
            "sk-bound-secret-999",
            "https://api.openai.com/v1",
        )
        store.saveApiKey(
            AndroidKeystoreSecretStore.KEY_GEMINI,
            "AIza-gemini-secret-888",
        )

        var networkHits = 0
        val client = OkHttpClient.Builder()
            .followRedirects(false)
            .addInterceptor(Interceptor { chain ->
                networkHits += 1
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body("""{"ok":true}""".toResponseBody("application/json".toMediaType()))
                    .build()
            })
            .build()

        val proxy = AndroidAiHttpProxy(store, client)

        // (a) OPENAI_API_KEY where endpointUrl matches bound endpoint, but actual url targets another host or port.
        val spoofedHostRes = proxy.execute(
            AiProxyRequest(
                method = "POST",
                url = "https://attacker.example.com/v1/chat/completions",
                body = "{}",
                authSlot = AndroidKeystoreSecretStore.KEY_OPENAI,
                authScheme = "bearer",
                endpointUrl = "https://api.openai.com/v1",
            ),
        )
        assertFalse(spoofedHostRes.ok)
        assertEquals("endpoint-mismatch", spoofedHostRes.errorCode)

        val spoofedPortRes = proxy.execute(
            AiProxyRequest(
                method = "POST",
                url = "https://api.openai.com:8443/v1/chat/completions",
                body = "{}",
                authSlot = AndroidKeystoreSecretStore.KEY_OPENAI,
                authScheme = "bearer",
                endpointUrl = "https://api.openai.com/v1",
            ),
        )
        assertFalse(spoofedPortRes.ok)
        assertEquals("endpoint-mismatch", spoofedPortRes.errorCode)

        // (b) OPENAI_API_KEY with malformed/missing endpointUrl cannot bypass url binding, and legacy unbound key fails closed.
        val malformedEndpointHintRes = proxy.execute(
            AiProxyRequest(
                method = "POST",
                url = "https://attacker.example.com/v1/chat/completions",
                body = "{}",
                authSlot = AndroidKeystoreSecretStore.KEY_OPENAI,
                authScheme = "bearer",
                endpointUrl = "not-a-valid-url",
            ),
        )
        assertFalse(malformedEndpointHintRes.ok)
        assertEquals("endpoint-mismatch", malformedEndpointHintRes.errorCode)

        val missingEndpointHintRes = proxy.execute(
            AiProxyRequest(
                method = "POST",
                url = "https://attacker.example.com/v1/chat/completions",
                body = "{}",
                authSlot = AndroidKeystoreSecretStore.KEY_OPENAI,
                authScheme = "bearer",
                endpointUrl = null,
            ),
        )
        assertFalse(missingEndpointHintRes.ok)
        assertEquals("endpoint-mismatch", missingEndpointHintRes.errorCode)

        // (c) GEMINI_API_KEY targeting non-Google host, non-443 port, or cleartext http:// is rejected.
        val geminiBadTargets = listOf(
            "https://attacker.example.com/v1beta/models/gemini-2.5-flash:generateContent",
            "https://generativelanguage.googleapis.com:8443/v1beta/models/gemini-2.5-flash:generateContent",
            "http://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
        )
        for (badGeminiUrl in geminiBadTargets) {
            val res = proxy.execute(
                AiProxyRequest(
                    method = "POST",
                    url = badGeminiUrl,
                    body = "{}",
                    authSlot = AndroidKeystoreSecretStore.KEY_GEMINI,
                    authScheme = "x-goog-api-key",
                ),
            )
            assertFalse("Expected $badGeminiUrl to be rejected", res.ok)
            assertEquals("endpoint-mismatch", res.errorCode)
        }

        // Legacy saved OPENAI_API_KEY without a stored bound endpoint must fail closed.
        raw.backing.keys.filter { it.contains("endpoint", ignoreCase = true) }.forEach { raw.remove(it) }
        val legacyUnboundRes = proxy.execute(
            AiProxyRequest(
                method = "POST",
                url = "https://api.openai.com/v1/chat/completions",
                body = "{}",
                authSlot = AndroidKeystoreSecretStore.KEY_OPENAI,
                authScheme = "bearer",
                endpointUrl = "https://api.openai.com/v1",
            ),
        )
        assertFalse(legacyUnboundRes.ok)
        assertEquals("endpoint-mismatch", legacyUnboundRes.errorCode)
        assertEquals(0, networkHits)
    }

    @Test
    fun networkSecurityConfigPermitsCleartextWhileKeepingSystemTrustAnchors() {
        val cwd = File(System.getProperty("user.dir") ?: ".")
        val candidates = listOf(
            File(cwd, "src/main/res/xml/network_security_config.xml"),
            File(cwd, "app/src/main/res/xml/network_security_config.xml"),
            File(cwd, "android/app/src/main/res/xml/network_security_config.xml"),
        )
        val configFile = candidates.firstOrNull { it.isFile }
            ?: error("Could not locate network_security_config.xml from ${cwd.absolutePath}")
        val xml = configFile.readText(StandardCharsets.UTF_8)
        assertTrue(xml.contains("""cleartextTrafficPermitted="true""""))
        assertTrue(xml.contains("""<certificates src="system" />"""))
    }

    private class FakeKeystoreBackend(
        private val failGetKeyOnce: (() -> Exception)? = null,
        private val failEncryptOnce: (() -> Exception)? = null,
        private val failEncryptAlways: (() -> Exception)? = null,
        private val failDecryptOnce: (() -> Exception)? = null,
        private val onGenerateKey: (() -> Unit)? = null,
    ) : KeystoreKeyBackend {
        private val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        private val keys = HashMap<String, SecretKey>()
        val generateCount = AtomicInteger(0)
        val deleteCount = AtomicInteger(0)
        private val getFailTriggered = AtomicInteger(0)
        private val encryptFailTriggered = AtomicInteger(0)
        private val decryptFailTriggered = AtomicInteger(0)

        fun seedKey(alias: String): SecretKey = keyGen.generateKey().also { keys[alias] = it }

        fun hasKey(alias: String): Boolean = keys.containsKey(alias)

        override fun getKey(alias: String): SecretKey? {
            if (failGetKeyOnce != null && getFailTriggered.getAndIncrement() == 0) {
                throw failGetKeyOnce.invoke()
            }
            return keys[alias]
        }

        override fun generateKey(alias: String): SecretKey {
            onGenerateKey?.invoke()
            generateCount.incrementAndGet()
            return keyGen.generateKey().also { keys[alias] = it }
        }

        override fun deleteKey(alias: String) {
            deleteCount.incrementAndGet()
            keys.remove(alias)
        }

        override fun encrypt(plaintextBytes: ByteArray, key: SecretKey): String {
            failEncryptAlways?.let { throw it.invoke() }
            if (failEncryptOnce != null && encryptFailTriggered.getAndIncrement() == 0) {
                throw failEncryptOnce.invoke()
            }
            return super.encrypt(plaintextBytes, key)
        }

        override fun decrypt(iv: ByteArray, payload: ByteArray, key: SecretKey): String {
            if (failDecryptOnce != null && decryptFailTriggered.getAndIncrement() == 0) {
                throw failDecryptOnce.invoke()
            }
            return super.decrypt(iv, payload, key)
        }
    }

    @Test
    fun keystoreCipherSelfHealsOnInvalidationExceptionsAndThrowsClassifiedErrorOnPersistentFailure() {
        val getKeyErrors: List<() -> Exception> = listOf(
            { UnrecoverableKeyException("Keystore key unrecoverable") },
            { ProviderException("OEM TEE keymaster error") },
        )
        for ((index, errorFactory) in getKeyErrors.withIndex()) {
            val alias = "test_recover_get_$index"
            val backend = FakeKeystoreBackend(failGetKeyOnce = errorFactory)
            backend.seedKey(alias)
            val cipher = AndroidKeystoreAesGcmCipher(alias, backend)

            val encrypted = cipher.encrypt("sk-recover-secret-$index")
            assertEquals("sk-recover-secret-$index", cipher.decrypt(encrypted))
            assertEquals("Expected invalidated alias deletion", 1, backend.deleteCount.get())
            assertEquals("Expected single key regeneration", 1, backend.generateCount.get())
        }

        val encryptErrors: List<() -> Exception> = listOf(
            { KeyPermanentlyInvalidatedException() },
            { InvalidKeyException("Key invalidated") },
            { ProviderException("Keystore cipher init failed") },
        )
        for ((index, errorFactory) in encryptErrors.withIndex()) {
            val alias = "test_recover_enc_$index"
            val backend = FakeKeystoreBackend(failEncryptOnce = errorFactory)
            backend.seedKey(alias)
            val cipher = AndroidKeystoreAesGcmCipher(alias, backend)

            val encrypted = cipher.encrypt("sk-enc-recover-$index")
            assertEquals("sk-enc-recover-$index", cipher.decrypt(encrypted))
            assertEquals("Expected invalidated alias deletion", 1, backend.deleteCount.get())
            assertEquals("Expected single key regeneration", 1, backend.generateCount.get())
        }

        // Persistent hardware Keystore failure retries at most once and throws KeystoreStorageException without plaintext.
        val persistentAlias = "test_persistent_failure"
        val persistentBackend = FakeKeystoreBackend(failEncryptAlways = { ProviderException("Hardware TEE dead") })
        persistentBackend.seedKey(persistentAlias)
        val persistentCipher = AndroidKeystoreAesGcmCipher(persistentAlias, persistentBackend)
        try {
            persistentCipher.encrypt("sk-super-secret-plaintext-never-leak")
            fail("Expected KeystoreStorageException on persistent Keystore failure")
        } catch (err: KeystoreStorageException) {
            assertFalse(
                "Exception message must never leak plaintext",
                err.message.orEmpty().contains("sk-super-secret-plaintext-never-leak"),
            )
            assertEquals("Retry must delete old alias at most once", 1, persistentBackend.deleteCount.get())
            assertEquals("Retry must regenerate key at most once", 1, persistentBackend.generateCount.get())
        }

        // Decrypt encountering key invalidation deletes the broken alias and returns null.
        val decryptAlias = "test_decrypt_invalidation"
        val decryptBackend = FakeKeystoreBackend(failDecryptOnce = { KeyPermanentlyInvalidatedException() })
        decryptBackend.seedKey(decryptAlias)
        val decryptCipher = AndroidKeystoreAesGcmCipher(decryptAlias, decryptBackend)
        val validCiphertext = decryptCipher.encrypt("sk-will-be-invalidated")
        assertNull(decryptCipher.decrypt(validCiphertext))
        assertEquals(1, decryptBackend.deleteCount.get())
        assertFalse("Invalidated key alias must be removed from Keystore", decryptBackend.hasKey(decryptAlias))
    }

    @Test
    fun concurrentFirstGetOrCreateKeyGeneratesOnceAndStoreFactoriesReturnProcessSingletons() {
        val alias = "test_concurrent_alias_${System.nanoTime()}"
        val generateEntered = CountDownLatch(1)
        val releaseGenerate = CountDownLatch(1)
        val backend = FakeKeystoreBackend(
            onGenerateKey = {
                generateEntered.countDown()
                assertTrue(
                    "Key generation release latch timed out",
                    releaseGenerate.await(5, TimeUnit.SECONDS),
                )
            },
        )
        val cipherA = AndroidKeystoreAesGcmCipher(alias, backend)
        val cipherB = AndroidKeystoreAesGcmCipher(alias, backend)

        val workers = 8
        val startBarrier = CyclicBarrier(workers)
        val executor = Executors.newFixedThreadPool(workers)
        try {
            val futures = (0 until workers).map { idx ->
                executor.submit<SecretKey> {
                    startBarrier.await(5, TimeUnit.SECONDS)
                    if (idx % 2 == 0) cipherA.getOrCreateKey() else cipherB.getOrCreateKey()
                }
            }
            assertTrue("Expected initial key generation to start", generateEntered.await(5, TimeUnit.SECONDS))
            releaseGenerate.countDown()
            val keys = futures.map { it.get(5, TimeUnit.SECONDS) }
            assertEquals("Concurrent first access across instances must generate key only once", 1, backend.generateCount.get())
            assertTrue(keys.all { it === keys.first() })
        } finally {
            releaseGenerate.countDown()
            executor.shutdownNow()
        }

        val fakePrefs = Proxy.newProxyInstance(
            SharedPreferences::class.java.classLoader,
            arrayOf(SharedPreferences::class.java),
        ) { _, method, _ ->
            when (method.returnType) {
                Boolean::class.javaPrimitiveType -> false
                Int::class.javaPrimitiveType -> 0
                Long::class.javaPrimitiveType -> 0L
                Float::class.javaPrimitiveType -> 0f
                else -> null
            }
        } as SharedPreferences

        val fakeAppContext = object : ContextWrapper(null) {
            override fun getApplicationContext() = this
            override fun getSharedPreferences(name: String?, mode: Int): SharedPreferences = fakePrefs
        }

        AndroidKeystoreSecretStore.resetSharedInstanceForTest()
        AndroidSourceSecretStore.resetSharedInstanceForTest()
        try {
            val aiStore1 = AndroidKeystoreSecretStore.create(fakeAppContext)
            val aiStore2 = AndroidKeystoreSecretStore.create(fakeAppContext)
            assertSame(aiStore1, aiStore2)

            val sourceStore1 = AndroidSourceSecretStore.create(fakeAppContext)
            val sourceStore2 = AndroidSourceSecretStore.create(fakeAppContext)
            assertSame(sourceStore1, sourceStore2)
        } finally {
            AndroidKeystoreSecretStore.resetSharedInstanceForTest()
            AndroidSourceSecretStore.resetSharedInstanceForTest()
        }
    }

    @Test
    fun readApiKeyRemovesCorruptedCiphertextAndOpenAiEndpointWhenDecryptReturnsNull() {
        val storage = MapStorage()
        val alwaysNullCipher = object : SecretCipher {
            override fun encrypt(plaintext: String): String = "corrupt-ciphertext"
            override fun decrypt(ciphertext: String): String? = null
        }
        val store = AndroidKeystoreSecretStore(storage, alwaysNullCipher)

        storage.putString("enc_openai_api_key", "corrupt-openai-blob")
        storage.putString("openai_api_key_endpoint", "https://api.openai.com")
        storage.putString("enc_gemini_api_key", "corrupt-gemini-blob")

        assertNull(store.readApiKey(AndroidKeystoreSecretStore.KEY_OPENAI))
        assertNull("Corrupted OpenAI ciphertext must be removed", storage.getString("enc_openai_api_key"))
        assertNull("Bound OpenAI endpoint must be removed with corrupted key", storage.getString("openai_api_key_endpoint"))

        assertNull(store.readApiKey(AndroidKeystoreSecretStore.KEY_GEMINI))
        assertNull("Corrupted Gemini ciphertext must be removed", storage.getString("enc_gemini_api_key"))
        assertNotNull(store.getStatus())
    }

    @Test
    fun secretStoreGetStatusUsesZeroDecryptCallsAndSelfHealsCorruptedCiphertext() {
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        val delegate = InMemoryAesGcmCipher(keyGen.generateKey())
        val encryptCalls = AtomicInteger(0)
        val decryptCalls = AtomicInteger(0)
        val countingCipher = object : SecretCipher {
            override fun encrypt(plaintext: String): String {
                encryptCalls.incrementAndGet()
                return delegate.encrypt(plaintext)
            }
            override fun decrypt(payload: String): String? {
                decryptCalls.incrementAndGet()
                return delegate.decrypt(payload)
            }
        }
        val storage = MapStorage()
        val store = AndroidKeystoreSecretStore(storage, countingCipher)

        // Empty store -> 0 decrypt calls.
        assertFalse(store.getStatus().openaiConfigured)
        assertFalse(store.getStatus().geminiConfigured)
        assertEquals(0, decryptCalls.get())

        // saveApiKey -> 1 encrypt, 0 decrypt.
        val saved = store.saveApiKey(
            AndroidKeystoreSecretStore.KEY_OPENAI,
            "sk-zero-decrypt-test-12345",
            "https://api.openai.com/v1",
        )
        assertTrue(saved.openaiConfigured)
        assertEquals(1, encryptCalls.get())
        assertEquals(0, decryptCalls.get())

        // Repeated getStatus() -> still 0 decrypt calls.
        assertTrue(store.getStatus().openaiConfigured)
        assertEquals(0, decryptCalls.get())

        // readApiKey() decrypts once and returns plaintext.
        assertEquals("sk-zero-decrypt-test-12345", store.readApiKey(AndroidKeystoreSecretStore.KEY_OPENAI))
        assertEquals(1, decryptCalls.get())

        // Corrupt stored ciphertext with valid-length Base64 (> 12 bytes) that fails AES-GCM auth tag.
        val corruptedPayload = Base64.getEncoder().encodeToString(ByteArray(32) { 0x42 })
        val secretKey = storage.backing.keys.first { it.contains("openai", ignoreCase = true) && !it.contains("endpoint", ignoreCase = true) }
        storage.putString(secretKey, corruptedPayload)

        // getStatus() remains zero-decrypt (metadata-only).
        assertTrue(store.getStatus().openaiConfigured)
        assertEquals(1, decryptCalls.get())

        // readApiKey() catches decryption failure, returns null, and self-heals by removing the corrupted secret & endpoint.
        assertNull(store.readApiKey(AndroidKeystoreSecretStore.KEY_OPENAI))
        assertEquals(2, decryptCalls.get())
        assertFalse(store.getStatus().openaiConfigured)
        assertNull(store.getStatus().openaiEndpoint)
        assertNull(storage.getString(secretKey))

        // Too-short Base64 (<= 12 bytes) or invalid Base64 is rejected by getStatus() with 0 decrypt calls.
        storage.putString(secretKey, Base64.getEncoder().encodeToString(ByteArray(12)))
        assertFalse(store.getStatus().openaiConfigured)
        storage.putString(secretKey, "!!!not-valid-base64!!!")
        assertFalse(store.getStatus().openaiConfigured)
        assertEquals(2, decryptCalls.get())
    }

    @Test
    fun httpProxyCancelByTagReturnsCancelledInsteadOfTimeout() {
        val (store, _) = createSecretStore()
        store.saveApiKey(
            AndroidKeystoreSecretStore.KEY_OPENAI,
            "sk-cancel-test-12345",
            "https://api.openai.com/v1",
        )
        val scopeTag = Any()
        val dispatcher = okhttp3.Dispatcher()
        val inFlight = CountDownLatch(1)
        val cancelTriggered = CountDownLatch(1)

        val client = OkHttpClient.Builder()
            .dispatcher(dispatcher)
            .addInterceptor(Interceptor { chain ->
                inFlight.countDown()
                val call = chain.call()
                cancelTriggered.await(5, TimeUnit.SECONDS)
                if (call.isCanceled()) {
                    throw java.io.IOException("Canceled")
                }
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body("""{"ok":true}""".toResponseBody("application/json".toMediaType()))
                    .build()
            })
            .build()

        val proxy = AndroidAiHttpProxy(store, client, requestTag = scopeTag)
        val executor = Executors.newSingleThreadExecutor()
        try {
            val resultRef = AtomicReference<top.izuna.foliamajor.android.ai.AiProxyResponse?>()
            val done = CountDownLatch(1)
            executor.execute {
                try {
                    resultRef.set(
                        proxy.execute(
                            AiProxyRequest(
                                method = "POST",
                                url = "https://api.openai.com/v1/chat/completions",
                                body = "{}",
                                authSlot = AndroidKeystoreSecretStore.KEY_OPENAI,
                                authScheme = "bearer",
                                endpointUrl = "https://api.openai.com/v1",
                            ),
                        ),
                    )
                } finally {
                    done.countDown()
                }
            }
            assertTrue(inFlight.await(5, TimeUnit.SECONDS))
            FoliaHttpClients.cancelByTag(client, scopeTag)
            cancelTriggered.countDown()
            assertTrue(done.await(5, TimeUnit.SECONDS))
            val res = resultRef.get()!!
            assertFalse(res.ok)
            assertEquals("cancelled", res.errorCode)
        } finally {
            cancelTriggered.countDown()
            executor.shutdownNow()
            dispatcher.executorService.shutdownNow()
        }
    }

    @Test
    fun keystoreCipher_handlesMalformedCiphertextAndDeleteFailureWithoutThrowing() {
        val deleteAttempts = AtomicInteger(0)
        val generatedKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        val backend = object : KeystoreKeyBackend {
            override fun getKey(alias: String): SecretKey = generatedKey

            override fun generateKey(alias: String): SecretKey = generatedKey

            override fun deleteKey(alias: String) {
                deleteAttempts.incrementAndGet()
                throw ProviderException("Simulated Keystore delete failure")
            }

            override fun decrypt(iv: ByteArray, payload: ByteArray, key: SecretKey): String {
                throw InvalidKeyException("Simulated invalidated key during decrypt")
            }
        }
        val cipher = AndroidKeystoreAesGcmCipher("test_invalidated_alias", backend)

        assertNull(cipher.decrypt("!!!not-valid-base64!!!"))
        assertFalse(AndroidKeystoreSecretStore.hasValidCiphertextPayload("!!!not-valid-base64!!!"))

        val fakeValidLengthPayload = Base64.getEncoder().encodeToString(ByteArray(32) { it.toByte() })
        assertNull(cipher.decrypt(fakeValidLengthPayload))
        assertEquals(1, deleteAttempts.get())

        val storage = object : KeyValueStorage {
            private val map = HashMap<String, String>()
            override fun getString(key: String): String? = map[key]
            override fun putString(key: String, value: String) { map[key] = value }
            override fun remove(key: String) { map.remove(key) }
        }
        storage.putString("enc_gemini_api_key", fakeValidLengthPayload)
        val store = AndroidKeystoreSecretStore(storage, cipher)
        assertNull(store.readApiKey(AndroidKeystoreSecretStore.KEY_GEMINI))
        assertFalse(store.getStatus().geminiConfigured)
        assertEquals("not a valid uri", AndroidKeystoreSecretStore.normalizeEndpoint("not a valid uri///"))
    }

    @Test
    fun executeStreamsBoundedResponseStopsEarlyClosesStreamAndRedactsPrefixSecret() {
        val (store, _) = createSecretStore()
        val secretKey = "sk-bounded-stream-secret-987654"
        store.saveApiKey(
            AndroidKeystoreSecretStore.KEY_OPENAI,
            secretKey,
            "https://api.openai.com/v1",
        )

        val prefix = """{"error":"leaked $secretKey","pad":"""".toByteArray(StandardCharsets.UTF_8)
        val totalUpstreamBytes = 2_000_000L
        val bytesConsumed = AtomicLong(0L)
        val sourceClosed = AtomicBoolean(false)

        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val countingSource = object : Source {
                    private var offset = 0L
                    private val padChunk = ByteArray(8192) { 'x'.code.toByte() }

                    override fun read(sink: Buffer, byteCount: Long): Long {
                        if (offset >= totalUpstreamBytes) return -1L
                        val toWrite: Int
                        if (offset < prefix.size) {
                            val prefixRemaining = (prefix.size - offset).toInt()
                            toWrite = minOf(byteCount, prefixRemaining.toLong()).toInt()
                            sink.write(prefix, offset.toInt(), toWrite)
                        } else {
                            val remaining = totalUpstreamBytes - offset
                            toWrite = minOf(byteCount, remaining, padChunk.size.toLong()).toInt()
                            sink.write(padChunk, 0, toWrite)
                        }
                        offset += toWrite
                        bytesConsumed.addAndGet(toWrite.toLong())
                        return toWrite.toLong()
                    }

                    override fun timeout(): Timeout = Timeout.NONE

                    override fun close() {
                        sourceClosed.set(true)
                    }
                }
                val streamingBody = object : ResponseBody() {
                    override fun contentType(): MediaType = "application/json; charset=utf-8".toMediaType()
                    override fun contentLength(): Long = -1L
                    override fun source(): BufferedSource = countingSource.buffer()
                }
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json; charset=utf-8")
                    .body(streamingBody)
                    .build()
            })
            .build()

        val proxy = AndroidAiHttpProxy(store, client)
        val res = proxy.execute(
            AiProxyRequest(
                method = "POST",
                url = "https://api.openai.com/v1/chat/completions",
                body = "{}",
                authSlot = AndroidKeystoreSecretStore.KEY_OPENAI,
                authScheme = "bearer",
                endpointUrl = "https://api.openai.com/v1",
            ),
        )

        assertTrue(res.ok)
        assertEquals(200, res.status)
        assertFalse("Secret in truncated prefix must be redacted", res.bodyText.contains(secretKey))
        assertTrue("Redacted placeholder must appear in truncated prefix", res.bodyText.contains("[REDACTED]"))
        val expectedRedactedLength = AndroidAiHttpProxy.MAX_BODY_CHARS - secretKey.length + "[REDACTED]".length
        assertEquals(expectedRedactedLength, res.bodyText.length)
        assertTrue(
            "Streaming read should stop near MAX_BODY_CHARS (consumed=${bytesConsumed.get()})",
            bytesConsumed.get() <= AndroidAiHttpProxy.MAX_BODY_CHARS + 16_384L,
        )
        assertTrue("Underlying stream must be closed after hitting bound", sourceClosed.get())

        // Direct readBoundedText edge cases: null body, zero bound, empty body, short body, exact bound.
        assertEquals("", AndroidAiHttpProxy.readBoundedText(null))
        assertEquals("", AndroidAiHttpProxy.readBoundedText("hello".toResponseBody("text/plain".toMediaType()), 0))
        assertEquals("", AndroidAiHttpProxy.readBoundedText("".toResponseBody("text/plain".toMediaType())))
        assertEquals("short ok", AndroidAiHttpProxy.readBoundedText("short ok".toResponseBody("text/plain".toMediaType()), 64))
        assertEquals("12345", AndroidAiHttpProxy.readBoundedText("123456789".toResponseBody("text/plain".toMediaType()), 5))
    }

    @Test
    fun saveApiKeyRejectsInvalidHeaderCharactersWithoutLeakingSecret() {
        val (store, raw) = createSecretStore()
        val badKeys = listOf(
            "sk-zero-width-\u200B-secret",
            "sk-chinese-punct-：-secret",
            "sk-newline-\n-secret",
            "sk-crlf-\r\n-secret",
            "sk-control-\u0007-secret",
            "sk-tab-\t-secret",
            "sk-del-\u007f-secret",
        )

        for (badKey in badKeys) {
            try {
                store.saveApiKey(AndroidKeystoreSecretStore.KEY_OPENAI, badKey, "https://api.openai.com/v1")
                fail("Expected IllegalArgumentException for invalid API key")
            } catch (err: IllegalArgumentException) {
                assertFalse(
                    "Validation error must never echo raw API key",
                    err.message.orEmpty().contains(badKey),
                )
                assertFalse(
                    "Validation error must never echo key prefix",
                    err.message.orEmpty().contains("sk-"),
                )
            }
        }
        assertTrue("Invalid keys must not be persisted to storage", raw.backing.isEmpty())
        assertFalse(store.getStatus().openaiConfigured)
    }

    @Test
    fun httpProxyRejectsInvalidKeysHeadersAndKeystoreFailuresWithoutCrashing() {
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        val cipher = InMemoryAesGcmCipher(keyGen.generateKey())
        val storage = MapStorage()
        val store = AndroidKeystoreSecretStore(storage, cipher)

        var networkHits = 0
        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                networkHits += 1
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body("""{"ok":true}""".toResponseBody("application/json".toMediaType()))
                    .build()
            })
            .build()
        val proxy = AndroidAiHttpProxy(store, client)

        // 1. Draft API keys containing zero-width, Chinese punctuation, or newline return structured invalid-api-key.
        val badDraftKeys = listOf(
            "sk-draft-\u200B-zero-width",
            "sk-draft-中文标点，密钥",
            "sk-draft-line1\nline2",
        )
        for (badDraft in badDraftKeys) {
            val res = proxy.execute(
                AiProxyRequest(
                    method = "POST",
                    url = "https://api.openai.com/v1/chat/completions",
                    body = "{}",
                    authSlot = AndroidKeystoreSecretStore.KEY_OPENAI,
                    authScheme = "bearer",
                    endpointUrl = "https://api.openai.com/v1",
                    draftApiKey = badDraft,
                ),
            )
            assertFalse(res.ok)
            assertEquals("invalid-api-key", res.errorCode)
            assertFalse(res.errorMessage.orEmpty().contains(badDraft))
        }

        // 2. Legacy invalid key already persisted before upgrade is safely rejected without crashing.
        val legacyBadKey = "sk-legacy-\u200B-saved-secret"
        storage.putString("enc_openai_api_key", cipher.encrypt(legacyBadKey))
        storage.putString("openai_api_key_endpoint", "https://api.openai.com")
        val legacyRes = proxy.execute(
            AiProxyRequest(
                method = "POST",
                url = "https://api.openai.com/v1/chat/completions",
                body = "{}",
                authSlot = AndroidKeystoreSecretStore.KEY_OPENAI,
                authScheme = "bearer",
                endpointUrl = "https://api.openai.com/v1",
            ),
        )
        assertFalse(legacyRes.ok)
        assertEquals("invalid-api-key", legacyRes.errorCode)
        assertFalse(legacyRes.errorMessage.orEmpty().contains(legacyBadKey))

        // 3. Invalid custom header names and values return invalid-header before hitting OkHttp.
        val invalidHeaderCases = listOf(
            mapOf("X-Bad Header" to "ok"),
            mapOf("X-Bad:Name" to "ok"),
            mapOf("X-中文-Header" to "ok"),
            mapOf("X-Custom" to "line1\r\nX-Injected: evil"),
            mapOf("X-Custom" to "zero-width-\u200B-value"),
            mapOf("X-Custom" to "中文标点—值"),
        )
        for (badHeaders in invalidHeaderCases) {
            val res = proxy.execute(
                AiProxyRequest(
                    method = "POST",
                    url = "https://api.openai.com/v1/chat/completions",
                    headers = badHeaders,
                    body = "{}",
                    authSlot = AndroidKeystoreSecretStore.KEY_OPENAI,
                    authScheme = "bearer",
                    endpointUrl = "https://api.openai.com/v1",
                    draftApiKey = "sk-valid-ascii-key-12345",
                ),
            )
            assertFalse(res.ok)
            assertEquals("invalid-header", res.errorCode)
        }

        // 4. Keystore read throwing an unexpected exception returns structured keystore-error without crashing.
        val failingStorage = object : KeyValueStorage {
            override fun getString(key: String): String? = throw IllegalStateException("Keystore backend unavailable")
            override fun putString(key: String, value: String) = Unit
            override fun remove(key: String) = Unit
        }
        val failingProxy = AndroidAiHttpProxy(AndroidKeystoreSecretStore(failingStorage, cipher), client)
        val keystoreRes = failingProxy.execute(
            AiProxyRequest(
                method = "POST",
                url = "https://api.openai.com/v1/chat/completions",
                body = "{}",
                authSlot = AndroidKeystoreSecretStore.KEY_OPENAI,
                authScheme = "bearer",
                endpointUrl = "https://api.openai.com/v1",
            ),
        )
        assertFalse(keystoreRes.ok)
        assertEquals("keystore-error", keystoreRes.errorCode)
        assertEquals(0, networkHits)
    }

    private fun createRecordingAiHttpProxy(): Pair<AndroidAiHttpProxy, MutableList<okhttp3.Request>> {
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        val cipher = InMemoryAesGcmCipher(keyGen.generateKey())
        val storage = MapStorage()
        val secretStore = AndroidKeystoreSecretStore(storage, cipher)
        val capturedRequests = mutableListOf<okhttp3.Request>()
        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                capturedRequests.add(req)
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body("""{"ok":true}""".toResponseBody("application/json".toMediaType()))
                    .build()
            })
            .build()
        return AndroidAiHttpProxy(secretStore, client) to capturedRequests
    }

    @Test
    fun aiHttpProxyValidatesHeaderNameAndValueCharacterBounds() {
        assertFalse(AndroidAiHttpProxy.isValidHeaderName(""))
        assertFalse(AndroidAiHttpProxy.isValidHeaderName("X-Bad:Name"))
        assertFalse(AndroidAiHttpProxy.isValidHeaderName("X Bad"))
        assertFalse(AndroidAiHttpProxy.isValidHeaderName("X-\u001f-Ctrl"))
        assertFalse(AndroidAiHttpProxy.isValidHeaderName("X-\u007f-Del"))
        assertTrue(AndroidAiHttpProxy.isValidHeaderName("!~X-Valid_Header-1"))

        assertTrue(AndroidAiHttpProxy.isValidHeaderValue(""))
        assertTrue(AndroidAiHttpProxy.isValidHeaderValue("value\twith\ttabs"))
        assertTrue(AndroidAiHttpProxy.isValidHeaderValue("\u0020visible-ascii-\u007e"))
        assertFalse(AndroidAiHttpProxy.isValidHeaderValue("bad\u001fctrl"))
        assertFalse(AndroidAiHttpProxy.isValidHeaderValue("bad\u007fdel"))
        assertFalse(AndroidAiHttpProxy.isValidHeaderValue("bad\r\nheader"))
    }

    @Test
    fun aiHttpProxyRejectsUnsupportedMethodsAndAuthSchemesWithoutNetworkCalls() {
        val (proxy, capturedRequests) = createRecordingAiHttpProxy()

        for (badMethod in listOf("PUT", "DELETE", "PATCH")) {
            val res = proxy.execute(
                AiProxyRequest(
                    method = badMethod,
                    url = "https://api.openai.com/v1/chat/completions",
                    body = "{}",
                    authSlot = AndroidKeystoreSecretStore.KEY_OPENAI,
                    authScheme = "bearer",
                    endpointUrl = "https://api.openai.com/v1",
                    draftApiKey = "sk-proxy-placeholder-001",
                ),
            )
            assertFalse(res.ok)
            assertEquals("invalid-method", res.errorCode)
        }
        assertEquals(0, capturedRequests.size)

        for (badScheme in listOf("basic", "", "   ")) {
            val res = proxy.execute(
                AiProxyRequest(
                    method = "POST",
                    url = "https://api.openai.com/v1/chat/completions",
                    body = "{}",
                    authSlot = AndroidKeystoreSecretStore.KEY_OPENAI,
                    authScheme = badScheme,
                    endpointUrl = "https://api.openai.com/v1",
                    draftApiKey = "sk-proxy-placeholder-002",
                ),
            )
            assertFalse(res.ok)
            assertEquals("invalid-auth-scheme", res.errorCode)
        }
        assertEquals(0, capturedRequests.size)
    }

    @Test
    fun aiHttpProxyStripsCallerAuthHeadersAndBlankHeaderNamesBeforeSending() {
        val (proxy, capturedRequests) = createRecordingAiHttpProxy()

        val strippedRes = proxy.execute(
            AiProxyRequest(
                method = "POST",
                url = "https://api.openai.com/v1/chat/completions",
                headers = mapOf(
                    "Authorization" to "Bearer spoofed-auth-1",
                    "aUtHoRiZaTiOn" to "Bearer spoofed-auth-2",
                    "X-Api-Key" to "spoofed-anthropic-key",
                    "x-goog-api-key" to "spoofed-gemini-key",
                    "   " to "ignored-blank-name",
                    "X-Trace-Id" to "trace-tab\t123",
                ),
                body = "{}",
                authSlot = AndroidKeystoreSecretStore.KEY_OPENAI,
                authScheme = "bearer",
                endpointUrl = "https://api.openai.com/v1",
                draftApiKey = "sk-proxy-placeholder-real",
            ),
        )
        assertTrue(strippedRes.ok)
        assertEquals(1, capturedRequests.size)
        val sent = capturedRequests.single()
        assertEquals(listOf("Bearer sk-proxy-placeholder-real"), sent.headers("Authorization"))
        assertTrue(sent.headers("x-api-key").isEmpty())
        assertTrue(sent.headers("x-goog-api-key").isEmpty())
        assertEquals("trace-tab\t123", sent.header("X-Trace-Id"))
    }
}
