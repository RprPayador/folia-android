package top.izuna.foliamajor.android.media

import android.net.Uri
import android.os.Bundle
import android.support.v4.media.MediaBrowserCompat
import android.support.v4.media.MediaDescriptionCompat
import android.support.v4.media.session.MediaSessionCompat
import android.util.Log
import androidx.core.net.toUri
import androidx.media.MediaBrowserServiceCompat
import top.izuna.foliamajor.android.R
import top.izuna.foliamajor.android.local.AndroidLocalCoverStore
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

// 媒体浏览树与封面 URI 授权协作者：负责根节点权限解析、最近播放/队列节点构建、FileProvider 授权与补授权及队列签名去重。

internal data class SessionQueueSyncResult(
    val boundedTracks: List<RecentPlaybackTrack>,
    val queueItems: List<MediaSessionCompat.QueueItem>,
    val queueItemIdToMediaId: Map<Long, String>,
    val queueTitle: CharSequence,
)

@Suppress("LongParameterList")
internal class MediaBrowserTreeBuilder(
    private val ownPackageName: () -> String?,
    private val ownUid: () -> Int,
    private val hasPlatformSignature: (String) -> Boolean,
    private val recentPlaybackStore: () -> RecentPlaybackStore?,
    private val mediaArtworkCache: () -> MediaArtworkCache?,
    private val resolveArtworkContentUri: (File) -> Uri?,
    private val grantArtworkUriReadPermission: (clientPackageName: String, uri: Uri) -> Unit,
    private val resolveActionLabel: (resId: Int, fallback: String) -> String,
    private val resolveQuantityLabel: (resId: Int, quantity: Int, fallback: String) -> String,
    private val localCoverStore: () -> AndroidLocalCoverStore? = { null },
) {
    private val authorizedBrowserPackages = LinkedHashSet<String>()
    private val publishedMetadataArtworkUri = AtomicReference<Uri?>(null)
    private val publishedQueueArtworkUris = LinkedHashSet<Uri>()
    private val platformSignatureCache = ConcurrentHashMap<String, Boolean>()
    private val grantedPackageUris = ConcurrentHashMap<String, Boolean>()
    private val queueSyncLock = Any()
    private var lastRawQueueSignature: String? = null
    private var lastQueueSignature: String? = null
    private val metadataUriLock = Any()
    private var lastResolvedMetadataCoverKey: String? = null
    private var lastResolvedMetadataArtworkUri: String = ""

    private fun isPlatformSignedCached(clientPackageName: String): Boolean {
        val pkg = clientPackageName.trim()
        if (pkg.isEmpty()) return false
        platformSignatureCache[pkg]?.let { return it }
        val signed = hasPlatformSignature(pkg)
        platformSignatureCache[pkg] = signed
        return signed
    }

    private fun grantArtworkUriReadPermissionIfNeeded(
        clientPackageName: String,
        uri: Uri,
        force: Boolean = false,
    ) {
        val pkg = clientPackageName.trim()
        if (pkg.isEmpty()) return
        val grantKey = "$pkg|$uri"
        if (!force && grantedPackageUris.containsKey(grantKey)) {
            return
        }
        grantArtworkUriReadPermission(pkg, uri)
        if (grantedPackageUris.size >= MAX_GRANTED_URI_CACHE_ENTRIES) {
            grantedPackageUris.clear()
        }
        grantedPackageUris[grantKey] = true
    }

    fun resolveBrowserRoot(
        clientPackageName: String,
        clientUid: Int,
        isRecentHint: Boolean,
    ): MediaBrowserRootSpec? {
        val allowed = MediaBrowserAccessPolicy.isCallerAllowed(
            clientPackageName = clientPackageName,
            clientUid = clientUid,
            ownPackageName = ownPackageName(),
            ownUid = ownUid(),
            hasPlatformSignature = isPlatformSignedCached(clientPackageName),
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

    fun onGetRoot(
        clientPackageName: String,
        clientUid: Int,
        rootHints: Bundle?,
    ): MediaBrowserServiceCompat.BrowserRoot? {
        val isRecentHint = rootHints?.getBoolean(MediaBrowserServiceCompat.BrowserRoot.EXTRA_RECENT, false) == true
        val spec = resolveBrowserRoot(clientPackageName, clientUid, isRecentHint) ?: return null
        val trimmedPkg = clientPackageName.trim()
        if (trimmedPkg.isNotEmpty()) {
            synchronized(authorizedBrowserPackages) {
                authorizedBrowserPackages.add(trimmedPkg)
            }
            regrantPublishedArtworkUrisToPackage(trimmedPkg)
        }
        val extras = if (spec.isRecent) {
            Bundle().apply { putBoolean(MediaBrowserServiceCompat.BrowserRoot.EXTRA_RECENT, true) }
        } else {
            null
        }
        return MediaBrowserServiceCompat.BrowserRoot(spec.rootId, extras)
    }

    fun regrantPublishedArtworkUrisToPackage(clientPackageName: String) {
        val pkg = clientPackageName.trim()
        if (pkg.isEmpty()) return
        val urisToGrant = LinkedHashSet<Uri>()
        publishedMetadataArtworkUri.get()?.let { urisToGrant.add(it) }
        synchronized(publishedQueueArtworkUris) {
            urisToGrant.addAll(publishedQueueArtworkUris)
        }
        for (uri in urisToGrant) {
            // Connecting/reconnecting browse clients may have restarted and lost temporary URI grants.
            grantArtworkUriReadPermissionIfNeeded(pkg, uri, force = true)
        }
    }

    internal fun resolveAllowedBrowseGrantPackages(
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
        val ownPkg = ownPackageName()
        val ownUidValue = ownUid()
        return buildSet {
            for (pkg in targetPackages) {
                val allowed = MediaBrowserAccessPolicy.isCallerAllowed(
                    clientPackageName = pkg,
                    clientUid = -1,
                    ownPackageName = ownPkg,
                    ownUid = ownUidValue,
                    hasPlatformSignature = isPlatformSignedCached(pkg),
                )
                if (allowed) {
                    add(pkg)
                }
            }
        }
    }

    fun buildBrowseChildrenSpecs(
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

    fun buildBrowseChildren(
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
                    descBuilder.setIconUri(spec.iconUri.toUri())
                } catch (_: Exception) {
                    // Ignore malformed URI
                }
            }
            var flags = 0
            if (spec.browsable) flags = flags or MediaBrowserCompat.MediaItem.FLAG_BROWSABLE
            if (spec.playable) flags = flags or MediaBrowserCompat.MediaItem.FLAG_PLAYABLE
            MediaBrowserCompat.MediaItem(descBuilder.build(), flags)
        }

    fun resolveBrowseIconUriForTrack(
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
                    resolvedUriSink.add(cachedUriString.toUri())
                } catch (_: Exception) {
                    // Ignore malformed URI
                }
            }
            return cachedUriString
        }
        val coverFile = if (rawCover.startsWith(AndroidLocalCoverStore.LOCAL_COVER_PATH_PREFIX)) {
            localCoverStore()?.resolveCoverFileForPath(rawCover)
        } else {
            mediaArtworkCache()?.resolveCachedFile(rawCover)
        }
        val contentUri = coverFile?.let { resolveArtworkContentUri(it) }
        val resolved = if (contentUri != null) {
            resolvedUriSink?.add(contentUri)
            for (pkg in allowedPackages) {
                grantArtworkUriReadPermissionIfNeeded(pkg, contentUri)
            }
            contentUri.toString()
        } else {
            ""
        }
        iconUriCache?.put(rawCover, resolved)
        return resolved
    }

    fun resolveCurrentTrackArtworkUri(
        currentCoverUrl: String,
        currentMediaId: String,
        currentTitle: String,
        currentArtist: String,
        currentAlbum: String,
        force: Boolean = false,
    ): String {
        val rawCover = currentCoverUrl.trim()
        if (rawCover.isEmpty()) {
            synchronized(metadataUriLock) {
                lastResolvedMetadataCoverKey = null
                lastResolvedMetadataArtworkUri = ""
            }
            publishedMetadataArtworkUri.set(null)
            return ""
        }
        val persistedCover = if (MediaArtworkLoader.isInlineArtworkDataUrl(rawCover)) {
            recentPlaybackStore()?.load()?.recentTrack
                ?.takeIf { it.mediaId == currentMediaId }
                ?.coverUrl
                ?.trim()
                .orEmpty()
        } else {
            rawCover
        }
        if (persistedCover.isEmpty()) {
            synchronized(metadataUriLock) {
                lastResolvedMetadataCoverKey = null
                lastResolvedMetadataArtworkUri = ""
            }
            publishedMetadataArtworkUri.set(null)
            return ""
        }
        val cacheKey = "$currentMediaId|$persistedCover"
        if (!force) {
            synchronized(metadataUriLock) {
                if (cacheKey == lastResolvedMetadataCoverKey && lastResolvedMetadataArtworkUri.isNotEmpty()) {
                    return lastResolvedMetadataArtworkUri
                }
            }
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
        synchronized(metadataUriLock) {
            lastResolvedMetadataCoverKey = cacheKey
            lastResolvedMetadataArtworkUri = resolved
        }
        publishedMetadataArtworkUri.set(uriSink.firstOrNull())
        return resolved
    }

    fun buildSessionQueueIfChanged(
        tracks: List<RecentPlaybackTrack>,
        force: Boolean = false,
        revalidateArtwork: Boolean = false,
    ): SessionQueueSyncResult? = synchronized(queueSyncLock) {
        val bounded = tracks.take(RecentPlaybackStore.MAX_QUEUE_ITEMS)
        val rawSignature = bounded.joinToString("|") { track ->
            "${track.mediaId}:${track.title}:${track.artist}:${track.album}:${track.coverUrl.trim()}"
        }
        if (!force && !revalidateArtwork && rawSignature == lastRawQueueSignature) {
            return null
        }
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
        lastRawQueueSignature = rawSignature
        if (!force && signature == lastQueueSignature) return null
        lastQueueSignature = signature
        synchronized(publishedQueueArtworkUris) {
            publishedQueueArtworkUris.clear()
            publishedQueueArtworkUris.addAll(resolvedUris)
        }
        val idToMediaId = LinkedHashMap<Long, String>()
        val queueItems = resolvedEntries.mapIndexed { index, (track, iconUriString) ->
            val queueId = (index + 1).toLong()
            idToMediaId[queueId] = track.mediaId
            val descBuilder = MediaDescriptionCompat.Builder()
                .setMediaId(track.mediaId)
                .setTitle(track.title)
                .setSubtitle(track.artist.ifBlank { track.album })
                .setDescription(track.album)
            if (iconUriString.isNotBlank()) {
                try {
                    descBuilder.setIconUri(iconUriString.toUri())
                } catch (_: Exception) {
                    // Ignore malformed URI
                }
            }
            MediaSessionCompat.QueueItem(descBuilder.build(), queueId)
        }
        SessionQueueSyncResult(
            boundedTracks = bounded,
            queueItems = queueItems,
            queueItemIdToMediaId = idToMediaId,
            queueTitle = resolveActionLabel(R.string.media_queue_title, "Up Next"),
        )
    }

    fun loadChildrenAsync(
        parentId: String,
        callerPkg: String?,
        result: MediaBrowserServiceCompat.Result<MutableList<MediaBrowserCompat.MediaItem>>,
        isDestroyed: () -> Boolean,
        submitTask: (Runnable) -> Future<*>?,
    ) {
        result.detach()
        val delivered = AtomicBoolean(false)
        fun deliverOnce(items: MutableList<MediaBrowserCompat.MediaItem>) {
            if (!delivered.compareAndSet(false, true)) return
            try {
                result.sendResult(items)
            } catch (err: Exception) {
                Log.w(MediaPlaybackService.TAG, "[MediaBrowser] Failed to deliver browse children for $parentId (${err.javaClass.simpleName})")
            }
        }
        if (isDestroyed()) {
            deliverOnce(mutableListOf())
            return
        }
        try {
            submitTask(Runnable {
                if (isDestroyed() || Thread.currentThread().isInterrupted) {
                    deliverOnce(mutableListOf())
                    return@Runnable
                }
                val items = try {
                    buildBrowseChildren(parentId, callerPkg).toMutableList()
                } catch (err: Exception) {
                    Log.w(MediaPlaybackService.TAG, "[MediaBrowser] Failed to build browse children for $parentId (${err.javaClass.simpleName})")
                    mutableListOf()
                }
                deliverOnce(items)
            })
        } catch (err: RejectedExecutionException) {
            Log.w(MediaPlaybackService.TAG, "[MediaBrowser] Browse load task rejected by executor (${err.javaClass.simpleName})")
            deliverOnce(mutableListOf())
        } catch (err: Exception) {
            Log.w(MediaPlaybackService.TAG, "[MediaBrowser] Failed to schedule browse load task (${err.javaClass.simpleName})")
            deliverOnce(mutableListOf())
        }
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

    companion object {
        private const val MAX_GRANTED_URI_CACHE_ENTRIES = 1024
    }
}
