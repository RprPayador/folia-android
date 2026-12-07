package top.izuna.foliamajor.android.media

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.media.app.NotificationCompat.MediaStyle
import okhttp3.OkHttpClient
import okhttp3.Request
import top.izuna.foliamajor.android.MainActivity
import java.net.URI
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Android 14-compliant Foreground Media Service providing persistent MediaSession controls,
 * lockscreen artwork/scrubber, AudioFocus/noisy-audio handling, and WakeLock/WifiLock while playing.
 */
class MediaPlaybackService : Service() {

    companion object {
        const val CHANNEL_ID = "folia_media_playback"
        const val NOTIFICATION_ID = 4101

        const val ACTION_UPDATE = "top.izuna.foliamajor.android.action.UPDATE"
        const val ACTION_CLEAR = "top.izuna.foliamajor.android.action.CLEAR"
        const val ACTION_PLAY = "top.izuna.foliamajor.android.action.PLAY"
        const val ACTION_PAUSE = "top.izuna.foliamajor.android.action.PAUSE"
        const val ACTION_NEXT = "top.izuna.foliamajor.android.action.NEXT"
        const val ACTION_PREVIOUS = "top.izuna.foliamajor.android.action.PREVIOUS"

        const val EXTRA_TITLE = "title"
        const val EXTRA_ARTIST = "artist"
        const val EXTRA_ALBUM = "album"
        const val EXTRA_COVER_URL = "coverUrl"
        const val EXTRA_IS_PLAYING = "isPlaying"
        const val EXTRA_DURATION_MS = "durationMs"
        const val EXTRA_POSITION_MS = "positionMs"

        @Volatile
        var actionListener: ((action: String, positionMs: Long?) -> Unit)? = null

        private val ALLOWED_ARTWORK_HOSTS = listOf(".music.126.net", ".126.net", ".163.com")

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
    }

    private lateinit var mediaSession: MediaSessionCompat
    private lateinit var audioManager: AudioManager
    private var audioFocusRequest: AudioFocusRequest? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    private var currentTitle: String = "Folia"
    private var currentArtist: String = ""
    private var currentAlbum: String = ""
    @Volatile
    private var currentCoverUrl: String = ""
    @Volatile
    private var currentArtwork: Bitmap? = null
    private var isPlaying: Boolean = false
    private var durationMs: Long = 0L
    private var positionMs: Long = 0L
    private var isForeground: Boolean = false
    private var noisyReceiverRegistered: Boolean = false

    private val mainHandler = Handler(Looper.getMainLooper())
    private val artworkExecutor = Executors.newSingleThreadExecutor()
    private val artworkClient = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(10, TimeUnit.SECONDS)
        .build()

