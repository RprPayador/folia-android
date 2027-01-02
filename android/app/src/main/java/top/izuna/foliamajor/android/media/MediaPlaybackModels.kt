package top.izuna.foliamajor.android.media

// MediaPlaybackService 及其同包协作者共用的纯数据模型、规格定义与枚举。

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
    val coverProvided: Boolean = true,
    val repeatMode: String = MediaPlaybackService.REPEAT_MODE_OFF,
    val shuffleMode: String = MediaPlaybackService.SHUFFLE_MODE_NONE,
    val pendingNetworkRecovery: Boolean = false,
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
    val queryExtraKey: String = MediaPlaybackService.EXTRA_COLD_START_RESUME_QUERY,
    val queryExtraValue: String? = null,
    val mediaFocus: String? = null,
    val searchTitle: String? = null,
    val searchArtist: String? = null,
    val searchAlbum: String? = null,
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
    val hasFallbackPrompt: Boolean = false,
    val isBuffering: Boolean = false,
)

internal data class MediaKeyPress(
    val action: Int,
    val keyCode: Int,
    val repeatCount: Int = 0,
)
