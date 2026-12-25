package top.izuna.foliamajor.android

import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import okhttp3.Dispatcher
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.ai.AndroidAiHttpProxy
import top.izuna.foliamajor.android.ai.AndroidKeystoreSecretStore
import top.izuna.foliamajor.android.ai.InMemoryAesGcmCipher
import top.izuna.foliamajor.android.ai.KeyValueStorage
import top.izuna.foliamajor.android.ai.SecretCipher
import top.izuna.foliamajor.android.source.AndroidSourceHttpProxy
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import top.izuna.foliamajor.android.source.SourceProxyRegistry
import java.io.IOException
import java.lang.reflect.Proxy
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.KeyGenerator

class FoliaAndroidPluginLifecycleTest {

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

    private class CapturingPluginCall(
        methodName: String,
        data: JSObject = JSObject(),
    ) : PluginCall(null, "FoliaAndroid", "cb-1", methodName, data) {
        val resolvedLatch = CountDownLatch(1)
        val rejectedLatch = CountDownLatch(1)
        val resolveCount = AtomicInteger(0)
        val rejectCount = AtomicInteger(0)
        val resolvedData = AtomicReference<JSObject?>()
        val resolvedThreadName = AtomicReference<String?>()
        val rejectedMessage = AtomicReference<String?>()

        override fun resolve() {
            resolveCount.incrementAndGet()
            resolvedThreadName.set(Thread.currentThread().name)
            resolvedLatch.countDown()
        }

        override fun resolve(data: JSObject?) {
            resolveCount.incrementAndGet()
            resolvedData.set(data)
            resolvedThreadName.set(Thread.currentThread().name)
            resolvedLatch.countDown()
        }

        override fun reject(msg: String?) {
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
            rejectedLatch.countDown()
        }

        override fun reject(msg: String?, code: String?) {
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
            rejectedLatch.countDown()
        }

        override fun reject(msg: String?, ex: Exception?) {
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
            rejectedLatch.countDown()
        }

        override fun reject(msg: String?, code: String?, ex: Exception?) {
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
            rejectedLatch.countDown()
        }
    }

    private fun createSlowCipher(delayMs: Long): SecretCipher {
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        val delegate = InMemoryAesGcmCipher(keyGen.generateKey())
        return object : SecretCipher {
            override fun encrypt(plaintext: String): String {
                Thread.sleep(delayMs)
                return delegate.encrypt(plaintext)
            }
            override fun decrypt(payload: String): String? {
                Thread.sleep(delayMs)
                return delegate.decrypt(payload)
            }
        }
    }

    private fun invokeHandleOnDestroy(plugin: FoliaAndroidPlugin) {
        val destroyMethod = FoliaAndroidPlugin::class.java.getDeclaredMethod("handleOnDestroy")
        destroyMethod.isAccessible = true
        destroyMethod.invoke(plugin)
    }

    @Test
    fun executorsAreDistinctBoundedThreadPoolsWithBoundedQueues() {
        val plugin = FoliaAndroidPlugin()
        try {
            assertNotSame(plugin.aiExecutor, plugin.pluginIoExecutor)
            assertEquals(2, plugin.aiExecutor.corePoolSize)
            assertEquals(6, plugin.aiExecutor.maximumPoolSize)
            assertTrue(plugin.aiExecutor.allowsCoreThreadTimeOut())
            assertTrue(plugin.aiExecutor.queue is LinkedBlockingQueue)
            assertEquals(64, plugin.aiExecutor.queue.remainingCapacity() + plugin.aiExecutor.queue.size)

            assertEquals(2, plugin.pluginIoExecutor.corePoolSize)
            assertEquals(4, plugin.pluginIoExecutor.maximumPoolSize)
            assertTrue(plugin.pluginIoExecutor.allowsCoreThreadTimeOut())
            assertTrue(plugin.pluginIoExecutor.queue is LinkedBlockingQueue)
            assertEquals(64, plugin.pluginIoExecutor.queue.remainingCapacity() + plugin.pluginIoExecutor.queue.size)
        } finally {
            invokeHandleOnDestroy(plugin)
        }
    }

