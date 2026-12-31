package top.izuna.foliamajor.android.media

import android.app.Notification
import android.content.ComponentName
import android.content.ContextWrapper
import android.content.Intent
import android.os.Build
import android.os.Parcelable
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import android.view.KeyEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.Future

// MediaPlaybackService.onStartCommand 进程内随机令牌鉴权纯 JVM 单元测试（零 Robolectric/Mockito）。

class MediaPlaybackCommandAuthTest {

    private class RecordingIntent : Intent() {
        private var recordedAction: String? = null
        private val stringExtras = LinkedHashMap<String, String?>()
        private val boolExtras = LinkedHashMap<String, Boolean>()
        private val longExtras = LinkedHashMap<String, Long>()
        private val intExtras = LinkedHashMap<String, Int>()
        private val parcelableExtras = LinkedHashMap<String, Parcelable?>()

        override fun setAction(action: String?): Intent {
            recordedAction = action
            return this
        }

        override fun getAction(): String? = recordedAction

        override fun putExtra(name: String?, value: String?): Intent {
            if (name != null) {
                stringExtras[name] = value
            }
            return this
        }

        override fun getStringExtra(name: String?): String? =
            if (name != null) stringExtras[name] else null

        override fun putExtra(name: String?, value: Boolean): Intent {
            if (name != null) {
                boolExtras[name] = value
            }
            return this
        }

        override fun getBooleanExtra(name: String?, defaultValue: Boolean): Boolean =
            if (name != null && boolExtras.containsKey(name)) boolExtras.getValue(name) else defaultValue

        override fun putExtra(name: String?, value: Long): Intent {
            if (name != null) {
                longExtras[name] = value
            }
            return this
        }

        override fun getLongExtra(name: String?, defaultValue: Long): Long =
            if (name != null && longExtras.containsKey(name)) longExtras.getValue(name) else defaultValue

        override fun putExtra(name: String?, value: Int): Intent {
            if (name != null) {
                intExtras[name] = value
            }
            return this
        }

        override fun getIntExtra(name: String?, defaultValue: Int): Int =
            if (name != null && intExtras.containsKey(name)) intExtras.getValue(name) else defaultValue

        override fun putExtra(name: String?, value: Parcelable?): Intent {
            if (name != null) {
                parcelableExtras[name] = value
            }
            return this
        }

        @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION", "UNCHECKED_CAST")
        override fun <T : Parcelable?> getParcelableExtra(name: String?): T? =
            if (name != null) parcelableExtras[name] as? T else null

        @Suppress("UNCHECKED_CAST")
        override fun <T : Any?> getParcelableExtra(name: String?, clazz: Class<T>): T? {
            val value = if (name != null) parcelableExtras[name] else null
            return if (value != null && clazz.isInstance(value)) value as T else null
        }
    }

    private class InMemoryTokenStorage : InternalCommandTokenStorage {
        var token: String? = null
        override fun read(): String? = token
        override fun write(token: String) {
            this.token = token
        }
    }

    private class InMemoryRecentStorage : RecentPlaybackStorage {
        var raw: String? = null
        override fun read(): String? = raw
        override fun write(rawJson: String) {
            raw = rawJson
        }
        override fun clear() {
            raw = null
        }
    }

    private class RecordingServiceContext : ContextWrapper(null) {
        val startedServices = mutableListOf<Intent>()
        val startedForegroundServices = mutableListOf<Intent>()

        override fun startService(service: Intent?): ComponentName? {
            if (service != null) {
                startedServices.add(service)
            }
            return null
        }

        override fun startForegroundService(service: Intent?): ComponentName? {
            if (service != null) {
                startedForegroundServices.add(service)
            }
            return null
        }
    }

    private class AuthHarnessService : MediaPlaybackService() {
        var testRecentStore: RecentPlaybackStore? = null
        var mediaKeyPressResolver: ((Intent?) -> MediaKeyPress?)? = null
        var elapsedRealtimeMs: Long = 10_000L
        var startForegroundCount: Int = 0
        var stopForegroundCount: Int = 0
        var detachForegroundCount: Int = 0
        var startForegroundError: Exception? = null
        val lifecycleEvents = mutableListOf<String>()
        var launchHostForResumeResult: Boolean = true
        val launchedResumeCommands = mutableListOf<PendingResumeCommand>()
        var notifyCount: Int = 0
        var cancelNotificationCount: Int = 0
        var stopSelfCount: Int = 0
        val stopSelfResultStartIds = mutableListOf<Int>()
        var acquireLocksCount: Int = 0
        var releaseLocksCount: Int = 0
        var setMetadataCount: Int = 0
        var setPlaybackStateCount: Int = 0
        var dispatchMediaButtonIntentCount: Int = 0

