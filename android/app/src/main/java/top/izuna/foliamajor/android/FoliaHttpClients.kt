package top.izuna.foliamajor.android

import android.content.Context
import okhttp3.Cache
import okhttp3.ConnectionPool
import okhttp3.Dispatcher
import okhttp3.OkHttpClient
import java.io.File
import java.util.concurrent.TimeUnit

// Process-wide shared OkHttpClient factory owning a single ConnectionPool, Dispatcher, and bounded cover disk Cache.
object FoliaHttpClients {
    const val COVER_CACHE_DIR_NAME = "folia-cover-http-cache"
    const val COVER_CACHE_MAX_BYTES: Long = 32L * 1024L * 1024L // 32 MiB
    private const val LOG_TAG = "FoliaHttpClients"

    @Volatile
    internal var logger: FoliaNativeLogger = AndroidNativeLogger(LOG_TAG)

    val connectionPool: ConnectionPool = ConnectionPool(8, 2, TimeUnit.MINUTES)

    val dispatcher: Dispatcher = Dispatcher().apply {
        maxRequests = 32
        maxRequestsPerHost = 6
    }

    /** Single process-wide base OkHttpClient with shared connection pool and dispatcher (no disk cache). */
    val baseClient: OkHttpClient = OkHttpClient.Builder()
        .connectionPool(connectionPool)
        .dispatcher(dispatcher)
        .retryOnConnectionFailure(true)
        .build()

    private val coverCacheLock = Any()

    @Volatile
    private var sharedCoverCache: Cache? = null

    @Volatile
    private var sharedCoverCacheDirPath: String? = null

