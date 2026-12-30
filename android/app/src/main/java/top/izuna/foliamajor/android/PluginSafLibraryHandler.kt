package top.izuna.foliamajor.android

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import org.json.JSONObject
import top.izuna.foliamajor.android.local.AndroidSafLocalLibrary
import top.izuna.foliamajor.android.local.SafLocalLibraryClient
import java.util.concurrent.CancellationException

// SAF 本地曲库域协作者：负责目录选择结果处理、持久化权限校验与释放，以及本地曲库递归扫描与进度派发。
internal class PluginSafLibraryHandler(
    private val runtime: PluginBridgeRuntime,
    var safLocalLibraryOverride: SafLocalLibraryClient? = null,
) {
    companion object {
        const val LOCAL_SCAN_PROGRESS_BROWSER_EVENT = "folia-android-local-scan-progress"

        fun buildLocalScanProgressDispatchScript(
            active: Boolean,
            folderName: String,
            completedSongs: Int,
            totalSongs: Int,
        ): String {
            val detail = JSONObject().apply {
                put("active", active)
                put("folderName", folderName)
                put("completedSongs", completedSongs)
                put("totalSongs", totalSongs)
            }
            return "(function(){window.dispatchEvent(new CustomEvent('$LOCAL_SCAN_PROGRESS_BROWSER_EVENT',{detail:$detail}));})();"
        }
    }

    private val safLocalLibrary: AndroidSafLocalLibrary by lazy {
        AndroidSafLocalLibrary(runtime.requireContext().applicationContext)
    }

    private fun resolveSafLocalLibrary(): SafLocalLibraryClient = safLocalLibraryOverride ?: safLocalLibrary

    fun emitLocalScanProgress(active: Boolean, folderName: String, completedSongs: Int, totalSongs: Int) {
        if (runtime.isDestroyed.get()) return
        val payload = JSObject().apply {
            put("active", active)
            put("folderName", folderName)
            put("completedSongs", completedSongs)
            put("totalSongs", totalSongs)
        }
        val script = buildLocalScanProgressDispatchScript(active, folderName, completedSongs, totalSongs)
        runtime.dispatchWebViewEvent(
            operation = "emitLocalScanProgress",
            eventName = "localLibraryScanProgress",
            payload = payload,
            script = script,
            retainUntilConsumed = false,
        )
    }

    fun pickLocalDirectory(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PREFIX_URI_PERMISSION,
            )
        }
        runtime.launchActivityForResultOnMainThread(
            call = call,
            intent = intent,
            callbackName = "handlePickLocalDirectoryResult",
            onDestroyed = {
                runtime.resolveFailedPayload(
                    call = call,
                    operation = "pickLocalDirectory",
                    reason = "picker-failed",
                    message = "Plugin destroyed before opening Android folder picker",
                    isWarning = true,
                    respectDestroyed = false,
                )
            },
            onError = { err ->
                if (err is ActivityNotFoundException) {
                    runtime.resolveFailedPayload(
                        call = call,
                        operation = "pickLocalDirectory",
                        reason = "picker-unavailable",
                        message = "Android document tree picker is unavailable on this device",
                        err = err,
                        isWarning = true,
                    )
                } else {
                    runtime.resolveFailedPayload(
                        call = call,
                        operation = "pickLocalDirectory",
                        reason = "picker-failed",
                        message = err.message ?: "Failed to open Android folder picker",
                        err = err,
                    )
                }
            },
        )
    }

    fun handlePickLocalDirectoryResult(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val treeUri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || treeUri == null) {
            runtime.safeResolve(
                call,
                JSObject().apply {
                    put("status", "cancelled")
                },
                "handlePickLocalDirectoryResult",
            )
            return
        }
        runtime.submitIoTask(call = call, rejectedMessage = "Plugin is destroyed") {
            try {
                val library = resolveSafLocalLibrary()
                val persisted = library.persistTreePermission(treeUri)
                if (!persisted) {
                    runtime.resolveFailedPayload(
                        call = call,
                        operation = "handlePickLocalDirectoryResult",
                        reason = "persist-failed",
                        message = "Android did not grant persistable folder permission",
                    ) {
                        put("persisted", false)
                    }
                    return@submitIoTask
                }
                val displayName = library.resolveTreeDisplayName(treeUri)
                runtime.safeResolve(
                    call,
                    JSObject().apply {
                        put("status", "selected")
                        put("treeUri", treeUri.toString())
                        put("displayName", displayName)
                        put("persisted", true)
                    },
                    "handlePickLocalDirectoryResult",
                )
            } catch (err: Exception) {
                runtime.resolveFailedPayload(
                    call = call,
                    operation = "handlePickLocalDirectoryResult",
                    reason = "persist-failed",
                    message = err.message ?: "Failed to persist folder permission",
                    err = err,
                ) {
                    put("persisted", false)
                }
            }
        }
    }

    fun listLocalDirectories(call: PluginCall) {
        runtime.submitIoTask(call = call, rejectedMessage = "Plugin is destroyed") {
            try {
                val dirs = resolveSafLocalLibrary().listAuthorizedDirectories()
                val arr = JSArray()
                for (dir in dirs) {
                    arr.put(JSObject().apply {
                        put("treeUri", dir.treeUri)
                        put("displayName", dir.displayName)
                        put("readable", dir.readable)
                    })
                }
                runtime.safeResolve(
                    call,
                    JSObject().apply {
                        put("directories", arr)
                    },
                    "listLocalDirectories",
                )
            } catch (err: Exception) {
                runtime.safeReject(call, "Failed to list authorized local directories", err, "listLocalDirectories")
            }
        }
    }

    fun checkLocalDirectoryPermission(call: PluginCall) {
        val treeUri = call.getString("treeUri")?.trim().orEmpty()
        if (treeUri.isEmpty()) {
            runtime.safeResolve(
                call,
                JSObject().apply {
                    put("granted", false)
                    put("readable", false)
                    put("displayName", "")
                },
                "checkLocalDirectoryPermission",
            )
            return
        }
        runtime.submitIoTask(call = call, rejectedMessage = "Plugin is destroyed") {
            try {
                val info = resolveSafLocalLibrary().checkTreePermission(treeUri)
                runtime.safeResolve(
                    call,
                    JSObject().apply {
                        put("granted", info.readable)
                        put("readable", info.readable)
                        put("displayName", info.displayName)
                    },
                    "checkLocalDirectoryPermission",
                )
            } catch (err: Exception) {
                runtime.safeReject(call, "Failed to check local directory permission", err, "checkLocalDirectoryPermission")
            }
        }
    }

    fun releaseLocalDirectory(call: PluginCall) {
        val treeUri = call.getString("treeUri")?.trim().orEmpty()
        if (treeUri.isEmpty()) {
            runtime.safeResolve(call, JSObject().apply { put("released", false) }, "releaseLocalDirectory")
            return
        }
        runtime.submitIoTask(call = call, rejectedMessage = "Plugin is destroyed") {
            try {
                val released = resolveSafLocalLibrary().releaseTreePermission(treeUri)
                runtime.safeResolve(call, JSObject().apply { put("released", released) }, "releaseLocalDirectory")
            } catch (err: Exception) {
                runtime.safeReject(call, "Failed to release local directory permission", err, "releaseLocalDirectory")
            }
        }
    }

    fun scanLocalDirectory(call: PluginCall) {
        val treeUri = call.getString("treeUri")?.trim().orEmpty()
        if (treeUri.isEmpty()) {
            runtime.safeReject(call, "treeUri is required", operation = "scanLocalDirectory")
            return
        }
        val rootFolderName = call.getString("rootFolderName")?.trim()
        val ignoredFolderPaths = LinkedHashSet<String>()
        val rawIgnored = call.getArray("ignoredFolderPaths")
        if (rawIgnored != null) {
            for (i in 0 until rawIgnored.length()) {
                val path = rawIgnored.optString(i, "").trim()
                if (path.isNotEmpty()) ignoredFolderPaths.add(path)
            }
        }
        val knownSignatures = LinkedHashMap<String, String>()
        val rawKnown = call.getObject("knownSignatures")
        if (rawKnown != null) {
            val keys = rawKnown.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                val value = rawKnown.optString(key, "")
                if (value.isNotEmpty()) knownSignatures[key] = value
            }
        }

        runtime.submitSafScanTask(call = call, rejectedMessage = "Plugin is destroyed") {
            var activeFolder = rootFolderName.orEmpty()
            var lastCompleted = 0
            var lastTotal = 0
            try {
                val result = resolveSafLocalLibrary().scanTree(
                    treeUriString = treeUri,
                    rootFolderNameOverride = rootFolderName,
                    ignoredFolderPaths = ignoredFolderPaths,
                    knownSignatures = knownSignatures,
                    isCancelled = { runtime.isDestroyed.get() || Thread.currentThread().isInterrupted },
                ) { completed, total, folder ->
                    activeFolder = folder
                    lastCompleted = completed
                    lastTotal = total
                    emitLocalScanProgress(true, folder, completed, total)
                }
                if (runtime.isDestroyed.get()) return@submitSafScanTask
                emitLocalScanProgress(false, result.rootFolderName, result.audioTracks.size, result.audioTracks.size)

                val filesArr = JSArray()
                for (file in result.files) {
                    filesArr.put(JSObject().apply {
                        put("name", file.name)
                        put("relativePath", file.relativePath)
                        put("kind", file.kind)
                        put("size", file.size)
                        put("lastModified", file.lastModified)
                        put("documentUri", file.documentUri)
                        put("mimeType", file.mimeType)
                    })
                }

                val tracksArr = JSArray()
                for (track in result.audioTracks) {
                    tracksArr.put(JSObject().apply {
                        put("documentUri", track.documentUri)
                        put("fileName", track.fileName)
                        put("folderName", track.folderName)
                        put("relativePath", track.relativePath)
                        put("size", track.size)
                        put("lastModified", track.lastModified)
                        put("mimeType", track.mimeType)
                        put("reused", track.reused)
                        put("durationMs", track.durationMs)
                        put("bitrate", track.bitrate)
                        if (track.title != null) put("title", track.title)
                        if (track.artist != null) put("artist", track.artist)
                        if (track.albumArtist != null) put("albumArtist", track.albumArtist)
                        if (track.album != null) put("album", track.album)
                        if (track.trackNumber != null) put("trackNumber", track.trackNumber)
                        if (track.discNumber != null) put("discNumber", track.discNumber)
                        if (track.hasEmbeddedCover != null) put("hasEmbeddedCover", track.hasEmbeddedCover)
                    })
                }

                val lyricsArr = JSArray()
                for (lyric in result.lyrics) {
                    lyricsArr.put(JSObject().apply {
                        put("name", lyric.name)
                        put("relativePath", lyric.relativePath)
                        put("kind", lyric.kind)
                        put("size", lyric.size)
                        put("lastModified", lyric.lastModified)
                        put("documentUri", lyric.documentUri)
                    })
                }

                val coversArr = JSArray()
                for (cover in result.covers) {
                    coversArr.put(JSObject().apply {
                        put("name", cover.name)
                        put("relativePath", cover.relativePath)
                        put("folderName", cover.folderName)
                        put("size", cover.size)
                        put("lastModified", cover.lastModified)
                        put("documentUri", cover.documentUri)
                        put("mimeType", cover.mimeType)
                    })
                }

                val unreadableArr = JSArray()
                for (path in result.unreadablePaths) {
                    unreadableArr.put(path)
                }

                runtime.safeResolve(
                    call,
                    JSObject().apply {
                        put("treeUri", result.treeUri)
                        put("rootFolderName", result.rootFolderName)
                        put("relevantFileCount", result.relevantFileCount)
                        put("ignoreRuleCount", result.ignoreRuleCount)
                        put("unreadablePaths", unreadableArr)
                        put("files", filesArr)
                        put("audioTracks", tracksArr)
                        put("lyrics", lyricsArr)
                        put("covers", coversArr)
                    },
                    "scanLocalDirectory",
                )
            } catch (err: CancellationException) {
                runtime.logWarn("scanLocalDirectory", "Local directory scan cancelled", err)
                if (!runtime.isDestroyed.get() && (lastTotal > 0 || activeFolder.isNotEmpty())) {
                    emitLocalScanProgress(false, activeFolder, lastCompleted, lastTotal)
                }
                if (!runtime.isDestroyed.get()) {
                    runtime.rejectCallSafelyIgnoringDestroyed(call, "Local directory scan cancelled", "scanLocalDirectory")
                }
            } catch (err: Exception) {
                if (!runtime.isDestroyed.get() && (lastTotal > 0 || activeFolder.isNotEmpty())) {
                    emitLocalScanProgress(false, activeFolder, lastCompleted, lastTotal)
                }
                runtime.safeReject(call, "Failed to scan local directory", err, "scanLocalDirectory")
            }
        }
    }
}
