package top.izuna.foliamajor.android

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.TestUri
import android.net.Uri
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.local.SafAudioTrackEntry
import top.izuna.foliamajor.android.local.SafCoverFileEntry
import top.izuna.foliamajor.android.local.SafDirectoryInfo
import top.izuna.foliamajor.android.local.SafLocalLibraryClient
import top.izuna.foliamajor.android.local.SafLyricFileEntry
import top.izuna.foliamajor.android.local.SafScanResult
import java.io.IOException
import java.util.concurrent.CancellationException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

// PluginSafLibraryHandler 纯 JVM 单元测试：覆盖扫描进度闭环、输入清洗与全字段序列化、目录选择回调与权限异常分支。
class PluginSafLibraryHandlerTest {

    private data class LogRecord(val level: String, val tag: String, val message: String)

    private data class DispatchedEvent(
        val eventName: String,
        val payload: JSObject,
        val retainUntilConsumed: Boolean,
    )

    private class CapturingPluginCall(
        methodName: String,
        data: JSObject = JSObject(),
    ) : PluginCall(null, "FoliaAndroid", "cb-saf", methodName, data) {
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

    private open class StubSafClient : SafLocalLibraryClient {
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
        ): SafScanResult = SafScanResult(
            treeUri = treeUriString,
            rootFolderName = rootFolderNameOverride ?: "Music",
            relevantFileCount = 0,
            ignoreRuleCount = ignoredFolderPaths.size,
            unreadablePaths = emptyList(),
            audioTracks = emptyList(),
            lyrics = emptyList(),
            covers = emptyList(),
        )
    }

    private fun newRuntime(
        logs: CopyOnWriteArrayList<LogRecord> = CopyOnWriteArrayList(),
        events: CopyOnWriteArrayList<DispatchedEvent> = CopyOnWriteArrayList(),
    ): PluginBridgeRuntime = PluginBridgeRuntime(
        notifyListenersInvoker = { eventName, payload, retain ->
            events.add(DispatchedEvent(eventName, payload, retain))
        },
        warnLogger = { tag, msg -> logs.add(LogRecord("W", tag, msg)) },
        errorLogger = { tag, msg -> logs.add(LogRecord("E", tag, msg)) },
    ).apply {
        isOnMainThreadOverride = { true }
        mainThreadPosterOverride = { it.run() }
    }

    private fun intentWithUri(uri: Uri?): Intent = object : Intent() {
        override fun getData(): Uri? = uri
    }

