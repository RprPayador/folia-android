package top.izuna.foliamajor.android

import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.TestUri
import android.net.Uri
import com.getcapacitor.Bridge
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import org.json.JSONObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import top.izuna.foliamajor.android.netease.NeteaseBridge
import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import top.izuna.foliamajor.android.ai.AndroidKeystoreSecretStore
import top.izuna.foliamajor.android.ai.InMemoryAesGcmCipher
import top.izuna.foliamajor.android.ai.KeyValueStorage
import top.izuna.foliamajor.android.local.SafAudioTrackEntry
import top.izuna.foliamajor.android.local.SafCoverFileEntry
import top.izuna.foliamajor.android.local.SafDirectoryInfo
import top.izuna.foliamajor.android.local.SafLocalLibraryClient
import top.izuna.foliamajor.android.local.SafLyricFileEntry
import top.izuna.foliamajor.android.local.SafScanResult
import top.izuna.foliamajor.android.media.AudioInterruptionEvent
import top.izuna.foliamajor.android.media.AudioInterruptionKind
import top.izuna.foliamajor.android.media.AudioInterruptionPhase
import top.izuna.foliamajor.android.media.MediaPlaybackService
import top.izuna.foliamajor.android.media.MediaPlaybackStateSnapshot
import top.izuna.foliamajor.android.media.PendingResumeCommand
import top.izuna.foliamajor.android.source.AndroidSourceHttpProxy
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import top.izuna.foliamajor.android.source.BrowserLaunchMode
import top.izuna.foliamajor.android.source.BrowserLaunchResult
import java.io.File
import java.lang.reflect.Proxy
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.KeyGenerator

/**
 * Deterministic pure-JVM unit tests covering all high-risk @PluginMethod entry points on
 * FoliaAndroidPlugin (staged/direct file export, system bars, keep-screen-on, media controls,
 * clipboard, external URLs, share, app settings, storage/cache, credential cleanup, source
 * login/external apps, and SAF local directory entry boundaries).
 */
