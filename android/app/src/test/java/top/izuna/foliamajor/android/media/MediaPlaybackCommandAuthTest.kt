package top.izuna.foliamajor.android.media

import android.app.Notification
import android.content.ComponentName
import android.content.ContextWrapper
import android.content.Intent
import android.os.Build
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
        private val parcelableExtras = LinkedHashMap<String, android.os.Parcelable?>()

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

        override fun putExtra(name: String?, value: android.os.Parcelable?): Intent {
            if (name != null) {
                parcelableExtras[name] = value
            }
            return this
        }

        @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION", "UNCHECKED_CAST")
        override fun <T : android.os.Parcelable?> getParcelableExtra(name: String?): T? =
            if (name != null) parcelableExtras[name] as? T else null

        @Suppress("UNCHECKED_CAST")
        override fun <T : Any?> getParcelableExtra(name: String?, clazz: Class<T>): T? =
            if (name != null) parcelableExtras[name] as? T else null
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
        var startForegroundException: Exception? = null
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
            startForegroundException?.let { throw it }
            startForegroundCount++
        }
        override fun performStopForeground() {
            stopForegroundCount++
        }
        override fun performDetachForeground() {
            detachForegroundCount++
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
            return true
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
            assertEquals(0, service.startForegroundCount)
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

            val service = AuthHarnessService()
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

            assertFalse(service.isStopping)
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

            // 2. MediaNotificationBuilder playback/skip intents use standard ACTION_MEDIA_BUTTON without token.
            val builder = MediaNotificationBuilder(ContextWrapper(null), sdkIntProvider = { { Build.VERSION_CODES.O } })
            val playIntent = builder.buildForegroundServiceActionIntent(MediaPlaybackService.ACTION_PLAY) { RecordingIntent() }
            assertEquals(Intent.ACTION_MEDIA_BUTTON, playIntent.action)
            assertFalse(MediaPlaybackService.hasValidInternalCommandToken(playIntent))
            assertTrue(service.extractMediaKeyEvent(playIntent) != null)
            assertEquals(KeyEvent.KEYCODE_MEDIA_PLAY, MediaNotificationBuilder.resolveMediaButtonKeyCode(MediaPlaybackService.ACTION_PLAY))

            service.isForeground = false
            service.isPlaying = false
            service.mediaKeyPressResolver = { intent ->
                service.extractMediaKeyEvent(intent)?.let { MediaKeyPress(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_PLAY, 0) }
            }
            service.onStartCommand(playIntent, 0, 2)
            assertTrue(service.isForeground)
            assertTrue(service.isPlaying)
            assertEquals(listOf("play"), dispatchedActions)

            // Non-media-button service fallback intent still attaches a valid internal command token.
            val closeIntent = builder.buildServiceActionIntent(MediaPlaybackService.ACTION_CLOSE) { RecordingIntent() }
            assertEquals(MediaPlaybackService.ACTION_CLOSE, closeIntent.action)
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
    fun rejectedUnauthorizedIdleStartSatisfiesFgsContractOnApi26PlusAndHandlesExceptions() {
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

            val api26Idle = AuthHarnessService().apply { sdkIntProvider = { Build.VERSION_CODES.O } }
            api26Idle.onStartCommand(
                RecordingIntent().apply {
                    action = MediaPlaybackService.ACTION_PLAY
                    putExtra(MediaPlaybackService.EXTRA_STARTED_FOREGROUND, true)
                },
                0,
                301,
            )
            assertEquals(1, api26Idle.startForegroundCount)
            assertEquals(1, api26Idle.stopForegroundCount)
            assertEquals(0, api26Idle.detachForegroundCount)
            assertEquals(listOf(301), api26Idle.stopSelfResultStartIds)
            assertFalse(api26Idle.isForeground)
            assertFalse(api26Idle.isPlaying)

            val api24Idle = AuthHarnessService().apply { sdkIntProvider = { Build.VERSION_CODES.N } }
            api24Idle.onStartCommand(RecordingIntent().apply { action = MediaPlaybackService.ACTION_PLAY }, 0, 302)
            assertEquals(0, api24Idle.startForegroundCount)
            assertEquals(0, api24Idle.stopForegroundCount)
            assertEquals(listOf(302), api24Idle.stopSelfResultStartIds)

            val throwingIdle = AuthHarnessService().apply {
                sdkIntProvider = { Build.VERSION_CODES.S }
                startForegroundException = IllegalStateException("ForegroundServiceStartNotAllowedException")
            }
            throwingIdle.onStartCommand(RecordingIntent().apply { action = MediaPlaybackService.ACTION_UPDATE }, 0, 303)
            assertEquals(0, throwingIdle.startForegroundCount)
            assertEquals(listOf(303), throwingIdle.stopSelfResultStartIds)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.pendingForegroundStart = previousPendingFg
            MediaPlaybackService.pendingServiceStart = previousPendingSvc
            MediaPlaybackService.pendingResumeCommand = previousResume
        }
    }

    @Test
    fun rejectedUnauthorizedStartOnPausedDetachedServiceSatisfiesFgsAndDetachesWithoutStopping() {
        val previousActive = MediaPlaybackService.activeInstance
        val previousPendingFg = MediaPlaybackService.pendingForegroundStart
        val previousPendingSvc = MediaPlaybackService.pendingServiceStart
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = null
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.pendingServiceStart = false

            val pausedDetached = AuthHarnessService().apply { sdkIntProvider = { Build.VERSION_CODES.O } }
            val pausedUpdate = MediaPlaybackIntentCodec.populateStateUpdateIntent(
                intent = RecordingIntent(),
                state = sampleSnapshot(isPlaying = false),
                queueToken = 0L,
                serializedQueueJson = "",
            )
            pausedDetached.onStartCommand(pausedUpdate, 0, 1)
            assertFalse(pausedDetached.isForeground)

            pausedDetached.onStartCommand(
                RecordingIntent().apply {
                    action = MediaPlaybackService.ACTION_CLEAR
                    putExtra(MediaPlaybackService.EXTRA_STARTED_FOREGROUND, true)
                },
                0,
                304,
            )
            assertEquals(1, pausedDetached.startForegroundCount)
            assertEquals(0, pausedDetached.stopForegroundCount)
            assertEquals(1, pausedDetached.detachForegroundCount)
            assertFalse(pausedDetached.isForeground)
            assertFalse(pausedDetached.isStopping)
            assertTrue(pausedDetached.stopSelfResultStartIds.isEmpty())
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.pendingForegroundStart = previousPendingFg
            MediaPlaybackService.pendingServiceStart = previousPendingSvc
        }
    }

    @Test
    fun coldStartNotificationPlayAndSkipViaMediaButtonSatisfyForegroundContract() {
        val previousActive = MediaPlaybackService.activeInstance
        val previousListener = MediaPlaybackService.actionListener
        val previousPendingFg = MediaPlaybackService.pendingForegroundStart
        val previousResume = MediaPlaybackService.pendingResumeCommand
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = null
            MediaPlaybackService.actionListener = null
            MediaPlaybackService.pendingForegroundStart = false
            MediaPlaybackService.pendingResumeCommand = null

            val storage = InMemoryRecentStorage()
            val store = RecentPlaybackStore(storage)
            store.recordState(sampleSnapshot(isPlaying = false))

            val builder = MediaNotificationBuilder(
                context = ContextWrapper(null),
                sdkIntProvider = { { Build.VERSION_CODES.O } },
            )

            // Cold-start Play via notification ACTION_MEDIA_BUTTON queues PendingResumeCommand and satisfies FGS.
            val playService = AuthHarnessService().apply {
                sdkIntProvider = { Build.VERSION_CODES.O }
                testRecentStore = store
                mediaKeyPressResolver = { MediaKeyPress(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_PLAY) }
            }
            val playIntent = builder.buildForegroundServiceActionIntent(MediaPlaybackService.ACTION_PLAY) {
                RecordingIntent()
            }
            playService.onStartCommand(playIntent, 0, 1)
            assertEquals("play", MediaPlaybackService.pendingResumeCommand?.action)
            assertEquals("netease:legit-1", MediaPlaybackService.pendingResumeCommand?.mediaId)
            assertTrue(playService.startForegroundCount >= 1)
            assertFalse(MediaPlaybackService.pendingForegroundStart)

            // Cold-start Next without frontend listener satisfies FGS contract before stopping cleanly.
            MediaPlaybackService.pendingResumeCommand = null
            val nextService = AuthHarnessService().apply {
                sdkIntProvider = { Build.VERSION_CODES.O }
                testRecentStore = store
                mediaKeyPressResolver = { MediaKeyPress(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_NEXT) }
            }
            val nextIntent = builder.buildForegroundServiceActionIntent(MediaPlaybackService.ACTION_NEXT) {
                RecordingIntent()
            }
            nextService.onStartCommand(nextIntent, 0, 2)
            assertEquals(1, nextService.startForegroundCount)
            assertEquals(1, nextService.stopForegroundCount)
            assertEquals(1, nextService.stopSelfCount)
            assertFalse(MediaPlaybackService.pendingForegroundStart)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.actionListener = previousListener
            MediaPlaybackService.pendingForegroundStart = previousPendingFg
            MediaPlaybackService.pendingResumeCommand = previousResume
        }
    }
}