    @Test
    fun emitLocalScanProgressDispatchesEventBuildsScriptAndSuppressesWhenDestroyed() {
        val events = CopyOnWriteArrayList<DispatchedEvent>()
        val runtime = newRuntime(events = events)
        val handler = PluginSafLibraryHandler(runtime = runtime, safLocalLibraryOverride = StubSafClient())
        try {
            val script = PluginSafLibraryHandler.buildLocalScanProgressDispatchScript(true, "Albums", 3, 10)
            assertTrue(script.contains("new CustomEvent('folia-android-local-scan-progress'"))
            assertTrue(script.contains("\"active\":true"))
            assertTrue(script.contains("\"folderName\":\"Albums\""))
            assertTrue(script.contains("\"completedSongs\":3"))
            assertTrue(script.contains("\"totalSongs\":10"))

            handler.emitLocalScanProgress(true, "Albums", 3, 10)
            assertEquals(1, events.size)
            assertEquals("localLibraryScanProgress", events[0].eventName)
            assertFalse(events[0].retainUntilConsumed)
            assertTrue(events[0].payload.getBoolean("active"))
            assertEquals("Albums", events[0].payload.getString("folderName"))
            assertEquals(3, events[0].payload.getInt("completedSongs"))
            assertEquals(10, events[0].payload.getInt("totalSongs"))

            runtime.isDestroyed.set(true)
            handler.emitLocalScanProgress(false, "Albums", 10, 10)
            assertEquals(1, events.size)
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun scanLocalDirectoryEmitsProgressLifecycleOnSuccessAndSuppressesWhenDestroyed() {
        val events = CopyOnWriteArrayList<DispatchedEvent>()
        val runtime = newRuntime(events = events)
        val destroyMidScan = AtomicBoolean(false)
        val scanEntered = CountDownLatch(1)
        val client = object : StubSafClient() {
            override fun scanTree(
                treeUriString: String,
                rootFolderNameOverride: String?,
                ignoredFolderPaths: Set<String>,
                knownSignatures: Map<String, String>,
                isCancelled: () -> Boolean,
                onProgress: (completed: Int, total: Int, folderName: String) -> Unit,
            ): SafScanResult {
                onProgress(1, 2, "SubFolder")
                if (destroyMidScan.get()) {
                    runtime.isDestroyed.set(true)
                    scanEntered.countDown()
                }
                return SafScanResult(
                    treeUri = treeUriString,
                    rootFolderName = "MyMusic",
                    relevantFileCount = 2,
                    ignoreRuleCount = 0,
                    unreadablePaths = emptyList(),
                    audioTracks = listOf(
                        sampleTrack("content://doc/1", "01.flac", withOptionals = false),
                        sampleTrack("content://doc/2", "02.flac", withOptionals = false),
                    ),
                    lyrics = emptyList(),
                    covers = emptyList(),
                )
            }
        }
        val handler = PluginSafLibraryHandler(runtime = runtime, safLocalLibraryOverride = client)
        try {
            val okCall = CapturingPluginCall("scanLocalDirectory", JSObject().put("treeUri", "content://tree/music"))
            handler.scanLocalDirectory(okCall)
            assertTrue(okCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals(2, events.size)
            assertTrue(events[0].payload.getBoolean("active"))
            assertEquals("SubFolder", events[0].payload.getString("folderName"))
            assertEquals(1, events[0].payload.getInt("completedSongs"))
            assertEquals(2, events[0].payload.getInt("totalSongs"))

            assertFalse(events[1].payload.getBoolean("active"))
            assertEquals("MyMusic", events[1].payload.getString("folderName"))
            assertEquals(2, events[1].payload.getInt("completedSongs"))
            assertEquals(2, events[1].payload.getInt("totalSongs"))

            events.clear()
            destroyMidScan.set(true)
            val destroyedCall = CapturingPluginCall("scanLocalDirectory", JSObject().put("treeUri", "content://tree/music"))
            handler.scanLocalDirectory(destroyedCall)
            assertTrue(scanEntered.await(5, TimeUnit.SECONDS))
            assertFalse(destroyedCall.resolvedLatch.await(150, TimeUnit.MILLISECONDS))
            assertEquals(0, destroyedCall.resolveCount.get())
            assertEquals("Terminal active=false must not be emitted after destroy", 1, events.size)
            assertTrue(events[0].payload.getBoolean("active"))
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun scanLocalDirectoryEmitsTerminalProgressOnCancellationAndErrorOnlyWithContext() {
        val events = CopyOnWriteArrayList<DispatchedEvent>()
        val runtime = newRuntime(events = events)
        val emitProgressBeforeThrow = AtomicBoolean(false)
        val throwCancel = AtomicBoolean(true)
        val client = object : StubSafClient() {
            override fun scanTree(
                treeUriString: String,
                rootFolderNameOverride: String?,
                ignoredFolderPaths: Set<String>,
                knownSignatures: Map<String, String>,
                isCancelled: () -> Boolean,
                onProgress: (completed: Int, total: Int, folderName: String) -> Unit,
            ): SafScanResult {
                if (emitProgressBeforeThrow.get()) {
                    onProgress(2, 5, "Jazz")
                }
                if (throwCancel.get()) {
                    throw CancellationException("scan cancelled")
                }
                throw IOException("disk read error")
            }
        }
        val handler = PluginSafLibraryHandler(runtime = runtime, safLocalLibraryOverride = client)
        try {
            // 1) CancellationException with progress -> emits active=true then active=false
            emitProgressBeforeThrow.set(true)
            throwCancel.set(true)
            val cancelWithProgress = CapturingPluginCall("scanLocalDirectory", JSObject().put("treeUri", "content://tree/1"))
            handler.scanLocalDirectory(cancelWithProgress)
            assertTrue(cancelWithProgress.rejectedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("Local directory scan cancelled", cancelWithProgress.rejectedMessage.get())
            assertEquals(2, events.size)
            assertFalse(events[1].payload.getBoolean("active"))
            assertEquals("Jazz", events[1].payload.getString("folderName"))
            assertEquals(2, events[1].payload.getInt("completedSongs"))
            assertEquals(5, events[1].payload.getInt("totalSongs"))

            // 2) CancellationException without progress and without rootFolderName -> no progress events
            events.clear()
            emitProgressBeforeThrow.set(false)
            val cancelNoContext = CapturingPluginCall("scanLocalDirectory", JSObject().put("treeUri", "content://tree/1"))
            handler.scanLocalDirectory(cancelNoContext)
            assertTrue(cancelNoContext.rejectedLatch.await(5, TimeUnit.SECONDS))
            assertTrue(events.isEmpty())

            // 3) Ordinary Exception with activeFolder (rootFolderName) -> emits terminal active=false
            events.clear()
            throwCancel.set(false)
            val errWithFolder = CapturingPluginCall(
                "scanLocalDirectory",
                JSObject().apply {
                    put("treeUri", "content://tree/1")
                    put("rootFolderName", "Classical")
                },
            )
            handler.scanLocalDirectory(errWithFolder)
            assertTrue(errWithFolder.rejectedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("Failed to scan local directory", errWithFolder.rejectedMessage.get())
            assertEquals(1, events.size)
            assertFalse(events[0].payload.getBoolean("active"))
            assertEquals("Classical", events[0].payload.getString("folderName"))

            // 4) Ordinary Exception without progress or activeFolder -> no progress events
            events.clear()
            val errNoContext = CapturingPluginCall("scanLocalDirectory", JSObject().put("treeUri", "content://tree/1"))
            handler.scanLocalDirectory(errNoContext)
            assertTrue(errNoContext.rejectedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("Failed to scan local directory", errNoContext.rejectedMessage.get())
            assertTrue(events.isEmpty())
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun scanLocalDirectorySanitizesInputsAndSerializesAllFieldsWithoutRedundantFilesKey() {
        val runtime = newRuntime()
        val capturedRoot = AtomicReference<String?>()
        val capturedIgnored = AtomicReference<Set<String>>()
        val capturedKnown = AtomicReference<Map<String, String>>()
        val client = object : StubSafClient() {
            override fun scanTree(
                treeUriString: String,
                rootFolderNameOverride: String?,
                ignoredFolderPaths: Set<String>,
                knownSignatures: Map<String, String>,
                isCancelled: () -> Boolean,
                onProgress: (completed: Int, total: Int, folderName: String) -> Unit,
            ): SafScanResult {
                capturedRoot.set(rootFolderNameOverride)
                capturedIgnored.set(ignoredFolderPaths)
                capturedKnown.set(knownSignatures)
                return SafScanResult(
                    treeUri = treeUriString,
                    rootFolderName = rootFolderNameOverride ?: "Root",
                    relevantFileCount = 4,
                    ignoreRuleCount = ignoredFolderPaths.size,
                    unreadablePaths = listOf("broken/01.flac"),
                    audioTracks = listOf(
                        sampleTrack("content://doc/full", "full.flac", withOptionals = true),
                        sampleTrack("content://doc/min", "min.mp3", withOptionals = false),
                    ),
                    lyrics = listOf(
                        SafLyricFileEntry("full.lrc", "Album/full.lrc", "lrc", 512L, 1_700_000_001L, "content://doc/lrc"),
                    ),
                    covers = listOf(
                        SafCoverFileEntry("cover.jpg", "Album/cover.jpg", "Album", 4096L, 1_700_000_002L, "content://doc/jpg", "image/jpeg"),
                    ),
                )
            }
        }
        val handler = PluginSafLibraryHandler(runtime = runtime, safLocalLibraryOverride = client)
        try {
            val blankCall = CapturingPluginCall("scanLocalDirectory", JSObject().put("treeUri", "   "))
            handler.scanLocalDirectory(blankCall)
            assertEquals(1, blankCall.rejectCount.get())
            assertEquals("treeUri is required", blankCall.rejectedMessage.get())

            val call = CapturingPluginCall(
                "scanLocalDirectory",
                JSObject().apply {
                    put("treeUri", "  content://tree/music  ")
                    put("rootFolderName", "  Library  ")
                    put("ignoredFolderPaths", JSArray().apply { put("  tmp  "); put("   "); put(""); put("cache/sub") })
                    put("knownSignatures", JSObject().apply { put("a.flac", "sig-1"); put("b.flac", "") })
                },
            )
            handler.scanLocalDirectory(call)
            assertTrue(call.resolvedLatch.await(5, TimeUnit.SECONDS))

            assertEquals("Library", capturedRoot.get())
            assertEquals(setOf("tmp", "cache/sub"), capturedIgnored.get())
            assertEquals(mapOf("a.flac" to "sig-1"), capturedKnown.get())

            val payload = checkNotNull(call.resolvedData.get())
            assertFalse(payload.has("files"))
            assertEquals("content://tree/music", payload.getString("treeUri"))
            assertEquals("Library", payload.getString("rootFolderName"))
            assertEquals(4, payload.getInt("relevantFileCount"))
            assertEquals(2, payload.getInt("ignoreRuleCount"))
            assertEquals("broken/01.flac", payload.getJSONArray("unreadablePaths").getString(0))

            val fullTrack = payload.getJSONArray("audioTracks").getJSONObject(0)
            assertEquals("Song Title", fullTrack.getString("title"))
            assertEquals("Artist", fullTrack.getString("artist"))
            assertEquals("Album Artist", fullTrack.getString("albumArtist"))
            assertEquals("Album Name", fullTrack.getString("album"))
            assertEquals(3, fullTrack.getInt("trackNumber"))
            assertEquals(1, fullTrack.getInt("discNumber"))
            assertTrue(fullTrack.getBoolean("hasEmbeddedCover"))

            val minTrack = payload.getJSONArray("audioTracks").getJSONObject(1)
            for (optKey in listOf("title", "artist", "albumArtist", "album", "trackNumber", "discNumber", "hasEmbeddedCover")) {
                assertFalse("Optional key $optKey should be omitted when null", minTrack.has(optKey))
            }

            val lyric = payload.getJSONArray("lyrics").getJSONObject(0)
            assertEquals("full.lrc", lyric.getString("name"))
            assertEquals("Album/full.lrc", lyric.getString("relativePath"))
            assertEquals("lrc", lyric.getString("kind"))
            assertEquals(512L, lyric.getLong("size"))
            assertEquals(1_700_000_001L, lyric.getLong("lastModified"))
            assertEquals("content://doc/lrc", lyric.getString("documentUri"))

            val cover = payload.getJSONArray("covers").getJSONObject(0)
            assertEquals("cover.jpg", cover.getString("name"))
            assertEquals("Album/cover.jpg", cover.getString("relativePath"))
            assertEquals("Album", cover.getString("folderName"))
            assertEquals(4096L, cover.getLong("size"))
            assertEquals(1_700_000_002L, cover.getLong("lastModified"))
            assertEquals("content://doc/jpg", cover.getString("documentUri"))
            assertEquals("image/jpeg", cover.getString("mimeType"))
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun handlePickLocalDirectoryResultHandlesNullCallCancelSelectedAndPersistFailures() {
        val logs = CopyOnWriteArrayList<LogRecord>()
        val runtime = newRuntime(logs = logs)
        val persistCalls = AtomicInteger(0)
        val persistMode = AtomicReference("true")
        val client = object : StubSafClient() {
            override fun persistTreePermission(treeUri: Uri): Boolean {
                persistCalls.incrementAndGet()
                return when (persistMode.get()) {
                    "true" -> true
                    "false" -> false
                    else -> throw SecurityException("persist denied")
                }
            }
            override fun resolveTreeDisplayName(treeUri: Uri): String = "SD Music"
        }
        val handler = PluginSafLibraryHandler(runtime = runtime, safLocalLibraryOverride = client)
        val uri = TestUri("content://com.android.externalstorage.documents/tree/primary%3AMusic")
        try {
            // 1) null call early return without I/O
            handler.handlePickLocalDirectoryResult(null, ActivityResult(Activity.RESULT_OK, intentWithUri(uri)))
            assertEquals(0, persistCalls.get())

            // 2) RESULT_CANCELED -> cancelled
            val cancelledResult = CapturingPluginCall("pickLocalDirectory")
            handler.handlePickLocalDirectoryResult(cancelledResult, ActivityResult(Activity.RESULT_CANCELED, intentWithUri(uri)))
            assertEquals("cancelled", cancelledResult.resolvedData.get()?.getString("status"))

            // 3) null Uri -> cancelled
            val nullUriResult = CapturingPluginCall("pickLocalDirectory")
            handler.handlePickLocalDirectoryResult(nullUriResult, ActivityResult(Activity.RESULT_OK, intentWithUri(null)))
            assertEquals("cancelled", nullUriResult.resolvedData.get()?.getString("status"))

            // 4) persist true -> selected
            persistMode.set("true")
            val selectedCall = CapturingPluginCall("pickLocalDirectory")
            handler.handlePickLocalDirectoryResult(selectedCall, ActivityResult(Activity.RESULT_OK, intentWithUri(uri)))
            assertTrue(selectedCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            val selected = checkNotNull(selectedCall.resolvedData.get())
            assertEquals("selected", selected.getString("status"))
            assertEquals(uri.toString(), selected.getString("treeUri"))
            assertEquals("SD Music", selected.getString("displayName"))
            assertTrue(selected.getBoolean("persisted"))

            // 5) persist false -> failed/persist-failed
            persistMode.set("false")
            val deniedCall = CapturingPluginCall("pickLocalDirectory")
            handler.handlePickLocalDirectoryResult(deniedCall, ActivityResult(Activity.RESULT_OK, intentWithUri(uri)))
            assertTrue(deniedCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            val denied = checkNotNull(deniedCall.resolvedData.get())
            assertEquals("failed", denied.getString("status"))
            assertEquals("persist-failed", denied.getString("reason"))
            assertFalse(denied.getBoolean("persisted"))

            // 6) persist throws -> failed/persist-failed + error log
            persistMode.set("throw")
            val errCall = CapturingPluginCall("pickLocalDirectory")
            handler.handlePickLocalDirectoryResult(errCall, ActivityResult(Activity.RESULT_OK, intentWithUri(uri)))
            assertTrue(errCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            val failed = checkNotNull(errCall.resolvedData.get())
            assertEquals("failed", failed.getString("status"))
            assertEquals("persist-failed", failed.getString("reason"))
            assertFalse(failed.getBoolean("persisted"))
            assertTrue(logs.any { it.level == "E" && it.message.contains("SecurityException") })
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun pickLocalDirectoryHandlesSuccessDestroyedUnavailableAndGenericErrors() {
        val logs = CopyOnWriteArrayList<LogRecord>()
        val capturedCallbackName = AtomicReference<String?>()
        val runtime = newRuntime(logs = logs).apply {
            startActivityForResultOverride = { _, _, callbackName -> capturedCallbackName.set(callbackName) }
        }
        val handler = PluginSafLibraryHandler(runtime = runtime, safLocalLibraryOverride = StubSafClient())
        try {
            // 1) Normal launch
            handler.pickLocalDirectory(CapturingPluginCall("pickLocalDirectory"))
            assertEquals("handlePickLocalDirectoryResult", capturedCallbackName.get())

            // 2) ActivityNotFoundException -> picker-unavailable + warn log
            runtime.startActivityForResultOverride = { _, _, _ -> throw ActivityNotFoundException("missing picker") }
            val unavailableCall = CapturingPluginCall("pickLocalDirectory")
            handler.pickLocalDirectory(unavailableCall)
            assertEquals("failed", unavailableCall.resolvedData.get()?.getString("status"))
            assertEquals("picker-unavailable", unavailableCall.resolvedData.get()?.getString("reason"))
            assertTrue(logs.any { it.level == "W" && it.message.contains("ActivityNotFoundException") })

            // 3) Generic exception -> picker-failed + error log
            runtime.startActivityForResultOverride = { _, _, _ -> throw IllegalStateException("picker crashed") }
            val genericErrCall = CapturingPluginCall("pickLocalDirectory")
            handler.pickLocalDirectory(genericErrCall)
            assertEquals("failed", genericErrCall.resolvedData.get()?.getString("status"))
            assertEquals("picker-failed", genericErrCall.resolvedData.get()?.getString("reason"))
            assertTrue(logs.any { it.level == "E" && it.message.contains("IllegalStateException") })

            // 4) onDestroyed -> picker-failed with destroyed message
            runtime.markDestroyed()
            val destroyedCall = CapturingPluginCall("pickLocalDirectory")
            handler.pickLocalDirectory(destroyedCall)
            assertEquals("failed", destroyedCall.resolvedData.get()?.getString("status"))
            assertEquals("picker-failed", destroyedCall.resolvedData.get()?.getString("reason"))
            assertEquals(
                "Plugin destroyed before opening Android folder picker",
                destroyedCall.resolvedData.get()?.getString("message"),
            )
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun directoryListPermissionAndReleaseHandleBlankInputsAndClientExceptions() {
        val logs = CopyOnWriteArrayList<LogRecord>()
        val runtime = newRuntime(logs = logs)
        val failingClient = object : StubSafClient() {
            override fun listAuthorizedDirectories(): List<SafDirectoryInfo> = throw IOException("list boom")
            override fun checkTreePermission(treeUriString: String): SafDirectoryInfo = throw IOException("check boom")
            override fun releaseTreePermission(treeUriString: String): Boolean = throw IOException("release boom")
        }
        val handler = PluginSafLibraryHandler(runtime = runtime, safLocalLibraryOverride = failingClient)
        try {
            val blankCheck = CapturingPluginCall("checkLocalDirectoryPermission", JSObject().put("treeUri", "   "))
            handler.checkLocalDirectoryPermission(blankCheck)
            val blankCheckData = checkNotNull(blankCheck.resolvedData.get())
            assertFalse(blankCheckData.getBoolean("granted"))
            assertFalse(blankCheckData.getBoolean("readable"))
            assertEquals("", blankCheckData.getString("displayName"))

            val blankRelease = CapturingPluginCall("releaseLocalDirectory", JSObject().put("treeUri", " "))
            handler.releaseLocalDirectory(blankRelease)
            assertFalse(checkNotNull(blankRelease.resolvedData.get()).getBoolean("released"))

            val listErr = CapturingPluginCall("listLocalDirectories")
            handler.listLocalDirectories(listErr)
            assertTrue(listErr.rejectedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("Failed to list authorized local directories", listErr.rejectedMessage.get())

            val checkErr = CapturingPluginCall("checkLocalDirectoryPermission", JSObject().put("treeUri", "content://tree/1"))
            handler.checkLocalDirectoryPermission(checkErr)
            assertTrue(checkErr.rejectedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("Failed to check local directory permission", checkErr.rejectedMessage.get())

            val releaseErr = CapturingPluginCall("releaseLocalDirectory", JSObject().put("treeUri", "content://tree/1"))
            handler.releaseLocalDirectory(releaseErr)
            assertTrue(releaseErr.rejectedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("Failed to release local directory permission", releaseErr.rejectedMessage.get())

            assertTrue(logs.any { it.level == "E" && it.message.contains("[listLocalDirectories]") })
            assertTrue(logs.any { it.level == "E" && it.message.contains("[checkLocalDirectoryPermission]") })
            assertTrue(logs.any { it.level == "E" && it.message.contains("[releaseLocalDirectory]") })
        } finally {
            runtime.shutdownExecutors()
        }
    }

    private fun sampleTrack(uri: String, fileName: String, withOptionals: Boolean): SafAudioTrackEntry =
        SafAudioTrackEntry(
            documentUri = uri,
            fileName = fileName,
            folderName = "Album",
            relativePath = "Album/$fileName",
            size = 1024L,
            lastModified = 1_700_000_000L,
            mimeType = "audio/flac",
            reused = false,
            durationMs = 123_000L,
            bitrate = 900,
            title = if (withOptionals) "Song Title" else null,
            artist = if (withOptionals) "Artist" else null,
            albumArtist = if (withOptionals) "Album Artist" else null,
            album = if (withOptionals) "Album Name" else null,
            trackNumber = if (withOptionals) 3 else null,
            discNumber = if (withOptionals) 1 else null,
            hasEmbeddedCover = if (withOptionals) true else null,
        )
}
