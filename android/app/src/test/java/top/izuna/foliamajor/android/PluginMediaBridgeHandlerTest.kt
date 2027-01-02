package top.izuna.foliamajor.android

import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import top.izuna.foliamajor.android.local.AndroidLocalLibraryHelper
import top.izuna.foliamajor.android.media.AppSleepTimerScheduler
import top.izuna.foliamajor.android.media.MediaPlaybackService
import top.izuna.foliamajor.android.media.PendingResumeCommand
import top.izuna.foliamajor.android.media.RecentPlaybackStore
import top.izuna.foliamajor.android.media.SleepTimerAlarmPort
import top.izuna.foliamajor.android.media.VoiceSearchRequest
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

// PluginMediaBridgeHandler 纯 JVM 单元测试：覆盖外部音频保护状态机、静态监听器生命周期、8 分支冷启动仲裁、队列解析与睡眠定时拒绝路径。
class PluginMediaBridgeHandlerTest {

    private data class DispatchedEvent(
        val eventName: String,
        val payload: JSObject,
        val retainUntilConsumed: Boolean,
    )

    private class CapturingPluginCall(
        methodName: String,
        data: JSObject = JSObject(),
        private val doubleOverrides: Map<String, Double?> = emptyMap(),
    ) : PluginCall(null, "FoliaAndroid", "cb-media", methodName, data) {
        val resolveCount = AtomicInteger(0)
        val rejectCount = AtomicInteger(0)
        val resolvedData = AtomicReference<JSObject?>()
        val rejectedMessage = AtomicReference<String?>()

        override fun getDouble(name: String): Double? =
            if (doubleOverrides.containsKey(name)) doubleOverrides[name] else super.getDouble(name)

        override fun resolve() {
            resolveCount.incrementAndGet()
        }

        override fun resolve(data: JSObject?) {
            resolveCount.incrementAndGet()
            resolvedData.set(data)
        }

        override fun reject(msg: String?) {
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
        }

        override fun reject(msg: String?, ex: Exception?) {
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
        }
    }

    private class NonFiniteDurationJsonObject(
        private val durationOverride: Double,
    ) : JSONObject() {
        override fun optDouble(name: String?, fallback: Double): Double =
            if (name == "durationMs") durationOverride else super.optDouble(name, fallback)
    }

    private fun newRuntime(
        events: CopyOnWriteArrayList<DispatchedEvent> = CopyOnWriteArrayList(),
    ): PluginBridgeRuntime = PluginBridgeRuntime(
        notifyListenersInvoker = { eventName, payload, retain ->
            events.add(DispatchedEvent(eventName, payload, retain))
        },
        warnLogger = { _, _ -> },
        errorLogger = { _, _ -> },
    ).apply {
        isOnMainThreadOverride = { true }
        mainThreadPosterOverride = { it.run() }
    }

    private fun stagedMediaId(id: String): String =
        "${AndroidLocalLibraryHelper.EXTERNAL_AUDIO_STAGED_URI_PREFIX}$id"

    private fun resetStaticState() {
        PluginMediaBridgeHandler.clearActiveExternalAudioIds()
        MediaPlaybackService.actionListener = null
        MediaPlaybackService.searchActionListener = null
        MediaPlaybackService.modeActionListener = null
        MediaPlaybackService.audioInterruptionListener = null
        MediaPlaybackService.sleepTimerExpiredListener = null
        MediaPlaybackService.pendingResumeCommand = null
        MediaPlaybackService.activeInstance = null
        MediaPlaybackService.pendingSleepTimerSpec = null
        MediaPlaybackService.resetCloseDismissal()
        MediaPlaybackService.onFrontendBridgeDetached()
        AppSleepTimerScheduler.resetForTest()
    }

    @Before
    fun setUp() {
        resetStaticState()
    }

    @After
    fun tearDown() {
        resetStaticState()
    }

