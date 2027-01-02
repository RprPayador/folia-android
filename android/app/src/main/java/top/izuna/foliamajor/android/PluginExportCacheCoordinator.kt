package top.izuna.foliamajor.android

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.result.ActivityResult
import androidx.core.content.FileProvider
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import top.izuna.foliamajor.android.local.ExternalAudioStagingStore
import top.izuna.foliamajor.android.media.MediaArtworkCache
import java.io.File
import java.io.OutputStream
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

// 导出与缓存治理协作者：负责直出导出、分段流式导出状态机、过期导出清理、存储统计、缓存清理与 WebView 内存裁剪。
internal class PluginExportCacheCoordinator(
    private val runtime: PluginBridgeRuntime,
    private val activeExternalAudioIdsProvider: () -> Set<String> = {
        PluginMediaBridgeHandler.activeExternalAudioIdsSnapshot()
    },
    var exportCleanupSubmitOverride: ((Runnable) -> Unit)? = null,
    var evictCoverCacheOverride: (() -> Unit)? = null,
    var webViewMemoryTrimOverride: (() -> Unit)? = null,
    var shareUriProviderOverride: ((File) -> Uri?)? = null,
    var openOutputStreamOverride: ((Uri, String?) -> OutputStream?)? = null,
) {
    internal enum class ExportPhase {
        STAGING,
        PENDING_SAF_LAUNCH,
        SAF_LAUNCHED,
        SHARING,
    }
    companion object {
        private val CHROMIUM_WEBVIEW_CACHE_DIRS = setOf(
            "webview",
            "org.chromium.android_webview",
            "cache",
            "code cache",
            "gpucache",
            "grshadercache",
            "graphitedawncache",
            "shadercache",
        )

        private val exportCleanupExecutor: ThreadPoolExecutor = PluginBridgeRuntime.createBoundedExecutor(
            namePrefix = "folia-export-cleanup",
            corePoolSize = 1,
            maxPoolSize = 1,
            queueCapacity = 16,
        )

        fun isChromiumWebViewCacheDirectory(entry: File): Boolean {
            if (!entry.isDirectory) return false
            val normalized = entry.name.trim().lowercase(Locale.US)
            return normalized in CHROMIUM_WEBVIEW_CACHE_DIRS || normalized.startsWith("org.chromium.")
        }

        fun isProtectedCacheDirectory(entry: File): Boolean {
            if (!entry.isDirectory) return false
            if (isChromiumWebViewCacheDirectory(entry)) return true
            val normalized = entry.name.trim().lowercase(Locale.US)
            return normalized == FoliaHttpClients.COVER_CACHE_DIR_NAME.lowercase(Locale.US)
        }

        fun clearAppOwnedCacheDirectory(
            cacheDir: File?,
            activePendingExportIds: Set<String> = emptySet(),
            activeExternalAudioIds: Set<String> = emptySet(),
            nowMs: Long = System.currentTimeMillis(),
            shareProtectionWindowMs: Long = AndroidFileExportHelper.SHARE_PROTECTION_WINDOW_MS,
        ) {
            if (cacheDir == null || !cacheDir.exists()) return
            cacheDir.listFiles()?.forEach { child ->
                if (isProtectedCacheDirectory(child)) {
                    return@forEach
                }
                if (child.isDirectory && child.name == AndroidFileExportHelper.EXPORT_CACHE_SUBDIR) {
                    AndroidFileExportHelper.cleanExportCacheForNativeClear(
                        cacheDir = cacheDir,
                        activePendingExportIds = activePendingExportIds,
                        nowMs = nowMs,
                        shareProtectionWindowMs = shareProtectionWindowMs,
                    )
                } else if (child.isDirectory && child.name == ExternalAudioStagingStore.STAGING_CACHE_SUBDIR) {
                    ExternalAudioStagingStore.cleanStagingCacheForNativeClear(
                        cacheDir = cacheDir,
                        protectedIds = activeExternalAudioIds,
                    )
                } else if (child.isDirectory && child.name == MediaArtworkCache.ARTWORK_CACHE_SUBDIR) {
                    MediaArtworkCache.cleanArtworkCacheForNativeClear(
                        cacheDir = cacheDir,
                        logger = AndroidNativeLogger("MediaArtworkCache"),
                    )
                } else {
                    child.deleteRecursively()
                }
            }
        }

        fun resolveShareExportLaunchSpec(
            fileName: String,
            mimeType: String,
            contentUriString: String,
            hasActivity: Boolean,
            activityIsFinishing: Boolean = false,
            activityIsDestroyed: Boolean = false,
        ): FoliaAndroidPlugin.Companion.ShareExportLaunchSpec {
            val useHostActivity = hasActivity && !activityIsFinishing && !activityIsDestroyed
            val sendFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION
            val chooserFlags = if (useHostActivity) {
                Intent.FLAG_GRANT_READ_URI_PERMISSION
            } else {
                Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK
            }
            return FoliaAndroidPlugin.Companion.ShareExportLaunchSpec(
                fileName = fileName,
                mimeType = mimeType,
                contentUriString = contentUriString,
                clipDataLabel = fileName,
                clipDataUriString = contentUriString,
                sendIntentFlags = sendFlags,
                chooserFlags = chooserFlags,
                useHostActivityContext = useHostActivity,
            )
        }

        fun buildShareExportChooserIntent(
            contentUri: Uri,
            spec: FoliaAndroidPlugin.Companion.ShareExportLaunchSpec,
        ): Intent {
            val sendIntent = Intent(Intent.ACTION_SEND).apply {
                type = spec.mimeType
                putExtra(Intent.EXTRA_STREAM, contentUri)
                putExtra(Intent.EXTRA_TITLE, spec.fileName)
                clipData = ClipData.newRawUri(spec.clipDataLabel, contentUri)
                addFlags(spec.sendIntentFlags)
            }
            val chooserIntent = Intent.createChooser(sendIntent, spec.fileName) ?: sendIntent
            return chooserIntent.apply {
                clipData = ClipData.newRawUri(spec.clipDataLabel, contentUri)
                addFlags(spec.chooserFlags)
            }
        }
    }

    private val exportLock = Any()
    private var activeExportId: String? = null
    private var activeStagedServer: AndroidStagedExportServer? = null
    private var activeExportPhase: ExportPhase? = null

    fun activePendingExportIdsSnapshot(): Set<String> = synchronized(exportLock) {
        activeExportId?.let { setOf(it) } ?: emptySet()
    }

    internal fun activeExportPhaseSnapshot(): ExportPhase? = synchronized(exportLock) {
        activeExportPhase
    }

    internal fun transitionExportPhase(exportId: String, nextPhase: ExportPhase): Boolean = synchronized(exportLock) {
        if (activeExportId != exportId) {
            false
        } else {
            activeExportPhase = nextPhase
            true
        }
    }

    fun tryAcquireExportSlot(exportId: String): Boolean = synchronized(exportLock) {
        if (activeExportId != null) {
            val server = activeStagedServer
            val isStaleClosedUpload = server != null && server.isClosed && !server.isUploadComplete
            if (!isStaleClosedUpload) {
                return false
            }
            activeStagedServer = null
            activeExportId = null
            activeExportPhase = null
        }
        activeExportId = exportId
        activeExportPhase = ExportPhase.STAGING
        true
    }

    fun attachStagedExportServer(
        sessionId: String,
        server: AndroidStagedExportServer,
    ): Boolean = synchronized(exportLock) {
        if (runtime.isDestroyed.get() || activeExportId != sessionId) {
            false
        } else {
            activeStagedServer = server
            activeExportPhase = ExportPhase.STAGING
            true
        }
    }

    fun handleStagedExportServerClosed(sessionId: String, completed: Boolean) {
        if (!completed) {
            releaseExportSlot(sessionId)
        }
    }

    fun resetStagedExportForPageReload() {
        val serverToAbort = synchronized(exportLock) {
            val server = activeStagedServer ?: return@synchronized null
            activeStagedServer = null
            if (activeExportId == server.sessionId) {
                activeExportId = null
                activeExportPhase = null
            }
            server
        }
        serverToAbort?.abort()
    }

    fun releaseExportSlot(exportId: String? = null) {
        val serverToClose = synchronized(exportLock) {
            if (exportId != null && activeExportId != exportId) {
                return
            }
            val server = activeStagedServer
            activeStagedServer = null
            activeExportId = null
            activeExportPhase = null
            server
        }
        serverToClose?.close()
    }

    fun stripPayloadAndBindStagedId(
        callData: JSObject,
        stagedExportId: String,
        safeFileName: String,
        mimeType: String,
    ) {
        callData.remove("data")
        callData.remove("encoding")
        callData.put("stagedExportId", stagedExportId)
        callData.put("fileName", safeFileName)
        callData.put("mimeType", mimeType)
    }

    fun scheduleExportCacheCleanup(
        cacheDir: File,
        activePendingExportIds: Set<String>,
    ) {
        val task = Runnable {
            try {
                AndroidFileExportHelper.cleanupStaleExportFiles(
                    cacheDir = cacheDir,
                    activePendingExportIds = activePendingExportIds,
                )
            } catch (err: Exception) {
                runtime.logWarn("scheduleExportCacheCleanup", "Best-effort export cache cleanup failed", err)
            }
        }
        val override = exportCleanupSubmitOverride
        if (override != null) {
            override.invoke(task)
            return
        }
        try {
            exportCleanupExecutor.execute(task)
        } catch (err: RejectedExecutionException) {
            runtime.logWarn("scheduleExportCacheCleanup", "Export cleanup executor saturated; skipping cleanup", err)
        }
    }

    /** 销毁时中止未完成上传服务、仅在已拉起 SAF 阶段保留导出占位，其余阶段主动清理临时文件并释放槽位。 */
    fun handleOnDestroy() {
        val serverToAbort: AndroidStagedExportServer?
        val exportIdToDelete: String?
        val preservedActiveIds: Set<String>
        synchronized(exportLock) {
            val server = activeStagedServer
            activeStagedServer = null
            val currentExportId = activeExportId
            val currentPhase = activeExportPhase
            if (server != null) {
                // Upload was still open before SAF launch: abort its pending file and release slot.
                if (currentExportId == server.sessionId) {
                    activeExportId = null
                    activeExportPhase = null
                }
                serverToAbort = server
                exportIdToDelete = server.sessionId
                preservedActiveIds = emptySet()
            } else if (currentExportId != null && currentPhase == ExportPhase.SAF_LAUNCHED) {
                // Keep active SAF pending export file on disk in case Activity is recreated.
                serverToAbort = null
                exportIdToDelete = null
                preservedActiveIds = setOf(currentExportId)
            } else {
                // STAGING / PENDING_SAF_LAUNCH / SHARING (or idle): release slot and delete temp file.
                activeExportId = null
                activeExportPhase = null
                serverToAbort = null
                exportIdToDelete = currentExportId
                preservedActiveIds = emptySet()
            }
        }
        serverToAbort?.abort()
        val safeCacheDir = runtime.resolveCacheDir()
        if (safeCacheDir != null) {
            if (exportIdToDelete != null) {
                AndroidFileExportHelper.deletePendingExportFile(safeCacheDir, exportIdToDelete)
            }
            scheduleExportCacheCleanup(
                cacheDir = safeCacheDir,
                activePendingExportIds = preservedActiveIds,
            )
        }
    }

    fun beginStagedExport(call: PluginCall) {
        val expectedBytes = call.data.optLong("expectedBytes", -1L)
        if (expectedBytes > AndroidFileExportHelper.MAX_EXPORT_PAYLOAD_BYTES) {
            runtime.resolveFailedPayload(
                call = call,
                operation = "beginStagedExport",
                reason = "payload-too-large",
                message = "Export file exceeds the ${AndroidFileExportHelper.MAX_EXPORT_PAYLOAD_BYTES / (1024 * 1024)} MiB Android limit",
                respectDestroyed = false,
            )
            return
        }

        val sessionId = AndroidFileExportHelper.generateExportId(16)
        if (!tryAcquireExportSlot(sessionId)) {
            runtime.resolveFailedPayload(
                call = call,
                operation = "beginStagedExport",
                reason = "export-in-progress",
                message = "Another file export is already in progress",
                respectDestroyed = false,
            )
            return
        }

        val cacheDir = runtime.resolveCacheDir()
        if (cacheDir == null) {
            releaseExportSlot(sessionId)
            runtime.resolveFailedPayload(
                call = call,
                operation = "beginStagedExport",
                reason = "write-failed",
                message = "Android cache directory is unavailable",
                respectDestroyed = false,
            )
            return
        }

        runtime.submitBackgroundTask(
            onRejected = {
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, sessionId)
                releaseExportSlot(sessionId)
                runtime.resolveFailedPayload(
                    call = call,
                    operation = "beginStagedExport",
                    reason = "write-failed",
                    message = "Android export executor is unavailable",
                    respectDestroyed = false,
                )
            },
        ) {
            var server: AndroidStagedExportServer? = null
            try {
                AndroidFileExportHelper.cleanupStaleExportFiles(
                    cacheDir = cacheDir,
                    activePendingExportIds = activePendingExportIdsSnapshot(),
                )
                val created = AndroidStagedExportServer(
                    cacheDir = cacheDir,
                    sessionId = sessionId,
                    onSessionClosed = { closedSessionId, completed ->
                        handleStagedExportServerClosed(closedSessionId, completed)
                    },
                    logger = AndroidNativeLogger("AndroidStagedExportServer"),
                )
                server = created
                val registered = attachStagedExportServer(sessionId, created)
                if (!registered) {
                    created.abort()
                    releaseExportSlot(sessionId)
                    runtime.resolveFailedPayload(
                        call = call,
                        operation = "beginStagedExport",
                        reason = "write-failed",
                        message = "Export session was cancelled before start",
                        respectDestroyed = false,
                    )
                    return@submitBackgroundTask
                }

                val started = runtime.submitStagedExportTask(
                    onRejected = {
                        created.abort()
                        releaseExportSlot(sessionId)
                        runtime.resolveFailedPayload(
                            call = call,
                            operation = "beginStagedExport",
                            reason = "write-failed",
                            message = "Android export executor is unavailable",
                            respectDestroyed = true,
                        )
                    },
                ) {
                    created.start { runnable -> runnable.run() }
                }
                if (!started) {
                    return@submitBackgroundTask
                }

                call.resolve(JSObject().apply {
                    put("status", "ready")
                    put("sessionId", created.sessionId)
                    put("uploadUrl", created.uploadUrl)
                    put("token", created.token)
                    put("maxBytes", created.maxBytes)
                })
            } catch (err: Exception) {
                server?.abort()
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, sessionId)
                releaseExportSlot(sessionId)
                runtime.resolveFailedPayload(
                    call = call,
                    operation = "beginStagedExport",
                    reason = "write-failed",
                    message = err.message ?: "Failed to initialize staged export",
                    err = err,
                    respectDestroyed = false,
                )
            }
        }
    }

    fun commitStagedExport(call: PluginCall) {
        val sessionId = call.getString("sessionId")?.trim().orEmpty()
        val safeFileName = AndroidFileExportHelper.sanitizeExportFileName(call.getString("fileName"))
        val mimeType = AndroidFileExportHelper.normalizeMimeType(call.getString("mimeType"))

        if (!AndroidFileExportHelper.isValidExportId(sessionId)) {
            runtime.resolveFailedPayload(
                call = call,
                operation = "commitStagedExport",
                reason = "missing-payload",
                message = "Invalid staged export session",
                respectDestroyed = false,
            )
            return
        }

        val serverToClose = synchronized(exportLock) {
            if (activeExportId != sessionId) {
                null
            } else {
                val server = activeStagedServer
                activeStagedServer = null
                server
            }
        }
        serverToClose?.close()

        val cacheDir = runtime.resolveCacheDir()
        if (cacheDir == null) {
            releaseExportSlot(sessionId)
            runtime.resolveFailedPayload(
                call = call,
                operation = "commitStagedExport",
                reason = "write-failed",
                message = "Android cache directory is unavailable",
                respectDestroyed = false,
            )
            return
        }

        val pendingFile = AndroidFileExportHelper.pendingExportFile(cacheDir, sessionId)
        if (!pendingFile.isFile) {
            AndroidFileExportHelper.deletePendingExportFile(cacheDir, sessionId)
            releaseExportSlot(sessionId)
            runtime.resolveFailedPayload(
                call = call,
                operation = "commitStagedExport",
                reason = "missing-payload",
                message = "Staged export payload is missing",
                respectDestroyed = false,
            )
            return
        }

        stripPayloadAndBindStagedId(call.data, sessionId, safeFileName, mimeType)
        launchSafOrShareFallback(call, sessionId, safeFileName, mimeType)
    }

    fun abortStagedExport(call: PluginCall) {
        val sessionId = call.getString("sessionId")?.trim().orEmpty()
        val serverToAbort = synchronized(exportLock) {
            val server = activeStagedServer
            if (server != null && (sessionId.isEmpty() || server.sessionId == sessionId)) {
                activeStagedServer = null
                if (activeExportId == server.sessionId) {
                    activeExportId = null
                    activeExportPhase = null
                }
                server
            } else {
                if (sessionId.isNotEmpty() && activeExportId == sessionId) {
                    activeExportId = null
                    activeExportPhase = null
                }
                null
            }
        }
        serverToAbort?.abort()
        val cacheDir = runtime.resolveCacheDir()
        if (AndroidFileExportHelper.isValidExportId(sessionId)) {
            AndroidFileExportHelper.deletePendingExportFile(cacheDir, sessionId)
        }
        call.resolve(JSObject().apply {
            put("aborted", true)
        })
    }

    fun exportFile(call: PluginCall) {
        val safeFileName = AndroidFileExportHelper.sanitizeExportFileName(call.getString("fileName"))
        val mimeType = AndroidFileExportHelper.normalizeMimeType(call.getString("mimeType"))
        val encoding = call.getString("encoding")?.trim()?.lowercase() ?: "utf8"
        val data = call.getString("data")

        if (data == null) {
            runtime.resolveFailedPayload(
                call = call,
                operation = "exportFile",
                reason = "missing-payload",
                message = "Export payload is missing",
                respectDestroyed = false,
            )
            return
        }
        if (encoding != "utf8" && encoding != "base64") {
            runtime.resolveFailedPayload(
                call = call,
                operation = "exportFile",
                reason = "invalid-encoding",
                message = "Unsupported export encoding: $encoding",
                respectDestroyed = false,
            )
            return
        }
        if (encoding == "base64") {
            val estimated = AndroidFileExportHelper.estimateDecodedByteLength(data, encoding)
            if (estimated > AndroidFileExportHelper.MAX_EXPORT_PAYLOAD_BYTES) {
                runtime.resolveFailedPayload(
                    call = call,
                    operation = "exportFile",
                    reason = "payload-too-large",
                    message = "Export file exceeds the ${AndroidFileExportHelper.MAX_EXPORT_PAYLOAD_BYTES / (1024 * 1024)} MiB Android limit",
                    respectDestroyed = false,
                )
                return
            }
        } else if (data.length.toLong() > AndroidFileExportHelper.MAX_EXPORT_PAYLOAD_BYTES) {
            runtime.resolveFailedPayload(
                call = call,
                operation = "exportFile",
                reason = "payload-too-large",
                message = "Export file exceeds the ${AndroidFileExportHelper.MAX_EXPORT_PAYLOAD_BYTES / (1024 * 1024)} MiB Android limit",
                respectDestroyed = false,
            )
            return
        }

        val exportId = AndroidFileExportHelper.generateExportId(16)
        if (!tryAcquireExportSlot(exportId)) {
            runtime.resolveFailedPayload(
                call = call,
                operation = "exportFile",
                reason = "export-in-progress",
                message = "Another file export is already in progress",
                respectDestroyed = false,
            )
            return
        }

        val cacheDir = runtime.resolveCacheDir()
        if (cacheDir == null) {
            releaseExportSlot(exportId)
            runtime.resolveFailedPayload(
                call = call,
                operation = "exportFile",
                reason = "write-failed",
                message = "Android cache directory is unavailable",
                respectDestroyed = false,
            )
            return
        }

        runtime.submitBackgroundTask(
            onRejected = {
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, exportId)
                releaseExportSlot(exportId)
                runtime.resolveFailedPayload(
                    call = call,
                    operation = "exportFile",
                    reason = "write-failed",
                    message = "Android export executor is unavailable",
                    respectDestroyed = false,
                )
            },
        ) {
            try {
                AndroidFileExportHelper.cleanupStaleExportFiles(
                    cacheDir = cacheDir,
                    activePendingExportIds = activePendingExportIdsSnapshot(),
                )
                AndroidFileExportHelper.stagePendingExportPayload(cacheDir, exportId, data, encoding)
                stripPayloadAndBindStagedId(call.data, exportId, safeFileName, mimeType)
                launchSafOrShareFallback(call, exportId, safeFileName, mimeType)
            } catch (err: AndroidFileExportHelper.PayloadTooLargeException) {
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, exportId)
                releaseExportSlot(exportId)
                runtime.resolveFailedPayload(
                    call = call,
                    operation = "exportFile",
                    reason = "payload-too-large",
                    message = err.message ?: "Export payload too large",
                    err = err,
                    isWarning = true,
                    respectDestroyed = false,
                )
            } catch (err: IllegalArgumentException) {
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, exportId)
                releaseExportSlot(exportId)
                runtime.resolveFailedPayload(
                    call = call,
                    operation = "exportFile",
                    reason = "invalid-payload",
                    message = err.message ?: "Invalid export payload",
                    err = err,
                    isWarning = true,
                    respectDestroyed = false,
                )
            } catch (err: Exception) {
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, exportId)
                releaseExportSlot(exportId)
                runtime.resolveFailedPayload(
                    call = call,
                    operation = "exportFile",
                    reason = "write-failed",
                    message = err.message ?: "Failed to stage exported file",
                    err = err,
                    respectDestroyed = false,
                )
            }
        }
    }

    private fun launchSafOrShareFallback(
        call: PluginCall,
        exportId: String,
        safeFileName: String,
        mimeType: String,
    ) {
        val settled = AtomicBoolean(false)
        val cleanupDropped: () -> Unit = {
            if (settled.compareAndSet(false, true)) {
                AndroidFileExportHelper.deletePendingExportFile(runtime.resolveCacheDir(), exportId)
                releaseExportSlot(exportId)
                runtime.resolveFailedPayload(
                    call = call,
                    operation = "launchSafOrShareFallback",
                    reason = "picker-failed",
                    message = "Plugin destroyed before opening save picker",
                    respectDestroyed = false,
                )
            }
        }
        if (runtime.isDestroyed.get() || !transitionExportPhase(exportId, ExportPhase.PENDING_SAF_LAUNCH)) {
            cleanupDropped()
            return
        }
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = mimeType
            putExtra(Intent.EXTRA_TITLE, safeFileName)
        }
        runtime.runOnMainThread(
            onDestroyed = cleanupDropped,
        ) {
            if (!transitionExportPhase(exportId, ExportPhase.SAF_LAUNCHED)) {
                cleanupDropped()
                return@runOnMainThread
            }
            try {
                runtime.launchActivityForResult(call, intent, "handleExportFileResult")
            } catch (err: ActivityNotFoundException) {
                runtime.logWarn("launchSafOrShareFallback", "ACTION_CREATE_DOCUMENT unavailable; falling back to share sheet", err)
                transitionExportPhase(exportId, ExportPhase.SHARING)
                shareStagedExportFile(call, exportId, safeFileName, mimeType)
            } catch (err: Exception) {
                if (settled.compareAndSet(false, true)) {
                    AndroidFileExportHelper.deletePendingExportFile(runtime.resolveCacheDir(), exportId)
                    releaseExportSlot(exportId)
                    runtime.resolveFailedPayload(
                        call = call,
                        operation = "launchSafOrShareFallback",
                        reason = "picker-failed",
                        message = err.message ?: "Failed to open Android save picker",
                        err = err,
                        respectDestroyed = false,
                    )
                }
            }
        }
    }

    private fun openExportOutputStream(targetUri: Uri): OutputStream? {
        val openStream: (String?) -> OutputStream? = openOutputStreamOverride?.let { override ->
            { mode -> override.invoke(targetUri, mode) }
        } ?: run {
            val resolver = runtime.requireContext().contentResolver
            { mode ->
                if (mode != null) {
                    resolver.openOutputStream(targetUri, mode)
                } else {
                    resolver.openOutputStream(targetUri)
                }
            }
        }
        return try {
            openStream("wt")
        } catch (err: Exception) {
            runtime.logWarn("handleExportFileResult", "openOutputStream(wt) failed; retrying default mode", err)
            null
        } ?: openStream(null)
    }

    private fun deleteStagedShareFile(staged: File) {
        runCatching { staged.delete() }
        val sessionDir = staged.parentFile
        if (sessionDir != null && sessionDir.isDirectory && sessionDir.list().isNullOrEmpty()) {
            runCatching { sessionDir.delete() }
        }
    }

    fun handleExportFileResult(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val stagedExportId = call.getString("stagedExportId")
        val cacheDir = runtime.resolveCacheDir()
        val targetUri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || targetUri == null) {
            AndroidFileExportHelper.deletePendingExportFile(cacheDir, stagedExportId)
            releaseExportSlot(stagedExportId)
            call.resolve(JSObject().apply {
                put("status", "cancelled")
            })
            return
        }

        if (cacheDir == null || !AndroidFileExportHelper.isValidExportId(stagedExportId)) {
            AndroidFileExportHelper.deletePendingExportFile(cacheDir, stagedExportId)
            releaseExportSlot(stagedExportId)
            runtime.resolveFailedPayload(
                call = call,
                operation = "handleExportFileResult",
                reason = "missing-payload",
                message = "Export payload is missing",
                respectDestroyed = false,
            )
            return
        }

        val exportId = stagedExportId!!
        runtime.submitBackgroundTask(
            onRejected = {
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, exportId)
                releaseExportSlot(exportId)
                runtime.resolveFailedPayload(
                    call = call,
                    operation = "handleExportFileResult",
                    reason = "write-failed",
                    message = "Android export executor is unavailable",
                    respectDestroyed = false,
                )
            },
        ) {
            try {
                val pendingFile = AndroidFileExportHelper.pendingExportFile(cacheDir, exportId)
                if (!pendingFile.isFile) {
                    runtime.resolveFailedPayload(
                        call = call,
                        operation = "handleExportFileResult",
                        reason = "missing-payload",
                        message = "Staged export payload is missing",
                        respectDestroyed = false,
                    )
                    return@submitBackgroundTask
                }
                val outputStream = openExportOutputStream(targetUri)
                if (outputStream == null) {
                    runtime.resolveFailedPayload(
                        call = call,
                        operation = "handleExportFileResult",
                        reason = "open-stream-failed",
                        message = "Could not open destination file for writing",
                    )
                    return@submitBackgroundTask
                }
                val bytesWritten = outputStream.use { out ->
                    AndroidFileExportHelper.copyFileToStream(pendingFile, out)
                }
                runtime.safeResolve(
                    call,
                    JSObject().apply {
                        put("status", "saved")
                        put("uri", targetUri.toString())
                        put("bytesWritten", bytesWritten)
                    },
                    "handleExportFileResult",
                )
            } catch (err: AndroidFileExportHelper.PayloadTooLargeException) {
                runtime.resolveFailedPayload(
                    call = call,
                    operation = "handleExportFileResult",
                    reason = "payload-too-large",
                    message = err.message ?: "Export payload too large",
                    err = err,
                    isWarning = true,
                )
            } catch (err: IllegalArgumentException) {
                runtime.resolveFailedPayload(
                    call = call,
                    operation = "handleExportFileResult",
                    reason = "invalid-payload",
                    message = err.message ?: "Invalid export payload",
                    err = err,
                    isWarning = true,
                )
            } catch (err: Exception) {
                runtime.resolveFailedPayload(
                    call = call,
                    operation = "handleExportFileResult",
                    reason = "write-failed",
                    message = err.message ?: "Failed to write exported file",
                    err = err,
                )
            } finally {
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, exportId)
                releaseExportSlot(exportId)
            }
        }
    }

    private fun shareStagedExportFile(
        call: PluginCall,
        exportId: String,
        fileName: String,
        mimeType: String,
    ) {
        val settled = AtomicBoolean(false)
        transitionExportPhase(exportId, ExportPhase.SHARING)
        val cacheDir = runtime.resolveCacheDir()
        if (cacheDir == null) {
            releaseExportSlot(exportId)
            if (settled.compareAndSet(false, true)) {
                runtime.resolveFailedPayload(
                    call = call,
                    operation = "shareStagedExportFile",
                    reason = "write-failed",
                    message = "Android cache directory is unavailable",
                    respectDestroyed = false,
                )
            }
            return
        }

        runtime.submitBackgroundTask(
            onRejected = {
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, exportId)
                releaseExportSlot(exportId)
                if (settled.compareAndSet(false, true)) {
                    runtime.resolveFailedPayload(
                        call = call,
                        operation = "shareStagedExportFile",
                        reason = "write-failed",
                        message = "Android export executor is unavailable",
                        respectDestroyed = false,
                    )
                }
            },
        ) {
            var stagedFile: File? = null
            try {
                val pendingFile = AndroidFileExportHelper.pendingExportFile(cacheDir, exportId)
                val staged = AndroidFileExportHelper.movePendingToShareExportFile(
                    cacheDir = cacheDir,
                    pendingFile = pendingFile,
                    fileName = fileName,
                    exportId = exportId,
                )
                stagedFile = staged
                val bytesWritten = staged.length()
                val uriOverride = shareUriProviderOverride
                val contentUri: Uri? = if (uriOverride != null) {
                    uriOverride.invoke(staged)
                } else {
                    val ctx = runtime.requireContext()
                    FileProvider.getUriForFile(
                        ctx,
                        "${ctx.packageName}.fileprovider",
                        staged,
                    )
                }
                val cleanupDropped: () -> Unit = {
                    if (settled.compareAndSet(false, true)) {
                        AndroidFileExportHelper.deletePendingExportFile(cacheDir, exportId)
                        deleteStagedShareFile(staged)
                        releaseExportSlot(exportId)
                        runtime.resolveFailedPayload(
                            call = call,
                            operation = "shareStagedExportFile",
                            reason = "share-failed",
                            message = "Plugin destroyed before opening share sheet",
                            respectDestroyed = false,
                        )
                    }
                }
                runtime.runOnMainThread(
                    onDestroyed = cleanupDropped,
                ) {
                    try {
                        val resolvedUri = contentUri
                            ?: throw IllegalStateException("Failed to build share content URI")
                        val hostActivity = runtime.resolveActivity()
                        val launchActivity = hostActivity?.takeIf { !it.isFinishing && !it.isDestroyed }
                        val spec = resolveShareExportLaunchSpec(
                            fileName = fileName,
                            mimeType = mimeType,
                            contentUriString = resolvedUri.toString(),
                            hasActivity = hostActivity != null,
                            activityIsFinishing = hostActivity?.isFinishing ?: false,
                            activityIsDestroyed = hostActivity?.isDestroyed ?: false,
                        )
                        val chooser = buildShareExportChooserIntent(resolvedUri, spec)
                        val startOverride = runtime.startActivityOverride
                        if (startOverride != null) {
                            startOverride.invoke(chooser)
                        } else {
                            val launchContext: Context = if (spec.useHostActivityContext && launchActivity != null) {
                                launchActivity
                            } else {
                                runtime.requireContext()
                            }
                            launchContext.startActivity(chooser)
                        }
                        if (settled.compareAndSet(false, true)) {
                            runtime.safeResolve(
                                call,
                                JSObject().apply {
                                    put("status", "saved")
                                    put("uri", resolvedUri.toString())
                                    put("bytesWritten", bytesWritten)
                                },
                                "shareStagedExportFile",
                            )
                        }
                    } catch (err: Exception) {
                        deleteStagedShareFile(staged)
                        if (settled.compareAndSet(false, true)) {
                            runtime.resolveFailedPayload(
                                call = call,
                                operation = "shareStagedExportFile",
                                reason = "share-failed",
                                message = err.message ?: "Failed to share exported file",
                                err = err,
                                respectDestroyed = false,
                            )
                        }
                    } finally {
                        releaseExportSlot(exportId)
                    }
                }
            } catch (err: AndroidFileExportHelper.PayloadTooLargeException) {
                stagedFile?.let { deleteStagedShareFile(it) }
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, exportId)
                releaseExportSlot(exportId)
                if (settled.compareAndSet(false, true)) {
                    runtime.resolveFailedPayload(
                        call = call,
                        operation = "shareStagedExportFile",
                        reason = "payload-too-large",
                        message = err.message ?: "Export payload too large",
                        err = err,
                        isWarning = true,
                        respectDestroyed = false,
                    )
                }
            } catch (err: Exception) {
                stagedFile?.let { deleteStagedShareFile(it) }
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, exportId)
                releaseExportSlot(exportId)
                if (settled.compareAndSet(false, true)) {
                    runtime.resolveFailedPayload(
                        call = call,
                        operation = "shareStagedExportFile",
                        reason = "write-failed",
                        message = err.message ?: "Failed to stage exported file",
                        err = err,
                        respectDestroyed = false,
                    )
                }
            }
        }
    }

    private fun directorySizeBytes(dir: File?): Long {
        if (dir == null || !dir.exists()) return 0L
        var total = 0L
        val stack = ArrayDeque<File>()
        stack.add(dir)
        while (stack.isNotEmpty()) {
            val current = stack.removeLast()
            val children = current.listFiles() ?: continue
            for (child in children) {
                if (child.isDirectory) {
                    stack.add(child)
                } else {
                    total += child.length()
                }
            }
        }
        return total
    }

    private fun buildStorageInfoPayload(): JSObject = JSObject().apply {
        val cacheDir = runtime.resolveCacheDir()
        val filesDir = runtime.resolveFilesDir()
        put("cacheBytes", directorySizeBytes(cacheDir))
        put("filesBytes", directorySizeBytes(filesDir))
        put("cachePath", cacheDir?.absolutePath ?: "")
        put("filesPath", filesDir?.absolutePath ?: "")
    }

    fun getStorageInfo(call: PluginCall) {
        runtime.submitBackgroundTask(
            onRejected = { call.reject("Plugin destroyed before inspecting Android storage") },
        ) {
            try {
                runtime.safeResolve(call, buildStorageInfoPayload(), "getStorageInfo")
            } catch (err: Exception) {
                runtime.safeReject(call, "Failed to inspect Android storage", err, "getStorageInfo")
            }
        }
    }

    fun clearNativeCache(call: PluginCall) {
        runtime.submitBackgroundTask(
            onRejected = { call.reject("Plugin destroyed before clearing Android cache") },
        ) {
            try {
                val evictOverride = evictCoverCacheOverride
                if (evictOverride != null) {
                    evictOverride.invoke()
                } else {
                    FoliaHttpClients.evictCoverCache(runtime.requireContext())
                }
                val bridge = runtime.resolveBridge()
                val act = bridge?.activity
                if (act != null && !act.isFinishing && !act.isDestroyed && bridge.webView != null) {
                    val latch = CountDownLatch(1)
                    act.runOnUiThread {
                        try {
                            bridge.webView?.clearCache(true)
                        } catch (err: Exception) {
                            runtime.logWarn("clearNativeCache", "Best-effort WebView cache clear failed", err)
                        } finally {
                            latch.countDown()
                        }
                    }
                    try {
                        latch.await(1_500L, TimeUnit.MILLISECONDS)
                    } catch (err: InterruptedException) {
                        runtime.logWarn("clearNativeCache", "Interrupted while waiting for WebView cache clear", err)
                        Thread.currentThread().interrupt()
                    }
                }
                clearAppOwnedCacheDirectory(
                    cacheDir = runtime.resolveCacheDir(),
                    activePendingExportIds = activePendingExportIdsSnapshot(),
                    activeExternalAudioIds = activeExternalAudioIdsProvider(),
                )
                runtime.safeResolve(call, buildStorageInfoPayload(), "clearNativeCache")
            } catch (err: Exception) {
                runtime.safeReject(call, "Failed to clear Android cache directory", err, "clearNativeCache")
            }
        }
    }

    /**
     * Trims WebView's in-memory Blink/Skia resource cache (includeDiskFiles = false) and notifies
     * registered ComponentCallbacks2 listeners with TRIM_MEMORY_MODERATE.
     */
    fun trimWebViewMemory(call: PluginCall) {
        runtime.submitBackgroundTask {
            FoliaHttpClients.evictIdleConnections()
        }
        val trimOverride = webViewMemoryTrimOverride
        if (trimOverride != null) {
            trimOverride.invoke()
        } else {
            val act = runtime.resolveActivity()
            act?.runOnUiThread {
                try {
                    runtime.resolveBridge()?.webView?.clearCache(false)
                } catch (err: Exception) {
                    runtime.logWarn("trimWebViewMemory", "Best-effort WebView RAM cache trim failed", err)
                }
                try {
                    @Suppress("DEPRECATION")
                    act.application?.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_MODERATE)
                } catch (err: Exception) {
                    runtime.logWarn("trimWebViewMemory", "Best-effort moderate memory-pressure signal failed", err)
                }
            }
        }
        call.resolve()
    }
}