        override fun isOnMainThread(): Boolean = true
        override fun currentElapsedRealtimeMs(): Long = elapsedRealtimeMs
        override fun postToMain(runnable: Runnable) {
            runnable.run()
        }
        override fun postDelayedOnMain(runnable: Runnable, delayMs: Long) = Unit
        override fun removeMainCallback(runnable: Runnable) = Unit
        override fun clearMainCallbacks() = Unit
        override fun registerNoisyReceiver() = Unit
        override fun unregisterNoisyReceiver() = Unit
        override fun recentPlaybackStore(): RecentPlaybackStore? = testRecentStore
        override fun submitStateSyncTask(task: Runnable): Future<*>? {
            task.run()
            return null
        }
        override fun extractMediaKeyPress(intent: Intent?): MediaKeyPress? =
            mediaKeyPressResolver?.invoke(intent) ?: super.extractMediaKeyPress(intent)
        override fun dispatchMediaButtonIntent(intent: Intent): Boolean {
            dispatchMediaButtonIntentCount++
            return super.dispatchMediaButtonIntent(intent)
        }
        override fun performBuildNotification(): Notification = Notification()
        override fun performStartForeground(notification: Notification) {
            startForegroundError?.let { throw it }
            startForegroundCount++
            lifecycleEvents.add("startForeground")
        }
        override fun performStopForeground() {
            stopForegroundCount++
            lifecycleEvents.add("stopForeground")
        }
        override fun performDetachForeground() {
            detachForegroundCount++
            lifecycleEvents.add("detachForeground")
        }
        override fun performNotify(notification: Notification) {
            notifyCount++
        }
        override fun performCancelNotification() {
            cancelNotificationCount++
        }
        override fun performStopSelf() {
            stopSelfCount++
        }
        override fun performStopSelfResult(startId: Int): Boolean {
            stopSelfResultStartIds.add(startId)
            lifecycleEvents.add("stopSelfResult:$startId")
            return true
        }
        override fun performLaunchHostForResume(pending: PendingResumeCommand): Boolean {
            launchedResumeCommands.add(pending)
            return launchHostForResumeResult
        }
        override fun acquireLocks() {
            acquireLocksCount++
        }
        override fun releaseLocks() {
            releaseLocksCount++
        }
        override fun performSetMetadata(metadata: MediaMetadataCompat) {
            setMetadataCount++
        }
        override fun performSetPlaybackState(state: PlaybackStateCompat) {
            setPlaybackStateCount++
        }
        override fun performSetRepeatMode(repeatMode: Int) = Unit
        override fun performSetShuffleMode(shuffleMode: Int) = Unit
        override fun performSetMediaSessionActive(active: Boolean) = Unit
        override fun performSetQueue(queue: List<MediaSessionCompat.QueueItem>) = Unit
        override fun performSetQueueTitle(title: CharSequence) = Unit
    }

    private fun flipFirstHexChar(token: String): String {
        val replacement = if (token.first() == '0') '1' else '0'
        return replacement + token.substring(1)
    }

    private fun buildNotificationServiceAction(
        builder: MediaNotificationBuilder,
        action: String,
        foreground: Boolean = true,
    ): Pair<Intent, MediaKeyPress?> {
        var capturedPress: MediaKeyPress? = null
        val keyFactory: (Int, Int) -> KeyEvent = { eventAction, keyCode ->
            capturedPress = MediaKeyPress(eventAction, keyCode)
            KeyEvent(eventAction, keyCode)
        }
        val intent = if (foreground) {
            builder.buildForegroundServiceActionIntent(action, { RecordingIntent() }, keyFactory)
        } else {
            builder.buildServiceActionIntent(action, { RecordingIntent() }, keyFactory)
        }
        return intent to capturedPress
    }

    private fun sampleSnapshot(isPlaying: Boolean = true): MediaPlaybackStateSnapshot =
        MediaPlaybackStateSnapshot(
            title = "Legit Track",
            artist = "Legit Artist",
            album = "Legit Album",
            coverUrl = "",
            isPlaying = isPlaying,
            durationMs = 180_000L,
            positionMs = 12_000L,
            mediaId = "netease:legit-1",
            queue = listOf(
                RecentPlaybackTrack(
                    mediaId = "netease:legit-1",
                    title = "Legit Track",
                    artist = "Legit Artist",
                    album = "Legit Album",
                    coverUrl = "",
                    durationMs = 180_000L,
                    positionMs = 12_000L,
                ),
            ),
            queueProvided = true,
        )