    /** Derived client for NeteaseBridge API traffic (no public cover disk cache, explicit callTimeout). */
    fun neteaseClient(): OkHttpClient = baseClient.newBuilder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .callTimeout(20, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    /** Derived client for authenticated AndroidSourceHttpProxy API & media stream traffic (no disk cache). */
    fun sourceApiClient(): OkHttpClient = baseClient.newBuilder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

    /** Derived client for AndroidAiHttpProxy traffic (no disk cache). */
    fun aiProxyClient(): OkHttpClient = baseClient.newBuilder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(90, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .followRedirects(false)
        .build()

    /** Derived client for SoundCloud OAuth token exchanges (no disk cache). */
    fun soundCloudOAuthClient(): OkHttpClient = baseClient.newBuilder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS)
        .writeTimeout(25, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

    /** Returns the process-wide bounded OkHttp disk Cache for public cover and notification artwork. */
    fun coverCache(context: Context): Cache {
        val cacheRoot = context.applicationContext.cacheDir
        return coverCacheForDir(cacheRoot)
    }

    /** Pure-JVM-testable overload returning a bounded OkHttp disk Cache under [cacheRoot]. */
    @Suppress("TooGenericExceptionCaught")
    internal fun coverCacheForDir(cacheRoot: File): Cache {
        val targetDir = File(cacheRoot, COVER_CACHE_DIR_NAME)
        val canonicalPath = try {
            targetDir.canonicalPath
        } catch (err: Exception) {
            logger.debug("coverCacheForDir", "Failed to canonicalize cover cache directory; falling back to absolute path", err)
            targetDir.absolutePath
        }
        val existing = sharedCoverCache
        if (existing != null && sharedCoverCacheDirPath == canonicalPath) {
            return existing
        }
        synchronized(coverCacheLock) {
            val current = sharedCoverCache
            if (current != null && sharedCoverCacheDirPath == canonicalPath) {
                return current
            }
            val created = Cache(targetDir, COVER_CACHE_MAX_BYTES)
            sharedCoverCache = created
            sharedCoverCacheDirPath = canonicalPath
            return created
        }
    }

    /** Derived client for public cover art proxying with the shared bounded disk Cache. */
    fun coverClient(context: Context): OkHttpClient = coverClientForCache(coverCache(context))

    /** Pure-JVM-testable overload for public cover art proxying with disk Cache under [cacheRoot]. */
    internal fun coverClientForDir(cacheRoot: File): OkHttpClient = coverClientForCache(coverCacheForDir(cacheRoot))

    private fun coverClientForCache(cache: Cache): OkHttpClient = baseClient.newBuilder()
        .cache(cache)
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .callTimeout(20, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

    /**
     * Derived client for MediaPlaybackService notification artwork.
     * Shares both the base ConnectionPool/Dispatcher and the exact same cover disk Cache.
     */
    fun artworkClient(context: Context): OkHttpClient = artworkClientForCache(coverCache(context))

    /** Pure-JVM-testable overload for notification artwork sharing the cover disk Cache under [cacheRoot]. */
    internal fun artworkClientForDir(cacheRoot: File): OkHttpClient = artworkClientForCache(coverCacheForDir(cacheRoot))

    private fun artworkClientForCache(cache: Cache): OkHttpClient = coverClientForCache(cache).newBuilder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(10, TimeUnit.SECONDS)
        .callTimeout(15, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

    /**
     * Cancels all queued and running calls tagged with [tag] on [dispatcher] without affecting
     * calls belonging to other components or shutting down the process-wide dispatcher executor.
     */
    fun cancelByTag(tag: Any, dispatcher: Dispatcher = this.dispatcher): Int {
        var cancelled = 0
        for (call in dispatcher.queuedCalls()) {
            if (call.request().tag() == tag) {
                call.cancel()
                cancelled++
            }
        }
        for (call in dispatcher.runningCalls()) {
            if (call.request().tag() == tag) {
                call.cancel()
                cancelled++
            }
        }
        return cancelled
    }

    /** Convenience overload cancelling all calls tagged with [tag] on [client]'s dispatcher. */
    fun cancelByTag(client: OkHttpClient, tag: Any): Int = cancelByTag(tag, client.dispatcher)

    /** Best-effort eviction of idle pooled TLS/HTTP sockets to release native buffers under memory pressure. */
    @Suppress("TooGenericExceptionCaught")
    fun evictIdleConnections() {
        try {
            connectionPool.evictAll()
        } catch (err: Exception) {
            logger.debug("evictIdleConnections", "Failed to evict idle HTTP connections", err)
        }
    }

    /** Best-effort eviction of the shared cover HTTP disk cache (e.g. when clearing app cache). */
    @Suppress("TooGenericExceptionCaught")
    fun evictCoverCache() {
        synchronized(coverCacheLock) {
            try {
                sharedCoverCache?.evictAll()
            } catch (err: Exception) {
                logger.debug("evictCoverCache", "Failed to evict active cover HTTP cache", err)
            }
        }
        evictIdleConnections()
    }

    /**
     * Best-effort eviction of the shared cover HTTP disk cache using [context]'s cache root.
     * When the shared OkHttp Cache is active, evicts entries via OkHttp while preserving the live
     * directory and journal; on cold start before initialization, removes any stale cache directory.
     */
    fun evictCoverCache(context: Context) {
        evictCoverCacheForDir(context.applicationContext.cacheDir)
    }

    /** Pure-JVM-testable overload for evicting active or cold-start cover disk cache under [cacheRoot]. */
    @Suppress("TooGenericExceptionCaught")
    internal fun evictCoverCacheForDir(cacheRoot: File) {
        val targetDir = File(cacheRoot, COVER_CACHE_DIR_NAME)
        val canonicalPath = try {
            targetDir.canonicalPath
        } catch (err: Exception) {
            logger.debug("evictCoverCacheForDir", "Failed to canonicalize cover cache directory; falling back to absolute path", err)
            targetDir.absolutePath
        }
        synchronized(coverCacheLock) {
            val current = sharedCoverCache
            if (current != null && sharedCoverCacheDirPath == canonicalPath) {
                try {
                    current.evictAll()
                } catch (err: Exception) {
                    logger.debug("evictCoverCacheForDir", "Failed to evict active cover HTTP cache", err)
                }
            } else {
                try {
                    if (targetDir.exists()) {
                        targetDir.deleteRecursively()
                    }
                } catch (err: Exception) {
                    logger.debug("evictCoverCacheForDir", "Failed to delete uninitialized cover cache directory", err)
                }
            }
        }
        evictIdleConnections()
    }
}
