package top.izuna.foliamajor.android.media

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioManager
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import android.util.Log
import android.view.KeyEvent
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.media.app.NotificationCompat.MediaStyle
import androidx.media.session.MediaButtonReceiver
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import top.izuna.foliamajor.android.Base64Compat
import top.izuna.foliamajor.android.FoliaHttpClients
import top.izuna.foliamajor.android.MainActivity
import top.izuna.foliamajor.android.R
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.URI
import java.util.Locale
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

data class MediaPlaybackStateSnapshot(
    val title: String,
    val artist: String,
    val album: String,
    val coverUrl: String,
    val isPlaying: Boolean,
    val durationMs: Long,
    val positionMs: Long,
    val closeAckGeneration: Long = 0L,
)

internal data class MediaMetadataSpec(
    val title: String,
    val artist: String,
    val album: String,
    val durationMs: Long,
    val hasArtwork: Boolean,
)

internal data class MediaNotificationActionSpec(
    val id: String,
    val iconRes: Int,
    val label: String,
    val intentAction: String,
    val requestCode: Int,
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

internal data class MediaNotificationVisualKey(
    val title: String,
    val artist: String,
    val album: String,
    val coverUrl: String,
    val artworkIdentity: Int,
    val isPlaying: Boolean,
    val hasDuration: Boolean,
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
) {
    init {
        require(leaseMs > 0L) { "leaseMs must be positive" }
        require(renewIntervalMs in 1L until leaseMs) { "renewIntervalMs must be in 1 until leaseMs" }
    }

    private var renewing: Boolean = false
    private var renewScheduled: Boolean = false
    private var lastAcquiredAtElapsedMs: Long = Long.MIN_VALUE

    internal val renewRunnable: Runnable = Runnable { onRenewTick() }

    val isRenewalScheduled: Boolean
        get() = renewScheduled

    fun acquireForPlayback() {
        renewing = true
        val now = nowElapsedMs()
        val needsAcquire = !handle.isHeld ||
            lastAcquiredAtElapsedMs == Long.MIN_VALUE ||
            (now - lastAcquiredAtElapsedMs) >= renewIntervalMs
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
        val needsAcquire = !handle.isHeld ||
            lastAcquiredAtElapsedMs == Long.MIN_VALUE ||
            (now - lastAcquiredAtElapsedMs) >= renewIntervalMs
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
        if (!renewing || !shouldKeepRenewing()) {
            renewing = false
            cancelRenew()
            return
        }
        acquireLease(nowElapsedMs())
        rescheduleRenew()
    }

    fun release() {
        renewing = false
        cancelRenew()
        lastAcquiredAtElapsedMs = Long.MIN_VALUE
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
open class MediaPlaybackService : Service() {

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
        const val EXTRA_DURATION_MS = "durationMs"
        const val EXTRA_POSITION_MS = "positionMs"
        const val EXTRA_CLOSE_ACK_GENERATION = "closeAckGeneration"
        const val EXTRA_STARTED_FOREGROUND = "startedForeground"

        /**
         * Keep WakeLock/WifiLock held briefly after playback transitions to paused/loading so
         * background auto-advance, URL refresh, and buffering never lose CPU/Wi-Fi mid-switch.
         */
        const val LOCK_RELEASE_GRACE_MS = 15_000L

        /**
         * Bounded single lease duration for `PARTIAL_WAKE_LOCK`; renewed periodically before
         * expiry while playback continues so long screen-off sessions never stall in Doze.
         */
        const val WAKE_LOCK_LEASE_MS = 10 * 60 * 1000L

        /**
         * Renewal interval for `PARTIAL_WAKE_LOCK` during active playback (leaves a 2-minute
         * safety margin before `WAKE_LOCK_LEASE_MS` elapses).
         */
        const val WAKE_LOCK_RENEW_INTERVAL_MS = 8 * 60 * 1000L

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
                PlaybackStateCompat.ACTION_SEEK_TO or
                PlaybackStateCompat.ACTION_STOP

        /**
         * All playback runs inside Chromium WebView `<audio>`, whose AudioFocusDelegate already owns
         * Android audio focus. Keeping this false prevents same-UID audio-focus self-eviction.
         */
        const val MANAGES_NATIVE_AUDIO_FOCUS = false

        @Volatile
        var actionListener: ((action: String, positionMs: Long?) -> Unit)? = null

        @Volatile
        internal var activeInstance: MediaPlaybackService? = null

        @Volatile
        internal var pendingForegroundStart: Boolean = false

        @Volatile
        internal var pendingServiceStart: Boolean = false

        private val closeGeneration = AtomicLong(0L)

        @Volatile
        internal var dismissedByUser: Boolean = false

        internal fun currentCloseGeneration(): Long = closeGeneration.get()

        internal fun resetCloseDismissal() {
            dismissedByUser = false
        }

        internal fun shouldSuppressStateUpdate(
            dismissed: Boolean,
            activeCloseGeneration: Long,
            state: MediaPlaybackStateSnapshot,
        ): Boolean {
            if (!dismissed) return false
            if (!state.isPlaying) return true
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
        ): Boolean = isPlaying || nowElapsedMs < transitionGraceUntilMs

        internal fun isForegroundPromotionMandatory(
            isPlaying: Boolean,
            pendingForegroundStart: Boolean,
            force: Boolean,
        ): Boolean = isPlaying || pendingForegroundStart || force

        internal fun resolveNotificationSmallIcon(isPlaying: Boolean): Int =
            if (isPlaying) android.R.drawable.ic_media_play else android.R.drawable.ic_media_pause

        /**
         * Applies a media state update directly to the running in-process service when alive
         * (avoiding Android 12+ BackgroundServiceStartNotAllowedException on background pause/track
         * transitions), and falls back to starting the service when it is not yet running.
         */
        fun dispatchStateUpdate(context: Context, state: MediaPlaybackStateSnapshot): Boolean {
            if (shouldSuppressStateUpdate(dismissedByUser, closeGeneration.get(), state)) {
                return false
            }
            if (dismissedByUser) {
                dismissedByUser = false
            }
            val running = activeInstance
            if (running != null && running.isAliveForUpdates()) {
                running.postStateUpdate(state)
                return true
            }
            val intentCoverUrl = if (state.coverUrl.length <= MAX_INLINE_ARTWORK_BASE64_CHARS + 64) {
                state.coverUrl
            } else {
                ""
            }
            val intent = Intent(context, MediaPlaybackService::class.java).apply {
                action = ACTION_UPDATE
                putExtra(EXTRA_TITLE, state.title)
                putExtra(EXTRA_ARTIST, state.artist)
                putExtra(EXTRA_ALBUM, state.album)
                putExtra(EXTRA_COVER_URL, intentCoverUrl)
                putExtra(EXTRA_IS_PLAYING, state.isPlaying)
                putExtra(EXTRA_DURATION_MS, state.durationMs)
                putExtra(EXTRA_POSITION_MS, state.positionMs)
                putExtra(EXTRA_CLOSE_ACK_GENERATION, state.closeAckGeneration)
            }
            return try {
                if (state.isPlaying && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    intent.putExtra(EXTRA_STARTED_FOREGROUND, true)
                    pendingForegroundStart = true
                    ContextCompat.startForegroundService(context, intent)
                } else {
                    pendingServiceStart = true
                    context.startService(intent)
                }
                true
            } catch (err: IllegalStateException) {
                pendingForegroundStart = false
                pendingServiceStart = false
                Log.w(TAG, "Deferred starting MediaPlaybackService from restricted background state", err)
                false
            }
        }

        fun dispatchClear(context: Context?) {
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
         * Called from MainActivity.onStop before the Activity finishes leaving foreground so any
         * active playback session is guaranteed to hold foreground priority before backgrounding.
         */
        fun ensureForegroundForBackground() {
            val running = activeInstance ?: return
            if (!running.isAliveForUpdates()) return
            val promote = Runnable {
                if (running.isAliveForUpdates() && !dismissedByUser && running.isPlaying && !running.isForeground) {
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
                if (running.isAliveForUpdates() && !dismissedByUser && (running.isForeground || running.isPlaying)) {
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
    @Volatile
    internal var currentCoverUrl: String = ""
    @Volatile
    internal var currentArtwork: Bitmap? = null
    @Volatile
    internal var isPlaying: Boolean = false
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
    private var transitionGraceUntilMs: Long = 0L
    private var noisyReceiverRegistered: Boolean = false
    private var controlReceiverRegistered: Boolean = false
    private var lastPublishedVisualKey: MediaNotificationVisualKey? = null
    private var lastMetadataSignature: String? = null

    private val mainHandler = Handler(Looper.getMainLooper())
    private val wakeLockController by lazy {
        PlaybackWakeLockController(
            handle = object : WakeLockHandle {
                override val isHeld: Boolean
                    get() = wakeLock?.isHeld == true

                override fun acquire(timeoutMs: Long) {
                    wakeLock?.acquire(timeoutMs)
                }

                override fun release() {
                    wakeLock?.release()
                }
            },
            scheduler = object : WakeLockScheduler {
                override fun schedule(delayMs: Long, task: Runnable) {
                    mainHandler.postDelayed(task, delayMs)
                }

                override fun cancel(task: Runnable) {
                    mainHandler.removeCallbacks(task)
                }
            },
            nowElapsedMs = { currentElapsedRealtimeMs() },
            shouldKeepRenewing = { isAliveForUpdates() && isPlaying },
        )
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
    private val artworkClientLazy = lazy {
        FoliaHttpClients.artworkClient(applicationContext)
    }

    internal open fun artworkCallFactory(): Call.Factory = artworkClientLazy.value

    internal open fun submitInlineArtworkDecodeTask(task: Runnable): Future<*>? =
        inlineArtworkExecutorLazy.value.submit(task)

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

    private val deferredLockReleaseRunnable = Runnable {
        if (!isPlaying) {
            releaseLocks()
        }
    }

    private val noisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY && isPlaying) {
                handleControlAction("pause")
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
        initLocks()
        registerControlActionReceiver()
    }

    internal fun mediaButtonReceiverClass(): Class<MediaButtonReceiver> = MediaButtonReceiver::class.java

    internal fun createMediaButtonReceiverComponent(): ComponentName =
        ComponentName(this, mediaButtonReceiverClass())

    internal fun createMediaButtonPendingIntent(
        mbrComponent: ComponentName = createMediaButtonReceiverComponent(),
    ): PendingIntent {
        val mediaButtonIntent = Intent(Intent.ACTION_MEDIA_BUTTON).apply {
            component = mbrComponent
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                PendingIntent.FLAG_MUTABLE
            } else {
                0
            }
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

            override fun onSeekTo(pos: Long) {
                handleControlAction("seekTo", pos)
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
                if (keyPress != null && keyPress.action == KeyEvent.ACTION_DOWN && keyPress.repeatCount == 0) {
                    val mapped = resolveMediaButtonAction(keyPress.keyCode, isPlaying)
                    if (mapped != null) {
                        handleControlAction(mapped)
                        return true
                    }
                }
                return super.onMediaButtonEvent(mediaButtonEvent)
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

    private fun extractMediaKeyEvent(intent: Intent?): KeyEvent? {
        if (intent == null) return null
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT, KeyEvent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT)
        }
    }

    private fun initLocks() {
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
            val wifiManager = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            val lockMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                WifiManager.WIFI_MODE_FULL_LOW_LATENCY
            } else {
                @Suppress("DEPRECATION")
                WifiManager.WIFI_MODE_FULL_HIGH_PERF
            }
            wifiLock = wifiManager?.createWifiLock(lockMode, "Folia::PlaybackWifiLock")?.apply {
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

    internal open fun postToMain(runnable: Runnable) {
        mainHandler.post(runnable)
    }

    internal open fun clearMainCallbacks() {
        mainHandler.removeCallbacksAndMessages(null)
    }

    internal open fun performStartForeground(notification: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    internal open fun performStopForeground() {
        stopForeground(STOP_FOREGROUND_REMOVE)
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

    internal fun handleControlAction(rawAction: String, requestedPosMs: Long? = null) {
        if (!isAliveForUpdates()) return
        val listener = actionListener
        if (listener == null) {
            if (rawAction == "close") {
                closeGeneration.incrementAndGet()
                dismissedByUser = true
                transitionGraceUntilMs = 0L
                isPlaying = false
                positionUpdatedAtElapsedMs = currentElapsedRealtimeMs()
                performSetPlaybackState(buildClearedPlaybackState())
                performSetMediaSessionActive(false)
            }
            initiateStop(satisfyPendingForeground = true)
            return
        }
        when (rawAction) {
            "toggle" -> handleControlAction(if (isPlaying) "pause" else "play")
            "play" -> {
                performSetMediaSessionActive(true)
                transitionGraceUntilMs = 0L
                isPlaying = true
                positionUpdatedAtElapsedMs = currentElapsedRealtimeMs()
                syncPlaybackLocks(playing = true)
                updateMediaSessionState()
                publishNotification()
                listener.invoke("play", null)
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
                transitionGraceUntilMs = 0L
                isPlaying = false
                syncPlaybackLocks(playing = false)
                updateMediaSessionState()
                publishNotification()
                listener.invoke("pause", null)
            }
            "next", "previous" -> {
                performSetMediaSessionActive(true)
                transitionGraceUntilMs = currentElapsedRealtimeMs() + TRANSITION_ONGOING_GRACE_MS
                holdLocksForTransition()
                listener.invoke(rawAction, null)
            }
            "seekTo" -> {
                val clamped = clampSeekPosition(requestedPosMs ?: 0L, durationMs)
                positionMs = clamped
                positionUpdatedAtElapsedMs = currentElapsedRealtimeMs()
                updateMediaSessionState()
                listener.invoke("seekTo", clamped)
            }
            "close" -> {
                closeGeneration.incrementAndGet()
                dismissedByUser = true
                transitionGraceUntilMs = 0L
                isPlaying = false
                positionUpdatedAtElapsedMs = currentElapsedRealtimeMs()
                performSetPlaybackState(buildClearedPlaybackState())
                performSetMediaSessionActive(false)
                listener.invoke("close", null)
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

        val coverChanged = cleanCoverUrl != currentCoverUrl
        currentTitle = cleanTitle
        currentArtist = cleanArtist
        currentAlbum = cleanAlbum
        isPlaying = state.isPlaying
        durationMs = dur
        positionMs = pos
        positionUpdatedAtElapsedMs = currentElapsedRealtimeMs()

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
        syncPlaybackLocks(state.isPlaying)
        updateMediaSessionMetadataIfChanged()
        updateMediaSessionState()
        publishNotification()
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
                initiateStop(satisfyPendingForeground = true)
                return START_NOT_STICKY
            }
            ACTION_UPDATE -> {
                val snapshot = MediaPlaybackStateSnapshot(
                    title = intent.getStringExtra(EXTRA_TITLE)?.ifBlank { "Folia" } ?: "Folia",
                    artist = intent.getStringExtra(EXTRA_ARTIST).orEmpty(),
                    album = intent.getStringExtra(EXTRA_ALBUM).orEmpty(),
                    coverUrl = intent.getStringExtra(EXTRA_COVER_URL).orEmpty(),
                    isPlaying = intent.getBooleanExtra(EXTRA_IS_PLAYING, false),
                    durationMs = intent.getLongExtra(EXTRA_DURATION_MS, 0L).coerceAtLeast(0L),
                    positionMs = intent.getLongExtra(EXTRA_POSITION_MS, 0L).coerceAtLeast(0L),
                    closeAckGeneration = intent.getLongExtra(EXTRA_CLOSE_ACK_GENERATION, 0L).coerceAtLeast(0L),
                )
                applyStateUpdate(snapshot)
            }
            Intent.ACTION_MEDIA_BUTTON -> {
                val keyPress = extractMediaKeyPress(intent)
                if (keyPress != null && keyPress.action == KeyEvent.ACTION_DOWN && keyPress.repeatCount == 0) {
                    val mapped = resolveMediaButtonAction(keyPress.keyCode, isPlaying)
                    if (mapped != null) {
                        handleControlAction(mapped)
                    }
                } else if (actionListener == null && !isPlaying && isAliveForUpdates()) {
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
        mainHandler.removeCallbacks(deferredLockReleaseRunnable)
        try {
            if (isPlaying) {
                wakeLockController.acquireForPlayback()
            } else {
                wakeLockController.acquireForTransition()
            }
            if (wifiLock?.isHeld == false) wifiLock?.acquire()
        } catch (err: Exception) {
            // Ignore lock failures on restricted OEM builds
            Log.w(TAG, "[MediaPlaybackService] Failed to acquire playback locks (${err.javaClass.simpleName})")
        }
    }

    private fun holdLocksForTransition() {
        acquireLocks()
        if (!isPlaying) {
            wakeLockController.onPlaybackPaused()
            mainHandler.postDelayed(deferredLockReleaseRunnable, LOCK_RELEASE_GRACE_MS)
        }
    }

    private fun syncPlaybackLocks(playing: Boolean) {
        if (playing) {
            registerNoisyReceiver()
            acquireLocks()
        } else {
            unregisterNoisyReceiver()
            wakeLockController.onPlaybackPaused()
            mainHandler.removeCallbacks(deferredLockReleaseRunnable)
            mainHandler.postDelayed(deferredLockReleaseRunnable, LOCK_RELEASE_GRACE_MS)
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
        mainHandler.removeCallbacks(deferredLockReleaseRunnable)
        wakeLockController.release()
        try {
            if (wifiLock?.isHeld == true) wifiLock?.release()
        } catch (err: Exception) {
            Log.w(TAG, "[MediaPlaybackService] Failed to release WifiLock (${err.javaClass.simpleName})")
        }
    }

    internal fun applyFetchedArtwork(url: String, bitmap: Bitmap?) {
        if (!isAliveForUpdates() || url.isBlank() || url != currentCoverUrl) {
            return
        }
        currentArtwork = bitmap
        updateMediaSessionMetadataIfChanged(force = true)
        publishNotification()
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

    private fun fetchArtworkAsync(url: String) {
        if (!isAliveForUpdates() || url != currentCoverUrl) return
        val reqBuilder = try {
            Request.Builder()
                .url(url)
                .tag(artworkScopeTag)
                .header("User-Agent", ARTWORK_USER_AGENT)
                .header("Accept", "image/*,*/*;q=0.8")
                .apply {
                    resolveArtworkReferer(url)?.let { referer ->
                        header("Referer", referer)
                    }
                }
        } catch (err: Exception) {
            Log.w(TAG, "[Artwork] Failed to build artwork request (${err.javaClass.simpleName})")
            return
        }

        val call = artworkCallFactory().newCall(reqBuilder.build())
        activeArtworkCall.getAndSet(call)?.cancel()
        if (!isAliveForUpdates() || url != currentCoverUrl) {
            activeArtworkCall.compareAndSet(call, null)
            call.cancel()
            return
        }

        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                activeArtworkCall.compareAndSet(call, null)
                // Keep empty artwork on network errors or cancellation
                if (!call.isCanceled()) {
                    Log.w(TAG, "[Artwork] Failed to fetch artwork (${e.javaClass.simpleName})")
                }
            }

            override fun onResponse(call: Call, response: Response) {
                try {
                    response.use { res ->
                        if (call.isCanceled() || !isAliveForUpdates() || url != currentCoverUrl) return
                        if (!res.isSuccessful) return
                        val body = res.body ?: return
                        val contentLength = body.contentLength()
                        if (contentLength > MAX_ARTWORK_BYTES.toLong()) return
                        val bytes = readBoundedBytes(
                            input = body.byteStream(),
                            maxBytes = MAX_ARTWORK_BYTES,
                            shouldAbort = { call.isCanceled() || !isAliveForUpdates() || url != currentCoverUrl },
                        ) ?: return
                        if (bytes.isEmpty()) return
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
            }
        })
    }

    internal fun buildMediaMetadataSpec(): MediaMetadataSpec = MediaMetadataSpec(
        title = currentTitle,
        artist = currentArtist,
        album = currentAlbum,
        durationMs = durationMs,
        hasArtwork = currentArtwork != null,
    )

    internal fun buildMediaMetadata(
        spec: MediaMetadataSpec = buildMediaMetadataSpec(),
        artwork: Bitmap? = currentArtwork,
    ): MediaMetadataCompat {
        val builder = MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, spec.title)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, spec.artist)
            .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, spec.album)
        if (spec.durationMs > 0L) {
            builder.putLong(MediaMetadataCompat.METADATA_KEY_DURATION, spec.durationMs)
        }
        artwork?.let {
            builder.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, it)
        }
        return builder.build()
    }

    private fun updateMediaSessionMetadataIfChanged(force: Boolean = false) {
        if (!isAliveForUpdates()) return
        val artIdentity = System.identityHashCode(currentArtwork)
        val signature = "$currentTitle|$currentArtist|$currentAlbum|$durationMs|$artIdentity"
        if (!force && signature == lastMetadataSignature) return
        lastMetadataSignature = signature

        performSetMetadata(buildMediaMetadata())
    }

    internal fun buildCloseCustomAction(): PlaybackStateCompat.CustomAction =
        PlaybackStateCompat.CustomAction.Builder(
            CUSTOM_ACTION_CLOSE,
            resolveActionLabel(R.string.media_action_close, "Close"),
            R.drawable.ic_media_close,
        ).build()

    internal fun buildPlaybackState(updateTimeMs: Long = currentElapsedRealtimeMs()): PlaybackStateCompat {
        val state = if (isPlaying) PlaybackStateCompat.STATE_PLAYING else PlaybackStateCompat.STATE_PAUSED
        val speed = if (isPlaying) 1.0f else 0.0f
        return PlaybackStateCompat.Builder()
            .setActions(SUPPORTED_PLAYBACK_ACTIONS)
            .setState(state, positionMs, speed, updateTimeMs)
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

    private fun currentVisualKey(): MediaNotificationVisualKey = MediaNotificationVisualKey(
        title = currentTitle,
        artist = currentArtist,
        album = currentAlbum,
        coverUrl = currentCoverUrl,
        artworkIdentity = System.identityHashCode(currentArtwork),
        isPlaying = isPlaying,
        hasDuration = durationMs > 0L,
    )

    internal fun publishNotification(force: Boolean = false) {
        if (!isAliveForUpdates()) return
        val nextKey = currentVisualKey()
        if (!shouldRepostNotification(isForeground, lastPublishedVisualKey, nextKey, force)) {
            return
        }
        val notification = performBuildNotification()
        if (!isForeground) {
            val foregroundMandatory = isForegroundPromotionMandatory(
                isPlaying = isPlaying,
                pendingForegroundStart = pendingForegroundStart,
                force = force,
            )
            try {
                performStartForeground(notification)
                isForeground = true
                pendingForegroundStart = false
                lastPublishedVisualKey = nextKey
            } catch (err: Exception) {
                if (foregroundMandatory) {
                    Log.w(TAG, "Mandatory startForeground failed; releasing locks and stopping service", err)
                    initiateStop(satisfyPendingForeground = false)
                } else {
                    Log.w(TAG, "startForeground fell back to NotificationManager.notify", err)
                    performNotify(notification)
                    lastPublishedVisualKey = nextKey
                }
            }
        } else {
            performNotify(notification)
            lastPublishedVisualKey = nextKey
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
            )
        } else {
            MediaNotificationActionSpec(
                id = "play",
                iconRes = android.R.drawable.ic_media_play,
                label = resolveActionLabel(R.string.media_action_play, "Play"),
                intentAction = ACTION_PLAY,
                requestCode = 2,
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
                ),
                playPauseAction,
                MediaNotificationActionSpec(
                    id = "next",
                    iconRes = android.R.drawable.ic_media_next,
                    label = resolveActionLabel(R.string.media_action_next, "Next"),
                    intentAction = ACTION_NEXT,
                    requestCode = 3,
                ),
                MediaNotificationActionSpec(
                    id = "close",
                    iconRes = R.drawable.ic_media_close,
                    label = resolveActionLabel(R.string.media_action_close, "Close"),
                    intentAction = ACTION_CLOSE,
                    requestCode = 5,
                ),
            ),
            compactActionIndices = listOf(0, 1, 2),
            showCancelButton = true,
            cancelIntentAction = ACTION_CLOSE,
            deleteIntentAction = ACTION_CLOSE,
            visibility = NotificationCompat.VISIBILITY_PUBLIC,
            category = NotificationCompat.CATEGORY_TRANSPORT,
            ongoing = resolveEffectiveOngoing(isPlaying, nowElapsedMs, transitionGraceUntilMs),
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
                broadcastActionIntent(actionSpec.intentAction, actionSpec.requestCode),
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

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Folia Playback",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "Media playback controls and lockscreen artwork"
                setShowBadge(false)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            }
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.createNotificationChannel(channel)
        }
    }

    internal fun stopForegroundAndRelease() {
        transitionGraceUntilMs = 0L
        isPlaying = false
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
        initiateStop(satisfyPendingForeground = true)
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        isDestroyed = true
        isStopping = true
        cancelActiveArtworkCall()
        if (activeInstance === this) {
            activeInstance = null
        }
        pendingForegroundStart = false
        pendingServiceStart = false
        unregisterControlActionReceiver()
        stopForegroundAndRelease()
        if (::mediaSession.isInitialized) {
            mediaSession.isActive = false
            mediaSession.release()
        }
        cancelInFlightArtworkRequests()
        if (inlineArtworkExecutorLazy.isInitialized()) {
            inlineArtworkExecutorLazy.value.shutdownNow()
        }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
