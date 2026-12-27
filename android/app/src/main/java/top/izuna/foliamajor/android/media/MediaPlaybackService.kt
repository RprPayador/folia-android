package top.izuna.foliamajor.android.media

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioAttributes
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import android.support.v4.media.MediaBrowserCompat
import android.support.v4.media.MediaDescriptionCompat
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import android.util.Log
import android.view.KeyEvent
import android.view.ViewConfiguration
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.media.MediaBrowserServiceCompat
import androidx.media.app.NotificationCompat.MediaStyle
import androidx.media.session.MediaButtonReceiver
import okhttp3.CacheControl
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import top.izuna.foliamajor.android.Base64Compat
import top.izuna.foliamajor.android.DEFAULT_SDK_INT_PROVIDER
import top.izuna.foliamajor.android.FoliaHttpClients
import top.izuna.foliamajor.android.MainActivity
import top.izuna.foliamajor.android.NetworkTransitionTracker
import top.izuna.foliamajor.android.R
import top.izuna.foliamajor.android.SdkIntProvider
import top.izuna.foliamajor.android.isAtLeastSdk
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.URI
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Future
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadFactory
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

internal data class ArtworkNetworkPolicy(
    val online: Boolean = true,
    val dataSaverRestricted: Boolean = false,
    val metered: Boolean = false,
) {
    fun shouldPreferCacheOnly(forceRefresh: Boolean = false): Boolean =
        !forceRefresh && (!online || dataSaverRestricted)

    fun shouldAllowBackgroundPrefetch(): Boolean =
        online && !dataSaverRestricted && !metered
}

internal data class ArtworkConnectivitySnapshot(
    val hasInternetCapability: Boolean,
    val restrictBackgroundStatus: Int? = null,
    val isMetered: Boolean = false,
)

data class MediaPlaybackStateSnapshot(
    val title: String,
    val artist: String,
    val album: String,
    val coverUrl: String,
    val isPlaying: Boolean,
    val durationMs: Long,
    val positionMs: Long,
    val closeAckGeneration: Long = 0L,
    val isBuffering: Boolean = false,
    val requiresNetwork: Boolean = true,
    val mediaId: String = "",
    val queue: List<RecentPlaybackTrack> = emptyList(),
    val queueProvided: Boolean = false,
    val activeMediaStreamCount: Int = AudioInterruptionPolicy.DEFAULT_APP_MEDIA_STREAM_QUOTA,
)

internal data class PendingColdStartQueueHandoff(
    val token: Long,
    val queue: List<RecentPlaybackTrack>,
    val queueProvided: Boolean,
)

internal data class MediaMetadataSpec(
    val title: String,
    val artist: String,
    val album: String,
    val durationMs: Long,
    val hasArtwork: Boolean,
    val mediaId: String = "",
    val displayTitle: String = title,
    val displaySubtitle: String = artist.ifBlank { album },
    val hasArt: Boolean = hasArtwork,
    val artworkUri: String = "",
)

internal data class PendingResumeCommand(
    val action: String,
    val mediaId: String? = null,
    val requestedAtElapsedMs: Long,
    val query: String? = null,
    val mediaFocus: String? = null,
    val searchTitle: String? = null,
    val searchArtist: String? = null,
    val searchAlbum: String? = null,
)

internal data class MediaBrowserRootSpec(
    val rootId: String,
    val isRecent: Boolean,
)

internal data class BrowseMediaItemSpec(
    val mediaId: String,
    val title: String,
    val subtitle: String,
    val description: String = "",
    val iconUri: String = "",
    val browsable: Boolean,
    val playable: Boolean,
)

internal enum class NotificationActionDeliveryMode {
    BROADCAST,
    SERVICE,
    FOREGROUND_SERVICE,
}

internal data class MediaNotificationActionSpec(
    val id: String,
    val iconRes: Int,
    val label: String,
    val intentAction: String,
    val requestCode: Int,
    val deliveryMode: NotificationActionDeliveryMode = NotificationActionDeliveryMode.BROADCAST,
)

internal data class MediaNotificationLayoutSpec(
    val actions: List<MediaNotificationActionSpec>,
    val compactActionIndices: List<Int>,
    val showCancelButton: Boolean,
    val cancelIntentAction: String,
    val deleteIntentAction: String,
    val visibility: Int,
    val category: String,
    val ongoing: Boolean,
)

internal data class ColdStartResumeIntentSpec(
    val flags: Int,
    val mediaIdExtraKey: String,
    val mediaIdExtraValue: String,
)

internal data class BalResumeFallbackNotificationSpec(
    val channelId: String,
    val smallIconRes: Int,
    val title: String,
    val prompt: String,
    val playActionLabel: String,
    val autoCancel: Boolean,
    val ongoing: Boolean,
    val onlyAlertOnce: Boolean,
    val visibility: Int,
    val category: String,
    val hasContentIntent: Boolean,
    val hasPlayAction: Boolean,
    val playActionIconRes: Int?,
)

internal data class MediaNotificationVisualKey(
    val title: String,
    val artist: String,
    val album: String,
    val coverUrl: String,
    val artworkIdentity: Int,
    val isPlaying: Boolean,
    val hasDuration: Boolean,
    val ongoing: Boolean = isPlaying,
)

internal data class MediaKeyPress(
    val action: Int,
    val keyCode: Int,
    val repeatCount: Int = 0,
)

internal interface WakeLockHandle {
    val isHeld: Boolean
    fun acquire(timeoutMs: Long)
    fun release()
}

internal interface WakeLockScheduler {
    fun schedule(delayMs: Long, task: Runnable)
    fun cancel(task: Runnable)
}

/**
 * Manages bounded-lease `PARTIAL_WAKE_LOCK` acquisition, periodic renewal during continuous
 * playback, and idempotent release on pause/stop/destroy so long screen-off sessions never
 * expire into CPU sleep and never leak battery when playback stops.
 */
internal class PlaybackWakeLockController(
    private val handle: WakeLockHandle,
    private val scheduler: WakeLockScheduler,
    private val nowElapsedMs: () -> Long,
    private val shouldKeepRenewing: () -> Boolean,
    private val leaseMs: Long = MediaPlaybackService.WAKE_LOCK_LEASE_MS,
    private val renewIntervalMs: Long = MediaPlaybackService.WAKE_LOCK_RENEW_INTERVAL_MS,
    private val isNativeAudioActive: () -> Boolean = { false },
    private val isBufferingOnly: () -> Boolean = { false },
    private val onLeaseExpired: () -> Unit = {},
) {
    init {
        require(leaseMs > 0L) { "leaseMs must be positive" }
        require(renewIntervalMs in 1L until leaseMs) { "renewIntervalMs must be in 1 until leaseMs" }
    }

    private var renewing: Boolean = false
    private var renewScheduled: Boolean = false
    private var lastAcquiredAtElapsedMs: Long = Long.MIN_VALUE
    private var lastHeartbeatAtElapsedMs: Long = Long.MIN_VALUE

    internal val renewRunnable: Runnable = Runnable { onRenewTick() }

    val isRenewalScheduled: Boolean
        get() = renewScheduled

    fun acquireForPlayback() {
        renewing = true
        val now = nowElapsedMs()
        lastHeartbeatAtElapsedMs = now
        val needsAcquire = PlaybackPowerLockPolicy.shouldAcquireOrRenewWakeLock(
            isHeld = handle.isHeld,
            lastAcquiredAtElapsedMs = lastAcquiredAtElapsedMs,
            nowElapsedMs = now,
            minRenewIntervalMs = renewIntervalMs,
        )
        if (needsAcquire) {
            acquireLease(now)
            rescheduleRenew()
        } else if (!renewScheduled) {
            val remainingMs = (renewIntervalMs - (now - lastAcquiredAtElapsedMs)).coerceAtLeast(1L)
            scheduleRenewAfter(remainingMs)
        }
    }

    fun acquireForTransition() {
        val now = nowElapsedMs()
        val needsAcquire = PlaybackPowerLockPolicy.shouldAcquireOrRenewWakeLock(
            isHeld = handle.isHeld,
            lastAcquiredAtElapsedMs = lastAcquiredAtElapsedMs,
            nowElapsedMs = now,
            minRenewIntervalMs = renewIntervalMs,
        )
        if (needsAcquire) {
            acquireLease(now)
        }
    }

    fun onPlaybackPaused() {
        renewing = false
        cancelRenew()
    }

    fun onRenewTick() {
        renewScheduled = false
        val now = nowElapsedMs()
        if (!renewing || !shouldKeepRenewing()) {
            renewing = false
            cancelRenew()
            return
        }
        val bufferingOnly = isBufferingOnly()
        val shouldContinue = PlaybackPowerLockPolicy.shouldContinueWakeLockRenewal(
            isPlaying = !bufferingOnly,
            isBuffering = bufferingOnly,
            nowElapsedMs = now,
            lastHeartbeatAtElapsedMs = lastHeartbeatAtElapsedMs,
            leaseMs = leaseMs,
            isNativeAudioActive = isNativeAudioActive,
        )
        if (!shouldContinue) {
            release()
            onLeaseExpired()
            return
        }
        acquireLease(now)
        rescheduleRenew()
    }

    fun release() {
        renewing = false
        cancelRenew()
        lastAcquiredAtElapsedMs = Long.MIN_VALUE
        lastHeartbeatAtElapsedMs = Long.MIN_VALUE
        try {
            if (handle.isHeld) {
                handle.release()
            }
        } catch (err: Exception) {
            // Ignore lock release failures on restricted OEM builds
            Log.w(MediaPlaybackService.TAG, "[WakeLock] Failed to release WakeLock (${err.javaClass.simpleName})")
        }
    }

    private fun acquireLease(now: Long) {
        try {
            handle.acquire(leaseMs)
            lastAcquiredAtElapsedMs = now
        } catch (err: Exception) {
            // Ignore lock acquisition failures on restricted OEM builds
            Log.w(MediaPlaybackService.TAG, "[WakeLock] Failed to acquire WakeLock lease (${err.javaClass.simpleName})")
        }
    }

    private fun rescheduleRenew() {
        scheduleRenewAfter(renewIntervalMs)
    }

    private fun scheduleRenewAfter(delayMs: Long) {
        scheduler.cancel(renewRunnable)
        renewScheduled = true
        scheduler.schedule(delayMs, renewRunnable)
    }

    private fun cancelRenew() {
        renewScheduled = false
        scheduler.cancel(renewRunnable)
    }
}

/**
 * Android 14+-compliant Foreground Media Service providing persistent MediaSession controls,
 * lockscreen artwork/scrubber, noisy-audio pause handling, and WakeLock/WifiLock with
 * transition grace periods so background playback and track switches never stall.
 *
 * Audio focus is deliberately delegated to Chromium WebView's internal AudioFocusDelegate:
 * WebView renders all `<audio>` playback and acquires `AUDIOFOCUS_GAIN` on its own listener.
 * Requesting a second native `AUDIOFOCUS_GAIN` inside this service creates a competing focus
 * client under the same UID, causing Android `MediaFocusControl` to immediately deliver
 * `AUDIOFOCUS_LOSS` back and forth between WebView and this service.
 */
open class MediaPlaybackService : MediaBrowserServiceCompat() {