    @Test
    fun internalCommandTokenUses32ByteEntropyAndConstantTimeValidation() {
        val validIntent = MediaPlaybackService.attachInternalCommandToken(RecordingIntent())
        val rawToken = validIntent.getStringExtra(MediaPlaybackService.EXTRA_INTERNAL_COMMAND_TOKEN)
        assertNotNull(rawToken)
        val token = requireNotNull(rawToken)
        assertEquals(64, token.length)
        assertTrue(token.all { it in '0'..'9' || it in 'a'..'f' })
        assertTrue(MediaPlaybackService.hasValidInternalCommandToken(validIntent))

        assertFalse(MediaPlaybackService.hasValidInternalCommandToken(null))
        assertFalse(MediaPlaybackService.hasValidInternalCommandToken(RecordingIntent()))

        val emptyTokenIntent = RecordingIntent().apply {
            putExtra(MediaPlaybackService.EXTRA_INTERNAL_COMMAND_TOKEN, "")
        }
        assertFalse(MediaPlaybackService.hasValidInternalCommandToken(emptyTokenIntent))

        val wrongLengthIntent = RecordingIntent().apply {
            putExtra(MediaPlaybackService.EXTRA_INTERNAL_COMMAND_TOKEN, token.substring(0, 16))
        }
        assertFalse(MediaPlaybackService.hasValidInternalCommandToken(wrongLengthIntent))

        val tamperedIntent = RecordingIntent().apply {
            putExtra(MediaPlaybackService.EXTRA_INTERNAL_COMMAND_TOKEN, flipFirstHexChar(token))
        }
        assertFalse(MediaPlaybackService.hasValidInternalCommandToken(tamperedIntent))

        val throwingIntent = object : Intent() {
            override fun getStringExtra(name: String?): String? {
                throw IllegalArgumentException("Malformed parcelable extra")
            }
        }
        assertFalse(MediaPlaybackService.hasValidInternalCommandToken(throwingIntent))
    }

