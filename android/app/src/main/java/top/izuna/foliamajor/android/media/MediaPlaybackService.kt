package top.izuna.foliamajor.android.media

import android.app.AlarmManager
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
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import android.util.Log
import android.view.KeyEvent
import android.view.ViewConfiguration
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.content.edit
import androidx.media.MediaBrowserServiceCompat
import androidx.media.session.MediaButtonReceiver
import okhttp3.Call
import top.izuna.foliamajor.android.AndroidNativeLogger
import top.izuna.foliamajor.android.DEFAULT_SDK_INT_PROVIDER
import top.izuna.foliamajor.android.FoliaHttpClients
import top.izuna.foliamajor.android.MainActivity
import top.izuna.foliamajor.android.R
import top.izuna.foliamajor.android.SdkIntProvider
import top.izuna.foliamajor.android.isAtLeastSdk
import top.izuna.foliamajor.android.local.AndroidLocalCoverStore
import java.io.File
import java.io.InputStream
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ExecutorService
import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

internal interface InternalCommandTokenStorage {
    fun read(): String?
    fun write(token: String)
}

internal class SharedPrefsInternalCommandTokenStorage(context: Context) : InternalCommandTokenStorage {
    private val prefs = (context.applicationContext ?: context).getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    override fun read(): String? = prefs?.getString(KEY_TOKEN, null)

    override fun write(token: String) {
        prefs?.edit { putString(KEY_TOKEN, token) }
    }