    @Test
    fun setActiveExternalAudioIdCoversInvalidClearExistingKeepAndNewOverwrite() {
        PluginMediaBridgeHandler.setActiveExternalAudioIds(listOf("staged_0001", "staged_0002"))
        assertEquals("staged_0001", PluginMediaBridgeHandler.activePlayingExternalAudioIdSnapshot())
        assertEquals(setOf("staged_0001", "staged_0002"), PluginMediaBridgeHandler.activeExternalAudioIdsSnapshot())

        // Selecting an ID already in queue preserves the existing queue set
        PluginMediaBridgeHandler.setActiveExternalAudioId("staged_0002")
        assertEquals("staged_0002", PluginMediaBridgeHandler.activePlayingExternalAudioIdSnapshot())
        assertEquals(setOf("staged_0002", "staged_0001"), PluginMediaBridgeHandler.activeExternalAudioIdsSnapshot())

        // Selecting a new valid ID outside the queue overwrites the queue with that single ID
        PluginMediaBridgeHandler.setActiveExternalAudioId("staged_0003")
        assertEquals("staged_0003", PluginMediaBridgeHandler.activePlayingExternalAudioIdSnapshot())
        assertEquals(setOf("staged_0003"), PluginMediaBridgeHandler.activeExternalAudioIdsSnapshot())

        // Invalid or null ID clears both active ID and queue set
        PluginMediaBridgeHandler.setActiveExternalAudioId("bad")
        assertNull(PluginMediaBridgeHandler.activePlayingExternalAudioIdSnapshot())
        assertTrue(PluginMediaBridgeHandler.activeExternalAudioIdsSnapshot().isEmpty())
    }

    @Test
    fun updateActiveExternalAudioFromMediaStateCoversQueueProvidedOverlapEmptyAndMaxCap() {
        // queueProvided = false appends active ID and preserves existing protected set
        PluginMediaBridgeHandler.setActiveExternalAudioIds(listOf("staged_0001", "staged_0002"))
        PluginMediaBridgeHandler.updateActiveExternalAudioFromMediaState(
            activeMediaId = stagedMediaId("staged_0003"),
            queueMediaIds = emptyList(),
            queueProvided = false,
        )
        assertEquals("staged_0003", PluginMediaBridgeHandler.activePlayingExternalAudioIdSnapshot())
        assertEquals(
            setOf("staged_0003", "staged_0001", "staged_0002"),
            PluginMediaBridgeHandler.activeExternalAudioIdsSnapshot(),
        )

        // overlapsExistingBatch = true merges new queue with existing batch
        PluginMediaBridgeHandler.updateActiveExternalAudioFromMediaState(
            activeMediaId = stagedMediaId("staged_0002"),
            queueMediaIds = listOf(stagedMediaId("staged_0004")),
            queueProvided = true,
        )
        assertEquals(
            setOf("staged_0002", "staged_0004", "staged_0001", "staged_0003"),
            PluginMediaBridgeHandler.activeExternalAudioIdsSnapshot(),
        )

        // overlapsExistingBatch = false replaces the previous batch
        PluginMediaBridgeHandler.updateActiveExternalAudioFromMediaState(
            activeMediaId = stagedMediaId("batchB_0001"),
            queueMediaIds = listOf(stagedMediaId("batchB_0002")),
            queueProvided = true,
        )
        assertEquals(
            setOf("batchB_0001", "batchB_0002"),
            PluginMediaBridgeHandler.activeExternalAudioIdsSnapshot(),
        )

        // Empty active & queue with queueProvided = true clears protected IDs
        PluginMediaBridgeHandler.updateActiveExternalAudioFromMediaState(
            activeMediaId = "netease:12345",
            queueMediaIds = listOf("netease:99999"),
            queueProvided = true,
        )
        assertNull(PluginMediaBridgeHandler.activePlayingExternalAudioIdSnapshot())
        assertTrue(PluginMediaBridgeHandler.activeExternalAudioIdsSnapshot().isEmpty())

        // Enforces MAX_PROTECTED_EXTERNAL_AUDIO_IDS cap
        val maxCap = PluginMediaBridgeHandler.MAX_PROTECTED_EXTERNAL_AUDIO_IDS
        val oversizedQueue = (1..(maxCap + 10)).map { index ->
            stagedMediaId("capped_${index.toString().padStart(4, '0')}")
        }
        PluginMediaBridgeHandler.updateActiveExternalAudioFromMediaState(
            activeMediaId = oversizedQueue.first(),
            queueMediaIds = oversizedQueue,
            queueProvided = true,
        )
        assertEquals(maxCap, PluginMediaBridgeHandler.activeExternalAudioIdsSnapshot().size)
    }