    companion object {
        internal const val TAG = "FoliaMediaService"

        const val CHANNEL_ID = "folia_media_playback"
        const val NOTIFICATION_ID = 4101

        const val ACTION_UPDATE = "top.izuna.foliamajor.android.action.UPDATE"
        const val ACTION_CLEAR = "top.izuna.foliamajor.android.action.CLEAR"
        const val ACTION_CLOSE = "top.izuna.foliamajor.android.action.CLOSE"
        const val ACTION_PLAY = "top.izuna.foliamajor.android.action.PLAY"
        const val ACTION_PAUSE = "top.izuna.foliamajor.android.action.PAUSE"
        const val ACTION_TOGGLE = "top.izuna.foliamajor.android.action.TOGGLE"
        const val ACTION_NEXT = "top.izuna.foliamajor.android.action.NEXT"
        const val ACTION_PREVIOUS = "top.izuna.foliamajor.android.action.PREVIOUS"
        const val CUSTOM_ACTION_CLOSE = "top.izuna.foliamajor.android.custom_action.CLOSE"

        const val EXTRA_TITLE = "title"
        const val EXTRA_ARTIST = "artist"
        const val EXTRA_ALBUM = "album"
        const val EXTRA_COVER_URL = "coverUrl"
        const val EXTRA_IS_PLAYING = "isPlaying"
        const val EXTRA_IS_BUFFERING = "isBuffering"
        const val EXTRA_REQUIRES_NETWORK = "requiresNetwork"
        const val EXTRA_MEDIA_ID = "mediaId"
        const val EXTRA_DURATION_MS = "durationMs"
        const val EXTRA_POSITION_MS = "positionMs"
        const val EXTRA_CLOSE_ACK_GENERATION = "closeAckGeneration"
        const val EXTRA_STARTED_FOREGROUND = "startedForeground"
        const val EXTRA_COLD_START_RESUME_MEDIA_ID = "folia_cold_start_resume_media_id"
        const val EXTRA_COLD_START_RESUME_QUERY = "folia_cold_start_resume_query"
        const val EXTRA_QUEUE_PROVIDED = "queueProvided"
        const val EXTRA_QUEUE_JSON = "folia_queue_json"
        const val EXTRA_COLD_START_QUEUE_TOKEN = "coldStartQueueToken"
        const val EXTRA_ACTIVE_MEDIA_STREAM_COUNT = "activeMediaStreamCount"

        internal const val MAX_COLD_START_QUEUE_JSON_BYTES = 32 * 1024
        private const val MAX_COLD_START_QUEUE_COVER_URL_CHARS = 2048
        internal const val QUEUE_ARTWORK_PREFETCH_WINDOW_RADIUS = 3
        internal const val MAX_QUEUE_ARTWORK_PREFETCH_ITEMS = 6
        internal const val MAX_CONCURRENT_QUEUE_PREFETCH_CALLS = 2

        /**
         * Dynamic dual-deck quota window during track handoffs so overlapping A/B `<audio>`
         * AudioTracks never self-trigger EXTERNAL_MEDIA_CONFLICT.
         */
        const val DUAL_DECK_TRANSITION_QUOTA_GRACE_MS = 3_000L

        /**
         * Keep WakeLock/WifiLock held briefly after playback transitions to paused/loading so
         * background auto-advance, URL refresh, and buffering never lose CPU/Wi-Fi mid-switch.
         */
        const val LOCK_RELEASE_GRACE_MS = 15_000L

        /**
         * Longer grace window when playback is paused by a transient external interruption
         * (e.g. incoming phone/VoIP call or alarm) so the service stays alive ready to resume.
         */
        const val TRANSIENT_INTERRUPTION_LOCK_GRACE_MS = 120_000L

        /**
         * Detach from foreground status after pausing for a brief grace period (aligned with
         * `LOCK_RELEASE_GRACE_MS`) while keeping the media notification visible and dismissible.
         */
        const val PAUSED_FOREGROUND_DETACH_GRACE_MS = LOCK_RELEASE_GRACE_MS

        /** Default fast-forward / rewind step in milliseconds. */
        const val SEEK_STEP_MS = 10_000L

        /** Timeout waiting for MainActivity/FoliaAndroidPlugin to attach on cold-start media resume. */
        const val COLD_START_RESUME_TIMEOUT_MS = 10_000L

        /**
         * Bounded single lease duration for `PARTIAL_WAKE_LOCK`; renewed via throttled sliding
         * leases while playback heartbeats continue so long screen-off sessions never stall in Doze
         * and frozen renderers auto-expire within one lease window.
         */
        const val WAKE_LOCK_LEASE_MS = PlaybackPowerLockPolicy.DEFAULT_WAKE_LOCK_LEASE_MS

        /**
         * Minimum renewal throttle interval for `PARTIAL_WAKE_LOCK` during active playback.
         */
        const val WAKE_LOCK_RENEW_INTERVAL_MS = PlaybackPowerLockPolicy.DEFAULT_WAKE_LOCK_MIN_RENEW_INTERVAL_MS

        /**
         * Maximum continuous duration to hold `PARTIAL_WAKE_LOCK` and `WifiLock` while stalled
         * in pure buffering (`isBuffering && !isPlaying`) before releasing locks to protect battery.
         */
        const val BUFFERING_LOCK_BUDGET_MS = PlaybackPowerLockPolicy.DEFAULT_BUFFERING_LOCK_BUDGET_MS

        /**
         * Keep the foreground notification marked ongoing briefly across next/previous track
         * handoffs so Android / OneUI never demotes the media service before the next track starts.
         */
        const val TRANSITION_ONGOING_GRACE_MS = 6_000L

        const val SUPPORTED_PLAYBACK_ACTIONS: Long =
            PlaybackStateCompat.ACTION_PLAY or
                PlaybackStateCompat.ACTION_PAUSE or
                PlaybackStateCompat.ACTION_PLAY_PAUSE or
                PlaybackStateCompat.ACTION_SKIP_TO_NEXT or
                PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS or
                PlaybackStateCompat.ACTION_FAST_FORWARD or
                PlaybackStateCompat.ACTION_REWIND or
                PlaybackStateCompat.ACTION_SEEK_TO or
                PlaybackStateCompat.ACTION_PLAY_FROM_MEDIA_ID or
                PlaybackStateCompat.ACTION_PLAY_FROM_SEARCH or
                PlaybackStateCompat.ACTION_SKIP_TO_QUEUE_ITEM or
                PlaybackStateCompat.ACTION_STOP

        /**
         * All playback runs inside Chromium WebView `<audio>`, whose AudioFocusDelegate already owns
         * Android audio focus. Keeping this false prevents same-UID audio-focus self-eviction.
         */
        const val MANAGES_NATIVE_AUDIO_FOCUS = false

        @Volatile
        var actionListener: ((action: String, positionMs: Long?, mediaId: String?) -> Unit)? = null

        @Volatile
        internal var searchActionListener: ((request: VoiceSearchRequest) -> Unit)? = null

        @Volatile
        var audioInterruptionListener: ((event: AudioInterruptionEvent) -> Unit)? = null

        @Volatile
        internal var activeInstance: MediaPlaybackService? = null

        internal fun currentAudioInterruptionEvent(): AudioInterruptionEvent =
            activeInstance?.currentAudioInterruptionEventInternal() ?: AudioInterruptionEvent()

        @Volatile
        internal var pendingForegroundStart: Boolean = false

        @Volatile
        internal var pendingServiceStart: Boolean = false

        @Volatile
        internal var pendingResumeCommand: PendingResumeCommand? = null

        @Volatile
        internal var frontendBridgeReady: Boolean = false

        private val closeGeneration = AtomicLong(0L)
        private val audioInterruptionGeneration = AtomicLong(0L)
        private val coldStartQueueTokenSeq = AtomicLong(0L)
        private val pendingColdStartQueue = AtomicReference<PendingColdStartQueueHandoff?>(null)

        internal fun clearPendingColdStartQueue(expectedToken: Long? = null) {
            if (expectedToken == null) {
                pendingColdStartQueue.set(null)
                return
            }
            val current = pendingColdStartQueue.get()
            if (current != null && current.token == expectedToken) {
                pendingColdStartQueue.compareAndSet(current, null)
            }
        }

        internal fun consumePendingColdStartQueue(token: Long): PendingColdStartQueueHandoff? {
            if (token <= 0L) return null
            while (true) {
                val current = pendingColdStartQueue.get() ?: return null
                if (current.token != token) return null
                if (pendingColdStartQueue.compareAndSet(current, null)) {
                    return current
                }
            }
        }

        internal fun nextAudioInterruptionGeneration(): Long = audioInterruptionGeneration.incrementAndGet()

        @Volatile
        internal var dismissedByUser: Boolean = false

        internal fun currentCloseGeneration(): Long = closeGeneration.get()

        internal fun resetCloseDismissal() {
            dismissedByUser = false
        }

        internal fun onFrontendBridgeReady() {
            frontendBridgeReady = true
            val running = activeInstance
            if (running != null && running.isAliveForUpdates()) {
                running.balResumeFallbackActive = false
                running.cancelColdStartResumeTimeout()
            }
        }

        internal fun onFrontendBridgeDetached() {
            frontendBridgeReady = false
        }

        internal fun consumePendingResumeCommand(): PendingResumeCommand? {
            val pending = pendingResumeCommand ?: return null
            pendingResumeCommand = null
            val running = activeInstance
            if (running != null && running.isAliveForUpdates()) {
                running.balResumeFallbackActive = false
                running.cancelColdStartResumeTimeout()
            }
            return pending
        }

        internal fun flushPendingResumeCommandIfNeeded(): Boolean {
            if (!frontendBridgeReady) return false
            val listener = actionListener
            val searchListener = searchActionListener
            if (listener == null && searchListener == null) return false
            val pending = consumePendingResumeCommand() ?: return false
            if (pending.action == "playFromSearch" && !pending.query.isNullOrBlank()) {
                val request = VoiceSearchRequest(
                    query = pending.query,
                    mediaFocus = pending.mediaFocus,
                    title = pending.searchTitle,
                    artist = pending.searchArtist,
                    album = pending.searchAlbum,
                )
                if (searchListener != null) {
                    searchListener.invoke(request)
                } else {
                    listener?.invoke("playFromSearch", null, request.query)
                }
                return true
            }
            listener?.invoke(pending.action, null, pending.mediaId)
            return true
        }

        internal fun serializeBoundedQueueForIntent(
            queue: List<RecentPlaybackTrack>,
            maxBytes: Int = MAX_COLD_START_QUEUE_JSON_BYTES,
        ): String {
            if (queue.isEmpty() || maxBytes <= 2) return ""
            val bounded = queue.take(RecentPlaybackStore.MAX_QUEUE_ITEMS)
            val arr = JSONArray()
            var runningBytes = 2 // "[]"
            for (item in bounded) {
                val cleanTitle = item.title.trim()
                if (cleanTitle.isEmpty()) continue
                val rawCover = item.coverUrl.trim()
                val safeCover = when {
                    rawCover.isEmpty() -> ""
                    rawCover.startsWith("data:", ignoreCase = true) -> ""
                    rawCover.length > MAX_COLD_START_QUEUE_COVER_URL_CHARS -> ""
                    else -> rawCover
                }
                val obj = JSONObject().apply {
                    put("mediaId", item.mediaId.trim())
                    put("title", cleanTitle)
                    put("artist", item.artist.trim())
                    put("album", item.album.trim())
                    if (safeCover.isNotEmpty()) put("coverUrl", safeCover)
                    if (item.durationMs > 0L) put("durationMs", item.durationMs)
                    if (item.positionMs > 0L) put("positionMs", item.positionMs)
                    put("requiresNetwork", item.requiresNetwork)
                }
                val itemBytes = obj.toString().toByteArray(StandardCharsets.UTF_8).size + (if (arr.length() > 0) 1 else 0)
                if (runningBytes + itemBytes > maxBytes) {
                    break
                }
                arr.put(obj)
                runningBytes += itemBytes
            }
            return if (arr.length() == 0) "" else arr.toString()
        }

        internal fun deserializeBoundedQueueFromIntent(rawJson: String?): List<RecentPlaybackTrack> {
            val clean = rawJson?.trim().orEmpty()
            if (clean.isEmpty()) return emptyList()
            return try {
                val arr = JSONArray(clean)
                buildList {
                    for (i in 0 until minOf(arr.length(), RecentPlaybackStore.MAX_QUEUE_ITEMS)) {
                        val obj = arr.optJSONObject(i) ?: continue
                        val title = obj.optString("title", "").trim()
                        if (title.isEmpty()) continue
                        val artist = obj.optString("artist", "").trim()
                        val album = obj.optString("album", "").trim()
                        val mediaId = obj.optString("mediaId", "").trim().ifEmpty {
                            RecentPlaybackStore.buildFallbackMediaId(title, artist, album)
                        }
                        val rawCover = obj.optString("coverUrl", "").trim()
                        val safeCover = if (rawCover.startsWith("data:", ignoreCase = true) || rawCover.length > MAX_COLD_START_QUEUE_COVER_URL_CHARS) {
                            ""
                        } else {
                            rawCover
                        }
                        add(
                            RecentPlaybackTrack(
                                mediaId = mediaId,
                                title = title,
                                artist = artist,
                                album = album,
                                coverUrl = safeCover,
                                durationMs = obj.optLong("durationMs", 0L).coerceAtLeast(0L),
                                positionMs = obj.optLong("positionMs", 0L).coerceAtLeast(0L),
                                requiresNetwork = obj.optBoolean("requiresNetwork", true),
                            ),
                        )
                    }
                }
            } catch (_: Exception) {
                emptyList()
            }
        }

        internal fun shouldSuppressStateUpdate(
            dismissed: Boolean,
            activeCloseGeneration: Long,
            state: MediaPlaybackStateSnapshot,
        ): Boolean {
            if (!dismissed) return false
            if (!state.isPlaying && !state.isBuffering) return true
            return state.closeAckGeneration < activeCloseGeneration
        }

        private val ALLOWED_ARTWORK_HOSTS = listOf(
            ".music.126.net",
            ".126.net",
            ".163.com",
            ".bcbits.com",
            ".sndcdn.com",
        )

        private const val ARTWORK_USER_AGENT =
            "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

        const val MAX_ARTWORK_BYTES = 2 * 1024 * 1024
        const val MAX_INLINE_ARTWORK_BYTES = 144 * 1024
        const val MAX_INLINE_ARTWORK_BASE64_CHARS = 192 * 1024
        private const val ARTWORK_STREAM_BUFFER_BYTES = 8 * 1024

        internal fun isInlineArtworkDataUrl(url: String?): Boolean =
            !url.isNullOrBlank() && url.startsWith("data:image/", ignoreCase = true)

        internal fun decodeInlineArtworkDataUrl(url: String?): ByteArray? {
            if (url.isNullOrBlank() || !url.startsWith("data:image/", ignoreCase = true)) return null
            val commaIdx = url.indexOf(',')
            if (commaIdx <= 0) return null
            val header = url.substring(0, commaIdx).lowercase(Locale.US)
            val supportedMime = header == "data:image/jpeg;base64" ||
                header == "data:image/jpg;base64" ||
                header == "data:image/png;base64" ||
                header == "data:image/webp;base64"
            if (!supportedMime) return null
            val payload = url.substring(commaIdx + 1).trim()
            if (payload.isEmpty() || payload.length > MAX_INLINE_ARTWORK_BASE64_CHARS) return null
            return try {
                val decoded = Base64Compat.decode(payload)
                if (decoded.isEmpty() || decoded.size > MAX_INLINE_ARTWORK_BYTES) null else decoded
            } catch (err: Exception) {
                Log.w(TAG, "[Artwork] Failed to Base64-decode inline artwork data URL (${err.javaClass.simpleName})")
                null
            }
        }

        internal fun readBoundedBytes(
            input: InputStream,
            maxBytes: Int = MAX_ARTWORK_BYTES,
            shouldAbort: () -> Boolean = { false },
        ): ByteArray? {
            if (maxBytes < 0 || shouldAbort()) return null
            val buffer = ByteArray(ARTWORK_STREAM_BUFFER_BYTES)
            val output = ByteArrayOutputStream()
            var total = 0
            while (true) {
                if (shouldAbort()) return null
                val read = input.read(buffer)
                if (read == -1) break
                if (shouldAbort()) return null
                total += read
                if (total > maxBytes) return null
                output.write(buffer, 0, read)
            }
            return output.toByteArray()
        }

        fun isAllowedArtworkUrl(url: String?): Boolean {
            if (url.isNullOrBlank()) return false
            return try {
                val uri = URI(url)
                if (!uri.scheme.equals("https", ignoreCase = true)) return false
                val host = uri.host?.lowercase() ?: return false
                ALLOWED_ARTWORK_HOSTS.any { host.endsWith(it) }
            } catch (_: Exception) {
                false
            }
        }

        private fun resolveArtworkReferer(url: String): String? = try {
            val host = URI(url).host?.lowercase().orEmpty()
            when {
                host.endsWith(".bcbits.com") -> "https://bandcamp.com/"
                host.endsWith(".sndcdn.com") -> "https://soundcloud.com/"
                else -> null
            }
        } catch (_: Exception) {
            null
        }

        fun resolveControlActionFromIntentAction(intentAction: String?): String? = when (intentAction) {
            ACTION_PLAY -> "play"
            ACTION_PAUSE -> "pause"
            ACTION_TOGGLE -> "toggle"
            ACTION_NEXT -> "next"
            ACTION_PREVIOUS -> "previous"
            ACTION_CLOSE -> "close"
            else -> null
        }

        fun resolveCustomAction(customAction: String?): String? = when (customAction) {
            CUSTOM_ACTION_CLOSE -> "close"
            else -> null
        }

        fun resolveMediaButtonAction(keyCode: Int, currentlyPlaying: Boolean): String? = when (keyCode) {
            KeyEvent.KEYCODE_MEDIA_PLAY -> "play"
            KeyEvent.KEYCODE_MEDIA_PAUSE -> "pause"
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE,
            KeyEvent.KEYCODE_HEADSETHOOK -> if (currentlyPlaying) "pause" else "play"
            KeyEvent.KEYCODE_MEDIA_NEXT -> "next"
            KeyEvent.KEYCODE_MEDIA_PREVIOUS -> "previous"
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> "fastForward"
            KeyEvent.KEYCODE_MEDIA_REWIND -> "rewind"
            KeyEvent.KEYCODE_MEDIA_STOP -> "stop"
            else -> null
        }

        fun clampSeekPosition(positionMs: Long, durationMs: Long): Long {
            val nonNegative = positionMs.coerceAtLeast(0L)
            return if (durationMs > 0L) nonNegative.coerceAtMost(durationMs) else nonNegative
        }

        internal fun estimateCurrentPositionMs(
            basePositionMs: Long,
            durationMs: Long,
            isPlaying: Boolean,
            lastUpdateElapsedMs: Long,
            nowElapsedMs: Long,
        ): Long {
            if (!isPlaying || lastUpdateElapsedMs <= 0L || nowElapsedMs <= lastUpdateElapsedMs) {
                return clampSeekPosition(basePositionMs, durationMs)
            }
            val elapsed = nowElapsedMs - lastUpdateElapsedMs
            return clampSeekPosition(basePositionMs + elapsed, durationMs)
        }

        internal fun shouldRepostNotification(
            isForeground: Boolean,
            previousKey: MediaNotificationVisualKey?,
            nextKey: MediaNotificationVisualKey,
            force: Boolean = false,
        ): Boolean = force || !isForeground || previousKey != nextKey

        fun resolveEffectiveOngoing(
            isPlaying: Boolean,
            nowElapsedMs: Long,
            transitionGraceUntilMs: Long,
            isBuffering: Boolean = false,
        ): Boolean = isPlaying || isBuffering || nowElapsedMs < transitionGraceUntilMs

        internal fun isForegroundPromotionMandatory(
            isPlaying: Boolean,
            pendingForegroundStart: Boolean,
            force: Boolean,
            isBuffering: Boolean = false,
        ): Boolean = pendingForegroundStart || isPlaying || isBuffering

        internal fun resolveNotificationActionDeliveryMode(
            intentAction: String,
            isForeground: Boolean,
            sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
        ): NotificationActionDeliveryMode {
            val useServiceChannel = when (intentAction) {
                ACTION_PLAY, ACTION_TOGGLE -> true
                ACTION_NEXT, ACTION_PREVIOUS -> !isForeground
                else -> false
            }
            if (!useServiceChannel) {
                return NotificationActionDeliveryMode.BROADCAST
            }
            return if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) {
                NotificationActionDeliveryMode.FOREGROUND_SERVICE
            } else {
                NotificationActionDeliveryMode.SERVICE
            }
        }

        internal fun resolveNotificationSmallIcon(isPlaying: Boolean): Int =
            if (isPlaying) android.R.drawable.ic_media_play else android.R.drawable.ic_media_pause

        /**
         * Applies a media state update directly to the running in-process service when alive
         * (avoiding Android 12+ BackgroundServiceStartNotAllowedException on background pause/track
         * transitions), and falls back to starting the service when it is not yet running.
         */
        fun dispatchStateUpdate(
            context: Context,
            state: MediaPlaybackStateSnapshot,
            sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
            foregroundServiceStarter: (Context, Intent) -> Unit = { ctx, intent ->
                ContextCompat.startForegroundService(ctx, intent)
            },
            intentFactory: (Context) -> Intent = { ctx ->
                Intent(ctx, MediaPlaybackService::class.java)
            },
        ): Boolean {
            if (shouldSuppressStateUpdate(dismissedByUser, closeGeneration.get(), state)) {
                return false
            }
            if (dismissedByUser) {
                dismissedByUser = false
            }
            val running = activeInstance
            if (running != null && running.isAliveForUpdates()) {
                clearPendingColdStartQueue()
                running.postStateUpdate(state)
                return true
            }
            val intentCoverUrl = if (state.coverUrl.length <= MAX_INLINE_ARTWORK_BASE64_CHARS + 64) {
                state.coverUrl
            } else {
                ""
            }
            val queueToken = if (state.queue.isNotEmpty()) {
                val token = coldStartQueueTokenSeq.incrementAndGet()
                pendingColdStartQueue.set(
                    PendingColdStartQueueHandoff(
                        token = token,
                        queue = state.queue.take(RecentPlaybackStore.MAX_QUEUE_ITEMS),
                        queueProvided = state.queueProvided,
                    ),
                )
                token
            } else {
                clearPendingColdStartQueue()
                0L
            }
            val serializedQueueJson = if (state.queue.isNotEmpty()) {
                serializeBoundedQueueForIntent(state.queue)
            } else {
                ""
            }
            val intent = intentFactory(context).apply {
                action = ACTION_UPDATE
                putExtra(EXTRA_TITLE, state.title)
                putExtra(EXTRA_ARTIST, state.artist)
                putExtra(EXTRA_ALBUM, state.album)
                putExtra(EXTRA_COVER_URL, intentCoverUrl)
                putExtra(EXTRA_IS_PLAYING, state.isPlaying)
                putExtra(EXTRA_IS_BUFFERING, state.isBuffering)
                putExtra(EXTRA_REQUIRES_NETWORK, state.requiresNetwork)
                putExtra(EXTRA_MEDIA_ID, state.mediaId)
                putExtra(EXTRA_DURATION_MS, state.durationMs)
                putExtra(EXTRA_POSITION_MS, state.positionMs)
                putExtra(EXTRA_CLOSE_ACK_GENERATION, state.closeAckGeneration)
                putExtra(EXTRA_QUEUE_PROVIDED, state.queueProvided)
                putExtra(EXTRA_ACTIVE_MEDIA_STREAM_COUNT, state.activeMediaStreamCount)
                if (queueToken > 0L) {
                    putExtra(EXTRA_COLD_START_QUEUE_TOKEN, queueToken)
                }
                if (serializedQueueJson.isNotEmpty()) {
                    putExtra(EXTRA_QUEUE_JSON, serializedQueueJson)
                }
            }
            return try {
                if ((state.isPlaying || state.isBuffering) && isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) {
                    intent.putExtra(EXTRA_STARTED_FOREGROUND, true)
                    pendingForegroundStart = true
                    foregroundServiceStarter(context, intent)
                } else {
                    pendingServiceStart = true
                    context.startService(intent)
                }
                true
            } catch (err: IllegalStateException) {
                if (queueToken > 0L) {
                    clearPendingColdStartQueue(queueToken)
                }
                pendingForegroundStart = false
                pendingServiceStart = false
                Log.w(TAG, "Deferred starting MediaPlaybackService from restricted background state", err)
                false
            }
        }

