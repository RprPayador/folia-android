package top.izuna.foliamajor.android

import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.ai.AndroidAiHttpProxy
import top.izuna.foliamajor.android.ai.AndroidKeystoreSecretStore
import top.izuna.foliamajor.android.ai.InMemoryAesGcmCipher
import top.izuna.foliamajor.android.ai.KeyValueStorage
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.KeyGenerator

// PluginAiBridgeHandler 纯 JVM 单元测试：覆盖凭据状态端点映射、HTTP 代理响应序列化、空请求头过滤与取消/销毁态静默。
class PluginAiBridgeHandlerTest {

    private class CapturingPluginCall(
        methodName: String,
        data: JSObject = JSObject(),
    ) : PluginCall(null, "FoliaAndroid", "cb-ai", methodName, data) {
        val resolvedLatch = CountDownLatch(1)
        val rejectedLatch = CountDownLatch(1)
        val resolveCount = AtomicInteger(0)
        val rejectCount = AtomicInteger(0)
        val resolvedData = AtomicReference<JSObject?>()
        val rejectedMessage = AtomicReference<String?>()

        override fun resolve() {
            resolveCount.incrementAndGet()
            resolvedLatch.countDown()
        }

        override fun resolve(data: JSObject?) {
            resolveCount.incrementAndGet()
            resolvedData.set(data)
            resolvedLatch.countDown()
        }

        override fun reject(msg: String?) {
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
            rejectedLatch.countDown()
        }

        override fun reject(msg: String?, ex: Exception?) {
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
            rejectedLatch.countDown()
        }
    }

    private class InMemoryStorage : KeyValueStorage {
        private val map = LinkedHashMap<String, String>()
        override fun getString(key: String): String? = map[key]
        override fun putString(key: String, value: String) {
            map[key] = value
        }
        override fun remove(key: String) {
            map.remove(key)
        }
    }

    private fun newSecretStore(): AndroidKeystoreSecretStore {
        val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        return AndroidKeystoreSecretStore(InMemoryStorage(), InMemoryAesGcmCipher(key))
    }

    private fun newRuntime(): PluginBridgeRuntime = PluginBridgeRuntime(
        warnLogger = { _, _ -> },
        errorLogger = { _, _ -> },
    ).apply {
        isOnMainThreadOverride = { true }
        mainThreadPosterOverride = { it.run() }
    }