    @Test
    fun syncKeystoreAndPackageManagerMethodsRunOffCallerThreadOnPluginIoExecutor() {
        val plugin = FoliaAndroidPlugin()
        val aiStorage = MapStorage()
        val sourceStorage = MapStorage()
        plugin.aiSecretStoreOverride = AndroidKeystoreSecretStore(aiStorage, createSlowCipher(120L))
        plugin.sourceSecretStoreOverride = AndroidSourceSecretStore(sourceStorage, createSlowCipher(120L))
        plugin.packageNameOverride = "top.izuna.foliamajor.android"
        plugin.packageInfoOverride = {
            Thread.sleep(100L)
            PackageInfo().apply {
                versionName = "1.2.3-test"
            }
        }

        try {
            // 1. saveAiApiKey returns immediately on caller thread despite 120ms Keystore encrypt delay.
            val saveCall = CapturingPluginCall(
                "saveAiApiKey",
                JSObject().apply {
                    put("keyName", AndroidKeystoreSecretStore.KEY_OPENAI)
                    put("apiKey", "sk-slow-keystore-test-12345")
                    put("endpointUrl", "https://api.openai.com/v1")
                },
            )
            val t0 = System.nanoTime()
            plugin.saveAiApiKey(saveCall)
            val saveElapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0)
            assertTrue("saveAiApiKey must return off-thread immediately, took ${saveElapsedMs}ms", saveElapsedMs < 50L)
            assertTrue(saveCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertTrue(saveCall.resolvedThreadName.get().orEmpty().startsWith("folia-plugin-io-"))
            assertTrue(saveCall.resolvedData.get()?.getBoolean(AndroidKeystoreSecretStore.KEY_OPENAI) == true)

            // 2. getAiCredentialStatus runs on pluginIoExecutor.
            val statusCall = CapturingPluginCall("getAiCredentialStatus")
            plugin.getAiCredentialStatus(statusCall)
            assertTrue(statusCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertTrue(statusCall.resolvedThreadName.get().orEmpty().startsWith("folia-plugin-io-"))
            assertTrue(statusCall.resolvedData.get()?.getBoolean(AndroidKeystoreSecretStore.KEY_OPENAI) == true)

            // 3. saveSourceCookie + getSourceAuthStatus run on pluginIoExecutor.
            val saveCookieCall = CapturingPluginCall(
                "saveSourceCookie",
                JSObject().apply {
                    put("sourceId", "bandcamp")
                    put("cookie", "identity=bc_async_test")
                },
            )
            val t1 = System.nanoTime()
            plugin.saveSourceCookie(saveCookieCall)
            val cookieElapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t1)
            assertTrue("saveSourceCookie must return off-thread immediately, took ${cookieElapsedMs}ms", cookieElapsedMs < 50L)
            assertTrue(saveCookieCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertTrue(saveCookieCall.resolvedThreadName.get().orEmpty().startsWith("folia-plugin-io-"))
            assertTrue(saveCookieCall.resolvedData.get()?.getBoolean("hasCookie") == true)

            val sourceStatusCall = CapturingPluginCall(
                "getSourceAuthStatus",
                JSObject().apply { put("sourceId", "bandcamp") },
            )
            plugin.getSourceAuthStatus(sourceStatusCall)
            assertTrue(sourceStatusCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertTrue(sourceStatusCall.resolvedThreadName.get().orEmpty().startsWith("folia-plugin-io-"))
            assertTrue(sourceStatusCall.resolvedData.get()?.getBoolean("hasCookie") == true)

            // 4. getAppInfo returns immediately despite slow PackageManager IPC.
            val appInfoCall = CapturingPluginCall("getAppInfo")
            val t2 = System.nanoTime()
            plugin.getAppInfo(appInfoCall)
            val appInfoElapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t2)
            assertTrue("getAppInfo must return off-thread immediately, took ${appInfoElapsedMs}ms", appInfoElapsedMs < 50L)
            assertTrue(appInfoCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertTrue(appInfoCall.resolvedThreadName.get().orEmpty().startsWith("folia-plugin-io-"))
            assertEquals("1.2.3-test", appInfoCall.resolvedData.get()?.getString("versionName"))
        } finally {
            invokeHandleOnDestroy(plugin)
        }
    }

    @Test
    fun handleOnDestroyClearsMainCallbacksSuppressesPostDestroyResolveAndPreventsRejectedExecution() {
        val plugin = FoliaAndroidPlugin()
        val mainCallbacksCleared = AtomicBoolean(false)
        plugin.mainThreadClearOverride = { mainCallbacksCleared.set(true) }

        val aiStorage = MapStorage()
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        val aiStore = AndroidKeystoreSecretStore(aiStorage, InMemoryAesGcmCipher(keyGen.generateKey()))
        aiStore.saveApiKey(
            AndroidKeystoreSecretStore.KEY_OPENAI,
            "sk-destroy-test-12345",
            "https://api.openai.com/v1",
        )
        plugin.aiSecretStoreOverride = aiStore

        val dispatcher = Dispatcher()
        val requestStarted = CountDownLatch(1)
        val allowFinish = CountDownLatch(1)
        val client = OkHttpClient.Builder()
            .dispatcher(dispatcher)
            .addInterceptor(Interceptor { chain ->
                requestStarted.countDown()
                allowFinish.await(5, TimeUnit.SECONDS)
                if (chain.call().isCanceled()) {
                    throw IOException("Canceled")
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
        plugin.aiHttpProxyOverride = AndroidAiHttpProxy(aiStore, client)

        val inFlightCall = CapturingPluginCall(
            "aiHttpRequest",
            JSObject().apply {
                put("method", "POST")
                put("url", "https://api.openai.com/v1/chat/completions")
                put("body", "{}")
                put("authSlot", AndroidKeystoreSecretStore.KEY_OPENAI)
                put("authScheme", "bearer")
                put("endpointUrl", "https://api.openai.com/v1")
            },
        )
        plugin.aiHttpRequest(inFlightCall)
        assertTrue(requestStarted.await(5, TimeUnit.SECONDS))

        // Destroy plugin while request is in flight.
        invokeHandleOnDestroy(plugin)
        allowFinish.countDown()

        assertTrue(plugin.isDestroyed.get())
        assertTrue("Expected mainHandler callbacks to be cleared on destroy", mainCallbacksCleared.get())
        assertTrue(plugin.aiExecutor.isShutdown)
        assertTrue(plugin.pluginIoExecutor.isShutdown)
        assertFalse("Global OkHttp dispatcher must stay alive", FoliaHttpClients.dispatcher.executorService.isShutdown)

        // Wait briefly for the worker thread to finish and confirm call.resolve() was NOT invoked.
        assertFalse(inFlightCall.resolvedLatch.await(300, TimeUnit.MILLISECONDS))
        assertEquals(0, inFlightCall.resolveCount.get())

        // Submitting new tasks after destroy must not throw RejectedExecutionException.
        val postDestroyCall = CapturingPluginCall("getAiCredentialStatus")
        plugin.getAiCredentialStatus(postDestroyCall)
        assertEquals(0, postDestroyCall.resolveCount.get())
        assertEquals(1, postDestroyCall.rejectCount.get())

        val postDestroyProxyCall = CapturingPluginCall(
            "sourceHttpRequest",
            JSObject().apply {
                put("sourceId", "bandcamp")
                put("method", "GET")
                put("url", "https://bandcamp.com/")
            },
        )
        plugin.sourceHttpRequest(postDestroyProxyCall)
        assertEquals(0, postDestroyProxyCall.resolveCount.get())
        assertEquals(1, postDestroyProxyCall.rejectCount.get())

        dispatcher.executorService.shutdownNow()
    }
}