        fun dispatchClear(context: Context?) {
            clearPendingColdStartQueue()
            val running = activeInstance
            if (running != null && running.isAliveForUpdates()) {
                running.postClear()
                return
            }
            if (context == null || (!pendingForegroundStart && !pendingServiceStart)) {
                return
            }
            val intent = Intent(context, MediaPlaybackService::class.java).apply {
                action = ACTION_CLEAR
            }
            try {
                context.startService(intent)
            } catch (err: Exception) {
                Log.w(TAG, "[MediaPlaybackService] Failed to dispatch ACTION_CLEAR to service (${err.javaClass.simpleName})")
                pendingServiceStart = false
            }
        }

        /**
         * Read-only snapshot indicating whether an in-process playback session is currently playing
         * or buffering (or starting into foreground for active playback).
         */
        fun isCurrentPlaybackActive(): Boolean {
            val running = activeInstance
            if (running != null && running.isAliveForUpdates()) {
                return !dismissedByUser && running.isPlaybackActive
            }
            return !dismissedByUser && pendingForegroundStart
        }

        /**
         * Called from MainActivity.onStop before the Activity finishes leaving foreground so any
         * active playback session is guaranteed to hold foreground priority before backgrounding.
         */
        fun ensureForegroundForBackground() {
            val running = activeInstance ?: return
            if (!running.isAliveForUpdates()) return
            val promote = Runnable {
                if (running.isAliveForUpdates() && !dismissedByUser && running.isPlaybackActive && !running.isForeground) {
                    running.publishNotification(force = true)
                }
            }
            if (running.isOnMainThread()) {
                promote.run()
            } else {
                running.postToMain(promote)
            }
        }