    companion object {
        private const val PREFS_NAME = "folia_media_command_auth"
        private const val KEY_TOKEN = "internal_command_token_v1"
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
        const val ACTION_SLEEP_TIMER_EXPIRED = "top.izuna.foliamajor.android.action.SLEEP_TIMER_EXPIRED"
        const val CUSTOM_ACTION_CLOSE = "top.izuna.foliamajor.android.custom_action.CLOSE"
        const val EXTRA_SLEEP_TIMER_TOKEN = "sleepTimerToken"
        internal const val SLEEP_TIMER_ALARM_REQUEST_CODE = 4102

        const val EXTRA_TITLE = "title"
        const val EXTRA_ARTIST = "artist"
        const val EXTRA_ALBUM = "album"
        const val EXTRA_COVER_URL = "coverUrl"
        const val EXTRA_COVER_PROVIDED = "coverProvided"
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
        const val EXTRA_REPEAT_MODE = "repeatMode"
        const val EXTRA_SHUFFLE_MODE = "shuffleMode"
        const val EXTRA_PENDING_NETWORK_RECOVERY = "pendingNetworkRecovery"
        internal const val EXTRA_INTERNAL_COMMAND_TOKEN = "folia_internal_command_token"
        private const val INTERNAL_COMMAND_TOKEN_BYTE_LENGTH = 32
        private const val HEX_DIGITS = "0123456789abcdef"

        const val REPEAT_MODE_OFF = "off"
        const val REPEAT_MODE_ALL = "all"
        const val REPEAT_MODE_ONE = "one"
        const val SHUFFLE_MODE_NONE = "none"
        const val SHUFFLE_MODE_ALL = "all"

        internal const val MAX_COLD_START_QUEUE_JSON_BYTES = 32 * 1024
        internal const val QUEUE_ARTWORK_PREFETCH_WINDOW_RADIUS = MediaArtworkLoader.QUEUE_ARTWORK_PREFETCH_WINDOW_RADIUS
        internal const val MAX_QUEUE_ARTWORK_PREFETCH_ITEMS = MediaArtworkLoader.MAX_QUEUE_ARTWORK_PREFETCH_ITEMS
        internal const val MAX_CONCURRENT_QUEUE_PREFETCH_CALLS = MediaArtworkLoader.MAX_CONCURRENT_QUEUE_PREFETCH_CALLS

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
         * Watchdog timeout waiting for frontend state confirmation after optimistic external play
         * promotion so failed/unresponsive WebView starts roll back to PAUSED and release locks.
         */
        const val OPTIMISTIC_PLAY_CONFIRM_TIMEOUT_MS = 8_000L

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

        /**
         * Bounded transition grace window for asynchronous cross-source voice search resolution
         * (`onPlayFromSearch`) so screen-off/detached voice requests stay promoted until playback starts.
         */
        const val VOICE_SEARCH_TRANSITION_GRACE_MS = 15_000L

        /**
         * Bounded foreground retention cap while waiting for network recovery after an offline drop.
         * Power locks still release on `LOCK_RELEASE_GRACE_MS` (15s), while lightweight FGS attachment
         * remains available up to this cap so passive network restoration can resume without FGS exceptions.
         */
        const val NETWORK_RECOVERY_FOREGROUND_GRACE_MS = 10 * 60 * 1000L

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
                PlaybackStateCompat.ACTION_SET_REPEAT_MODE or
                PlaybackStateCompat.ACTION_SET_SHUFFLE_MODE or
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
        internal var modeActionListener: ((action: String, mode: String) -> Unit)? = null

        @Volatile
        var audioInterruptionListener: ((event: AudioInterruptionEvent) -> Unit)? = null

        @Volatile
        var sleepTimerExpiredListener: ((event: SleepTimerExpiredEvent) -> Unit)? = null

        @Volatile
        internal var pendingSleepTimerSpec: SleepTimerSpec? = null

        @Volatile
        internal var activeInstance: MediaPlaybackService? = null

        internal fun currentAudioInterruptionEvent(): AudioInterruptionEvent =
            activeInstance?.currentAudioInterruptionEventInternal() ?: AudioInterruptionEvent()

        @Volatile
        internal var pendingForegroundStart: Boolean = false

        @Volatile
        internal var pendingServiceStart: Boolean = false

        @Volatile
        internal var pendingClear: Boolean = false

        @Volatile
        internal var pendingResumeCommand: PendingResumeCommand? = null

        @Volatile
        internal var frontendBridgeReady: Boolean = false

        private val closeGeneration = AtomicLong(0L)
        private val audioInterruptionGeneration = AtomicLong(0L)
        private val coldStartQueueTokenSeq = AtomicLong(0L)
        private val pendingColdStartQueue = AtomicReference<PendingColdStartQueueHandoff?>(null)
        private val internalCommandTokenLock = Any()

        @Volatile
        private var cachedInternalCommandToken: String? = null

        @Volatile
        private var cachedInternalCommandTokenBytes: ByteArray? = null

        @Volatile
        private var internalCommandTokenLoadedFromStorage: Boolean = false

        @Volatile
        internal var internalCommandTokenStorageOverride: InternalCommandTokenStorage? = null

        private const val INTERNAL_COMMAND_TOKEN_HEX_LENGTH = INTERNAL_COMMAND_TOKEN_BYTE_LENGTH * 2

        /** 使用加密安全随机数生成 32 字节内部控制令牌（十六进制编码）。 */
        private fun generateInternalCommandToken(): String {
            val bytes = ByteArray(INTERNAL_COMMAND_TOKEN_BYTE_LENGTH)
            SecureRandom().nextBytes(bytes)
            val hex = CharArray(bytes.size * 2)
            for (i in bytes.indices) {
                val value = bytes[i].toInt() and 0xFF
                hex[i * 2] = HEX_DIGITS[value ushr 4]
                hex[i * 2 + 1] = HEX_DIGITS[value and 0x0F]
            }
            return String(hex)
        }

        private fun isValidInternalCommandTokenFormat(raw: String?): Boolean =
            raw != null &&
                raw.length == INTERNAL_COMMAND_TOKEN_HEX_LENGTH &&
                raw.all { it in '0'..'9' || it in 'a'..'f' }

        private fun resolveTokenStorage(context: Context?): InternalCommandTokenStorage? {
            internalCommandTokenStorageOverride?.let { return it }
            val ctx = context ?: return null
            return try {
                SharedPrefsInternalCommandTokenStorage(ctx)
            } catch (err: Exception) {
                Log.w(TAG, "[MediaPlaybackService] Failed to open command token storage (${err.javaClass.simpleName})")
                null
            }
        }

        private fun cacheInternalCommandTokenLocked(token: String, loadedFromStorage: Boolean): String {
            cachedInternalCommandToken = token
            cachedInternalCommandTokenBytes = token.toByteArray(StandardCharsets.UTF_8)
            if (loadedFromStorage) {
                internalCommandTokenLoadedFromStorage = true
            }
            return token
        }

        private fun canReuseCachedInternalCommandToken(cached: String?, context: Context?): Boolean {
            if (cached == null) return false
            if (internalCommandTokenLoadedFromStorage) return true
            return context == null && internalCommandTokenStorageOverride == null
        }

        internal fun resolveInternalCommandToken(context: Context? = null): String {
            val cached = cachedInternalCommandToken
            if (cached != null && canReuseCachedInternalCommandToken(cached, context)) {
                return cached
            }
            return synchronized(internalCommandTokenLock) {
                val rechecked = cachedInternalCommandToken
                if (rechecked != null && canReuseCachedInternalCommandToken(rechecked, context)) {
                    return@synchronized rechecked
                }
                val storage = resolveTokenStorage(context)
                if (storage != null) {
                    val persisted = try {
                        storage.read()
                    } catch (err: Exception) {
                        Log.w(TAG, "[MediaPlaybackService] Failed to read persisted command token (${err.javaClass.simpleName})")
                        null
                    }
                    if (isValidInternalCommandTokenFormat(persisted) && persisted != null) {
                        return@synchronized cacheInternalCommandTokenLocked(persisted, loadedFromStorage = true)
                    }
                    val token = rechecked ?: generateInternalCommandToken()
                    try {
                        storage.write(token)
                    } catch (err: Exception) {
                        Log.w(TAG, "[MediaPlaybackService] Failed to persist command token (${err.javaClass.simpleName})")
                    }
                    return@synchronized cacheInternalCommandTokenLocked(token, loadedFromStorage = true)
                }
                val fallback = rechecked ?: generateInternalCommandToken()
                cacheInternalCommandTokenLocked(fallback, loadedFromStorage = false)
            }
        }

        internal fun resetInternalCommandTokenCacheForTest(storageOverride: InternalCommandTokenStorage? = null) {
            synchronized(internalCommandTokenLock) {
                cachedInternalCommandToken = null
                cachedInternalCommandTokenBytes = null
                internalCommandTokenLoadedFromStorage = false
                internalCommandTokenStorageOverride = storageOverride
            }
        }

        /** 为进程内发往 MediaPlaybackService 的合法 Intent 附加当前应用私有控制令牌。 */
        internal fun attachInternalCommandToken(intent: Intent, context: Context? = null): Intent = intent.apply {
            putExtra(EXTRA_INTERNAL_COMMAND_TOKEN, resolveInternalCommandToken(context))
        }

        /** 使用常量时间比较校验 Intent 是否携带合法的内部控制令牌。 */
        internal fun hasValidInternalCommandToken(intent: Intent?, context: Context? = null): Boolean {
            if (intent == null) return false
            val provided = try {
                intent.getStringExtra(EXTRA_INTERNAL_COMMAND_TOKEN)
            } catch (err: Exception) {
                Log.w(
                    TAG,
                    "[MediaPlaybackService] Failed to read internal command token (${err.javaClass.simpleName})",
                )
                return false
            } ?: return false
            if (provided.isEmpty()) return false
            val resolvedToken = resolveInternalCommandToken(context)
            val expectedBytes = cachedInternalCommandTokenBytes ?: resolvedToken.toByteArray(StandardCharsets.UTF_8)
            return MessageDigest.isEqual(
                expectedBytes,
                provided.toByteArray(StandardCharsets.UTF_8),
            )
        }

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

        internal fun markDismissedByUserFromReceiver() {
            closeGeneration.incrementAndGet()
            dismissedByUser = true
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
        ): String = MediaPlaybackIntentCodec.serializeBoundedQueueForIntent(queue, maxBytes)

        internal fun deserializeBoundedQueueFromIntent(rawJson: String?): List<RecentPlaybackTrack> =
            MediaPlaybackIntentCodec.deserializeBoundedQueueFromIntent(rawJson)

        internal fun shouldSuppressStateUpdate(
            dismissed: Boolean,
            activeCloseGeneration: Long,
            state: MediaPlaybackStateSnapshot,
        ): Boolean = MediaPlaybackIntentCodec.shouldSuppressStateUpdate(dismissed, activeCloseGeneration, state)

        const val MAX_ARTWORK_BYTES = MediaArtworkLoader.MAX_ARTWORK_BYTES
        const val MAX_INLINE_ARTWORK_BYTES = MediaArtworkLoader.MAX_INLINE_ARTWORK_BYTES
        const val MAX_INLINE_ARTWORK_BASE64_CHARS = MediaArtworkLoader.MAX_INLINE_ARTWORK_BASE64_CHARS

        internal fun isInlineArtworkDataUrl(url: String?): Boolean =
            MediaArtworkLoader.isInlineArtworkDataUrl(url)

        internal fun isLocalCoverAssetPath(url: String?): Boolean =
            MediaArtworkLoader.isLocalCoverAssetPath(url)

        internal fun decodeInlineArtworkDataUrl(url: String?): ByteArray? =
            MediaArtworkLoader.decodeInlineArtworkDataUrl(url)

        internal fun readBoundedBytes(
            input: InputStream,
            maxBytes: Int = MAX_ARTWORK_BYTES,
            shouldAbort: () -> Boolean = { false },
        ): ByteArray? = MediaArtworkLoader.readBoundedBytes(input, maxBytes, shouldAbort)

        fun isAllowedArtworkUrl(url: String?): Boolean =
            MediaArtworkLoader.isAllowedArtworkUrl(url)

        fun resolveControlActionFromIntentAction(intentAction: String?): String? =
            MediaPlaybackIntentCodec.resolveControlActionFromIntentAction(intentAction)

        fun resolveCustomAction(customAction: String?): String? =
            MediaPlaybackIntentCodec.resolveCustomAction(customAction)

        fun mapLoopModeToSessionRepeatMode(loopMode: String?): Int =
            MediaPlaybackIntentCodec.mapLoopModeToSessionRepeatMode(loopMode)

        fun mapSessionRepeatModeToLoopMode(repeatMode: Int): String =
            MediaPlaybackIntentCodec.mapSessionRepeatModeToLoopMode(repeatMode)

        fun normalizeSessionRepeatMode(repeatMode: Int): Int =
            MediaPlaybackIntentCodec.normalizeSessionRepeatMode(repeatMode)

        fun mapShuffleModeToSessionShuffleMode(shuffleMode: String?): Int =
            MediaPlaybackIntentCodec.mapShuffleModeToSessionShuffleMode(shuffleMode)

        fun mapShuffleEnabledToSessionShuffleMode(enabled: Boolean): Int =
            MediaPlaybackIntentCodec.mapShuffleEnabledToSessionShuffleMode(enabled)

        fun mapSessionShuffleModeToWire(shuffleMode: Int): String =
            MediaPlaybackIntentCodec.mapSessionShuffleModeToWire(shuffleMode)

        fun normalizeSessionShuffleMode(shuffleMode: Int): Int =
            MediaPlaybackIntentCodec.normalizeSessionShuffleMode(shuffleMode)

        fun resolveMediaButtonAction(keyCode: Int, currentlyPlaying: Boolean): String? =
            MediaPlaybackIntentCodec.resolveMediaButtonAction(keyCode, currentlyPlaying)

        fun clampSeekPosition(positionMs: Long, durationMs: Long): Long =
            MediaPlaybackIntentCodec.clampSeekPosition(positionMs, durationMs)

        internal fun estimateCurrentPositionMs(
            basePositionMs: Long,
            durationMs: Long,
            isPlaying: Boolean,
            lastUpdateElapsedMs: Long,
            nowElapsedMs: Long,
        ): Long = MediaPlaybackIntentCodec.estimateCurrentPositionMs(
            basePositionMs,
            durationMs,
            isPlaying,
            lastUpdateElapsedMs,
            nowElapsedMs,
        )

        internal fun shouldRepostNotification(
            isForeground: Boolean,
            previousKey: MediaNotificationVisualKey?,
            nextKey: MediaNotificationVisualKey,
            force: Boolean = false,
        ): Boolean = MediaNotificationBuilder.shouldRepostNotification(isForeground, previousKey, nextKey, force)

        fun resolveEffectiveOngoing(
            isPlaying: Boolean,
            nowElapsedMs: Long,
            transitionGraceUntilMs: Long,
            isBuffering: Boolean = false,
        ): Boolean = MediaNotificationBuilder.resolveEffectiveOngoing(isPlaying, nowElapsedMs, transitionGraceUntilMs, isBuffering)

        internal fun isForegroundPromotionMandatory(
            isPlaying: Boolean,
            pendingForegroundStart: Boolean,
            force: Boolean,
            isBuffering: Boolean = false,
            inTransitionGrace: Boolean = false,
        ): Boolean = MediaNotificationBuilder.isForegroundPromotionMandatory(
            isPlaying,
            pendingForegroundStart,
            force,
            isBuffering,
            inTransitionGrace,
        )

        internal fun resolveNotificationActionDeliveryMode(
            intentAction: String,
            isForeground: Boolean,
            sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
        ): NotificationActionDeliveryMode =
            MediaNotificationBuilder.resolveNotificationActionDeliveryMode(intentAction, isForeground, sdkIntProvider)

        internal fun resolveNotificationSmallIcon(isPlaying: Boolean): Int =
            MediaNotificationBuilder.resolveNotificationSmallIcon(isPlaying)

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
            pendingClear = false
            if (dismissedByUser) {
                dismissedByUser = false
            }
            val running = activeInstance
            if (running != null && running.isAliveForUpdates()) {
                clearPendingColdStartQueue()
                running.postStateUpdate(state)
                return true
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
            } else if (state.queueProvided) {
                clearPendingColdStartQueue()
                0L
            } else {
                0L
            }
            val serializedQueueJson = if (state.queue.isNotEmpty()) {
                serializeBoundedQueueForIntent(state.queue)
            } else {
                ""
            }
            val intent = MediaPlaybackIntentCodec.populateStateUpdateIntent(
                intent = intentFactory(context),
                state = state,
                queueToken = queueToken,
                serializedQueueJson = serializedQueueJson,
                context = context,
            )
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

        fun dispatchClear(
            context: Context?,
            intentFactory: (Context) -> Intent = { ctx ->
                Intent(ctx, MediaPlaybackService::class.java)
            },
        ) {
            clearPendingColdStartQueue()
            dispatchCancelSleepTimer(context)
            val running = activeInstance
            if (running != null && running.isAliveForUpdates()) {
                pendingClear = false
                running.postClear()
                return
            }
            if (!pendingForegroundStart && !pendingServiceStart) {
                return
            }
            pendingClear = true
            if (context == null) {
                return
            }
            val intent = intentFactory(context).apply {
                action = ACTION_CLEAR
                attachInternalCommandToken(this, context)
            }
            try {
                context.startService(intent)
            } catch (err: Exception) {
                Log.w(TAG, "[MediaPlaybackService] Failed to dispatch ACTION_CLEAR to service (${err.javaClass.simpleName})")
                pendingServiceStart = false
            }
        }

        /**
         * 调度或覆盖单活原生睡眠定时任务；若服务正在运行则挂载到活动服务，否则立即由应用级调度器注册主线程定时与 Doze 闹钟。
         */
        fun dispatchSetSleepTimer(
            deadlineWallMs: Long,
            remainingMs: Long,
            token: String,
            elapsedNowMs: Long = SystemClock.elapsedRealtime(),
            context: Context? = null,
        ): Boolean {
            val cleanToken = token.trim()
            if (cleanToken.isEmpty() || deadlineWallMs <= 0L) return false
            val clampedRemainingMs = remainingMs.coerceAtLeast(0L)
            val spec = SleepTimerSpec(
                token = cleanToken,
                deadlineWallMs = deadlineWallMs,
                triggerAtElapsedMs = elapsedNowMs + clampedRemainingMs,
            )
            pendingSleepTimerSpec = spec
            val running = activeInstance
            if (running != null && running.isAliveForUpdates()) {
                AppSleepTimerScheduler.cancel(clearPending = false, context = context)
                running.postSetSleepTimer(spec)
                return true
            }
            return AppSleepTimerScheduler.schedule(spec, context)
        }

        /** 取消当前单活原生睡眠定时任务并清除挂起规格与 Doze 闹钟。 */
        fun dispatchCancelSleepTimer(context: Context? = null) {
            pendingSleepTimerSpec = null
            AppSleepTimerScheduler.cancel(clearPending = true, context = context)
            val running = activeInstance
            if (running != null && running.isAliveForUpdates()) {
                running.postCancelSleepTimer()
            }
        }

        /** 供静态闹钟接收器在服务存活或已停止时统一路由睡眠定时唤醒事件。 */
        internal fun handleAppSleepTimerTrigger(token: String, context: Context? = null) {
            val running = activeInstance
            if (running != null && running.isAliveForUpdates()) {
                running.handleSleepTimerTrigger(token)
            } else {
                AppSleepTimerScheduler.handleTrigger(token, context)
            }
        }

        /** 由应用级睡眠定时调度器在到期时调用：暂停存活服务并向前端派发到期事件与兜底 pause。 */
        internal fun dispatchAppSleepTimerExpired(event: SleepTimerExpiredEvent, nowElapsedMs: Long) {
            val running = activeInstance
            if (running != null && running.isAliveForUpdates()) {
                running.onAppSleepTimerExpired(nowElapsedMs)
            }
            sleepTimerExpiredListener?.invoke(event)
            actionListener?.invoke("pause", null, null)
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
            return !dismissedByUser && !pendingClear && pendingForegroundStart
        }

        /**
         * Called from MainActivity.onPause (non-multi-window) and MainActivity.onStop before the
         * Activity finishes leaving foreground so any active playback session holds foreground
         * priority without blocking the main-thread transition frame.
         */
        fun ensureForegroundForBackground() {
            val running = activeInstance ?: return
            if (!running.isAliveForUpdates() || dismissedByUser) return
            if (running.isForeground || !running.isPlaybackActive) return
            running.postToMain(
                Runnable {
                    if (!running.isAliveForUpdates() || dismissedByUser) return@Runnable
                    if (running.isForeground || !running.isPlaybackActive) return@Runnable
                    running.publishNotification(force = false)
                },
            )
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
    @Volatile
    internal var transitionGraceUntilMs: Long = 0L
    @Volatile
    internal var bufferingLockStartedAtElapsedMs: Long = Long.MIN_VALUE
    @Volatile
    internal var bufferingLockTimedOut: Boolean = false
    @Volatile
    internal var awaitingOptimisticPlayConfirm: Boolean = false
    @Volatile
    internal var currentRepeatMode: Int = PlaybackStateCompat.REPEAT_MODE_NONE
    @Volatile
    internal var currentShuffleMode: Int = PlaybackStateCompat.SHUFFLE_MODE_NONE
    private var hasSyncedSessionRepeatMode: Boolean = false
    private var hasSyncedSessionShuffleMode: Boolean = false
    private var noisyReceiverRegistered: Boolean = false
    private var controlReceiverRegistered: Boolean = false
    private var lastPublishedVisualKey: MediaNotificationVisualKey? = null
    private var lastMetadataSignature: String? = null
    @Volatile
    internal var currentResolvedArtworkUri: String = ""
    private var lastAppliedQueueInputSignature: String? = null
    private var hasRecordedInitialState: Boolean = false
    @Volatile
    internal var balResumeFallbackActive: Boolean = false
    @Volatile
    internal var pendingNetworkRecoveryActive: Boolean = false
    private var networkRecoveryForegroundDeadlineElapsedMs: Long = 0L
    private var networkRecoveryForegroundTimedOut: Boolean = false
    private var activeSleepTimerAlarmIntent: PendingIntent? = null
    internal var activeSleepTimerSpec: SleepTimerSpec?
        get() = sleepTimerController.activeSpec
        set(value) {
            sleepTimerController.activeSpec = value
        }
    private var explicitlyPausedByUser: Boolean = false
    @Volatile
    internal var foregroundPromotionFallbackPromptActive: Boolean = false
    internal var currentQueueItems: List<RecentPlaybackTrack> = emptyList()
    internal val queueItemIdToMediaId = LinkedHashMap<Long, String>()

    private val mainHandler = Handler(Looper.getMainLooper())
    private val playbackPort = object : MediaPlaybackSchedulerClockPort, SleepTimerAlarmPort {
        override fun isOnMainThread(): Boolean = this@MediaPlaybackService.isOnMainThread()
        override fun postToMain(runnable: Runnable) = this@MediaPlaybackService.postToMain(runnable)
        override fun postDelayedOnMain(runnable: Runnable, delayMs: Long) =
            this@MediaPlaybackService.postDelayedOnMain(runnable, delayMs)
        override fun removeMainCallback(runnable: Runnable) = this@MediaPlaybackService.removeMainCallback(runnable)
        override fun currentElapsedRealtimeMs(): Long = this@MediaPlaybackService.currentElapsedRealtimeMs()
        override fun currentWallTimeMs(): Long = this@MediaPlaybackService.currentWallTimeMs()
        override fun currentSleepTimerWallTimeMs(): Long = this@MediaPlaybackService.currentSleepTimerWallTimeMs()
        override fun submitStateSyncTask(task: Runnable): Future<*>? =
            this@MediaPlaybackService.submitStateSyncTask(task)
        override fun scheduleInexactSleepTimerAlarm(triggerAtElapsedMs: Long, token: String) =
            this@MediaPlaybackService.scheduleInexactSleepTimerAlarm(triggerAtElapsedMs, token)
        override fun cancelInexactSleepTimerAlarm() = this@MediaPlaybackService.cancelInexactSleepTimerAlarm()
    }
    internal val sleepTimerController: SleepTimerController by lazy {
        SleepTimerController(
            schedulerClock = playbackPort,
            alarmPort = playbackPort,
            isAlive = { isAliveForUpdates() },
            onPendingSpecChanged = { spec -> pendingSleepTimerSpec = spec },
            onExpired = { event, nowElapsedMs -> handleSleepTimerExpired(event, nowElapsedMs) },
        )
    }
    internal val stateSyncCoordinator: MediaStateSyncCoordinator by lazy {
        MediaStateSyncCoordinator(
            schedulerClock = playbackPort,
            isAlive = { isAliveForUpdates() },
            recentPlaybackStore = { recentPlaybackStore() },
            buildSessionQueueIfChanged = { tracks, force, revalidateArtwork ->
                browserTreeBuilder.buildSessionQueueIfChanged(tracks, force, revalidateArtwork)
            },
            resolveCurrentTrackArtworkUri = { coverUrl, mediaId, title, artist, album, force ->
                browserTreeBuilder.resolveCurrentTrackArtworkUri(coverUrl, mediaId, title, artist, album, force)
            },
            currentResolvedArtworkUri = { currentResolvedArtworkUri },
            prefetchAdjacentQueueArtwork = { queue, activeMediaId ->
                prefetchAdjacentQueueArtwork(queue, activeMediaId)
            },
            onCommitOnMain = ::commitStateSyncResultOnMain,
            logWarn = { msg -> Log.w(TAG, msg) },
        )
    }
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
            MediaArtworkCache(
                rootCacheDir = cacheDir,
                logger = AndroidNativeLogger("MediaArtworkCache"),
            )
        } catch (_: Exception) {
            null
        }
    }
    private val localCoverStoreLazy = lazy<AndroidLocalCoverStore?> {
        try {
            val appCtx = applicationContext ?: return@lazy null
            AndroidLocalCoverStore.create(appCtx)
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
                logger = AndroidNativeLogger("RecentPlaybackStore"),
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
    private val inlineArtworkExecutorLazy = lazy<ExecutorService> {
        createSingleDaemonExecutor("folia-media-artwork")
    }
    private val browseExecutorLazy = lazy<ExecutorService> {
        createSingleDaemonExecutor("folia-media-browse")
    }
    private val stateSyncExecutorLazy = lazy<ExecutorService> {
        createSingleDaemonExecutor("folia-media-state-sync")
    }
    private val artworkClientLazy = lazy {
        FoliaHttpClients.artworkClient(applicationContext)
    }

    internal val artworkLoader: MediaArtworkLoader by lazy {
        MediaArtworkLoader(
            isAlive = { isAliveForUpdates() },
            currentCoverUrl = { currentCoverUrl },
            callFactory = { artworkCallFactory() },
            networkPolicy = { resolveArtworkNetworkPolicy() },
            artworkCache = { mediaArtworkCache() },
            submitInlineDecodeTask = { task -> submitInlineArtworkDecodeTask(task) },
            decodeBitmap = { bytes -> decodeSampledArtwork(bytes) },
            postToMain = { runnable -> postToMain(runnable) },
            onArtworkLoaded = { url, bitmap -> applyFetchedArtwork(url, bitmap) },
            onQueueArtworkCached = { url -> onQueueArtworkCached(url) },
            onCancelRequests = { scopeTag -> onCancelArtworkRequests(scopeTag) },
            extraDispatchersForCancel = {
                if (artworkClientLazy.isInitialized()) listOf(artworkClientLazy.value.dispatcher) else emptyList()
            },
            localCoverStore = { localCoverStore() },
            decodeBitmapFile = { file -> decodeSampledArtworkFile(file) },
        )
    }

    internal val notificationBuilder: MediaNotificationBuilder by lazy {
        MediaNotificationBuilder(
            context = this,
            sdkIntProvider = { sdkIntProvider },
        )
    }

    internal val browserTreeBuilder: MediaBrowserTreeBuilder by lazy {
        MediaBrowserTreeBuilder(
            ownPackageName = { ownPackageNameForBrowser() },
            ownUid = { ownUidForBrowser() },
            hasPlatformSignature = { pkg -> hasPlatformSignatureForBrowser(pkg) },
            recentPlaybackStore = { recentPlaybackStore() },
            mediaArtworkCache = { mediaArtworkCache() },
            resolveArtworkContentUri = { file -> resolveArtworkContentUri(file) },
            grantArtworkUriReadPermission = { pkg, uri -> grantArtworkUriReadPermission(pkg, uri) },
            resolveActionLabel = { resId, fallback -> resolveActionLabel(resId, fallback) },
            resolveQuantityLabel = { resId, qty, fallback -> resolveQuantityLabel(resId, qty, fallback) },
            localCoverStore = { localCoverStore() },
        )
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
            MediaArtworkLoader.resolveNetworkPolicy(
                snapshot = readArtworkConnectivitySnapshot(),
                sdkIntProvider = sdkIntProvider,
            )
        } catch (_: Exception) {
            ArtworkNetworkPolicy()
        }
    }

    internal open fun submitInlineArtworkDecodeTask(task: Runnable): Future<*>? =
        inlineArtworkExecutorLazy.value.submit(task)

    internal open fun submitBrowseLoadTask(task: Runnable): Future<*>? =
        browseExecutorLazy.value.submit(task)

    internal open fun submitStateSyncTask(task: Runnable): Future<*>? =
        stateSyncExecutorLazy.value.submit(task)

    internal open fun currentWallTimeMs(): Long = System.currentTimeMillis()

    internal fun isStateSyncExecutorShutdownForTests(): Boolean =
        !stateSyncExecutorLazy.isInitialized() || stateSyncExecutorLazy.value.isShutdown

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

    internal open fun decodeSampledArtworkFile(file: File): Bitmap? {
        if (!file.isFile || file.length() <= 0L) return null
        val path = file.absolutePath
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(path, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sampleSize = 1
        val maxDim = maxOf(bounds.outWidth, bounds.outHeight)
        while (maxDim / sampleSize > 512) {
            sampleSize *= 2
        }
        val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
        return BitmapFactory.decodeFile(path, decodeOpts)
    }

    internal fun cancelActiveArtworkCall() {
        artworkLoader.cancelActiveCall()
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

    internal fun initiateStop(
        satisfyPendingForeground: Boolean = true,
        cancelSleepTimer: Boolean = false,
    ) {
        markStoppingAndDetach()
        if (cancelSleepTimer) {
            cancelSleepTimerInternal(clearPending = true)
            AppSleepTimerScheduler.cancel(clearPending = true, context = safeApplicationContextOrNull())
        }
        cancelOptimisticPlayConfirmTimeout()
        cancelActiveArtworkCall()
        finishStop(satisfyPendingForeground)
    }

    private fun safeApplicationContextOrNull(): Context? = try {
        applicationContext ?: this
    } catch (err: Exception) {
        Log.w(TAG, "[MediaPlaybackService] Failed to resolve applicationContext (${err.javaClass.simpleName})")
        null
    }

    private fun cancelInFlightArtworkRequests() {
        artworkLoader.cancelInFlightRequests()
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
            schedulePausedForegroundDetach()
        }
    }

    internal val deferredForegroundDetachRunnable = Runnable {
        if (!isAliveForUpdates()) return@Runnable
        if (!isPlaybackActive && isForeground && !shouldHoldForegroundWhilePaused()) {
            detachForegroundKeepingPausedNotification()
        }
    }

    internal val deferredNetworkRecoveryForegroundTimeoutRunnable = Runnable {
        if (!isAliveForUpdates()) return@Runnable
        if (!isPlaybackActive && pendingNetworkRecoveryActive) {
            networkRecoveryForegroundTimedOut = true
            networkRecoveryForegroundDeadlineElapsedMs = 0L
            if (isForeground && !shouldHoldForegroundWhilePaused()) {
                detachForegroundKeepingPausedNotification()
            }
        }
    }

    private fun detachForegroundKeepingPausedNotification() {
        if (!isAliveForUpdates() || isPlaybackActive || !isForeground) return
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

    internal val deferredOptimisticPlayTimeoutRunnable = Runnable {
        if (!isAliveForUpdates() || !awaitingOptimisticPlayConfirm) return@Runnable
        awaitingOptimisticPlayConfirm = false
        if (!isPlaying) return@Runnable
        transitionToPausedState(currentElapsedRealtimeMs(), explicitUserPause = false)
    }

    internal fun scheduleOptimisticPlayConfirmTimeout() {
        awaitingOptimisticPlayConfirm = true
        removeMainCallback(deferredOptimisticPlayTimeoutRunnable)
        postDelayedOnMain(deferredOptimisticPlayTimeoutRunnable, OPTIMISTIC_PLAY_CONFIRM_TIMEOUT_MS)
    }

    internal fun cancelOptimisticPlayConfirmTimeout() {
        awaitingOptimisticPlayConfirm = false
        removeMainCallback(deferredOptimisticPlayTimeoutRunnable)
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

    internal fun isNetworkRecoveryForegroundRetentionActive(
        nowElapsedMs: Long = currentElapsedRealtimeMs(),
    ): Boolean =
        pendingNetworkRecoveryActive &&
            !networkRecoveryForegroundTimedOut &&
            networkRecoveryForegroundDeadlineElapsedMs > 0L &&
            nowElapsedMs < networkRecoveryForegroundDeadlineElapsedMs

    internal fun shouldHoldForegroundWhilePaused(
        nowElapsedMs: Long = currentElapsedRealtimeMs(),
    ): Boolean {
        if (explicitlyPausedByUser) return false
        return isPausedByExternalInterruption() || isNetworkRecoveryForegroundRetentionActive(nowElapsedMs)
    }

    internal fun cancelPendingNetworkRecoveryGrace() {
        pendingNetworkRecoveryActive = false
        networkRecoveryForegroundDeadlineElapsedMs = 0L
        networkRecoveryForegroundTimedOut = false
        removeMainCallback(deferredNetworkRecoveryForegroundTimeoutRunnable)
    }

    private fun schedulePausedForegroundDetach() {
        removeMainCallback(deferredForegroundDetachRunnable)
        if (!isForeground || isPlaybackActive || shouldHoldForegroundWhilePaused()) return
        val remainingTransitionMs = (transitionGraceUntilMs - currentElapsedRealtimeMs()).coerceAtLeast(0L)
        val graceMs = resolveCurrentLockReleaseGraceMs()
        val detachDelayMs = maxOf(graceMs, remainingTransitionMs)
        postDelayedOnMain(deferredForegroundDetachRunnable, detachDelayMs)
    }

    private fun cancelPausedForegroundDetach() {
        removeMainCallback(deferredForegroundDetachRunnable)
    }

    private fun scheduleTransitionGraceExpiry(delayMs: Long = TRANSITION_ONGOING_GRACE_MS) {
        removeMainCallback(deferredTransitionGraceExpiryRunnable)
        postDelayedOnMain(deferredTransitionGraceExpiryRunnable, delayMs)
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
        val dynamicQuota = if (nowElapsedMs < dualDeckQuotaUntilElapsedMs) {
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

    internal fun shouldListenForBecomingNoisy(): Boolean =
        isPlaybackActive || (!explicitlyPausedByUser && isPausedByExternalInterruption())

    internal fun syncNoisyReceiverRegistration() {
        if (shouldListenForBecomingNoisy()) {
            registerNoisyReceiver()
        } else {
            unregisterNoisyReceiver()
        }
    }

    internal fun onAudioInterruptionObserved(event: AudioInterruptionEvent) {
        if (!isAliveForUpdates()) return
        audioInterruptionListener?.invoke(event)
        audioInterruptionObserver?.syncLegacyModePolling()
        syncNoisyReceiverRegistration()
        if (event.active && !isPlaybackActive) {
            PlaybackPowerLockPolicy.syncWifiLock(wifiLockHandle(), shouldHold = false)
            if (!explicitlyPausedByUser) {
                cancelPausedForegroundDetach()
            }
        }
        // If playback is already paused when a transient interruption ends, collapse to normal grace.
        if (!event.active && !isPlaybackActive) {
            removeMainCallback(deferredLockReleaseRunnable)
            postDelayedOnMain(deferredLockReleaseRunnable, LOCK_RELEASE_GRACE_MS)
            schedulePausedForegroundDetach()
        }
    }

    internal fun handleBecomingNoisyBroadcast() {
        if (!shouldListenForBecomingNoisy()) return
        val shouldDispatchPause = isPlaybackActive
        val observer = audioInterruptionObserver
        if (observer != null) {
            observer.recordBecomingNoisy()
        } else {
            audioInterruptionListener?.invoke(
                AudioInterruptionEvent(
                    seq = AudioInterruptionSequence.nextSeq(),
                    active = isPausedByExternalInterruption(),
                    phase = AudioInterruptionPhase.NOISY,
                    kind = AudioInterruptionKind.BECOMING_NOISY,
                    timestampMs = System.currentTimeMillis(),
                    serviceGeneration = serviceGeneration,
                ),
            )
        }
        if (shouldDispatchPause) {
            handleControlAction("pause")
        }
    }

    internal val noisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY && shouldListenForBecomingNoisy()) {
                handleBecomingNoisyBroadcast()
            }
        }
    }

    internal val controlActionReceiver: BroadcastReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val action = intent?.action ?: return
            if (action == ACTION_CLEAR) {
                initiateStop(satisfyPendingForeground = true, cancelSleepTimer = true)
                return
            }
            if (action == ACTION_SLEEP_TIMER_EXPIRED) {
                val token = intent.getStringExtra(EXTRA_SLEEP_TIMER_TOKEN).orEmpty()
                if (token.isNotBlank()) {
                    handleSleepTimerTrigger(token)
                }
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
        scheduleStartupPersistenceRestore()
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
            logger = AndroidNativeLogger("AudioInterruptionObserver"),
            onEvent = ::onAudioInterruptionObserved,
        ).also { it.start() }
        pendingSleepTimerSpec?.let { pending ->
            AppSleepTimerScheduler.cancel(clearPending = false, context = this)
            applySleepTimerSpec(pending)
        }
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
        syncSessionRepeatModeIfChanged(currentRepeatMode, force = true)
        syncSessionShuffleModeIfChanged(currentShuffleMode, force = true)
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

            override fun onSetRepeatMode(repeatMode: Int) {
                handleControlAction(
                    rawAction = "setRepeatMode",
                    requestedMode = mapSessionRepeatModeToLoopMode(repeatMode),
                )
            }

            override fun onSetShuffleMode(shuffleMode: Int) {
                handleControlAction(
                    rawAction = "setShuffleMode",
                    requestedMode = mapSessionShuffleModeToWire(shuffleMode),
                )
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
            addAction(ACTION_SLEEP_TIMER_EXPIRED)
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

    internal open fun currentSleepTimerWallTimeMs(): Long = System.currentTimeMillis()

    internal open fun performScheduleSleepTimerAlarm(
        alarmManager: AlarmManager,
        triggerAtElapsedMs: Long,
        pendingIntent: PendingIntent,
    ) {
        alarmManager.setAndAllowWhileIdle(
            AlarmManager.ELAPSED_REALTIME_WAKEUP,
            triggerAtElapsedMs,
            pendingIntent,
        )
    }

    internal open fun scheduleInexactSleepTimerAlarm(triggerAtElapsedMs: Long, token: String) {
        val alarmManager = try {
            getSystemService(Context.ALARM_SERVICE) as? AlarmManager
        } catch (err: Exception) {
            Log.w(TAG, "[MediaPlaybackService] Failed to obtain AlarmManager (${err.javaClass.simpleName})")
            null
        } ?: return
        try {
            val intent = AppSleepTimerScheduler.buildSleepTimerAlarmIntent(this, token)
            val pendingIntent = PendingIntent.getBroadcast(
                this,
                SLEEP_TIMER_ALARM_REQUEST_CODE,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            activeSleepTimerAlarmIntent = pendingIntent
            performScheduleSleepTimerAlarm(alarmManager, triggerAtElapsedMs, pendingIntent)
        } catch (err: Exception) {
            Log.w(TAG, "[MediaPlaybackService] Failed to schedule Doze-compatible sleep timer alarm (${err.javaClass.simpleName})")
        }
    }

    internal open fun cancelInexactSleepTimerAlarm() {
        val pendingIntent = activeSleepTimerAlarmIntent
        activeSleepTimerAlarmIntent = null
        if (pendingIntent == null) return
        try {
            val alarmManager = getSystemService(Context.ALARM_SERVICE) as? AlarmManager
            alarmManager?.cancel(pendingIntent)
            pendingIntent.cancel()
        } catch (err: Exception) {
            Log.w(TAG, "[MediaPlaybackService] Failed to cancel sleep timer alarm (${err.javaClass.simpleName})")
        }
    }

    internal fun postSetSleepTimer(spec: SleepTimerSpec) = sleepTimerController.postSet(spec)

    internal fun postCancelSleepTimer() = sleepTimerController.postCancel()

    internal fun applySleepTimerSpec(spec: SleepTimerSpec) = sleepTimerController.apply(spec)

    internal fun cancelSleepTimerInternal(clearPending: Boolean) = sleepTimerController.cancel(clearPending)

    internal fun handleSleepTimerTrigger(expectedToken: String) = sleepTimerController.handleTrigger(expectedToken)

    private fun transitionToPausedState(nowElapsedMs: Long, explicitUserPause: Boolean = true) {
        if (explicitUserPause) {
            cancelOptimisticPlayConfirmTimeout()
            explicitlyPausedByUser = true
            foregroundPromotionFallbackPromptActive = false
            cancelPendingNetworkRecoveryGrace()
        }
        positionMs = estimateCurrentPositionMs(
            basePositionMs = positionMs,
            durationMs = durationMs,
            isPlaying = isPlaying,
            lastUpdateElapsedMs = positionUpdatedAtElapsedMs,
            nowElapsedMs = nowElapsedMs,
        )
        positionUpdatedAtElapsedMs = nowElapsedMs
        cancelTransitionGraceExpiry()
        resetBufferingLockTimer()
        transitionGraceUntilMs = 0L
        dualDeckQuotaUntilElapsedMs = 0L
        audioInterruptionObserver?.markPauseDrainGrace()
        isPlaying = false
        isBuffering = false
        audioInterruptionObserver?.onAppPlaybackStateChanged(isActive = false)
        syncPlaybackLocks(playing = false)
        updateMediaSessionState()
        publishNotification()
        schedulePausedForegroundDetach()
    }

    private fun handleSleepTimerExpired(event: SleepTimerExpiredEvent, nowElapsedMs: Long) {
        transitionToPausedState(nowElapsedMs)
        sleepTimerExpiredListener?.invoke(event)
        // 通过既有媒体控制通道同步发送 pause，保证 WebView 暂时无响应或未挂载睡眠定时监听时也能停止播放。
        actionListener?.invoke("pause", null, null)
    }

    internal fun onAppSleepTimerExpired(nowElapsedMs: Long) {
        val task = Runnable {
            if (isAliveForUpdates()) {
                transitionToPausedState(nowElapsedMs)
            }
        }
        if (isOnMainThread()) {
            task.run()
        } else {
            postToMain(task)
        }
    }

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

    internal open fun localCoverStore(): AndroidLocalCoverStore? = localCoverStoreLazy.value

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
        MediaNotificationBuilder.buildColdStartResumeIntentSpec(mediaId)

    internal fun buildColdStartResumeIntentSpec(pending: PendingResumeCommand): ColdStartResumeIntentSpec =
        MediaNotificationBuilder.buildColdStartResumeIntentSpec(pending)

    internal fun buildColdStartResumeIntent(mediaId: String?): Intent =
        notificationBuilder.buildColdStartResumeIntent(mediaId)

    internal fun buildColdStartResumeIntent(pending: PendingResumeCommand): Intent =
        notificationBuilder.buildColdStartResumeIntent(pending)

    internal open fun createBalResumePendingIntent(mediaId: String?): PendingIntent? =
        notificationBuilder.createBalResumePendingIntent(mediaId)

    internal open fun createBalResumePendingIntent(pending: PendingResumeCommand): PendingIntent? =
        if (pending.action != "playFromSearch") {
            createBalResumePendingIntent(pending.mediaId)
        } else {
            notificationBuilder.createBalResumePendingIntent(pending)
        }

    internal fun buildBalFallbackPlaybackState(
        mediaId: String?,
        updateTimeMs: Long = currentElapsedRealtimeMs(),
        query: String? = null,
    ): PlaybackStateCompat =
        MediaNotificationBuilder.buildBalFallbackPlaybackState(
            mediaId = mediaId,
            positionMs = positionMs,
            updateTimeMs = updateTimeMs,
            errorMessage = resolveActionLabel(
                R.string.media_resume_bal_error,
                "Open Folia to resume playback",
            ),
            query = query,
        )

    internal fun buildBalFallbackPlaybackState(
        pending: PendingResumeCommand,
        updateTimeMs: Long = currentElapsedRealtimeMs(),
    ): PlaybackStateCompat {
        val normalizedQuery = if (pending.action == "playFromSearch") {
            VoiceSearchQueryResolver.parse(
                rawQuery = pending.query,
                mediaFocus = pending.mediaFocus,
                title = pending.searchTitle,
                artist = pending.searchArtist,
                album = pending.searchAlbum,
            ).query.takeIf { it.isNotEmpty() }
        } else {
            null
        }
        return buildBalFallbackPlaybackState(
            mediaId = pending.mediaId,
            updateTimeMs = updateTimeMs,
            query = normalizedQuery,
        )
    }

    internal fun buildBalResumeFallbackNotificationSpec(
        pending: PendingResumeCommand,
        hasResumePendingIntent: Boolean,
    ): BalResumeFallbackNotificationSpec =
        MediaNotificationBuilder.buildBalResumeFallbackNotificationSpec(
            pending = pending,
            snapshot = recentPlaybackStore()?.load(),
            fallbackTitle = currentTitle,
            prompt = resolveActionLabel(
                R.string.media_resume_tap_to_play,
                "Tap to open Folia and resume playback",
            ),
            playLabel = resolveActionLabel(R.string.media_action_play, "Play"),
            hasResumePendingIntent = hasResumePendingIntent,
        )

    internal open fun buildBalResumeFallbackNotification(
        pending: PendingResumeCommand,
        resumePendingIntent: PendingIntent?,
    ): Notification {
        val spec = buildBalResumeFallbackNotificationSpec(
            pending = pending,
            hasResumePendingIntent = resumePendingIntent != null,
        )
        return notificationBuilder.buildBalResumeFallbackNotification(
            spec = spec,
            artwork = currentArtwork,
            resumePendingIntent = resumePendingIntent,
        )
    }

    internal fun enterBalResumeFallback(pending: PendingResumeCommand) {
        if (!isAliveForUpdates()) return
        balResumeFallbackActive = true
        cancelColdStartResumeTimeout()
        val resumePendingIntent = createBalResumePendingIntent(pending)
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
        performSetPlaybackState(buildBalFallbackPlaybackState(pending))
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

    internal open fun performLaunchHostForResume(pending: PendingResumeCommand): Boolean {
        if (pending.action != "playFromSearch") {
            return performLaunchHostForResume(pending.mediaId)
        }
        return try {
            val launchIntent = buildColdStartResumeIntent(pending)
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

    internal open fun performStopSelfResult(startId: Int): Boolean = stopSelfResult(startId)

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

    internal open fun performSetRepeatMode(repeatMode: Int) {
        if (::mediaSession.isInitialized) {
            mediaSession.setRepeatMode(repeatMode)
        }
    }

    internal open fun performSetShuffleMode(shuffleMode: Int) {
        if (::mediaSession.isInitialized) {
            mediaSession.setShuffleMode(shuffleMode)
        }
    }

    private fun syncSessionRepeatModeIfChanged(repeatMode: Int, force: Boolean = false) {
        val normalized = normalizeSessionRepeatMode(repeatMode)
        if (!force && hasSyncedSessionRepeatMode && normalized == currentRepeatMode) return
        currentRepeatMode = normalized
        hasSyncedSessionRepeatMode = true
        performSetRepeatMode(normalized)
    }

    private fun syncSessionShuffleModeIfChanged(shuffleMode: Int, force: Boolean = false) {
        val normalized = normalizeSessionShuffleMode(shuffleMode)
        if (!force && hasSyncedSessionShuffleMode && normalized == currentShuffleMode) return
        currentShuffleMode = normalized
        hasSyncedSessionShuffleMode = true
        performSetShuffleMode(normalized)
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
        revalidateArtwork: Boolean = false,
    ): Boolean {
        if (!isAliveForUpdates()) return false
        val result = browserTreeBuilder.buildSessionQueueIfChanged(
            tracks = tracks,
            force = force,
            revalidateArtwork = revalidateArtwork,
        ) ?: return false
        applySessionQueueSyncResultOnMain(result)
        return true
    }

    private fun applySessionQueueSyncResultOnMain(result: SessionQueueSyncResult) {
        currentQueueItems = result.boundedTracks
        queueItemIdToMediaId.clear()
        queueItemIdToMediaId.putAll(result.queueItemIdToMediaId)
        performSetQueueTitle(result.queueTitle)
        performSetQueue(result.queueItems)
    }

    /** 将冷启动令牌预热、持久化队列读取与会话队列构建卸载至状态同步后台单线程。 */
    internal fun scheduleStartupPersistenceRestore() {
        if (!isAliveForUpdates()) return
        val restoreGeneration = stateSyncCoordinator.currentGeneration()
        try {
            submitStateSyncTask(Runnable { runStartupPersistenceRestoreInBackground(restoreGeneration) })
        } catch (err: RejectedExecutionException) {
            Log.w(TAG, "[MediaPlaybackService] Startup persistence restore rejected by executor (${err.javaClass.simpleName})")
        } catch (err: IllegalStateException) {
            Log.w(TAG, "[MediaPlaybackService] Failed to schedule startup persistence restore (${err.javaClass.simpleName})")
        }
    }

    private fun runStartupPersistenceRestoreInBackground(restoreGeneration: Long) {
        if (!isAliveForUpdates() || stateSyncCoordinator.currentGeneration() != restoreGeneration) return
        resolveInternalCommandToken(safeApplicationContextOrNull())
        if (!isAliveForUpdates() || stateSyncCoordinator.currentGeneration() != restoreGeneration) return
        val persistedQueue = recentPlaybackStore()?.load()?.queue.orEmpty()
        if (persistedQueue.isEmpty()) return
        if (!isAliveForUpdates() || stateSyncCoordinator.currentGeneration() != restoreGeneration) return
        val queueSyncResult = browserTreeBuilder.buildSessionQueueIfChanged(tracks = persistedQueue) ?: return
        if (!isAliveForUpdates() || stateSyncCoordinator.currentGeneration() != restoreGeneration) return
        if (isOnMainThread()) {
            commitStartupPersistenceRestoreOnMain(restoreGeneration, queueSyncResult)
        } else {
            postToMain(Runnable { commitStartupPersistenceRestoreOnMain(restoreGeneration, queueSyncResult) })
        }
    }

    private fun commitStartupPersistenceRestoreOnMain(
        restoreGeneration: Long,
        queueSyncResult: SessionQueueSyncResult,
    ) {
        if (!isAliveForUpdates() || stateSyncCoordinator.currentGeneration() != restoreGeneration) return
        if (hasRecordedInitialState || currentQueueItems.isNotEmpty()) return
        applySessionQueueSyncResultOnMain(queueSyncResult)
        notifyBrowseChildrenChanged()
    }

    private fun enqueueCurrentStateSync(
        snapshot: MediaPlaybackStateSnapshot,
        durationMsOverride: Long = durationMs,
        trackChanged: Boolean = false,
        coverChanged: Boolean = false,
        queueInputChanged: Boolean = false,
        structuralChange: Boolean = false,
        revalidateQueueArtwork: Boolean = false,
        forceMetadataSync: Boolean = false,
        refreshMetadataArtworkUri: Boolean = false,
        shouldNotifyBrowseChildren: Boolean = false,
    ) {
        stateSyncCoordinator.enqueue(
            StateSyncTaskRequest(
                generation = stateSyncCoordinator.nextGeneration(),
                snapshot = snapshot,
                mediaId = currentMediaId,
                title = currentTitle,
                artist = currentArtist,
                album = currentAlbum,
                coverUrl = currentCoverUrl,
                durationMs = durationMsOverride,
                trackChanged = trackChanged,
                coverChanged = coverChanged,
                queueInputChanged = queueInputChanged,
                structuralChange = structuralChange,
                revalidateQueueArtwork = revalidateQueueArtwork,
                forceMetadataSync = forceMetadataSync,
                refreshMetadataArtworkUri = refreshMetadataArtworkUri,
                shouldNotifyBrowseChildren = shouldNotifyBrowseChildren,
                nowWallMs = currentWallTimeMs(),
            ),
        )
    }

    internal fun buildCurrentStateSnapshot(queueSnapshot: List<RecentPlaybackTrack>): MediaPlaybackStateSnapshot =
        MediaPlaybackStateSnapshot(
            title = currentTitle,
            artist = currentArtist,
            album = currentAlbum,
            coverUrl = currentCoverUrl,
            isPlaying = isPlaying,
            durationMs = durationMs,
            positionMs = resolveCurrentPositionMs(),
            isBuffering = isBuffering,
            requiresNetwork = currentRequiresNetwork,
            mediaId = currentMediaId,
            queue = queueSnapshot,
            queueProvided = queueSnapshot.isNotEmpty(),
        )

    private fun commitStateSyncResultOnMain(commit: StateSyncMainCommit) {
        currentResolvedArtworkUri = commit.resolvedArtworkUri
        if (commit.queueSyncResult != null) {
            applySessionQueueSyncResultOnMain(commit.queueSyncResult)
        }
        updateMediaSessionMetadataIfChanged(
            force = commit.request.forceMetadataSync,
            resolvedArtworkUri = commit.resolvedArtworkUri,
        )
        if (commit.queueSyncResult != null) {
            updateMediaSessionState()
        }
        if (commit.request.trackChanged || commit.queueSyncResult != null || commit.request.shouldNotifyBrowseChildren) {
            notifyBrowseChildrenChanged()
        }
    }

    private fun postStateUpdate(state: MediaPlaybackStateSnapshot) {
        if (isOnMainThread()) {
            applyStateUpdate(state)
        } else {
            postToMain { applyStateUpdate(state) }
        }
    }

    internal fun postControlAction(action: String) {
        if (isOnMainThread()) {
            handleControlAction(action)
        } else {
            postToMain { handleControlAction(action) }
        }
    }

    internal fun postClear() {
        markStoppingAndDetach()
        val clearTask = Runnable {
            cancelSleepTimerInternal(clearPending = true)
            AppSleepTimerScheduler.cancel(clearPending = true, context = safeApplicationContextOrNull())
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
            if (isForeground && isAliveForUpdates() && !isPlaybackActive) {
                schedulePausedForegroundDetach()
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
        requestedMode: String? = null,
    ) {
        if (!isAliveForUpdates()) return
        val listener = actionListener
        val searchListener = searchActionListener
        val modeListener = modeActionListener
        val hasFrontendListener = when (rawAction) {
            "playFromSearch" -> searchListener != null || listener != null
            "setRepeatMode", "setShuffleMode" -> modeListener != null || listener != null
            else -> listener != null
        }
        if (!hasFrontendListener) {
            if (rawAction == "setRepeatMode" || rawAction == "setShuffleMode") {
                return
            }
            if (rawAction == "close") {
                cancelOptimisticPlayConfirmTimeout()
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
                if (performLaunchHostForResume(pending)) {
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
                if (performLaunchHostForResume(pending)) {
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
            "toggle" -> handleControlAction(if (isPlaybackActive) "pause" else "play")
            "playFromSearch" -> {
                val searchReq = requestedSearch ?: return
                balResumeFallbackActive = false
                explicitlyPausedByUser = false
                foregroundPromotionFallbackPromptActive = false
                cancelOptimisticPlayConfirmTimeout()
                val nowMs = currentElapsedRealtimeMs()
                performSetMediaSessionActive(true)
                cancelPausedForegroundDetach()
                cancelPendingNetworkRecoveryGrace()
                resetBufferingLockTimer()
                transitionGraceUntilMs = nowMs + VOICE_SEARCH_TRANSITION_GRACE_MS
                if (isPlaybackActive && currentActiveMediaStreamCount >= AudioInterruptionPolicy.DUAL_DECK_APP_MEDIA_STREAM_QUOTA) {
                    dualDeckQuotaUntilElapsedMs = nowMs + DUAL_DECK_TRANSITION_QUOTA_GRACE_MS
                }
                audioInterruptionObserver?.markStartSyncGrace()
                scheduleTransitionGraceExpiry(VOICE_SEARCH_TRANSITION_GRACE_MS)
                holdLocksForTransition(VOICE_SEARCH_TRANSITION_GRACE_MS)
                if (publishNotification()) {
                    if (searchListener != null) {
                        searchListener.invoke(searchReq)
                    } else {
                        listener?.invoke("playFromSearch", null, searchReq.query)
                    }
                }
            }
            "play", "playFromMediaId" -> {
                balResumeFallbackActive = false
                explicitlyPausedByUser = false
                foregroundPromotionFallbackPromptActive = false
                performSetMediaSessionActive(true)
                cancelPausedForegroundDetach()
                cancelPendingNetworkRecoveryGrace()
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
                    scheduleOptimisticPlayConfirmTimeout()
                    listener?.invoke(rawAction, null, targetMediaId)
                }
            }
            "pause", "stop" -> {
                transitionToPausedState(currentElapsedRealtimeMs())
                listener?.invoke("pause", null, null)
            }
            "next", "previous" -> {
                cancelOptimisticPlayConfirmTimeout()
                explicitlyPausedByUser = false
                foregroundPromotionFallbackPromptActive = false
                val nowMs = currentElapsedRealtimeMs()
                performSetMediaSessionActive(true)
                cancelPausedForegroundDetach()
                cancelPendingNetworkRecoveryGrace()
                resetBufferingLockTimer()
                transitionGraceUntilMs = nowMs + TRANSITION_ONGOING_GRACE_MS
                if (isPlaybackActive && currentActiveMediaStreamCount >= AudioInterruptionPolicy.DUAL_DECK_APP_MEDIA_STREAM_QUOTA) {
                    dualDeckQuotaUntilElapsedMs = nowMs + DUAL_DECK_TRANSITION_QUOTA_GRACE_MS
                }
                audioInterruptionObserver?.markStartSyncGrace()
                scheduleTransitionGraceExpiry(TRANSITION_ONGOING_GRACE_MS)
                holdLocksForTransition()
                if (publishNotification()) {
                    listener?.invoke(rawAction, null, null)
                }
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
            "setRepeatMode" -> {
                if (dismissedByUser) return
                val normalizedSessionMode = mapLoopModeToSessionRepeatMode(requestedMode)
                val wireMode = mapSessionRepeatModeToLoopMode(normalizedSessionMode)
                syncSessionRepeatModeIfChanged(normalizedSessionMode)
                if (modeListener != null) {
                    modeListener.invoke("setRepeatMode", wireMode)
                } else {
                    listener?.invoke("setRepeatMode", null, wireMode)
                }
            }
            "setShuffleMode" -> {
                if (dismissedByUser) return
                val normalizedSessionMode = mapShuffleModeToSessionShuffleMode(requestedMode)
                val wireMode = mapSessionShuffleModeToWire(normalizedSessionMode)
                syncSessionShuffleModeIfChanged(normalizedSessionMode)
                if (modeListener != null) {
                    modeListener.invoke("setShuffleMode", wireMode)
                } else {
                    listener?.invoke("setShuffleMode", null, wireMode)
                }
            }
            "close" -> {
                cancelOptimisticPlayConfirmTimeout()
                closeGeneration.incrementAndGet()
                dismissedByUser = true
                explicitlyPausedByUser = false
                foregroundPromotionFallbackPromptActive = false
                cancelPausedForegroundDetach()
                cancelPendingNetworkRecoveryGrace()
                cancelTransitionGraceExpiry()
                resetBufferingLockTimer()
                transitionGraceUntilMs = 0L
                dualDeckQuotaUntilElapsedMs = 0L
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
        cancelOptimisticPlayConfirmTimeout()
        val cleanTitle = state.title.ifBlank { "Folia" }
        val cleanArtist = state.artist
        val cleanAlbum = state.album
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
        val cleanCoverUrl = when {
            state.coverProvided -> state.coverUrl
            !trackChanged -> currentCoverUrl
            else -> ""
        }
        val nowMs = currentElapsedRealtimeMs()
        val wasActive = isPlaybackActive

        val coverChanged = cleanCoverUrl != currentCoverUrl
        val durationChanged = dur != durationMs
        val incomingQueueSignature = if (state.queueProvided || state.queue.isNotEmpty()) {
            MediaStateSyncCoordinator.computeQueueInputSignature(state.queue, state.queueProvided)
        } else {
            null
        }
        val queueInputChanged = incomingQueueSignature != null && incomingQueueSignature != lastAppliedQueueInputSignature
        val structuralChange = trackChanged || coverChanged || queueInputChanged || !hasRecordedInitialState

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
        val wasDualDeck = wasActive &&
            currentActiveMediaStreamCount >= AudioInterruptionPolicy.DUAL_DECK_APP_MEDIA_STREAM_QUOTA
        if (nextActive) {
            val nextStreamCount = state.activeMediaStreamCount.coerceIn(
                AudioInterruptionPolicy.DEFAULT_APP_MEDIA_STREAM_QUOTA,
                AudioInterruptionPolicy.DUAL_DECK_APP_MEDIA_STREAM_QUOTA,
            )
            currentActiveMediaStreamCount = nextStreamCount
            if (
                nextStreamCount >= AudioInterruptionPolicy.DUAL_DECK_APP_MEDIA_STREAM_QUOTA ||
                (trackChanged && wasDualDeck)
            ) {
                dualDeckQuotaUntilElapsedMs = nowMs + DUAL_DECK_TRANSITION_QUOTA_GRACE_MS
            }
        } else {
            dualDeckQuotaUntilElapsedMs = 0L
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

        if (coverChanged) {
            cancelActiveArtworkCall()
            currentCoverUrl = cleanCoverUrl
            currentArtwork = null
            currentResolvedArtworkUri = ""
            if (isLocalCoverAssetPath(cleanCoverUrl)) {
                loadLocalCoverAsync(cleanCoverUrl)
            } else if (isInlineArtworkDataUrl(cleanCoverUrl)) {
                decodeInlineArtworkAsync(cleanCoverUrl)
            } else if (cleanCoverUrl.isNotBlank() && isAllowedArtworkUrl(cleanCoverUrl)) {
                fetchArtworkAsync(cleanCoverUrl)
            }
        } else if (trackChanged) {
            currentResolvedArtworkUri = ""
        }

        if (structuralChange) {
            if (incomingQueueSignature != null) {
                lastAppliedQueueInputSignature = incomingQueueSignature
            }
            hasRecordedInitialState = true
        }

        performSetMediaSessionActive(true)
        if (nextActive) {
            explicitlyPausedByUser = false
            foregroundPromotionFallbackPromptActive = false
            cancelPendingNetworkRecoveryGrace()
            cancelPausedForegroundDetach()
            cancelTransitionGraceExpiry()
            transitionGraceUntilMs = 0L
        } else {
            if (trackChanged) {
                foregroundPromotionFallbackPromptActive = false
            }
            if (state.pendingNetworkRecovery && !explicitlyPausedByUser) {
                if (!pendingNetworkRecoveryActive || trackChanged) {
                    pendingNetworkRecoveryActive = true
                    networkRecoveryForegroundTimedOut = false
                    networkRecoveryForegroundDeadlineElapsedMs = nowMs + NETWORK_RECOVERY_FOREGROUND_GRACE_MS
                    removeMainCallback(deferredNetworkRecoveryForegroundTimeoutRunnable)
                    postDelayedOnMain(
                        deferredNetworkRecoveryForegroundTimeoutRunnable,
                        NETWORK_RECOVERY_FOREGROUND_GRACE_MS,
                    )
                    cancelPausedForegroundDetach()
                } else if (networkRecoveryForegroundDeadlineElapsedMs in 1L..nowMs) {
                    networkRecoveryForegroundTimedOut = true
                }
            } else {
                cancelPendingNetworkRecoveryGrace()
            }
        }
        syncPlaybackLocks(nextActive)
        if (structuralChange || durationChanged) {
            updateMediaSessionMetadataIfChanged(resolvedArtworkUri = currentResolvedArtworkUri)
        }
        syncSessionRepeatModeIfChanged(mapLoopModeToSessionRepeatMode(state.repeatMode))
        syncSessionShuffleModeIfChanged(mapShuffleModeToSessionShuffleMode(state.shuffleMode))
        updateMediaSessionState()
        publishNotification()
        if (!nextActive) {
            schedulePausedForegroundDetach()
        }

        if (structuralChange || state.title.isNotBlank()) {
            enqueueCurrentStateSync(
                snapshot = state,
                durationMsOverride = dur,
                trackChanged = trackChanged,
                coverChanged = coverChanged,
                queueInputChanged = queueInputChanged,
                structuralChange = structuralChange,
            )
        }
    }

    private fun shouldStopIdleServiceOnRejectedCommand(): Boolean =
        !isDestroyed &&
            !isStopping &&
            !isForeground &&
            !isPlaybackActive &&
            !hasRecordedInitialState &&
            !pendingForegroundStart &&
            !pendingServiceStart &&
            pendingResumeCommand == null

    private fun rejectUnauthorizedStartCommand(action: String?, startId: Int) {
        Log.w(
            TAG,
            "[MediaPlaybackService] Rejected unauthorized onStartCommand intent (action=${action ?: "<null>"})",
        )
        val shouldStopIdle = shouldStopIdleServiceOnRejectedCommand()
        if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider) && !isForeground && !isDestroyed) {
            var promotedTemporarily = false
            try {
                performStartForeground(performBuildNotification())
                promotedTemporarily = true
            } catch (err: Exception) {
                Log.w(
                    TAG,
                    "[MediaPlaybackService] Failed to satisfy rejected FGS contract (${err.javaClass.simpleName})",
                )
            }
            if (promotedTemporarily) {
                try {
                    if (shouldStopIdle || isStopping) {
                        performStopForeground()
                    } else {
                        performDetachForeground()
                    }
                } catch (err: Exception) {
                    Log.w(
                        TAG,
                        "[MediaPlaybackService] Failed to tear down rejected temporary foreground state (${err.javaClass.simpleName})",
                    )
                }
            }
        }
        if (shouldStopIdle) {
            performStopSelfResult(startId)
        }
    }

    private fun shouldMarkPendingForegroundStart(
        intent: Intent?,
        action: String?,
        hasValidToken: Boolean,
    ): Boolean {
        val authorizedForegroundFlag = hasValidToken &&
            intent?.getBooleanExtra(EXTRA_STARTED_FOREGROUND, false) == true
        val coldMediaButtonStart = action == Intent.ACTION_MEDIA_BUTTON && !isForeground
        return authorizedForegroundFlag || coldMediaButtonStart
    }

    private fun finalizePendingForegroundStartAfterCommand() {
        if (!pendingForegroundStart) return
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

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action
        val hasValidToken = hasValidInternalCommandToken(intent, safeApplicationContextOrNull())
        if (intent != null && action != Intent.ACTION_MEDIA_BUTTON && !hasValidToken) {
            rejectUnauthorizedStartCommand(action, startId)
            return START_NOT_STICKY
        }
        if (shouldMarkPendingForegroundStart(intent, action, hasValidToken)) {
            pendingForegroundStart = true
        }
        if (pendingClear) {
            pendingClear = false
            if (action != Intent.ACTION_MEDIA_BUTTON) {
                clearPendingColdStartQueue()
                initiateStop(satisfyPendingForeground = true, cancelSleepTimer = true)
                return START_NOT_STICKY
            }
        }
        when (action) {
            ACTION_CLEAR -> {
                pendingClear = false
                clearPendingColdStartQueue()
                initiateStop(satisfyPendingForeground = true, cancelSleepTimer = true)
                return START_NOT_STICKY
            }
            ACTION_UPDATE -> {
                val snapshot = MediaPlaybackIntentCodec.decodeStateUpdateIntent(
                    intent = intent,
                    consumeColdStartQueue = ::consumePendingColdStartQueue,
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
        finalizePendingForegroundStartAfterCommand()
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

    private fun holdLocksForTransition(lockGraceMs: Long = LOCK_RELEASE_GRACE_MS) {
        acquireLocks()
        if (!isPlaybackActive) {
            wakeLockController.onPlaybackPaused()
            removeMainCallback(deferredLockReleaseRunnable)
            postDelayedOnMain(deferredLockReleaseRunnable, lockGraceMs)
        }
    }

    private fun syncPlaybackLocks(playing: Boolean) {
        audioInterruptionObserver?.pollAudioMode()
        audioInterruptionObserver?.syncLegacyModePolling()
        if (playing) {
            registerNoisyReceiver()
            acquireLocks()
        } else {
            syncNoisyReceiverRegistration()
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
        publishNotification()
        val queueSnapshot = currentQueueItems.toList()
        enqueueCurrentStateSync(
            snapshot = buildCurrentStateSnapshot(queueSnapshot),
            revalidateQueueArtwork = queueSnapshot.isNotEmpty(),
            forceMetadataSync = true,
            refreshMetadataArtworkUri = true,
            shouldNotifyBrowseChildren = true,
        )
    }

    internal fun selectAdjacentQueueArtworkUrlsToPrefetch(
        queue: List<RecentPlaybackTrack>,
        activeMediaId: String,
    ): List<String> = artworkLoader.selectAdjacentQueueArtworkUrlsToPrefetch(queue, activeMediaId)

    internal fun prefetchAdjacentQueueArtwork(
        queue: List<RecentPlaybackTrack>,
        activeMediaId: String = currentMediaId,
    ) {
        artworkLoader.prefetchAdjacentQueueArtwork(queue, activeMediaId)
    }

    internal fun onQueueArtworkCached(url: String) {
        if (!isAliveForUpdates() || url.isBlank()) return
        val queueSnapshot = currentQueueItems.toList()
        val inQueue = queueSnapshot.any { it.coverUrl.trim() == url }
        val isCurrentCover = url == currentCoverUrl
        if (!inQueue && !isCurrentCover) return
        enqueueCurrentStateSync(
            snapshot = buildCurrentStateSnapshot(queueSnapshot),
            revalidateQueueArtwork = inQueue,
            refreshMetadataArtworkUri = isCurrentCover,
        )
    }

    internal fun cancelQueueArtworkPrefetches() {
        artworkLoader.cancelQueueArtworkPrefetches()
    }

    private fun loadLocalCoverAsync(path: String) {
        artworkLoader.loadLocalCoverAsync(path)
    }

    private fun decodeInlineArtworkAsync(url: String) {
        artworkLoader.decodeInlineArtworkAsync(url)
    }

    internal fun fetchArtworkAsync(url: String, forceRefresh: Boolean = false) {
        artworkLoader.fetchArtworkAsync(url, forceRefresh)
    }

    private fun resolveCurrentTrackArtworkUri(): String =
        browserTreeBuilder.resolveCurrentTrackArtworkUri(
            currentCoverUrl = currentCoverUrl,
            currentMediaId = currentMediaId,
            currentTitle = currentTitle,
            currentArtist = currentArtist,
            currentAlbum = currentAlbum,
        )

    internal fun buildMediaMetadataSpec(
        artworkUri: String = resolveCurrentTrackArtworkUri(),
    ): MediaMetadataSpec =
        MediaNotificationBuilder.buildMediaMetadataSpec(
            title = currentTitle,
            artist = currentArtist,
            album = currentAlbum,
            durationMs = durationMs,
            hasArtwork = currentArtwork != null,
            mediaId = currentMediaId,
            artworkUri = artworkUri,
        )

    internal fun buildMediaMetadata(
        spec: MediaMetadataSpec = buildMediaMetadataSpec(),
        artwork: Bitmap? = currentArtwork,
    ): MediaMetadataCompat = MediaNotificationBuilder.buildMediaMetadata(spec, artwork)

    private fun updateMediaSessionMetadataIfChanged(
        force: Boolean = false,
        resolvedArtworkUri: String = currentResolvedArtworkUri,
    ) {
        if (!isAliveForUpdates()) return
        val spec = buildMediaMetadataSpec(artworkUri = resolvedArtworkUri)
        val artIdentity = System.identityHashCode(currentArtwork)
        val signature = "$currentMediaId|$currentTitle|$currentArtist|$currentAlbum|$durationMs|$artIdentity|${spec.artworkUri}"
        if (!force && signature == lastMetadataSignature) return
        lastMetadataSignature = signature

        performSetMetadata(buildMediaMetadata(spec = spec))
    }

    internal fun buildCloseCustomAction(): PlaybackStateCompat.CustomAction =
        MediaNotificationBuilder.buildCloseCustomAction(
            resolveActionLabel(R.string.media_action_close, "Close"),
        )

    internal fun resolveCurrentPositionMs(nowElapsedMs: Long = currentElapsedRealtimeMs()): Long =
        estimateCurrentPositionMs(
            basePositionMs = positionMs,
            durationMs = durationMs,
            isPlaying = isPlaying && !isBuffering,
            lastUpdateElapsedMs = positionUpdatedAtElapsedMs,
            nowElapsedMs = nowElapsedMs,
        )

    internal fun buildPlaybackState(updateTimeMs: Long = currentElapsedRealtimeMs()): PlaybackStateCompat =
        MediaNotificationBuilder.buildPlaybackState(
            isPlaying = isPlaying,
            isBuffering = isBuffering,
            positionMs = resolveCurrentPositionMs(updateTimeMs),
            updateTimeMs = updateTimeMs,
            activeQueueItemId = resolveActiveQueueItemId(),
            closeLabel = resolveActionLabel(R.string.media_action_close, "Close"),
        )

    internal fun buildClearedPlaybackState(updateTimeMs: Long = currentElapsedRealtimeMs()): PlaybackStateCompat =
        MediaNotificationBuilder.buildClearedPlaybackState(updateTimeMs)

    private fun updateMediaSessionState() {
        if (!isAliveForUpdates()) return
        performSetPlaybackState(buildPlaybackState())
    }

    private fun currentVisualKey(nowElapsedMs: Long = currentElapsedRealtimeMs()): MediaNotificationVisualKey =
        MediaNotificationBuilder.buildVisualKey(
            title = currentTitle,
            artist = currentArtist,
            album = currentAlbum,
            coverUrl = currentCoverUrl,
            artwork = currentArtwork,
            isPlaying = isPlaying,
            isBuffering = isBuffering,
            durationMs = durationMs,
            nowElapsedMs = nowElapsedMs,
            transitionGraceUntilMs = transitionGraceUntilMs,
            hasFallbackPrompt = foregroundPromotionFallbackPromptActive && !isPlaybackActive,
        )

    private fun rollbackFailedForegroundPromotion() {
        cancelOptimisticPlayConfirmTimeout()
        cancelPausedForegroundDetach()
        cancelPendingNetworkRecoveryGrace()
        cancelTransitionGraceExpiry()
        resetBufferingLockTimer()
        transitionGraceUntilMs = 0L
        dualDeckQuotaUntilElapsedMs = 0L
        audioInterruptionObserver?.markPauseDrainGrace()
        isPlaying = false
        isBuffering = false
        foregroundPromotionFallbackPromptActive = true
        audioInterruptionObserver?.onAppPlaybackStateChanged(isActive = false)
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
        val nowMs = currentElapsedRealtimeMs()
        val nextKey = currentVisualKey(nowMs)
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
                inTransitionGrace = nowMs < transitionGraceUntilMs,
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
    ): MediaNotificationLayoutSpec =
        MediaNotificationBuilder.buildNotificationLayoutSpec(
            isPlaying = isPlaying,
            isBuffering = isBuffering,
            isForeground = isForeground,
            nowElapsedMs = nowElapsedMs,
            transitionGraceUntilMs = transitionGraceUntilMs,
            sdkIntProvider = sdkIntProvider,
            resolveActionLabel = ::resolveActionLabel,
        )

    private fun buildNotification(): Notification =
        notificationBuilder.buildNotification(
            title = currentTitle,
            artist = currentArtist,
            album = currentAlbum,
            artwork = currentArtwork,
            isPlaying = isPlaybackActive,
            layout = buildNotificationLayoutSpec(),
            sessionToken = mediaSession.sessionToken,
            statusPrompt = if (foregroundPromotionFallbackPromptActive && !isPlaybackActive) {
                resolveActionLabel(
                    R.string.media_resume_tap_to_resume,
                    "Tap Play to resume playback",
                )
            } else {
                null
            },
        )

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.O)
    internal open fun registerNotificationChannelApi26(channel: NotificationChannel) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannel(channel)
    }

    internal fun createNotificationChannel() {
        if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) {
            registerNotificationChannelApi26(notificationBuilder.buildNotificationChannel())
        }
    }

    internal fun resolveBrowserRoot(
        clientPackageName: String,
        clientUid: Int,
        isRecentHint: Boolean,
    ): MediaBrowserRootSpec? =
        browserTreeBuilder.resolveBrowserRoot(clientPackageName, clientUid, isRecentHint)

    override fun onGetRoot(
        clientPackageName: String,
        clientUid: Int,
        rootHints: Bundle?,
    ): BrowserRoot? =
        browserTreeBuilder.onGetRoot(clientPackageName, clientUid, rootHints)

    internal fun regrantPublishedArtworkUrisToPackage(clientPackageName: String) {
        browserTreeBuilder.regrantPublishedArtworkUrisToPackage(clientPackageName)
    }

    internal fun buildBrowseChildrenSpecs(
        parentId: String,
        clientPackageName: String? = null,
    ): List<BrowseMediaItemSpec> =
        browserTreeBuilder.buildBrowseChildrenSpecs(parentId, clientPackageName)

    internal fun buildBrowseChildren(
        parentId: String,
        clientPackageName: String? = null,
    ): List<MediaBrowserCompat.MediaItem> =
        browserTreeBuilder.buildBrowseChildren(parentId, clientPackageName)

    internal fun resolveBrowseIconUriForTrack(
        track: RecentPlaybackTrack,
        clientPackageName: String?,
    ): String =
        browserTreeBuilder.resolveBrowseIconUriForTrack(track, clientPackageName)

    internal open fun resolveCurrentBrowserPackageName(): String? = try {
        currentBrowserInfo?.packageName
    } catch (_: Exception) {
        null
    }

    override fun onLoadChildren(
        parentId: String,
        result: Result<MutableList<MediaBrowserCompat.MediaItem>>,
    ) {
        browserTreeBuilder.loadChildrenAsync(
            parentId = parentId,
            callerPkg = resolveCurrentBrowserPackageName(),
            result = result,
            isDestroyed = { isDestroyed },
            submitTask = ::submitBrowseLoadTask,
        )
    }

    internal fun stopForegroundAndRelease() {
        mediaButtonClickStateMachine.cancel()
        cancelOptimisticPlayConfirmTimeout()
        cancelPausedForegroundDetach()
        cancelPendingNetworkRecoveryGrace()
        cancelTransitionGraceExpiry()
        cancelColdStartResumeTimeout()
        resetBufferingLockTimer()
        transitionGraceUntilMs = 0L
        explicitlyPausedByUser = false
        foregroundPromotionFallbackPromptActive = false
        isPlaying = false
        isBuffering = false
        hasSyncedSessionRepeatMode = false
        hasSyncedSessionShuffleMode = false
        positionUpdatedAtElapsedMs = 0L
        currentCoverUrl = ""
        currentArtwork = null
        currentResolvedArtworkUri = ""
        lastAppliedQueueInputSignature = null
        hasRecordedInitialState = false
        stateSyncCoordinator.invalidatePending()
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
        val survivingSleepTimerSpec = pendingSleepTimerSpec
        cancelSleepTimerInternal(clearPending = false)
        cancelOptimisticPlayConfirmTimeout()
        cancelPausedForegroundDetach()
        cancelPendingNetworkRecoveryGrace()
        cancelTransitionGraceExpiry()
        cancelColdStartResumeTimeout()
        cancelActiveArtworkCall()
        cancelQueueArtworkPrefetches()
        if (activeInstance === this) {
            activeInstance = null
        }
        pendingForegroundStart = false
        pendingServiceStart = false
        pendingClear = false
        clearPendingColdStartQueue()
        unregisterControlActionReceiver()
        audioInterruptionObserver?.stop()
        audioInterruptionObserver = null
        stopForegroundAndRelease()
        if (survivingSleepTimerSpec != null) {
            AppSleepTimerScheduler.schedule(survivingSleepTimerSpec, safeApplicationContextOrNull())
        }
        if (::mediaSession.isInitialized) {
            mediaSession.isActive = false
            mediaSession.release()
        }
        cancelInFlightArtworkRequests()
        if (inlineArtworkExecutorLazy.isInitialized()) {
            inlineArtworkExecutorLazy.value.shutdownNow()
        }
        if (localCoverStoreLazy.isInitialized()) {
            localCoverStoreLazy.value?.close()
        }
        stateSyncCoordinator.invalidatePending()
        if (stateSyncExecutorLazy.isInitialized()) {
            stateSyncExecutorLazy.value.shutdownNow()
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
