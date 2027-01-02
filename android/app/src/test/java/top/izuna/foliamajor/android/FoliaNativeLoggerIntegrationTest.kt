package top.izuna.foliamajor.android

// 覆盖 FoliaNativeLogger 契约、AndroidNativeLogger 脱敏格式及 7 个核心原生协作者异常日志与降级行为的纯 JVM 单元测试。
import android.content.Context
import android.content.ContextWrapper
import android.media.AudioManager
import android.media.TestAudioManager
import android.os.Handler
import android.os.Looper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import top.izuna.foliamajor.android.local.ExternalAudioStageResult
import top.izuna.foliamajor.android.local.ExternalAudioStagingStore
import top.izuna.foliamajor.android.media.AudioInterruptionObserver
import top.izuna.foliamajor.android.media.MediaArtworkCache
import top.izuna.foliamajor.android.media.MediaPlaybackStateSnapshot
import top.izuna.foliamajor.android.media.RecentPlaybackStorage
import top.izuna.foliamajor.android.media.RecentPlaybackStore
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.Socket
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class FoliaNativeLoggerIntegrationTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun formatMessageAndAndroidNativeLoggerRedactExceptionDetails() {
        val secretErr = SecurityException("token=super-secret-value content://private/track.mp3")
        val formatted = FoliaNativeLogger.formatMessage(
            tag = "AudioInterruptionObserver",
            operation = "registerAudioDeviceCallback",
            message = "Permission denied while registering audio device callback",
            err = secretErr,
        )
        assertEquals(
            "[AudioInterruptionObserver] [registerAudioDeviceCallback] Permission denied while registering audio device callback (SecurityException)",
            formatted,
        )
        assertFalse(formatted.contains("super-secret-value"))
        assertFalse(formatted.contains("content://private"))

        val warnSinkCalls = mutableListOf<Pair<String, String>>()
        val debugSinkCalls = mutableListOf<Pair<String, String>>()
        val adapter = AndroidNativeLogger(
            tag = "TestTag",
            warnSink = { tag, msg -> warnSinkCalls.add(tag to msg) },
            debugSink = { tag, msg -> debugSinkCalls.add(tag to msg) },
        )
        adapter.warn("opWarn", "Warn happened", secretErr)
        adapter.debug("opDebug", "Debug happened", null)

        assertEquals(listOf("TestTag" to "[TestTag] [opWarn] Warn happened (SecurityException)"), warnSinkCalls)
        assertEquals(listOf("TestTag" to "[TestTag] [opDebug] Debug happened"), debugSinkCalls)

        // NOOP must never throw.
        FoliaNativeLogger.NOOP.warn("noop", "ignored", secretErr)
        FoliaNativeLogger.NOOP.debug("noop", "ignored", secretErr)
    }

    @Test
    fun audioInterruptionObserverLogsQueryAndCallbackRegistrationFailuresWithoutCrashing() {
        val audioManager = TestAudioManager().apply {
            isMusicActiveError = IllegalStateException("music active query failed")
            modeError = RuntimeException("mode query failed")
            activePlaybackConfigsError = SecurityException("playback configs denied")
            getDevicesError = SecurityException("devices denied")
            registerDeviceCallbackError = SecurityException("device callback denied")
            addModeChangedListenerError = IllegalStateException("mode listener rejected")
            registerPlaybackCallbackError = IllegalArgumentException("playback callback rejected")
        }
        val appContext = object : ContextWrapper(null) {
            override fun getApplicationContext(): Context = this
            override fun getSystemService(name: String): Any? =
                if (name == Context.AUDIO_SERVICE) audioManager else null
        }
        val logger = RecordingNativeLogger("AudioInterruptionObserver")
        val observer = AudioInterruptionObserver(
            context = appContext,
            mainHandler = Handler(Looper.getMainLooper()),
            sdkIntProvider = { 33 },
            logger = logger,
            onEvent = {},
        )

        assertFalse(observer.isMusicActive())
        assertEquals(AudioManager.MODE_NORMAL, observer.readCurrentAudioMode())
        assertEquals(emptyList<Int>(), observer.readCurrentPlaybackUsages())
        assertEquals(emptyList<Int>(), observer.readCurrentOutputDeviceTypes())

        observer.start()

        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.WARN, "isMusicActive", "IllegalStateException"))
        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.WARN, "readCurrentAudioMode", "RuntimeException"))
        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.WARN, "readActivePlaybackUsages", "SecurityException"))
        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.WARN, "readCurrentOutputDeviceTypes", "SecurityException"))
        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.WARN, "registerAudioDeviceCallback", "SecurityException"))
        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.WARN, "registerModeChangedListener", "IllegalStateException"))
        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.WARN, "registerPlaybackCallback", "IllegalArgumentException"))
    }

    @Test
    fun audioInterruptionObserverLogsUnregisterCleanupFailuresAtDebugLevel() {
        val audioManager = TestAudioManager().apply {
            unregisterDeviceCallbackError = IllegalStateException("device unregister failed")
            removeModeChangedListenerError = RuntimeException("mode listener unregister failed")
            unregisterPlaybackCallbackError = IllegalArgumentException("playback unregister failed")
        }
        val appContext = object : ContextWrapper(null) {
            override fun getApplicationContext(): Context = this
            override fun getSystemService(name: String): Any? =
                if (name == Context.AUDIO_SERVICE) audioManager else null
        }
        val logger = RecordingNativeLogger("AudioInterruptionObserver")
        val observer = AudioInterruptionObserver(
            context = appContext,
            mainHandler = Handler(Looper.getMainLooper()),
            sdkIntProvider = { 33 },
            logger = logger,
            onEvent = {},
        )

        observer.start()
        observer.stop()

        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.DEBUG, "unregisterAudioDeviceCallback", "IllegalStateException"))
        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.DEBUG, "unregisterModeChangedListener", "RuntimeException"))
        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.DEBUG, "unregisterPlaybackCallback", "IllegalArgumentException"))
    }

    @Test
    fun androidStagedExportServerLogsMalformedRequestPayloadTooLargeAndCloseCallbackErrors() {
        val cacheDir = tempFolder.newFolder("export-log-cache")
        val logger = RecordingNativeLogger("AndroidStagedExportServer")
        val closedLatch = CountDownLatch(1)
        val executor = Executors.newSingleThreadExecutor()
        val server = AndroidStagedExportServer(
            cacheDir = cacheDir,
            maxBytes = 8L,
            sessionTimeoutMs = 5_000L,
            onSessionClosed = { _, _ ->
                closedLatch.countDown()
                error("Simulated session close callback failure")
            },
            logger = logger,
        )
        try {
            server.start(executor)

            // 1. Malformed HTTP request line -> HTTP 400 + warn("readRequestHead", IOException)
            Socket("127.0.0.1", server.port).use { socket ->
                socket.getOutputStream().write("BADLINE\r\n\r\n".toByteArray(StandardCharsets.US_ASCII))
                socket.getOutputStream().flush()
                val response = socket.getInputStream().bufferedReader(StandardCharsets.UTF_8).readText()
                assertTrue("Expected HTTP 400, got: $response", response.startsWith("HTTP/1.1 400"))
            }

            // 2. Chunked upload exceeding maxBytes -> HTTP 413 + warn("streamUpload", PayloadTooLargeException)
            val oversized = ByteArray(32) { 0x42 }
            val conn = (URL(server.uploadUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "PUT"
                doOutput = true
                setChunkedStreamingMode(16)
                setRequestProperty("Origin", "https://localhost")
                setRequestProperty("X-Folia-Export-Token", server.token)
            }
            conn.outputStream.use { out ->
                out.write(oversized)
                out.flush()
            }
            assertEquals(413, conn.responseCode)
            conn.disconnect()

            assertTrue(closedLatch.await(3, TimeUnit.SECONDS))
            // Wait briefly for onFailure after onSessionClosed throws
            val deadline = System.currentTimeMillis() + 2_000L
            while (!logger.hasEntry(RecordingNativeLogger.Level.WARN, "onSessionClosed", "IllegalStateException") &&
                System.currentTimeMillis() < deadline
            ) {
                Thread.sleep(10L)
            }

            assertTrue(logger.hasEntry(RecordingNativeLogger.Level.WARN, "readRequestHead", "IOException"))
            assertTrue(logger.hasEntry(RecordingNativeLogger.Level.WARN, "streamUpload", "PayloadTooLargeException"))
            assertTrue(logger.hasEntry(RecordingNativeLogger.Level.WARN, "onSessionClosed", "IllegalStateException"))
        } finally {
            server.abort()
            executor.shutdownNow()
        }
    }

    @Test
    fun androidSystemHealthProbeLogsWarningsAndReturnsNullOnSystemServiceExceptions() {
        val failingContext = object : ContextWrapper(null) {
            override fun getSystemService(name: String): Any? {
                throw SecurityException("System service $name blocked")
            }

            override fun checkPermission(permission: String, pid: Int, uid: Int): Int {
                error("Permission check unavailable")
            }
        }
        val logger = RecordingNativeLogger("AndroidSystemHealthProbe")
        val probe = AndroidSystemHealthProbe(
            context = failingContext,
            sdkIntProvider = { 33 },
            logger = logger,
        )

        assertNull(probe.isIgnoringBatteryOptimizations("top.izuna.foliamajor.android"))
        assertNull(probe.isPowerSaveMode())
        assertNull(probe.isBackgroundRestricted())
        assertNull(probe.areNotificationsEnabled())
        assertNull(probe.isPostNotificationsPermissionGranted())
        assertNull(probe.isMediaChannelMuted("folia_media_playback"))

        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.WARN, "isIgnoringBatteryOptimizations", "SecurityException"))
        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.WARN, "isPowerSaveMode", "SecurityException"))
        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.WARN, "isBackgroundRestricted", "SecurityException"))
        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.WARN, "areNotificationsEnabled", "SecurityException"))
        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.WARN, "isPostNotificationsPermissionGranted", "IllegalStateException"))
        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.WARN, "isMediaChannelMuted", "SecurityException"))
    }

    @Test
    fun foliaHttpClientsLogsCanonicalizationFallbackAtDebugLevel() {
        val previousLogger = FoliaHttpClients.logger
        val logger = RecordingNativeLogger("FoliaHttpClients")
        try {
            FoliaHttpClients.logger = logger
            // NUL character in path causes File.getCanonicalPath() to throw IOException on JVM.
            val invalidRoot = File("/tmp/folia-invalid-\u0000-cache")
            FoliaHttpClients.evictCoverCacheForDir(invalidRoot)
            assertTrue(logger.hasEntry(RecordingNativeLogger.Level.DEBUG, "evictCoverCacheForDir", "IOException"))
        } finally {
            FoliaHttpClients.logger = previousLogger
        }
    }

    @Test
    fun recentPlaybackStoreLogsParseWriteAndClearFailuresWhilePreservingInMemoryFallback() {
        val failingStorage = object : RecentPlaybackStorage {
            override fun read(): String = "{invalid-json"
            override fun write(rawJson: String) {
                throw IOException("Disk full")
            }

            override fun clear() {
                error("Prefs unavailable")
            }
        }
        val logger = RecordingNativeLogger("RecentPlaybackStore")
        val store = RecentPlaybackStore(
            storage = failingStorage,
            logger = logger,
        )

        assertNull(store.load())
        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.WARN, "parseSnapshot", "JSONException"))

        val recorded = store.recordState(
            MediaPlaybackStateSnapshot(
                mediaId = "track-1",
                title = "Track One",
                artist = "Artist",
                album = "Album",
                coverUrl = "",
                isPlaying = false,
                durationMs = 180_000L,
                positionMs = 1_000L,
            ),
            nowWallMs = 10_000L,
        )
        assertEquals("track-1", recorded?.recentTrack?.mediaId)
        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.WARN, "persistSnapshot", "IOException"))

        store.clear()
        assertNull(store.load())
        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.WARN, "clear", "IllegalStateException"))
    }

    @Test
    fun mediaArtworkCacheLogsAtomicWriteAndCanonicalizationFailuresWithoutCrashing() {
        // 1. Canonicalization IOException fallback in directoryLockFor / canonicalArtworkDirKey
        val canonicalLogger = RecordingNativeLogger("MediaArtworkCache")
        val badRoot = object : File(tempFolder.newFolder("artwork-bad-canonical"), "root") {
            override fun getCanonicalFile(): File {
                throw IOException("Simulated canonicalFile failure")
            }

            override fun getCanonicalPath(): String {
                throw IOException("Simulated canonicalPath failure")
            }
        }
        MediaArtworkCache.directoryLockFor(badRoot, canonicalLogger)
        assertTrue(canonicalLogger.hasEntry(RecordingNativeLogger.Level.DEBUG, "canonicalArtworkDirKey", "IOException"))

        // 2. Atomic write failure when media_artwork path is occupied by a regular file
        val writeRoot = tempFolder.newFolder("artwork-write-fail")
        val blockingFile = File(writeRoot, MediaArtworkCache.ARTWORK_CACHE_SUBDIR)
        assertTrue(blockingFile.createNewFile())
        val writeLogger = RecordingNativeLogger("MediaArtworkCache")
        val cache = MediaArtworkCache(
            rootCacheDir = writeRoot,
            logger = writeLogger,
        )
        val stored = cache.storeInlineDataUrl("data:image/png;base64,iVBORw0KGgo=")
        assertNull(stored)
        assertTrue(writeLogger.hasEntry(RecordingNativeLogger.Level.WARN, "writeBytesAtomically", "FileNotFoundException"))
    }

    @Test
    fun mainActivityExternalAudioCoordinatorLogsMimeFallbackAndExecutorRejection() {
        val logger = RecordingNativeLogger("ExternalAudioCoordinator")
        val input = ExternalAudioIntentExtractInput(
            action = IncomingIntentParser.ACTION_VIEW,
            mimeType = "application/octet-stream",
            dataUri = ExternalAudioUriCandidate(
                rawUri = "content://provider/opaque-1",
                scheme = "content",
                lastPathSegment = "opaque-1",
            ),
        )

        assertNull(
            MainActivityExternalAudioCoordinator.extractCandidateIntent(
                input = input,
                mimeTypeResolver = { throw SecurityException("Missing URI grant") },
                logger = logger,
            ),
        )
        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.DEBUG, "extractCandidateIntent", "SecurityException"))

        assertNull(
            MainActivityExternalAudioCoordinator.extractCandidateIntent(
                input = input,
                mimeTypeResolver = { throw IllegalArgumentException("Malformed URI") },
                logger = logger,
            ),
        )
        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.DEBUG, "extractCandidateIntent", "IllegalArgumentException"))
    }

    @Test
    fun mainActivityExternalAudioCoordinatorLogsExecutorRejection() {
        val logger = RecordingNativeLogger("ExternalAudioCoordinator")
        val delivered = AtomicReference<ExternalIntentPayload?>()
        MainActivityExternalAudioCoordinator.handleIncomingExternalAudio(
            action = IncomingIntentParser.ACTION_VIEW,
            mimeType = "audio/mpeg",
            candidateUris = listOf("content://media/external/audio/42"),
            nextSeq = { 99L },
            onClearConsumedIntent = {},
            activeProtectedIdsProvider = { emptySet() },
            stageUri = { _, _, _, _, _ -> ExternalAudioStageResult.Failure(ExternalAudioStagingStore.REASON_UNREADABLE_AUDIO) },
            executeAsync = { throw RejectedExecutionException("Executor shut down") },
            runOnUiThread = { it.run() },
            isHostDestroyedOrFinishing = { false },
            onDeliverPayload = { delivered.set(it) },
            logger = logger,
        )

        assertEquals(IncomingIntentParser.KIND_UNSUPPORTED, delivered.get()?.kind)
        assertEquals(ExternalAudioStagingStore.REASON_UNREADABLE_AUDIO, delivered.get()?.reason)
        assertTrue(logger.hasEntry(RecordingNativeLogger.Level.WARN, "handleIncomingExternalAudio", "RejectedExecutionException"))
    }
}