    private val noisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY && isPlaying) {
                actionListener?.invoke("pause", null)
            }
        }
    }

    private val audioFocusListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
        when (focusChange) {
            AudioManager.AUDIOFOCUS_LOSS,
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
                if (isPlaying) {
                    actionListener?.invoke("pause", null)
                }
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        audioManager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        createNotificationChannel()
        initMediaSession()
        initLocks()
    }

    private fun initMediaSession() {
        mediaSession = MediaSessionCompat(this, "FoliaMediaSession").apply {
            setCallback(object : MediaSessionCompat.Callback() {
                override fun onPlay() {
                    actionListener?.invoke("play", null)
                }

                override fun onPause() {
                    actionListener?.invoke("pause", null)
                }

                override fun onSkipToNext() {
                    actionListener?.invoke("next", null)
                }

                override fun onSkipToPrevious() {
                    actionListener?.invoke("previous", null)
                }

                override fun onSeekTo(pos: Long) {
                    positionMs = pos.coerceAtLeast(0L)
                    updateMediaSessionState()
                    actionListener?.invoke("seekTo", positionMs)
                }

                override fun onStop() {
                    actionListener?.invoke("pause", null)
                    stopForegroundAndRelease()
                }
            })
            isActive = true
        }
    }

    private fun initLocks() {
        val powerManager = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = powerManager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Folia::PlaybackWakeLock").apply {
            setReferenceCounted(false)
        }
        val wifiManager = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        val lockMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            WifiManager.WIFI_MODE_FULL_LOW_LATENCY
        } else {
            @Suppress("DEPRECATION")
            WifiManager.WIFI_MODE_FULL_HIGH_PERF
        }
        wifiLock = wifiManager.createWifiLock(lockMode, "Folia::PlaybackWifiLock").apply {
            setReferenceCounted(false)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_PLAY -> actionListener?.invoke("play", null)
            ACTION_PAUSE -> actionListener?.invoke("pause", null)
            ACTION_NEXT -> actionListener?.invoke("next", null)
            ACTION_PREVIOUS -> actionListener?.invoke("previous", null)
            ACTION_CLEAR -> {
                stopForegroundAndRelease()
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_UPDATE -> {
                val title = intent.getStringExtra(EXTRA_TITLE)?.ifBlank { "Folia" } ?: "Folia"
                val artist = intent.getStringExtra(EXTRA_ARTIST).orEmpty()
                val album = intent.getStringExtra(EXTRA_ALBUM).orEmpty()
                val coverUrl = intent.getStringExtra(EXTRA_COVER_URL).orEmpty()
                val playing = intent.getBooleanExtra(EXTRA_IS_PLAYING, false)
                val dur = intent.getLongExtra(EXTRA_DURATION_MS, 0L).coerceAtLeast(0L)
                val pos = intent.getLongExtra(EXTRA_POSITION_MS, 0L).coerceAtLeast(0L)

                val coverChanged = coverUrl != currentCoverUrl
                currentTitle = title
                currentArtist = artist
                currentAlbum = album
                isPlaying = playing
                durationMs = dur
                positionMs = pos

                if (coverChanged) {
                    currentCoverUrl = coverUrl
                    if (coverUrl.isBlank()) {
                        currentArtwork = null
                    } else if (isAllowedArtworkUrl(coverUrl)) {
                        fetchArtworkAsync(coverUrl)
                    }
                }

                syncPlaybackLocksAndFocus(playing)
                updateMediaSessionMetadata()
                updateMediaSessionState()
                publishNotification()
            }
        }
        return START_NOT_STICKY
    }

    private fun syncPlaybackLocksAndFocus(playing: Boolean) {
        if (playing) {
            requestAudioFocus()
            registerNoisyReceiver()
            try {
                if (wakeLock?.isHeld == false) wakeLock?.acquire(4 * 60 * 60 * 1000L)
                if (wifiLock?.isHeld == false) wifiLock?.acquire()
            } catch (_: Exception) {
                // Ignore lock failures on restricted OEM builds
            }
        } else {
            unregisterNoisyReceiver()
            releaseLocks()
        }
    }

    private fun requestAudioFocus() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (audioFocusRequest == null) {
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build()
                audioFocusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(attrs)
                    .setAcceptsDelayedFocusGain(true)
                    .setOnAudioFocusChangeListener(audioFocusListener)
                    .build()
            }
            audioFocusRequest?.let { audioManager.requestAudioFocus(it) }
        } else {
            @Suppress("DEPRECATION")
            audioManager.requestAudioFocus(
                audioFocusListener,
                AudioManager.STREAM_MUSIC,
                AudioManager.AUDIOFOCUS_GAIN,
            )
        }
    }

    private fun abandonAudioFocus() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            audioFocusRequest?.let { audioManager.abandonAudioFocusRequest(it) }
        } else {
            @Suppress("DEPRECATION")
            audioManager.abandonAudioFocus(audioFocusListener)
        }
    }

    private fun registerNoisyReceiver() {
        if (noisyReceiverRegistered) return
        val filter = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
        ContextCompat.registerReceiver(this, noisyReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        noisyReceiverRegistered = true
    }

    private fun unregisterNoisyReceiver() {
        if (!noisyReceiverRegistered) return
        try {
            unregisterReceiver(noisyReceiver)
        } catch (_: Exception) {
            // Already unregistered
        }
        noisyReceiverRegistered = false
    }

    private fun releaseLocks() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
            if (wifiLock?.isHeld == true) wifiLock?.release()
        } catch (_: Exception) {
            // Ignore
        }
    }

    private fun fetchArtworkAsync(url: String) {
        artworkExecutor.execute {
            try {
                val req = Request.Builder().url(url).build()
                artworkClient.newCall(req).execute().use { res ->
                    if (!res.isSuccessful) return@execute
                    val body = res.body ?: return@execute
                    val contentLength = body.contentLength()
                    if (contentLength > 2 * 1024 * 1024L) return@execute
                    val bytes = body.bytes()
                    if (bytes.isEmpty() || bytes.size > 2 * 1024 * 1024) return@execute
                    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
                    var sampleSize = 1
                    val maxDim = maxOf(bounds.outWidth, bounds.outHeight)
                    while (maxDim / sampleSize > 512) {
                        sampleSize *= 2
                    }
                    val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
                    val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts) ?: return@execute
                    mainHandler.post {
                        if (url == currentCoverUrl) {
                            currentArtwork = bitmap
                            updateMediaSessionMetadata()
                            publishNotification()
                        }
                    }
                }
            } catch (_: Exception) {
                // Keep previous or empty artwork on network errors
            }
        }
    }

    private fun updateMediaSessionMetadata() {
        val builder = MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, currentTitle)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, currentArtist)
            .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, currentAlbum)
            .putLong(MediaMetadataCompat.METADATA_KEY_DURATION, durationMs)
        currentArtwork?.let {
            builder.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, it)
        }
        mediaSession.setMetadata(builder.build())
    }

    private fun updateMediaSessionState() {
        val state = if (isPlaying) PlaybackStateCompat.STATE_PLAYING else PlaybackStateCompat.STATE_PAUSED
        val speed = if (isPlaying) 1.0f else 0.0f
        val actions = PlaybackStateCompat.ACTION_PLAY or
            PlaybackStateCompat.ACTION_PAUSE or
            PlaybackStateCompat.ACTION_PLAY_PAUSE or
            PlaybackStateCompat.ACTION_SKIP_TO_NEXT or
            PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS or
            PlaybackStateCompat.ACTION_SEEK_TO or
            PlaybackStateCompat.ACTION_STOP

        mediaSession.setPlaybackState(
            PlaybackStateCompat.Builder()
                .setActions(actions)
                .setState(state, positionMs, speed)
                .build()
        )
    }

    private fun publishNotification() {
        val notification = buildNotification()
        if (!isForeground) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(
                        NOTIFICATION_ID,
                        notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK,
                    )
                } else {
                    startForeground(NOTIFICATION_ID, notification)
                }
                isForeground = true
            } catch (_: Exception) {
                // Fallback if OS blocks foreground start in restricted background state
                val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                nm.notify(NOTIFICATION_ID, notification)
            }
        } else {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(NOTIFICATION_ID, notification)
        }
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

        val prevIntent = serviceActionIntent(ACTION_PREVIOUS, 1)
        val playPauseIntent = serviceActionIntent(if (isPlaying) ACTION_PAUSE else ACTION_PLAY, 2)
        val nextIntent = serviceActionIntent(ACTION_NEXT, 3)

        val playPauseIcon = if (isPlaying) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play
        val playPauseLabel = if (isPlaying) "Pause" else "Play"

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle(currentTitle)
            .setContentText(currentArtist.ifBlank { currentAlbum })
            .setSubText(currentAlbum.takeIf { it.isNotBlank() && it != currentArtist })
            .setLargeIcon(currentArtwork)
            .setContentIntent(contentPending)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOnlyAlertOnce(true)
            .setOngoing(isPlaying)
            .addAction(android.R.drawable.ic_media_previous, "Previous", prevIntent)
            .addAction(playPauseIcon, playPauseLabel, playPauseIntent)
            .addAction(android.R.drawable.ic_media_next, "Next", nextIntent)
            .setStyle(
                MediaStyle()
                    .setMediaSession(mediaSession.sessionToken)
                    .setShowActionsInCompactView(0, 1, 2)
            )
            .build()
    }

    private fun serviceActionIntent(action: String, requestCode: Int): PendingIntent {
        val intent = Intent(this, MediaPlaybackService::class.java).apply { this.action = action }
        return PendingIntent.getService(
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

    private fun stopForegroundAndRelease() {
        isPlaying = false
        unregisterNoisyReceiver()
        releaseLocks()
        abandonAudioFocus()
        if (isForeground) {
            stopForeground(STOP_FOREGROUND_REMOVE)
            isForeground = false
        }
    }

    override fun onDestroy() {
        stopForegroundAndRelease()
        mediaSession.isActive = false
        mediaSession.release()
        artworkExecutor.shutdownNow()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