    @Test
    fun registerAndDetachServiceListenersFilterModeActionsAndClearAllFiveStaticListeners() {
        val events = CopyOnWriteArrayList<DispatchedEvent>()
        val handler = PluginMediaBridgeHandler(runtime = newRuntime(events))
        handler.registerServiceListeners()
        handler.markMediaBridgeReadyAndConsumePending()

        assertNotNull(MediaPlaybackService.actionListener)
        assertNotNull(MediaPlaybackService.searchActionListener)
        assertNotNull(MediaPlaybackService.modeActionListener)
        assertNotNull(MediaPlaybackService.audioInterruptionListener)
        assertNotNull(MediaPlaybackService.sleepTimerExpiredListener)
        assertTrue(MediaPlaybackService.frontendBridgeReady)

        // modeActionListener forwards only setRepeatMode / setShuffleMode and ignores unknown actions
        MediaPlaybackService.modeActionListener?.invoke("setRepeatMode", "one")
        MediaPlaybackService.modeActionListener?.invoke("setShuffleMode", "all")
        MediaPlaybackService.modeActionListener?.invoke("unknownModeAction", "ignored")

        assertEquals(2, events.size)
        assertEquals("setRepeatMode", events[0].payload.getString("action"))
        assertEquals("one", events[0].payload.getString("repeatMode"))
        assertEquals("setShuffleMode", events[1].payload.getString("action"))
        assertEquals("all", events[1].payload.getString("shuffleMode"))

        // searchActionListener forwards playFromSearch
        MediaPlaybackService.searchActionListener?.invoke(VoiceSearchRequest(query = "ambient mix"))
        assertEquals(3, events.size)
        assertEquals("playFromSearch", events[2].payload.getString("action"))
        assertEquals("ambient mix", events[2].payload.getString("query"))

        // detachServiceListeners clears all 5 static listeners and marks frontend bridge detached
        handler.detachServiceListeners()
        assertNull(MediaPlaybackService.actionListener)
        assertNull(MediaPlaybackService.searchActionListener)
        assertNull(MediaPlaybackService.modeActionListener)
        assertNull(MediaPlaybackService.audioInterruptionListener)
        assertNull(MediaPlaybackService.sleepTimerExpiredListener)
        assertFalse(MediaPlaybackService.frontendBridgeReady)
    }

    @Test
    fun dispatchMediaActionCoversDestroyedShortCircuitCloseGenerationAndPreReadyOverwriteRules() {
        val events = CopyOnWriteArrayList<DispatchedEvent>()
        val runtime = newRuntime(events)
        val handler = PluginMediaBridgeHandler(runtime = runtime)

        // Pre-ready: specific resume action is not overwritten by generic play
        handler.dispatchMediaAction(action = "playFromMediaId", positionMs = null, mediaId = "track-specific")
        handler.dispatchMediaAction(action = "play", positionMs = null)
        val consumedSpecific = handler.markMediaBridgeReadyAndConsumePending()
        assertNotNull(consumedSpecific)
        assertEquals("playFromMediaId", consumedSpecific?.getString("action"))
        assertEquals("track-specific", consumedSpecific?.getString("mediaId"))

        // Ready: action == "close" attaches closeGeneration when > 0
        MediaPlaybackService.markDismissedByUserFromReceiver()
        val expectedGen = MediaPlaybackService.currentCloseGeneration()
        assertTrue(expectedGen > 0L)
        handler.dispatchMediaAction(action = "close", positionMs = null)
        assertEquals(1, events.size)
        assertEquals("close", events[0].payload.getString("action"))
        assertEquals(expectedGen, events[0].payload.getLong("closeGeneration"))

        // Destroyed runtime short-circuits dispatch
        runtime.isDestroyed.set(true)
        handler.dispatchMediaAction(action = "pause", positionMs = null)
        assertEquals(1, events.size)
    }