    @Test
    fun credentialLifecycleMapsNonEmptyEndpointAndNullAfterClear() {
        val runtime = newRuntime()
        val store = newSecretStore()
        val handler = PluginAiBridgeHandler(runtime = runtime, aiSecretStoreOverride = store)
        try {
            val initialCall = CapturingPluginCall("getAiCredentialStatus")
            handler.getAiCredentialStatus(initialCall)
            assertTrue(initialCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            val initialPayload = checkNotNull(initialCall.resolvedData.get())
            assertFalse(initialPayload.getBoolean("GEMINI_API_KEY"))
            assertFalse(initialPayload.getBoolean("OPENAI_API_KEY"))
            assertTrue(initialPayload.isNull("OPENAI_API_KEY_ENDPOINT"))

            val saveGeminiCall = CapturingPluginCall(
                "saveAiApiKey",
                JSObject().apply {
                    put("keyName", "GEMINI_API_KEY")
                    put("apiKey", "AIza-test-gemini-key")
                },
            )
            handler.saveAiApiKey(saveGeminiCall)
            assertTrue(saveGeminiCall.resolvedLatch.await(5, TimeUnit.SECONDS))

            val saveOpenAiCall = CapturingPluginCall(
                "saveAiApiKey",
                JSObject().apply {
                    put("keyName", "OPENAI_API_KEY")
                    put("apiKey", "sk-test-openai-key")
                    put("endpointUrl", "https://api.example.com/v1/chat/completions")
                },
            )
            handler.saveAiApiKey(saveOpenAiCall)
            assertTrue(saveOpenAiCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            val savedPayload = checkNotNull(saveOpenAiCall.resolvedData.get())
            assertTrue(savedPayload.getBoolean("GEMINI_API_KEY"))
            assertTrue(savedPayload.getBoolean("OPENAI_API_KEY"))
            assertEquals("https://api.example.com", savedPayload.getString("OPENAI_API_KEY_ENDPOINT"))

            val clearOpenAiCall = CapturingPluginCall(
                "clearAiApiKey",
                JSObject().apply { put("keyName", "OPENAI_API_KEY") },
            )
            handler.clearAiApiKey(clearOpenAiCall)
            assertTrue(clearOpenAiCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            val clearedPayload = checkNotNull(clearOpenAiCall.resolvedData.get())
            assertTrue(clearedPayload.getBoolean("GEMINI_API_KEY"))
            assertFalse(clearedPayload.getBoolean("OPENAI_API_KEY"))
            assertTrue(clearedPayload.isNull("OPENAI_API_KEY_ENDPOINT"))
            assertEquals(JSObject.NULL, clearedPayload.get("OPENAI_API_KEY_ENDPOINT"))
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun aiHttpRequestSerializesSuccessResponseAndFiltersEmptyHeaders() {
        val runtime = newRuntime()
        val store = newSecretStore()
        store.saveApiKey("OPENAI_API_KEY", "sk-test-proxy-key", "https://api.example.com/v1")

        val capturedHeaders = AtomicReference<Map<String, String>>()
        val capturedMethod = AtomicReference<String>()
        val client = OkHttpClient.Builder()
            .addInterceptor { chain ->
                val req = chain.request()
                capturedMethod.set(req.method)
                val map = LinkedHashMap<String, String>()
                for (name in req.headers.names()) {
                    map[name] = req.header(name).orEmpty()
                }
                capturedHeaders.set(map)
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body("""{"reply":"hello"}""".toResponseBody("application/json".toMediaType()))
                    .build()
            }
            .build()
        val proxy = AndroidAiHttpProxy(secretStore = store, baseClient = client, requestTag = runtime.httpScopeTag)
        val handler = PluginAiBridgeHandler(
            runtime = runtime,
            aiSecretStoreOverride = store,
            aiHttpProxyOverride = proxy,
        )
        try {
            val call = CapturingPluginCall(
                "aiHttpRequest",
                JSObject().apply {
                    put("url", "https://api.example.com/v1/chat/completions")
                    put("body", """{"model":"gpt-4o-mini"}""")
                    put("authSlot", "OPENAI_API_KEY")
                    put("authScheme", "bearer")
                    put("endpointUrl", "https://api.example.com/v1")
                    put(
                        "headers",
                        JSObject().apply {
                            put("X-Custom-Header", "valid-value")
                            put("X-Empty-Header", "")
                        },
                    )
                },
            )
            handler.aiHttpRequest(call)
            assertTrue(call.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals(0, call.rejectCount.get())

            val payload = checkNotNull(call.resolvedData.get())
            assertTrue(payload.getBoolean("ok"))
            assertEquals(200, payload.getInt("status"))
            assertEquals("OK", payload.getString("statusText"))
            assertEquals("""{"reply":"hello"}""", payload.getString("bodyText"))
            assertTrue(payload.getLong("durationMs") >= 0L)
            assertFalse(payload.has("errorCode"))
            assertFalse(payload.has("errorMessage"))

            assertEquals("POST", capturedMethod.get())
            val forwardedHeaders = checkNotNull(capturedHeaders.get())
            assertEquals("valid-value", forwardedHeaders["X-Custom-Header"])
            assertNull(forwardedHeaders["X-Empty-Header"])
            assertEquals("Bearer sk-test-proxy-key", forwardedHeaders["Authorization"])
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun aiHttpRequestSilentlyReturnsWhenCancelledOrDestroyed() {
        val runtime = newRuntime()
        val store = newSecretStore()
        val cancelCompleted = CountDownLatch(1)
        val cancelClient = OkHttpClient.Builder()
            .addInterceptor { chain ->
                chain.call().cancel()
                cancelCompleted.countDown()
                throw IOException("Canceled")
            }
            .build()
        val cancelProxy = AndroidAiHttpProxy(secretStore = store, baseClient = cancelClient)
        val handler = PluginAiBridgeHandler(
            runtime = runtime,
            aiSecretStoreOverride = store,
            aiHttpProxyOverride = cancelProxy,
        )
        try {
            val cancelledCall = CapturingPluginCall(
                "aiHttpRequest",
                JSObject().apply {
                    put("url", "https://api.example.com/v1/chat/completions")
                    put("authSlot", "OPENAI_API_KEY")
                    put("authScheme", "bearer")
                    put("draftApiKey", "sk-draft-key")
                },
            )
            handler.aiHttpRequest(cancelledCall)
            assertTrue(cancelCompleted.await(5, TimeUnit.SECONDS))
            assertFalse(cancelledCall.resolvedLatch.await(150, TimeUnit.MILLISECONDS))
            assertEquals(0, cancelledCall.resolveCount.get())
            assertEquals(0, cancelledCall.rejectCount.get())

            // Destroyed while in flight also suppresses resolve/reject.
            val destroyReached = CountDownLatch(1)
            val destroyClient = OkHttpClient.Builder()
                .addInterceptor { chain ->
                    runtime.isDestroyed.set(true)
                    destroyReached.countDown()
                    Response.Builder()
                        .request(chain.request())
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .body("ok".toResponseBody("text/plain".toMediaType()))
                        .build()
                }
                .build()
            val destroyHandler = PluginAiBridgeHandler(
                runtime = runtime,
                aiSecretStoreOverride = store,
                aiHttpProxyOverride = AndroidAiHttpProxy(secretStore = store, baseClient = destroyClient),
            )
            runtime.isDestroyed.set(false)
            val inFlightCall = CapturingPluginCall(
                "aiHttpRequest",
                JSObject().apply {
                    put("url", "https://api.example.com/v1/chat/completions")
                    put("authSlot", "OPENAI_API_KEY")
                    put("authScheme", "bearer")
                    put("draftApiKey", "sk-draft-key")
                },
            )
            destroyHandler.aiHttpRequest(inFlightCall)
            assertTrue(destroyReached.await(5, TimeUnit.SECONDS))
            assertFalse(inFlightCall.resolvedLatch.await(150, TimeUnit.MILLISECONDS))
            assertEquals(0, inFlightCall.resolveCount.get())
            assertEquals(0, inFlightCall.rejectCount.get())
            assertNotNull(inFlightCall)
        } finally {
            runtime.shutdownExecutors()
        }
    }
}