        /**
         * Called from MainActivity when POST_NOTIFICATIONS is granted via runtime dialog or
         * re-enabled in system settings so an active playback session immediately reposts its
         * media notification, bypassing visual-key deduplication.
         */
        fun repostNotificationAfterPermissionGrant() {
            val running = activeInstance ?: return
            if (!running.isAliveForUpdates()) return
            val repost = Runnable {
                if (running.isAliveForUpdates() && !dismissedByUser && (running.isForeground || running.isPlaybackActive)) {
                    running.publishNotification(force = true)
                }
            }
            if (running.isOnMainThread()) {
                repost.run()
            } else {
                running.postToMain(repost)
            }
        }
    }

    private lateinit var mediaSession: MediaSessionCompat
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    private var currentTitle: String = "Folia"
    private var currentArtist: String = ""
    private var currentAlbum: String = ""
    internal var currentMediaId: String = ""
    @Volatile
    internal var currentCoverUrl: String = ""
    @Volatile
    internal var currentArtwork: Bitmap? = null
    @Volatile
    internal var isPlaying: Boolean = false
    @Volatile
    internal var isBuffering: Boolean = false
    @Volatile
    internal var currentRequiresNetwork: Boolean = true
    internal val isPlaybackActive: Boolean
        get() = isPlaying || isBuffering
    internal var durationMs: Long = 0L
    internal var positionMs: Long = 0L
    internal var positionUpdatedAtElapsedMs: Long = 0L
    @Volatile
    internal var isForeground: Boolean = false
    @Volatile
    internal var isStopping: Boolean = false
    @Volatile
    internal var isDestroyed: Boolean = false
    private val stopFinalized = AtomicBoolean(false)
    private val artworkScopeTag = Any()
    @Volatile
    internal var transitionGraceUntilMs: Long = 0L
    @Volatile
    internal var bufferingLockStartedAtElapsedMs: Long = Long.MIN_VALUE
    @Volatile
    internal var bufferingLockTimedOut: Boolean = false
    private var noisyReceiverRegistered: Boolean = false
    private var controlReceiverRegistered: Boolean = false
    private var lastPublishedVisualKey: MediaNotificationVisualKey? = null
    private var lastMetadataSignature: String? = null
    private var lastQueueSignature: String? = null
    @Volatile
    internal var balResumeFallbackActive: Boolean = false
    internal var currentQueueItems: List<RecentPlaybackTrack> = emptyList()
    internal val queueItemIdToMediaId = LinkedHashMap<Long, String>()
    private val authorizedBrowserPackages = LinkedHashSet<String>()
    private val publishedMetadataArtworkUri = AtomicReference<Uri?>(null)
    private val publishedQueueArtworkUris = LinkedHashSet<Uri>()
    private val inFlightQueuePrefetchCalls = ConcurrentHashMap<String, Call>()
    private val activeQueuePrefetchCount = AtomicInteger(0)

    private val mainHandler = Handler(Looper.getMainLooper())
    private val mainScheduler: WakeLockScheduler = object : WakeLockScheduler {
        override fun schedule(delayMs: Long, task: Runnable) {
            postDelayedOnMain(task, delayMs)
        }

        override fun cancel(task: Runnable) {
            removeMainCallback(task)
        }
    }
    internal val mediaButtonClickStateMachine: MediaButtonClickStateMachine by lazy {
        MediaButtonClickStateMachine(
            scheduler = mainScheduler,
            nowElapsedMs = { currentElapsedRealtimeMs() },
            doubleTapTimeoutMsProvider = { mediaButtonDoubleTapTimeoutMs() },
            onAction = { action -> handleControlAction(action) },
        )
    }
    private val mediaArtworkCacheLazy = lazy<MediaArtworkCache?> {
        try {
            val cacheDir = applicationContext?.cacheDir ?: return@lazy null
            MediaArtworkCache(cacheDir)
        } catch (_: Exception) {
            null
        }
    }
    private val recentPlaybackStoreLazy = lazy<RecentPlaybackStore?> {
        try {
            val appCtx = applicationContext ?: return@lazy null
            RecentPlaybackStore(
                storage = SharedPrefsRecentPlaybackStorage(appCtx),
                inlineCoverPersister = { dataUrl -> mediaArtworkCache()?.storeInlineDataUrl(dataUrl) },
            )
        } catch (_: Exception) {
            null
        }
    }
    private val platformWakeLockHandle = object : WakeLockHandle {
        override val isHeld: Boolean
            get() = wakeLock?.isHeld == true

        override fun acquire(timeoutMs: Long) {
            wakeLock?.acquire(timeoutMs)
        }

        override fun release() {
            wakeLock?.release()
        }
    }
    internal val wakeLockController by lazy {
        PlaybackWakeLockController(
            handle = wakeLockHandle(),
            scheduler = mainScheduler,
            nowElapsedMs = { currentElapsedRealtimeMs() },
            shouldKeepRenewing = { isAliveForUpdates() && isPlaybackActive && !isBufferingLockBudgetExceededNow() },
            isNativeAudioActive = { isNativeMediaAudioActive() },
            isBufferingOnly = { !isPlaying && isBuffering },
            onLeaseExpired = { releaseLocks() },
        )
    }
    private val platformWifiLockHandle = object : WifiLockHandle {
        override val isHeld: Boolean
            get() = wifiLock?.isHeld == true

        override fun acquire() {
            wifiLock?.acquire()
        }

        override fun release() {
            wifiLock?.release()
        }
    }
    private val activeArtworkCall = AtomicReference<Call?>(null)
    private val activeInlineArtworkTask = AtomicReference<Future<*>?>(null)
    private val inlineArtworkExecutorLazy = lazy<ExecutorService> {
        val threadSeq = AtomicInteger(0)
        ThreadPoolExecutor(
            1,
            1,
            30L,
            TimeUnit.SECONDS,
            LinkedBlockingQueue(8),
            ThreadFactory { runnable ->
                Thread(runnable, "folia-media-artwork-${threadSeq.incrementAndGet()}").apply {
                    isDaemon = true
                }
            },
        ).apply {
            allowCoreThreadTimeOut(true)
        }
    }
    private val browseExecutorLazy = lazy<ExecutorService> {
        val threadSeq = AtomicInteger(0)
        ThreadPoolExecutor(
            1,
            1,
            30L,
            TimeUnit.SECONDS,
            LinkedBlockingQueue(8),
            ThreadFactory { runnable ->
                Thread(runnable, "folia-media-browse-${threadSeq.incrementAndGet()}").apply {
                    isDaemon = true
                }
            },
        ).apply {
            allowCoreThreadTimeOut(true)
        }
    }
    private val artworkClientLazy = lazy {
        FoliaHttpClients.artworkClient(applicationContext)
    }

    internal open fun artworkCallFactory(): Call.Factory = artworkClientLazy.value

    internal var artworkNetworkPolicyProvider: (() -> ArtworkNetworkPolicy)? = null

    internal open fun readArtworkConnectivitySnapshot(): ArtworkConnectivitySnapshot? {
        val cm = applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return null
        val activeNetwork = cm.activeNetwork
        val caps = activeNetwork?.let { cm.getNetworkCapabilities(it) }
        val online = caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
        val isMetered = caps != null && !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
        val restrictBackgroundStatus = if (isAtLeastSdk(Build.VERSION_CODES.N, sdkIntProvider)) {
            cm.restrictBackgroundStatus
        } else {
            null
        }
        return ArtworkConnectivitySnapshot(
            hasInternetCapability = online,
            restrictBackgroundStatus = restrictBackgroundStatus,
            isMetered = isMetered,
        )
    }

    internal fun resolveArtworkNetworkPolicy(): ArtworkNetworkPolicy {
        artworkNetworkPolicyProvider?.let { return it.invoke() }
        return try {
            val snapshot = readArtworkConnectivitySnapshot()
                ?: return ArtworkNetworkPolicy()
            val dataSaverRestricted = if (isAtLeastSdk(Build.VERSION_CODES.N, sdkIntProvider)) {
                snapshot.restrictBackgroundStatus?.let {
                    NetworkTransitionTracker.isDataSaverRestricted(it)
                } ?: false
            } else {
                false
            }
            ArtworkNetworkPolicy(
                online = snapshot.hasInternetCapability,
                dataSaverRestricted = dataSaverRestricted,
                metered = snapshot.isMetered,
            )
        } catch (_: Exception) {
            ArtworkNetworkPolicy()
        }
    }

    internal open fun submitInlineArtworkDecodeTask(task: Runnable): Future<*>? =
        inlineArtworkExecutorLazy.value.submit(task)

    internal open fun submitBrowseLoadTask(task: Runnable): Future<*>? =
        browseExecutorLazy.value.submit(task)

    internal open fun decodeSampledArtwork(bytes: ByteArray): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        var sampleSize = 1
        val maxDim = maxOf(bounds.outWidth, bounds.outHeight)
        while (maxDim / sampleSize > 512) {
            sampleSize *= 2
        }
        val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts)
    }

    internal fun cancelActiveArtworkCall() {
        activeArtworkCall.getAndSet(null)?.cancel()
        activeInlineArtworkTask.getAndSet(null)?.cancel(true)
    }

    internal fun isAliveForUpdates(): Boolean = !isDestroyed && !isStopping

    private fun markStoppingAndDetach() {
        isStopping = true
        if (activeInstance === this) {
            activeInstance = null
        }
        pendingServiceStart = false
    }

    private fun finishStop(satisfyPendingForeground: Boolean) {
        if (!stopFinalized.compareAndSet(false, true)) {
            if (satisfyPendingForeground && pendingForegroundStart && !isDestroyed) {
                satisfyPendingForegroundStartIfNeeded()
                stopForegroundAndRelease()
                performStopSelf()
            } else if (!satisfyPendingForeground || isDestroyed) {
                pendingForegroundStart = false
            }
            return
        }
        if (satisfyPendingForeground) {
            satisfyPendingForegroundStartIfNeeded()
        } else {
            pendingForegroundStart = false
        }
        stopForegroundAndRelease()
        performStopSelf()
    }

    internal fun initiateStop(satisfyPendingForeground: Boolean = true) {
        markStoppingAndDetach()
        cancelActiveArtworkCall()
        finishStop(satisfyPendingForeground)
    }

    private fun cancelInFlightArtworkRequests() {
        cancelActiveArtworkCall()
        FoliaHttpClients.cancelByTag(artworkScopeTag)
        if (artworkClientLazy.isInitialized()) {
            val dispatcher = artworkClientLazy.value.dispatcher
            if (dispatcher !== FoliaHttpClients.dispatcher) {
                FoliaHttpClients.cancelByTag(artworkScopeTag, dispatcher)
            }
        }
        onCancelArtworkRequests(artworkScopeTag)
    }

    internal open fun onCancelArtworkRequests(scopeTag: Any) {
        // Test seam for cancelling requests on an injected OkHttpClient dispatcher.
    }

    internal val deferredLockReleaseRunnable = Runnable {
        if (!isPlaybackActive) {
            releaseLocks()
        }
    }

    internal val deferredBufferingTimeoutRunnable = Runnable {
        if (!isAliveForUpdates()) return@Runnable
        if (!isPlaying && isBuffering) {
            bufferingLockTimedOut = true
            releaseLocks()
        }
    }

    internal val deferredTransitionGraceExpiryRunnable = Runnable {
        if (!isAliveForUpdates()) return@Runnable
        if (!isPlaybackActive) {
            transitionGraceUntilMs = 0L
            publishNotification()
        }
    }

    internal val deferredForegroundDetachRunnable = Runnable {
        if (!isAliveForUpdates()) return@Runnable
        if (!isPlaybackActive && isForeground) {
            transitionGraceUntilMs = 0L
            publishNotification()
            performDetachForeground()
            isForeground = false
            try {
                val detachedKey = currentVisualKey()
                performNotify(performBuildNotification())
                lastPublishedVisualKey = detachedKey
            } catch (err: Exception) {
                Log.w(TAG, "Failed to refresh detached notification intents (${err.javaClass.simpleName})")
            }
        }
    }

    internal val deferredColdStartResumeTimeoutRunnable = Runnable {
        val pending = pendingResumeCommand
        if (pending != null && (!frontendBridgeReady || actionListener == null)) {
            if (isAliveForUpdates()) {
                enterBalResumeFallback(pending)
            }
        }
    }

    internal fun cancelColdStartResumeTimeout() {
        removeMainCallback(deferredColdStartResumeTimeoutRunnable)
    }

    private fun schedulePausedForegroundDetach() {
        removeMainCallback(deferredForegroundDetachRunnable)
        if (!isForeground || isPlaybackActive) return
        val remainingTransitionMs = (transitionGraceUntilMs - currentElapsedRealtimeMs()).coerceAtLeast(0L)
        val graceMs = resolveCurrentLockReleaseGraceMs()
        val detachDelayMs = maxOf(graceMs, remainingTransitionMs)
        postDelayedOnMain(deferredForegroundDetachRunnable, detachDelayMs)
    }

    private fun cancelPausedForegroundDetach() {
        removeMainCallback(deferredForegroundDetachRunnable)
    }

    private fun scheduleTransitionGraceExpiry() {
        removeMainCallback(deferredTransitionGraceExpiryRunnable)
        postDelayedOnMain(deferredTransitionGraceExpiryRunnable, TRANSITION_ONGOING_GRACE_MS)
    }

    private fun cancelTransitionGraceExpiry() {
        removeMainCallback(deferredTransitionGraceExpiryRunnable)
    }

    internal var sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER

    internal var serviceGeneration: Long = nextAudioInterruptionGeneration()
        private set

    internal var audioInterruptionObserver: AudioInterruptionObserver? = null

    @Volatile
    internal var currentActiveMediaStreamCount: Int = AudioInterruptionPolicy.DEFAULT_APP_MEDIA_STREAM_QUOTA

    @Volatile
    private var dualDeckQuotaUntilElapsedMs: Long = 0L

    internal fun expectedAppMediaStreamCount(nowElapsedMs: Long = currentElapsedRealtimeMs()): Int {
        val reported = currentActiveMediaStreamCount.coerceIn(
            AudioInterruptionPolicy.DEFAULT_APP_MEDIA_STREAM_QUOTA,
            AudioInterruptionPolicy.DUAL_DECK_APP_MEDIA_STREAM_QUOTA,
        )
        if (!isPlaybackActive) {
            return reported
        }
        val dynamicQuota = if (nowElapsedMs < dualDeckQuotaUntilElapsedMs || nowElapsedMs < transitionGraceUntilMs) {
            AudioInterruptionPolicy.DUAL_DECK_APP_MEDIA_STREAM_QUOTA
        } else {
            AudioInterruptionPolicy.DEFAULT_APP_MEDIA_STREAM_QUOTA
        }
        return maxOf(reported, dynamicQuota).coerceIn(
            AudioInterruptionPolicy.DEFAULT_APP_MEDIA_STREAM_QUOTA,
            AudioInterruptionPolicy.DUAL_DECK_APP_MEDIA_STREAM_QUOTA,
        )
    }

    internal open fun currentAudioInterruptionEventInternal(): AudioInterruptionEvent =
        audioInterruptionObserver?.currentEvent() ?: AudioInterruptionEvent()

    internal open fun isPausedByExternalInterruption(): Boolean =
        audioInterruptionObserver?.isExternalInterruptionActive() == true

    internal fun resolveCurrentLockReleaseGraceMs(): Long =
        AudioInterruptionPolicy.resolveLockReleaseGraceMs(
            pausedByExternalInterruption = isPausedByExternalInterruption(),
            defaultGraceMs = LOCK_RELEASE_GRACE_MS,
            transientInterruptionGraceMs = TRANSIENT_INTERRUPTION_LOCK_GRACE_MS,
        )

    private fun startBufferingLockTimer(nowMs: Long = currentElapsedRealtimeMs()) {
        bufferingLockStartedAtElapsedMs = nowMs
        bufferingLockTimedOut = false
        removeMainCallback(deferredBufferingTimeoutRunnable)
        postDelayedOnMain(deferredBufferingTimeoutRunnable, BUFFERING_LOCK_BUDGET_MS)
    }

    internal fun resetBufferingLockTimer() {
        bufferingLockStartedAtElapsedMs = Long.MIN_VALUE
        bufferingLockTimedOut = false
        removeMainCallback(deferredBufferingTimeoutRunnable)
    }

    internal fun isBufferingLockBudgetExceededNow(nowMs: Long = currentElapsedRealtimeMs()): Boolean =
        bufferingLockTimedOut || PlaybackPowerLockPolicy.isBufferingLockBudgetExceeded(
            isPlaying = isPlaying,
            isBuffering = isBuffering,
            bufferingStartedAtElapsedMs = bufferingLockStartedAtElapsedMs,
            nowElapsedMs = nowMs,
            maxBufferingLockMs = BUFFERING_LOCK_BUDGET_MS,
        )

    private fun onAudioInterruptionObserved(event: AudioInterruptionEvent) {
        if (!isAliveForUpdates()) return
        audioInterruptionListener?.invoke(event)
        audioInterruptionObserver?.syncLegacyModePolling()
        if (event.active && !isPlaybackActive) {
            PlaybackPowerLockPolicy.syncWifiLock(wifiLockHandle(), shouldHold = false)
        }
        // If playback is already paused when a transient interruption ends, collapse to normal grace.
        if (!event.active && !isPlaybackActive) {
            removeMainCallback(deferredLockReleaseRunnable)
            postDelayedOnMain(deferredLockReleaseRunnable, LOCK_RELEASE_GRACE_MS)
            schedulePausedForegroundDetach()
        }
    }

    internal fun handleBecomingNoisyBroadcast() {
        if (!isPlaybackActive) return
        val observer = audioInterruptionObserver
        if (observer != null) {
            observer.recordBecomingNoisy()
        } else {
            audioInterruptionListener?.invoke(
                AudioInterruptionEvent(
                    seq = AudioInterruptionSequence.nextSeq(),
                    active = false,
                    phase = AudioInterruptionPhase.NOISY,
                    kind = AudioInterruptionKind.BECOMING_NOISY,
                    timestampMs = System.currentTimeMillis(),
                    serviceGeneration = serviceGeneration,
                ),
            )
        }
        handleControlAction("pause")
    }

    private val noisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY && isPlaybackActive) {
                handleBecomingNoisyBroadcast()
            }
        }
    }

    private val controlActionReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val action = intent?.action ?: return
            if (action == ACTION_CLEAR) {
                initiateStop(satisfyPendingForeground = true)
                return
            }
            val mapped = resolveControlActionFromIntentAction(action) ?: return
            handleControlAction(mapped)
        }
    }

    override fun onCreate() {
        super.onCreate()
        activeInstance = this
        pendingServiceStart = false
        createNotificationChannel()
        initMediaSession()
        setSessionToken(mediaSession.sessionToken)
        recentPlaybackStore()?.load()?.queue?.takeIf { it.isNotEmpty() }?.let { persistedQueue ->
            syncMediaSessionQueue(persistedQueue)
        }
        initLocks()
        registerControlActionReceiver()
        serviceGeneration = nextAudioInterruptionGeneration()
        audioInterruptionObserver = AudioInterruptionObserver(
            context = this,
            mainHandler = mainHandler,
            sdkIntProvider = sdkIntProvider,
            serviceGeneration = serviceGeneration,
            isAppPlaybackActive = { isPlaybackActive },
            expectedAppMediaStreamCount = { expectedAppMediaStreamCount() },
            onEvent = ::onAudioInterruptionObserved,
        ).also { it.start() }
    }

    internal fun mediaButtonReceiverClass(): Class<MediaButtonReceiver> = MediaButtonReceiver::class.java

    internal fun createMediaButtonReceiverComponent(): ComponentName =
        ComponentName(this, mediaButtonReceiverClass())

    internal fun resolveMediaButtonPendingIntentFlags(): Int =
        PendingIntent.FLAG_UPDATE_CURRENT or
            if (isAtLeastSdk(Build.VERSION_CODES.S, sdkIntProvider)) {
                PendingIntent.FLAG_MUTABLE
            } else {
                0
            }

    internal fun createMediaButtonPendingIntent(
        mbrComponent: ComponentName = createMediaButtonReceiverComponent(),
    ): PendingIntent {
        val mediaButtonIntent = Intent(Intent.ACTION_MEDIA_BUTTON).apply {
            component = mbrComponent
        }
        val flags = resolveMediaButtonPendingIntentFlags()
        return PendingIntent.getBroadcast(this, 0, mediaButtonIntent, flags)
    }

    private fun initMediaSession() {
        val launchIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val sessionActivityIntent = PendingIntent.getActivity(
            this,
            0,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val mbrComponent = createMediaButtonReceiverComponent()
        val mediaButtonPendingIntent = createMediaButtonPendingIntent(mbrComponent)
        mediaSession = MediaSessionCompat(
            this,
            "FoliaMediaSession",
            mbrComponent,
            mediaButtonPendingIntent,
        ).apply {
            setMediaButtonReceiver(mediaButtonPendingIntent)
            setSessionActivity(sessionActivityIntent)
            setCallback(createMediaSessionCallback(), mainHandler)
            isActive = true
        }
    }

    internal fun createMediaSessionCallback(): MediaSessionCompat.Callback =
        object : MediaSessionCompat.Callback() {
            override fun onPlay() {
                handleControlAction("play")
            }

            override fun onPause() {
                handleControlAction("pause")
            }

            override fun onSkipToNext() {
                handleControlAction("next")
            }

            override fun onSkipToPrevious() {
                handleControlAction("previous")
            }

            override fun onFastForward() {
                handleControlAction("fastForward")
            }

            override fun onRewind() {
                handleControlAction("rewind")
            }

            override fun onSeekTo(pos: Long) {
                handleControlAction("seekTo", pos)
            }

            override fun onPlayFromMediaId(mediaId: String?, extras: Bundle?) {
                handlePlayFromMediaId(mediaId)
            }

            override fun onPlayFromSearch(query: String?, extras: Bundle?) {
                handlePlayFromSearch(query, extras)
            }

            override fun onSkipToQueueItem(id: Long) {
                val mediaId = resolveMediaIdForQueueItemId(id)
                if (!mediaId.isNullOrBlank()) {
                    handlePlayFromMediaId(mediaId)
                }
            }

            override fun onStop() {
                handleControlAction("stop")
            }

            override fun onCustomAction(action: String?, extras: Bundle?) {
                val mapped = resolveCustomAction(action)
                if (mapped != null) {
                    handleControlAction(mapped)
                }
            }

            override fun onMediaButtonEvent(mediaButtonEvent: Intent?): Boolean {
                val keyPress = extractMediaKeyPress(mediaButtonEvent)
                if (
                    keyPress != null &&
                    (keyPress.keyCode == KeyEvent.KEYCODE_HEADSETHOOK ||
                        keyPress.keyCode == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE)
                ) {
                    if (keyPress.action == KeyEvent.ACTION_DOWN && keyPress.repeatCount == 0) {
                        mediaButtonClickStateMachine.onSingleButtonDown()
                    }
                    return true
                }
                if (super.onMediaButtonEvent(mediaButtonEvent)) {
                    return true
                }
                if (keyPress != null && keyPress.action == KeyEvent.ACTION_DOWN && keyPress.repeatCount == 0) {
                    when (keyPress.keyCode) {
                        KeyEvent.KEYCODE_MEDIA_PLAY -> {
                            onPlay()
                            return true
                        }
                        KeyEvent.KEYCODE_MEDIA_PAUSE -> {
                            onPause()
                            return true
                        }
                        KeyEvent.KEYCODE_MEDIA_NEXT -> {
                            onSkipToNext()
                            return true
                        }
                        KeyEvent.KEYCODE_MEDIA_PREVIOUS -> {
                            onSkipToPrevious()
                            return true
                        }
                        KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> {
                            onFastForward()
                            return true
                        }
                        KeyEvent.KEYCODE_MEDIA_REWIND -> {
                            onRewind()
                            return true
                        }
                        KeyEvent.KEYCODE_MEDIA_STOP -> {
                            onStop()
                            return true
                        }
                    }
                }
                return false
            }
        }

    internal open fun extractMediaKeyPress(intent: Intent?): MediaKeyPress? {
        val keyEvent = extractMediaKeyEvent(intent) ?: return null
        return MediaKeyPress(
            action = keyEvent.action,
            keyCode = keyEvent.keyCode,
            repeatCount = keyEvent.repeatCount,
        )
    }

    internal fun extractMediaKeyEvent(intent: Intent?): KeyEvent? {
        if (intent == null) return null
        return if (isAtLeastSdk(Build.VERSION_CODES.TIRAMISU, sdkIntProvider)) {
            intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT, KeyEvent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT)
        }
    }

    internal open fun createPlatformWifiLock(lockMode: Int): WifiManager.WifiLock? {
        val wifiManager = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        return wifiManager?.createWifiLock(lockMode, "Folia::PlaybackWifiLock")
    }

    internal fun initLocks() {
        try {
            val powerManager = getSystemService(Context.POWER_SERVICE) as? PowerManager
            wakeLock = powerManager?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Folia::PlaybackWakeLock")?.apply {
                setReferenceCounted(false)
            }
        } catch (err: Exception) {
            Log.w(TAG, "[MediaPlaybackService] Failed to initialize WakeLock", err)
            wakeLock = null
        }
        try {
            val lockMode = PlaybackPowerLockPolicy.resolveWifiLockMode(sdkIntProvider())
            wifiLock = createPlatformWifiLock(lockMode)?.apply {
                setReferenceCounted(false)
            }
        } catch (err: Exception) {
            Log.w(TAG, "[MediaPlaybackService] Failed to initialize WifiLock", err)
            wifiLock = null
        }
    }

    private fun registerControlActionReceiver() {
        if (controlReceiverRegistered) return
        val filter = IntentFilter().apply {
            addAction(ACTION_PLAY)
            addAction(ACTION_PAUSE)
            addAction(ACTION_TOGGLE)
            addAction(ACTION_NEXT)
            addAction(ACTION_PREVIOUS)
            addAction(ACTION_CLOSE)
            addAction(ACTION_CLEAR)
        }
        ContextCompat.registerReceiver(this, controlActionReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        controlReceiverRegistered = true
    }

    private fun unregisterControlActionReceiver() {
        if (!controlReceiverRegistered) return
        try {
            unregisterReceiver(controlActionReceiver)
        } catch (err: Exception) {
            // Already unregistered
            Log.w(TAG, "[MediaPlaybackService] Failed to unregister control action receiver (${err.javaClass.simpleName})")
        }
        controlReceiverRegistered = false
    }

    internal open fun isOnMainThread(): Boolean = Looper.myLooper() == Looper.getMainLooper()

    internal open fun currentElapsedRealtimeMs(): Long = SystemClock.elapsedRealtime()

    internal open fun resolveActionLabel(resId: Int, fallback: String): String = try {
        val resolved: String? = getString(resId)
        if (resolved.isNullOrBlank()) fallback else resolved
    } catch (err: Exception) {
        Log.w(TAG, "[MediaPlaybackService] Failed to resolve action label resId=$resId (${err.javaClass.simpleName})")
        fallback
    }

    internal open fun resolveQuantityLabel(resId: Int, quantity: Int, fallback: String): String = try {
        val resolved: String? = resources?.getQuantityString(resId, quantity, quantity)
        if (resolved.isNullOrBlank()) fallback else resolved
    } catch (err: Exception) {
        Log.w(TAG, "[MediaPlaybackService] Failed to resolve quantity label resId=$resId qty=$quantity (${err.javaClass.simpleName})")
        fallback
    }

    internal open fun postToMain(runnable: Runnable) {
        mainHandler.post(runnable)
    }

    internal open fun postDelayedOnMain(runnable: Runnable, delayMs: Long) {
        mainHandler.postDelayed(runnable, delayMs)
    }

    internal open fun removeMainCallback(runnable: Runnable) {
        mainHandler.removeCallbacks(runnable)
    }

    internal open fun clearMainCallbacks() {
        mainHandler.removeCallbacksAndMessages(null)
    }

    internal open fun mediaButtonDoubleTapTimeoutMs(): Long = try {
        ViewConfiguration.getDoubleTapTimeout().toLong().takeIf { it > 0L }
            ?: MediaButtonClickStateMachine.DEFAULT_DOUBLE_TAP_TIMEOUT_MS
    } catch (_: Exception) {
        MediaButtonClickStateMachine.DEFAULT_DOUBLE_TAP_TIMEOUT_MS
    }

    internal open fun dispatchMediaButtonIntent(intent: Intent): Boolean {
        if (::mediaSession.isInitialized) {
            return MediaButtonReceiver.handleIntent(mediaSession, intent) != null
        }
        return createMediaSessionCallback().onMediaButtonEvent(intent)
    }

    internal open fun wakeLockHandle(): WakeLockHandle = platformWakeLockHandle

    internal open fun wifiLockHandle(): WifiLockHandle? = platformWifiLockHandle

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.O)
    internal open fun readActiveAudioPlaybackUsagesApi26(): List<Int>? {
        val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return null
        return try {
            am.activePlaybackConfigurations.map { cfg ->
                cfg.audioAttributes?.usage ?: AudioAttributes.USAGE_UNKNOWN
            }
        } catch (_: Exception) {
            null
        }
    }

    internal open fun readLegacyIsMusicActive(): Boolean {
        val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return false
        return try {
            am.isMusicActive
        } catch (_: Exception) {
            false
        }
    }

    internal open fun isNativeMediaAudioActive(): Boolean {
        return if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) {
            val usages = readActiveAudioPlaybackUsagesApi26()
            if (usages != null) {
                PlaybackPowerLockPolicy.hasActiveMediaPlaybackUsage(usages)
            } else {
                readLegacyIsMusicActive()
            }
        } else {
            readLegacyIsMusicActive()
        }
    }

    internal open fun mediaArtworkCache(): MediaArtworkCache? = mediaArtworkCacheLazy.value

    internal open fun recentPlaybackStore(): RecentPlaybackStore? = recentPlaybackStoreLazy.value

    internal open fun resolveArtworkContentUri(file: File): Uri? = try {
        val authority = "${packageName}.fileprovider"
        FileProvider.getUriForFile(this, authority, file)
    } catch (err: Exception) {
        Log.w(TAG, "[Artwork] Failed to build FileProvider URI (${err.javaClass.simpleName})")
        null
    }

    internal open fun grantArtworkUriReadPermission(clientPackageName: String, uri: Uri) {
        try {
            grantUriPermission(clientPackageName, uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        } catch (err: Exception) {
            Log.w(TAG, "[Artwork] Failed to grant read URI permission to $clientPackageName (${err.javaClass.simpleName})")
        }
    }

    internal open fun ownPackageNameForBrowser(): String? = try {
        applicationContext?.packageName
    } catch (_: Exception) {
        null
    }

    internal open fun ownUidForBrowser(): Int = Process.myUid()

    internal open fun hasPlatformSignatureForBrowser(clientPackageName: String): Boolean = try {
        val pm = packageManager
        pm.checkSignatures("android", clientPackageName) == PackageManager.SIGNATURE_MATCH
    } catch (_: Exception) {
        false
    }

    internal fun buildColdStartResumeIntentSpec(mediaId: String?): ColdStartResumeIntentSpec =
        ColdStartResumeIntentSpec(
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_SINGLE_TOP or
                Intent.FLAG_ACTIVITY_CLEAR_TOP,
            mediaIdExtraKey = EXTRA_COLD_START_RESUME_MEDIA_ID,
            mediaIdExtraValue = mediaId?.trim().orEmpty(),
        )

    internal fun buildColdStartResumeIntent(mediaId: String?): Intent {
        val spec = buildColdStartResumeIntentSpec(mediaId)
        return Intent(this, MainActivity::class.java).apply {
            flags = spec.flags
            putExtra(spec.mediaIdExtraKey, spec.mediaIdExtraValue)
        }
    }

    internal open fun createBalResumePendingIntent(mediaId: String?): PendingIntent? =
        PendingIntent.getActivity(
            this,
            6,
            buildColdStartResumeIntent(mediaId),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    internal fun buildBalFallbackPlaybackState(
        mediaId: String?,
        updateTimeMs: Long = currentElapsedRealtimeMs(),
    ): PlaybackStateCompat {
        val errorMessage = resolveActionLabel(
            R.string.media_resume_bal_error,
            "Open Folia to resume playback",
        )
        val extras = Bundle().apply {
            if (!mediaId.isNullOrBlank()) {
                putString(EXTRA_COLD_START_RESUME_MEDIA_ID, mediaId)
            }
        }
        return PlaybackStateCompat.Builder()
            .setActions(
                PlaybackStateCompat.ACTION_PLAY or
                    PlaybackStateCompat.ACTION_PLAY_PAUSE or
                    PlaybackStateCompat.ACTION_PLAY_FROM_MEDIA_ID or
                    PlaybackStateCompat.ACTION_PLAY_FROM_SEARCH or
                    PlaybackStateCompat.ACTION_SKIP_TO_QUEUE_ITEM,
            )
            .setState(PlaybackStateCompat.STATE_ERROR, positionMs, 0.0f, updateTimeMs)
            .setErrorMessage(PlaybackStateCompat.ERROR_CODE_ACTION_ABORTED, errorMessage)
            .setExtras(extras)
            .build()
    }

    internal fun buildBalResumeFallbackNotificationSpec(
        pending: PendingResumeCommand,
        hasResumePendingIntent: Boolean,
    ): BalResumeFallbackNotificationSpec {
        val snapshot = recentPlaybackStore()?.load()
        val matchedTrack = pending.mediaId?.takeIf { it.isNotBlank() }?.let { targetId ->
            snapshot?.queue?.firstOrNull { it.mediaId == targetId }
                ?: snapshot?.recentTrack?.takeIf { it.mediaId == targetId }
        } ?: snapshot?.recentTrack
        val title = matchedTrack?.title?.takeIf { it.isNotBlank() } ?: currentTitle.ifBlank { "Folia" }
        val prompt = resolveActionLabel(
            R.string.media_resume_tap_to_play,
            "Tap to open Folia and resume playback",
        )
        val playLabel = resolveActionLabel(R.string.media_action_play, "Play")
        return BalResumeFallbackNotificationSpec(
            channelId = CHANNEL_ID,
            smallIconRes = android.R.drawable.ic_media_play,
            title = title,
            prompt = prompt,
            playActionLabel = playLabel,
            autoCancel = true,
            ongoing = false,
            onlyAlertOnce = true,
            visibility = NotificationCompat.VISIBILITY_PUBLIC,
            category = NotificationCompat.CATEGORY_TRANSPORT,
            hasContentIntent = hasResumePendingIntent,
            hasPlayAction = hasResumePendingIntent,
            playActionIconRes = if (hasResumePendingIntent) android.R.drawable.ic_media_play else null,
        )
    }

    internal open fun buildBalResumeFallbackNotification(
        pending: PendingResumeCommand,
        resumePendingIntent: PendingIntent?,
    ): Notification {
        val spec = buildBalResumeFallbackNotificationSpec(
            pending = pending,
            hasResumePendingIntent = resumePendingIntent != null,
        )
        val builder = NotificationCompat.Builder(this, spec.channelId)
            .setSmallIcon(spec.smallIconRes)
            .setContentTitle(spec.title)
            .setContentText(spec.prompt)
            .setLargeIcon(currentArtwork)
            .setAutoCancel(spec.autoCancel)
            .setOngoing(spec.ongoing)
            .setOnlyAlertOnce(spec.onlyAlertOnce)
            .setVisibility(spec.visibility)
            .setCategory(spec.category)
        if (resumePendingIntent != null) {
            builder.setContentIntent(resumePendingIntent)
            builder.addAction(
                spec.playActionIconRes ?: android.R.drawable.ic_media_play,
                spec.playActionLabel,
                resumePendingIntent,
            )
        }
        return builder.build()
    }

    internal fun enterBalResumeFallback(pending: PendingResumeCommand) {
        if (!isAliveForUpdates()) return
        balResumeFallbackActive = true
        cancelColdStartResumeTimeout()
        val resumePendingIntent = createBalResumePendingIntent(pending.mediaId)
        val fallbackNotification = buildBalResumeFallbackNotification(pending, resumePendingIntent)
        if (pendingForegroundStart && !isForeground) {
            try {
                performStartForeground(fallbackNotification)
                isForeground = true
                pendingForegroundStart = false
                performDetachForeground()
                isForeground = false
            } catch (err: Exception) {
                pendingForegroundStart = false
                Log.w(TAG, "Failed to satisfy pending foreground start during BAL resume fallback (${err.javaClass.simpleName})")
            }
        } else if (isForeground) {
            performDetachForeground()
            isForeground = false
        }
        try {
            performNotify(fallbackNotification)
        } catch (err: Exception) {
            Log.w(TAG, "Failed to post BAL resume fallback notification (${err.javaClass.simpleName})")
        }
        performSetMediaSessionActive(true)
        performSetPlaybackState(buildBalFallbackPlaybackState(pending.mediaId))
    }

    internal open fun performLaunchHostForResume(mediaId: String?): Boolean {
        return try {
            val launchIntent = buildColdStartResumeIntent(mediaId)
            startActivity(launchIntent)
            true
        } catch (err: Exception) {
            Log.w(TAG, "Failed to launch MainActivity for cold-start media resume", err)
            false
        }
    }

    internal open fun invokeStartForegroundLegacy(id: Int, notification: Notification) {
        startForeground(id, notification)
    }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.Q)
    internal open fun invokeStartForegroundApi29(
        id: Int,
        notification: Notification,
        foregroundServiceType: Int,
    ) {
        startForeground(id, notification, foregroundServiceType)
    }

    internal open fun performStartForeground(notification: Notification) {
        if (isAtLeastSdk(Build.VERSION_CODES.Q, sdkIntProvider)) {
            invokeStartForegroundApi29(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK,
            )
        } else {
            invokeStartForegroundLegacy(NOTIFICATION_ID, notification)
        }
    }

    internal open fun performStopForeground() {
        stopForeground(STOP_FOREGROUND_REMOVE)
    }

    internal open fun performDetachForeground() {
        stopForeground(STOP_FOREGROUND_DETACH)
    }

    internal open fun performNotify(notification: Notification) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIFICATION_ID, notification)
    }

    internal open fun performCancelNotification() {
        try {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.cancel(NOTIFICATION_ID)
        } catch (err: Exception) {
            Log.w(TAG, "[MediaPlaybackService] Failed to cancel media notification (${err.javaClass.simpleName})")
        }
    }

    internal open fun performStopSelf() {
        stopSelf()
    }

    internal open fun performBuildNotification(): Notification = buildNotification()

    internal open fun performSetMetadata(metadata: MediaMetadataCompat) {
        if (::mediaSession.isInitialized) {
            mediaSession.setMetadata(metadata)
        }
    }

    internal open fun performSetPlaybackState(state: PlaybackStateCompat) {
        if (::mediaSession.isInitialized) {
            mediaSession.setPlaybackState(state)
        }
    }

    internal open fun performSetMediaSessionActive(active: Boolean) {
        if (::mediaSession.isInitialized) {
            mediaSession.isActive = active
        }
    }

    internal open fun performSetQueue(queue: List<MediaSessionCompat.QueueItem>) {
        if (::mediaSession.isInitialized) {
            mediaSession.setQueue(queue)
        }
    }

    internal open fun performSetQueueTitle(title: CharSequence) {
        if (::mediaSession.isInitialized) {
            mediaSession.setQueueTitle(title)
        }
    }

    internal fun resolveMediaIdForQueueItemId(queueId: Long): String? =
        queueItemIdToMediaId[queueId]

    internal fun resolveActiveQueueItemId(targetMediaId: String = currentMediaId): Long {
        val cleanId = targetMediaId.trim()
        if (cleanId.isEmpty()) return MediaSessionCompat.QueueItem.UNKNOWN_ID.toLong()
        for ((queueId, mediaId) in queueItemIdToMediaId) {
            if (mediaId == cleanId) return queueId
        }
        return MediaSessionCompat.QueueItem.UNKNOWN_ID.toLong()
    }

    internal open fun performNotifyChildrenChanged(parentId: String) {
        try {
            notifyChildrenChanged(parentId)
        } catch (_: Exception) {
            // Safe no-op in JVM unit tests or before MediaBrowserServiceCompat is attached.
        }
    }

    internal fun notifyBrowseChildrenChanged() {
        if (!isAliveForUpdates()) return
        performNotifyChildrenChanged(MediaBrowserAccessPolicy.MEDIA_ROOT_BROWSABLE)
        performNotifyChildrenChanged(MediaBrowserAccessPolicy.MEDIA_ROOT_RECENT)
        performNotifyChildrenChanged(MediaBrowserAccessPolicy.MEDIA_NODE_RECENT)
        performNotifyChildrenChanged(MediaBrowserAccessPolicy.MEDIA_NODE_QUEUE)
    }

    internal fun syncMediaSessionQueue(
        tracks: List<RecentPlaybackTrack>,
        force: Boolean = false,
    ): Boolean {
        if (!isAliveForUpdates()) return false
        val bounded = tracks.take(RecentPlaybackStore.MAX_QUEUE_ITEMS)
        val allowedPackages = resolveAllowedBrowseGrantPackages(
            clientPackageName = null,
            includeTrustedMediaControlPackages = true,
        )
        val iconUriCache = HashMap<String, String>()
        val resolvedUris = LinkedHashSet<Uri>()
        val resolvedEntries = bounded.map { track ->
            val iconUriString = resolveBrowseIconUriForTrack(
                track = track,
                allowedPackages = allowedPackages,
                iconUriCache = iconUriCache,
                resolvedUriSink = resolvedUris,
            )
            track to iconUriString
        }
        val signature = resolvedEntries.joinToString("|") { (track, iconUriString) ->
            "${track.mediaId}:${track.title}:${track.artist}:${track.coverUrl}:$iconUriString"
        }
        if (!force && signature == lastQueueSignature) return false
        lastQueueSignature = signature
        currentQueueItems = bounded
        synchronized(publishedQueueArtworkUris) {
            publishedQueueArtworkUris.clear()
            publishedQueueArtworkUris.addAll(resolvedUris)
        }
        queueItemIdToMediaId.clear()
        val queueItems = resolvedEntries.mapIndexed { index, (track, iconUriString) ->
            val queueId = (index + 1).toLong()
            queueItemIdToMediaId[queueId] = track.mediaId
            val descBuilder = MediaDescriptionCompat.Builder()
                .setMediaId(track.mediaId)
                .setTitle(track.title)
                .setSubtitle(track.artist.ifBlank { track.album })
                .setDescription(track.album)
            if (iconUriString.isNotBlank()) {
                try {
                    descBuilder.setIconUri(Uri.parse(iconUriString))
                } catch (_: Exception) {
                    // Ignore malformed URI
                }
            }
            MediaSessionCompat.QueueItem(descBuilder.build(), queueId)
        }
        performSetQueueTitle(resolveActionLabel(R.string.media_queue_title, "Up Next"))
        performSetQueue(queueItems)
        return true
    }

    private fun postStateUpdate(state: MediaPlaybackStateSnapshot) {
        if (isOnMainThread()) {
            applyStateUpdate(state)
        } else {
            postToMain { applyStateUpdate(state) }
        }
    }

    internal fun postClear() {
        markStoppingAndDetach()
        val clearTask = Runnable {
            finishStop(satisfyPendingForeground = true)
        }
        if (isOnMainThread()) {
            clearTask.run()
        } else {
            postToMain(clearTask)
        }
    }

    internal fun satisfyPendingForegroundStartIfNeeded() {
        if (pendingForegroundStart && !isForeground && !isDestroyed) {
            try {
                performStartForeground(performBuildNotification())
                isForeground = true
            } catch (err: Exception) {
                Log.w(TAG, "Failed to satisfy pending startForeground contract before stopping", err)
            } finally {
                pendingForegroundStart = false
            }
        } else {
            pendingForegroundStart = false
        }
    }

    internal fun handlePlayFromMediaId(mediaId: String?) {
        if (!isAliveForUpdates()) return
        val cleanId = mediaId?.trim()?.takeIf { it.isNotEmpty() }
        if (cleanId != null) {
            currentMediaId = cleanId
        }
        handleControlAction("playFromMediaId", requestedPosMs = null, requestedMediaId = cleanId)
    }

    internal fun handlePlayFromSearch(query: String?, extras: Bundle?) {
        if (!isAliveForUpdates()) return
        val request = VoiceSearchQueryResolver.parse(query, extras)
        if (request.isBlank) {
            handleControlAction("play")
            return
        }
        val snapshot = recentPlaybackStore()?.load()
        val mergedQueue = buildList {
            addAll(currentQueueItems)
            if (snapshot != null) {
                addAll(snapshot.queue)
            }
        }
        val matched = VoiceSearchQueryResolver.findBestLocalMatch(
            request = request,
            queue = mergedQueue,
            recentTrack = snapshot?.recentTrack,
        )
        if (matched != null) {
            handlePlayFromMediaId(matched.mediaId)
            return
        }
        handleControlAction(
            rawAction = "playFromSearch",
            requestedPosMs = null,
            requestedMediaId = null,
            requestedSearch = request,
        )
    }

    internal fun handleControlAction(
        rawAction: String,
        requestedPosMs: Long? = null,
        requestedMediaId: String? = null,
        requestedSearch: VoiceSearchRequest? = null,
    ) {
        if (!isAliveForUpdates()) return
        val listener = actionListener
        val searchListener = searchActionListener
        val hasFrontendListener = if (rawAction == "playFromSearch") {
            searchListener != null || listener != null
        } else {
            listener != null
        }
        if (!hasFrontendListener) {
            if (rawAction == "close") {
                closeGeneration.incrementAndGet()
                dismissedByUser = true
                transitionGraceUntilMs = 0L
                isPlaying = false
                isBuffering = false
                positionUpdatedAtElapsedMs = currentElapsedRealtimeMs()
                performSetPlaybackState(buildClearedPlaybackState())
                performSetMediaSessionActive(false)
                initiateStop(satisfyPendingForeground = true)
                return
            }
            if (rawAction == "playFromSearch" && requestedSearch != null && !requestedSearch.isBlank) {
                val pending = PendingResumeCommand(
                    action = "playFromSearch",
                    mediaId = null,
                    requestedAtElapsedMs = currentElapsedRealtimeMs(),
                    query = requestedSearch.query,
                    mediaFocus = requestedSearch.mediaFocus,
                    searchTitle = requestedSearch.title,
                    searchArtist = requestedSearch.artist,
                    searchAlbum = requestedSearch.album,
                )
                pendingResumeCommand = pending
                if (performLaunchHostForResume(null)) {
                    removeMainCallback(deferredColdStartResumeTimeoutRunnable)
                    postDelayedOnMain(deferredColdStartResumeTimeoutRunnable, COLD_START_RESUME_TIMEOUT_MS)
                } else {
                    enterBalResumeFallback(pending)
                }
                return
            }
            val isResumeAction = rawAction == "play" || rawAction == "toggle" || rawAction == "playFromMediaId"
            val recentTrack = recentPlaybackStore()?.load()?.recentTrack
            val resumeMediaId = (requestedMediaId ?: currentMediaId)
                .ifBlank { recentTrack?.mediaId.orEmpty() }
                .takeIf { it.isNotBlank() }
            if (isResumeAction && (recentTrack != null || rawAction == "playFromMediaId")) {
                val pending = PendingResumeCommand(
                    action = rawAction,
                    mediaId = resumeMediaId,
                    requestedAtElapsedMs = currentElapsedRealtimeMs(),
                )
                pendingResumeCommand = pending
                if (performLaunchHostForResume(resumeMediaId)) {
                    removeMainCallback(deferredColdStartResumeTimeoutRunnable)
                    postDelayedOnMain(deferredColdStartResumeTimeoutRunnable, COLD_START_RESUME_TIMEOUT_MS)
                } else {
                    enterBalResumeFallback(pending)
                }
                return
            }
            initiateStop(satisfyPendingForeground = true)
            return
        }
        when (rawAction) {
            "toggle" -> handleControlAction(if (isPlaying) "pause" else "play")
            "playFromSearch" -> {
                val searchReq = requestedSearch ?: return
                balResumeFallbackActive = false
                performSetMediaSessionActive(true)
                cancelPausedForegroundDetach()
                cancelTransitionGraceExpiry()
                if (searchListener != null) {
                    searchListener.invoke(searchReq)
                } else {
                    listener?.invoke("playFromSearch", null, searchReq.query)
                }
            }
            "play", "playFromMediaId" -> {
                balResumeFallbackActive = false
                performSetMediaSessionActive(true)
                cancelPausedForegroundDetach()
                cancelTransitionGraceExpiry()
                resetBufferingLockTimer()
                transitionGraceUntilMs = 0L
                audioInterruptionObserver?.markStartSyncGrace()
                isPlaying = true
                isBuffering = false
                audioInterruptionObserver?.onAppPlaybackStateChanged(isActive = true)
                positionUpdatedAtElapsedMs = currentElapsedRealtimeMs()
                syncPlaybackLocks(playing = true)
                updateMediaSessionState()
                if (publishNotification()) {
                    val targetMediaId = if (rawAction == "playFromMediaId") {
                        requestedMediaId ?: currentMediaId.takeIf { it.isNotBlank() }
                    } else {
                        null
                    }
                    listener?.invoke(rawAction, null, targetMediaId)
                }
            }
            "pause", "stop" -> {
                val nowMs = currentElapsedRealtimeMs()
                positionMs = estimateCurrentPositionMs(
                    basePositionMs = positionMs,
                    durationMs = durationMs,
                    isPlaying = isPlaying,
                    lastUpdateElapsedMs = positionUpdatedAtElapsedMs,
                    nowElapsedMs = nowMs,
                )
                positionUpdatedAtElapsedMs = nowMs
                cancelTransitionGraceExpiry()
                resetBufferingLockTimer()
                transitionGraceUntilMs = 0L
                audioInterruptionObserver?.markPauseDrainGrace()
                isPlaying = false
                isBuffering = false
                audioInterruptionObserver?.onAppPlaybackStateChanged(isActive = false)
                syncPlaybackLocks(playing = false)
                updateMediaSessionState()
                publishNotification()
                schedulePausedForegroundDetach()
                listener?.invoke("pause", null, null)
            }
            "next", "previous" -> {
                val nowMs = currentElapsedRealtimeMs()
                performSetMediaSessionActive(true)
                cancelPausedForegroundDetach()
                resetBufferingLockTimer()
                transitionGraceUntilMs = nowMs + TRANSITION_ONGOING_GRACE_MS
                dualDeckQuotaUntilElapsedMs = nowMs + DUAL_DECK_TRANSITION_QUOTA_GRACE_MS
                audioInterruptionObserver?.markStartSyncGrace()
                scheduleTransitionGraceExpiry()
                holdLocksForTransition()
                listener?.invoke(rawAction, null, null)
            }
            "fastForward", "rewind" -> {
                val nowMs = currentElapsedRealtimeMs()
                val currentPos = estimateCurrentPositionMs(
                    basePositionMs = positionMs,
                    durationMs = durationMs,
                    isPlaying = isPlaying,
                    lastUpdateElapsedMs = positionUpdatedAtElapsedMs,
                    nowElapsedMs = nowMs,
                )
                val delta = if (rawAction == "fastForward") SEEK_STEP_MS else -SEEK_STEP_MS
                val target = clampSeekPosition(currentPos + delta, durationMs)
                positionMs = target
                positionUpdatedAtElapsedMs = nowMs
                if (!isPlaying && isBuffering) {
                    val wasTimedOut = bufferingLockTimedOut
                    startBufferingLockTimer(nowMs)
                    if (wasTimedOut) {
                        acquireLocks()
                    }
                } else {
                    resetBufferingLockTimer()
                }
                updateMediaSessionState()
                listener?.invoke("seekTo", target, null)
            }
            "seekTo" -> {
                val nowMs = currentElapsedRealtimeMs()
                val clamped = clampSeekPosition(requestedPosMs ?: 0L, durationMs)
                positionMs = clamped
                positionUpdatedAtElapsedMs = nowMs
                if (!isPlaying && isBuffering) {
                    val wasTimedOut = bufferingLockTimedOut
                    startBufferingLockTimer(nowMs)
                    if (wasTimedOut) {
                        acquireLocks()
                    }
                } else {
                    resetBufferingLockTimer()
                }
                updateMediaSessionState()
                listener?.invoke("seekTo", clamped, null)
            }
            "close" -> {
                closeGeneration.incrementAndGet()
                dismissedByUser = true
                cancelPausedForegroundDetach()
                cancelTransitionGraceExpiry()
                resetBufferingLockTimer()
                transitionGraceUntilMs = 0L
                isPlaying = false
                isBuffering = false
                positionUpdatedAtElapsedMs = currentElapsedRealtimeMs()
                performSetPlaybackState(buildClearedPlaybackState())
                performSetMediaSessionActive(false)
                listener?.invoke("close", null, null)
                initiateStop(satisfyPendingForeground = true)
            }
        }
    }

    internal fun applyStateUpdate(state: MediaPlaybackStateSnapshot) {
        if (!isAliveForUpdates()) {
            if (pendingForegroundStart && !isDestroyed) {
                finishStop(satisfyPendingForeground = true)
            } else if (isDestroyed) {
                pendingForegroundStart = false
            }
            return
        }
        if (shouldSuppressStateUpdate(dismissedByUser, closeGeneration.get(), state)) {
            if (pendingForegroundStart) {
                initiateStop(satisfyPendingForeground = true)
            }
            return
        }
        if (dismissedByUser) {
            dismissedByUser = false
        }
        val cleanTitle = state.title.ifBlank { "Folia" }
        val cleanArtist = state.artist
        val cleanAlbum = state.album
        val cleanCoverUrl = state.coverUrl
        val dur = state.durationMs.coerceAtLeast(0L)
        val pos = clampSeekPosition(state.positionMs, dur)
        val nextBuffering = state.isBuffering && !state.isPlaying
        val nextActive = state.isPlaying || nextBuffering

        val nextMediaId = state.mediaId.trim().ifEmpty {
            RecentPlaybackStore.buildFallbackMediaId(cleanTitle, cleanArtist, cleanAlbum)
        }
        val trackChanged = nextMediaId != currentMediaId ||
            cleanTitle != currentTitle ||
            cleanArtist != currentArtist ||
            cleanAlbum != currentAlbum
        val nowMs = currentElapsedRealtimeMs()
        val wasActive = isPlaybackActive

        val coverChanged = cleanCoverUrl != currentCoverUrl
        currentTitle = cleanTitle
        currentArtist = cleanArtist
        currentAlbum = cleanAlbum
        currentMediaId = nextMediaId
        currentRequiresNetwork = state.requiresNetwork
        if (wasActive && !nextActive) {
            audioInterruptionObserver?.markPauseDrainGrace()
        } else if (!wasActive && nextActive) {
            audioInterruptionObserver?.markStartSyncGrace()
        }
        if (nextActive) {
            currentActiveMediaStreamCount = state.activeMediaStreamCount.coerceIn(
                AudioInterruptionPolicy.DEFAULT_APP_MEDIA_STREAM_QUOTA,
                AudioInterruptionPolicy.DUAL_DECK_APP_MEDIA_STREAM_QUOTA,
            )
            if (trackChanged) {
                dualDeckQuotaUntilElapsedMs = nowMs + DUAL_DECK_TRANSITION_QUOTA_GRACE_MS
            }
        }
        isPlaying = state.isPlaying
        isBuffering = nextBuffering
        if (wasActive != nextActive) {
            audioInterruptionObserver?.onAppPlaybackStateChanged(isActive = nextActive)
        }
        durationMs = dur
        positionMs = pos
        positionUpdatedAtElapsedMs = nowMs

        if (state.isPlaying || !nextBuffering) {
            resetBufferingLockTimer()
        } else if (bufferingLockStartedAtElapsedMs == Long.MIN_VALUE || trackChanged) {
            startBufferingLockTimer(nowMs)
        } else if (isBufferingLockBudgetExceededNow(nowMs)) {
            bufferingLockTimedOut = true
            removeMainCallback(deferredBufferingTimeoutRunnable)
        }

        val recordedSnapshot = if (state.title.isNotBlank()) {
            recentPlaybackStore()?.recordState(state.copy(mediaId = currentMediaId))
        } else {
            null
        }
        val queueToSync = recordedSnapshot?.queue ?: state.queue
        val queueChanged = if (state.queueProvided || queueToSync.isNotEmpty()) {
            syncMediaSessionQueue(queueToSync)
        } else {
            false
        }
        if (queueToSync.isNotEmpty()) {
            prefetchAdjacentQueueArtwork(queueToSync, currentMediaId)
        }

        if (coverChanged) {
            cancelActiveArtworkCall()
            currentCoverUrl = cleanCoverUrl
            currentArtwork = null
            if (isInlineArtworkDataUrl(cleanCoverUrl)) {
                decodeInlineArtworkAsync(cleanCoverUrl)
            } else if (cleanCoverUrl.isNotBlank() && isAllowedArtworkUrl(cleanCoverUrl)) {
                fetchArtworkAsync(cleanCoverUrl)
            }
        }

        performSetMediaSessionActive(true)
        if (nextActive) {
            cancelPausedForegroundDetach()
            cancelTransitionGraceExpiry()
            transitionGraceUntilMs = 0L
        }
        syncPlaybackLocks(nextActive)
        updateMediaSessionMetadataIfChanged()
        updateMediaSessionState()
        if (trackChanged || queueChanged) {
            notifyBrowseChildrenChanged()
        }
        publishNotification()
        if (!nextActive) {
            schedulePausedForegroundDetach()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action
        if (intent?.getBooleanExtra(EXTRA_STARTED_FOREGROUND, false) == true ||
            (action == Intent.ACTION_MEDIA_BUTTON && !isForeground)
        ) {
            pendingForegroundStart = true
        }
        when (action) {
            ACTION_CLEAR -> {
                clearPendingColdStartQueue()
                initiateStop(satisfyPendingForeground = true)
                return START_NOT_STICKY
            }
            ACTION_UPDATE -> {
                val queueToken = intent.getLongExtra(EXTRA_COLD_START_QUEUE_TOKEN, 0L)
                val intentQueueProvided = intent.getBooleanExtra(EXTRA_QUEUE_PROVIDED, false)
                val handoff = if (queueToken > 0L) consumePendingColdStartQueue(queueToken) else null
                val serializedQueue = if (handoff == null) {
                    deserializeBoundedQueueFromIntent(intent.getStringExtra(EXTRA_QUEUE_JSON))
                } else {
                    emptyList()
                }
                val resolvedQueue = handoff?.queue ?: serializedQueue
                val resolvedQueueProvided = when {
                    handoff != null -> handoff.queueProvided
                    serializedQueue.isNotEmpty() -> true
                    queueToken > 0L -> false
                    else -> intentQueueProvided
                }
                val snapshot = MediaPlaybackStateSnapshot(
                    title = intent.getStringExtra(EXTRA_TITLE)?.ifBlank { "Folia" } ?: "Folia",
                    artist = intent.getStringExtra(EXTRA_ARTIST).orEmpty(),
                    album = intent.getStringExtra(EXTRA_ALBUM).orEmpty(),
                    coverUrl = intent.getStringExtra(EXTRA_COVER_URL).orEmpty(),
                    isPlaying = intent.getBooleanExtra(EXTRA_IS_PLAYING, false),
                    durationMs = intent.getLongExtra(EXTRA_DURATION_MS, 0L).coerceAtLeast(0L),
                    positionMs = intent.getLongExtra(EXTRA_POSITION_MS, 0L).coerceAtLeast(0L),
                    closeAckGeneration = intent.getLongExtra(EXTRA_CLOSE_ACK_GENERATION, 0L).coerceAtLeast(0L),
                    isBuffering = intent.getBooleanExtra(EXTRA_IS_BUFFERING, false),
                    requiresNetwork = intent.getBooleanExtra(EXTRA_REQUIRES_NETWORK, true),
                    mediaId = intent.getStringExtra(EXTRA_MEDIA_ID).orEmpty(),
                    queue = resolvedQueue,
                    queueProvided = resolvedQueueProvided,
                    activeMediaStreamCount = intent.getIntExtra(
                        EXTRA_ACTIVE_MEDIA_STREAM_COUNT,
                        AudioInterruptionPolicy.DEFAULT_APP_MEDIA_STREAM_QUOTA,
                    ),
                )
                applyStateUpdate(snapshot)
            }
            Intent.ACTION_MEDIA_BUTTON -> {
                val handled = dispatchMediaButtonIntent(intent)
                if (!handled && actionListener == null && !isPlaybackActive && pendingResumeCommand == null && isAliveForUpdates()) {
                    initiateStop(satisfyPendingForeground = true)
                }
            }
            else -> {
                val mapped = resolveControlActionFromIntentAction(action)
                if (mapped != null) {
                    handleControlAction(mapped)
                }
            }
        }
        if (pendingForegroundStart) {
            if (!isAliveForUpdates()) {
                if (!isDestroyed) {
                    finishStop(satisfyPendingForeground = true)
                } else {
                    pendingForegroundStart = false
                }
            } else {
                satisfyPendingForegroundStartIfNeeded()
            }
        }
        return START_NOT_STICKY
    }

    internal open fun acquireLocks() {
        removeMainCallback(deferredLockReleaseRunnable)
        val nowMs = currentElapsedRealtimeMs()
        val bufferingExceeded = isBufferingLockBudgetExceededNow(nowMs)
        if (!isPlaying && isBuffering && bufferingExceeded) {
            bufferingLockTimedOut = true
            wakeLockController.release()
            PlaybackPowerLockPolicy.syncWifiLock(wifiLockHandle(), shouldHold = false)
            return
        }
        try {
            if (isPlaybackActive) {
                wakeLockController.acquireForPlayback()
            } else {
                wakeLockController.acquireForTransition()
            }
            val shouldHoldWifi = PlaybackPowerLockPolicy.shouldHoldWifiLock(
                isPlaying = isPlaying,
                isBuffering = isBuffering,
                requiresNetwork = currentRequiresNetwork,
                inTransitionGrace = nowMs < transitionGraceUntilMs,
                bufferingBudgetExceeded = bufferingExceeded,
            )
            PlaybackPowerLockPolicy.syncWifiLock(wifiLockHandle(), shouldHoldWifi)
        } catch (err: Exception) {
            // Ignore lock failures on restricted OEM builds
            Log.w(TAG, "[MediaPlaybackService] Failed to acquire playback locks (${err.javaClass.simpleName})")
        }
    }

    private fun holdLocksForTransition() {
        acquireLocks()
        if (!isPlaybackActive) {
            wakeLockController.onPlaybackPaused()
            postDelayedOnMain(deferredLockReleaseRunnable, LOCK_RELEASE_GRACE_MS)
        }
    }

    private fun syncPlaybackLocks(playing: Boolean) {
        audioInterruptionObserver?.pollAudioMode()
        audioInterruptionObserver?.syncLegacyModePolling()
        if (playing) {
            registerNoisyReceiver()
            acquireLocks()
        } else {
            unregisterNoisyReceiver()
            wakeLockController.onPlaybackPaused()
            if (PlaybackPowerLockPolicy.shouldReleaseWifiLockImmediatelyOnPause(isPausedByExternalInterruption())) {
                PlaybackPowerLockPolicy.syncWifiLock(wifiLockHandle(), shouldHold = false)
            }
            removeMainCallback(deferredLockReleaseRunnable)
            postDelayedOnMain(deferredLockReleaseRunnable, resolveCurrentLockReleaseGraceMs())
        }
    }

    internal open fun registerNoisyReceiver() {
        if (noisyReceiverRegistered) return
        val filter = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
        ContextCompat.registerReceiver(this, noisyReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        noisyReceiverRegistered = true
    }

    internal open fun unregisterNoisyReceiver() {
        if (!noisyReceiverRegistered) return
        try {
            unregisterReceiver(noisyReceiver)
        } catch (err: Exception) {
            // Already unregistered
            Log.w(TAG, "[MediaPlaybackService] Failed to unregister noisy audio receiver (${err.javaClass.simpleName})")
        }
        noisyReceiverRegistered = false
    }

    internal open fun releaseLocks() {
        removeMainCallback(deferredLockReleaseRunnable)
        wakeLockController.release()
        PlaybackPowerLockPolicy.syncWifiLock(wifiLockHandle(), shouldHold = false)
    }

    internal fun applyFetchedArtwork(url: String, bitmap: Bitmap?) {
        if (!isAliveForUpdates() || url.isBlank() || url != currentCoverUrl) {
            return
        }
        currentArtwork = bitmap
        val queueRefreshed = if (currentQueueItems.isNotEmpty()) {
            syncMediaSessionQueue(currentQueueItems)
        } else {
            false
        }
        updateMediaSessionMetadataIfChanged(force = true)
        if (queueRefreshed) {
            updateMediaSessionState()
        }
        notifyBrowseChildrenChanged()
        publishNotification()
    }

    internal fun selectAdjacentQueueArtworkUrlsToPrefetch(
        queue: List<RecentPlaybackTrack>,
        activeMediaId: String,
    ): List<String> {
        if (queue.isEmpty()) return emptyList()
        val cache = mediaArtworkCache()
        val currentIdx = queue.indexOfFirst { it.mediaId == activeMediaId }.let { if (it >= 0) it else 0 }
        val start = (currentIdx - QUEUE_ARTWORK_PREFETCH_WINDOW_RADIUS).coerceAtLeast(0)
        val end = (currentIdx + QUEUE_ARTWORK_PREFETCH_WINDOW_RADIUS).coerceAtMost(queue.lastIndex)
        val orderedIndices = buildList {
            for (offset in 1..QUEUE_ARTWORK_PREFETCH_WINDOW_RADIUS) {
                val forward = currentIdx + offset
                if (forward <= end) add(forward)
                val backward = currentIdx - offset
                if (backward >= start) add(backward)
            }
            if (currentIdx in queue.indices) add(0, currentIdx)
        }
        val selected = LinkedHashSet<String>()
        for (idx in orderedIndices) {
            if (selected.size >= MAX_QUEUE_ARTWORK_PREFETCH_ITEMS) break
            val coverUrl = queue[idx].coverUrl.trim()
            if (coverUrl.isEmpty() || coverUrl == currentCoverUrl) continue
            if (!isAllowedArtworkUrl(coverUrl)) continue
            if (cache?.resolveCachedFile(coverUrl) != null) continue
            if (inFlightQueuePrefetchCalls.containsKey(coverUrl)) continue
            selected.add(coverUrl)
        }
        return selected.toList()
    }

    internal fun prefetchAdjacentQueueArtwork(
        queue: List<RecentPlaybackTrack>,
        activeMediaId: String = currentMediaId,
    ) {
        if (!isAliveForUpdates()) return
        if (mediaArtworkCache() == null) return
        val policy = resolveArtworkNetworkPolicy()
        if (!policy.shouldAllowBackgroundPrefetch()) return
        val candidates = selectAdjacentQueueArtworkUrlsToPrefetch(queue, activeMediaId)
        for (url in candidates) {
            if (activeQueuePrefetchCount.get() >= MAX_CONCURRENT_QUEUE_PREFETCH_CALLS) break
            enqueueQueueArtworkPrefetch(url)
        }
    }

    private fun enqueueQueueArtworkPrefetch(url: String) {
        if (!isAliveForUpdates() || !isAllowedArtworkUrl(url)) return
        val request = buildArtworkRequest(url = url, cacheControl = null) ?: return
        val call = artworkCallFactory().newCall(request)
        if (inFlightQueuePrefetchCalls.putIfAbsent(url, call) != null) return
        val slots = activeQueuePrefetchCount.incrementAndGet()
        if (slots > MAX_CONCURRENT_QUEUE_PREFETCH_CALLS) {
            activeQueuePrefetchCount.decrementAndGet()
            inFlightQueuePrefetchCalls.remove(url, call)
            return
        }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                inFlightQueuePrefetchCalls.remove(url, call)
                activeQueuePrefetchCount.decrementAndGet()
            }

            override fun onResponse(call: Call, response: Response) {
                var stored = false
                try {
                    response.use { res ->
                        if (call.isCanceled() || !isAliveForUpdates() || !res.isSuccessful) return
                        val body = res.body ?: return
                        if (body.contentLength() > MAX_ARTWORK_BYTES.toLong()) return
                        val bytes = readBoundedBytes(
                            input = body.byteStream(),
                            maxBytes = MAX_ARTWORK_BYTES,
                            shouldAbort = { call.isCanceled() || !isAliveForUpdates() },
                        ) ?: return
                        if (bytes.isEmpty()) return
                        stored = mediaArtworkCache()?.storeRemoteArtwork(url, bytes, res.header("Content-Type")) != null
                    }
                } catch (_: Exception) {
                    // Best-effort prefetch: ignore errors without affecting active playback.
                } finally {
                    inFlightQueuePrefetchCalls.remove(url, call)
                    activeQueuePrefetchCount.decrementAndGet()
                }
                if (stored && isAliveForUpdates()) {
                    postToMain {
                        onQueueArtworkCached(url)
                    }
                }
            }
        })
    }

    internal fun onQueueArtworkCached(url: String) {
        if (!isAliveForUpdates() || url.isBlank()) return
        val inQueue = currentQueueItems.any { it.coverUrl.trim() == url }
        if (inQueue) {
            val refreshed = syncMediaSessionQueue(currentQueueItems)
            if (refreshed) {
                updateMediaSessionState()
                notifyBrowseChildrenChanged()
            }
        }
        if (url == currentCoverUrl) {
            updateMediaSessionMetadataIfChanged()
        }
    }

    internal fun cancelQueueArtworkPrefetches() {
        for ((url, call) in inFlightQueuePrefetchCalls.entries) {
            if (inFlightQueuePrefetchCalls.remove(url, call)) {
                call.cancel()
            }
        }
        activeQueuePrefetchCount.set(0)
    }

    private fun decodeInlineArtworkAsync(url: String) {
        if (!isAliveForUpdates() || url != currentCoverUrl) return
        val taskRef = AtomicReference<Future<*>?>(null)
        val future = try {
            submitInlineArtworkDecodeTask(Runnable {
                try {
                    if (!isAliveForUpdates() || url != currentCoverUrl || Thread.currentThread().isInterrupted) return@Runnable
                    val bytes = decodeInlineArtworkDataUrl(url) ?: return@Runnable
                    if (!isAliveForUpdates() || url != currentCoverUrl || Thread.currentThread().isInterrupted) return@Runnable
                    val bitmap = decodeSampledArtwork(bytes) ?: return@Runnable
                    if (!isAliveForUpdates() || url != currentCoverUrl || Thread.currentThread().isInterrupted) return@Runnable
                    postToMain {
                        applyFetchedArtwork(url, bitmap)
                    }
                } catch (err: Exception) {
                    // Keep empty artwork on decode errors
                    Log.w(TAG, "[Artwork] Failed to decode inline artwork (${err.javaClass.simpleName})")
                } finally {
                    taskRef.get()?.let { activeInlineArtworkTask.compareAndSet(it, null) }
                }
            })
        } catch (err: RejectedExecutionException) {
            Log.w(TAG, "[Artwork] Inline artwork decode task rejected by executor (${err.javaClass.simpleName})")
            null
        }
        if (future != null) {
            taskRef.set(future)
            activeInlineArtworkTask.getAndSet(future)?.cancel(true)
            if (!isAliveForUpdates() || url != currentCoverUrl) {
                activeInlineArtworkTask.compareAndSet(future, null)
                future.cancel(true)
            }
        }
    }

    private fun buildArtworkRequest(url: String, cacheControl: CacheControl? = null): Request? = try {
        Request.Builder()
            .url(url)
            .tag(artworkScopeTag)
            .header("User-Agent", ARTWORK_USER_AGENT)
            .header("Accept", "image/*,*/*;q=0.8")
            .apply {
                resolveArtworkReferer(url)?.let { referer ->
                    header("Referer", referer)
                }
                if (cacheControl != null) {
                    cacheControl(cacheControl)
                }
            }
            .build()
    } catch (err: Exception) {
        Log.w(TAG, "[Artwork] Failed to build artwork request (${err.javaClass.simpleName})")
        null
    }

    internal fun fetchArtworkAsync(url: String, forceRefresh: Boolean = false) {
        if (!isAliveForUpdates() || url != currentCoverUrl) return
        val policy = resolveArtworkNetworkPolicy()
        val preferCacheOnly = policy.shouldPreferCacheOnly(forceRefresh = forceRefresh)
        enqueueArtworkRequest(
            url = url,
            cacheOnly = preferCacheOnly,
            allowCacheFallback = !preferCacheOnly,
        )
    }

    private fun enqueueArtworkRequest(
        url: String,
        cacheOnly: Boolean,
        allowCacheFallback: Boolean,
    ) {
        if (!isAliveForUpdates() || url != currentCoverUrl) return
        val request = buildArtworkRequest(
            url = url,
            cacheControl = if (cacheOnly) CacheControl.FORCE_CACHE else null,
        ) ?: return

        val call = artworkCallFactory().newCall(request)
        activeArtworkCall.getAndSet(call)?.cancel()
        if (!isAliveForUpdates() || url != currentCoverUrl) {
            activeArtworkCall.compareAndSet(call, null)
            call.cancel()
            return
        }

        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                activeArtworkCall.compareAndSet(call, null)
                if (call.isCanceled()) return
                if (allowCacheFallback && isAliveForUpdates() && url == currentCoverUrl) {
                    Log.w(TAG, "[Artwork] Network artwork fetch failed (${e.javaClass.simpleName}); falling back to disk cache")
                    enqueueArtworkRequest(
                        url = url,
                        cacheOnly = true,
                        allowCacheFallback = false,
                    )
                    return
                }
                // Keep empty artwork on cache miss, network errors, or cancellation.
                Log.w(TAG, "[Artwork] Failed to fetch artwork (${e.javaClass.simpleName})")
            }

            override fun onResponse(call: Call, response: Response) {
                var shouldTriggerCacheFallback = false
                try {
                    response.use { res ->
                        if (call.isCanceled() || !isAliveForUpdates() || url != currentCoverUrl) return
                        if (!res.isSuccessful) {
                            if (allowCacheFallback) {
                                shouldTriggerCacheFallback = true
                            }
                            return@use
                        }
                        val body = res.body ?: return
                        val contentLength = body.contentLength()
                        if (contentLength > MAX_ARTWORK_BYTES.toLong()) return
                        val bytes = readBoundedBytes(
                            input = body.byteStream(),
                            maxBytes = MAX_ARTWORK_BYTES,
                            shouldAbort = { call.isCanceled() || !isAliveForUpdates() || url != currentCoverUrl },
                        ) ?: return
                        if (bytes.isEmpty()) return
                        mediaArtworkCache()?.storeRemoteArtwork(url, bytes, res.header("Content-Type"))
                        if (call.isCanceled() || !isAliveForUpdates() || url != currentCoverUrl) return
                        val bitmap = decodeSampledArtwork(bytes) ?: return
                        if (call.isCanceled() || !isAliveForUpdates() || url != currentCoverUrl) return
                        postToMain {
                            applyFetchedArtwork(url, bitmap)
                        }
                    }
                } catch (err: Exception) {
                    // Keep empty artwork on decode or stream errors
                    Log.w(TAG, "[Artwork] Failed to process artwork response (${err.javaClass.simpleName})")
                } finally {
                    activeArtworkCall.compareAndSet(call, null)
                }
                if (shouldTriggerCacheFallback && !call.isCanceled() && isAliveForUpdates() && url == currentCoverUrl) {
                    enqueueArtworkRequest(
                        url = url,
                        cacheOnly = true,
                        allowCacheFallback = false,
                    )
                }
            }
        })
    }

    private fun resolveCurrentTrackArtworkUri(): String {
        val rawCover = currentCoverUrl.trim()
        if (rawCover.isEmpty()) {
            publishedMetadataArtworkUri.set(null)
            return ""
        }
        val persistedCover = if (isInlineArtworkDataUrl(rawCover)) {
            recentPlaybackStore()?.load()?.recentTrack
                ?.takeIf { it.mediaId == currentMediaId }
                ?.coverUrl
                ?.trim()
                .orEmpty()
        } else {
            rawCover
        }
        if (persistedCover.isEmpty()) {
            publishedMetadataArtworkUri.set(null)
            return ""
        }
        val track = RecentPlaybackTrack(
            mediaId = currentMediaId,
            title = currentTitle,
            artist = currentArtist,
            album = currentAlbum,
            coverUrl = persistedCover,
        )
        val uriSink = LinkedHashSet<Uri>()
        val resolved = resolveBrowseIconUriForTrack(
            track = track,
            allowedPackages = resolveAllowedBrowseGrantPackages(
                clientPackageName = null,
                includeTrustedMediaControlPackages = true,
            ),
            iconUriCache = null,
            resolvedUriSink = uriSink,
        )
        publishedMetadataArtworkUri.set(uriSink.firstOrNull())
        return resolved
    }

    internal fun buildMediaMetadataSpec(): MediaMetadataSpec {
        val artworkUri = resolveCurrentTrackArtworkUri()
        return MediaMetadataSpec(
            title = currentTitle,
            artist = currentArtist,
            album = currentAlbum,
            durationMs = durationMs,
            hasArtwork = currentArtwork != null,
            mediaId = currentMediaId,
            displayTitle = currentTitle,
            displaySubtitle = currentArtist.ifBlank { currentAlbum },
            hasArt = currentArtwork != null,
            artworkUri = artworkUri,
        )
    }

    internal fun buildMediaMetadata(
        spec: MediaMetadataSpec = buildMediaMetadataSpec(),
        artwork: Bitmap? = currentArtwork,
    ): MediaMetadataCompat {
        val builder = MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, spec.title)
            .putString(MediaMetadataCompat.METADATA_KEY_DISPLAY_TITLE, spec.displayTitle)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, spec.artist)
            .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, spec.album)
            .putString(MediaMetadataCompat.METADATA_KEY_DISPLAY_SUBTITLE, spec.displaySubtitle)
        if (spec.mediaId.isNotBlank()) {
            builder.putString(MediaMetadataCompat.METADATA_KEY_MEDIA_ID, spec.mediaId)
        }
        if (spec.durationMs > 0L) {
            builder.putLong(MediaMetadataCompat.METADATA_KEY_DURATION, spec.durationMs)
        }
        if (spec.artworkUri.isNotBlank()) {
            builder.putString(MediaMetadataCompat.METADATA_KEY_ALBUM_ART_URI, spec.artworkUri)
            builder.putString(MediaMetadataCompat.METADATA_KEY_DISPLAY_ICON_URI, spec.artworkUri)
        }
        artwork?.let {
            builder.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, it)
            builder.putBitmap(MediaMetadataCompat.METADATA_KEY_ART, it)
        }
        return builder.build()
    }

    private fun updateMediaSessionMetadataIfChanged(force: Boolean = false) {
        if (!isAliveForUpdates()) return
        val spec = buildMediaMetadataSpec()
        val artIdentity = System.identityHashCode(currentArtwork)
        val signature = "$currentMediaId|$currentTitle|$currentArtist|$currentAlbum|$durationMs|$artIdentity|${spec.artworkUri}"
        if (!force && signature == lastMetadataSignature) return
        lastMetadataSignature = signature

        performSetMetadata(buildMediaMetadata(spec = spec))
    }

    internal fun buildCloseCustomAction(): PlaybackStateCompat.CustomAction =
        PlaybackStateCompat.CustomAction.Builder(
            CUSTOM_ACTION_CLOSE,
            resolveActionLabel(R.string.media_action_close, "Close"),
            R.drawable.ic_media_close,
        ).build()

    internal fun buildPlaybackState(updateTimeMs: Long = currentElapsedRealtimeMs()): PlaybackStateCompat {
        val state = when {
            isBuffering -> PlaybackStateCompat.STATE_BUFFERING
            isPlaying -> PlaybackStateCompat.STATE_PLAYING
            else -> PlaybackStateCompat.STATE_PAUSED
        }
        val speed = if (isPlaying && !isBuffering) 1.0f else 0.0f
        return PlaybackStateCompat.Builder()
            .setActions(SUPPORTED_PLAYBACK_ACTIONS)
            .setState(state, positionMs, speed, updateTimeMs)
            .setActiveQueueItemId(resolveActiveQueueItemId())
            .addCustomAction(buildCloseCustomAction())
            .build()
    }

    internal fun buildClearedPlaybackState(updateTimeMs: Long = currentElapsedRealtimeMs()): PlaybackStateCompat =
        PlaybackStateCompat.Builder()
            .setActions(0L)
            .setState(PlaybackStateCompat.STATE_NONE, PlaybackStateCompat.PLAYBACK_POSITION_UNKNOWN, 0.0f, updateTimeMs)
            .build()

    private fun updateMediaSessionState() {
        if (!isAliveForUpdates()) return
        performSetPlaybackState(buildPlaybackState())
    }

    private fun currentVisualKey(nowElapsedMs: Long = currentElapsedRealtimeMs()): MediaNotificationVisualKey =
        MediaNotificationVisualKey(
            title = currentTitle,
            artist = currentArtist,
            album = currentAlbum,
            coverUrl = currentCoverUrl,
            artworkIdentity = System.identityHashCode(currentArtwork),
            isPlaying = isPlaybackActive,
            hasDuration = durationMs > 0L,
            ongoing = resolveEffectiveOngoing(isPlaying, nowElapsedMs, transitionGraceUntilMs, isBuffering),
        )

    private fun rollbackFailedForegroundPromotion() {
        cancelPausedForegroundDetach()
        cancelTransitionGraceExpiry()
        resetBufferingLockTimer()
        transitionGraceUntilMs = 0L
        isPlaying = false
        isBuffering = false
        positionUpdatedAtElapsedMs = currentElapsedRealtimeMs()
        unregisterNoisyReceiver()
        releaseLocks()
        updateMediaSessionState()
        try {
            val pausedKey = currentVisualKey()
            performNotify(performBuildNotification())
            lastPublishedVisualKey = pausedKey
        } catch (notifyErr: Exception) {
            Log.w(TAG, "Failed to post paused notification after foreground rollback (${notifyErr.javaClass.simpleName})")
        }
        actionListener?.invoke("pause", null, null)
    }

    internal fun publishNotification(force: Boolean = false): Boolean {
        if (!isAliveForUpdates()) return false
        val nextKey = currentVisualKey()
        if (!shouldRepostNotification(isForeground, lastPublishedVisualKey, nextKey, force)) {
            return true
        }
        val notification = performBuildNotification()
        if (!isForeground) {
            val wasPlaybackActive = isPlaybackActive
            val foregroundMandatory = isForegroundPromotionMandatory(
                isPlaying = isPlaying,
                pendingForegroundStart = pendingForegroundStart,
                force = force,
                isBuffering = isBuffering,
            )
            if (!foregroundMandatory) {
                performNotify(notification)
                lastPublishedVisualKey = nextKey
                return true
            }
            try {
                performStartForeground(notification)
                isForeground = true
                pendingForegroundStart = false
                lastPublishedVisualKey = nextKey
                return true
            } catch (err: Exception) {
                if (pendingForegroundStart) {
                    Log.w(TAG, "Mandatory startForeground failed; releasing locks and stopping service", err)
                    if (wasPlaybackActive) {
                        actionListener?.invoke("pause", null, null)
                    }
                    initiateStop(satisfyPendingForeground = false)
                    return false
                } else {
                    Log.w(TAG, "Active playback startForeground failed; rolling back to paused state", err)
                    rollbackFailedForegroundPromotion()
                    return false
                }
            }
        } else {
            performNotify(notification)
            lastPublishedVisualKey = nextKey
            return true
        }
    }

    internal fun buildNotificationLayoutSpec(
        nowElapsedMs: Long = currentElapsedRealtimeMs(),
    ): MediaNotificationLayoutSpec {
        val playPauseAction = if (isPlaying) {
            MediaNotificationActionSpec(
                id = "pause",
                iconRes = android.R.drawable.ic_media_pause,
                label = resolveActionLabel(R.string.media_action_pause, "Pause"),
                intentAction = ACTION_PAUSE,
                requestCode = 2,
                deliveryMode = resolveNotificationActionDeliveryMode(ACTION_PAUSE, isForeground, sdkIntProvider),
            )
        } else {
            MediaNotificationActionSpec(
                id = "play",
                iconRes = android.R.drawable.ic_media_play,
                label = resolveActionLabel(R.string.media_action_play, "Play"),
                intentAction = ACTION_PLAY,
                requestCode = 2,
                deliveryMode = resolveNotificationActionDeliveryMode(ACTION_PLAY, isForeground, sdkIntProvider),
            )
        }
        return MediaNotificationLayoutSpec(
            actions = listOf(
                MediaNotificationActionSpec(
                    id = "previous",
                    iconRes = android.R.drawable.ic_media_previous,
                    label = resolveActionLabel(R.string.media_action_previous, "Previous"),
                    intentAction = ACTION_PREVIOUS,
                    requestCode = 1,
                    deliveryMode = resolveNotificationActionDeliveryMode(ACTION_PREVIOUS, isForeground, sdkIntProvider),
                ),
                playPauseAction,
                MediaNotificationActionSpec(
                    id = "next",
                    iconRes = android.R.drawable.ic_media_next,
                    label = resolveActionLabel(R.string.media_action_next, "Next"),
                    intentAction = ACTION_NEXT,
                    requestCode = 3,
                    deliveryMode = resolveNotificationActionDeliveryMode(ACTION_NEXT, isForeground, sdkIntProvider),
                ),
                MediaNotificationActionSpec(
                    id = "close",
                    iconRes = R.drawable.ic_media_close,
                    label = resolveActionLabel(R.string.media_action_close, "Close"),
                    intentAction = ACTION_CLOSE,
                    requestCode = 5,
                    deliveryMode = resolveNotificationActionDeliveryMode(ACTION_CLOSE, isForeground, sdkIntProvider),
                ),
            ),
            compactActionIndices = listOf(0, 1, 2),
            showCancelButton = true,
            cancelIntentAction = ACTION_CLOSE,
            deleteIntentAction = ACTION_CLOSE,
            visibility = NotificationCompat.VISIBILITY_PUBLIC,
            category = NotificationCompat.CATEGORY_TRANSPORT,
            ongoing = resolveEffectiveOngoing(isPlaying, nowElapsedMs, transitionGraceUntilMs, isBuffering),
        )
    }

    private fun buildNotification(): Notification {
        val launchIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val contentPending = PendingIntent.getActivity(
            this,
            0,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val layout = buildNotificationLayoutSpec()
        val deleteIntent = broadcastActionIntent(layout.deleteIntentAction, 4)
        val cancelIntent = broadcastActionIntent(layout.cancelIntentAction, 5)

        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(resolveNotificationSmallIcon(isPlaying))
            .setContentTitle(currentTitle)
            .setContentText(currentArtist.ifBlank { currentAlbum })
            .setSubText(currentAlbum.takeIf { it.isNotBlank() && it != currentArtist })
            .setLargeIcon(currentArtwork)
            .setContentIntent(contentPending)
            .setDeleteIntent(deleteIntent)
            .setVisibility(layout.visibility)
            .setCategory(layout.category)
            .setOnlyAlertOnce(true)
            .setOngoing(layout.ongoing)

        for (actionSpec in layout.actions) {
            builder.addAction(
                actionSpec.iconRes,
                actionSpec.label,
                notificationActionIntent(actionSpec),
            )
        }

        val mediaStyle = MediaStyle()
            .setMediaSession(mediaSession.sessionToken)
            .setShowActionsInCompactView(*layout.compactActionIndices.toIntArray())
            .setShowCancelButton(layout.showCancelButton)
            .setCancelButtonIntent(cancelIntent)

        return builder
            .setStyle(mediaStyle)
            .build()
    }

    private fun notificationActionIntent(actionSpec: MediaNotificationActionSpec): PendingIntent =
        when (actionSpec.deliveryMode) {
            NotificationActionDeliveryMode.BROADCAST ->
                broadcastActionIntent(actionSpec.intentAction, actionSpec.requestCode)
            NotificationActionDeliveryMode.FOREGROUND_SERVICE ->
                foregroundServiceActionIntent(actionSpec.intentAction, actionSpec.requestCode)
            NotificationActionDeliveryMode.SERVICE ->
                serviceActionIntent(actionSpec.intentAction, actionSpec.requestCode)
        }

    private fun foregroundServiceActionIntent(action: String, requestCode: Int): PendingIntent {
        val intent = Intent(this, MediaPlaybackService::class.java).apply {
            this.action = action
            putExtra(EXTRA_STARTED_FOREGROUND, true)
        }
        return if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) {
            PendingIntent.getForegroundService(
                this,
                requestCode,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        } else {
            PendingIntent.getService(
                this,
                requestCode,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }
    }

    private fun serviceActionIntent(action: String, requestCode: Int): PendingIntent {
        val intent = Intent(this, MediaPlaybackService::class.java).apply {
            this.action = action
        }
        return PendingIntent.getService(
            this,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    /**
     * Uses an explicit package-scoped broadcast PendingIntent handled by our in-service receiver
     * so tapping notification controls is never blocked by Android 12+ BackgroundServiceStartNotAllowedException.
     */
    private fun broadcastActionIntent(action: String, requestCode: Int): PendingIntent {
        val intent = Intent(action).apply {
            setPackage(packageName)
        }
        return PendingIntent.getBroadcast(
            this,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.O)
    internal open fun registerNotificationChannelApi26(channel: NotificationChannel) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannel(channel)
    }

    internal fun createNotificationChannel() {
        if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Folia Playback",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "Media playback controls and lockscreen artwork"
                setShowBadge(false)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            }
            registerNotificationChannelApi26(channel)
        }
    }

    internal fun resolveBrowserRoot(
        clientPackageName: String,
        clientUid: Int,
        isRecentHint: Boolean,
    ): MediaBrowserRootSpec? {
        val allowed = MediaBrowserAccessPolicy.isCallerAllowed(
            clientPackageName = clientPackageName,
            clientUid = clientUid,
            ownPackageName = ownPackageNameForBrowser(),
            ownUid = ownUidForBrowser(),
            hasPlatformSignature = hasPlatformSignatureForBrowser(clientPackageName),
        )
        if (!allowed) return null
        return if (isRecentHint) {
            MediaBrowserRootSpec(
                rootId = MediaBrowserAccessPolicy.MEDIA_ROOT_RECENT,
                isRecent = true,
            )
        } else {
            MediaBrowserRootSpec(
                rootId = MediaBrowserAccessPolicy.MEDIA_ROOT_BROWSABLE,
                isRecent = false,
            )
        }
    }

    override fun onGetRoot(
        clientPackageName: String,
        clientUid: Int,
        rootHints: Bundle?,
    ): BrowserRoot? {
        val isRecentHint = rootHints?.getBoolean(BrowserRoot.EXTRA_RECENT, false) == true
        val spec = resolveBrowserRoot(clientPackageName, clientUid, isRecentHint) ?: return null
        val trimmedPkg = clientPackageName.trim()
        if (trimmedPkg.isNotEmpty()) {
            synchronized(authorizedBrowserPackages) {
                authorizedBrowserPackages.add(trimmedPkg)
            }
            regrantPublishedArtworkUrisToPackage(trimmedPkg)
        }
        val extras = if (spec.isRecent) {
            Bundle().apply { putBoolean(BrowserRoot.EXTRA_RECENT, true) }
        } else {
            null
        }
        return BrowserRoot(spec.rootId, extras)
    }

    internal fun regrantPublishedArtworkUrisToPackage(clientPackageName: String) {
        val pkg = clientPackageName.trim()
        if (pkg.isEmpty()) return
        val urisToGrant = LinkedHashSet<Uri>()
        publishedMetadataArtworkUri.get()?.let { urisToGrant.add(it) }
        synchronized(publishedQueueArtworkUris) {
            urisToGrant.addAll(publishedQueueArtworkUris)
        }
        for (uri in urisToGrant) {
            grantArtworkUriReadPermission(pkg, uri)
        }
    }

    private fun resolveAllowedBrowseGrantPackages(
        clientPackageName: String?,
        includeTrustedMediaControlPackages: Boolean = false,
    ): Set<String> {
        val targetPackages = buildSet {
            clientPackageName?.trim()?.takeIf { it.isNotEmpty() }?.let { add(it) }
            synchronized(authorizedBrowserPackages) {
                addAll(authorizedBrowserPackages)
            }
            if (includeTrustedMediaControlPackages) {
                addAll(MediaBrowserAccessPolicy.TRUSTED_MEDIA_CONTROL_PACKAGES)
            }
        }
        if (targetPackages.isEmpty()) return emptySet()
        val ownPkg = ownPackageNameForBrowser()
        val ownUid = ownUidForBrowser()
        return buildSet {
            for (pkg in targetPackages) {
                val allowed = MediaBrowserAccessPolicy.isCallerAllowed(
                    clientPackageName = pkg,
                    clientUid = -1,
                    ownPackageName = ownPkg,
                    ownUid = ownUid,
                    hasPlatformSignature = hasPlatformSignatureForBrowser(pkg),
                )
                if (allowed) {
                    add(pkg)
                }
            }
        }
    }

    internal fun buildBrowseChildrenSpecs(
        parentId: String,
        clientPackageName: String? = null,
    ): List<BrowseMediaItemSpec> {
        val snapshot = recentPlaybackStore()?.load()
        return when (parentId) {
            MediaBrowserAccessPolicy.MEDIA_ROOT_RECENT -> {
                val track = snapshot?.recentTrack ?: return emptyList()
                val allowedPackages = resolveAllowedBrowseGrantPackages(clientPackageName)
                val iconUriCache = HashMap<String, String>()
                listOf(trackToBrowseSpec(track, allowedPackages, iconUriCache))
            }
            MediaBrowserAccessPolicy.MEDIA_ROOT_BROWSABLE -> {
                buildList {
                    if (snapshot != null) {
                        val queueCount = snapshot.queue.size
                        val trackCountFallback = if (queueCount == 1) "1 track" else "$queueCount tracks"
                        add(
                            BrowseMediaItemSpec(
                                mediaId = MediaBrowserAccessPolicy.MEDIA_NODE_RECENT,
                                title = resolveActionLabel(R.string.media_browse_recently_played, "Recently Played"),
                                subtitle = snapshot.recentTrack.title,
                                browsable = true,
                                playable = false,
                            ),
                        )
                        add(
                            BrowseMediaItemSpec(
                                mediaId = MediaBrowserAccessPolicy.MEDIA_NODE_QUEUE,
                                title = resolveActionLabel(R.string.media_queue_title, "Up Next"),
                                subtitle = resolveQuantityLabel(
                                    R.plurals.media_browse_track_count,
                                    queueCount,
                                    trackCountFallback,
                                ),
                                browsable = true,
                                playable = false,
                            ),
                        )
                    }
                }
            }
            MediaBrowserAccessPolicy.MEDIA_NODE_RECENT -> {
                val track = snapshot?.recentTrack ?: return emptyList()
                val allowedPackages = resolveAllowedBrowseGrantPackages(clientPackageName)
                val iconUriCache = HashMap<String, String>()
                listOf(trackToBrowseSpec(track, allowedPackages, iconUriCache))
            }
            MediaBrowserAccessPolicy.MEDIA_NODE_QUEUE -> {
                val items = snapshot?.queue.orEmpty()
                if (items.isEmpty()) return emptyList()
                val allowedPackages = resolveAllowedBrowseGrantPackages(clientPackageName)
                val iconUriCache = HashMap<String, String>()
                items.map { trackToBrowseSpec(it, allowedPackages, iconUriCache) }
            }
            else -> emptyList()
        }
    }

    internal fun buildBrowseChildren(
        parentId: String,
        clientPackageName: String? = null,
    ): List<MediaBrowserCompat.MediaItem> =
        buildBrowseChildrenSpecs(parentId, clientPackageName).map { spec ->
            val descBuilder = MediaDescriptionCompat.Builder()
                .setMediaId(spec.mediaId)
                .setTitle(spec.title)
                .setSubtitle(spec.subtitle)
                .setDescription(spec.description)
            if (spec.iconUri.isNotBlank()) {
                try {
                    descBuilder.setIconUri(Uri.parse(spec.iconUri))
                } catch (_: Exception) {
                    // Ignore malformed URI
                }
            }
            var flags = 0
            if (spec.browsable) flags = flags or MediaBrowserCompat.MediaItem.FLAG_BROWSABLE
            if (spec.playable) flags = flags or MediaBrowserCompat.MediaItem.FLAG_PLAYABLE
            MediaBrowserCompat.MediaItem(descBuilder.build(), flags)
        }

    internal fun resolveBrowseIconUriForTrack(
        track: RecentPlaybackTrack,
        clientPackageName: String?,
    ): String {
        val rawCover = track.coverUrl.trim()
        if (rawCover.isEmpty()) return ""
        return resolveBrowseIconUriForTrack(
            track = track,
            allowedPackages = resolveAllowedBrowseGrantPackages(
                clientPackageName = clientPackageName,
                includeTrustedMediaControlPackages = clientPackageName == null,
            ),
            iconUriCache = null,
        )
    }

    private fun resolveBrowseIconUriForTrack(
        track: RecentPlaybackTrack,
        allowedPackages: Set<String>,
        iconUriCache: MutableMap<String, String>?,
        resolvedUriSink: MutableSet<Uri>? = null,
    ): String {
        val rawCover = track.coverUrl.trim()
        if (rawCover.isEmpty()) return ""
        iconUriCache?.get(rawCover)?.let { cachedUriString ->
            if (cachedUriString.isNotBlank() && resolvedUriSink != null) {
                try {
                    resolvedUriSink.add(Uri.parse(cachedUriString))
                } catch (_: Exception) {
                    // Ignore malformed URI
                }
            }
            return cachedUriString
        }
        val cachedFile = mediaArtworkCache()?.resolveCachedFile(rawCover)
        val contentUri = cachedFile?.let { resolveArtworkContentUri(it) }
        val resolved = if (contentUri != null) {
            resolvedUriSink?.add(contentUri)
            for (pkg in allowedPackages) {
                grantArtworkUriReadPermission(pkg, contentUri)
            }
            contentUri.toString()
        } else {
            ""
        }
        iconUriCache?.put(rawCover, resolved)
        return resolved
    }

    private fun trackToBrowseSpec(
        track: RecentPlaybackTrack,
        allowedPackages: Set<String>,
        iconUriCache: MutableMap<String, String>,
    ): BrowseMediaItemSpec =
        BrowseMediaItemSpec(
            mediaId = track.mediaId,
            title = track.title,
            subtitle = track.artist.ifBlank { track.album },
            description = track.album,
            iconUri = resolveBrowseIconUriForTrack(track, allowedPackages, iconUriCache),
            browsable = false,
            playable = true,
        )

    internal open fun resolveCurrentBrowserPackageName(): String? = try {
        currentBrowserInfo?.packageName
    } catch (_: Exception) {
        null
    }

    override fun onLoadChildren(
        parentId: String,
        result: Result<MutableList<MediaBrowserCompat.MediaItem>>,
    ) {
        val callerPkg = resolveCurrentBrowserPackageName()
        result.detach()
        val delivered = AtomicBoolean(false)
        fun deliverOnce(items: MutableList<MediaBrowserCompat.MediaItem>) {
            if (!delivered.compareAndSet(false, true)) return
            try {
                result.sendResult(items)
            } catch (err: Exception) {
                Log.w(TAG, "[MediaBrowser] Failed to deliver browse children for $parentId (${err.javaClass.simpleName})")
            }
        }
        if (isDestroyed) {
            deliverOnce(mutableListOf())
            return
        }
        try {
            submitBrowseLoadTask(Runnable {
                if (isDestroyed || Thread.currentThread().isInterrupted) {
                    deliverOnce(mutableListOf())
                    return@Runnable
                }
                val items = try {
                    buildBrowseChildren(parentId, callerPkg).toMutableList()
                } catch (err: Exception) {
                    Log.w(TAG, "[MediaBrowser] Failed to build browse children for $parentId (${err.javaClass.simpleName})")
                    mutableListOf()
                }
                deliverOnce(items)
            })
        } catch (err: RejectedExecutionException) {
            Log.w(TAG, "[MediaBrowser] Browse load task rejected by executor (${err.javaClass.simpleName})")
            deliverOnce(mutableListOf())
        } catch (err: Exception) {
            Log.w(TAG, "[MediaBrowser] Failed to schedule browse load task (${err.javaClass.simpleName})")
            deliverOnce(mutableListOf())
        }
    }

    internal fun stopForegroundAndRelease() {
        mediaButtonClickStateMachine.cancel()
        cancelPausedForegroundDetach()
        cancelTransitionGraceExpiry()
        cancelColdStartResumeTimeout()
        resetBufferingLockTimer()
        transitionGraceUntilMs = 0L
        isPlaying = false
        isBuffering = false
        positionUpdatedAtElapsedMs = 0L
        currentCoverUrl = ""
        currentArtwork = null
        cancelActiveArtworkCall()
        lastPublishedVisualKey = null
        lastMetadataSignature = null
        clearMainCallbacks()
        unregisterNoisyReceiver()
        releaseLocks()
        if (isForeground) {
            performStopForeground()
            isForeground = false
        } else {
            performCancelNotification()
        }
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        if (isPlaybackActive && isForeground) {
            // Respect android:stopWithTask="false" while active foreground playback is running.
            // Final cleanup occurs when the host Activity is actually destroyed via dispatchClear().
            super.onTaskRemoved(rootIntent)
            return
        }
        // When paused, idle, or unprotected, synchronize WebView <audio> shutdown before stopping
        // the service, while preserving RecentPlaybackStore for Android 11+ EXTRA_RECENT resumption.
        actionListener?.invoke("close", null, null)
        initiateStop(satisfyPendingForeground = true)
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        isDestroyed = true
        isStopping = true
        mediaButtonClickStateMachine.cancel()
        cancelPausedForegroundDetach()
        cancelTransitionGraceExpiry()
        cancelColdStartResumeTimeout()
        cancelActiveArtworkCall()
        cancelQueueArtworkPrefetches()
        if (activeInstance === this) {
            activeInstance = null
        }
        pendingForegroundStart = false
        pendingServiceStart = false
        clearPendingColdStartQueue()
        unregisterControlActionReceiver()
        audioInterruptionObserver?.stop()
        audioInterruptionObserver = null
        stopForegroundAndRelease()
        if (::mediaSession.isInitialized) {
            mediaSession.isActive = false
            mediaSession.release()
        }
        cancelInFlightArtworkRequests()
        if (inlineArtworkExecutorLazy.isInitialized()) {
            inlineArtworkExecutorLazy.value.shutdownNow()
        }
        if (browseExecutorLazy.isInitialized()) {
            val droppedTasks = browseExecutorLazy.value.shutdownNow()
            for (dropped in droppedTasks) {
                try {
                    dropped.run()
                } catch (_: Exception) {
                    // Ignore teardown exceptions from dropped browse tasks
                }
            }
        }
        super.onDestroy()
    }
}
