package top.izuna.foliamajor.android

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.net.Uri
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import top.izuna.foliamajor.android.ai.AiProxyRequest
import top.izuna.foliamajor.android.ai.AndroidAiHttpProxy
import top.izuna.foliamajor.android.ai.AndroidKeystoreSecretStore
import top.izuna.foliamajor.android.ai.InMemoryAesGcmCipher
import top.izuna.foliamajor.android.ai.KeyValueStorage
import top.izuna.foliamajor.android.local.SafDirectoryInfo
import top.izuna.foliamajor.android.local.SafLocalLibraryClient
import top.izuna.foliamajor.android.local.SafScanResult
import top.izuna.foliamajor.android.source.AndroidSourceHttpProxy
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import java.io.IOException
import java.util.concurrent.CancellationException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.KeyGenerator

// PluginBridgeRuntime 与 6 个业务域协作者独立构造注入、结构化日志及双错误契约的 JVM 单元测试。
class PluginBridgeRuntimeAndCoordinatorsTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private data class LogRecord(
        val level: String,
        val tag: String,
        val message: String,
    )

    private class CapturingPluginCall(
        methodName: String,
        data: JSObject = JSObject(),
        private val throwOnResolve: Boolean = false,
        private val throwOnReject: Boolean = false,
    ) : PluginCall(null, "FoliaAndroid", "cb-unit", methodName, data) {
        val resolvedLatch = CountDownLatch(1)
        val rejectedLatch = CountDownLatch(1)
        val resolveCount = AtomicInteger(0)
        val rejectCount = AtomicInteger(0)
        val resolvedData = AtomicReference<JSObject?>()
        val rejectedMessage = AtomicReference<String?>()

        override fun resolve() {
            if (throwOnResolve) throw IllegalStateException("bridge already torn down")
            resolveCount.incrementAndGet()
            resolvedLatch.countDown()
        }

        override fun resolve(data: JSObject?) {
            if (throwOnResolve) throw IllegalStateException("bridge already torn down")
            resolveCount.incrementAndGet()
            resolvedData.set(data)
            resolvedLatch.countDown()
        }

        override fun reject(msg: String?) {
            if (throwOnReject) throw IllegalStateException("bridge already torn down")
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
            rejectedLatch.countDown()
        }

        override fun reject(msg: String?, ex: Exception?) {
            if (throwOnReject) throw IllegalStateException("bridge already torn down")
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
            rejectedLatch.countDown()
        }
    }

    private class FailingStorage(private val failureMessage: String) : KeyValueStorage {
        override fun getString(key: String): String? = throw IOException(failureMessage)
        override fun putString(key: String, value: String) = throw IOException(failureMessage)
        override fun remove(key: String) = throw IOException(failureMessage)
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

    private fun newCipher(): InMemoryAesGcmCipher {
        val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        return InMemoryAesGcmCipher(key)
    }

    private fun newRuntime(
        logs: CopyOnWriteArrayList<LogRecord>,
        notifyListenersInvoker: (String, JSObject, Boolean) -> Unit = { _, _, _ -> },
    ): PluginBridgeRuntime = PluginBridgeRuntime(
        notifyListenersInvoker = notifyListenersInvoker,
        warnLogger = { tag, message -> logs.add(LogRecord("W", tag, message)) },
        errorLogger = { tag, message -> logs.add(LogRecord("E", tag, message)) },
    ).apply {
        isOnMainThreadOverride = { true }
        mainThreadPosterOverride = { it.run() }
    }

    @Test
    fun runtimeStructuredLoggingFormatsPrefixAndDoesNotLeakExceptionSecretMessage() {
        val logs = CopyOnWriteArrayList<LogRecord>()
        val runtime = newRuntime(logs)
        try {
            val secretToken = "sk-live-super-secret-9999"
            runtime.logWarn("oauthCallback", "Ignored malformed callback", IllegalArgumentException("token=$secretToken"))
            runtime.logError("aiHttpRequest", "Proxy failed", IOException("Bearer $secretToken"))

            assertEquals(2, logs.size)
            assertEquals("W", logs[0].level)
            assertEquals(PluginBridgeRuntime.TAG, logs[0].tag)
            assertEquals(
                "[FoliaAndroidPlugin] [oauthCallback] Ignored malformed callback (IllegalArgumentException)",
                logs[0].message,
            )
            assertFalse(logs[0].message.contains(secretToken))

            assertEquals("E", logs[1].level)
            assertEquals(
                "[FoliaAndroidPlugin] [aiHttpRequest] Proxy failed (IOException)",
                logs[1].message,
            )
            assertFalse(logs[1].message.contains(secretToken))
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun runtimeDualErrorContractsResolveFailedPayloadAndSafeReject() {
        val logs = CopyOnWriteArrayList<LogRecord>()
        val runtime = newRuntime(logs)
        try {
            // Contract A: resolveFailedPayload -> { status: "failed", reason, message, ...extras }
            val exportCall = CapturingPluginCall("exportFile")
            runtime.resolveFailedPayload(
                call = exportCall,
                operation = "exportFile",
                reason = "write-failed",
                message = "Disk full",
                err = IOException("ENOSPC"),
            ) {
                put("persisted", false)
            }
            assertEquals(1, exportCall.resolveCount.get())
            assertEquals(0, exportCall.rejectCount.get())
            val resolved = exportCall.resolvedData.get()
            assertNotNull(resolved)
            assertEquals("failed", resolved?.getString("status"))
            assertEquals("write-failed", resolved?.getString("reason"))
            assertEquals("Disk full", resolved?.getString("message"))
            assertEquals(false, resolved?.getBoolean("persisted"))
            assertTrue(logs.any { it.level == "E" && it.message.contains("[exportFile]") && it.message.contains("IOException") })

            // Contract B: safeReject logs error and rejects standard method
            val standardCall = CapturingPluginCall("getAppInfo")
            runtime.safeReject(standardCall, "Failed to read package info", IllegalStateException("boom"), "getAppInfo")
            assertEquals(1, standardCall.rejectCount.get())
            assertEquals("Failed to read package info", standardCall.rejectedMessage.get())
            assertTrue(logs.any { it.level == "E" && it.message.contains("[getAppInfo]") && it.message.contains("IllegalStateException") })

            // Teardown exceptions during resolve/reject are logged as warnings, never silently swallowed
            val throwingResolveCall = CapturingPluginCall("test", throwOnResolve = true)
            runtime.safeResolve(throwingResolveCall, JSObject(), "testResolve")
            assertTrue(logs.any { it.level == "W" && it.message.contains("[testResolve]") })

            val throwingRejectCall = CapturingPluginCall("test", throwOnReject = true)
            runtime.safeReject(throwingRejectCall, "err", null, "testReject")
            assertTrue(logs.any { it.level == "W" && it.message.contains("[testReject]") && it.message.contains("IllegalStateException") })
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun runtimeDispatchWebViewEventLogsListenerFailuresInsteadOfSwallowing() {
        val logs = CopyOnWriteArrayList<LogRecord>()
        val runtime = newRuntime(
            logs = logs,
            notifyListenersInvoker = { _, _, _ -> throw RuntimeException("listener registry torn down") },
        )
        try {
            runtime.dispatchWebViewEvent(
                operation = "emitBackgroundState",
                eventName = "appBackgroundChanged",
                payload = JSObject().put("background", true),
                script = "window.dispatchEvent(new CustomEvent('test'))",
            )
            assertTrue(
                logs.any {
                    it.level == "W" &&
                        it.message.contains("[emitBackgroundState]") &&
                        it.message.contains("appBackgroundChanged") &&
                        it.message.contains("RuntimeException")
                },
            )
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun aiBridgeHandlerConstructorInjectionWorksAndScrubsApiKeyFromErrorLogs() {
        val logs = CopyOnWriteArrayList<LogRecord>()
        val runtime = newRuntime(logs)
        try {
            val secretApiKey = "AIzaSy-very-sensitive-key-12345"
            val failingStore = AndroidKeystoreSecretStore(
                storage = FailingStorage("keystore write failed for $secretApiKey"),
                cipher = newCipher(),
            )
            val handler = PluginAiBridgeHandler(runtime = runtime, aiSecretStoreOverride = failingStore)

            val saveCall = CapturingPluginCall(
                "saveAiApiKey",
                JSObject().apply {
                    put("keyName", "GEMINI_API_KEY")
                    put("apiKey", secretApiKey)
                },
            )
            handler.saveAiApiKey(saveCall)
            assertTrue(saveCall.rejectedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("Failed to encrypt and save AI API key", saveCall.rejectedMessage.get())
            assertTrue(logs.any { it.level == "E" && it.message.contains("[saveAiApiKey]") && it.message.contains("IOException") })
            assertTrue(logs.none { it.message.contains(secretApiKey) })
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun safLibraryHandlerConstructorInjectionPreservesContractsAndLogsFailures() {
        val logs = CopyOnWriteArrayList<LogRecord>()
        val runtime = newRuntime(logs).apply {
            startActivityForResultOverride = { _, _, _ -> throw ActivityNotFoundException("no document tree activity") }
        }
        val fakeClient = object : SafLocalLibraryClient {
            override fun persistTreePermission(treeUri: Uri): Boolean = true
            override fun resolveTreeDisplayName(treeUri: Uri): String = "Music"
            override fun listAuthorizedDirectories(): List<SafDirectoryInfo> = throw IOException("storage error")
            override fun checkTreePermission(treeUriString: String): SafDirectoryInfo =
                SafDirectoryInfo(treeUriString, "Music", true)
            override fun releaseTreePermission(treeUriString: String): Boolean = true
            override fun scanTree(
                treeUriString: String,
                rootFolderNameOverride: String?,
                ignoredFolderPaths: Set<String>,
                knownSignatures: Map<String, String>,
                isCancelled: () -> Boolean,
                onProgress: (completed: Int, total: Int, folderName: String) -> Unit,
            ): SafScanResult = throw CancellationException("cancelled by user")
        }
        val handler = PluginSafLibraryHandler(runtime = runtime, safLocalLibraryOverride = fakeClient)
        try {
            // Contract A: pickLocalDirectory -> failed payload + warn log
            val pickCall = CapturingPluginCall("pickLocalDirectory")
            handler.pickLocalDirectory(pickCall)
            assertEquals(1, pickCall.resolveCount.get())
            assertEquals("failed", pickCall.resolvedData.get()?.getString("status"))
            assertEquals("picker-unavailable", pickCall.resolvedData.get()?.getString("reason"))
            assertTrue(logs.any { it.level == "W" && it.message.contains("[pickLocalDirectory]") && it.message.contains("ActivityNotFoundException") })

            // Contract B: listLocalDirectories -> reject + error log
            val listCall = CapturingPluginCall("listLocalDirectories")
            handler.listLocalDirectories(listCall)
            assertTrue(listCall.rejectedLatch.await(5, TimeUnit.SECONDS))
            assertTrue(logs.any { it.level == "E" && it.message.contains("[listLocalDirectories]") && it.message.contains("IOException") })

            // CancellationException -> warn log + reject
            val scanCall = CapturingPluginCall("scanLocalDirectory", JSObject().put("treeUri", "content://tree/music"))
            handler.scanLocalDirectory(scanCall)
            assertTrue(scanCall.rejectedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("Local directory scan cancelled", scanCall.rejectedMessage.get())
            assertTrue(logs.any { it.level == "W" && it.message.contains("[scanLocalDirectory]") && it.message.contains("CancellationException") })
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun systemBridgeHandlerLogsFallbacksAndScrubsSensitiveUrlAndClipboard() {
        val logs = CopyOnWriteArrayList<LogRecord>()
        val launchedIntents = ArrayList<Intent>()
        val runtime = newRuntime(logs).apply {
            packageNameOverride = "top.izuna.foliamajor.android"
            startActivityOverride = { intent ->
                launchedIntents.add(intent)
                if (launchedIntents.size == 1) {
                    throw ActivityNotFoundException("vendor removed battery settings")
                }
            }
        }
        val sensitiveQuery = "https://example.com/auth?access_token=secret-token-xyz"
        val handler = PluginSystemBridgeHandler(
            runtime = runtime,
            uriParserOverride = { throw IllegalArgumentException("bad uri: $sensitiveQuery") },
            clipboardReadOverride = { throw SecurityException("clipboard denied for secret-clipboard-text") },
        )
        try {
            val urlCall = CapturingPluginCall("openExternalUrl", JSObject().put("url", sensitiveQuery))
            handler.openExternalUrl(urlCall)
            assertEquals(1, urlCall.rejectCount.get())
            assertTrue(logs.any { it.level == "W" && it.message.contains("[openExternalUrl]") && it.message.contains("IllegalArgumentException") })
            assertTrue(logs.none { it.message.contains("secret-token-xyz") })

            val settingsCall = CapturingPluginCall("openAppSettings", JSObject().put("target", "battery"))
            handler.openAppSettings(settingsCall)
            assertEquals(1, settingsCall.resolveCount.get())
            assertEquals(2, launchedIntents.size)
            assertTrue(logs.any { it.level == "W" && it.message.contains("[openAppSettings]") && it.message.contains("ActivityNotFoundException") })

            val clipCall = CapturingPluginCall("readClipboardText")
            handler.readClipboardText(clipCall)
            assertEquals(1, clipCall.rejectCount.get())
            assertTrue(logs.any { it.level == "E" && it.message.contains("[readClipboardText]") && it.message.contains("SecurityException") })
            assertTrue(logs.none { it.message.contains("secret-clipboard-text") })
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun exportAndSourceAndMediaCoordinatorsLogUnexpectedFailuresWithDirectDi() {
        val logs = CopyOnWriteArrayList<LogRecord>()
        val cacheDir = tempFolder.newFolder("coord-cache")
        val runtime = newRuntime(logs).apply {
            cacheDirOverride = { cacheDir }
            packageInfoOverride = { pkg -> throw RuntimeException("pm failed for $pkg") }
        }
        try {
            // Export coordinator: beginStagedExport oversize resolves failed payload (Contract A)
            val exportCoordinator = PluginExportCacheCoordinator(runtime = runtime)
            val oversizeCall = CapturingPluginCall(
                "beginStagedExport",
                JSObject().put("expectedBytes", AndroidFileExportHelper.MAX_EXPORT_PAYLOAD_BYTES + 1L),
            )
            exportCoordinator.beginStagedExport(oversizeCall)
            assertEquals(1, oversizeCall.resolveCount.get())
            assertEquals("payload-too-large", oversizeCall.resolvedData.get()?.getString("reason"))

            // SourceAuth coordinator: getSourceExternalApps logs warn on package lookup failure, saveSourceCookie scrubs cookie
            val secretCookie = "oauth_token=super-secret-cookie-value"
            val sourceStore = AndroidSourceSecretStore(
                storage = FailingStorage("failed storing $secretCookie"),
                cipher = newCipher(),
            )
            val sourceProxy = AndroidSourceHttpProxy(secretStore = AndroidSourceSecretStore(InMemoryStorage(), newCipher()))
            val sourceCoordinator = PluginSourceAuthCoordinator(
                runtime = runtime,
                sourceSecretStoreOverride = sourceStore,
                sourceHttpProxyOverride = sourceProxy,
            )
            val appsCall = CapturingPluginCall("getSourceExternalApps")
            sourceCoordinator.getSourceExternalApps(appsCall)
            assertTrue(appsCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertTrue(logs.any { it.level == "W" && it.message.contains("[isPackageInstalled]") && it.message.contains("RuntimeException") })

            val cookieCall = CapturingPluginCall(
                "saveSourceCookie",
                JSObject().apply {
                    put("sourceId", "bandcamp")
                    put("cookie", secretCookie)
                },
            )
            sourceCoordinator.saveSourceCookie(cookieCall)
            assertTrue(cookieCall.rejectedLatch.await(5, TimeUnit.SECONDS))
            assertTrue(logs.any { it.level == "E" && it.message.contains("[saveSourceCookie:bandcamp]") && it.message.contains("IOException") })
            assertTrue(logs.none { it.message.contains(secretCookie) })

            // Media handler: updateMediaState failure logs error and rejects
            val mediaHandler = PluginMediaBridgeHandler(
                runtime = runtime,
                mediaStateDispatcherOverride = { throw IllegalStateException("service bind failed") },
            )
            val mediaCall = CapturingPluginCall("updateMediaState", JSObject().put("title", "Song"))
            mediaHandler.updateMediaState(mediaCall)
            assertEquals(1, mediaCall.rejectCount.get())
            assertTrue(logs.any { it.level == "E" && it.message.contains("[updateMediaState]") && it.message.contains("IllegalStateException") })
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun submitToExecutorCatchesUncaughtRuntimeExceptionsAndSettlesPluginCall() {
        val logs = CopyOnWriteArrayList<LogRecord>()
        val runtime = newRuntime(logs)
        try {
            val netCall = CapturingPluginCall("aiHttpRequest")
            assertTrue(
                runtime.submitNetworkTask(netCall, "Network worker failed") {
                    throw IllegalArgumentException("Unexpected HTTP header char")
                },
            )
            assertTrue(netCall.rejectedLatch.await(5, TimeUnit.SECONDS))
            assertEquals(1, netCall.rejectCount.get())
            assertEquals("Network worker failed", netCall.rejectedMessage.get())
            assertTrue(logs.any { it.level == "E" && it.message.contains("[submitNetworkTask]") && it.message.contains("IllegalArgumentException") })

            val ioCall = CapturingPluginCall("getAppInfo")
            assertTrue(
                runtime.submitIoTask(ioCall, "IO worker failed") {
                    throw IllegalStateException("Unexpected IO crash")
                },
            )
            assertTrue(ioCall.rejectedLatch.await(5, TimeUnit.SECONDS))
            assertEquals(1, ioCall.rejectCount.get())
            assertEquals("IO worker failed", ioCall.rejectedMessage.get())
            assertTrue(logs.any { it.level == "E" && it.message.contains("[submitIoTask]") && it.message.contains("IllegalStateException") })
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun aiBridgeHandlerRejectsInvalidKeyAndGuardsUnexpectedProxyExceptionWithRedaction() {
        val logs = CopyOnWriteArrayList<LogRecord>()
        val runtime = newRuntime(logs)
        try {
            val store = AndroidKeystoreSecretStore(InMemoryStorage(), newCipher())
            val secretDraft = "sk-draft-leak-check-998877"
            val explodingProxy = AndroidAiHttpProxy(
                secretStore = store,
                baseClient = okhttp3.OkHttpClient.Builder()
                    .addInterceptor {
                        throw RuntimeException("Internal proxy failure for $secretDraft")
                    }
                    .build(),
            )
            val handler = PluginAiBridgeHandler(
                runtime = runtime,
                aiSecretStoreOverride = store,
                aiHttpProxyOverride = explodingProxy,
            )

            // 1. saveAiApiKey rejects invalid characters without leaking the secret.
            val badKey = "sk-invalid-\u200B-中文"
            val saveCall = CapturingPluginCall(
                "saveAiApiKey",
                JSObject().apply {
                    put("keyName", "OPENAI_API_KEY")
                    put("apiKey", badKey)
                },
            )
            handler.saveAiApiKey(saveCall)
            assertTrue(saveCall.rejectedLatch.await(5, TimeUnit.SECONDS))
            assertFalse(saveCall.rejectedMessage.get().orEmpty().contains(badKey))
            assertTrue(logs.none { it.message.contains(badKey) })

            // 2. aiHttpRequest resolves structured redacted error even when interceptor throws RuntimeException.
            val reqCall = CapturingPluginCall(
                "aiHttpRequest",
                JSObject().apply {
                    put("method", "POST")
                    put("url", "https://api.openai.com/v1/chat/completions")
                    put("authSlot", "OPENAI_API_KEY")
                    put("authScheme", "bearer")
                    put("draftApiKey", secretDraft)
                },
            )
            handler.aiHttpRequest(reqCall)
            assertTrue(reqCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            val payload = reqCall.resolvedData.get()
            assertNotNull(payload)
            assertEquals(false, payload?.getBoolean("ok"))
            assertFalse(payload?.getString("errorMessage").orEmpty().contains(secretDraft))
            assertTrue(payload?.getString("errorMessage").orEmpty().contains("[REDACTED]"))
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun runtimeMainThreadHelpersCheckHostActivityLivenessAndSettleOnDestroy() {
        val logs = CopyOnWriteArrayList<LogRecord>()
        val appContext = object : ContextWrapper(null) {
            override fun getApplicationContext(): Context = this
        }
        val finishingFlag = AtomicReference(false)
        val destroyedFlag = AtomicReference(false)
        val fakeActivity = object : Activity() {
            override fun isFinishing(): Boolean = finishingFlag.get()
            override fun isDestroyed(): Boolean = destroyedFlag.get()
            override fun getApplicationContext(): Context = appContext
        }

        val posted = CopyOnWriteArrayList<Runnable>()
        val runtime = PluginBridgeRuntime(
            contextProvider = { fakeActivity },
            activityProvider = { fakeActivity },
            warnLogger = { tag, message -> logs.add(LogRecord("W", tag, message)) },
            errorLogger = { tag, message -> logs.add(LogRecord("E", tag, message)) },
        ).apply {
            isOnMainThreadOverride = { false }
            mainThreadPosterOverride = { posted.add(it) }
            mainThreadClearOverride = {}
        }

        try {
            // 1. Live host Activity is returned by resolveLiveActivity and resolveLaunchContext.
            assertSame(fakeActivity, runtime.resolveLiveActivity())
            assertSame(fakeActivity, runtime.resolveLaunchContext())

            // 2. When host Activity is finishing or destroyed, resolveLaunchContext falls back to applicationContext.
            finishingFlag.set(true)
            assertNull(runtime.resolveLiveActivity())
            assertSame(appContext, runtime.resolveLaunchContext())

            finishingFlag.set(false)
            destroyedFlag.set(true)
            assertNull(runtime.resolveLiveActivity())
            assertSame(appContext, runtime.resolveLaunchContext())

            // 3. Pending runOnMainThread(onDestroyed, block) is deterministically settled once when destroyed & cleared.
            val blockRuns = AtomicInteger(0)
            val destroyRuns = AtomicInteger(0)
            runtime.runOnMainThread(
                onDestroyed = { destroyRuns.incrementAndGet() },
                block = { blockRuns.incrementAndGet() },
            )
            assertEquals(1, posted.size)
            assertEquals(0, blockRuns.get())
            assertEquals(0, destroyRuns.get())

            runtime.markDestroyed()
            runtime.clearMainHandlerCallbacks()
            assertEquals(0, blockRuns.get())
            assertEquals(1, destroyRuns.get())

            // Even if a stale runnable executes later, neither block nor onDestroyed runs again.
            posted.forEach { it.run() }
            assertEquals(0, blockRuns.get())
            assertEquals(1, destroyRuns.get())

            // 4. clearMainHandlerCallbacks drains pending callbacks even before isDestroyed is set,
            // guaranteeing mutual exclusion and at-most-once execution.
            runtime.markLoaded()
            posted.clear()
            val clearedBlockRuns = AtomicInteger(0)
            val clearedDropRuns = AtomicInteger(0)
            runtime.runOnMainThread(
                onDestroyed = { clearedDropRuns.incrementAndGet() },
                block = { clearedBlockRuns.incrementAndGet() },
            )
            assertEquals(1, posted.size)
            runtime.clearMainHandlerCallbacks()
            assertEquals(0, clearedBlockRuns.get())
            assertEquals(1, clearedDropRuns.get())
            posted.forEach { it.run() }
            assertEquals(0, clearedBlockRuns.get())
            assertEquals(1, clearedDropRuns.get())
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun exportCoordinatorCleansUpTempFileSlotAndCallWhenDestroyedBeforeSafOrShareMainThreadRuns() {
        val logs = CopyOnWriteArrayList<LogRecord>()
        val cacheDir = tempFolder.newFolder("export-destroy-race")
        val posted = CopyOnWriteArrayList<Runnable>()
        val queuedLatch = CountDownLatch(1)
        val runtime = PluginBridgeRuntime(
            warnLogger = { tag, message -> logs.add(LogRecord("W", tag, message)) },
            errorLogger = { tag, message -> logs.add(LogRecord("E", tag, message)) },
        ).apply {
            cacheDirOverride = { cacheDir }
            isOnMainThreadOverride = { false }
            mainThreadPosterOverride = { runnable ->
                posted.add(runnable)
                queuedLatch.countDown()
            }
            mainThreadClearOverride = {}
        }
        val coordinator = PluginExportCacheCoordinator(runtime = runtime).apply {
            exportCleanupSubmitOverride = { it.run() }
        }
        try {
            // 1. Direct exportFile destroyed while launchSafOrShareFallback is queued on main thread.
            val exportCall = CapturingPluginCall(
                "exportFile",
                JSObject().apply {
                    put("fileName", "backup.json")
                    put("mimeType", "application/json")
                    put("encoding", "utf8")
                    put("data", """{"hello":"world"}""")
                },
            )
            coordinator.exportFile(exportCall)
            assertTrue("Expected SAF launch runnable to be posted", queuedLatch.await(5, TimeUnit.SECONDS))
            val exportId = exportCall.data.getString("stagedExportId")
            assertNotNull(exportId)
            val pendingFile = AndroidFileExportHelper.pendingExportFile(cacheDir, exportId!!)
            assertTrue("Pending file should exist before destroy", pendingFile.isFile)
            assertEquals(PluginExportCacheCoordinator.ExportPhase.PENDING_SAF_LAUNCH, coordinator.activeExportPhaseSnapshot())

            // Simulate FoliaAndroidPlugin.handleOnDestroy sequence.
            runtime.markDestroyed()
            coordinator.handleOnDestroy()
            runtime.clearMainHandlerCallbacks()

            assertTrue("Pending export call must be settled on destroy", exportCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals(1, exportCall.resolveCount.get())
            assertEquals("failed", exportCall.resolvedData.get()?.getString("status"))
            assertEquals("picker-failed", exportCall.resolvedData.get()?.getString("reason"))
            assertFalse("Pending file must be deleted when destroyed before SAF launch", pendingFile.exists())
            assertTrue("Export slot must be released on destroy", coordinator.activePendingExportIdsSnapshot().isEmpty())
            assertNull(coordinator.activeExportPhaseSnapshot())
        } finally {
            runtime.shutdownExecutors()
        }

        // 2. Share fallback destroyed while shareStagedExportFile is queued on main thread.
        val sharePosted = CopyOnWriteArrayList<Runnable>()
        val shareQueuedLatch = CountDownLatch(1)
        val shareRuntime = PluginBridgeRuntime(
            warnLogger = { tag, message -> logs.add(LogRecord("W", tag, message)) },
            errorLogger = { tag, message -> logs.add(LogRecord("E", tag, message)) },
        ).apply {
            cacheDirOverride = { cacheDir }
            isOnMainThreadOverride = { false }
            mainThreadPosterOverride = { runnable ->
                sharePosted.add(runnable)
                if (sharePosted.size == 1) {
                    // Run SAF launch immediately so it throws ActivityNotFoundException and enters shareStagedExportFile.
                    runnable.run()
                } else {
                    shareQueuedLatch.countDown()
                }
            }
            mainThreadClearOverride = {}
            startActivityForResultOverride = { _, _, _ -> throw ActivityNotFoundException("No SAF picker") }
        }
        val stagedShareFileRef = AtomicReference<java.io.File?>()
        val shareCoordinator = PluginExportCacheCoordinator(
            runtime = shareRuntime,
            shareUriProviderOverride = { file ->
                stagedShareFileRef.set(file)
                null
            },
        ).apply {
            exportCleanupSubmitOverride = { it.run() }
        }
        try {
            val shareCall = CapturingPluginCall(
                "exportFile",
                JSObject().apply {
                    put("fileName", "share-fallback.json")
                    put("mimeType", "application/json")
                    put("encoding", "utf8")
                    put("data", """{"share":true}""")
                },
            )
            shareCoordinator.exportFile(shareCall)
            assertTrue("Expected share sheet runnable to be posted", shareQueuedLatch.await(5, TimeUnit.SECONDS))
            val stagedShareFile = stagedShareFileRef.get()
            assertNotNull("Expected staged share file before destroy", stagedShareFile)
            assertTrue(stagedShareFile!!.isFile)
            assertEquals(PluginExportCacheCoordinator.ExportPhase.SHARING, shareCoordinator.activeExportPhaseSnapshot())

            shareRuntime.markDestroyed()
            shareCoordinator.handleOnDestroy()
            shareRuntime.clearMainHandlerCallbacks()

            assertTrue("Share fallback call must be settled on destroy", shareCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals(1, shareCall.resolveCount.get())
            assertEquals("failed", shareCall.resolvedData.get()?.getString("status"))
            assertEquals("share-failed", shareCall.resolvedData.get()?.getString("reason"))
            assertFalse("Staged share file must be deleted when destroyed before share sheet opens", stagedShareFile.exists())
            assertTrue("Export slot must be released on share destroy", shareCoordinator.activePendingExportIdsSnapshot().isEmpty())
            assertNull(shareCoordinator.activeExportPhaseSnapshot())
        } finally {
            shareRuntime.shutdownExecutors()
        }
    }

    @Test
    fun sourceAuthCoordinatorBroadcastsSignedOutEventWithMonotonicSeqOnSoundCloudAuthCleared() {
        val logs = CopyOnWriteArrayList<LogRecord>()
        val emitted = CopyOnWriteArrayList<Triple<String, JSObject, Boolean>>()
        val runtime = newRuntime(
            logs = logs,
            notifyListenersInvoker = { eventName, payload, retain ->
                emitted.add(Triple(eventName, payload, retain))
            },
        )
        try {
            val coordinator = PluginSourceAuthCoordinator(
                runtime = runtime,
                sourceSecretStoreOverride = AndroidSourceSecretStore(InMemoryStorage(), newCipher()),
            )
            coordinator.handleSoundCloudAuthCleared()
            coordinator.handleSoundCloudAuthCleared()

            assertEquals(2, emitted.size)
            assertEquals("sourceAuthChanged", emitted[0].first)
            assertEquals("soundcloud", emitted[0].second.getString("sourceId"))
            assertFalse(emitted[0].second.getBoolean("authenticated"))
            assertTrue(emitted[0].third)

            val seq1 = emitted[0].second.getLong("seq")
            val seq2 = emitted[1].second.getLong("seq")
            assertTrue("Expected strictly increasing seq, got $seq1 -> $seq2", seq2 > seq1)

            // Destroyed runtime must not emit further events.
            runtime.isDestroyed.set(true)
            coordinator.handleSoundCloudAuthCleared()
            assertEquals(2, emitted.size)
        } finally {
            runtime.shutdownExecutors()
        }
    }
}
