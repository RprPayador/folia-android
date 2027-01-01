package top.izuna.foliamajor.android

import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import org.json.JSONObject
import top.izuna.foliamajor.android.local.AndroidLocalLibraryHelper
import top.izuna.foliamajor.android.local.ExternalAudioStagingStore
import top.izuna.foliamajor.android.media.AudioInterruptionEvent
import top.izuna.foliamajor.android.media.MediaPlaybackService
import top.izuna.foliamajor.android.media.MediaPlaybackStateSnapshot
import top.izuna.foliamajor.android.media.RecentPlaybackStore
import top.izuna.foliamajor.android.media.RecentPlaybackTrack
import top.izuna.foliamajor.android.media.SleepTimerExpiredEvent
import top.izuna.foliamajor.android.media.VoiceSearchQueryResolver
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

// 媒体桥接域协作者：负责媒体播放状态同步、队列解析、冷启动续播、音频打断、网络状态与受保护外部音频 ID 集合。
internal class PluginMediaBridgeHandler(
    private val runtime: PluginBridgeRuntime,
    var mediaStateDispatcherOverride: ((MediaPlaybackStateSnapshot) -> Unit)? = null,
    var mediaClearDispatcherOverride: (() -> Unit)? = null,
    var sleepTimerSetDispatcherOverride: ((deadlineMs: Long, remainingMs: Long, token: String) -> Unit)? = null,
    var sleepTimerCancelDispatcherOverride: (() -> Unit)? = null,
) {
    companion object {
        const val MEDIA_ACTION_BROWSER_EVENT = "folia-android-media-action"
        const val SLEEP_TIMER_EXPIRED_BROWSER_EVENT = "folia-android-sleep-timer-expired"
        const val AUDIO_INTERRUPTION_BROWSER_EVENT = "folia-android-audio-interruption"
        const val NETWORK_CHANGED_BROWSER_EVENT = "folia-android-network-changed"
        internal const val MAX_PROTECTED_EXTERNAL_AUDIO_IDS: Int = ExternalAudioStagingStore.DEFAULT_MAX_FILE_COUNT

        private val mediaActionSeq = AtomicLong(0L)
        private val sleepTimerExpiredSeq = AtomicLong(0L)
        private val activeExternalAudioLock = Any()
        private var activeExternalAudioId: String? = null
        private val activeExternalAudioQueueIds = LinkedHashSet<String>()

        fun nextMediaActionSeq(): Long = mediaActionSeq.incrementAndGet()

        fun nextSleepTimerExpiredSeq(): Long = sleepTimerExpiredSeq.incrementAndGet()

        fun setActiveExternalAudioId(stagedId: String?) {
            val normalized = stagedId?.takeIf { AndroidLocalLibraryHelper.isValidStagedExternalAudioId(it) }
            synchronized(activeExternalAudioLock) {
                activeExternalAudioId = normalized
                if (normalized == null) {
                    activeExternalAudioQueueIds.clear()
                } else if (normalized !in activeExternalAudioQueueIds) {
                    activeExternalAudioQueueIds.clear()
                    activeExternalAudioQueueIds.add(normalized)
                }
            }
        }

        fun setActiveExternalAudioIds(stagedIds: Collection<String>) {
            val normalized = LinkedHashSet<String>()
            for (id in stagedIds) {
                if (normalized.size >= MAX_PROTECTED_EXTERNAL_AUDIO_IDS) break
                if (AndroidLocalLibraryHelper.isValidStagedExternalAudioId(id)) {
                    normalized.add(id)
                }
            }
            synchronized(activeExternalAudioLock) {
                activeExternalAudioQueueIds.clear()
                activeExternalAudioQueueIds.addAll(normalized)
                activeExternalAudioId = normalized.firstOrNull()
            }
        }

        fun updateActiveExternalAudioFromMediaState(
            activeMediaId: String?,
            queueMediaIds: Collection<String>,
            queueProvided: Boolean = true,
        ) {
            val activeId = ExternalAudioStagingStore.extractStagedIdFromMediaId(activeMediaId)
            val queueIds = LinkedHashSet<String>()
            if (queueProvided) {
                for (mediaId in queueMediaIds) {
                    val stagedId = ExternalAudioStagingStore.extractStagedIdFromMediaId(mediaId) ?: continue
                    queueIds.add(stagedId)
                    if (queueIds.size >= MAX_PROTECTED_EXTERNAL_AUDIO_IDS) break
                }
            }
            synchronized(activeExternalAudioLock) {
                if (!queueProvided) {
                    activeExternalAudioId = activeId
                    if (activeId != null && activeExternalAudioQueueIds.size < MAX_PROTECTED_EXTERNAL_AUDIO_IDS) {
                        activeExternalAudioQueueIds.add(activeId)
                    }
                    return
                }
                if (activeId == null && queueIds.isEmpty()) {
                    activeExternalAudioId = null
                    activeExternalAudioQueueIds.clear()
                    return
                }
                activeExternalAudioId = activeId
                val overlapsExistingBatch = (activeId != null && activeId in activeExternalAudioQueueIds) ||
                    queueIds.any { it in activeExternalAudioQueueIds }
                val merged = LinkedHashSet<String>()
                if (activeId != null) {
                    merged.add(activeId)
                }
                for (id in queueIds) {
                    if (merged.size >= MAX_PROTECTED_EXTERNAL_AUDIO_IDS) break
                    merged.add(id)
                }
                if (overlapsExistingBatch) {
                    for (existingId in activeExternalAudioQueueIds) {
                        if (merged.size >= MAX_PROTECTED_EXTERNAL_AUDIO_IDS) break
                        merged.add(existingId)
                    }
                }
                activeExternalAudioQueueIds.clear()
                activeExternalAudioQueueIds.addAll(merged)
            }
        }

        fun clearActiveExternalAudioIds() {
            synchronized(activeExternalAudioLock) {
                activeExternalAudioId = null
                activeExternalAudioQueueIds.clear()
            }
        }

        fun activePlayingExternalAudioIdSnapshot(): String? = synchronized(activeExternalAudioLock) {
            activeExternalAudioId
        }

        fun activeExternalAudioIdsSnapshot(): Set<String> = synchronized(activeExternalAudioLock) {
            if (activeExternalAudioQueueIds.isEmpty()) {
                activeExternalAudioId?.let { setOf(it) } ?: emptySet()
            } else {
                val snapshot = LinkedHashSet<String>(activeExternalAudioQueueIds.size + 1)
                activeExternalAudioId?.let { snapshot.add(it) }
                for (id in activeExternalAudioQueueIds) {
                    if (snapshot.size >= MAX_PROTECTED_EXTERNAL_AUDIO_IDS) break
                    snapshot.add(id)
                }
                snapshot
            }
        }

        fun buildMediaActionDispatchScript(
            seq: Long,
            action: String,
            positionMs: Long?,
            closeGeneration: Long? = null,
            mediaId: String? = null,
            query: String? = null,
            mediaFocus: String? = null,
            title: String? = null,
            artist: String? = null,
            album: String? = null,
            repeatMode: String? = null,
            shuffleMode: String? = null,
        ): String {
            val detail = JSONObject().apply {
                put("seq", seq)
                put("action", action)
                if (positionMs != null) put("positionMs", positionMs)
                if (closeGeneration != null) put("closeGeneration", closeGeneration)
                if (!mediaId.isNullOrBlank()) put("mediaId", mediaId)
                if (!query.isNullOrBlank()) put("query", query)
                if (!mediaFocus.isNullOrBlank()) put("mediaFocus", mediaFocus)
                if (!title.isNullOrBlank()) put("title", title)
                if (!artist.isNullOrBlank()) put("artist", artist)
                if (!album.isNullOrBlank()) put("album", album)
                if (!repeatMode.isNullOrBlank()) put("repeatMode", repeatMode)
                if (!shuffleMode.isNullOrBlank()) put("shuffleMode", shuffleMode)
            }
            return "(function(){window.dispatchEvent(new CustomEvent('$MEDIA_ACTION_BROWSER_EVENT',{detail:$detail}));})();"
        }

        fun buildAudioInterruptionDispatchScript(event: AudioInterruptionEvent): String {
            val detail = JSONObject().apply {
                put("seq", event.seq)
                put("serviceGeneration", event.serviceGeneration)
                put("active", event.active)
                put("phase", event.phase.wireValue)
                put("kind", event.kind.wireValue)
                put("audioMode", event.audioMode)
                put("timestampMs", event.timestampMs)
            }
            return "(function(){window.dispatchEvent(new CustomEvent('$AUDIO_INTERRUPTION_BROWSER_EVENT',{detail:$detail}));})();"
        }

        fun buildSleepTimerExpiredDispatchScript(
            seq: Long,
            event: SleepTimerExpiredEvent,
        ): String {
            val detail = JSONObject().apply {
                put("seq", seq)
                put("token", event.token)
                put("deadlineMs", event.deadlineMs)
                put("firedAtMs", event.firedAtMs)
            }
            return "(function(){window.dispatchEvent(new CustomEvent('$SLEEP_TIMER_EXPIRED_BROWSER_EVENT',{detail:$detail}));})();"
        }

        fun buildNetworkStateDispatchScript(snapshot: NetworkSnapshot): String {
            val detail = JSONObject().apply {
                put("seq", snapshot.seq)
                put("connected", snapshot.connected)
                put("validated", snapshot.validated)
                put("transport", snapshot.transport.wireValue)
                put("metered", snapshot.metered)
                put("dataSaver", snapshot.dataSaver)
                put("networkHandle", snapshot.networkHandle.toString())
                put("generation", snapshot.generation)
                put("reason", snapshot.reason)
            }
            return "(function(){window.dispatchEvent(new CustomEvent('$NETWORK_CHANGED_BROWSER_EVENT',{detail:$detail}));})();"
        }
    }

    private data class PendingMediaAction(
        val seq: Long,
        val action: String,
        val positionMs: Long?,
        val mediaId: String?,
        val closeGeneration: Long?,
        val query: String? = null,
        val mediaFocus: String? = null,
        val title: String? = null,
        val artist: String? = null,
        val album: String? = null,
        val repeatMode: String? = null,
        val shuffleMode: String? = null,
    )

    private val mediaBridgeReady = AtomicBoolean(false)
    private val pendingMediaActionLock = Any()
    private var pendingMediaAction: PendingMediaAction? = null

    fun isMediaBridgeReady(): Boolean = mediaBridgeReady.get()

    fun resetStateForLoad() {
        mediaBridgeReady.set(false)
        synchronized(pendingMediaActionLock) {
            pendingMediaAction = null
        }
    }

    fun registerServiceListeners() {
        MediaPlaybackService.resetCloseDismissal()
        MediaPlaybackService.onFrontendBridgeDetached()
        MediaPlaybackService.actionListener = { action, positionMs, mediaId ->
            dispatchMediaAction(action, positionMs, mediaId)
        }
        MediaPlaybackService.searchActionListener = { request ->
            dispatchMediaAction(
                action = "playFromSearch",
                positionMs = null,
                mediaId = null,
                query = request.query,
                mediaFocus = request.mediaFocus,
                title = request.title,
                artist = request.artist,
                album = request.album,
            )
        }
        MediaPlaybackService.modeActionListener = { action, mode ->
            when (action) {
                "setRepeatMode" -> dispatchMediaAction(
                    action = action,
                    positionMs = null,
                    repeatMode = mode,
                )
                "setShuffleMode" -> dispatchMediaAction(
                    action = action,
                    positionMs = null,
                    shuffleMode = mode,
                )
            }
        }
        MediaPlaybackService.audioInterruptionListener = { event ->
            dispatchAudioInterruption(event)
        }
        MediaPlaybackService.sleepTimerExpiredListener = { event ->
            dispatchSleepTimerExpired(event)
        }
    }

    fun detachServiceListeners() {
        MediaPlaybackService.onFrontendBridgeDetached()
        MediaPlaybackService.actionListener = null
        MediaPlaybackService.searchActionListener = null
        MediaPlaybackService.modeActionListener = null
        MediaPlaybackService.audioInterruptionListener = null
        MediaPlaybackService.sleepTimerExpiredListener = null
    }

    fun resetStateOnDestroy() {
        mediaBridgeReady.set(false)
        synchronized(pendingMediaActionLock) {
            pendingMediaAction = null
        }
    }

    fun resetMediaBridgeForPageReload() {
        synchronized(pendingMediaActionLock) {
            mediaBridgeReady.set(false)
        }
        MediaPlaybackService.onFrontendBridgeDetached()
    }

    fun handleColdStartMediaResume(
        mediaId: String?,
        query: String? = null,
        mediaFocus: String? = null,
        title: String? = null,
        artist: String? = null,
        album: String? = null,
    ) {
        val resolvedSearch = VoiceSearchQueryResolver.parse(
            rawQuery = query,
            mediaFocus = mediaFocus,
            title = title,
            artist = artist,
            album = album,
        )
        val cleanQuery = resolvedSearch.query.takeIf { it.isNotEmpty() }
        if (cleanQuery != null) {
            dispatchMediaAction(
                action = "playFromSearch",
                positionMs = null,
                mediaId = null,
                query = cleanQuery,
                mediaFocus = resolvedSearch.mediaFocus,
                title = resolvedSearch.title,
                artist = resolvedSearch.artist,
                album = resolvedSearch.album,
            )
            return
        }
        val cleanId = mediaId?.trim()?.takeIf { it.isNotEmpty() }
        val action = if (cleanId != null) "playFromMediaId" else "play"
        dispatchMediaAction(action, positionMs = null, mediaId = cleanId)
    }

    fun handleColdStartMediaResume(resume: ParsedIncomingIntent.ColdStartMediaResume) {
        handleColdStartMediaResume(
            mediaId = resume.mediaId,
            query = resume.query,
            mediaFocus = resume.mediaFocus,
            title = resume.title,
            artist = resume.artist,
            album = resume.album,
        )
    }

    private fun buildMediaActionPayload(
        seq: Long,
        action: String,
        positionMs: Long?,
        closeGen: Long?,
        mediaId: String?,
        query: String? = null,
        mediaFocus: String? = null,
        title: String? = null,
        artist: String? = null,
        album: String? = null,
        repeatMode: String? = null,
        shuffleMode: String? = null,
    ): JSObject = JSObject().apply {
        put("seq", seq)
        put("action", action)
        if (positionMs != null) put("positionMs", positionMs)
        if (closeGen != null) put("closeGeneration", closeGen)
        if (!mediaId.isNullOrBlank()) put("mediaId", mediaId)
        if (!query.isNullOrBlank()) put("query", query)
        if (!mediaFocus.isNullOrBlank()) put("mediaFocus", mediaFocus)
        if (!title.isNullOrBlank()) put("title", title)
        if (!artist.isNullOrBlank()) put("artist", artist)
        if (!album.isNullOrBlank()) put("album", album)
        if (!repeatMode.isNullOrBlank()) put("repeatMode", repeatMode)
        if (!shuffleMode.isNullOrBlank()) put("shuffleMode", shuffleMode)
    }

    /** 将原生媒体控制事件派发到 WebView 与 Capacitor 监听器；若前端桥接尚未就绪则暂存最新高优先级指令。 */
    fun dispatchMediaAction(
        action: String,
        positionMs: Long?,
        mediaId: String? = null,
        query: String? = null,
        mediaFocus: String? = null,
        title: String? = null,
        artist: String? = null,
        album: String? = null,
        repeatMode: String? = null,
        shuffleMode: String? = null,
    ) {
        if (runtime.isDestroyed.get()) return
        val normalizedMediaId = mediaId?.trim()?.takeIf { it.isNotEmpty() }
        val normalizedQuery = query?.trim()?.takeIf { it.isNotEmpty() }
        val normalizedFocus = mediaFocus?.trim()?.takeIf { it.isNotEmpty() }
        val normalizedTitle = title?.trim()?.takeIf { it.isNotEmpty() }
        val normalizedArtist = artist?.trim()?.takeIf { it.isNotEmpty() }
        val normalizedAlbum = album?.trim()?.takeIf { it.isNotEmpty() }
        val normalizedRepeatMode = repeatMode?.trim()?.takeIf { it.isNotEmpty() }
        val normalizedShuffleMode = shuffleMode?.trim()?.takeIf { it.isNotEmpty() }
        val seq = nextMediaActionSeq()
        val closeGen = if (action == "close") {
            MediaPlaybackService.currentCloseGeneration().takeIf { it > 0L }
        } else {
            null
        }
        if (!mediaBridgeReady.get()) {
            synchronized(pendingMediaActionLock) {
                if (!mediaBridgeReady.get()) {
                    val incoming = PendingMediaAction(
                        seq = seq,
                        action = action,
                        positionMs = positionMs,
                        mediaId = normalizedMediaId,
                        closeGeneration = closeGen,
                        query = normalizedQuery,
                        mediaFocus = normalizedFocus,
                        title = normalizedTitle,
                        artist = normalizedArtist,
                        album = normalizedAlbum,
                        repeatMode = normalizedRepeatMode,
                        shuffleMode = normalizedShuffleMode,
                    )
                    val existing = pendingMediaAction
                    if (existing == null || !(isGenericPlayAction(incoming) && isSpecificResumeAction(existing))) {
                        pendingMediaAction = incoming
                    }
                    return
                }
            }
        }
        val payload = buildMediaActionPayload(
            seq = seq,
            action = action,
            positionMs = positionMs,
            closeGen = closeGen,
            mediaId = normalizedMediaId,
            query = normalizedQuery,
            mediaFocus = normalizedFocus,
            title = normalizedTitle,
            artist = normalizedArtist,
            album = normalizedAlbum,
            repeatMode = normalizedRepeatMode,
            shuffleMode = normalizedShuffleMode,
        )
        val script = buildMediaActionDispatchScript(
            seq = seq,
            action = action,
            positionMs = positionMs,
            closeGeneration = closeGen,
            mediaId = normalizedMediaId,
            query = normalizedQuery,
            mediaFocus = normalizedFocus,
            title = normalizedTitle,
            artist = normalizedArtist,
            album = normalizedAlbum,
            repeatMode = normalizedRepeatMode,
            shuffleMode = normalizedShuffleMode,
        )
        runtime.dispatchWebViewEvent(
            operation = "dispatchMediaAction:$action",
            eventName = "mediaAction",
            payload = payload,
            script = script,
            retainUntilConsumed = false,
        )
    }

    private fun isGenericPlayAction(action: PendingMediaAction): Boolean =
        action.action == "play" && action.mediaId.isNullOrBlank() && action.query.isNullOrBlank()

    private fun isSpecificResumeAction(action: PendingMediaAction): Boolean =
        (action.action == "playFromSearch" && !action.query.isNullOrBlank()) ||
            (action.action == "playFromMediaId" && !action.mediaId.isNullOrBlank())

    /** 标记前端媒体桥接已就绪并按优先级消费待处理的冷启动恢复或挂起控制指令。 */
    fun markMediaBridgeReadyAndConsumePending(
        activityResumeOverride: ParsedIncomingIntent.ColdStartMediaResume? = null,
    ): JSObject? {
        val buffered = synchronized(pendingMediaActionLock) {
            mediaBridgeReady.set(true)
            val current = pendingMediaAction
            pendingMediaAction = null
            current
        }
        MediaPlaybackService.onFrontendBridgeReady()
        val servicePending = MediaPlaybackService.consumePendingResumeCommand()
        val activityResume = activityResumeOverride
            ?: (runtime.resolveActivity() as? MainActivity)?.consumePendingColdStartMediaResumeRequest()
        val activityMediaId = activityResume?.mediaId?.trim()?.takeIf { it.isNotEmpty() }

        val serviceAction = servicePending?.let { pending ->
            val resolvedSearch = if (pending.action == "playFromSearch") {
                VoiceSearchQueryResolver.parse(
                    rawQuery = pending.query,
                    mediaFocus = pending.mediaFocus,
                    title = pending.searchTitle,
                    artist = pending.searchArtist,
                    album = pending.searchAlbum,
                )
            } else {
                null
            }
            val resolvedQuery = resolvedSearch?.query?.takeIf { it.isNotEmpty() }
            val resolvedMediaId = pending.mediaId?.trim()?.takeIf { it.isNotEmpty() } ?: activityMediaId
            val resolvedAction = when {
                pending.action == "playFromSearch" && resolvedQuery != null -> "playFromSearch"
                pending.action == "playFromMediaId" || resolvedMediaId != null -> "playFromMediaId"
                else -> pending.action
            }
            PendingMediaAction(
                seq = nextMediaActionSeq(),
                action = resolvedAction,
                positionMs = null,
                mediaId = if (resolvedAction == "playFromSearch") null else resolvedMediaId,
                closeGeneration = null,
                query = if (resolvedAction == "playFromSearch") resolvedQuery else null,
                mediaFocus = if (resolvedAction == "playFromSearch") resolvedSearch?.mediaFocus else null,
                title = if (resolvedAction == "playFromSearch") resolvedSearch?.title else null,
                artist = if (resolvedAction == "playFromSearch") resolvedSearch?.artist else null,
                album = if (resolvedAction == "playFromSearch") resolvedSearch?.album else null,
            )
        }

        val activityAction = activityResume?.let { resume ->
            val resolvedSearch = VoiceSearchQueryResolver.parse(
                rawQuery = resume.query,
                mediaFocus = resume.mediaFocus,
                title = resume.title,
                artist = resume.artist,
                album = resume.album,
            )
            val resolvedQuery = resolvedSearch.query.takeIf { it.isNotEmpty() }
            when {
                resolvedQuery != null -> PendingMediaAction(
                    seq = nextMediaActionSeq(),
                    action = "playFromSearch",
                    positionMs = null,
                    mediaId = null,
                    closeGeneration = null,
                    query = resolvedQuery,
                    mediaFocus = resolvedSearch.mediaFocus,
                    title = resolvedSearch.title,
                    artist = resolvedSearch.artist,
                    album = resolvedSearch.album,
                )
                activityMediaId != null -> PendingMediaAction(
                    seq = nextMediaActionSeq(),
                    action = "playFromMediaId",
                    positionMs = null,
                    mediaId = activityMediaId,
                    closeGeneration = null,
                )
                else -> PendingMediaAction(
                    seq = nextMediaActionSeq(),
                    action = "play",
                    positionMs = null,
                    mediaId = null,
                    closeGeneration = null,
                )
            }
        }

        val resolved = when {
            buffered != null && !isGenericPlayAction(buffered) -> buffered
            buffered != null && serviceAction != null && isSpecificResumeAction(serviceAction) -> serviceAction
            buffered != null && activityAction != null && isSpecificResumeAction(activityAction) -> activityAction
            buffered != null -> buffered
            serviceAction != null && isGenericPlayAction(serviceAction) && activityAction != null && isSpecificResumeAction(activityAction) -> activityAction
            serviceAction != null -> serviceAction
            activityAction != null -> activityAction
            else -> null
        }
        return resolved?.let {
            buildMediaActionPayload(
                seq = it.seq,
                action = it.action,
                positionMs = it.positionMs,
                closeGen = it.closeGeneration,
                mediaId = it.mediaId,
                query = it.query,
                mediaFocus = it.mediaFocus,
                title = it.title,
                artist = it.artist,
                album = it.album,
                repeatMode = it.repeatMode,
                shuffleMode = it.shuffleMode,
            )
        }
    }

    fun notifyMediaBridgeReady(call: PluginCall) {
        val pendingPayload = markMediaBridgeReadyAndConsumePending()
        val result = JSObject().apply {
            if (pendingPayload != null) {
                put("pendingAction", pendingPayload)
            } else {
                put("pendingAction", JSONObject.NULL)
            }
        }
        call.resolve(result)
    }

    private fun buildAudioInterruptionPayload(event: AudioInterruptionEvent): JSObject = JSObject().apply {
        put("seq", event.seq)
        put("serviceGeneration", event.serviceGeneration)
        put("active", event.active)
        put("phase", event.phase.wireValue)
        put("kind", event.kind.wireValue)
        put("audioMode", event.audioMode)
        put("timestampMs", event.timestampMs)
    }

    fun dispatchAudioInterruption(event: AudioInterruptionEvent) {
        if (runtime.isDestroyed.get()) return
        val payload = buildAudioInterruptionPayload(event)
        val script = buildAudioInterruptionDispatchScript(event)
        runtime.dispatchWebViewEvent(
            operation = "dispatchAudioInterruption",
            eventName = "audioInterruption",
            payload = payload,
            script = script,
            retainUntilConsumed = false,
        )
    }

    fun buildNetworkStatePayload(snapshot: NetworkSnapshot): JSObject = JSObject().apply {
        put("seq", snapshot.seq)
        put("connected", snapshot.connected)
        put("validated", snapshot.validated)
        put("transport", snapshot.transport.wireValue)
        put("metered", snapshot.metered)
        put("dataSaver", snapshot.dataSaver)
        put("networkHandle", snapshot.networkHandle.toString())
        put("generation", snapshot.generation)
        put("reason", snapshot.reason)
    }

    fun emitNetworkState(snapshot: NetworkSnapshot) {
        if (runtime.isDestroyed.get()) return
        val payload = buildNetworkStatePayload(snapshot)
        val script = buildNetworkStateDispatchScript(snapshot)
        runtime.dispatchWebViewEvent(
            operation = "emitNetworkState",
            eventName = "networkStateChanged",
            payload = payload,
            script = script,
            retainUntilConsumed = false,
        )
    }

    fun getAudioInterruptionState(call: PluginCall) {
        call.resolve(buildAudioInterruptionPayload(MediaPlaybackService.currentAudioInterruptionEvent()))
    }

    fun getNetworkState(call: PluginCall) {
        val act = runtime.resolveActivity() as? MainActivity
        val snapshot = act?.currentNetworkSnapshot ?: NetworkSnapshot()
        call.resolve(buildNetworkStatePayload(snapshot))
    }

    fun updateMediaState(call: PluginCall) {
        val title = call.getString("title") ?: "Folia"
        val artist = call.getString("artist") ?: ""
        val album = call.getString("album") ?: ""
        val coverProvided = call.data.has("coverUrl") && !call.data.isNull("coverUrl")
        val coverUrl = if (coverProvided) call.getString("coverUrl") ?: "" else ""
        val isPlaying = call.getBoolean("isPlaying", false) ?: false
        val isBuffering = call.getBoolean("isBuffering", false) ?: false
        val pendingNetworkRecovery = call.getBoolean("pendingNetworkRecovery", false) ?: false
        val activeMediaStreamCount = (call.getInt("activeMediaStreamCount") ?: 1).coerceAtLeast(0)
        val requiresNetwork = call.getBoolean("requiresNetwork", true) ?: true
        val mediaId = call.getString("mediaId") ?: ""
        val durationMs = (call.getDouble("durationMs") ?: 0.0).toLong().coerceAtLeast(0L)
        val positionMs = (call.getDouble("positionMs") ?: 0.0).toLong().coerceAtLeast(0L)
        val closeAckGeneration = (call.getDouble("closeAckGeneration") ?: 0.0).toLong().coerceAtLeast(0L)
        val rawQueue = call.getArray("queue")
        val queueProvided = rawQueue != null && call.data.has("queue") && !call.data.isNull("queue")
        val queue = parseMediaQueueItems(rawQueue)
        val repeatMode = MediaPlaybackService.mapSessionRepeatModeToLoopMode(
            MediaPlaybackService.mapLoopModeToSessionRepeatMode(call.getString("repeatMode")),
        )
        val shuffleMode = MediaPlaybackService.mapSessionShuffleModeToWire(
            MediaPlaybackService.mapShuffleModeToSessionShuffleMode(call.getString("shuffleMode")),
        )
        updateActiveExternalAudioFromMediaState(mediaId, queue.map { it.mediaId }, queueProvided = queueProvided)

        val snapshot = MediaPlaybackStateSnapshot(
            title = title,
            artist = artist,
            album = album,
            coverUrl = coverUrl,
            isPlaying = isPlaying,
            durationMs = durationMs,
            positionMs = positionMs,
            closeAckGeneration = closeAckGeneration,
            isBuffering = isBuffering,
            requiresNetwork = requiresNetwork,
            mediaId = mediaId,
            queue = queue,
            queueProvided = queueProvided,
            activeMediaStreamCount = activeMediaStreamCount,
            coverProvided = coverProvided,
            repeatMode = repeatMode,
            shuffleMode = shuffleMode,
            pendingNetworkRecovery = pendingNetworkRecovery,
        )

        val act = runtime.resolveActivity()
        if (
            act is MainActivity &&
            (isPlaying || isBuffering) &&
            !MediaPlaybackService.shouldSuppressStateUpdate(
                MediaPlaybackService.dismissedByUser,
                MediaPlaybackService.currentCloseGeneration(),
                snapshot,
            )
        ) {
            act.ensureNotificationPermissionIfNeeded()
        }

        try {
            val dispatcher = mediaStateDispatcherOverride
            if (dispatcher != null) {
                dispatcher.invoke(snapshot)
            } else {
                MediaPlaybackService.dispatchStateUpdate(runtime.requireContext(), snapshot)
            }
            call.resolve()
        } catch (err: Exception) {
            runtime.logError("updateMediaState", "Failed to update media service", err)
            call.reject("Failed to update media service", err)
        }
    }

    fun parseMediaQueueItems(rawQueue: JSArray?): List<RecentPlaybackTrack> {
        if (rawQueue == null || rawQueue.length() == 0) return emptyList()
        val limit = minOf(rawQueue.length(), RecentPlaybackStore.MAX_QUEUE_ITEMS)
        val result = ArrayList<RecentPlaybackTrack>(limit)
        for (i in 0 until limit) {
            val obj = rawQueue.optJSONObject(i) ?: continue
            val itemTitle = obj.optString("title", "").trim()
            if (itemTitle.isEmpty()) continue
            val itemArtist = obj.optString("artist", "").trim()
            val itemAlbum = obj.optString("album", "").trim()
            val itemMediaId = obj.optString("mediaId", "").trim().ifEmpty {
                RecentPlaybackStore.buildFallbackMediaId(itemTitle, itemArtist, itemAlbum)
            }
            val itemCover = obj.optString("coverUrl", "").trim()
            val itemDurationMs = obj.optDouble("durationMs", 0.0)
                .takeIf { it.isFinite() }
                ?.toLong()
                ?.coerceAtLeast(0L)
                ?: 0L
            result.add(
                RecentPlaybackTrack(
                    mediaId = itemMediaId,
                    title = itemTitle,
                    artist = itemArtist,
                    album = itemAlbum,
                    coverUrl = itemCover,
                    durationMs = itemDurationMs,
                    requiresNetwork = obj.optBoolean("requiresNetwork", true),
                ),
            )
        }
        return result
    }

    private fun buildSleepTimerExpiredPayload(
        seq: Long,
        event: SleepTimerExpiredEvent,
    ): JSObject = JSObject().apply {
        put("seq", seq)
        put("token", event.token)
        put("deadlineMs", event.deadlineMs)
        put("firedAtMs", event.firedAtMs)
    }

    /** 将原生睡眠定时到期事件经由 Capacitor 与浏览器 CustomEvent 双通道派发到 WebView。 */
    fun dispatchSleepTimerExpired(event: SleepTimerExpiredEvent) {
        if (runtime.isDestroyed.get()) return
        val seq = nextSleepTimerExpiredSeq()
        val payload = buildSleepTimerExpiredPayload(seq, event)
        val script = buildSleepTimerExpiredDispatchScript(seq, event)
        runtime.dispatchWebViewEvent(
            operation = "dispatchSleepTimerExpired",
            eventName = "sleepTimerExpired",
            payload = payload,
            script = script,
            retainUntilConsumed = false,
        )
    }

    fun setSleepTimer(call: PluginCall) {
        val rawDeadline = call.getDouble("deadlineMs")
        val token = call.getString("token")?.trim().orEmpty()
        if (rawDeadline == null || !rawDeadline.isFinite() || rawDeadline <= 0.0 || token.isEmpty()) {
            call.reject("Invalid sleep timer parameters")
            return
        }
        val deadlineMs = rawDeadline.toLong()
        val remainingMs = (deadlineMs - runtime.currentTimeMs()).coerceAtLeast(0L)
        try {
            val dispatcher = sleepTimerSetDispatcherOverride
            val scheduled = if (dispatcher != null) {
                dispatcher.invoke(deadlineMs, remainingMs, token)
                true
            } else {
                MediaPlaybackService.dispatchSetSleepTimer(
                    deadlineWallMs = deadlineMs,
                    remainingMs = remainingMs,
                    token = token,
                    context = runtime.resolveBridgeContext(),
                )
            }
            if (scheduled) {
                call.resolve()
            } else {
                call.reject("Failed to schedule native sleep timer")
            }
        } catch (err: Exception) {
            runtime.logError("setSleepTimer", "Failed to schedule native sleep timer", err)
            call.reject("Failed to schedule native sleep timer", err)
        }
    }

    fun cancelSleepTimer(call: PluginCall) {
        try {
            val canceller = sleepTimerCancelDispatcherOverride
            if (canceller != null) {
                canceller.invoke()
            } else {
                MediaPlaybackService.dispatchCancelSleepTimer(runtime.resolveBridgeContext())
            }
            call.resolve()
        } catch (err: Exception) {
            runtime.logError("cancelSleepTimer", "Failed to cancel native sleep timer", err)
            call.reject("Failed to cancel native sleep timer", err)
        }
    }

    fun clearMediaState(call: PluginCall) {
        if (!isMediaBridgeReady()) {
            call.resolve()
            return
        }
        clearActiveExternalAudioIds()
        val clearer = mediaClearDispatcherOverride
        if (clearer != null) {
            clearer.invoke()
        } else {
            MediaPlaybackService.dispatchClear(runtime.requireContext())
        }
        call.resolve()
    }
}