    @Test
    fun rejectsUnauthorizedActionUpdateWithoutMutatingStateNotificationLocksOrRecentStore() {
        val previousActive = MediaPlaybackService.activeInstance
        val previousPendingFg = MediaPlaybackService.pendingForegroundStart
        val previousPendingSvc = MediaPlaybackService.pendingServiceStart
        val previousResume = MediaPlaybackService.pendingResumeCommand
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = null
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.pendingServiceStart = false
            MediaPlaybackService.pendingResumeCommand = null

            val storage = InMemoryRecentStorage()
            val store = RecentPlaybackStore(storage)
            val service = AuthHarnessService().apply {
                sdkIntProvider = { Build.VERSION_CODES.O }
                testRecentStore = store
            }
            val queueJson = MediaPlaybackIntentCodec.serializeBoundedQueueForIntent(sampleSnapshot().queue)
            val validToken = requireNotNull(
                MediaPlaybackService.attachInternalCommandToken(RecordingIntent())
                    .getStringExtra(MediaPlaybackService.EXTRA_INTERNAL_COMMAND_TOKEN),
            )

            val missingTokenIntent = RecordingIntent().apply {
                action = MediaPlaybackService.ACTION_UPDATE
                putExtra(MediaPlaybackService.EXTRA_STARTED_FOREGROUND, true)
                putExtra(MediaPlaybackService.EXTRA_TITLE, "Spoofed Track")
                putExtra(MediaPlaybackService.EXTRA_IS_PLAYING, true)
                putExtra(MediaPlaybackService.EXTRA_QUEUE_JSON, queueJson)
            }
            val wrongTokenIntent = RecordingIntent().apply {
                action = MediaPlaybackService.ACTION_UPDATE
                putExtra(MediaPlaybackService.EXTRA_INTERNAL_COMMAND_TOKEN, flipFirstHexChar(validToken))
                putExtra(MediaPlaybackService.EXTRA_STARTED_FOREGROUND, true)
                putExtra(MediaPlaybackService.EXTRA_TITLE, "Spoofed Track 2")
                putExtra(MediaPlaybackService.EXTRA_IS_PLAYING, true)
                putExtra(MediaPlaybackService.EXTRA_QUEUE_JSON, queueJson)
            }

            service.onStartCommand(missingTokenIntent, 0, 101)
            service.onStartCommand(wrongTokenIntent, 0, 102)

            assertFalse(service.isPlaying)
            assertFalse(service.isForeground)
            assertFalse(MediaPlaybackService.pendingForegroundStart)
            assertEquals(2, service.startForegroundCount)
            assertEquals(2, service.stopForegroundCount)
            assertEquals(0, service.detachForegroundCount)
            assertEquals(
                listOf(
                    "startForeground",
                    "stopForeground",
                    "stopSelfResult:101",
                    "startForeground",
                    "stopForeground",
                    "stopSelfResult:102",
                ),
                service.lifecycleEvents,
            )
            assertEquals(0, service.notifyCount)
            assertEquals(0, service.acquireLocksCount)
            assertEquals(0, service.setMetadataCount)
            assertEquals(0, service.setPlaybackStateCount)
            assertNull(storage.raw)
            assertNull(store.load())
            assertEquals(listOf(101, 102), service.stopSelfResultStartIds)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.pendingForegroundStart = previousPendingFg
            MediaPlaybackService.pendingServiceStart = previousPendingSvc
            MediaPlaybackService.pendingResumeCommand = previousResume
        }
    }

    @Test
    fun rejectsUnauthorizedStartCommandSkipsFgsOnApi24To25AndAbsorbsStartForegroundExceptions() {
        val previousActive = MediaPlaybackService.activeInstance
        val previousPendingFg = MediaPlaybackService.pendingForegroundStart
        val previousPendingSvc = MediaPlaybackService.pendingServiceStart
        val previousResume = MediaPlaybackService.pendingResumeCommand
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = null
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.pendingServiceStart = false
            MediaPlaybackService.pendingResumeCommand = null

            val api25Service = AuthHarnessService().apply {
                sdkIntProvider = { Build.VERSION_CODES.N_MR1 }
            }
            val unauthorizedIntent = RecordingIntent().apply {
                action = MediaPlaybackService.ACTION_PLAY
                putExtra(MediaPlaybackService.EXTRA_STARTED_FOREGROUND, true)
            }
            api25Service.onStartCommand(unauthorizedIntent, 0, 201)
            assertEquals(0, api25Service.startForegroundCount)
            assertEquals(0, api25Service.stopForegroundCount)
            assertEquals(0, api25Service.detachForegroundCount)
            assertEquals(listOf(201), api25Service.stopSelfResultStartIds)

            val api31Service = AuthHarnessService().apply {
                sdkIntProvider = { Build.VERSION_CODES.S }
                startForegroundError = SecurityException("Simulated ForegroundServiceStartNotAllowedException")
            }
            api31Service.onStartCommand(unauthorizedIntent, 0, 202)
            assertFalse(api31Service.isForeground)
            assertEquals(0, api31Service.startForegroundCount)
            assertEquals(0, api31Service.stopForegroundCount)
            assertEquals(0, api31Service.detachForegroundCount)
            assertEquals(listOf(202), api31Service.stopSelfResultStartIds)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.pendingForegroundStart = previousPendingFg
            MediaPlaybackService.pendingServiceStart = previousPendingSvc
            MediaPlaybackService.pendingResumeCommand = previousResume
        }
    }

    @Test
    fun rejectsUnauthorizedControlAndClearIntentsWithoutStoppingRunningForegroundService() {
        val previousActive = MediaPlaybackService.activeInstance
        val previousListener = MediaPlaybackService.actionListener
        val previousPendingFg = MediaPlaybackService.pendingForegroundStart
        val previousPendingSvc = MediaPlaybackService.pendingServiceStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = null
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.pendingServiceStart = false

            val dispatchedActions = mutableListOf<String>()
            MediaPlaybackService.actionListener = { action, _, _ -> dispatchedActions.add(action) }

            val service = AuthHarnessService()
            val legitUpdateIntent = MediaPlaybackIntentCodec.populateStateUpdateIntent(
                intent = RecordingIntent(),
                state = sampleSnapshot(isPlaying = true),
                queueToken = 0L,
                serializedQueueJson = "",
            ).apply {
                putExtra(MediaPlaybackService.EXTRA_STARTED_FOREGROUND, true)
            }
            service.onStartCommand(legitUpdateIntent, 0, 1)
            assertTrue(service.isForeground)
            assertTrue(service.isPlaying)

            val baselineStartFg = service.startForegroundCount
            val baselineNotify = service.notifyCount
            val baselineLocks = service.acquireLocksCount

            val unauthorizedActions = listOf(
                MediaPlaybackService.ACTION_CLEAR,
                MediaPlaybackService.ACTION_CLOSE,
                MediaPlaybackService.ACTION_PLAY,
                MediaPlaybackService.ACTION_PAUSE,
                MediaPlaybackService.ACTION_TOGGLE,
                MediaPlaybackService.ACTION_NEXT,
                MediaPlaybackService.ACTION_PREVIOUS,
                "com.attacker.action.SPOOF",
                null,
            )
            unauthorizedActions.forEachIndexed { index, actionName ->
                val missingToken = RecordingIntent().apply {
                    action = actionName
                    putExtra(MediaPlaybackService.EXTRA_STARTED_FOREGROUND, true)
                }
                val wrongToken = RecordingIntent().apply {
                    action = actionName
                    putExtra(MediaPlaybackService.EXTRA_INTERNAL_COMMAND_TOKEN, "bad-token")
                    putExtra(MediaPlaybackService.EXTRA_STARTED_FOREGROUND, true)
                }
                service.onStartCommand(missingToken, 0, 200 + index * 2)
                service.onStartCommand(wrongToken, 0, 201 + index * 2)
            }

            assertTrue("Unauthorized intents must not dispatch actions", dispatchedActions.isEmpty())
            assertTrue("Running foreground service must remain foreground", service.isForeground)
            assertTrue("Running foreground service must remain playing", service.isPlaying)
            assertFalse("Running foreground service must not enter stopping state", service.isStopping)
            assertFalse(MediaPlaybackService.pendingForegroundStart)
            assertEquals(baselineStartFg, service.startForegroundCount)
            assertEquals(baselineNotify, service.notifyCount)
            assertEquals(baselineLocks, service.acquireLocksCount)
            assertEquals(0, service.stopSelfCount)
            assertTrue(service.stopSelfResultStartIds.isEmpty())
            assertEquals(0, service.stopForegroundCount)
            assertEquals(0, service.cancelNotificationCount)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.actionListener = previousListener
            MediaPlaybackService.pendingForegroundStart = previousPendingFg
            MediaPlaybackService.pendingServiceStart = previousPendingSvc
        }
    }

    @Test
    fun rejectsUnauthorizedCommandsOnPausedDetachedServiceWithoutStoppingIt() {
        val previousActive = MediaPlaybackService.activeInstance
        val previousPendingFg = MediaPlaybackService.pendingForegroundStart
        val previousPendingSvc = MediaPlaybackService.pendingServiceStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = null
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.pendingServiceStart = false

            val service = AuthHarnessService().apply {
                sdkIntProvider = { Build.VERSION_CODES.O }
            }
            val pausedUpdate = MediaPlaybackIntentCodec.populateStateUpdateIntent(
                intent = RecordingIntent(),
                state = sampleSnapshot(isPlaying = false),
                queueToken = 0L,
                serializedQueueJson = "",
            )
            service.onStartCommand(pausedUpdate, 0, 1)
            assertFalse(service.isForeground)
            assertFalse(service.isPlaying)

            service.onStartCommand(
                RecordingIntent().apply { action = MediaPlaybackService.ACTION_CLEAR },
                0,
                2,
            )
            service.onStartCommand(
                RecordingIntent().apply { action = MediaPlaybackService.ACTION_CLOSE },
                0,
                3,
            )

            assertFalse(service.isForeground)
            assertFalse(service.isStopping)
            assertEquals(2, service.startForegroundCount)
            assertEquals(0, service.stopForegroundCount)
            assertEquals(2, service.detachForegroundCount)
            assertEquals(
                listOf("startForeground", "detachForeground", "startForeground", "detachForeground"),
                service.lifecycleEvents,
            )
            assertEquals(0, service.stopSelfCount)
            assertTrue(service.stopSelfResultStartIds.isEmpty())
            assertEquals(0, service.cancelNotificationCount)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.pendingForegroundStart = previousPendingFg
            MediaPlaybackService.pendingServiceStart = previousPendingSvc
        }
    }

    @Test
    fun authorizedDispatchersCodecAndNotificationBuilderIntentsPassValidation() {
        val previousActive = MediaPlaybackService.activeInstance
        val previousListener = MediaPlaybackService.actionListener
        val previousPendingFg = MediaPlaybackService.pendingForegroundStart
        val previousPendingSvc = MediaPlaybackService.pendingServiceStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = null
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.pendingServiceStart = false

            val dispatchedActions = mutableListOf<String>()
            MediaPlaybackService.actionListener = { action, _, _ -> dispatchedActions.add(action) }

            // 1. dispatchStateUpdate produces an authorized ACTION_UPDATE Intent.
            val ctx = RecordingServiceContext()
            val capturedUpdateIntents = mutableListOf<Intent>()
            val ok = MediaPlaybackService.dispatchStateUpdate(
                context = ctx,
                state = sampleSnapshot(isPlaying = true),
                sdkIntProvider = { Build.VERSION_CODES.O },
                foregroundServiceStarter = { _, intent -> capturedUpdateIntents.add(intent) },
                intentFactory = { RecordingIntent() },
            )
            assertTrue(ok)
            assertEquals(1, capturedUpdateIntents.size)
            val updateIntent = capturedUpdateIntents.single()
            assertTrue(MediaPlaybackService.hasValidInternalCommandToken(updateIntent))

            val storage = InMemoryRecentStorage()
            val store = RecentPlaybackStore(storage)
            val service = AuthHarnessService().apply {
                testRecentStore = store
            }
            service.onStartCommand(updateIntent, 0, 1)
            assertTrue(service.isForeground)
            assertTrue(service.isPlaying)
            assertEquals("Legit Track", store.load()?.recentTrack?.title)

            // 2. MediaNotificationBuilder service-channel play intent uses ACTION_MEDIA_BUTTON without process token;
            // non-media-button service fallback still attaches valid process token.
            val builder = MediaNotificationBuilder(
                context = ContextWrapper(null),
                sdkIntProvider = { { Build.VERSION_CODES.O } },
            )
            val (playIntent, capturedPlayKeyPress) = buildNotificationServiceAction(builder, MediaPlaybackService.ACTION_PLAY)
            assertEquals(Intent.ACTION_MEDIA_BUTTON, playIntent.action)
            assertEquals(MediaKeyPress(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_PLAY), capturedPlayKeyPress)
            assertFalse(MediaPlaybackService.hasValidInternalCommandToken(playIntent))
            assertFalse(playIntent.getBooleanExtra(MediaPlaybackService.EXTRA_STARTED_FOREGROUND, false))

            service.mediaKeyPressResolver = { capturedPlayKeyPress }
            service.isForeground = false
            service.isPlaying = false
            service.onStartCommand(playIntent, 0, 2)
            assertTrue(service.isForeground)
            assertTrue(service.isPlaying)
            assertEquals(listOf("play"), dispatchedActions)

            val (closeIntent, _) = buildNotificationServiceAction(builder, MediaPlaybackService.ACTION_CLOSE, foreground = false)
            assertTrue(MediaPlaybackService.hasValidInternalCommandToken(closeIntent))
            assertFalse(closeIntent.getBooleanExtra(MediaPlaybackService.EXTRA_STARTED_FOREGROUND, false))
            service.onStartCommand(closeIntent, 0, 3)
            assertEquals(listOf("play", "close"), dispatchedActions)
            assertEquals(1, service.stopSelfCount)

            // 3. dispatchClear produces an authorized ACTION_CLEAR Intent when service start is pending.
            MediaPlaybackService.activeInstance = null
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.pendingServiceStart = true
            MediaPlaybackService.dispatchClear(ctx) { RecordingIntent() }
            assertEquals(1, ctx.startedServices.size)
            val clearIntent = ctx.startedServices.single()
            assertEquals(MediaPlaybackService.ACTION_CLEAR, clearIntent.action)
            assertTrue(MediaPlaybackService.hasValidInternalCommandToken(clearIntent))

            val clearService = AuthHarnessService()
            clearService.onStartCommand(clearIntent, 0, 4)
            assertEquals(1, clearService.stopSelfCount)
        } finally {
            MediaPlaybackService.clearPendingColdStartQueue()
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.actionListener = previousListener
            MediaPlaybackService.pendingForegroundStart = previousPendingFg
            MediaPlaybackService.pendingServiceStart = previousPendingSvc
        }
    }

    @Test
    fun exemptsSystemActionMediaButtonWithoutTokenAndBlocksForegroundFlagSpoofing() {
        val previousListener = MediaPlaybackService.actionListener
        val previousPendingFg = MediaPlaybackService.pendingForegroundStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.pendingForegroundStart = false
            val dispatched = mutableListOf<String>()
            MediaPlaybackService.actionListener = { action, _, _ -> dispatched.add(action) }

            val service = AuthHarnessService().apply {
                isPlaying = false
                isForeground = false
                mediaKeyPressResolver = { MediaKeyPress(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_PLAY) }
            }
            val mediaButtonIntent = RecordingIntent().apply {
                action = Intent.ACTION_MEDIA_BUTTON
            }
            assertFalse(MediaPlaybackService.hasValidInternalCommandToken(mediaButtonIntent))

            service.onStartCommand(mediaButtonIntent, 0, 1)
            assertEquals(1, service.dispatchMediaButtonIntentCount)
            assertEquals(listOf("play"), dispatched)
            assertTrue(service.isForeground)
            assertFalse(MediaPlaybackService.pendingForegroundStart)

            // When already foreground, an unauthenticated EXTRA_STARTED_FOREGROUND on ACTION_MEDIA_BUTTON
            // must not mutate pendingForegroundStart.
            service.mediaKeyPressResolver = { null }
            val spoofedMediaButton = RecordingIntent().apply {
                action = Intent.ACTION_MEDIA_BUTTON
                putExtra(MediaPlaybackService.EXTRA_STARTED_FOREGROUND, true)
            }
            service.onStartCommand(spoofedMediaButton, 0, 2)
            assertFalse(MediaPlaybackService.pendingForegroundStart)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.actionListener = previousListener
            MediaPlaybackService.pendingForegroundStart = previousPendingFg
        }
    }

    @Test
    fun onDestroyCleansUpNotificationInBothForegroundAndDetachedStates() {
        val foregroundService = AuthHarnessService().apply {
            isForeground = true
            isPlaying = true
        }
        foregroundService.onDestroy()
        assertEquals(1, foregroundService.stopForegroundCount)
        assertFalse(foregroundService.isForeground)

        val detachedService = AuthHarnessService().apply {
            isForeground = false
            isPlaying = false
        }
        detachedService.onDestroy()
        assertEquals(0, detachedService.stopForegroundCount)
        assertEquals(1, detachedService.cancelNotificationCount)
    }

    @Test
    fun persistedInternalCommandTokenSurvivesSimulatedProcessRestart() {
        val storage = InMemoryTokenStorage()
        try {
            MediaPlaybackService.resetInternalCommandTokenCacheForTest(storage)
            val firstProcessIntent = MediaPlaybackService.attachInternalCommandToken(RecordingIntent())
            val persistedToken = storage.token
            assertNotNull(persistedToken)
            assertEquals(persistedToken, firstProcessIntent.getStringExtra(MediaPlaybackService.EXTRA_INTERNAL_COMMAND_TOKEN))

            // Simulate process death by clearing in-memory cache while preserving private storage.
            MediaPlaybackService.resetInternalCommandTokenCacheForTest(storage)
            assertTrue(MediaPlaybackService.hasValidInternalCommandToken(firstProcessIntent))

            val tamperedIntent = RecordingIntent().apply {
                putExtra(MediaPlaybackService.EXTRA_INTERNAL_COMMAND_TOKEN, flipFirstHexChar(requireNotNull(persistedToken)))
            }
            assertFalse(MediaPlaybackService.hasValidInternalCommandToken(tamperedIntent))
        } finally {
            MediaPlaybackService.resetInternalCommandTokenCacheForTest(null)
        }
    }

    @Test
    fun notificationBuilderServiceChannelIntentsUseStandardMediaButtonsWithoutProcessToken() {
        val builder = MediaNotificationBuilder(
            context = ContextWrapper(null),
            sdkIntProvider = { { Build.VERSION_CODES.S } },
        )
        val expectedMappings = listOf(
            MediaPlaybackService.ACTION_PLAY to KeyEvent.KEYCODE_MEDIA_PLAY,
            MediaPlaybackService.ACTION_TOGGLE to KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE,
            MediaPlaybackService.ACTION_NEXT to KeyEvent.KEYCODE_MEDIA_NEXT,
            MediaPlaybackService.ACTION_PREVIOUS to KeyEvent.KEYCODE_MEDIA_PREVIOUS,
        )
        expectedMappings.forEach { (actionName, expectedKeyCode) ->
            val (fgIntent, fgKeyPress) = buildNotificationServiceAction(builder, actionName, foreground = true)
            assertEquals(Intent.ACTION_MEDIA_BUTTON, fgIntent.action)
            assertEquals(MediaKeyPress(KeyEvent.ACTION_DOWN, expectedKeyCode), fgKeyPress)
            assertNotNull(fgIntent.getParcelableExtra(Intent.EXTRA_KEY_EVENT, KeyEvent::class.java))
            assertNull(fgIntent.getStringExtra(MediaPlaybackService.EXTRA_INTERNAL_COMMAND_TOKEN))
            assertFalse(MediaPlaybackService.hasValidInternalCommandToken(fgIntent))
            assertFalse(fgIntent.getBooleanExtra(MediaPlaybackService.EXTRA_STARTED_FOREGROUND, false))

            val (svcIntent, svcKeyPress) = buildNotificationServiceAction(builder, actionName, foreground = false)
            assertEquals(Intent.ACTION_MEDIA_BUTTON, svcIntent.action)
            assertEquals(MediaKeyPress(KeyEvent.ACTION_DOWN, expectedKeyCode), svcKeyPress)
            assertNotNull(svcIntent.getParcelableExtra(Intent.EXTRA_KEY_EVENT, KeyEvent::class.java))
            assertNull(svcIntent.getStringExtra(MediaPlaybackService.EXTRA_INTERNAL_COMMAND_TOKEN))
            assertFalse(MediaPlaybackService.hasValidInternalCommandToken(svcIntent))
        }
    }

    @Test
    fun coldStartAfterProcessRecreationViaNotificationPlayTriggersResumeAndSatisfiesFgsContract() {
        val previousActive = MediaPlaybackService.activeInstance
        val previousListener = MediaPlaybackService.actionListener
        val previousReady = MediaPlaybackService.frontendBridgeReady
        val previousPendingFg = MediaPlaybackService.pendingForegroundStart
        val previousPendingSvc = MediaPlaybackService.pendingServiceStart
        val previousResume = MediaPlaybackService.pendingResumeCommand
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = null
            MediaPlaybackService.actionListener = null
            MediaPlaybackService.frontendBridgeReady = false
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.pendingServiceStart = false
            MediaPlaybackService.pendingResumeCommand = null

            val store = RecentPlaybackStore(InMemoryRecentStorage()).apply {
                recordState(sampleSnapshot(isPlaying = false))
            }
            val builder = MediaNotificationBuilder(ContextWrapper(null)) { { Build.VERSION_CODES.S } }
            val (playIntent, playPress) = buildNotificationServiceAction(builder, MediaPlaybackService.ACTION_PLAY)
            val resumeService = AuthHarnessService().apply {
                sdkIntProvider = { Build.VERSION_CODES.S }
                testRecentStore = store
                mediaKeyPressResolver = { playPress }
            }
            resumeService.onStartCommand(playIntent, 0, 1)

            val pending = MediaPlaybackService.pendingResumeCommand
            assertNotNull(pending)
            assertEquals("play", pending?.action)
            assertEquals("netease:legit-1", pending?.mediaId)
            assertEquals(1, resumeService.launchedResumeCommands.size)
            assertTrue(resumeService.isForeground)
            assertEquals(1, resumeService.startForegroundCount)
            assertFalse(MediaPlaybackService.pendingForegroundStart)
            assertEquals(0, resumeService.stopSelfCount)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.actionListener = previousListener
            MediaPlaybackService.frontendBridgeReady = previousReady
            MediaPlaybackService.pendingForegroundStart = previousPendingFg
            MediaPlaybackService.pendingServiceStart = previousPendingSvc
            MediaPlaybackService.pendingResumeCommand = previousResume
        }
    }

    @Test
    fun coldStartAfterProcessRecreationViaNotificationSkipSatisfiesFgsContractAndStops() {
        val previousActive = MediaPlaybackService.activeInstance
        val previousListener = MediaPlaybackService.actionListener
        val previousReady = MediaPlaybackService.frontendBridgeReady
        val previousPendingFg = MediaPlaybackService.pendingForegroundStart
        val previousPendingSvc = MediaPlaybackService.pendingServiceStart
        val previousResume = MediaPlaybackService.pendingResumeCommand
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = null
            MediaPlaybackService.actionListener = null
            MediaPlaybackService.frontendBridgeReady = false
            MediaPlaybackService.pendingServiceStart = false

            val store = RecentPlaybackStore(InMemoryRecentStorage()).apply {
                recordState(sampleSnapshot(isPlaying = false))
            }
            val builder = MediaNotificationBuilder(ContextWrapper(null)) { { Build.VERSION_CODES.S } }

            listOf(MediaPlaybackService.ACTION_NEXT, MediaPlaybackService.ACTION_PREVIOUS).forEach { skipAction ->
                MediaPlaybackService.pendingForegroundStart = false
                MediaPlaybackService.pendingResumeCommand = null
                val (skipIntent, skipPress) = buildNotificationServiceAction(builder, skipAction)
                val skipService = AuthHarnessService().apply {
                    sdkIntProvider = { Build.VERSION_CODES.S }
                    testRecentStore = store
                    mediaKeyPressResolver = { skipPress }
                }
                skipService.onStartCommand(skipIntent, 0, 2)

                assertEquals(1, skipService.startForegroundCount)
                assertEquals(1, skipService.stopForegroundCount)
                assertEquals(1, skipService.stopSelfCount)
                assertFalse(skipService.isForeground)
                assertFalse(MediaPlaybackService.pendingForegroundStart)
                assertEquals(listOf("startForeground", "stopForeground"), skipService.lifecycleEvents)
            }
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.actionListener = previousListener
            MediaPlaybackService.frontendBridgeReady = previousReady
            MediaPlaybackService.pendingForegroundStart = previousPendingFg
            MediaPlaybackService.pendingServiceStart = previousPendingSvc
            MediaPlaybackService.pendingResumeCommand = previousResume
        }
    }
}
