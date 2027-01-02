package top.izuna.foliamajor.android

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.result.ActivityResult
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
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import top.izuna.foliamajor.android.ai.AndroidAiHttpProxy
import top.izuna.foliamajor.android.ai.AndroidKeystoreSecretStore
import top.izuna.foliamajor.android.ai.InMemoryAesGcmCipher
import top.izuna.foliamajor.android.ai.KeyValueStorage
import top.izuna.foliamajor.android.ai.SecretCipher
import top.izuna.foliamajor.android.local.AndroidSafLocalLibrary
import top.izuna.foliamajor.android.local.SafAudioMetadataSession
import top.izuna.foliamajor.android.local.SafDirectoryInfo
import top.izuna.foliamajor.android.local.SafDocumentBackend
import top.izuna.foliamajor.android.local.SafLocalLibraryClient
import top.izuna.foliamajor.android.local.SafLyricFileEntry
import top.izuna.foliamajor.android.local.SafPersistedPermission
import top.izuna.foliamajor.android.local.SafRawChildDocument
import top.izuna.foliamajor.android.local.SafScanResult
import android.net.TestUri
import java.io.InputStream
import top.izuna.foliamajor.android.media.MediaPlaybackService
import top.izuna.foliamajor.android.source.AndroidSourceHttpProxy
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import top.izuna.foliamajor.android.source.SourceProxyRegistry
import java.io.File
import java.io.IOException
import java.lang.reflect.Proxy
import java.util.concurrent.CancellationException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.KeyGenerator

class FoliaAndroidPluginLifecycleTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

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

    private fun createGatedCipher(
        encryptEntered: CountDownLatch,
        releaseEncrypt: CountDownLatch,
    ): SecretCipher {
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        val delegate = InMemoryAesGcmCipher(keyGen.generateKey())
        return object : SecretCipher {
            override fun encrypt(plaintext: String): String {
                encryptEntered.countDown()
                assertTrue("Encrypt gate was not released in time", releaseEncrypt.await(5, TimeUnit.SECONDS))
                return delegate.encrypt(plaintext)
            }
            override fun decrypt(payload: String): String? = delegate.decrypt(payload)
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
            val allExecutors = listOf(
                plugin.aiExecutor,
                plugin.sourceNetworkExecutor,
                plugin.pluginIoExecutor,
                plugin.heavyIoExecutor,
                plugin.stagedExportExecutor,
                plugin.safScanExecutor,
            )
            for (i in allExecutors.indices) {
                for (j in i + 1 until allExecutors.size) {
                    assertNotSame(allExecutors[i], allExecutors[j])
                }
            }

            assertEquals(4, plugin.aiExecutor.corePoolSize)
            assertEquals(4, plugin.aiExecutor.maximumPoolSize)
            assertTrue(plugin.aiExecutor.allowsCoreThreadTimeOut())
            assertTrue(plugin.aiExecutor.queue is LinkedBlockingQueue)
            assertEquals(64, plugin.aiExecutor.queue.remainingCapacity() + plugin.aiExecutor.queue.size)

            assertEquals(4, plugin.sourceNetworkExecutor.corePoolSize)
            assertEquals(4, plugin.sourceNetworkExecutor.maximumPoolSize)
            assertTrue(plugin.sourceNetworkExecutor.allowsCoreThreadTimeOut())
            assertTrue(plugin.sourceNetworkExecutor.queue is LinkedBlockingQueue)
            assertEquals(64, plugin.sourceNetworkExecutor.queue.remainingCapacity() + plugin.sourceNetworkExecutor.queue.size)

            assertEquals(4, plugin.pluginIoExecutor.corePoolSize)
            assertEquals(4, plugin.pluginIoExecutor.maximumPoolSize)
            assertTrue(plugin.pluginIoExecutor.allowsCoreThreadTimeOut())
            assertTrue(plugin.pluginIoExecutor.queue is LinkedBlockingQueue)
            assertEquals(64, plugin.pluginIoExecutor.queue.remainingCapacity() + plugin.pluginIoExecutor.queue.size)

            assertEquals(2, plugin.heavyIoExecutor.corePoolSize)
            assertEquals(2, plugin.heavyIoExecutor.maximumPoolSize)
            assertTrue(plugin.heavyIoExecutor.allowsCoreThreadTimeOut())
            assertTrue(plugin.heavyIoExecutor.queue is LinkedBlockingQueue)
            assertEquals(32, plugin.heavyIoExecutor.queue.remainingCapacity() + plugin.heavyIoExecutor.queue.size)

            assertEquals(2, plugin.stagedExportExecutor.corePoolSize)
            assertEquals(2, plugin.stagedExportExecutor.maximumPoolSize)
            assertTrue(plugin.stagedExportExecutor.allowsCoreThreadTimeOut())
            assertTrue(plugin.stagedExportExecutor.queue is LinkedBlockingQueue)
            assertEquals(8, plugin.stagedExportExecutor.queue.remainingCapacity() + plugin.stagedExportExecutor.queue.size)

            assertEquals(2, plugin.safScanExecutor.corePoolSize)
            assertEquals(2, plugin.safScanExecutor.maximumPoolSize)
            assertTrue(plugin.safScanExecutor.allowsCoreThreadTimeOut())
            assertTrue(plugin.safScanExecutor.queue is LinkedBlockingQueue)
            assertEquals(16, plugin.safScanExecutor.queue.remainingCapacity() + plugin.safScanExecutor.queue.size)
        } finally {
            invokeHandleOnDestroy(plugin)
        }
    }

    @Test
    fun syncKeystoreAndPackageManagerMethodsRunOffCallerThreadOnPluginIoExecutor() {
        val plugin = FoliaAndroidPlugin()
        val aiStorage = MapStorage()
        val sourceStorage = MapStorage()
        val aiEncryptEntered = CountDownLatch(1)
        val releaseAiEncrypt = CountDownLatch(1)
        val sourceEncryptEntered = CountDownLatch(1)
        val releaseSourceEncrypt = CountDownLatch(1)
        val packageInfoEntered = CountDownLatch(1)
        val releasePackageInfo = CountDownLatch(1)
        plugin.aiSecretStoreOverride = AndroidKeystoreSecretStore(
            aiStorage,
            createGatedCipher(aiEncryptEntered, releaseAiEncrypt),
        )
        plugin.sourceSecretStoreOverride = AndroidSourceSecretStore(
            sourceStorage,
            createGatedCipher(sourceEncryptEntered, releaseSourceEncrypt),
        )
        plugin.packageNameOverride = "top.izuna.foliamajor.android"
        plugin.packageInfoOverride = {
            packageInfoEntered.countDown()
            assertTrue("PackageInfo gate was not released in time", releasePackageInfo.await(5, TimeUnit.SECONDS))
            PackageInfo().apply {
                versionName = "1.2.3-test"
            }
        }

        try {
            // 1. saveAiApiKey returns on caller thread while Keystore encrypt is still gated on pluginIoExecutor.
            val saveCall = CapturingPluginCall(
                "saveAiApiKey",
                JSObject().apply {
                    put("keyName", AndroidKeystoreSecretStore.KEY_OPENAI)
                    put("apiKey", "sk-slow-keystore-test-12345")
                    put("endpointUrl", "https://api.openai.com/v1")
                },
            )
            plugin.saveAiApiKey(saveCall)
            assertEquals("saveAiApiKey must return before gated encrypt completes", 0, saveCall.resolveCount.get())
            assertTrue("saveAiApiKey must reach Keystore encrypt on worker thread", aiEncryptEntered.await(5, TimeUnit.SECONDS))
            releaseAiEncrypt.countDown()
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
            plugin.saveSourceCookie(saveCookieCall)
            assertEquals("saveSourceCookie must return before gated encrypt completes", 0, saveCookieCall.resolveCount.get())
            assertTrue("saveSourceCookie must reach Keystore encrypt on worker thread", sourceEncryptEntered.await(5, TimeUnit.SECONDS))
            releaseSourceEncrypt.countDown()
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

            // 4. getAppInfo returns on caller thread while PackageManager IPC is still gated.
            val appInfoCall = CapturingPluginCall("getAppInfo")
            plugin.getAppInfo(appInfoCall)
            assertEquals("getAppInfo must return before gated PackageManager IPC completes", 0, appInfoCall.resolveCount.get())
            assertTrue("getAppInfo must reach PackageManager IPC on worker thread", packageInfoEntered.await(5, TimeUnit.SECONDS))
            releasePackageInfo.countDown()
            assertTrue(appInfoCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertTrue(appInfoCall.resolvedThreadName.get().orEmpty().startsWith("folia-plugin-io-"))
            assertEquals("1.2.3-test", appInfoCall.resolvedData.get()?.getString("versionName"))
        } finally {
            releaseAiEncrypt.countDown()
            releaseSourceEncrypt.countDown()
            releasePackageInfo.countDown()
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
        assertTrue(plugin.sourceNetworkExecutor.isShutdown)
        assertTrue(plugin.pluginIoExecutor.isShutdown)
        assertTrue(plugin.heavyIoExecutor.isShutdown)
        assertTrue(plugin.stagedExportExecutor.isShutdown)
        assertTrue(plugin.safScanExecutor.isShutdown)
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

    private fun invokeHandlePickLocalDirectoryResult(
        plugin: FoliaAndroidPlugin,
        call: PluginCall,
        result: ActivityResult,
    ) {
        val method = FoliaAndroidPlugin::class.java.getDeclaredMethod(
            "handlePickLocalDirectoryResult",
            PluginCall::class.java,
            ActivityResult::class.java,
        )
        method.isAccessible = true
        method.invoke(plugin, call, result)
    }

    @Test
    fun safMethodsRejectSafelyAfterDestroyWithoutRejectedExecutionException() {
        val plugin = FoliaAndroidPlugin()
        val postedToMain = AtomicInteger(0)
        plugin.mainThreadPosterOverride = {
            postedToMain.incrementAndGet()
            it.run()
        }
        plugin.isOnMainThreadOverride = { false }

        invokeHandleOnDestroy(plugin)
        assertTrue(plugin.stagedExportExecutor.isShutdown)

        // 1. listLocalDirectories
        val listCall = CapturingPluginCall("listLocalDirectories")
        plugin.listLocalDirectories(listCall)
        assertEquals(0, listCall.resolveCount.get())
        assertEquals(1, listCall.rejectCount.get())

        // 2. checkLocalDirectoryPermission
        val checkCall = CapturingPluginCall(
            "checkLocalDirectoryPermission",
            JSObject().apply { put("treeUri", "content://com.android.externalstorage.documents/tree/primary%3AMusic") },
        )
        plugin.checkLocalDirectoryPermission(checkCall)
        assertEquals(0, checkCall.resolveCount.get())
        assertEquals(1, checkCall.rejectCount.get())

        // 3. releaseLocalDirectory
        val releaseCall = CapturingPluginCall(
            "releaseLocalDirectory",
            JSObject().apply { put("treeUri", "content://com.android.externalstorage.documents/tree/primary%3AMusic") },
        )
        plugin.releaseLocalDirectory(releaseCall)
        assertEquals(0, releaseCall.resolveCount.get())
        assertEquals(1, releaseCall.rejectCount.get())

        // 4. scanLocalDirectory
        val scanCall = CapturingPluginCall(
            "scanLocalDirectory",
            JSObject().apply { put("treeUri", "content://com.android.externalstorage.documents/tree/primary%3AMusic") },
        )
        plugin.scanLocalDirectory(scanCall)
        assertEquals(0, scanCall.resolveCount.get())
        assertEquals(1, scanCall.rejectCount.get())

        // 5. handlePickLocalDirectoryResult with fake Uri intent
        val fakeUri: Uri = android.net.TestUri("content://test/tree/primary%3AMusic")
        val fakeIntent = object : Intent() {
            override fun getData(): Uri = fakeUri
        }
        val pickCall = CapturingPluginCall("pickLocalDirectory")
        invokeHandlePickLocalDirectoryResult(plugin, pickCall, ActivityResult(Activity.RESULT_OK, fakeIntent))
        assertEquals(0, pickCall.resolveCount.get())
        assertEquals(1, pickCall.rejectCount.get())

        // 6. emitLocalScanProgress must not post to main thread after destroy
        plugin.emitLocalScanProgress(true, "Music", 1, 10)
        assertEquals(0, postedToMain.get())
    }

    @Test
    fun handlePickLocalDirectoryResultFailsWhenPersistTreePermissionReturnsFalseAndScanOmitsLyricContent() {
        val plugin = FoliaAndroidPlugin()
        val persistResult = AtomicBoolean(false)
        val treeUriStr = "content://com.android.externalstorage.documents/tree/primary%3AMusic"
        val lyricDocUri = "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2F01.lrc"

        plugin.safLocalLibraryOverride = object : SafLocalLibraryClient {
            override fun persistTreePermission(treeUri: Uri): Boolean = persistResult.get()
            override fun releaseTreePermission(treeUriString: String): Boolean = true
            override fun resolveTreeDisplayName(treeUri: Uri): String = "Music"
            override fun listAuthorizedDirectories(): List<SafDirectoryInfo> = emptyList()
            override fun checkTreePermission(treeUriString: String): SafDirectoryInfo =
                SafDirectoryInfo(treeUriString, "Music", true)
            override fun scanTree(
                treeUriString: String,
                rootFolderNameOverride: String?,
                ignoredFolderPaths: Set<String>,
                knownSignatures: Map<String, String>,
                isCancelled: () -> Boolean,
                onProgress: (completed: Int, total: Int, folderName: String) -> Unit,
            ): SafScanResult = SafScanResult(
                treeUri = treeUriString,
                rootFolderName = "Music",
                relevantFileCount = 1,
                ignoreRuleCount = 0,
                unreadablePaths = emptyList(),
                audioTracks = emptyList(),
                lyrics = listOf(
                    SafLyricFileEntry(
                        name = "01.lrc",
                        relativePath = "Music/01.lrc",
                        kind = "lyric",
                        size = 42L,
                        lastModified = 100L,
                        documentUri = lyricDocUri,
                    ),
                ),
                covers = emptyList(),
            )
        }

        val fakeUri: Uri = android.net.TestUri(treeUriStr)
        val fakeIntent = object : Intent() {
            override fun getData(): Uri = fakeUri
        }

        try {
            val failedPickCall = CapturingPluginCall("pickLocalDirectory")
            invokeHandlePickLocalDirectoryResult(plugin, failedPickCall, ActivityResult(Activity.RESULT_OK, fakeIntent))
            assertTrue(failedPickCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertTrue(failedPickCall.resolvedThreadName.get().orEmpty().startsWith("folia-plugin-io-"))
            val failedPayload = failedPickCall.resolvedData.get()
            assertEquals("failed", failedPayload?.getString("status"))
            assertEquals("persist-failed", failedPayload?.getString("reason"))
            assertEquals(false, failedPayload?.getBoolean("persisted"))

            persistResult.set(true)
            val okPickCall = CapturingPluginCall("pickLocalDirectory")
            invokeHandlePickLocalDirectoryResult(plugin, okPickCall, ActivityResult(Activity.RESULT_OK, fakeIntent))
            assertTrue(okPickCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            val okPayload = okPickCall.resolvedData.get()
            assertEquals("selected", okPayload?.getString("status"))
            assertEquals(true, okPayload?.getBoolean("persisted"))

            val scanCall = CapturingPluginCall(
                "scanLocalDirectory",
                JSObject().apply { put("treeUri", treeUriStr) },
            )
            plugin.scanLocalDirectory(scanCall)
            assertTrue(scanCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertTrue(scanCall.resolvedThreadName.get().orEmpty().startsWith("folia-plugin-saf-scan-"))
            val scanData = scanCall.resolvedData.get()
            assertFalse("scanLocalDirectory must not serialize redundant files array", scanData?.has("files") == true)
            val lyricsArr = scanData?.getJSONArray("lyrics")
            assertEquals(1, lyricsArr?.length())
            val lyricObj = lyricsArr?.getJSONObject(0)
            assertEquals(lyricDocUri, lyricObj?.getString("documentUri"))
            assertFalse("scanLocalDirectory must not serialize lyric content", lyricObj?.has("content") == true)
        } finally {
            invokeHandleOnDestroy(plugin)
        }
    }

    @Test
    fun stagedExportAndLocalScanDoNotStarveAiNetworkExecutorAndDestroyCancelsScan() {
        val plugin = FoliaAndroidPlugin()
        val exportStarted = CountDownLatch(1)
        val scanStarted = CountDownLatch(1)
        val releaseExport = CountDownLatch(1)
        val scanCancelledObserved = CountDownLatch(1)
        val progressAfterDestroy = AtomicInteger(0)

        plugin.mainThreadPosterOverride = { runnable ->
            if (plugin.isDestroyed.get()) {
                progressAfterDestroy.incrementAndGet()
            }
            runnable.run()
        }
        plugin.isOnMainThreadOverride = { false }

        val destroyTriggered = CountDownLatch(1)

        plugin.safLocalLibraryOverride = object : SafLocalLibraryClient {
            override fun persistTreePermission(treeUri: Uri): Boolean = true
            override fun releaseTreePermission(treeUriString: String): Boolean = true
            override fun resolveTreeDisplayName(treeUri: Uri): String = "Music"
            override fun listAuthorizedDirectories(): List<SafDirectoryInfo> = emptyList()
            override fun checkTreePermission(treeUriString: String): SafDirectoryInfo =
                SafDirectoryInfo(treeUriString, "Music", true)
            override fun scanTree(
                treeUriString: String,
                rootFolderNameOverride: String?,
                ignoredFolderPaths: Set<String>,
                knownSignatures: Map<String, String>,
                isCancelled: () -> Boolean,
                onProgress: (completed: Int, total: Int, folderName: String) -> Unit,
            ): SafScanResult {
                scanStarted.countDown()
                if (!isCancelled()) {
                    try {
                        destroyTriggered.await(5, TimeUnit.SECONDS)
                    } catch (_: InterruptedException) {
                        scanCancelledObserved.countDown()
                        throw CancellationException("Interrupted by destroy")
                    }
                }
                if (isCancelled()) {
                    scanCancelledObserved.countDown()
                    throw CancellationException("Cancelled by destroy")
                }
                throw AssertionError("Expected scanTree to observe cancellation")
            }
        }

        try {
            // Occupy stagedExportExecutor with a blocking task (simulating 60s accept loop)
            assertTrue(
                plugin.submitStagedExportTask {
                    exportStarted.countDown()
                    releaseExport.await(5, TimeUnit.SECONDS)
                },
            )
            assertTrue(exportStarted.await(5, TimeUnit.SECONDS))

            // Start long-running SAF scan on pluginIoExecutor
            val scanCall = CapturingPluginCall(
                "scanLocalDirectory",
                JSObject().apply { put("treeUri", "content://com.android.externalstorage.documents/tree/primary%3AMusic") },
            )
            plugin.scanLocalDirectory(scanCall)
            assertTrue(scanStarted.await(5, TimeUnit.SECONDS))

            // Network task on aiExecutor must still run immediately without starvation
            val networkThreadName = AtomicReference<String?>()
            val networkDone = CountDownLatch(1)
            assertTrue(
                plugin.submitNetworkTask {
                    networkThreadName.set(Thread.currentThread().name)
                    networkDone.countDown()
                },
            )
            assertTrue(networkDone.await(2, TimeUnit.SECONDS))
            assertTrue(networkThreadName.get().orEmpty().startsWith("folia-plugin-net-"))

            // Trigger plugin destroy while scan is active: scan observes cancellation quickly
            invokeHandleOnDestroy(plugin)
            destroyTriggered.countDown()
            assertTrue(scanCancelledObserved.await(3, TimeUnit.SECONDS))
            assertEquals(0, scanCall.resolveCount.get())
            assertEquals(0, progressAfterDestroy.get())
        } finally {
            destroyTriggered.countDown()
            releaseExport.countDown()
            if (!plugin.isDestroyed.get()) {
                invokeHandleOnDestroy(plugin)
            }
        }
    }

    @Test
    fun longRunningScanLocalDirectoryRunsOnSafScanExecutorWithoutStarvingPluginIoAndCancelsWorkersOnDestroy() {
        val plugin = FoliaAndroidPlugin()
        plugin.isOnMainThreadOverride = { true }
        plugin.mainThreadPosterOverride = { it.run() }

        val scanThreadName = AtomicReference<String?>()
        val activeWorkersEntered = CountDownLatch(4)
        val releaseWorkers = CountDownLatch(1)
        val openedSessions = AtomicInteger(0)
        val closedSessions = AtomicInteger(0)
        val progressAfterDestroy = AtomicInteger(0)

        val treeUriString = "content://com.android.externalstorage.documents/tree/primary%3AMusic"
        val backend = object : SafDocumentBackend {
            override fun parseUri(uriString: String): Uri = TestUri(uriString)
            override fun takePersistableReadPermission(treeUri: Uri) = Unit
            override fun releasePersistableReadPermission(treeUri: Uri) = Unit
            override fun getPersistedUriPermissions(): List<SafPersistedPermission> = emptyList()
            override fun getTreeDocumentId(treeUri: Uri): String = "primary:Music"
            override fun buildDocumentUriUsingTree(treeUri: Uri, documentId: String): Uri =
                TestUri("$treeUri/document/$documentId")
            override fun queryRootDisplayName(treeUri: Uri, treeDocId: String): String = "Music"
            override fun isTreeRootReadable(treeUri: Uri, treeDocId: String): Boolean = true
            override fun listChildDocuments(
                treeUri: Uri,
                parentDocId: String,
                checkCancelled: () -> Unit,
            ): List<SafRawChildDocument> {
                scanThreadName.set(Thread.currentThread().name)
                return (1..12).map { idx ->
                    SafRawChildDocument("doc_$idx", "%02d.mp3".format(idx), "audio/mpeg", 1024L, 100L)
                }
            }
            override fun openInputStream(documentUri: Uri): InputStream? = null
            override fun openAudioMetadataSession(documentUri: Uri): SafAudioMetadataSession {
                openedSessions.incrementAndGet()
                return object : SafAudioMetadataSession {
                    override fun extractMetadata(keyCode: Int): String? {
                        activeWorkersEntered.countDown()
                        try {
                            releaseWorkers.await(5, TimeUnit.SECONDS)
                        } catch (_: InterruptedException) {
                            Thread.currentThread().interrupt()
                        }
                        return null
                    }
                    override fun extractEmbeddedPicture(): ByteArray? = null
                    override fun close() {
                        closedSessions.incrementAndGet()
                    }
                }
            }
        }

        val realSafLibrary = AndroidSafLocalLibrary(backend)
        val scanExited = CountDownLatch(1)
        plugin.safLocalLibraryOverride = object : SafLocalLibraryClient by realSafLibrary {
            override fun scanTree(
                treeUriString: String,
                rootFolderNameOverride: String?,
                ignoredFolderPaths: Set<String>,
                knownSignatures: Map<String, String>,
                isCancelled: () -> Boolean,
                onProgress: (completed: Int, total: Int, folderName: String) -> Unit,
            ): SafScanResult {
                try {
                    return realSafLibrary.scanTree(
                        treeUriString = treeUriString,
                        rootFolderNameOverride = rootFolderNameOverride,
                        ignoredFolderPaths = ignoredFolderPaths,
                        knownSignatures = knownSignatures,
                        isCancelled = isCancelled,
                    ) { completed, total, folder ->
                        if (plugin.isDestroyed.get()) {
                            progressAfterDestroy.incrementAndGet()
                        }
                        onProgress(completed, total, folder)
                    }
                } finally {
                    scanExited.countDown()
                }
            }
        }

        val aiStorage = MapStorage()
        plugin.aiSecretStoreOverride = AndroidKeystoreSecretStore(
            aiStorage,
            InMemoryAesGcmCipher(KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()),
        )

        try {
            val scanCall = CapturingPluginCall(
                "scanLocalDirectory",
                JSObject().apply { put("treeUri", treeUriString) },
            )
            plugin.scanLocalDirectory(scanCall)
            assertTrue("Expected 4 concurrent metadata workers to enter", activeWorkersEntered.await(5, TimeUnit.SECONDS))
            assertTrue(
                "scanLocalDirectory must run on dedicated safScanExecutor",
                scanThreadName.get().orEmpty().startsWith("folia-plugin-saf-scan-"),
            )

            // While scanLocalDirectory occupies safScanExecutor, pluginIoExecutor must still serve credential & permission calls immediately.
            val ioCall1 = CapturingPluginCall("getAiCredentialStatus")
            val ioCall2 = CapturingPluginCall(
                "checkLocalDirectoryPermission",
                JSObject().apply { put("treeUri", treeUriString) },
            )
            plugin.getAiCredentialStatus(ioCall1)
            plugin.checkLocalDirectoryPermission(ioCall2)
            assertTrue("Credential I/O must not be starved by SAF scan", ioCall1.resolvedLatch.await(2, TimeUnit.SECONDS))
            assertTrue("Permission I/O must not be starved by SAF scan", ioCall2.resolvedLatch.await(2, TimeUnit.SECONDS))
            assertTrue(ioCall1.resolvedThreadName.get().orEmpty().startsWith("folia-plugin-io-"))
            assertTrue(ioCall2.resolvedThreadName.get().orEmpty().startsWith("folia-plugin-io-"))

            // Destroying the plugin shuts down safScanExecutor and aborts active concurrent metadata workers promptly.
            invokeHandleOnDestroy(plugin)
            assertTrue("safScanExecutor must be shut down on destroy", plugin.safScanExecutor.isShutdown)
            assertTrue("Active scan must exit promptly after destroy", scanExited.await(3, TimeUnit.SECONDS))
            assertEquals(0, scanCall.resolveCount.get())
            assertEquals(0, progressAfterDestroy.get())
            assertTrue("Unstarted tracks should not be opened after destroy", openedSessions.get() < 12)
            // Wait briefly for interrupted worker finally blocks to finish closing sessions.
            val deadline = System.currentTimeMillis() + 2_000L
            while (closedSessions.get() < openedSessions.get() && System.currentTimeMillis() < deadline) {
                Thread.sleep(10)
            }
            assertEquals("Every opened metadata session must be closed on destroy", openedSessions.get(), closedSessions.get())
        } finally {
            releaseWorkers.countDown()
            if (!plugin.isDestroyed.get()) {
                invokeHandleOnDestroy(plugin)
            }
        }
    }

    @Test
    fun handleOnDestroySkipsMediaClearOnConfigChangeAndClearsOnTrueExit() {
        val previousPlugin = FoliaAndroidPlugin.activeInstance
        val previousService = MediaPlaybackService.activeInstance
        val previousListener = MediaPlaybackService.actionListener
        try {
            val stubService = object : MediaPlaybackService() {
                var stopSelfCount = 0
                override fun isOnMainThread(): Boolean = true
                override fun clearMainCallbacks() = Unit
                override fun unregisterNoisyReceiver() = Unit
                override fun releaseLocks() = Unit
                override fun performCancelNotification() = Unit
                override fun performStopForeground() = Unit
                override fun performStopSelf() {
                    stopSelfCount++
                }
            }

            // 1) Configuration change recreation: detach plugin/listener but keep MediaPlaybackService alive.
            val configChangePlugin = FoliaAndroidPlugin().apply {
                isChangingConfigurationsOverride = { true }
            }
            FoliaAndroidPlugin.activeInstance = configChangePlugin
            MediaPlaybackService.activeInstance = stubService
            MediaPlaybackService.actionListener = { _, _, _ -> }

            invokeHandleOnDestroy(configChangePlugin)

            assertFalse("Config change destroy must not stop MediaPlaybackService", stubService.isStopping)
            assertEquals(0, stubService.stopSelfCount)
            assertEquals(stubService, MediaPlaybackService.activeInstance)
            assertNull(FoliaAndroidPlugin.activeInstance)
            assertNull(MediaPlaybackService.actionListener)

            // 2) True Activity exit: dispatchClear stops MediaPlaybackService cleanly.
            val exitingPlugin = FoliaAndroidPlugin().apply {
                isChangingConfigurationsOverride = { false }
            }
            FoliaAndroidPlugin.activeInstance = exitingPlugin
            MediaPlaybackService.activeInstance = stubService
            MediaPlaybackService.actionListener = { _, _, _ -> }

            invokeHandleOnDestroy(exitingPlugin)

            assertTrue("True exit destroy must stop MediaPlaybackService", stubService.isStopping)
            assertEquals(1, stubService.stopSelfCount)
            assertNull(MediaPlaybackService.activeInstance)
            assertNull(FoliaAndroidPlugin.activeInstance)
            assertNull(MediaPlaybackService.actionListener)
        } finally {
            FoliaAndroidPlugin.activeInstance = previousPlugin
            MediaPlaybackService.activeInstance = previousService
            MediaPlaybackService.actionListener = previousListener
        }
    }

    @Test
    fun handleOnDestroyOffloadsExportCacheCleanupOffCallerThreadWhilePreservingActiveSafExport() {
        val cacheDir = tempFolder.newFolder("plugin-destroy-async-cleanup")
        val activeId = AndroidFileExportHelper.generateExportId()
        val staleId = AndroidFileExportHelper.generateExportId()
        val activeFile = AndroidFileExportHelper.stagePendingExportBytes(cacheDir, activeId, byteArrayOf(1, 2, 3))
        val staleFile = AndroidFileExportHelper.stagePendingExportBytes(cacheDir, staleId, byteArrayOf(4, 5, 6))
        // Age stale file past TTL so cleanupStaleExportFiles deletes it.
        staleFile.setLastModified(System.currentTimeMillis() - 48L * 60L * 60L * 1000L)

        val callerThread = Thread.currentThread()
        val cleanupThread = AtomicReference<Thread?>()
        val cleanupDone = CountDownLatch(1)

        val plugin = FoliaAndroidPlugin().apply {
            cacheDirOverride = { cacheDir }
            exportCleanupSubmitOverride = { task ->
                // Submit to a real background thread to verify handleOnDestroy does not run cleanup inline.
                Thread({
                    cleanupThread.set(Thread.currentThread())
                    task.run()
                    cleanupDone.countDown()
                }, "test-export-cleanup-worker").start()
            }
        }
        assertTrue(plugin.tryAcquireExportSlot(activeId))
        assertTrue(plugin.transitionExportPhase(activeId, PluginExportCacheCoordinator.ExportPhase.SAF_LAUNCHED))

        invokeHandleOnDestroy(plugin)

        assertTrue("Background export cleanup should complete", cleanupDone.await(5, TimeUnit.SECONDS))
        assertNotSame("Export cache cleanup must run off caller thread", callerThread, cleanupThread.get())
        assertTrue("Active SAF export file must be preserved across destroy", activeFile.exists())
        assertFalse("Stale export file must be cleaned up asynchronously", staleFile.exists())
    }

    @Suppress("UNCHECKED_CAST")
    private fun attachListenerCall(
        plugin: FoliaAndroidPlugin,
        eventName: String,
    ): CapturingPluginCall {
        val listenerCall = CapturingPluginCall(
            "addListener",
            JSObject().apply { put("eventName", eventName) },
        )
        val field = com.getcapacitor.Plugin::class.java.getDeclaredField("eventListeners").apply {
            isAccessible = true
        }
        val listeners = field.get(plugin) as MutableMap<String, MutableList<PluginCall>>
        listeners.getOrPut(eventName) { mutableListOf() }.add(listenerCall)
        return listenerCall
    }

    @Test
    fun emitSystemThemeChangedDispatchesInlineOnMainQueuesOffMainAndRespectsDestroyGuards() {
        val posted = mutableListOf<Runnable>()
        var onMainThread = true
        val plugin = FoliaAndroidPlugin().apply {
            isOnMainThreadOverride = { onMainThread }
            mainThreadPosterOverride = { posted.add(it) }
            mainThreadClearOverride = {}
        }
        val listenerCall = attachListenerCall(plugin, "systemThemeChanged")
        val lightSnapshot = SystemThemeStateTracker.buildSnapshot(
            mode = NativeThemeMode.LIGHT,
            systemIsDaylight = false,
            seq = 3L,
        )
        val darkSnapshot = SystemThemeStateTracker.buildSnapshot(
            mode = NativeThemeMode.DARK,
            systemIsDaylight = true,
            seq = 4L,
        )
        try {
            // 1) On main thread: dispatches inline without posting to main handler.
            plugin.emitSystemThemeChanged(lightSnapshot)
            assertTrue("Main-thread emit must not enqueue", posted.isEmpty())
            assertEquals(1, listenerCall.resolveCount.get())
            assertEquals("light", listenerCall.resolvedData.get()?.getString("mode"))
            assertEquals(true, listenerCall.resolvedData.get()?.getBoolean("effectiveIsDaylight"))
            assertEquals(3L, listenerCall.resolvedData.get()?.getLong("seq"))

            // 2) Off main thread: enqueues via postToMainHandler and delivers when executed.
            onMainThread = false
            plugin.emitSystemThemeChanged(darkSnapshot)
            assertEquals(1, posted.size)
            assertEquals(1, listenerCall.resolveCount.get())
            posted.removeAt(0).run()
            assertEquals(2, listenerCall.resolveCount.get())
            assertEquals("dark", listenerCall.resolvedData.get()?.getString("mode"))
            assertEquals(false, listenerCall.resolvedData.get()?.getBoolean("effectiveIsDaylight"))
            assertEquals(4L, listenerCall.resolvedData.get()?.getLong("seq"))

            // 3) Enqueued off main thread, then destroyed before delivery: queued runnable is dropped.
            plugin.emitSystemThemeChanged(lightSnapshot)
            assertEquals(1, posted.size)
            invokeHandleOnDestroy(plugin)
            posted.removeAt(0).run()
            assertEquals(2, listenerCall.resolveCount.get())

            // 4) Already destroyed before emit: ignored immediately without enqueueing.
            plugin.emitSystemThemeChanged(darkSnapshot)
            assertTrue("Destroyed plugin must not enqueue theme events", posted.isEmpty())
            assertEquals(2, listenerCall.resolveCount.get())
        } finally {
            if (!plugin.isDestroyed.get()) {
                invokeHandleOnDestroy(plugin)
            }
        }
    }

    @Test
    fun emitExternalIntentDispatchesInlineOnMainQueuesOffMainAndRespectsDestroyGuards() {
        val posted = mutableListOf<Runnable>()
        var onMainThread = true
        val plugin = FoliaAndroidPlugin().apply {
            isOnMainThreadOverride = { onMainThread }
            mainThreadPosterOverride = { posted.add(it) }
            mainThreadClearOverride = {}
        }
        val listenerCall = attachListenerCall(plugin, "externalIntent")
        val firstIntent = ExternalIntentPayload(
            seq = 11L,
            kind = "deeplink",
            action = Intent.ACTION_VIEW,
            route = "search",
            query = "Folia",
        )
        val secondIntent = ExternalIntentPayload(
            seq = 12L,
            kind = "share",
            action = Intent.ACTION_SEND,
            text = "https://example.com/track/42",
        )
        try {
            // 1) On main thread: dispatches inline without enqueueing.
            plugin.emitExternalIntent(firstIntent)
            assertTrue("Main-thread emit must not enqueue", posted.isEmpty())
            assertEquals(1, listenerCall.resolveCount.get())
            assertEquals("deeplink", listenerCall.resolvedData.get()?.getString("kind"))
            assertEquals("search", listenerCall.resolvedData.get()?.getString("route"))
            assertEquals("Folia", listenerCall.resolvedData.get()?.getString("query"))
            assertEquals(11L, listenerCall.resolvedData.get()?.getLong("seq"))

            // 2) Off main thread: enqueues via postToMainHandler and delivers when executed.
            onMainThread = false
            plugin.emitExternalIntent(secondIntent)
            assertEquals(1, posted.size)
            assertEquals(1, listenerCall.resolveCount.get())
            posted.removeAt(0).run()
            assertEquals(2, listenerCall.resolveCount.get())
            assertEquals("share", listenerCall.resolvedData.get()?.getString("kind"))
            assertEquals("https://example.com/track/42", listenerCall.resolvedData.get()?.getString("text"))
            assertEquals(12L, listenerCall.resolvedData.get()?.getLong("seq"))

            // 3) Enqueued off main thread, then destroyed before delivery: queued runnable is dropped.
            plugin.emitExternalIntent(firstIntent)
            assertEquals(1, posted.size)
            invokeHandleOnDestroy(plugin)
            posted.removeAt(0).run()
            assertEquals(2, listenerCall.resolveCount.get())

            // 4) Already destroyed before emit: ignored immediately without enqueueing.
            plugin.emitExternalIntent(secondIntent)
            assertTrue("Destroyed plugin must not enqueue external intent events", posted.isEmpty())
            assertEquals(2, listenerCall.resolveCount.get())
        } finally {
            if (!plugin.isDestroyed.get()) {
                invokeHandleOnDestroy(plugin)
            }
        }
    }

    @Test
    fun modeActionListenerWiresRepeatAndShuffleBufferingLiveDispatchAndClearsOnDestroy() {
        val previousActive = FoliaAndroidPlugin.activeInstance
        val previousActionListener = MediaPlaybackService.actionListener
        val previousSearchListener = MediaPlaybackService.searchActionListener
        val previousModeListener = MediaPlaybackService.modeActionListener
        val previousAudioListener = MediaPlaybackService.audioInterruptionListener
        val previousPending = MediaPlaybackService.pendingResumeCommand
        val previousReady = MediaPlaybackService.frontendBridgeReady

        val plugin = FoliaAndroidPlugin().apply {
            isOnMainThreadOverride = { true }
            mainThreadPosterOverride = { it.run() }
            mainThreadClearOverride = {}
        }
        val mediaActionListenerCall = attachListenerCall(plugin, "mediaAction")
        try {
            MediaPlaybackService.pendingResumeCommand = null
            MediaPlaybackService.frontendBridgeReady = false
            FoliaAndroidPlugin.activeInstance = plugin
            plugin.mediaBridgeHandler.resetStateForLoad()
            plugin.mediaBridgeHandler.registerServiceListeners()

            val modeListener = MediaPlaybackService.modeActionListener
            assertTrue("Expected modeActionListener to be registered", modeListener != null)

            // 1) Unknown mode actions are ignored without buffering or dispatching.
            modeListener!!.invoke("unknownModeAction", "one")
            assertEquals(0, mediaActionListenerCall.resolveCount.get())

            // 2) Before bridge is ready, setRepeatMode via modeActionListener is buffered with trimmed value.
            modeListener.invoke("setRepeatMode", "  all  ")
            assertEquals(0, mediaActionListenerCall.resolveCount.get())
            val readyCall = CapturingPluginCall("notifyMediaBridgeReady")
            plugin.notifyMediaBridgeReady(readyCall)
            assertEquals(1, readyCall.resolveCount.get())
            val pendingObj = readyCall.resolvedData.get()?.getJSObject("pendingAction")
            assertEquals("setRepeatMode", pendingObj?.getString("action"))
            assertEquals("all", pendingObj?.getString("repeatMode"))

            // 3) Once bridge is ready, setRepeatMode and setShuffleMode dispatch directly to mediaAction listeners.
            modeListener.invoke("setRepeatMode", "  one  ")
            assertEquals(1, mediaActionListenerCall.resolveCount.get())
            assertEquals("setRepeatMode", mediaActionListenerCall.resolvedData.get()?.getString("action"))
            assertEquals("one", mediaActionListenerCall.resolvedData.get()?.getString("repeatMode"))

            modeListener.invoke("setShuffleMode", "  all  ")
            assertEquals(2, mediaActionListenerCall.resolveCount.get())
            assertEquals("setShuffleMode", mediaActionListenerCall.resolvedData.get()?.getString("action"))
            assertEquals("all", mediaActionListenerCall.resolvedData.get()?.getString("shuffleMode"))

            // 4) Unknown action while ready is still ignored.
            modeListener.invoke("setPlaybackSpeed", "1.5")
            assertEquals(2, mediaActionListenerCall.resolveCount.get())

            // 5) handleOnDestroy clears MediaPlaybackService.modeActionListener reference.
            invokeHandleOnDestroy(plugin)
            assertNull("handleOnDestroy must detach modeActionListener", MediaPlaybackService.modeActionListener)
        } finally {
            if (!plugin.isDestroyed.get()) {
                invokeHandleOnDestroy(plugin)
            }
            FoliaAndroidPlugin.activeInstance = previousActive
            MediaPlaybackService.actionListener = previousActionListener
            MediaPlaybackService.searchActionListener = previousSearchListener
            MediaPlaybackService.modeActionListener = previousModeListener
            MediaPlaybackService.audioInterruptionListener = previousAudioListener
            MediaPlaybackService.pendingResumeCommand = previousPending
            MediaPlaybackService.frontendBridgeReady = previousReady
        }
    }

    @Test
    fun clearMediaStateSkipsClearBeforeMediaBridgeReadyAndExecutesAfterHandshake() {
        val previousPending = MediaPlaybackService.pendingResumeCommand
        val previousReady = MediaPlaybackService.frontendBridgeReady
        val clearedCount = AtomicInteger(0)
        val plugin = FoliaAndroidPlugin().apply {
            isOnMainThreadOverride = { true }
            mainThreadPosterOverride = { it.run() }
            mainThreadClearOverride = {}
            mediaClearDispatcherOverride = { clearedCount.incrementAndGet() }
        }
        try {
            MediaPlaybackService.pendingResumeCommand = null
            MediaPlaybackService.frontendBridgeReady = false
            plugin.mediaBridgeHandler.resetStateForLoad()
            FoliaAndroidPlugin.setActiveExternalAudioIds(setOf("ext-cold-1"))

            // 1) Before media bridge handshake completes: clearMediaState resolves as no-op and preserves protection.
            assertFalse(plugin.mediaBridgeHandler.isMediaBridgeReady())
            val earlyClearCall = CapturingPluginCall("clearMediaState")
            plugin.clearMediaState(earlyClearCall)
            assertEquals(1, earlyClearCall.resolveCount.get())
            assertEquals(0, clearedCount.get())
            assertEquals(setOf("ext-cold-1"), FoliaAndroidPlugin.activeExternalAudioIdsSnapshot())

            // 2) After notifyMediaBridgeReady: clearMediaState clears external audio protection and dispatches clear.
            val readyCall = CapturingPluginCall("notifyMediaBridgeReady")
            plugin.notifyMediaBridgeReady(readyCall)
            assertEquals(1, readyCall.resolveCount.get())
            assertTrue(plugin.mediaBridgeHandler.isMediaBridgeReady())

            val readyClearCall = CapturingPluginCall("clearMediaState")
            plugin.clearMediaState(readyClearCall)
            assertEquals(1, readyClearCall.resolveCount.get())
            assertEquals(1, clearedCount.get())
            assertTrue(FoliaAndroidPlugin.activeExternalAudioIdsSnapshot().isEmpty())

            // 3) After page reload resets bridge readiness: late clearMediaState is blocked again.
            plugin.resetMediaBridgeForPageReload()
            assertFalse(plugin.mediaBridgeHandler.isMediaBridgeReady())
            FoliaAndroidPlugin.setActiveExternalAudioIds(setOf("ext-reload-1"))
            val postReloadClearCall = CapturingPluginCall("clearMediaState")
            plugin.clearMediaState(postReloadClearCall)
            assertEquals(1, postReloadClearCall.resolveCount.get())
            assertEquals(1, clearedCount.get())
            assertEquals(setOf("ext-reload-1"), FoliaAndroidPlugin.activeExternalAudioIdsSnapshot())
        } finally {
            FoliaAndroidPlugin.clearActiveExternalAudioIds()
            if (!plugin.isDestroyed.get()) {
                invokeHandleOnDestroy(plugin)
            }
            MediaPlaybackService.pendingResumeCommand = previousPending
            MediaPlaybackService.frontendBridgeReady = previousReady
        }
    }

    @Test
    fun distinguishesActivePlayingExternalAudioIdFromFullActiveQueueSnapshot() {
        FoliaAndroidPlugin.clearActiveExternalAudioIds()
        try {
            assertNull(FoliaAndroidPlugin.activePlayingExternalAudioIdSnapshot())
            assertTrue(FoliaAndroidPlugin.activeExternalAudioIdsSnapshot().isEmpty())

            val id1 = "11111111111111111111111111111111"
            val id2 = "22222222222222222222222222222222"
            val id3 = "33333333333333333333333333333333"
            FoliaAndroidPlugin.setActiveExternalAudioIds(listOf(id1, id2, id3))

            assertEquals(id1, FoliaAndroidPlugin.activePlayingExternalAudioIdSnapshot())
            assertEquals(setOf(id1, id2, id3), FoliaAndroidPlugin.activeExternalAudioIdsSnapshot())

            // Switching playback to id2 updates active playing snapshot while preserving full active queue snapshot.
            FoliaAndroidPlugin.updateActiveExternalAudioFromMediaState(
                activeMediaId = "local:android-external-audio:folia-external-audio://staged/$id2",
                queueMediaIds = listOf(
                    "local:android-external-audio:folia-external-audio://staged/$id1",
                    "local:android-external-audio:folia-external-audio://staged/$id2",
                    "local:android-external-audio:folia-external-audio://staged/$id3",
                ),
                queueProvided = true,
            )
            assertEquals(id2, FoliaAndroidPlugin.activePlayingExternalAudioIdSnapshot())
            assertEquals(setOf(id1, id2, id3), FoliaAndroidPlugin.activeExternalAudioIdsSnapshot())

            // Switching active track to a non-external track clears playing snapshot while queue still retains external items.
            FoliaAndroidPlugin.updateActiveExternalAudioFromMediaState(
                activeMediaId = "netease:186016",
                queueMediaIds = listOf(
                    "netease:186016",
                    "local:android-external-audio:folia-external-audio://staged/$id2",
                ),
                queueProvided = true,
            )
            assertNull(FoliaAndroidPlugin.activePlayingExternalAudioIdSnapshot())
            assertEquals(setOf(id1, id2, id3), FoliaAndroidPlugin.activeExternalAudioIdsSnapshot())

            FoliaAndroidPlugin.clearActiveExternalAudioIds()
            assertNull(FoliaAndroidPlugin.activePlayingExternalAudioIdSnapshot())
            assertTrue(FoliaAndroidPlugin.activeExternalAudioIdsSnapshot().isEmpty())
        } finally {
            FoliaAndroidPlugin.clearActiveExternalAudioIds()
        }
    }
}