    @Test
    fun markMediaBridgeReadyAndConsumePendingCoversAllEightPriorityBranches() {
        val specificActivity = ParsedIncomingIntent.ColdStartMediaResume(mediaId = "act-track-1")
        val genericActivity = ParsedIncomingIntent.ColdStartMediaResume()
        val specificService = PendingResumeCommand(action = "playFromMediaId", mediaId = "svc-track-1", requestedAtElapsedMs = 1L)
        val genericService = PendingResumeCommand(action = "play", mediaId = null, requestedAtElapsedMs = 1L)

        // Branch 1: buffered != null && !isGenericPlayAction(buffered) -> buffered wins
        val h1 = PluginMediaBridgeHandler(runtime = newRuntime())
        h1.dispatchMediaAction(action = "playFromSearch", positionMs = null, query = "buffered-query")
        MediaPlaybackService.pendingResumeCommand = specificService
        val r1 = h1.markMediaBridgeReadyAndConsumePending(activityResumeOverride = specificActivity)
        assertEquals("playFromSearch", r1?.getString("action"))
        assertEquals("buffered-query", r1?.getString("query"))

        // Branch 2: generic buffered + specific serviceAction -> serviceAction wins
        val h2 = PluginMediaBridgeHandler(runtime = newRuntime())
        h2.dispatchMediaAction(action = "play", positionMs = null)
        MediaPlaybackService.pendingResumeCommand = specificService
        val r2 = h2.markMediaBridgeReadyAndConsumePending(activityResumeOverride = specificActivity)
        assertEquals("playFromMediaId", r2?.getString("action"))
        assertEquals("svc-track-1", r2?.getString("mediaId"))

        // Branch 3: generic buffered + generic serviceAction + specific activityAction -> activityAction wins
        val h3 = PluginMediaBridgeHandler(runtime = newRuntime())
        h3.dispatchMediaAction(action = "play", positionMs = null)
        MediaPlaybackService.pendingResumeCommand = genericService
        val r3 = h3.markMediaBridgeReadyAndConsumePending(activityResumeOverride = specificActivity)
        assertEquals("playFromMediaId", r3?.getString("action"))
        assertEquals("act-track-1", r3?.getString("mediaId"))

        // Branch 4: generic buffered + generic serviceAction + generic activityAction -> buffered wins
        val h4 = PluginMediaBridgeHandler(runtime = newRuntime())
        h4.dispatchMediaAction(action = "play", positionMs = null)
        MediaPlaybackService.pendingResumeCommand = genericService
        val r4 = h4.markMediaBridgeReadyAndConsumePending(activityResumeOverride = genericActivity)
        assertEquals("play", r4?.getString("action"))

        // Branch 5: no buffered + generic serviceAction + specific activityAction -> activityAction wins
        val h5 = PluginMediaBridgeHandler(runtime = newRuntime())
        MediaPlaybackService.pendingResumeCommand = genericService
        val r5 = h5.markMediaBridgeReadyAndConsumePending(activityResumeOverride = specificActivity)
        assertEquals("playFromMediaId", r5?.getString("action"))
        assertEquals("act-track-1", r5?.getString("mediaId"))

        // Branch 6: no buffered + serviceAction (specific or generic without specific activity) -> serviceAction wins
        val h6 = PluginMediaBridgeHandler(runtime = newRuntime())
        MediaPlaybackService.pendingResumeCommand = specificService
        val r6 = h6.markMediaBridgeReadyAndConsumePending(activityResumeOverride = genericActivity)
        assertEquals("playFromMediaId", r6?.getString("action"))
        assertEquals("svc-track-1", r6?.getString("mediaId"))

        // Branch 7: no buffered + no serviceAction + activityAction -> activityAction wins
        val h7 = PluginMediaBridgeHandler(runtime = newRuntime())
        val r7 = h7.markMediaBridgeReadyAndConsumePending(
            activityResumeOverride = ParsedIncomingIntent.ColdStartMediaResume(query = "act-query"),
        )
        assertEquals("playFromSearch", r7?.getString("action"))
        assertEquals("act-query", r7?.getString("query"))

        // Branch 8: all three null -> returns null
        val h8 = PluginMediaBridgeHandler(runtime = newRuntime())
        assertNull(h8.markMediaBridgeReadyAndConsumePending(activityResumeOverride = null))
    }

    @Test
    fun markMediaBridgeReadyFallsBackToActivityMediaIdWhenServiceSearchQueryIsBlank() {
        val handler = PluginMediaBridgeHandler(runtime = newRuntime())
        MediaPlaybackService.pendingResumeCommand = PendingResumeCommand(
            action = "playFromSearch",
            mediaId = null,
            requestedAtElapsedMs = 1L,
            query = "   ",
        )
        val result = handler.markMediaBridgeReadyAndConsumePending(
            activityResumeOverride = ParsedIncomingIntent.ColdStartMediaResume(mediaId = "fallback-act-id"),
        )
        assertNotNull(result)
        assertEquals("playFromMediaId", result?.getString("action"))
        assertEquals("fallback-act-id", result?.getString("mediaId"))
    }

