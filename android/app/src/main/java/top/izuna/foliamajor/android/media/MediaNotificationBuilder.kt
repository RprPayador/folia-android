package top.izuna.foliamajor.android.media

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import android.view.KeyEvent
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import androidx.media.app.NotificationCompat.MediaStyle
import top.izuna.foliamajor.android.DEFAULT_SDK_INT_PROVIDER
import top.izuna.foliamajor.android.MainActivity
import top.izuna.foliamajor.android.R
import top.izuna.foliamajor.android.SdkIntProvider
import top.izuna.foliamajor.android.isAtLeastSdk

// 媒体通知与元数据构建协作者：负责通知重发判定、持续状态与投递策略、MediaMetadata/PlaybackState 与 Android Notification 构建。

internal class MediaNotificationBuilder(
    private val context: Context,
    private val sdkIntProvider: () -> SdkIntProvider,
) {
    companion object {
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
            inTransitionGrace: Boolean = false,
        ): Boolean = pendingForegroundStart || isPlaying || isBuffering || inTransitionGrace

        internal fun resolveNotificationActionDeliveryMode(
            intentAction: String,
            isForeground: Boolean,
            sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
        ): NotificationActionDeliveryMode {
            val useServiceChannel = when (intentAction) {
                MediaPlaybackService.ACTION_PLAY, MediaPlaybackService.ACTION_TOGGLE -> true
                MediaPlaybackService.ACTION_NEXT, MediaPlaybackService.ACTION_PREVIOUS -> !isForeground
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

        internal fun resolveMediaButtonKeyCode(intentAction: String): Int? = when (intentAction) {
            MediaPlaybackService.ACTION_PLAY -> KeyEvent.KEYCODE_MEDIA_PLAY
            MediaPlaybackService.ACTION_TOGGLE -> KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
            MediaPlaybackService.ACTION_NEXT -> KeyEvent.KEYCODE_MEDIA_NEXT
            MediaPlaybackService.ACTION_PREVIOUS -> KeyEvent.KEYCODE_MEDIA_PREVIOUS
            else -> null
        }

        internal fun resolveNotificationSmallIcon(isPlaying: Boolean): Int =
            if (isPlaying) android.R.drawable.ic_media_play else android.R.drawable.ic_media_pause

        internal fun buildColdStartResumeIntentSpec(
            mediaId: String?,
            query: String? = null,
            mediaFocus: String? = null,
            searchTitle: String? = null,
            searchArtist: String? = null,
            searchAlbum: String? = null,
        ): ColdStartResumeIntentSpec {
            val resolvedSearch = VoiceSearchQueryResolver.parse(
                rawQuery = query,
                mediaFocus = mediaFocus,
                title = searchTitle,
                artist = searchArtist,
                album = searchAlbum,
            )
            val normalizedQuery = resolvedSearch.query.takeIf { it.isNotEmpty() }
            return ColdStartResumeIntentSpec(
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP,
                mediaIdExtraKey = MediaPlaybackService.EXTRA_COLD_START_RESUME_MEDIA_ID,
                mediaIdExtraValue = if (normalizedQuery != null) "" else mediaId?.trim().orEmpty(),
                queryExtraKey = MediaPlaybackService.EXTRA_COLD_START_RESUME_QUERY,
                queryExtraValue = normalizedQuery,
                mediaFocus = if (normalizedQuery != null) resolvedSearch.mediaFocus else null,
                searchTitle = if (normalizedQuery != null) resolvedSearch.title else null,
                searchArtist = if (normalizedQuery != null) resolvedSearch.artist else null,
                searchAlbum = if (normalizedQuery != null) resolvedSearch.album else null,
            )
        }

        internal fun buildColdStartResumeIntentSpec(pending: PendingResumeCommand): ColdStartResumeIntentSpec {
            return if (pending.action == "playFromSearch") {
                buildColdStartResumeIntentSpec(
                    mediaId = null,
                    query = pending.query,
                    mediaFocus = pending.mediaFocus,
                    searchTitle = pending.searchTitle,
                    searchArtist = pending.searchArtist,
                    searchAlbum = pending.searchAlbum,
                )
            } else {
                buildColdStartResumeIntentSpec(mediaId = pending.mediaId)
            }
        }

        internal fun applyColdStartResumeIntentSpec(
            intent: Intent,
            spec: ColdStartResumeIntentSpec,
        ): Intent = intent.apply {
            flags = spec.flags
            putExtra(spec.mediaIdExtraKey, spec.mediaIdExtraValue)
            spec.queryExtraValue?.let { putExtra(spec.queryExtraKey, it) }
            spec.mediaFocus?.let { putExtra(MediaStore.EXTRA_MEDIA_FOCUS, it) }
            spec.searchTitle?.let { putExtra(MediaStore.EXTRA_MEDIA_TITLE, it) }
            spec.searchArtist?.let { putExtra(MediaStore.EXTRA_MEDIA_ARTIST, it) }
            spec.searchAlbum?.let { putExtra(MediaStore.EXTRA_MEDIA_ALBUM, it) }
        }

        internal fun buildMediaMetadataSpec(
            title: String,
            artist: String,
            album: String,
            durationMs: Long,
            hasArtwork: Boolean,
            mediaId: String,
            artworkUri: String,
        ): MediaMetadataSpec =
            MediaMetadataSpec(
                title = title,
                artist = artist,
                album = album,
                durationMs = durationMs,
                hasArtwork = hasArtwork,
                mediaId = mediaId,
                displayTitle = title,
                displaySubtitle = artist.ifBlank { album },
                hasArt = hasArtwork,
                artworkUri = artworkUri,
            )

        internal fun buildMediaMetadata(
            spec: MediaMetadataSpec,
            artwork: Bitmap?,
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

        internal fun buildCloseCustomAction(closeLabel: String): PlaybackStateCompat.CustomAction =
            PlaybackStateCompat.CustomAction.Builder(
                MediaPlaybackService.CUSTOM_ACTION_CLOSE,
                closeLabel,
                R.drawable.ic_media_close,
            ).build()

        internal fun buildPlaybackState(
            isPlaying: Boolean,
            isBuffering: Boolean,
            positionMs: Long,
            updateTimeMs: Long,
            activeQueueItemId: Long,
            closeLabel: String,
        ): PlaybackStateCompat {
            val state = when {
                isBuffering -> PlaybackStateCompat.STATE_BUFFERING
                isPlaying -> PlaybackStateCompat.STATE_PLAYING
                else -> PlaybackStateCompat.STATE_PAUSED
            }
            val speed = if (isPlaying && !isBuffering) 1.0f else 0.0f
            return PlaybackStateCompat.Builder()
                .setActions(MediaPlaybackService.SUPPORTED_PLAYBACK_ACTIONS)
                .setState(state, positionMs, speed, updateTimeMs)
                .setActiveQueueItemId(activeQueueItemId)
                .addCustomAction(buildCloseCustomAction(closeLabel))
                .build()
        }

        internal fun buildClearedPlaybackState(updateTimeMs: Long): PlaybackStateCompat =
            PlaybackStateCompat.Builder()
                .setActions(0L)
                .setState(
                    PlaybackStateCompat.STATE_NONE,
                    PlaybackStateCompat.PLAYBACK_POSITION_UNKNOWN,
                    0.0f,
                    updateTimeMs,
                )
                .build()

        internal fun buildBalFallbackPlaybackState(
            mediaId: String?,
            positionMs: Long,
            updateTimeMs: Long,
            errorMessage: String,
            query: String? = null,
        ): PlaybackStateCompat {
            val cleanQuery = VoiceSearchQueryResolver.parse(rawQuery = query).query.takeIf { it.isNotEmpty() }
            val extras = Bundle().apply {
                if (!mediaId.isNullOrBlank()) {
                    putString(MediaPlaybackService.EXTRA_COLD_START_RESUME_MEDIA_ID, mediaId)
                }
                if (cleanQuery != null) {
                    putString(MediaPlaybackService.EXTRA_COLD_START_RESUME_QUERY, cleanQuery)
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
            snapshot: RecentPlaybackSnapshot?,
            fallbackTitle: String,
            prompt: String,
            playLabel: String,
            hasResumePendingIntent: Boolean,
        ): BalResumeFallbackNotificationSpec {
            val searchTitle = if (pending.action == "playFromSearch") {
                val resolved = VoiceSearchQueryResolver.parse(
                    rawQuery = pending.query,
                    mediaFocus = pending.mediaFocus,
                    title = pending.searchTitle,
                    artist = pending.searchArtist,
                    album = pending.searchAlbum,
                )
                resolved.query.takeIf { it.isNotEmpty() }
                    ?: resolved.title
                    ?: resolved.artist
                    ?: resolved.album
            } else {
                null
            }
            val matchedTrack = if (searchTitle == null) {
                pending.mediaId?.takeIf { it.isNotBlank() }?.let { targetId ->
                    snapshot?.queue?.firstOrNull { it.mediaId == targetId }
                        ?: snapshot?.recentTrack?.takeIf { it.mediaId == targetId }
                } ?: snapshot?.recentTrack
            } else {
                null
            }
            val title = searchTitle
                ?: matchedTrack?.title?.takeIf { it.isNotBlank() }
                ?: fallbackTitle.ifBlank { "Folia" }
            return BalResumeFallbackNotificationSpec(
                channelId = MediaPlaybackService.CHANNEL_ID,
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

        internal fun buildNotificationLayoutSpec(
            isPlaying: Boolean,
            isBuffering: Boolean,
            isForeground: Boolean,
            nowElapsedMs: Long,
            transitionGraceUntilMs: Long,
            sdkIntProvider: SdkIntProvider,
            resolveActionLabel: (Int, String) -> String,
        ): MediaNotificationLayoutSpec {
            val playPauseAction = if (isPlaying || isBuffering) {
                MediaNotificationActionSpec(
                    id = "pause",
                    iconRes = android.R.drawable.ic_media_pause,
                    label = resolveActionLabel(R.string.media_action_pause, "Pause"),
                    intentAction = MediaPlaybackService.ACTION_PAUSE,
                    requestCode = 2,
                    deliveryMode = resolveNotificationActionDeliveryMode(
                        MediaPlaybackService.ACTION_PAUSE,
                        isForeground,
                        sdkIntProvider,
                    ),
                )
            } else {
                MediaNotificationActionSpec(
                    id = "play",
                    iconRes = android.R.drawable.ic_media_play,
                    label = resolveActionLabel(R.string.media_action_play, "Play"),
                    intentAction = MediaPlaybackService.ACTION_PLAY,
                    requestCode = 2,
                    deliveryMode = resolveNotificationActionDeliveryMode(
                        MediaPlaybackService.ACTION_PLAY,
                        isForeground,
                        sdkIntProvider,
                    ),
                )
            }
            return MediaNotificationLayoutSpec(
                actions = listOf(
                    MediaNotificationActionSpec(
                        id = "previous",
                        iconRes = android.R.drawable.ic_media_previous,
                        label = resolveActionLabel(R.string.media_action_previous, "Previous"),
                        intentAction = MediaPlaybackService.ACTION_PREVIOUS,
                        requestCode = 1,
                        deliveryMode = resolveNotificationActionDeliveryMode(
                            MediaPlaybackService.ACTION_PREVIOUS,
                            isForeground,
                            sdkIntProvider,
                        ),
                    ),
                    playPauseAction,
                    MediaNotificationActionSpec(
                        id = "next",
                        iconRes = android.R.drawable.ic_media_next,
                        label = resolveActionLabel(R.string.media_action_next, "Next"),
                        intentAction = MediaPlaybackService.ACTION_NEXT,
                        requestCode = 3,
                        deliveryMode = resolveNotificationActionDeliveryMode(
                            MediaPlaybackService.ACTION_NEXT,
                            isForeground,
                            sdkIntProvider,
                        ),
                    ),
                    MediaNotificationActionSpec(
                        id = "close",
                        iconRes = R.drawable.ic_media_close,
                        label = resolveActionLabel(R.string.media_action_close, "Close"),
                        intentAction = MediaPlaybackService.ACTION_CLOSE,
                        requestCode = 5,
                        deliveryMode = resolveNotificationActionDeliveryMode(
                            MediaPlaybackService.ACTION_CLOSE,
                            isForeground,
                            sdkIntProvider,
                        ),
                    ),
                ),
                compactActionIndices = listOf(0, 1, 2),
                showCancelButton = true,
                cancelIntentAction = MediaPlaybackService.ACTION_CLOSE,
                deleteIntentAction = MediaPlaybackService.ACTION_CLOSE,
                visibility = NotificationCompat.VISIBILITY_PUBLIC,
                category = NotificationCompat.CATEGORY_TRANSPORT,
                ongoing = resolveEffectiveOngoing(isPlaying, nowElapsedMs, transitionGraceUntilMs, isBuffering),
            )
        }

        internal fun buildVisualKey(
            title: String,
            artist: String,
            album: String,
            coverUrl: String,
            artwork: Bitmap?,
            isPlaying: Boolean,
            isBuffering: Boolean,
            durationMs: Long,
            nowElapsedMs: Long,
            transitionGraceUntilMs: Long,
            hasFallbackPrompt: Boolean = false,
        ): MediaNotificationVisualKey =
            MediaNotificationVisualKey(
                title = title,
                artist = artist,
                album = album,
                coverUrl = coverUrl,
                artworkIdentity = System.identityHashCode(artwork),
                isPlaying = isPlaying,
                hasDuration = durationMs > 0L,
                ongoing = resolveEffectiveOngoing(isPlaying, nowElapsedMs, transitionGraceUntilMs, isBuffering),
                hasFallbackPrompt = hasFallbackPrompt,
                isBuffering = isBuffering,
            )
    }

    fun buildColdStartResumeIntent(spec: ColdStartResumeIntentSpec): Intent =
        applyColdStartResumeIntentSpec(Intent(context, MainActivity::class.java), spec)

    fun buildColdStartResumeIntent(mediaId: String?): Intent =
        buildColdStartResumeIntent(buildColdStartResumeIntentSpec(mediaId))

    fun buildColdStartResumeIntent(pending: PendingResumeCommand): Intent =
        buildColdStartResumeIntent(buildColdStartResumeIntentSpec(pending))

    fun createBalResumePendingIntent(mediaId: String?): PendingIntent? =
        PendingIntent.getActivity(
            context,
            6,
            buildColdStartResumeIntent(mediaId),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    fun createBalResumePendingIntent(pending: PendingResumeCommand): PendingIntent? =
        PendingIntent.getActivity(
            context,
            6,
            buildColdStartResumeIntent(pending),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    fun buildBalResumeFallbackNotification(
        spec: BalResumeFallbackNotificationSpec,
        artwork: Bitmap?,
        resumePendingIntent: PendingIntent?,
    ): Notification {
        val builder = NotificationCompat.Builder(context, spec.channelId)
            .setSmallIcon(spec.smallIconRes)
            .setContentTitle(spec.title)
            .setContentText(spec.prompt)
            .setLargeIcon(artwork)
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

    fun buildNotification(
        title: String,
        artist: String,
        album: String,
        artwork: Bitmap?,
        isPlaying: Boolean,
        layout: MediaNotificationLayoutSpec,
        sessionToken: MediaSessionCompat.Token,
        statusPrompt: String? = null,
    ): Notification {
        val launchIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val contentPending = PendingIntent.getActivity(
            context,
            0,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val deleteIntent = broadcastActionIntent(layout.deleteIntentAction, 4)
        val cancelIntent = broadcastActionIntent(layout.cancelIntentAction, 5)
        val primaryText = statusPrompt?.takeIf { it.isNotBlank() } ?: artist.ifBlank { album }
        val secondarySubText = if (!statusPrompt.isNullOrBlank()) {
            artist.ifBlank { album }.takeIf { it.isNotBlank() }
        } else {
            album.takeIf { it.isNotBlank() && it != artist }
        }

        val builder = NotificationCompat.Builder(context, MediaPlaybackService.CHANNEL_ID)
            .setSmallIcon(resolveNotificationSmallIcon(isPlaying))
            .setContentTitle(title)
            .setContentText(primaryText)
            .setSubText(secondarySubText)
            .setLargeIcon(artwork)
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
            .setMediaSession(sessionToken)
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

    private fun buildServiceChannelActionIntent(
        action: String,
        startedForeground: Boolean,
        intentFactory: (Context) -> Intent,
        keyEventFactory: (Int, Int) -> KeyEvent,
    ): Intent = intentFactory(context).apply {
        val keyCode = resolveMediaButtonKeyCode(action)
        if (keyCode != null) {
            this.action = Intent.ACTION_MEDIA_BUTTON
            putExtra(Intent.EXTRA_KEY_EVENT, keyEventFactory(KeyEvent.ACTION_DOWN, keyCode))
        } else {
            this.action = action
            if (startedForeground) {
                putExtra(MediaPlaybackService.EXTRA_STARTED_FOREGROUND, true)
            }
            MediaPlaybackService.attachInternalCommandToken(this, context)
        }
    }

    internal fun buildForegroundServiceActionIntent(
        action: String,
        intentFactory: (Context) -> Intent = { ctx -> Intent(ctx, MediaPlaybackService::class.java) },
        keyEventFactory: (Int, Int) -> KeyEvent = { eventAction, keyCode -> KeyEvent(eventAction, keyCode) },
    ): Intent = buildServiceChannelActionIntent(
        action = action,
        startedForeground = true,
        intentFactory = intentFactory,
        keyEventFactory = keyEventFactory,
    )

    internal fun buildServiceActionIntent(
        action: String,
        intentFactory: (Context) -> Intent = { ctx -> Intent(ctx, MediaPlaybackService::class.java) },
        keyEventFactory: (Int, Int) -> KeyEvent = { eventAction, keyCode -> KeyEvent(eventAction, keyCode) },
    ): Intent = buildServiceChannelActionIntent(
        action = action,
        startedForeground = false,
        intentFactory = intentFactory,
        keyEventFactory = keyEventFactory,
    )

    internal fun buildBroadcastActionIntent(
        action: String,
        intentFactory: (Context) -> Intent = { ctx -> Intent(ctx, MediaNotificationActionReceiver::class.java) },
    ): Intent = intentFactory(context).apply {
        this.action = action
        setPackage(context.packageName)
    }

    private fun foregroundServiceActionIntent(action: String, requestCode: Int): PendingIntent {
        val intent = buildForegroundServiceActionIntent(action)
        return if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider())) {
            PendingIntent.getForegroundService(
                context,
                requestCode,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        } else {
            PendingIntent.getService(
                context,
                requestCode,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }
    }

    private fun serviceActionIntent(action: String, requestCode: Int): PendingIntent {
        val intent = buildServiceActionIntent(action)
        return PendingIntent.getService(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    /**
     * Uses an explicit non-exported broadcast receiver PendingIntent so tapping notification controls
     * (and dismissing notifications after process death) never requires background startService/FGS.
     */
    private fun broadcastActionIntent(action: String, requestCode: Int): PendingIntent {
        val intent = buildBroadcastActionIntent(action)
        return PendingIntent.getBroadcast(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    @RequiresApi(Build.VERSION_CODES.O)
    fun buildNotificationChannel(): NotificationChannel =
        NotificationChannel(
            MediaPlaybackService.CHANNEL_ID,
            "Folia Playback",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "Media playback controls and lockscreen artwork"
            setShowBadge(false)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        }
}