class FoliaAndroidPluginMethodsTest {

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
    ) : PluginCall(null, "FoliaAndroid", "cb-methods", methodName, data) {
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

    private fun newAiSecretStore(): AndroidKeystoreSecretStore {
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        return AndroidKeystoreSecretStore(MapStorage(), InMemoryAesGcmCipher(keyGen.generateKey()))
    }

    private fun newSourceSecretStore(): AndroidSourceSecretStore {
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        return AndroidSourceSecretStore(MapStorage(), InMemoryAesGcmCipher(keyGen.generateKey()))
    }

    private fun newInlineMainPlugin(): FoliaAndroidPlugin = FoliaAndroidPlugin().apply {
        mainThreadPosterOverride = { it.run() }
        mainThreadClearOverride = {}
        isOnMainThreadOverride = { true }
    }

    // -------------------------------------------------------------------------
    // 1. Staged export & direct file export lifecycle
    // -------------------------------------------------------------------------

    @Test
    fun beginStagedExportGuardsOversizedConcurrentMissingCacheAndStartsThenAbortsCleanly() {
        val cacheDir = tempFolder.newFolder("staged-export-cache")
        val plugin = newInlineMainPlugin()
        try {
            // 1) Oversized expectedBytes rejected immediately.
            val oversizedCall = CapturingPluginCall(
                "beginStagedExport",
                JSObject().apply { put("expectedBytes", AndroidFileExportHelper.MAX_EXPORT_PAYLOAD_BYTES + 1L) },
            )
            plugin.beginStagedExport(oversizedCall)
            assertEquals(1, oversizedCall.resolveCount.get())
            assertEquals("failed", oversizedCall.resolvedData.get()?.getString("status"))
            assertEquals("payload-too-large", oversizedCall.resolvedData.get()?.getString("reason"))

            // 2) Concurrent export slot rejected with export-in-progress.
            val occupiedId = AndroidFileExportHelper.generateExportId(16)
            assertTrue(plugin.tryAcquireExportSlot(occupiedId))
            val concurrentCall = CapturingPluginCall(
                "beginStagedExport",
                JSObject().apply { put("expectedBytes", 128L) },
            )
            plugin.beginStagedExport(concurrentCall)
            assertEquals("failed", concurrentCall.resolvedData.get()?.getString("status"))
            assertEquals("export-in-progress", concurrentCall.resolvedData.get()?.getString("reason"))
            plugin.releaseExportSlot(occupiedId)

            // 3) Null cacheDir fails with write-failed and releases export slot.
            plugin.cacheDirOverride = { null }
            val noCacheCall = CapturingPluginCall(
                "beginStagedExport",
                JSObject().apply { put("expectedBytes", 128L) },
            )
            plugin.beginStagedExport(noCacheCall)
            assertEquals("failed", noCacheCall.resolvedData.get()?.getString("status"))
            assertEquals("write-failed", noCacheCall.resolvedData.get()?.getString("reason"))
            assertTrue(plugin.activePendingExportIdsSnapshot().isEmpty())

            // 4) Valid cacheDir starts loopback server and returns ready payload.
            plugin.cacheDirOverride = { cacheDir }
            val readyCall = CapturingPluginCall(
                "beginStagedExport",
                JSObject().apply { put("expectedBytes", 128L) },
            )
            plugin.beginStagedExport(readyCall)
            assertTrue(readyCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            val readyPayload = readyCall.resolvedData.get()
            assertEquals("ready", readyPayload?.getString("status"))
            val sessionId = readyPayload?.getString("sessionId").orEmpty()
            assertTrue(AndroidFileExportHelper.isValidExportId(sessionId))
            assertTrue(readyPayload?.getString("uploadUrl").orEmpty().startsWith("http://127.0.0.1:"))
            assertTrue(readyPayload?.getString("token").orEmpty().isNotEmpty())
            assertEquals(AndroidFileExportHelper.MAX_EXPORT_PAYLOAD_BYTES, readyPayload?.getLong("maxBytes"))

            // 5) abortStagedExport with unrelated ID leaves active slot intact, then real sessionId aborts cleanly.
            val wrongAbortCall = CapturingPluginCall(
                "abortStagedExport",
                JSObject().apply { put("sessionId", AndroidFileExportHelper.generateExportId(16)) },
            )
            plugin.abortStagedExport(wrongAbortCall)
            assertEquals(true, wrongAbortCall.resolvedData.get()?.getBoolean("aborted"))
            assertEquals(setOf(sessionId), plugin.activePendingExportIdsSnapshot())

            val pendingFile = AndroidFileExportHelper.stagePendingExportBytes(cacheDir, sessionId, byteArrayOf(1, 2, 3))
            assertTrue(pendingFile.isFile)
            val realAbortCall = CapturingPluginCall(
                "abortStagedExport",
                JSObject().apply { put("sessionId", sessionId) },
            )
            plugin.abortStagedExport(realAbortCall)
            assertEquals(true, realAbortCall.resolvedData.get()?.getBoolean("aborted"))
            assertTrue(plugin.activePendingExportIdsSnapshot().isEmpty())
            assertFalse(pendingFile.exists())
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun commitStagedExportValidatesSessionMissingPayloadLaunchesSafAndCleansUpOnPickerFailure() {
        val cacheDir = tempFolder.newFolder("commit-staged-cache")
        val plugin = newInlineMainPlugin()
        try {
            // 1) Invalid sessionId -> missing-payload.
            val invalidCall = CapturingPluginCall(
                "commitStagedExport",
                JSObject().apply {
                    put("sessionId", "../bad-id")
                    put("fileName", "backup.zip")
                    put("mimeType", "application/zip")
                },
            )
            plugin.commitStagedExport(invalidCall)
            assertEquals("failed", invalidCall.resolvedData.get()?.getString("status"))
            assertEquals("missing-payload", invalidCall.resolvedData.get()?.getString("reason"))

            // 2) Unavailable cacheDir -> write-failed and releases slot.
            val noCacheId = AndroidFileExportHelper.generateExportId(16)
            assertTrue(plugin.tryAcquireExportSlot(noCacheId))
            plugin.cacheDirOverride = { null }
            val noCacheCall = CapturingPluginCall(
                "commitStagedExport",
                JSObject().apply {
                    put("sessionId", noCacheId)
                    put("fileName", "backup.zip")
                    put("mimeType", "application/zip")
                },
            )
            plugin.commitStagedExport(noCacheCall)
            assertEquals("write-failed", noCacheCall.resolvedData.get()?.getString("reason"))
            assertTrue(plugin.activePendingExportIdsSnapshot().isEmpty())

            // 3) Missing staged file -> missing-payload and releases slot.
            plugin.cacheDirOverride = { cacheDir }
            val missingId = AndroidFileExportHelper.generateExportId(16)
            assertTrue(plugin.tryAcquireExportSlot(missingId))
            val missingFileCall = CapturingPluginCall(
                "commitStagedExport",
                JSObject().apply {
                    put("sessionId", missingId)
                    put("fileName", "backup.zip")
                    put("mimeType", "application/zip")
                },
            )
            plugin.commitStagedExport(missingFileCall)
            assertEquals("missing-payload", missingFileCall.resolvedData.get()?.getString("reason"))
            assertTrue(plugin.activePendingExportIdsSnapshot().isEmpty())

            // 4) Staged file present -> binds stagedExportId and launches SAF picker.
            val readyId = AndroidFileExportHelper.generateExportId(16)
            assertTrue(plugin.tryAcquireExportSlot(readyId))
            val stagedFile = AndroidFileExportHelper.stagePendingExportBytes(cacheDir, readyId, byteArrayOf(9, 8, 7))
            val capturedCallback = AtomicReference<String?>()
            val pickerLaunched = CountDownLatch(1)
            plugin.startActivityForResultOverride = { _, _, callbackName ->
                capturedCallback.set(callbackName)
                pickerLaunched.countDown()
            }
            val commitCall = CapturingPluginCall(
                "commitStagedExport",
                JSObject().apply {
                    put("sessionId", readyId)
                    put("fileName", "my:backup.zip")
                    put("mimeType", "application/zip")
                },
            )
            plugin.commitStagedExport(commitCall)
            assertTrue(pickerLaunched.await(5, TimeUnit.SECONDS))
            assertEquals("handleExportFileResult", capturedCallback.get())
            assertEquals(readyId, commitCall.data.getString("stagedExportId"))
            assertTrue(stagedFile.isFile)
            plugin.releaseExportSlot(readyId)
            AndroidFileExportHelper.deletePendingExportFile(cacheDir, readyId)

            // 5) Picker throws exception -> picker-failed, deletes temp file, releases slot.
            val failPickerId = AndroidFileExportHelper.generateExportId(16)
            assertTrue(plugin.tryAcquireExportSlot(failPickerId))
            val failFile = AndroidFileExportHelper.stagePendingExportBytes(cacheDir, failPickerId, byteArrayOf(1, 2))
            plugin.startActivityForResultOverride = { _, _, _ ->
                throw IllegalStateException("SAF unavailable")
            }
            val failCommitCall = CapturingPluginCall(
                "commitStagedExport",
                JSObject().apply {
                    put("sessionId", failPickerId)
                    put("fileName", "backup.zip")
                    put("mimeType", "application/zip")
                },
            )
            plugin.commitStagedExport(failCommitCall)
            assertTrue(failCommitCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("failed", failCommitCall.resolvedData.get()?.getString("status"))
            assertEquals("picker-failed", failCommitCall.resolvedData.get()?.getString("reason"))
            assertFalse(failFile.exists())
            assertTrue(plugin.activePendingExportIdsSnapshot().isEmpty())
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun exportFileValidatesInputsConcurrencyAndStagesUtf8AndInvalidBase64Cleanly() {
        val cacheDir = tempFolder.newFolder("direct-export-cache")
        val plugin = newInlineMainPlugin()
        try {
            // 1) Missing payload.
            val missingCall = CapturingPluginCall(
                "exportFile",
                JSObject().apply {
                    put("fileName", "notes.txt")
                    put("mimeType", "text/plain")
                    put("encoding", "utf8")
                },
            )
            plugin.exportFile(missingCall)
            assertEquals("missing-payload", missingCall.resolvedData.get()?.getString("reason"))

            // 2) Invalid encoding.
            val badEncodingCall = CapturingPluginCall(
                "exportFile",
                JSObject().apply {
                    put("fileName", "notes.txt")
                    put("mimeType", "text/plain")
                    put("encoding", "hex")
                    put("data", "deadbeef")
                },
            )
            plugin.exportFile(badEncodingCall)
            assertEquals("invalid-encoding", badEncodingCall.resolvedData.get()?.getString("reason"))

            // 3) Concurrent export slot rejected.
            val busyId = AndroidFileExportHelper.generateExportId(16)
            assertTrue(plugin.tryAcquireExportSlot(busyId))
            val busyCall = CapturingPluginCall(
                "exportFile",
                JSObject().apply {
                    put("fileName", "notes.txt")
                    put("mimeType", "text/plain")
                    put("encoding", "utf8")
                    put("data", "hello")
                },
            )
            plugin.exportFile(busyCall)
            assertEquals("export-in-progress", busyCall.resolvedData.get()?.getString("reason"))
            plugin.releaseExportSlot(busyId)

            // 4) Null cacheDir fails and releases slot.
            plugin.cacheDirOverride = { null }
            val noCacheCall = CapturingPluginCall(
                "exportFile",
                JSObject().apply {
                    put("fileName", "notes.txt")
                    put("mimeType", "text/plain")
                    put("encoding", "utf8")
                    put("data", "hello")
                },
            )
            plugin.exportFile(noCacheCall)
            assertEquals("write-failed", noCacheCall.resolvedData.get()?.getString("reason"))
            assertTrue(plugin.activePendingExportIdsSnapshot().isEmpty())

            // 5) Invalid base64 payload fails with invalid-payload and releases slot.
            plugin.cacheDirOverride = { cacheDir }
            val badBase64Call = CapturingPluginCall(
                "exportFile",
                JSObject().apply {
                    put("fileName", "bin.zip")
                    put("mimeType", "application/zip")
                    put("encoding", "base64")
                    put("data", "!!!not-base64!!!")
                },
            )
            plugin.exportFile(badBase64Call)
            assertTrue(badBase64Call.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("invalid-payload", badBase64Call.resolvedData.get()?.getString("reason"))
            assertTrue(plugin.activePendingExportIdsSnapshot().isEmpty())

            // 6) Valid UTF-8 payload stages temp file, strips data/encoding, and launches SAF picker.
            val launchedLatch = CountDownLatch(1)
            val callbackRef = AtomicReference<String?>()
            plugin.startActivityForResultOverride = { _, _, callbackName ->
                callbackRef.set(callbackName)
                launchedLatch.countDown()
            }
            val okCall = CapturingPluginCall(
                "exportFile",
                JSObject().apply {
                    put("fileName", "lyrics.lrc")
                    put("mimeType", "text/plain")
                    put("encoding", "utf8")
                    put("data", "[00:01.00]Hello Folia")
                },
            )
            plugin.exportFile(okCall)
            assertTrue(launchedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("handleExportFileResult", callbackRef.get())
            assertFalse(okCall.data.has("data"))
            assertFalse(okCall.data.has("encoding"))
            val stagedId = okCall.data.getString("stagedExportId")
            assertTrue(AndroidFileExportHelper.isValidExportId(stagedId))
            val stagedFile = AndroidFileExportHelper.pendingExportFile(cacheDir, stagedId!!)
            assertEquals("[00:01.00]Hello Folia", stagedFile.readText())
            plugin.releaseExportSlot(stagedId)
            AndroidFileExportHelper.deletePendingExportFile(cacheDir, stagedId)
        } finally {
            plugin.handleOnDestroy()
        }
    }

    // -------------------------------------------------------------------------
    // 2. System bars, keep-screen-on, and media controls
    // -------------------------------------------------------------------------

    @Test
    fun systemBarMethodsHandleDefaultHostOverrideAndDualSetSystemBarAppearanceContract() {
        val plugin = newInlineMainPlugin()
        try {
            // Default fallback without host override.
            val defaultInsetsCall = CapturingPluginCall("getSafeAreaInsets")
            plugin.getSafeAreaInsets(defaultInsetsCall)
            assertEquals(0, defaultInsetsCall.resolvedData.get()?.getInt("top"))
            assertEquals(false, defaultInsetsCall.resolvedData.get()?.getBoolean("immersive"))

            val defaultImmersiveCall = CapturingPluginCall("getImmersiveMode")
            plugin.getImmersiveMode(defaultImmersiveCall)
            assertEquals(false, defaultImmersiveCall.resolvedData.get()?.getBoolean("immersive"))
            assertEquals(true, defaultImmersiveCall.resolvedData.get()?.getBoolean("statusBarVisible"))
            assertEquals(true, defaultImmersiveCall.resolvedData.get()?.getBoolean("navigationBarVisible"))

            // setImmersiveMode without host supports both `enabled` and legacy `immersive` keys.
            val fallbackEnabledCall = CapturingPluginCall(
                "setImmersiveMode",
                JSObject().apply { put("enabled", true) },
            )
            plugin.setImmersiveMode(fallbackEnabledCall)
            assertEquals(true, fallbackEnabledCall.resolvedData.get()?.getBoolean("immersive"))

            val fallbackLegacyCall = CapturingPluginCall(
                "setImmersiveMode",
                JSObject().apply { put("immersive", true) },
            )
            plugin.setImmersiveMode(fallbackLegacyCall)
            assertEquals(true, fallbackLegacyCall.resolvedData.get()?.getBoolean("immersive"))

            // With host overrides: getSafeAreaInsets, getImmersiveMode, setImmersiveMode, and setSystemBarAppearance.
            val customState = SystemBarsState(
                insets = SafeInsetsDp(top = 36, right = 0, bottom = 24, left = 0),
                immersive = true,
                statusBarVisible = false,
                navigationBarVisible = false,
                isInMultiWindowMode = true,
            )
            val recordedLight = AtomicReference<Boolean?>()
            val recordedImmersive = AtomicReference<Boolean?>()
            plugin.systemBarsStateOverride = { customState }
            plugin.setSystemBarAppearanceOverride = { light -> recordedLight.set(light) }
            plugin.setImmersiveModeOverride = { enabled, onComplete ->
                recordedImmersive.set(enabled)
                onComplete(customState.copy(immersive = enabled))
            }

            val hostInsetsCall = CapturingPluginCall("getSafeAreaInsets")
            plugin.getSafeAreaInsets(hostInsetsCall)
            assertEquals(36, hostInsetsCall.resolvedData.get()?.getInt("top"))
            assertEquals(24, hostInsetsCall.resolvedData.get()?.getInt("bottom"))
            assertEquals(true, hostInsetsCall.resolvedData.get()?.getBoolean("immersive"))
            assertEquals(true, hostInsetsCall.resolvedData.get()?.getBoolean("isInMultiWindowMode"))

            val hostImmersiveCall = CapturingPluginCall("getImmersiveMode")
            plugin.getImmersiveMode(hostImmersiveCall)
            assertEquals(true, hostImmersiveCall.resolvedData.get()?.getBoolean("immersive"))
            assertEquals(false, hostImmersiveCall.resolvedData.get()?.getBoolean("statusBarVisible"))

            val hostSetImmersiveCall = CapturingPluginCall(
                "setImmersiveMode",
                JSObject().apply { put("enabled", false) },
            )
            plugin.setImmersiveMode(hostSetImmersiveCall)
            assertEquals(false, recordedImmersive.get())
            assertEquals(false, hostSetImmersiveCall.resolvedData.get()?.getBoolean("immersive"))

            // setSystemBarAppearance without immersive resolves empty (void).
            val lightOnlyCall = CapturingPluginCall(
                "setSystemBarAppearance",
                JSObject().apply { put("light", true) },
            )
            plugin.setSystemBarAppearance(lightOnlyCall)
            assertEquals(true, recordedLight.get())
            assertEquals(1, lightOnlyCall.resolveCount.get())
            assertNull(lightOnlyCall.resolvedData.get())

            // setSystemBarAppearance with immersive resolves full SystemBarsState payload.
            val lightWithImmersiveCall = CapturingPluginCall(
                "setSystemBarAppearance",
                JSObject().apply {
                    put("light", false)
                    put("immersive", true)
                },
            )
            plugin.setSystemBarAppearance(lightWithImmersiveCall)
            assertEquals(false, recordedLight.get())
            assertEquals(true, recordedImmersive.get())
            val barPayload = lightWithImmersiveCall.resolvedData.get()
            assertNotNull(barPayload)
            assertEquals(36, barPayload?.getInt("top"))
            assertEquals(true, barPayload?.getBoolean("immersive"))
            assertEquals(false, barPayload?.getBoolean("statusBarVisible"))
            assertEquals(false, barPayload?.getBoolean("navigationBarVisible"))
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun getImmersiveModeReportsRequestedSeparatelyInMultiWindowAndFallsBackToEffectiveState() {
        val plugin = newInlineMainPlugin()
        try {
            // 1) Default fallback without host or overrides: immersive and immersiveRequested both false.
            val defaultCall = CapturingPluginCall("getImmersiveMode")
            plugin.getImmersiveMode(defaultCall)
            val defaultPayload = defaultCall.resolvedData.get()
            assertEquals(false, defaultPayload?.getBoolean("immersive"))
            assertEquals(false, defaultPayload?.getBoolean("immersiveRequested"))
            assertEquals(true, defaultPayload?.getBoolean("statusBarVisible"))
            assertEquals(true, defaultPayload?.getBoolean("navigationBarVisible"))

            // 2) Multi-window degraded state: effective immersive is false while immersiveRequested is true.
            val multiWindowDegradedState = SystemBarsState(
                insets = SafeInsetsDp(top = 0, right = 0, bottom = 0, left = 0),
                immersive = false,
                statusBarVisible = true,
                navigationBarVisible = true,
                isInMultiWindowMode = true,
            )
            plugin.systemBarsStateOverride = { multiWindowDegradedState }
            plugin.immersiveRequestedOverride = { true }

            val multiWindowCall = CapturingPluginCall("getImmersiveMode")
            plugin.getImmersiveMode(multiWindowCall)
            val multiWindowPayload = multiWindowCall.resolvedData.get()
            assertEquals(false, multiWindowPayload?.getBoolean("immersive"))
            assertEquals(true, multiWindowPayload?.getBoolean("immersiveRequested"))
            assertEquals(true, multiWindowPayload?.getBoolean("statusBarVisible"))
            assertEquals(true, multiWindowPayload?.getBoolean("navigationBarVisible"))

            // 3) Without immersiveRequestedOverride (and no bound MainActivity), falls back to state.immersive.
            plugin.immersiveRequestedOverride = null
            val fallbackFalseCall = CapturingPluginCall("getImmersiveMode")
            plugin.getImmersiveMode(fallbackFalseCall)
            assertEquals(false, fallbackFalseCall.resolvedData.get()?.getBoolean("immersive"))
            assertEquals(false, fallbackFalseCall.resolvedData.get()?.getBoolean("immersiveRequested"))

            plugin.systemBarsStateOverride = {
                multiWindowDegradedState.copy(
                    immersive = true,
                    statusBarVisible = false,
                    navigationBarVisible = false,
                    isInMultiWindowMode = false,
                )
            }
            val fallbackTrueCall = CapturingPluginCall("getImmersiveMode")
            plugin.getImmersiveMode(fallbackTrueCall)
            assertEquals(true, fallbackTrueCall.resolvedData.get()?.getBoolean("immersive"))
            assertEquals(true, fallbackTrueCall.resolvedData.get()?.getBoolean("immersiveRequested"))
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun getLaunchContextAndInitScriptExposeRestoredFromSavedStateSignal() {
        val plugin = newInlineMainPlugin()
        try {
            // Default without host override resolves restoredFromSavedState = false.
            val defaultCall = CapturingPluginCall("getLaunchContext")
            plugin.getLaunchContext(defaultCall)
            assertEquals(1, defaultCall.resolveCount.get())
            assertEquals(false, defaultCall.resolvedData.get()?.getBoolean("restoredFromSavedState"))

            // Override true -> resolves restoredFromSavedState = true.
            plugin.isRestoredFromSavedStateOverride = { true }
            val restoredCall = CapturingPluginCall("getLaunchContext")
            plugin.getLaunchContext(restoredCall)
            assertEquals(1, restoredCall.resolveCount.get())
            assertEquals(true, restoredCall.resolvedData.get()?.getBoolean("restoredFromSavedState"))

            // Override false -> resolves restoredFromSavedState = false.
            plugin.isRestoredFromSavedStateOverride = { false }
            val coldStartCall = CapturingPluginCall("getLaunchContext")
            plugin.getLaunchContext(coldStartCall)
            assertEquals(1, coldStartCall.resolveCount.get())
            assertEquals(false, coldStartCall.resolvedData.get()?.getBoolean("restoredFromSavedState"))

            // Early WebView init script matches contract global name & payload.
            val restoredScript = PluginSystemBridgeHandler.buildLaunchContextInitScript(true)
            assertTrue(restoredScript.contains("window.__foliaAndroidLaunchContext="))
            assertTrue(restoredScript.contains("\"restoredFromSavedState\":true"))
            val coldScript = PluginSystemBridgeHandler.buildLaunchContextInitScript(false)
            assertTrue(coldScript.contains("window.__foliaAndroidLaunchContext="))
            assertTrue(coldScript.contains("\"restoredFromSavedState\":false"))
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun keepScreenOnMoveTaskToBackAndMediaControlsDispatchExpectedState() {
        val plugin = newInlineMainPlugin()
        val keepScreenValues = mutableListOf<Boolean>()
        val movedToBack = AtomicInteger(0)
        val clearedMedia = AtomicInteger(0)
        val capturedSnapshot = AtomicReference<MediaPlaybackStateSnapshot?>()

        plugin.keepScreenOnOverride = { keepScreenValues.add(it) }
        plugin.moveTaskToBackOverride = { movedToBack.incrementAndGet() }
        plugin.mediaStateDispatcherOverride = { capturedSnapshot.set(it) }
        plugin.mediaClearDispatcherOverride = { clearedMedia.incrementAndGet() }

        try {
            val keepOnCall = CapturingPluginCall("setKeepScreenOn", JSObject().apply { put("enabled", true) })
            val keepOffCall = CapturingPluginCall("setKeepScreenOn", JSObject().apply { put("enabled", false) })
            plugin.setKeepScreenOn(keepOnCall)
            plugin.setKeepScreenOn(keepOffCall)
            assertEquals(listOf(true, false), keepScreenValues)
            assertEquals(1, keepOnCall.resolveCount.get())
            assertEquals(1, keepOffCall.resolveCount.get())

            val backCall = CapturingPluginCall("moveTaskToBack")
            plugin.moveTaskToBack(backCall)
            assertEquals(1, movedToBack.get())
            assertEquals(1, backCall.resolveCount.get())

            val updateCall = CapturingPluginCall(
                "updateMediaState",
                JSObject().apply {
                    put("title", "Nocturne")
                    put("artist", "Chopin")
                    put("album", "Op. 9")
                    put("coverUrl", "https://example.com/cover.jpg")
                    put("isPlaying", true)
                    put("isBuffering", true)
                    put("requiresNetwork", false)
                    put("mediaId", "track-42")
                    put("durationMs", -100.0)
                    put("positionMs", 42000.0)
                    put("closeAckGeneration", -5.0)
                },
            )
            plugin.updateMediaState(updateCall)
            assertEquals(1, updateCall.resolveCount.get())
            val snap = capturedSnapshot.get()
            assertNotNull(snap)
            assertEquals("Nocturne", snap?.title)
            assertEquals("Chopin", snap?.artist)
            assertEquals("Op. 9", snap?.album)
            assertEquals(true, snap?.isPlaying)
            assertEquals(true, snap?.isBuffering)
            assertEquals(false, snap?.requiresNetwork)
            assertEquals("track-42", snap?.mediaId)
            assertEquals(0L, snap?.durationMs)
            assertEquals(42000L, snap?.positionMs)
            assertEquals(0L, snap?.closeAckGeneration)

            // Exception in media dispatcher rejects call cleanly.
            plugin.mediaStateDispatcherOverride = { throw IllegalStateException("service dead") }
            val failingMediaCall = CapturingPluginCall("updateMediaState")
            plugin.updateMediaState(failingMediaCall)
            assertEquals(1, failingMediaCall.rejectCount.get())
            assertEquals("Failed to update media service", failingMediaCall.rejectedMessage.get())

            val earlyClearCall = CapturingPluginCall("clearMediaState")
            plugin.clearMediaState(earlyClearCall)
            assertEquals(0, clearedMedia.get())
            assertEquals(1, earlyClearCall.resolveCount.get())

            val readyCall = CapturingPluginCall("notifyMediaBridgeReady")
            plugin.notifyMediaBridgeReady(readyCall)
            assertEquals(1, readyCall.resolveCount.get())

            val clearCall = CapturingPluginCall("clearMediaState")
            plugin.clearMediaState(clearCall)
            assertEquals(1, clearedMedia.get())
            assertEquals(1, clearCall.resolveCount.get())
        } finally {
            plugin.handleOnDestroy()
        }
    }

    // -------------------------------------------------------------------------
    // 3. Clipboard, external URL, share, app settings, and storage/cache
    // -------------------------------------------------------------------------

    @Test
    fun clipboardReadAndWriteEnforceDefaultsSensitiveFlagAndErrors() {
        val plugin = newInlineMainPlugin()
        var storedText = "initial clipboard"
        var lastLabel = ""
        var lastSensitive = false

        plugin.clipboardReadOverride = { storedText }
        plugin.clipboardWriteOverride = { label, text, sensitive ->
            lastLabel = label
            storedText = text
            lastSensitive = sensitive
        }

        try {
            val readCall = CapturingPluginCall("readClipboardText")
            plugin.readClipboardText(readCall)
            assertEquals("initial clipboard", readCall.resolvedData.get()?.getString("text"))

            val writeDefaultLabelCall = CapturingPluginCall(
                "writeClipboardText",
                JSObject().apply {
                    put("text", "secret-token")
                    put("label", "   ")
                    put("sensitive", true)
                },
            )
            plugin.writeClipboardText(writeDefaultLabelCall)
            assertEquals(1, writeDefaultLabelCall.resolveCount.get())
            assertEquals("Folia", lastLabel)
            assertEquals("secret-token", storedText)
            assertTrue(lastSensitive)

            val writeCustomLabelCall = CapturingPluginCall(
                "writeClipboardText",
                JSObject().apply {
                    put("text", "https://example.com")
                    put("label", "Track Link")
                    put("sensitive", false)
                },
            )
            plugin.writeClipboardText(writeCustomLabelCall)
            assertEquals("Track Link", lastLabel)
            assertFalse(lastSensitive)

            plugin.clipboardReadOverride = { throw SecurityException("clipboard denied") }
            val failReadCall = CapturingPluginCall("readClipboardText")
            plugin.readClipboardText(failReadCall)
            assertEquals(1, failReadCall.rejectCount.get())
            assertEquals("Failed to read Android clipboard", failReadCall.rejectedMessage.get())

            plugin.clipboardWriteOverride = { _, _, _ -> throw IllegalStateException("clipboard busy") }
            val failWriteCall = CapturingPluginCall("writeClipboardText", JSObject().apply { put("text", "x") })
            plugin.writeClipboardText(failWriteCall)
            assertEquals(1, failWriteCall.rejectCount.get())
            assertEquals("Failed to write Android clipboard", failWriteCall.rejectedMessage.get())
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun openExternalUrlShareTextAndOpenAppSettingsValidateInputsAndFallbacks() {
        val plugin = newInlineMainPlugin()
        plugin.packageNameOverride = "top.izuna.foliamajor.android"
        plugin.uriParserOverride = { raw -> if (raw.isEmpty()) null else TestUri(raw) }

        try {
            // openExternalUrl rejects non-HTTPS URLs.
            for (badUrl in listOf("", "http://example.com", "javascript:alert(1)", "https://")) {
                val rejectCall = CapturingPluginCall("openExternalUrl", JSObject().apply { put("url", badUrl) })
                plugin.openExternalUrl(rejectCall)
                assertEquals("Expected reject for $badUrl", 1, rejectCall.rejectCount.get())
                assertEquals("Only valid HTTPS URLs may be opened externally", rejectCall.rejectedMessage.get())
            }

            // openExternalUrl resolves structured BrowserLaunchResult for valid HTTPS URL.
            plugin.externalUrlLauncherOverride = { url ->
                BrowserLaunchResult(
                    launched = true,
                    mode = BrowserLaunchMode.CUSTOM_TABS,
                    browserPackage = "com.android.chrome",
                    errorCode = null,
                    url = url,
                )
            }
            val okUrlCall = CapturingPluginCall(
                "openExternalUrl",
                JSObject().apply { put("url", "https://folia.example/docs") },
            )
            plugin.openExternalUrl(okUrlCall)
            val urlPayload = okUrlCall.resolvedData.get()
            assertEquals(true, urlPayload?.getBoolean("launched"))
            assertEquals("custom_tabs", urlPayload?.getString("mode"))
            assertEquals("com.android.chrome", urlPayload?.getString("browserPackage"))
            assertTrue(urlPayload?.isNull("errorCode") == true)
            assertEquals("https://folia.example/docs", urlPayload?.getString("url"))

            // shareText rejects blank text, launches chooser for valid text, and rejects on launch failure.
            val emptyShareCall = CapturingPluginCall("shareText", JSObject().apply { put("text", "   ") })
            plugin.shareText(emptyShareCall)
            assertEquals(1, emptyShareCall.rejectCount.get())
            assertEquals("Nothing to share", emptyShareCall.rejectedMessage.get())

            val launchedCount = AtomicInteger(0)
            plugin.startActivityOverride = { launchedCount.incrementAndGet() }
            val okShareCall = CapturingPluginCall(
                "shareText",
                JSObject().apply {
                    put("title", "Now Playing")
                    put("text", "Track Name")
                },
            )
            plugin.shareText(okShareCall)
            assertEquals(1, okShareCall.resolveCount.get())
            assertEquals(1, launchedCount.get())

            plugin.startActivityOverride = { throw ActivityNotFoundException("no share target") }
            val failShareCall = CapturingPluginCall("shareText", JSObject().apply { put("text", "Track") })
            plugin.shareText(failShareCall)
            assertEquals(1, failShareCall.rejectCount.get())
            assertEquals("Failed to launch Android share sheet", failShareCall.rejectedMessage.get())

            // openAppSettings routes notifications, battery (with fallback), and app, and rejects on double failure.
            val settingsAttempts = AtomicInteger(0)
            plugin.startActivityOverride = { settingsAttempts.incrementAndGet() }
            for (target in listOf("notifications", "battery", "app")) {
                val settingsCall = CapturingPluginCall("openAppSettings", JSObject().apply { put("target", target) })
                plugin.openAppSettings(settingsCall)
                assertEquals(1, settingsCall.resolveCount.get())
            }
            assertEquals(3, settingsAttempts.get())

            // First attempt throws, fallback succeeds.
            val fallbackAttempts = AtomicInteger(0)
            plugin.startActivityOverride = {
                if (fallbackAttempts.incrementAndGet() == 1) {
                    throw ActivityNotFoundException("vendor ROM missing battery screen")
                }
            }
            val batteryFallbackCall = CapturingPluginCall("openAppSettings", JSObject().apply { put("target", "battery") })
            plugin.openAppSettings(batteryFallbackCall)
            assertEquals(1, batteryFallbackCall.resolveCount.get())
            assertEquals(2, fallbackAttempts.get())

            // Both primary and fallback throw -> reject.
            plugin.startActivityOverride = { throw ActivityNotFoundException("no settings") }
            val bothFailCall = CapturingPluginCall("openAppSettings", JSObject().apply { put("target", "app") })
            plugin.openAppSettings(bothFailCall)
            assertEquals(1, bothFailCall.rejectCount.get())
            assertEquals("Failed to open Android system settings", bothFailCall.rejectedMessage.get())
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun storageInfoClearNativeCacheAndTrimWebViewMemoryWorkAndGuardDestroy() {
        val cacheDir = tempFolder.newFolder("storage-cache")
        val filesDir = tempFolder.newFolder("storage-files")
        val appTempFile = File(cacheDir, "stale.tmp").apply { writeBytes(ByteArray(120)) }
        val webViewDir = File(cacheDir, "webview").apply { mkdirs() }
        val protectedFile = File(webViewDir, "index").apply { writeBytes(ByteArray(64)) }
        val filesData = File(filesDir, "library.db").apply { writeBytes(ByteArray(256)) }
        assertTrue(filesData.isFile)

        val evictCalled = AtomicInteger(0)
        val trimCalled = AtomicInteger(0)
        val plugin = newInlineMainPlugin().apply {
            cacheDirOverride = { cacheDir }
            filesDirOverride = { filesDir }
            evictCoverCacheOverride = { evictCalled.incrementAndGet() }
            webViewMemoryTrimOverride = { trimCalled.incrementAndGet() }
        }

        val activeExportId = AndroidFileExportHelper.generateExportId(16)
        assertTrue(plugin.tryAcquireExportSlot(activeExportId))
        val activeExportFile = AndroidFileExportHelper.stagePendingExportBytes(cacheDir, activeExportId, ByteArray(32))

        try {
            val infoCall = CapturingPluginCall("getStorageInfo")
            plugin.getStorageInfo(infoCall)
            assertTrue(infoCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            val infoPayload = infoCall.resolvedData.get()
            assertEquals(120L + 64L + 32L, infoPayload?.getLong("cacheBytes"))
            assertEquals(256L, infoPayload?.getLong("filesBytes"))
            assertEquals(cacheDir.absolutePath, infoPayload?.getString("cachePath"))
            assertEquals(filesDir.absolutePath, infoPayload?.getString("filesPath"))

            val clearCall = CapturingPluginCall("clearNativeCache")
            plugin.clearNativeCache(clearCall)
            assertTrue(clearCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals(1, evictCalled.get())
            assertFalse("App-owned stale cache file must be removed", appTempFile.exists())
            assertTrue("Protected WebView cache dir must be preserved", protectedFile.exists())
            assertTrue("Active pending export file must be preserved", activeExportFile.exists())
            assertEquals(64L + 32L, clearCall.resolvedData.get()?.getLong("cacheBytes"))

            val trimCall = CapturingPluginCall("trimWebViewMemory")
            plugin.trimWebViewMemory(trimCall)
            assertEquals(1, trimCall.resolveCount.get())
            assertEquals(1, trimCalled.get())
        } finally {
            plugin.releaseExportSlot(activeExportId)
            plugin.handleOnDestroy()
        }

        // Post-destroy calls reject cleanly.
        val postDestroyInfo = CapturingPluginCall("getStorageInfo")
        plugin.getStorageInfo(postDestroyInfo)
        assertEquals(1, postDestroyInfo.rejectCount.get())

        val postDestroyClear = CapturingPluginCall("clearNativeCache")
        plugin.clearNativeCache(postDestroyClear)
        assertEquals(1, postDestroyClear.rejectCount.get())
    }

    // -------------------------------------------------------------------------
    // 4. Credential cleanup, source login, and official companion apps
    // -------------------------------------------------------------------------

    @Test
    fun clearAiApiKeyAndClearSourceAuthValidateInputsAndClearStoredCredentials() {
        val aiStore = newAiSecretStore()
        aiStore.saveApiKey(AndroidKeystoreSecretStore.KEY_OPENAI, "sk-clear-test-1234", "https://api.openai.com/v1")
        val sourceStore = newSourceSecretStore()
        sourceStore.saveCookie("bandcamp", "identity=bc_cookie")

        val clearedPolicySourceIds = mutableListOf<String>()
        val plugin = newInlineMainPlugin().apply {
            aiSecretStoreOverride = aiStore
            sourceSecretStoreOverride = sourceStore
            sourceHttpProxyOverride = AndroidSourceHttpProxy(secretStore = sourceStore, baseClient = OkHttpClient())
            clearPolicyCookiesOverride = { clearedPolicySourceIds.add(it) }
        }

        try {
            // clearAiApiKey rejects invalid keyName.
            val badAiCall = CapturingPluginCall("clearAiApiKey", JSObject().apply { put("keyName", "UNKNOWN_KEY") })
            plugin.clearAiApiKey(badAiCall)
            assertEquals(1, badAiCall.rejectCount.get())
            assertEquals("Unsupported AI key name", badAiCall.rejectedMessage.get())

            // clearAiApiKey clears valid key off-thread and returns updated status.
            val okAiCall = CapturingPluginCall(
                "clearAiApiKey",
                JSObject().apply { put("keyName", AndroidKeystoreSecretStore.KEY_OPENAI) },
            )
            plugin.clearAiApiKey(okAiCall)
            assertTrue(okAiCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals(false, okAiCall.resolvedData.get()?.getBoolean(AndroidKeystoreSecretStore.KEY_OPENAI))
            assertTrue(okAiCall.resolvedData.get()?.isNull("OPENAI_API_KEY_ENDPOINT") == true)

            // clearSourceAuth rejects unsupported sourceId.
            val badSourceCall = CapturingPluginCall("clearSourceAuth", JSObject().apply { put("sourceId", "unknown") })
            plugin.clearSourceAuth(badSourceCall)
            assertEquals(1, badSourceCall.rejectCount.get())
            assertEquals("Unsupported source id", badSourceCall.rejectedMessage.get())

            // clearSourceAuth clears cookie + policy cookies and returns updated status.
            val okSourceCall = CapturingPluginCall("clearSourceAuth", JSObject().apply { put("sourceId", "bandcamp") })
            plugin.clearSourceAuth(okSourceCall)
            assertTrue(okSourceCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("bandcamp", okSourceCall.resolvedData.get()?.getString("sourceId"))
            assertEquals(false, okSourceCall.resolvedData.get()?.getBoolean("hasCookie"))
            assertTrue(okSourceCall.resolvedData.get()?.isNull("updatedAt") == true)
            assertEquals(listOf("bandcamp"), clearedPolicySourceIds)
        } finally {
            plugin.handleOnDestroy()
        }

        // Destroyed plugin rejects cleanly.
        val postDestroyAi = CapturingPluginCall(
            "clearAiApiKey",
            JSObject().apply { put("keyName", AndroidKeystoreSecretStore.KEY_GEMINI) },
        )
        plugin.clearAiApiKey(postDestroyAi)
        assertEquals(1, postDestroyAi.rejectCount.get())

        val postDestroySource = CapturingPluginCall("clearSourceAuth", JSObject().apply { put("sourceId", "bandcamp") })
        plugin.clearSourceAuth(postDestroySource)
        assertEquals(1, postDestroySource.rejectCount.get())
    }

    @Test
    fun openSourceWebLoginGetSourceExternalAppsAndOpenOfficialSourceAppHandleBoundaries() {
        val sourceStore = newSourceSecretStore()
        val plugin = newInlineMainPlugin().apply {
            sourceSecretStoreOverride = sourceStore
            sourceHttpProxyOverride = AndroidSourceHttpProxy(secretStore = sourceStore, baseClient = OkHttpClient())
        }

        try {
            // openSourceWebLogin: unsupported sourceId -> reject.
            val badLoginCall = CapturingPluginCall(
                "openSourceWebLogin",
                JSObject().apply { put("sourceId", "invalid-source") },
            )
            plugin.openSourceWebLogin(badLoginCall)
            assertEquals(1, badLoginCall.rejectCount.get())
            assertEquals("Unsupported source id", badLoginCall.rejectedMessage.get())

            // openSourceWebLogin: valid sourceId without Activity -> reject.
            val noActivityLoginCall = CapturingPluginCall(
                "openSourceWebLogin",
                JSObject().apply { put("sourceId", "bandcamp") },
            )
            plugin.openSourceWebLogin(noActivityLoginCall)
            assertEquals(1, noActivityLoginCall.rejectCount.get())
            assertEquals("Android activity is not available for WebView login", noActivityLoginCall.rejectedMessage.get())

            // getSourceExternalApps: marks only Bandcamp installed.
            plugin.packageInfoOverride = { pkg ->
                if (pkg == "com.bandcamp.android") {
                    PackageInfo()
                } else {
                    throw PackageManager.NameNotFoundException(pkg)
                }
            }
            val appsCall = CapturingPluginCall("getSourceExternalApps")
            plugin.getSourceExternalApps(appsCall)
            assertTrue(appsCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            val appsPayload = appsCall.resolvedData.get()
            assertEquals(true, appsPayload?.getJSONObject("bandcamp")?.getBoolean("installed"))
            assertEquals("com.bandcamp.android", appsPayload?.getJSONObject("bandcamp")?.getString("packageName"))
            assertEquals(false, appsPayload?.getJSONObject("soundcloud")?.getBoolean("installed"))

            // openOfficialSourceApp: unsupported sourceId -> reject.
            val badAppCall = CapturingPluginCall("openOfficialSourceApp", JSObject().apply { put("sourceId", "nope") })
            plugin.openOfficialSourceApp(badAppCall)
            assertEquals(1, badAppCall.rejectCount.get())
            assertEquals("Unsupported source id", badAppCall.rejectedMessage.get())

            // openOfficialSourceApp: not installed -> launched=false, installed=false.
            val launchIntentRef = AtomicReference<Intent?>(null)
            @Suppress("DEPRECATION")
            plugin.packageManagerOverride = object : PackageManager() {
                override fun getLaunchIntentForPackage(packageName: String): Intent? = launchIntentRef.get()
                override fun getPackageInfo(packageName: String, flags: Int): PackageInfo = throw UnsupportedOperationException()
                override fun getPackageInfo(versionedPackage: android.content.pm.VersionedPackage, flags: Int): PackageInfo = throw UnsupportedOperationException()
                override fun currentToCanonicalPackageNames(packageNames: Array<out String>): Array<String> = emptyArray()
                override fun canonicalToCurrentPackageNames(packageNames: Array<out String>): Array<String> = emptyArray()
                override fun getLeanbackLaunchIntentForPackage(packageName: String): Intent? = null
                override fun getPackageGids(packageName: String): IntArray = intArrayOf()
                override fun getPackageGids(packageName: String, flags: Int): IntArray = intArrayOf()
                override fun getPackageUid(packageName: String, flags: Int): Int = 0
                override fun getPermissionInfo(permName: String, flags: Int): android.content.pm.PermissionInfo = throw UnsupportedOperationException()
                override fun queryPermissionsByGroup(permissionGroup: String?, flags: Int): MutableList<android.content.pm.PermissionInfo> = mutableListOf()
                override fun getPermissionGroupInfo(groupName: String, flags: Int): android.content.pm.PermissionGroupInfo = throw UnsupportedOperationException()
                override fun getAllPermissionGroups(flags: Int): MutableList<android.content.pm.PermissionGroupInfo> = mutableListOf()
                override fun getApplicationInfo(packageName: String, flags: Int): android.content.pm.ApplicationInfo = throw UnsupportedOperationException()
                override fun getActivityInfo(component: android.content.ComponentName, flags: Int): android.content.pm.ActivityInfo = throw UnsupportedOperationException()
                override fun getReceiverInfo(component: android.content.ComponentName, flags: Int): android.content.pm.ActivityInfo = throw UnsupportedOperationException()
                override fun getServiceInfo(component: android.content.ComponentName, flags: Int): android.content.pm.ServiceInfo = throw UnsupportedOperationException()
                override fun getProviderInfo(component: android.content.ComponentName, flags: Int): android.content.pm.ProviderInfo = throw UnsupportedOperationException()
                override fun getInstalledPackages(flags: Int): MutableList<PackageInfo> = mutableListOf()
                override fun getPackagesHoldingPermissions(permissions: Array<out String>, flags: Int): MutableList<PackageInfo> = mutableListOf()
                override fun checkPermission(permName: String, packageName: String): Int = PERMISSION_DENIED
                override fun isPermissionRevokedByPolicy(permName: String, packageName: String): Boolean = false
                override fun addPermission(info: android.content.pm.PermissionInfo): Boolean = false
                override fun addPermissionAsync(info: android.content.pm.PermissionInfo): Boolean = false
                override fun removePermission(permName: String) {}
                override fun checkSignatures(packageName1: String, packageName2: String): Int = SIGNATURE_NO_MATCH
                override fun checkSignatures(uid1: Int, uid2: Int): Int = SIGNATURE_NO_MATCH
                override fun getPackagesForUid(uid: Int): Array<String>? = null
                override fun getNameForUid(uid: Int): String? = null
                override fun getInstalledApplications(flags: Int): MutableList<android.content.pm.ApplicationInfo> = mutableListOf()
                override fun isInstantApp(): Boolean = false
                override fun isInstantApp(packageName: String): Boolean = false
                override fun getInstantAppCookieMaxBytes(): Int = 0
                override fun getInstantAppCookie(): ByteArray = byteArrayOf()
                override fun clearInstantAppCookie() {}
                override fun updateInstantAppCookie(cookie: ByteArray?) {}
                override fun getSystemSharedLibraryNames(): Array<String>? = null
                override fun getSharedLibraries(flags: Int): MutableList<android.content.pm.SharedLibraryInfo> = mutableListOf()
                override fun getChangedPackages(sequenceNumber: Int): android.content.pm.ChangedPackages? = null
                override fun getSystemAvailableFeatures(): Array<android.content.pm.FeatureInfo> = emptyArray()
                override fun hasSystemFeature(featureName: String): Boolean = false
                override fun hasSystemFeature(featureName: String, version: Int): Boolean = false
                override fun resolveActivity(intent: Intent, flags: Int): android.content.pm.ResolveInfo? = null
                override fun queryIntentActivities(intent: Intent, flags: Int): MutableList<android.content.pm.ResolveInfo> = mutableListOf()
                override fun queryIntentActivityOptions(caller: android.content.ComponentName?, specifics: Array<out Intent>?, intent: Intent, flags: Int): MutableList<android.content.pm.ResolveInfo> = mutableListOf()
                override fun queryBroadcastReceivers(intent: Intent, flags: Int): MutableList<android.content.pm.ResolveInfo> = mutableListOf()
                override fun resolveService(intent: Intent, flags: Int): android.content.pm.ResolveInfo? = null
                override fun queryIntentServices(intent: Intent, flags: Int): MutableList<android.content.pm.ResolveInfo> = mutableListOf()
                override fun queryIntentContentProviders(intent: Intent, flags: Int): MutableList<android.content.pm.ResolveInfo> = mutableListOf()
                override fun resolveContentProvider(authority: String, flags: Int): android.content.pm.ProviderInfo? = null
                override fun queryContentProviders(processName: String?, uid: Int, flags: Int): MutableList<android.content.pm.ProviderInfo> = mutableListOf()
                override fun getInstrumentationInfo(className: android.content.ComponentName, flags: Int): android.content.pm.InstrumentationInfo = throw UnsupportedOperationException()
                override fun queryInstrumentation(targetPackage: String, flags: Int): MutableList<android.content.pm.InstrumentationInfo> = mutableListOf()
                override fun getDrawable(packageName: String, resid: Int, appInfo: android.content.pm.ApplicationInfo?): android.graphics.drawable.Drawable? = null
                override fun getActivityIcon(activityName: android.content.ComponentName): android.graphics.drawable.Drawable = throw UnsupportedOperationException()
                override fun getActivityIcon(intent: Intent): android.graphics.drawable.Drawable = throw UnsupportedOperationException()
                override fun getActivityBanner(activityName: android.content.ComponentName): android.graphics.drawable.Drawable? = null
                override fun getActivityBanner(intent: Intent): android.graphics.drawable.Drawable? = null
                override fun getDefaultActivityIcon(): android.graphics.drawable.Drawable = throw UnsupportedOperationException()
                override fun getApplicationIcon(info: android.content.pm.ApplicationInfo): android.graphics.drawable.Drawable = throw UnsupportedOperationException()
                override fun getApplicationIcon(packageName: String): android.graphics.drawable.Drawable = throw UnsupportedOperationException()
                override fun getApplicationBanner(info: android.content.pm.ApplicationInfo): android.graphics.drawable.Drawable? = null
                override fun getApplicationBanner(packageName: String): android.graphics.drawable.Drawable? = null
                override fun getActivityLogo(activityName: android.content.ComponentName): android.graphics.drawable.Drawable? = null
                override fun getActivityLogo(intent: Intent): android.graphics.drawable.Drawable? = null
                override fun getApplicationLogo(info: android.content.pm.ApplicationInfo): android.graphics.drawable.Drawable? = null
                override fun getApplicationLogo(packageName: String): android.graphics.drawable.Drawable? = null
                override fun getUserBadgedIcon(drawable: android.graphics.drawable.Drawable, user: android.os.UserHandle): android.graphics.drawable.Drawable = drawable
                override fun getUserBadgedDrawableForDensity(drawable: android.graphics.drawable.Drawable, user: android.os.UserHandle, badgeLocation: android.graphics.Rect?, badgeDensity: Int): android.graphics.drawable.Drawable = drawable
                override fun getUserBadgedLabel(label: CharSequence, user: android.os.UserHandle): CharSequence = label
                override fun getText(packageName: String, resid: Int, appInfo: android.content.pm.ApplicationInfo?): CharSequence? = null
                override fun getXml(packageName: String, resid: Int, appInfo: android.content.pm.ApplicationInfo?): android.content.res.XmlResourceParser? = null
                override fun getApplicationLabel(info: android.content.pm.ApplicationInfo): CharSequence = ""
                override fun getResourcesForActivity(activityName: android.content.ComponentName): android.content.res.Resources = throw UnsupportedOperationException()
                override fun getResourcesForApplication(app: android.content.pm.ApplicationInfo): android.content.res.Resources = throw UnsupportedOperationException()
                override fun getResourcesForApplication(packageName: String): android.content.res.Resources = throw UnsupportedOperationException()
                override fun verifyPendingInstall(id: Int, verificationCode: Int) {}
                override fun extendVerificationTimeout(id: Int, verificationCodeAtTimeout: Int, millisecondsToDelay: Long) {}
                override fun setInstallerPackageName(targetPackage: String, installerPackageName: String?) {}
                override fun getInstallerPackageName(packageName: String): String? = null
                override fun addPackageToPreferred(packageName: String) {}
                override fun removePackageFromPreferred(packageName: String) {}
                override fun getPreferredPackages(flags: Int): MutableList<PackageInfo> = mutableListOf()
                override fun addPreferredActivity(filter: android.content.IntentFilter, match: Int, set: Array<out android.content.ComponentName>?, activity: android.content.ComponentName) {}
                override fun clearPackagePreferredActivities(packageName: String) {}
                override fun getPreferredActivities(outFilters: MutableList<android.content.IntentFilter>, outActivities: MutableList<android.content.ComponentName>, packageName: String?): Int = 0
                override fun setComponentEnabledSetting(componentName: android.content.ComponentName, newState: Int, flags: Int) {}
                override fun getComponentEnabledSetting(componentName: android.content.ComponentName): Int = COMPONENT_ENABLED_STATE_DEFAULT
                override fun setApplicationEnabledSetting(packageName: String, newState: Int, flags: Int) {}
                override fun getApplicationEnabledSetting(packageName: String): Int = COMPONENT_ENABLED_STATE_DEFAULT
                override fun isSafeMode(): Boolean = false
                override fun setApplicationCategoryHint(packageName: String, categoryHint: Int) {}
                override fun getPackageInstaller(): android.content.pm.PackageInstaller = throw UnsupportedOperationException()
                override fun canRequestPackageInstalls(): Boolean = false
            }

            val notInstalledCall = CapturingPluginCall("openOfficialSourceApp", JSObject().apply { put("sourceId", "soundcloud") })
            plugin.openOfficialSourceApp(notInstalledCall)
            assertTrue(notInstalledCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals(false, notInstalledCall.resolvedData.get()?.getBoolean("launched"))
            assertEquals(false, notInstalledCall.resolvedData.get()?.getBoolean("installed"))
            assertEquals("com.soundcloud.android", notInstalledCall.resolvedData.get()?.getString("packageName"))

            // Installed -> launches activity and resolves launched=true, installed=true.
            launchIntentRef.set(Intent("android.intent.action.MAIN"))
            val launchedOfficial = AtomicInteger(0)
            plugin.startActivityOverride = { launchedOfficial.incrementAndGet() }
            val installedCall = CapturingPluginCall("openOfficialSourceApp", JSObject().apply { put("sourceId", "bandcamp") })
            plugin.openOfficialSourceApp(installedCall)
            assertTrue(installedCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals(1, launchedOfficial.get())
            assertEquals(true, installedCall.resolvedData.get()?.getBoolean("launched"))
            assertEquals(true, installedCall.resolvedData.get()?.getBoolean("installed"))
            assertEquals("com.bandcamp.android", installedCall.resolvedData.get()?.getString("packageName"))

            // startActivity throws -> rejects cleanly.
            plugin.startActivityOverride = { throw SecurityException("launch blocked") }
            val launchFailCall = CapturingPluginCall("openOfficialSourceApp", JSObject().apply { put("sourceId", "bandcamp") })
            plugin.openOfficialSourceApp(launchFailCall)
            assertTrue(launchFailCall.rejectedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("Failed to open official source app", launchFailCall.rejectedMessage.get())
        } finally {
            plugin.handleOnDestroy()
        }
    }

    // -------------------------------------------------------------------------
    // 5. Local directory SAF bridge entry boundaries
    // -------------------------------------------------------------------------

    @Test
    fun safEntryMethodsHandleValidationErrorsPermissionMappingAndScanPayload() {
        val plugin = newInlineMainPlugin()
        val treeUriStr = "content://com.android.externalstorage.documents/tree/primary%3AMusic"
        val capturedIgnored = AtomicReference<Set<String>?>()
        val capturedKnown = AtomicReference<Map<String, String>?>()
        val readableFlag = AtomicBoolean(true)

        plugin.safLocalLibraryOverride = object : SafLocalLibraryClient {
            override fun persistTreePermission(treeUri: Uri): Boolean = true
            override fun releaseTreePermission(treeUriString: String): Boolean = treeUriString == treeUriStr
            override fun resolveTreeDisplayName(treeUri: Uri): String = "Music"
            override fun listAuthorizedDirectories(): List<SafDirectoryInfo> = listOf(
                SafDirectoryInfo(treeUriStr, "Music", true),
            )
            override fun checkTreePermission(treeUriString: String): SafDirectoryInfo =
                SafDirectoryInfo(treeUriString, "Music", readableFlag.get())
            override fun scanTree(
                treeUriString: String,
                rootFolderNameOverride: String?,
                ignoredFolderPaths: Set<String>,
                knownSignatures: Map<String, String>,
                isCancelled: () -> Boolean,
                onProgress: (completed: Int, total: Int, folderName: String) -> Unit,
            ): SafScanResult {
                capturedIgnored.set(ignoredFolderPaths)
                capturedKnown.set(knownSignatures)
                onProgress(1, 1, rootFolderNameOverride ?: "Music")
                return SafScanResult(
                    treeUri = treeUriString,
                    rootFolderName = rootFolderNameOverride ?: "Music",
                    relevantFileCount = 3,
                    ignoreRuleCount = ignoredFolderPaths.size,
                    unreadablePaths = listOf("Music/locked"),
                    audioTracks = listOf(
                        SafAudioTrackEntry(
                            documentUri = "$treeUriString/doc/1",
                            fileName = "01.flac",
                            folderName = "Music",
                            relativePath = "Music/01.flac",
                            size = 1024L,
                            lastModified = 100L,
                            mimeType = "audio/flac",
                            reused = false,
                            durationMs = 180_000L,
                            bitrate = 900_000,
                            title = "Track 1",
                            artist = "Artist 1",
                            albumArtist = "Artist 1",
                            album = "Album 1",
                            trackNumber = 1,
                            discNumber = 1,
                            hasEmbeddedCover = true,
                        ),
                    ),
                    lyrics = listOf(
                        SafLyricFileEntry("01.lrc", "Music/01.lrc", "lyric", 64L, 100L, "$treeUriString/doc/2"),
                    ),
                    covers = listOf(
                        SafCoverFileEntry("cover.jpg", "Music/cover.jpg", "Music", 2048L, 100L, "$treeUriString/doc/3", "image/jpeg"),
                    ),
                )
            }
        }

        try {
            // 1) pickLocalDirectory: success, ActivityNotFoundException, generic Exception.
            val pickCallback = AtomicReference<String?>()
            plugin.startActivityForResultOverride = { _, _, cb -> pickCallback.set(cb) }
            plugin.pickLocalDirectory(CapturingPluginCall("pickLocalDirectory"))
            assertEquals("handlePickLocalDirectoryResult", pickCallback.get())

            plugin.startActivityForResultOverride = { _, _, _ -> throw ActivityNotFoundException("no picker") }
            val unavailablePickCall = CapturingPluginCall("pickLocalDirectory")
            plugin.pickLocalDirectory(unavailablePickCall)
            assertEquals("failed", unavailablePickCall.resolvedData.get()?.getString("status"))
            assertEquals("picker-unavailable", unavailablePickCall.resolvedData.get()?.getString("reason"))

            plugin.startActivityForResultOverride = { _, _, _ -> throw IllegalStateException("boom") }
            val failedPickCall = CapturingPluginCall("pickLocalDirectory")
            plugin.pickLocalDirectory(failedPickCall)
            assertEquals("failed", failedPickCall.resolvedData.get()?.getString("status"))
            assertEquals("picker-failed", failedPickCall.resolvedData.get()?.getString("reason"))

            // 2) listLocalDirectories.
            val listCall = CapturingPluginCall("listLocalDirectories")
            plugin.listLocalDirectories(listCall)
            assertTrue(listCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            val dirs = listCall.resolvedData.get()?.getJSONArray("directories")
            assertEquals(1, dirs?.length())
            assertEquals(treeUriStr, dirs?.getJSONObject(0)?.getString("treeUri"))
            assertEquals("Music", dirs?.getJSONObject(0)?.getString("displayName"))
            assertEquals(true, dirs?.getJSONObject(0)?.getBoolean("readable"))

            // 3) checkLocalDirectoryPermission: empty treeUri fast path + readable true/false.
            val emptyCheckCall = CapturingPluginCall("checkLocalDirectoryPermission")
            plugin.checkLocalDirectoryPermission(emptyCheckCall)
            assertEquals(false, emptyCheckCall.resolvedData.get()?.getBoolean("granted"))
            assertEquals(false, emptyCheckCall.resolvedData.get()?.getBoolean("readable"))
            assertEquals("", emptyCheckCall.resolvedData.get()?.getString("displayName"))

            val grantedCheckCall = CapturingPluginCall(
                "checkLocalDirectoryPermission",
                JSObject().apply { put("treeUri", treeUriStr) },
            )
            plugin.checkLocalDirectoryPermission(grantedCheckCall)
            assertTrue(grantedCheckCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals(true, grantedCheckCall.resolvedData.get()?.getBoolean("granted"))
            assertEquals("Music", grantedCheckCall.resolvedData.get()?.getString("displayName"))

            readableFlag.set(false)
            val revokedCheckCall = CapturingPluginCall(
                "checkLocalDirectoryPermission",
                JSObject().apply { put("treeUri", treeUriStr) },
            )
            plugin.checkLocalDirectoryPermission(revokedCheckCall)
            assertTrue(revokedCheckCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals(false, revokedCheckCall.resolvedData.get()?.getBoolean("granted"))
            assertEquals(false, revokedCheckCall.resolvedData.get()?.getBoolean("readable"))

            // 4) releaseLocalDirectory: empty treeUri + valid treeUri.
            val emptyReleaseCall = CapturingPluginCall("releaseLocalDirectory")
            plugin.releaseLocalDirectory(emptyReleaseCall)
            assertEquals(false, emptyReleaseCall.resolvedData.get()?.getBoolean("released"))

            val validReleaseCall = CapturingPluginCall(
                "releaseLocalDirectory",
                JSObject().apply { put("treeUri", treeUriStr) },
            )
            plugin.releaseLocalDirectory(validReleaseCall)
            assertTrue(validReleaseCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals(true, validReleaseCall.resolvedData.get()?.getBoolean("released"))

            // 5) scanLocalDirectory: missing treeUri rejected; valid call forwards options & maps full payload.
            val missingTreeScan = CapturingPluginCall("scanLocalDirectory")
            plugin.scanLocalDirectory(missingTreeScan)
            assertEquals(1, missingTreeScan.rejectCount.get())
            assertEquals("treeUri is required", missingTreeScan.rejectedMessage.get())

            val validScanCall = CapturingPluginCall(
                "scanLocalDirectory",
                JSObject().apply {
                    put("treeUri", treeUriStr)
                    put("rootFolderName", "MyLibrary")
                    put("ignoredFolderPaths", JSArray().apply { put("Music/skip") })
                    put("knownSignatures", JSObject().apply { put("Music/01.flac", "sig-1") })
                },
            )
            plugin.scanLocalDirectory(validScanCall)
            assertTrue(validScanCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals(setOf("Music/skip"), capturedIgnored.get())
            assertEquals(mapOf("Music/01.flac" to "sig-1"), capturedKnown.get())
            val scanPayload = validScanCall.resolvedData.get()
            assertEquals(treeUriStr, scanPayload?.getString("treeUri"))
            assertEquals("MyLibrary", scanPayload?.getString("rootFolderName"))
            assertEquals(3, scanPayload?.getInt("relevantFileCount"))
            assertEquals(1, scanPayload?.getInt("ignoreRuleCount"))
            assertEquals(1, scanPayload?.getJSONArray("unreadablePaths")?.length())
            assertFalse("scanLocalDirectory must not serialize redundant files array", scanPayload?.has("files") == true)
            assertEquals(1, scanPayload?.getJSONArray("audioTracks")?.length())
            assertEquals(1, scanPayload?.getJSONArray("lyrics")?.length())
            assertEquals(1, scanPayload?.getJSONArray("covers")?.length())
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun systemThemeAndPendingExternalIntentPluginMethodsBridgeCorrectly() {
        val plugin = newInlineMainPlugin()
        try {
            var currentSnapshot = SystemThemeStateTracker.buildSnapshot(
                mode = NativeThemeMode.SYSTEM,
                systemIsDaylight = false,
            )
            val setModeCalls = mutableListOf<String>()
            var pendingIntent: ExternalIntentPayload? = ExternalIntentPayload(
                seq = 7L,
                kind = "deeplink",
                action = Intent.ACTION_VIEW,
                route = "search",
                query = "Kenshi Yonezu",
            )

            plugin.getSystemThemeOverride = { currentSnapshot }
            plugin.setNativeThemeOverride = { rawMode ->
                setModeCalls.add(rawMode.orEmpty())
                currentSnapshot = SystemThemeStateTracker.buildSnapshot(
                    mode = NativeThemeMode.fromWireValue(rawMode),
                    systemIsDaylight = false,
                )
                currentSnapshot
            }
            plugin.consumePendingExternalIntentOverride = {
                val out = pendingIntent
                pendingIntent = null
                out
            }

            // 1) getSystemTheme returns current snapshot.
            val getCall = CapturingPluginCall("getSystemTheme")
            plugin.getSystemTheme(getCall)
            assertEquals("system", getCall.resolvedData.get()?.getString("mode"))
            assertEquals(false, getCall.resolvedData.get()?.getBoolean("systemIsDaylight"))
            assertEquals(false, getCall.resolvedData.get()?.getBoolean("effectiveIsDaylight"))

            // 2) setNativeTheme normalizes unknown mode to system and resolves valid mode.
            val validSetCall = CapturingPluginCall(
                "setNativeTheme",
                JSObject().apply { put("mode", "light") },
            )
            plugin.setNativeTheme(validSetCall)
            assertEquals(listOf("light"), setModeCalls)
            assertEquals("light", validSetCall.resolvedData.get()?.getString("mode"))
            assertEquals(true, validSetCall.resolvedData.get()?.getBoolean("effectiveIsDaylight"))

            // 3) consumePendingExternalIntent returns staged intent once, then null.
            val firstConsume = CapturingPluginCall("consumePendingExternalIntent")
            plugin.consumePendingExternalIntent(firstConsume)
            val intentObj = firstConsume.resolvedData.get()?.getJSObject("intent")
            assertNotNull(intentObj)
            assertEquals("deeplink", intentObj?.getString("kind"))
            assertEquals("search", intentObj?.getString("route"))
            assertEquals("Kenshi Yonezu", intentObj?.getString("query"))
            assertEquals(7L, intentObj?.getLong("seq"))

            val secondConsume = CapturingPluginCall("consumePendingExternalIntent")
            plugin.consumePendingExternalIntent(secondConsume)
            assertTrue(secondConsume.resolvedData.get()?.isNull("intent") == true)
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun notifyMediaBridgeReadyConsumesPendingActionAndResolvesJsonNullWhenEmpty() {
        val previousPending = MediaPlaybackService.pendingResumeCommand
        val previousReady = MediaPlaybackService.frontendBridgeReady
        val plugin = newInlineMainPlugin()
        try {
            MediaPlaybackService.pendingResumeCommand = null
            MediaPlaybackService.frontendBridgeReady = false

            // 1) Buffered plugin media action is consumed once and returned under pendingAction.
            plugin.dispatchMediaAction("playFromMediaId", positionMs = null, mediaId = "  netease:7788  ")
            val firstCall = CapturingPluginCall("notifyMediaBridgeReady")
            plugin.notifyMediaBridgeReady(firstCall)
            assertEquals(1, firstCall.resolveCount.get())
            assertTrue(MediaPlaybackService.frontendBridgeReady)
            val pendingObj = firstCall.resolvedData.get()?.getJSObject("pendingAction")
            assertNotNull(pendingObj)
            assertEquals("playFromMediaId", pendingObj?.getString("action"))
            assertEquals("netease:7788", pendingObj?.getString("mediaId"))
            assertTrue((pendingObj?.getLong("seq") ?: 0L) > 0L)

            // 2) Second readiness call with no pending action resolves JSONObject.NULL.
            val emptyCall = CapturingPluginCall("notifyMediaBridgeReady")
            plugin.notifyMediaBridgeReady(emptyCall)
            assertEquals(1, emptyCall.resolveCount.get())
            val emptyPayload = emptyCall.resolvedData.get()
            assertNotNull(emptyPayload)
            assertTrue(emptyPayload?.isNull("pendingAction") == true)
            assertEquals(JSONObject.NULL, emptyPayload?.opt("pendingAction"))

            // 3) Pending resume command staged on MediaPlaybackService is also consumed via notifyMediaBridgeReady.
            MediaPlaybackService.pendingResumeCommand = PendingResumeCommand(
                action = "play",
                mediaId = "local:42",
                requestedAtElapsedMs = 1_000L,
            )
            val servicePendingCall = CapturingPluginCall("notifyMediaBridgeReady")
            plugin.notifyMediaBridgeReady(servicePendingCall)
            assertEquals(1, servicePendingCall.resolveCount.get())
            val servicePendingObj = servicePendingCall.resolvedData.get()?.getJSObject("pendingAction")
            assertNotNull(servicePendingObj)
            assertEquals("playFromMediaId", servicePendingObj?.getString("action"))
            assertEquals("local:42", servicePendingObj?.getString("mediaId"))
            assertNull(MediaPlaybackService.pendingResumeCommand)
        } finally {
            plugin.handleOnDestroy()
            MediaPlaybackService.pendingResumeCommand = previousPending
            MediaPlaybackService.frontendBridgeReady = previousReady
        }
    }

    @Test
    fun getAudioInterruptionStateResolvesDefaultAndActiveServiceEvent() {
        val previousService = MediaPlaybackService.activeInstance
        val plugin = newInlineMainPlugin()
        try {
            // 1) Without an active service, resolves default idle AudioInterruptionEvent.
            MediaPlaybackService.activeInstance = null
            val idleCall = CapturingPluginCall("getAudioInterruptionState")
            plugin.getAudioInterruptionState(idleCall)
            assertEquals(1, idleCall.resolveCount.get())
            val idlePayload = idleCall.resolvedData.get()
            assertNotNull(idlePayload)
            assertEquals(0L, idlePayload?.getLong("seq"))
            assertEquals(0L, idlePayload?.getLong("serviceGeneration"))
            assertEquals(false, idlePayload?.getBoolean("active"))
            assertEquals("idle", idlePayload?.getString("phase"))
            assertEquals("none", idlePayload?.getString("kind"))

            // 2) With an active service reporting an interruption, resolves exact wire fields.
            val activeEvent = AudioInterruptionEvent(
                seq = 19L,
                active = true,
                phase = AudioInterruptionPhase.BEGAN,
                kind = AudioInterruptionKind.CALL,
                audioMode = 2,
                timestampMs = 1_700_000_000_000L,
                serviceGeneration = 4L,
            )
            MediaPlaybackService.activeInstance = object : MediaPlaybackService() {
                override fun currentAudioInterruptionEventInternal(): AudioInterruptionEvent = activeEvent
            }
            val activeCall = CapturingPluginCall("getAudioInterruptionState")
            plugin.getAudioInterruptionState(activeCall)
            assertEquals(1, activeCall.resolveCount.get())
            val activePayload = activeCall.resolvedData.get()
            assertNotNull(activePayload)
            assertEquals(19L, activePayload?.getLong("seq"))
            assertEquals(4L, activePayload?.getLong("serviceGeneration"))
            assertEquals(true, activePayload?.getBoolean("active"))
            assertEquals("began", activePayload?.getString("phase"))
            assertEquals("call", activePayload?.getString("kind"))
            assertEquals(2, activePayload?.getInt("audioMode"))
            assertEquals(1_700_000_000_000L, activePayload?.getLong("timestampMs"))
        } finally {
            plugin.handleOnDestroy()
            MediaPlaybackService.activeInstance = previousService
        }
    }

    @Test
    fun getNetworkStateResolvesMainActivitySnapshotAndFallsBackToDefaultSnapshot() {
        val plugin = newInlineMainPlugin()
        try {
            // 1) Without attached MainActivity, falls back to default NetworkSnapshot.
            val fallbackCall = CapturingPluginCall("getNetworkState")
            plugin.getNetworkState(fallbackCall)
            assertEquals(1, fallbackCall.resolveCount.get())
            val fallbackPayload = fallbackCall.resolvedData.get()
            assertNotNull(fallbackPayload)
            assertEquals(0L, fallbackPayload?.getLong("seq"))
            assertEquals(true, fallbackPayload?.getBoolean("connected"))
            assertEquals(true, fallbackPayload?.getBoolean("validated"))
            assertEquals("other", fallbackPayload?.getString("transport"))
            assertEquals(false, fallbackPayload?.getBoolean("metered"))
            assertEquals(false, fallbackPayload?.getBoolean("dataSaver"))
            assertEquals("0", fallbackPayload?.getString("networkHandle"))
            assertEquals(0L, fallbackPayload?.getLong("generation"))
            assertEquals("initial", fallbackPayload?.getString("reason"))

            // 2) With MainActivity attached via Bridge, resolves live currentNetworkSnapshot.
            val unsafeClass = Class.forName("sun.misc.Unsafe")
            val unsafe = unsafeClass.getDeclaredField("theUnsafe").apply { isAccessible = true }.get(null)
            val allocateInstance = unsafeClass.getMethod("allocateInstance", Class::class.java)
            val mainActivity = allocateInstance.invoke(unsafe, MainActivity::class.java) as MainActivity
            val expectedSnapshot = NetworkSnapshot(
                connected = true,
                validated = false,
                transport = NetworkTransportKind.CELLULAR,
                metered = true,
                dataSaver = true,
                networkHandle = 88L,
                seq = 12L,
                reason = "capabilities_changed",
                generation = 5L,
            )
            MainActivity::class.java.getDeclaredField("networkTracker").apply {
                isAccessible = true
                set(mainActivity, NetworkTransitionTracker(expectedSnapshot))
            }
            val bridge = allocateInstance.invoke(unsafe, Bridge::class.java) as Bridge
            Bridge::class.java.getDeclaredField("context").apply {
                isAccessible = true
                set(bridge, mainActivity)
            }
            plugin.bridge = bridge

            val liveCall = CapturingPluginCall("getNetworkState")
            plugin.getNetworkState(liveCall)
            assertEquals(1, liveCall.resolveCount.get())
            val livePayload = liveCall.resolvedData.get()
            assertNotNull(livePayload)
            assertEquals(12L, livePayload?.getLong("seq"))
            assertEquals(true, livePayload?.getBoolean("connected"))
            assertEquals(false, livePayload?.getBoolean("validated"))
            assertEquals("cellular", livePayload?.getString("transport"))
            assertEquals(true, livePayload?.getBoolean("metered"))
            assertEquals(true, livePayload?.getBoolean("dataSaver"))
            assertEquals("88", livePayload?.getString("networkHandle"))
            assertEquals(5L, livePayload?.getLong("generation"))
            assertEquals("capabilities_changed", livePayload?.getString("reason"))
        } finally {
            plugin.bridge = null
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun updateMediaStateNormalizesRepeatAndShuffleModesAcrossValidCaseVariantsAndFallbacks() {
        val plugin = newInlineMainPlugin()
        val capturedSnapshots = mutableListOf<MediaPlaybackStateSnapshot>()
        plugin.mediaStateDispatcherOverride = { capturedSnapshots.add(it) }

        try {
            val cases = listOf(
                Triple("one", "all", "one" to "all"),
                Triple("all", "group", "all" to "all"),
                Triple("group", "on", "all" to "all"),
                Triple("  ONE  ", "  True ", "one" to "all"),
                Triple("  All ", "  NONE ", "all" to "none"),
                Triple("off", "none", "off" to "none"),
                Triple("", "   ", "off" to "none"),
                Triple(null, null, "off" to "none"),
                Triple("invalid_loop", "invalid_shuffle", "off" to "none"),
            )

            for ((rawRepeat, rawShuffle, expected) in cases) {
                val payload = JSObject().apply {
                    put("title", "Mode Track")
                    if (rawRepeat != null) put("repeatMode", rawRepeat)
                    if (rawShuffle != null) put("shuffleMode", rawShuffle)
                }
                val call = CapturingPluginCall("updateMediaState", payload)
                plugin.updateMediaState(call)
                assertEquals(1, call.resolveCount.get())
                val snap = capturedSnapshots.last()
                assertEquals("Unexpected repeatMode for raw='$rawRepeat'", expected.first, snap.repeatMode)
                assertEquals("Unexpected shuffleMode for raw='$rawShuffle'", expected.second, snap.shuffleMode)
            }
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun notifyMediaBridgeReadyReplaysBufferedModeActionsWithTrimmedModeValues() {
        val previousPending = MediaPlaybackService.pendingResumeCommand
        val previousReady = MediaPlaybackService.frontendBridgeReady
        val plugin = newInlineMainPlugin()
        try {
            MediaPlaybackService.pendingResumeCommand = null
            MediaPlaybackService.frontendBridgeReady = false

            // 1) Blank mode strings are trimmed to null; non-blank mode values are trimmed and buffered.
            plugin.dispatchMediaAction("setRepeatMode", positionMs = null, repeatMode = "   ")
            plugin.dispatchMediaAction("setRepeatMode", positionMs = null, repeatMode = "  one  ")
            val repeatReadyCall = CapturingPluginCall("notifyMediaBridgeReady")
            plugin.notifyMediaBridgeReady(repeatReadyCall)
            assertEquals(1, repeatReadyCall.resolveCount.get())
            val repeatPending = repeatReadyCall.resolvedData.get()?.getJSObject("pendingAction")
            assertNotNull(repeatPending)
            assertEquals("setRepeatMode", repeatPending?.getString("action"))
            assertEquals("one", repeatPending?.getString("repeatMode"))
            assertFalse(repeatPending?.has("shuffleMode") == true)

            // 2) After page reload reset, shuffle mode action is buffered and replayed on readiness.
            plugin.resetMediaBridgeForPageReload()
            plugin.dispatchMediaAction("setShuffleMode", positionMs = null, shuffleMode = "  all  ")
            val shuffleReadyCall = CapturingPluginCall("notifyMediaBridgeReady")
            plugin.notifyMediaBridgeReady(shuffleReadyCall)
            assertEquals(1, shuffleReadyCall.resolveCount.get())
            val shufflePending = shuffleReadyCall.resolvedData.get()?.getJSObject("pendingAction")
            assertNotNull(shufflePending)
            assertEquals("setShuffleMode", shufflePending?.getString("action"))
            assertEquals("all", shufflePending?.getString("shuffleMode"))
            assertFalse(shufflePending?.has("repeatMode") == true)

            // 3) Blank repeat/shuffle strings are omitted from pending payload.
            plugin.resetMediaBridgeForPageReload()
            plugin.dispatchMediaAction("setShuffleMode", positionMs = null, shuffleMode = "   ")
            val blankModeCall = CapturingPluginCall("notifyMediaBridgeReady")
            plugin.notifyMediaBridgeReady(blankModeCall)
            val blankPending = blankModeCall.resolvedData.get()?.getJSObject("pendingAction")
            assertNotNull(blankPending)
            assertEquals("setShuffleMode", blankPending?.getString("action"))
            assertFalse(blankPending?.has("shuffleMode") == true)
        } finally {
            plugin.handleOnDestroy()
            MediaPlaybackService.pendingResumeCommand = previousPending
            MediaPlaybackService.frontendBridgeReady = previousReady
        }
    }

    @Test
    fun externalLaunchMethodsDispatchToMainThreadAndSettleDeterministicallyOnDestroy() {
        val posted = ArrayList<Runnable>()
        val isMainThread = AtomicBoolean(false)
        val plugin = FoliaAndroidPlugin().apply {
            isOnMainThreadOverride = { isMainThread.get() }
            mainThreadPosterOverride = { posted.add(it) }
            mainThreadClearOverride = { posted.clear() }
            packageNameOverride = "top.izuna.foliamajor.android"
            uriParserOverride = { raw -> if (raw.isEmpty()) null else TestUri(raw) }
        }

        val safLaunchedOnMain = AtomicBoolean(false)
        val urlLaunchedOnMain = AtomicBoolean(false)
        val settingsLaunchedOnMain = AtomicBoolean(false)
        val shareLaunchedOnMain = AtomicBoolean(false)

        plugin.startActivityForResultOverride = { _, _, _ ->
            safLaunchedOnMain.set(isMainThread.get())
        }
        plugin.externalUrlLauncherOverride = { url ->
            urlLaunchedOnMain.set(isMainThread.get())
            BrowserLaunchResult(
                launched = true,
                mode = BrowserLaunchMode.CUSTOM_TABS,
                browserPackage = "com.android.chrome",
                errorCode = null,
                url = url,
            )
        }
        val activityLaunchCount = AtomicInteger(0)
        plugin.startActivityOverride = {
            if (activityLaunchCount.incrementAndGet() == 1) {
                settingsLaunchedOnMain.set(isMainThread.get())
            } else {
                shareLaunchedOnMain.set(isMainThread.get())
            }
        }

        try {
            // 1. Invoke all 4 methods from background thread -> none executes synchronously, all post to main thread.
            val pickCall = CapturingPluginCall("pickLocalDirectory")
            val urlCall = CapturingPluginCall("openExternalUrl", JSObject().put("url", "https://folia.example/help"))
            val settingsCall = CapturingPluginCall("openAppSettings", JSObject().put("target", "notifications"))
            val shareCall = CapturingPluginCall("shareText", JSObject().put("text", "Hello Folia"))

            plugin.pickLocalDirectory(pickCall)
            plugin.openExternalUrl(urlCall)
            plugin.openAppSettings(settingsCall)
            plugin.shareText(shareCall)

            assertEquals(4, posted.size)
            assertFalse(safLaunchedOnMain.get())
            assertFalse(urlLaunchedOnMain.get())
            assertFalse(settingsLaunchedOnMain.get())
            assertFalse(shareLaunchedOnMain.get())
            assertEquals(0, urlCall.resolveCount.get())
            assertEquals(0, settingsCall.resolveCount.get())
            assertEquals(0, shareCall.resolveCount.get())

            // Drain posted runnables on main thread -> all 4 execute on main thread and resolve.
            isMainThread.set(true)
            val toRun = ArrayList(posted)
            posted.clear()
            toRun.forEach { it.run() }

            assertTrue(safLaunchedOnMain.get())
            assertTrue(urlLaunchedOnMain.get())
            assertTrue(settingsLaunchedOnMain.get())
            assertTrue(shareLaunchedOnMain.get())
            assertEquals(1, urlCall.resolveCount.get())
            assertEquals(1, settingsCall.resolveCount.get())
            assertEquals(1, shareCall.resolveCount.get())

            // 2. Invoke all 4 methods from background thread, then destroy before main-thread drain -> deterministic settlement.
            isMainThread.set(false)
            val pickDestroyCall = CapturingPluginCall("pickLocalDirectory")
            val urlDestroyCall = CapturingPluginCall("openExternalUrl", JSObject().put("url", "https://folia.example/help"))
            val settingsDestroyCall = CapturingPluginCall("openAppSettings", JSObject().put("target", "app"))
            val shareDestroyCall = CapturingPluginCall("shareText", JSObject().put("text", "Hello Folia"))

            plugin.pickLocalDirectory(pickDestroyCall)
            plugin.openExternalUrl(urlDestroyCall)
            plugin.openAppSettings(settingsDestroyCall)
            plugin.shareText(shareDestroyCall)
            assertEquals(4, posted.size)

            plugin.handleOnDestroy()

            assertEquals(1, pickDestroyCall.resolveCount.get())
            assertEquals("failed", pickDestroyCall.resolvedData.get()?.getString("status"))
            assertEquals("picker-failed", pickDestroyCall.resolvedData.get()?.getString("reason"))
            assertEquals(1, urlDestroyCall.rejectCount.get())
            assertEquals(1, settingsDestroyCall.rejectCount.get())
            assertEquals(1, shareDestroyCall.rejectCount.get())
        } finally {
            if (!plugin.isDestroyed.get()) {
                plugin.handleOnDestroy()
            }
        }
    }

    @Test
    fun getLaunchContextResolvesDefaultColdStartAndRestoredSnapshots() {
        val plugin = newInlineMainPlugin()
        try {
            // Default without attached MainActivity resolves as cold start.
            val coldCall = CapturingPluginCall("getLaunchContext")
            plugin.getLaunchContext(coldCall)
            assertEquals(1, coldCall.resolveCount.get())
            assertEquals(false, coldCall.resolvedData.get()?.getBoolean("restoredFromSavedState"))
            assertEquals(false, coldCall.resolvedData.get()?.getBoolean("immersiveRequested"))
            assertEquals(false, coldCall.resolvedData.get()?.getBoolean("lightSystemBarsRequested"))

            // Restored Activity snapshot propagates all 3 flags accurately.
            plugin.getLaunchContextOverride = {
                AndroidLaunchContextSnapshot(
                    restoredFromSavedState = true,
                    immersiveRequested = true,
                    lightSystemBarsRequested = false,
                )
            }
            val restoredCall = CapturingPluginCall("getLaunchContext")
            plugin.getLaunchContext(restoredCall)
            assertEquals(1, restoredCall.resolveCount.get())
            assertEquals(true, restoredCall.resolvedData.get()?.getBoolean("restoredFromSavedState"))
            assertEquals(true, restoredCall.resolvedData.get()?.getBoolean("immersiveRequested"))
            assertEquals(false, restoredCall.resolvedData.get()?.getBoolean("lightSystemBarsRequested"))
        } finally {
            if (!plugin.isDestroyed.get()) {
                plugin.handleOnDestroy()
            }
        }
    }

    // -------------------------------------------------------------------------
    // NetEase API async plugin transport
    // -------------------------------------------------------------------------

    @Test
    fun neteaseApiRequestRunsOnDedicatedExecutorAndPropagatesStatusCodesAndBodies() {
        val fakeClockMs = AtomicReference(1_000L)
        val shouldFailUpstream = AtomicBoolean(false)
        val client = OkHttpClient.Builder()
            .addInterceptor { chain ->
                val req = chain.request()
                if (shouldFailUpstream.get()) {
                    throw IOException("simulated upstream disconnect")
                }
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body("""{"code":200,"chorus":[{"startTime":1000,"endTime":5000}]}""".toResponseBody("application/json".toMediaType()))
                    .build()
            }
            .build()
        val neteaseBridge = NeteaseBridge(httpClient = client)
        val plugin = newInlineMainPlugin().apply {
            neteaseBridgeOverride = neteaseBridge
            clockMsOverride = { fakeClockMs.get() }
        }
        try {
            // 1) Missing route rejects immediately.
            val emptyRouteCall = CapturingPluginCall("neteaseApiRequest", JSObject())
            plugin.neteaseApiRequest(emptyRouteCall)
            assertEquals(1, emptyRouteCall.rejectCount.get())
            assertEquals("Missing NetEase API route", emptyRouteCall.rejectedMessage.get())

            // 2) 200 OK runs asynchronously on folia-plugin-netease-api-* thread.
            val okCall = CapturingPluginCall(
                "neteaseApiRequest",
                JSObject().apply {
                    put("route", "/song/chorus")
                    put("query", "id=12345&cookie=MUSIC_U%3Dsecret_unit_token")
                },
            )
            plugin.neteaseApiRequest(okCall)
            assertTrue("Expected 200 call to resolve", okCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertTrue(
                "Expected execution on folia-plugin-netease-api- thread, got ${okCall.resolvedThreadName.get()}",
                okCall.resolvedThreadName.get().orEmpty().startsWith("folia-plugin-netease-api-"),
            )
            assertEquals(200, okCall.resolvedData.get()?.getInt("statusCode"))
            val okBody = JSONObject(okCall.resolvedData.get()?.getString("bodyJson").orEmpty())
            assertEquals(200, okBody.getInt("code"))

            // 3) 400 Bad Request (missing required key on /login/qr/create).
            val badReqCall = CapturingPluginCall(
                "neteaseApiRequest",
                JSObject().apply { put("route", "/login/qr/create") },
            )
            plugin.neteaseApiRequest(badReqCall)
            assertTrue("Expected 400 call to resolve", badReqCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals(400, badReqCall.resolvedData.get()?.getInt("statusCode"))

            // 4) 404 Not Found for unsupported route.
            val notFoundCall = CapturingPluginCall(
                "neteaseApiRequest",
                JSObject().apply { put("route", "/unsupported/route") },
            )
            plugin.neteaseApiRequest(notFoundCall)
            assertTrue("Expected 404 call to resolve", notFoundCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals(404, notFoundCall.resolvedData.get()?.getInt("statusCode"))

            // 5) 502 Bad Gateway when upstream fails.
            shouldFailUpstream.set(true)
            val badGatewayCall = CapturingPluginCall(
                "neteaseApiRequest",
                JSObject().apply {
                    put("route", "/song/chorus")
                    put("query", "id=99999&cookie=MUSIC_U%3Dsecret_unit_token")
                },
            )
            plugin.neteaseApiRequest(badGatewayCall)
            assertTrue("Expected 502 call to resolve", badGatewayCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals(502, badGatewayCall.resolvedData.get()?.getInt("statusCode"))
        } finally {
            neteaseBridge.close()
            if (!plugin.isDestroyed.get()) {
                plugin.handleOnDestroy()
            }
        }
    }

    @Test
    fun neteaseApiRequestReturns504WhenQueuedPastTimeoutMs() {
        val fakeClockMs = AtomicReference(1_000L)
        val neteaseBridge = NeteaseBridge(httpClient = OkHttpClient())
        val plugin = newInlineMainPlugin().apply {
            neteaseBridgeOverride = neteaseBridge
            clockMsOverride = { fakeClockMs.get() }
        }
        val gate = CountDownLatch(1)
        val workersBusy = CountDownLatch(6)
        try {
            repeat(6) {
                plugin.neteaseApiExecutor.execute {
                    workersBusy.countDown()
                    gate.await(5, TimeUnit.SECONDS)
                }
            }
            assertTrue(workersBusy.await(2, TimeUnit.SECONDS))
            val timeoutCall = CapturingPluginCall(
                "neteaseApiRequest",
                JSObject().apply {
                    put("route", "/song/chorus")
                    put("query", "id=88888")
                    put("timeoutMs", 500)
                },
            )
            plugin.neteaseApiRequest(timeoutCall)
            fakeClockMs.set(2_000L)
            gate.countDown()
            assertTrue("Expected 504 call to resolve", timeoutCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals(504, timeoutCall.resolvedData.get()?.getInt("statusCode"))
            val timeoutBody = JSONObject(timeoutCall.resolvedData.get()?.getString("bodyJson").orEmpty())
            assertEquals(504, timeoutBody.getInt("code"))
        } finally {
            gate.countDown()
            neteaseBridge.close()
            if (!plugin.isDestroyed.get()) {
                plugin.handleOnDestroy()
            }
        }
    }

    @Test
    fun neteaseApiRequestRejectsDeterministicallyOnSaturationAndDestroy() {
        val neteaseBridge = NeteaseBridge(OkHttpClient())
        val plugin = newInlineMainPlugin().apply {
            neteaseBridgeOverride = neteaseBridge
        }
        val release = CountDownLatch(1)
        val workersEntered = CountDownLatch(6)
        try {
            // Fill all 6 worker threads + 64 bounded queue slots (70 total).
            repeat(70) {
                plugin.neteaseApiExecutor.execute {
                    workersEntered.countDown()
                    release.await(5, TimeUnit.SECONDS)
                }
            }
            assertTrue(workersEntered.await(2, TimeUnit.SECONDS))

            val saturatedCall = CapturingPluginCall(
                "neteaseApiRequest",
                JSObject().apply { put("route", "/login/status") },
            )
            plugin.neteaseApiRequest(saturatedCall)
            assertEquals(1, saturatedCall.rejectCount.get())
            assertEquals("NetEase API executor is saturated", saturatedCall.rejectedMessage.get())
        } finally {
            release.countDown()
            plugin.handleOnDestroy()
        }

        // After destroy, new calls are rejected deterministically.
        val destroyedCall = CapturingPluginCall(
            "neteaseApiRequest",
            JSObject().apply { put("route", "/login/status") },
        )
        plugin.neteaseApiRequest(destroyedCall)
        assertEquals(1, destroyedCall.rejectCount.get())
        assertEquals("NetEase API request cancelled", destroyedCall.rejectedMessage.get())
        neteaseBridge.close()
    }
}
