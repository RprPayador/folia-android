package top.izuna.foliamajor.android.media

import android.graphics.Bitmap
import android.os.Build
import android.util.Log
import okhttp3.CacheControl
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Dispatcher
import okhttp3.Request
import okhttp3.Response
import top.izuna.foliamajor.android.Base64Compat
import top.izuna.foliamajor.android.DEFAULT_SDK_INT_PROVIDER
import top.izuna.foliamajor.android.FoliaHttpClients
import top.izuna.foliamajor.android.NetworkTransitionTracker
import top.izuna.foliamajor.android.SdkIntProvider
import top.izuna.foliamajor.android.isAtLeastSdk
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.URI
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

// 封面加载协作者：负责域名白名单、Referer 解析、内联 Data URL 解码、OkHttp 拉取与磁盘缓存回退及邻近队列预取。

internal class MediaArtworkLoader(
    private val isAlive: () -> Boolean,
    private val currentCoverUrl: () -> String,
    private val callFactory: () -> Call.Factory,
    private val networkPolicy: () -> ArtworkNetworkPolicy,
    private val artworkCache: () -> MediaArtworkCache?,
    private val submitInlineDecodeTask: (Runnable) -> Future<*>?,
    private val decodeBitmap: (ByteArray) -> Bitmap?,
    private val postToMain: (Runnable) -> Unit,
    private val onArtworkLoaded: (url: String, bitmap: Bitmap?) -> Unit,
    private val onQueueArtworkCached: (url: String) -> Unit,
    private val onCancelRequests: (scopeTag: Any) -> Unit = {},
    private val extraDispatchersForCancel: () -> List<Dispatcher> = { emptyList() },
) {
    companion object {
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

        internal const val QUEUE_ARTWORK_PREFETCH_WINDOW_RADIUS = 3
        internal const val MAX_QUEUE_ARTWORK_PREFETCH_ITEMS = 6
        internal const val MAX_CONCURRENT_QUEUE_PREFETCH_CALLS = 2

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
                Log.w(MediaPlaybackService.TAG, "[Artwork] Failed to Base64-decode inline artwork data URL (${err.javaClass.simpleName})")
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

        internal fun resolveArtworkReferer(url: String): String? = try {
            val host = URI(url).host?.lowercase().orEmpty()
            when {
                host.endsWith(".bcbits.com") -> "https://bandcamp.com/"
                host.endsWith(".sndcdn.com") -> "https://soundcloud.com/"
                else -> null
            }
        } catch (_: Exception) {
            null
        }

        internal fun resolveNetworkPolicy(
            snapshot: ArtworkConnectivitySnapshot?,
            sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
        ): ArtworkNetworkPolicy {
            if (snapshot == null) return ArtworkNetworkPolicy()
            val dataSaverRestricted = if (isAtLeastSdk(Build.VERSION_CODES.N, sdkIntProvider)) {
                snapshot.restrictBackgroundStatus?.let {
                    NetworkTransitionTracker.isDataSaverRestricted(it)
                } ?: false
            } else {
                false
            }
            return ArtworkNetworkPolicy(
                online = snapshot.hasInternetCapability,
                dataSaverRestricted = dataSaverRestricted,
                metered = snapshot.isMetered,
            )
        }
    }

    internal val artworkScopeTag = Any()
    private val activeArtworkCall = AtomicReference<Call?>(null)
    private val activeInlineArtworkTask = AtomicReference<Future<*>?>(null)
    private val inFlightQueuePrefetchCalls = ConcurrentHashMap<String, Call>()
    private val activeQueuePrefetchCount = AtomicInteger(0)

    fun cancelActiveCall() {
        activeArtworkCall.getAndSet(null)?.cancel()
        activeInlineArtworkTask.getAndSet(null)?.cancel(true)
    }

    fun cancelInFlightRequests() {
        cancelActiveCall()
        FoliaHttpClients.cancelByTag(artworkScopeTag)
        for (dispatcher in extraDispatchersForCancel()) {
            if (dispatcher !== FoliaHttpClients.dispatcher) {
                FoliaHttpClients.cancelByTag(artworkScopeTag, dispatcher)
            }
        }
        onCancelRequests(artworkScopeTag)
    }

    fun selectAdjacentQueueArtworkUrlsToPrefetch(
        queue: List<RecentPlaybackTrack>,
        activeMediaId: String,
    ): List<String> {
        if (queue.isEmpty()) return emptyList()
        val cache = artworkCache()
        val activeCover = currentCoverUrl()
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
            if (coverUrl.isEmpty() || coverUrl == activeCover) continue
            if (!isAllowedArtworkUrl(coverUrl)) continue
            if (cache?.resolveCachedFile(coverUrl) != null) continue
            if (inFlightQueuePrefetchCalls.containsKey(coverUrl)) continue
            selected.add(coverUrl)
        }
        return selected.toList()
    }

    fun prefetchAdjacentQueueArtwork(
        queue: List<RecentPlaybackTrack>,
        activeMediaId: String,
    ) {
        if (!isAlive()) return
        if (artworkCache() == null) return
        val policy = networkPolicy()
        if (!policy.shouldAllowBackgroundPrefetch()) return
        val candidates = selectAdjacentQueueArtworkUrlsToPrefetch(queue, activeMediaId)
        for (url in candidates) {
            if (activeQueuePrefetchCount.get() >= MAX_CONCURRENT_QUEUE_PREFETCH_CALLS) break
            enqueueQueueArtworkPrefetch(url)
        }
    }

    private fun enqueueQueueArtworkPrefetch(url: String) {
        if (!isAlive() || !isAllowedArtworkUrl(url)) return
        val request = buildArtworkRequest(url = url, cacheControl = null) ?: return
        val call = callFactory().newCall(request)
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
                        if (call.isCanceled() || !isAlive() || !res.isSuccessful) return
                        val body = res.body ?: return
                        if (body.contentLength() > MAX_ARTWORK_BYTES.toLong()) return
                        val bytes = readBoundedBytes(
                            input = body.byteStream(),
                            maxBytes = MAX_ARTWORK_BYTES,
                            shouldAbort = { call.isCanceled() || !isAlive() },
                        ) ?: return
                        if (bytes.isEmpty()) return
                        stored = artworkCache()?.storeRemoteArtwork(url, bytes, res.header("Content-Type")) != null
                    }
                } catch (_: Exception) {
                    // Best-effort prefetch: ignore errors without affecting active playback.
                } finally {
                    inFlightQueuePrefetchCalls.remove(url, call)
                    activeQueuePrefetchCount.decrementAndGet()
                }
                if (stored && isAlive()) {
                    postToMain(Runnable {
                        onQueueArtworkCached(url)
                    })
                }
            }
        })
    }

    fun cancelQueueArtworkPrefetches() {
        for ((url, call) in inFlightQueuePrefetchCalls.entries) {
            if (inFlightQueuePrefetchCalls.remove(url, call)) {
                call.cancel()
            }
        }
        activeQueuePrefetchCount.set(0)
    }

    fun decodeInlineArtworkAsync(url: String) {
        if (!isAlive() || url != currentCoverUrl()) return
        val taskRef = AtomicReference<Future<*>?>(null)
        val future = try {
            submitInlineDecodeTask(Runnable {
                try {
                    if (!isAlive() || url != currentCoverUrl() || Thread.currentThread().isInterrupted) return@Runnable
                    val bytes = decodeInlineArtworkDataUrl(url) ?: return@Runnable
                    if (!isAlive() || url != currentCoverUrl() || Thread.currentThread().isInterrupted) return@Runnable
                    val bitmap = decodeBitmap(bytes) ?: return@Runnable
                    if (!isAlive() || url != currentCoverUrl() || Thread.currentThread().isInterrupted) return@Runnable
                    postToMain(Runnable {
                        onArtworkLoaded(url, bitmap)
                    })
                } catch (err: Exception) {
                    // Keep empty artwork on decode errors
                    Log.w(MediaPlaybackService.TAG, "[Artwork] Failed to decode inline artwork (${err.javaClass.simpleName})")
                } finally {
                    taskRef.get()?.let { activeInlineArtworkTask.compareAndSet(it, null) }
                }
            })
        } catch (err: RejectedExecutionException) {
            Log.w(MediaPlaybackService.TAG, "[Artwork] Inline artwork decode task rejected by executor (${err.javaClass.simpleName})")
            null
        }
        if (future != null) {
            taskRef.set(future)
            activeInlineArtworkTask.getAndSet(future)?.cancel(true)
            if (!isAlive() || url != currentCoverUrl()) {
                activeInlineArtworkTask.compareAndSet(future, null)
                future.cancel(true)
            }
        }
    }

    internal fun buildArtworkRequest(url: String, cacheControl: CacheControl? = null): Request? = try {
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
        Log.w(MediaPlaybackService.TAG, "[Artwork] Failed to build artwork request (${err.javaClass.simpleName})")
        null
    }

    fun fetchArtworkAsync(url: String, forceRefresh: Boolean = false) {
        if (!isAlive() || url != currentCoverUrl()) return
        val policy = networkPolicy()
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
        if (!isAlive() || url != currentCoverUrl()) return
        val request = buildArtworkRequest(
            url = url,
            cacheControl = if (cacheOnly) CacheControl.FORCE_CACHE else null,
        ) ?: return

        val call = callFactory().newCall(request)
        activeArtworkCall.getAndSet(call)?.cancel()
        if (!isAlive() || url != currentCoverUrl()) {
            activeArtworkCall.compareAndSet(call, null)
            call.cancel()
            return
        }

        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                activeArtworkCall.compareAndSet(call, null)
                if (call.isCanceled()) return
                if (allowCacheFallback && isAlive() && url == currentCoverUrl()) {
                    Log.w(MediaPlaybackService.TAG, "[Artwork] Network artwork fetch failed (${e.javaClass.simpleName}); falling back to disk cache")
                    enqueueArtworkRequest(
                        url = url,
                        cacheOnly = true,
                        allowCacheFallback = false,
                    )
                    return
                }
                // Keep empty artwork on cache miss, network errors, or cancellation.
                Log.w(MediaPlaybackService.TAG, "[Artwork] Failed to fetch artwork (${e.javaClass.simpleName})")
            }

            override fun onResponse(call: Call, response: Response) {
                var shouldTriggerCacheFallback = false
                try {
                    response.use { res ->
                        if (call.isCanceled() || !isAlive() || url != currentCoverUrl()) return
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
                            shouldAbort = { call.isCanceled() || !isAlive() || url != currentCoverUrl() },
                        ) ?: return
                        if (bytes.isEmpty()) return
                        artworkCache()?.storeRemoteArtwork(url, bytes, res.header("Content-Type"))
                        if (call.isCanceled() || !isAlive() || url != currentCoverUrl()) return
                        val bitmap = decodeBitmap(bytes) ?: return
                        if (call.isCanceled() || !isAlive() || url != currentCoverUrl()) return
                        postToMain(Runnable {
                            onArtworkLoaded(url, bitmap)
                        })
                    }
                } catch (err: Exception) {
                    // Keep empty artwork on decode or stream errors
                    Log.w(MediaPlaybackService.TAG, "[Artwork] Failed to process artwork response (${err.javaClass.simpleName})")
                } finally {
                    activeArtworkCall.compareAndSet(call, null)
                }
                if (shouldTriggerCacheFallback && !call.isCanceled() && isAlive() && url == currentCoverUrl()) {
                    enqueueArtworkRequest(
                        url = url,
                        cacheOnly = true,
                        allowCacheFallback = false,
                    )
                }
            }
        })
    }
}