    @Test
    fun parseMediaQueueItemsHandlesBlankTitlesFallbackIdsNonFiniteDurationsAndMaxLimit() {
        val handler = PluginMediaBridgeHandler(runtime = newRuntime())
        assertTrue(handler.parseMediaQueueItems(null).isEmpty())
        assertTrue(handler.parseMediaQueueItems(JSArray()).isEmpty())

        val raw = JSArray().apply {
            put("not-an-object")
            put(JSONObject().apply { put("title", "   ") })
            put(
                NonFiniteDurationJsonObject(Double.NaN).apply {
                    put("title", "Song NaN")
                    put("artist", "Artist A")
                    put("album", "Album A")
                },
            )
            put(
                NonFiniteDurationJsonObject(Double.POSITIVE_INFINITY).apply {
                    put("mediaId", "explicit-inf")
                    put("title", "Song Inf")
                },
            )
            put(
                JSONObject().apply {
                    put("mediaId", "explicit-neg")
                    put("title", "Song Neg")
                    put("durationMs", -500.0)
                    put("requiresNetwork", false)
                },
            )
        }
        val parsed = handler.parseMediaQueueItems(raw)
        assertEquals(3, parsed.size)
        assertEquals(
            RecentPlaybackStore.buildFallbackMediaId("Song NaN", "Artist A", "Album A"),
            parsed[0].mediaId,
        )
        assertEquals(0L, parsed[0].durationMs)
        assertEquals("explicit-inf", parsed[1].mediaId)
        assertEquals(0L, parsed[1].durationMs)
        assertEquals("explicit-neg", parsed[2].mediaId)
        assertEquals(0L, parsed[2].durationMs)
        assertFalse(parsed[2].requiresNetwork)

        // Truncates at RecentPlaybackStore.MAX_QUEUE_ITEMS
        val oversized = JSArray().apply {
            for (i in 1..(RecentPlaybackStore.MAX_QUEUE_ITEMS + 5)) {
                put(JSONObject().apply {
                    put("mediaId", "id-$i")
                    put("title", "Track $i")
                    put("durationMs", 1_000.0)
                })
            }
        }
        assertEquals(RecentPlaybackStore.MAX_QUEUE_ITEMS, handler.parseMediaQueueItems(oversized).size)
    }

    @Test
    fun setAndCancelSleepTimerRejectInvalidParamsFailedSchedulingAndExceptions() {
        val handler = PluginMediaBridgeHandler(runtime = newRuntime())

        // Invalid deadlineMs (null, NaN, Infinity, non-positive) and blank token -> reject
        val invalidCalls = listOf(
            CapturingPluginCall("setSleepTimer", JSObject().apply { put("token", "t1") }),
            CapturingPluginCall(
                "setSleepTimer",
                JSObject().apply { put("token", "t1") },
                doubleOverrides = mapOf("deadlineMs" to Double.NaN),
            ),
            CapturingPluginCall(
                "setSleepTimer",
                JSObject().apply { put("token", "t1") },
                doubleOverrides = mapOf("deadlineMs" to Double.POSITIVE_INFINITY),
            ),
            CapturingPluginCall("setSleepTimer", JSObject().apply {
                put("deadlineMs", 0.0)
                put("token", "t1")
            }),
            CapturingPluginCall("setSleepTimer", JSObject().apply {
                put("deadlineMs", 20_000.0)
                put("token", "   ")
            }),
        )
        for (call in invalidCalls) {
            handler.setSleepTimer(call)
            assertEquals(1, call.rejectCount.get())
            assertEquals("Invalid sleep timer parameters", call.rejectedMessage.get())
        }

        // scheduled == false via AppSleepTimerScheduler throwing IllegalStateException
        AppSleepTimerScheduler.installPortsForTest(
            alarmPort = object : SleepTimerAlarmPort {
                override fun scheduleInexactSleepTimerAlarm(triggerAtElapsedMs: Long, token: String) {
                    error("alarm unavailable")
                }

                override fun cancelInexactSleepTimerAlarm() = Unit
            },
        )
        val unscheduledCall = CapturingPluginCall("setSleepTimer", JSObject().apply {
            put("deadlineMs", (System.currentTimeMillis() + 60_000L).toDouble())
            put("token", "tok-unscheduled")
        })
        handler.setSleepTimer(unscheduledCall)
        assertEquals(1, unscheduledCall.rejectCount.get())
        assertEquals("Failed to schedule native sleep timer", unscheduledCall.rejectedMessage.get())

        // setSleepTimer dispatcher throws Exception -> reject
        handler.sleepTimerSetDispatcherOverride = { _, _, _ -> throw IllegalStateException("boom-set") }
        val setErrCall = CapturingPluginCall("setSleepTimer", JSObject().apply {
            put("deadlineMs", 25_000.0)
            put("token", "tok-err")
        })
        handler.setSleepTimer(setErrCall)
        assertEquals(1, setErrCall.rejectCount.get())
        assertEquals("Failed to schedule native sleep timer", setErrCall.rejectedMessage.get())

        // cancelSleepTimer dispatcher throws Exception -> reject
        handler.sleepTimerCancelDispatcherOverride = { throw IllegalStateException("boom-cancel") }
        val cancelErrCall = CapturingPluginCall("cancelSleepTimer")
        handler.cancelSleepTimer(cancelErrCall)
        assertEquals(1, cancelErrCall.rejectCount.get())
        assertEquals("Failed to cancel native sleep timer", cancelErrCall.rejectedMessage.get())
    }
}
