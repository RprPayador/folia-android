package top.izuna.foliamajor.android.netease

import android.util.Log
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import top.izuna.foliamajor.android.FoliaHttpClients
import java.io.IOException
import java.net.SocketTimeoutException
import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.Callable
import java.util.concurrent.CancellationException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutionException
import java.util.concurrent.Future
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadFactory
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/**
 * Self-contained Android native bridge for scoped NetEase Cloud Music API endpoints:
 * - Authentication (QR code login, login status, user account, anonymous session, logout)
 * - Collected playlists (/user/playlist, /playlist/detail, /playlist/track/all, /likelist, /like)
 * - Collected albums (/album/sublist, /album, /album/detail/dynamic)
 * - Personalized recommended playlists (/recommend/resource, /recommend/songs, /homepage/block/page)
 * - Track playback & lyrics (/song/detail, /song/url/v1, /lyric/new, /song/chorus)
 *
 * Strictly avoids logging cookies, tokens, or raw credentials.
 */
class NeteaseBridge(
    private val httpClient: OkHttpClient = defaultClient(),
    private val bridgeCache: NeteaseBridgeCache = NeteaseBridgeCache(),
    private val songUrlDeadlineMs: Long = DEFAULT_SONG_URL_DEADLINE_MS,
    private val playlistChunkDeadlineMs: Long = DEFAULT_PLAYLIST_CHUNK_DEADLINE_MS,
    private val keyRefreshWaitTimeoutMs: Long = DEFAULT_KEY_REFRESH_WAIT_TIMEOUT_MS,
    private val xeapiCooldownMs: Long = DEFAULT_XEAPI_COOLDOWN_MS,
    private val songUrlHedgeDelayMs: Long = DEFAULT_SONG_URL_HEDGE_DELAY_MS,
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    private val monotonicNanos: () -> Long = { System.nanoTime() },
    private val requestTag: Any? = null,
) {
    companion object {
        private const val TAG = "NeteaseBridge"
        private const val DOMAIN = "https://music.163.com"
        private const val API_DOMAIN = "https://interface.music.163.com"
        private const val EAPI_DOMAIN = "https://interfacepc.music.163.com"
        private const val XEAPI_DOMAIN = "https://interface3.music.163.com"

        private const val SONG_DETAIL_CHUNK_SIZE = 400
        private const val MAX_CHUNK_WORKERS = 3
        private const val MAX_PROBE_WORKERS = 4
        internal const val DEFAULT_SONG_URL_DEADLINE_MS = 15_000L
        internal const val DEFAULT_SONG_URL_PROBE_TIMEOUT_MS = 8_000L
        internal const val DEFAULT_SONG_URL_HEDGE_DELAY_MS = 450L
        internal const val DEFAULT_XEAPI_COOLDOWN_MS = 60_000L
        internal const val DEFAULT_PLAYLIST_CHUNK_DEADLINE_MS = 20_000L
        internal const val DEFAULT_KEY_REFRESH_WAIT_TIMEOUT_MS = 8_000L
        private const val PLAYLIST_TRACK_IDS_TTL_MS = 60_000L
        private const val LIST_CACHE_TTL_MS = 20_000L
        private const val ALBUM_CACHE_TTL_MS = 30_000L

        private val AUTH_REFUSAL_CODES = setOf(301, 401, 403)
        private val NO_ANON_FALLBACK_ROUTES = setOf(
            "/login/status",
            "/user/account",
            "/logout",
            "/login/qr/key",
            "/login/qr/create",
            "/login/qr/check",
            "/register/anonimous",
            "/like",
            "/likelist",
        )

        private const val UA_WEAPI =
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0"
        private const val UA_EAPI = "NeteaseMusic 9.0.90/5038 (iPhone; iOS 16.2; zh_CN)"
        private const val UA_ANDROID =
            "NeteaseMusic/9.5.61.260802021928(9005061);Dalvik/2.1.0 (Linux; U; Android 12; HBN-AL00 Build/cd737a2.0)"

        private fun generateWnmcid(): String {
            val chars = "abcdefghijklmnopqrstuvwxyz"
            val sb = StringBuilder(6)
            val rnd = java.security.SecureRandom()
            repeat(6) { sb.append(chars[rnd.nextInt(chars.length)]) }
            return "${sb}.${System.currentTimeMillis()}.01.0"
        }

        private fun generateRandomHex(byteCount: Int): String {
            val bytes = ByteArray(byteCount)
            java.security.SecureRandom().nextBytes(bytes)
            return NeteaseCrypto.bytesToHexUpper(bytes).lowercase()
        }

        private val FORM_MEDIA_TYPE = "application/x-www-form-urlencoded; charset=utf-8".toMediaType()

        internal fun defaultClient(): OkHttpClient = FoliaHttpClients.neteaseClient()

        fun encodeTypeForLevel(level: String): String = when (level.lowercase()) {
            "standard", "higher", "exhigh", "vivid" -> "mp3"
            else -> "flac"
        }

        fun fallbackLevelsFor(requestedLevel: String): List<String> {
            val normalized = requestedLevel.ifBlank { "exhigh" }.lowercase()
            val ladder = when (normalized) {
                "jymaster", "sky", "jyeffect" -> listOf(normalized, "hires", "lossless", "exhigh", "standard")
                "hires" -> listOf("hires", "lossless", "exhigh", "standard")
                "lossless" -> listOf("lossless", "exhigh", "standard")
                "exhigh" -> listOf("exhigh", "higher", "standard")
                "higher" -> listOf("higher", "standard")
                "standard" -> listOf("standard")
                else -> listOf(normalized, "exhigh", "standard")
            }
            return ladder.distinct()
        }

        fun normalizeHttpsAudioUrl(bodyJson: String, forceHttps: Boolean): String {
            if (!forceHttps) return bodyJson
            return try {
                val json = JSONObject(bodyJson)
                val data = json.optJSONArray("data") ?: return bodyJson
                var changed = false
                for (i in 0 until data.length()) {
                    val item = data.optJSONObject(i) ?: continue
                    val rawUrl = item.optString("url", "")
                    if (rawUrl.startsWith("http://")) {
                        item.put("url", "https://" + rawUrl.removePrefix("http://"))
                        changed = true
                    }
                }
                if (changed) json.toString() else bodyJson
            } catch (_: Exception) {
                bodyJson
            }
        }

        fun parseQueryParams(rawQuery: String?): Map<String, String> {
            if (rawQuery.isNullOrBlank()) return emptyMap()
            val out = LinkedHashMap<String, String>()
            for (pair in rawQuery.split('&')) {
                if (pair.isEmpty()) continue
                val eq = pair.indexOf('=')
                if (eq < 0) {
                    out[decodeComponent(pair)] = ""
                } else {
                    val key = decodeComponent(pair.substring(0, eq))
                    val value = decodeComponent(pair.substring(eq + 1))
                    out[key] = value
                }
            }
            return out
        }

        fun parseCookieString(rawCookie: String?): MutableMap<String, String> {
            val map = LinkedHashMap<String, String>()
            if (rawCookie.isNullOrBlank()) return map
            val normalized = rawCookie.replace(";;", ";")
            for (segment in normalized.split(';')) {
                val trimmed = segment.trim()
                if (trimmed.isEmpty()) continue
                val eq = trimmed.indexOf('=')
                if (eq <= 0) continue
                val key = trimmed.substring(0, eq).trim()
                val lower = key.lowercase()
                if (lower == "path" || lower == "domain" || lower == "expires" || lower == "max-age" || lower == "samesite" || lower == "httponly" || lower == "secure") {
                    continue
                }
                val value = trimmed.substring(eq + 1).trim()
                if (value.isNotEmpty()) {
                    map[key] = value
                }
            }
            return map
        }

        private fun decodeComponent(value: String): String =
            try {
                URLDecoder.decode(value, "UTF-8")
            } catch (_: Exception) {
                value
            }

        private fun rethrowIfVirtualMachineError(cause: Throwable?) {
            if (cause is VirtualMachineError) throw cause
        }
    }

    data class BridgeResponse(
        val statusCode: Int,
        val bodyJson: String,
    )

    private data class UpstreamResult(
        val statusCode: Int,
        val bodyText: String,
        val setCookies: List<String>,
    )

    @Volatile
    private var deviceId: String = NeteaseCrypto.generateDeviceId()

    private val sessionWnmcid: String = generateWnmcid()
    private val sessionNuid: String = generateRandomHex(32)
    private val sessionNmtid: String = "00O" + generateRandomHex(19)

    @Volatile
    private var cachedXeapiKey: NeteaseCrypto.XeapiPublicKeyState? = null

    @Volatile
    private var cachedAnonToken: String = ""

    private class InFlightKeyRefresh {
        val latch = CountDownLatch(1)

        @Volatile
        var keyState: NeteaseCrypto.XeapiPublicKeyState? = null

        @Volatile
        var error: Throwable? = null
    }

    private val keyLock = Any()
    private var inFlightKeyRefresh: InFlightKeyRefresh? = null

    private val xeapiHealthLock = Any()
    private var xeapiCooldownUntilMs: Long = 0L
    private var xeapiHealthAccountFp: String? = null
    private var xeapiHalfOpenProbeInFlight: Boolean = false

    private class CancellableCallHolder {
        private val cancelled = AtomicBoolean(false)
        private val activeCall = AtomicReference<Call?>(null)

        fun isCancelled(): Boolean = cancelled.get()

        fun execute(call: Call): Response {
            if (cancelled.get()) {
                call.cancel()
                throw IOException("Canceled")
            }
            activeCall.set(call)
            if (cancelled.get()) {
                activeCall.compareAndSet(call, null)
                call.cancel()
                throw IOException("Canceled")
            }
            return try {
                call.execute()
            } finally {
                activeCall.compareAndSet(call, null)
            }
        }

        fun cancel() {
            cancelled.set(true)
            activeCall.getAndSet(null)?.cancel()
        }
    }

    private sealed class SongUrlProbeOutcome {
        data class Xeapi(val result: UpstreamResult?, val error: Throwable?) : SongUrlProbeOutcome()
        data class Eapi(val result: UpstreamResult?, val error: Throwable?) : SongUrlProbeOutcome()
    }

    private val chunkWorkerSeq = AtomicInteger(0)
    private val chunkExecutor: ThreadPoolExecutor = ThreadPoolExecutor(
        MAX_CHUNK_WORKERS,
        MAX_CHUNK_WORKERS,
        30L,
        TimeUnit.SECONDS,
        LinkedBlockingQueue(),
        ThreadFactory { runnable ->
            Thread(runnable, "folia-netease-chunk-${chunkWorkerSeq.incrementAndGet()}").apply {
                isDaemon = true
            }
        },
    ).apply {
        allowCoreThreadTimeOut(true)
    }

    private val probeWorkerSeq = AtomicInteger(0)
    private val probeExecutor: ThreadPoolExecutor = ThreadPoolExecutor(
        MAX_PROBE_WORKERS,
        MAX_PROBE_WORKERS,
        30L,
        TimeUnit.SECONDS,
        LinkedBlockingQueue(),
        ThreadFactory { runnable ->
            Thread(runnable, "folia-netease-probe-${probeWorkerSeq.incrementAndGet()}").apply {
                isDaemon = true
            }
        },
    ).apply {
        allowCoreThreadTimeOut(true)
    }

    /** Shuts down bounded worker pools and cancels scoped in-flight HTTP calls when the hosting activity/bridge is destroyed. */
    fun close() {
        requestTag?.let { FoliaHttpClients.cancelByTag(it, httpClient.dispatcher) }
        chunkExecutor.shutdownNow()
        probeExecutor.shutdownNow()
    }

    private fun resetXeapiHealth() {
        synchronized(xeapiHealthLock) {
            xeapiCooldownUntilMs = 0L
            xeapiHealthAccountFp = null
            xeapiHalfOpenProbeInFlight = false
        }
    }

    private fun shouldSkipXeapi(accountFp: String): Boolean = synchronized(xeapiHealthLock) {
        if (xeapiHealthAccountFp != null && xeapiHealthAccountFp != accountFp) {
            xeapiCooldownUntilMs = 0L
            xeapiHalfOpenProbeInFlight = false
        }
        xeapiHealthAccountFp = accountFp
        val now = clockMs()
        if (xeapiCooldownUntilMs <= 0L) {
            return@synchronized false
        }
        if (now < xeapiCooldownUntilMs) {
            return@synchronized true
        }
        // Cooldown expired: allow a single half-open probe to test recovery.
        if (xeapiHalfOpenProbeInFlight) {
            return@synchronized true
        }
        xeapiHalfOpenProbeInFlight = true
        false
    }

    private fun recordXeapiFailure(accountFp: String) {
        synchronized(xeapiHealthLock) {
            if (xeapiHealthAccountFp == null || xeapiHealthAccountFp == accountFp) {
                xeapiHealthAccountFp = accountFp
                xeapiCooldownUntilMs = clockMs() + xeapiCooldownMs.coerceAtLeast(0L)
                xeapiHalfOpenProbeInFlight = false
            }
        }
    }

    private fun recordXeapiSuccess(accountFp: String) {
        synchronized(xeapiHealthLock) {
            if (xeapiHealthAccountFp == null || xeapiHealthAccountFp == accountFp) {
                xeapiHealthAccountFp = accountFp
                xeapiCooldownUntilMs = 0L
                xeapiHalfOpenProbeInFlight = false
            }
        }
    }

    private fun finishXeapiHalfOpenIfNeeded(accountFp: String) {
        synchronized(xeapiHealthLock) {
            if (xeapiHealthAccountFp == accountFp) {
                xeapiHalfOpenProbeInFlight = false
            }
        }
    }

    private fun remainingDeadlineMs(deadlineNanos: Long): Long =
        TimeUnit.NANOSECONDS.toMillis(deadlineNanos - monotonicNanos())

    private fun computeEffectiveTimeoutMs(timeoutMs: Long?, deadlineNanos: Long?): Long? {
        if (deadlineNanos == null) return timeoutMs
        val remainingMs = remainingDeadlineMs(deadlineNanos)
        if (remainingMs <= 0L) {
            throw SocketTimeoutException("Song URL resolution deadline exceeded")
        }
        return if (timeoutMs != null) minOf(timeoutMs, remainingMs) else remainingMs
    }

    private fun clientWithTimeout(timeoutMs: Long?): OkHttpClient {
        if (timeoutMs == null) return httpClient
        val clamped = timeoutMs.coerceAtLeast(1L)
        val connectMs = httpClient.connectTimeoutMillis.toLong().let { if (it > 0L) minOf(it, clamped) else clamped }
        val readMs = httpClient.readTimeoutMillis.toLong().let { if (it > 0L) minOf(it, clamped) else clamped }
        return httpClient.newBuilder()
            .connectTimeout(connectMs, TimeUnit.MILLISECONDS)
            .readTimeout(readMs, TimeUnit.MILLISECONDS)
            .callTimeout(clamped, TimeUnit.MILLISECONDS)
            .build()
    }

    fun handleRequest(routePath: String, rawQuery: String?, extraCookieHeader: String? = null): BridgeResponse {
        var route = "/"
        return try {
            route = "/" + routePath.trim().trimStart('/')
            val query = parseQueryParams(rawQuery)
            val mergedCookies = LinkedHashMap<String, String>()
            if (!extraCookieHeader.isNullOrBlank()) {
                mergedCookies.putAll(parseCookieString(extraCookieHeader))
            }
            // WebView Cookie headers are untrusted for NetEase session identity: always strip MUSIC_U/MUSIC_A
            // so stale WebView session tokens cannot bleed into logged-out or anonymous requests.
            mergedCookies.remove("MUSIC_U")
            mergedCookies.remove("MUSIC_A")
            val queryCookie = query["cookie"]
            if (!queryCookie.isNullOrBlank()) {
                mergedCookies.putAll(parseCookieString(queryCookie))
            }

            dispatchRoute(route, query, mergedCookies)
        } catch (err: Throwable) {
            if (err is VirtualMachineError) throw err
            Log.w(TAG, "[NeteaseBridge] Unhandled error on route=$route", err)
            val errorJson = JSONObject().apply {
                put("code", 502)
                put("msg", err.javaClass.simpleName)
            }
            BridgeResponse(502, errorJson.toString())
        }
    }

    private fun dispatchRoute(
        route: String,
        query: Map<String, String>,
        cookies: MutableMap<String, String>,
    ): BridgeResponse {
        val allowAnonFallback = route !in NO_ANON_FALLBACK_ROUTES
        val accountFp = NeteaseBridgeCache.accountFingerprint(cookies)
        val bypassCache = query["refresh"] == "true"

        return when (route) {
            "/register/anonimous" -> handleRegisterAnonymous(cookies)
            "/login/qr/key" -> handleLoginQrKey(cookies)
            "/login/qr/create" -> handleLoginQrCreate(query)
            "/login/qr/check" -> handleLoginQrCheck(query, cookies)
            "/login/status" -> handleLoginStatus(cookies)
            "/user/account" -> handleWeapi("/api/nuser/account/get", JSONObject(), cookies, allowAnonFallback = false)
            "/logout" -> {
                invalidateAnonSession(cookies)
                resetXeapiHealth()
                bridgeCache.invalidateAccount(accountFp)
                handleEapi("/api/logout", JSONObject(), cookies, allowAnonFallback = false)
            }

            // Scoped: Collected Playlists
            "/user/playlist" -> {
                val uid = query["uid"] ?: "0"
                val limit = query["limit"]?.toIntOrNull() ?: 50
                val offset = query["offset"]?.toIntOrNull() ?: 0
                val cacheKey = "/user/playlist:$uid:$limit:$offset"
                if (!bypassCache) {
                    bridgeCache.getResponse(accountFp, cacheKey)?.let { return BridgeResponse(200, it) }
                }
                val data = JSONObject().apply {
                    put("uid", uid)
                    put("limit", limit)
                    put("offset", offset)
                    put("includeVideo", true)
                }
                val res = handleWeapi("/api/user/playlist", data, cookies, allowAnonFallback)
                cacheIfSuccess(accountFp, cacheKey, res, LIST_CACHE_TTL_MS)
                res
            }
            "/playlist/detail" -> {
                val playlistId = query["id"] ?: "0"
                val data = JSONObject().apply {
                    put("id", playlistId)
                    put("n", 100000)
                    put("s", query["s"]?.toIntOrNull() ?: 8)
                }
                val res = handleEapi("/api/v6/playlist/detail", data, cookies, allowAnonFallback)
                if (res.statusCode == 200) {
                    val parsed = safeJsonObject(res.bodyJson)
                    if (parsed.optInt("code", -1) == 200) {
                        val ids = extractTrackIds(parsed)
                        if (ids.isNotEmpty()) {
                            bridgeCache.putTrackIds(accountFp, playlistId, ids, PLAYLIST_TRACK_IDS_TTL_MS)
                        }
                    }
                }
                res
            }
            "/playlist/track/all" -> handlePlaylistTrackAll(query, cookies, accountFp, bypassCache)
            "/playlist/detail/dynamic" -> {
                val data = JSONObject().apply {
                    put("id", query["id"] ?: "0")
                    put("n", 100000)
                    put("s", query["s"]?.toIntOrNull() ?: 8)
                }
                handleEapi("/api/playlist/detail/dynamic", data, cookies, allowAnonFallback)
            }
            "/playlist/subscribe" -> {
                val playlistId = query["id"] ?: "0"
                val action = if (query["t"] == "1") "subscribe" else "unsubscribe"
                val data = JSONObject().apply { put("id", playlistId) }
                val res = handleWeapi("/api/playlist/$action", data, cookies, allowAnonFallback)
                bridgeCache.invalidateResponsePrefixes(accountFp, "/user/playlist:")
                bridgeCache.invalidatePlaylistTrackIds(accountFp, playlistId)
                res
            }
            "/playlist/tracks" -> {
                val pid = query["pid"] ?: "0"
                val op = if (query["op"] == "del") "del" else "add"
                val tracksParam = (query["tracks"] ?: "")
                    .split(',')
                    .map { it.trim() }
                    .filter { it.isNotEmpty() && it.all(Char::isDigit) }
                val data = JSONObject().apply {
                    put("op", op)
                    put("pid", pid)
                    put("trackIds", JSONArray(tracksParam).toString())
                    put("imme", "true")
                }
                val res = handleWeapi("/api/playlist/manipulate/tracks", data, cookies, allowAnonFallback)
                bridgeCache.invalidateResponsePrefixes(accountFp, "/user/playlist:")
                bridgeCache.invalidatePlaylistTrackIds(accountFp, pid)
                res
            }
            "/likelist" -> {
                if (cookies["MUSIC_U"].isNullOrBlank()) {
                    return BridgeResponse(200, """{"code":301,"msg":"需要登录"}""")
                }
                val data = JSONObject().apply { put("uid", query["uid"] ?: "0") }
                handleEapi("/api/song/like/get", data, cookies, allowAnonFallback = false)
            }
            "/like" -> {
                if (cookies["MUSIC_U"].isNullOrBlank()) {
                    return BridgeResponse(200, """{"code":301,"msg":"需要登录"}""")
                }
                val isLike = query["like"] != "false"
                val data = JSONObject().apply {
                    put("alg", "itembased")
                    put("trackId", query["id"] ?: "0")
                    put("like", isLike)
                    put("time", "3")
                }
                val res = handleWeapi("/api/radio/like", data, cookies, allowAnonFallback = false)
                if (res.statusCode == 200 && safeJsonObject(res.bodyJson).optInt("code", -1) == 200) {
                    bridgeCache.invalidateResponsePrefixes(accountFp, "/user/playlist:")
                    bridgeCache.invalidatePlaylistTrackIds(accountFp)
                }
                res
            }

            // Scoped: Collected Albums
            "/album/sublist" -> {
                val limit = query["limit"]?.toIntOrNull() ?: 25
                val offset = query["offset"]?.toIntOrNull() ?: 0
                val cacheKey = "/album/sublist:$limit:$offset"
                if (!bypassCache) {
                    bridgeCache.getResponse(accountFp, cacheKey)?.let { return BridgeResponse(200, it) }
                }
                val data = JSONObject().apply {
                    put("limit", limit)
                    put("offset", offset)
                    put("total", true)
                }
                val res = handleWeapi("/api/album/sublist", data, cookies, allowAnonFallback)
                cacheIfSuccess(accountFp, cacheKey, res, LIST_CACHE_TTL_MS)
                res
            }
            "/album" -> {
                val albumId = query["id"]?.filter { it.isDigit() } ?: "0"
                val cacheKey = "/album:$albumId"
                if (!bypassCache) {
                    bridgeCache.getResponse(accountFp, cacheKey)?.let { return BridgeResponse(200, it) }
                }
                val res = handleWeapi("/api/v1/album/$albumId", JSONObject(), cookies, allowAnonFallback)
                cacheIfSuccess(accountFp, cacheKey, res, ALBUM_CACHE_TTL_MS)
                res
            }
            "/album/detail/dynamic" -> {
                val data = JSONObject().apply { put("id", query["id"] ?: "0") }
                handleWeapi("/api/album/detail/dynamic", data, cookies, allowAnonFallback)
            }
            "/album/sub" -> {
                val albumId = query["id"] ?: "0"
                val action = if (query["t"] == "1") "sub" else "unsub"
                val data = JSONObject().apply { put("id", albumId) }
                val res = handleWeapi("/api/album/$action", data, cookies, allowAnonFallback)
                bridgeCache.invalidateResponsePrefixes(accountFp, "/album/sublist:", "/album:$albumId")
                res
            }

            // Scoped: Personalized Account-Generated Recommendations (Daily Songs + Personal Radar)
            "/personalized" -> {
                val data = JSONObject().apply {
                    put("limit", query["limit"]?.toIntOrNull() ?: 35)
                    put("total", true)
                    put("n", 1000)
                }
                handleWeapi("/api/personalized/playlist", data, cookies, allowAnonFallback)
            }
            "/recommend/resource" -> handleWeapi("/api/v1/discovery/recommend/resource", JSONObject(), cookies, allowAnonFallback)
            "/recommend/songs" -> {
                val data = JSONObject().apply {
                    query["afresh"]?.takeIf { it.isNotEmpty() }?.let { put("afresh", it) }
                }
                handleWeapi("/api/v3/discovery/recommend/songs", data, cookies, allowAnonFallback)
            }
            "/homepage/block/page" -> {
                val data = JSONObject().apply {
                    put("refresh", query["refresh"] == "true")
                    query["cursor"]?.takeIf { it.isNotEmpty() }?.let { put("cursor", it) }
                }
                handleWeapi("/api/homepage/block/page", data, cookies, allowAnonFallback)
            }

            // Search (songs type=1, albums type=10, artists type=100, playlists type=1000)
            "/cloudsearch" -> handleCloudSearch(query, cookies, allowAnonFallback)
            "/search" -> handleLegacySearch(query, cookies, allowAnonFallback)

            // Artist catalog (opened from search results & track metadata)
            "/artists" -> {
                val artistId = query["id"]?.filter { it.isDigit() } ?: "0"
                handleWeapi("/api/v1/artist/$artistId", JSONObject(), cookies, allowAnonFallback)
            }
            "/artist/album" -> {
                val artistId = query["id"]?.filter { it.isDigit() } ?: "0"
                val data = JSONObject().apply {
                    put("limit", (query["limit"]?.toIntOrNull() ?: 30).coerceIn(1, 200))
                    put("offset", (query["offset"]?.toIntOrNull() ?: 0).coerceAtLeast(0))
                    put("total", true)
                }
                handleWeapi("/api/artist/albums/$artistId", data, cookies, allowAnonFallback)
            }
            "/artist/songs" -> {
                val artistId = query["id"]?.filter { it.isDigit() } ?: "0"
                val data = JSONObject().apply {
                    put("id", artistId)
                    put("private_cloud", "true")
                    put("work_type", 1)
                    put("order", query["order"]?.ifBlank { "hot" } ?: "hot")
                    put("limit", (query["limit"]?.toIntOrNull() ?: 100).coerceIn(1, 200))
                    put("offset", (query["offset"]?.toIntOrNull() ?: 0).coerceAtLeast(0))
                }
                handleEapi("/api/v1/artist/songs", data, cookies, allowAnonFallback)
            }

            // Playback & Lyrics
            "/song/detail" -> {
                val ids = (query["ids"] ?: "")
                    .split(',')
                    .map { it.trim() }
                    .filter { it.isNotEmpty() && it.all(Char::isDigit) }
                if (ids.isEmpty()) {
                    BridgeResponse(200, """{"code":200,"songs":[],"privileges":[]}""")
                } else {
                    val cJson = "[" + ids.joinToString(",") { """{"id":$it}""" } + "]"
                    val data = JSONObject().apply { put("c", cJson) }
                    handleWeapi("/api/v3/song/detail", data, cookies, allowAnonFallback)
                }
            }
            "/song/url/v1" -> handleSongUrlV1(query, cookies)
            "/lyric/new" -> {
                val data = JSONObject().apply {
                    put("id", query["id"] ?: "0")
                    put("cp", false)
                    put("tv", 0)
                    put("lv", 0)
                    put("rv", 0)
                    put("kv", 0)
                    put("yv", 0)
                    put("ytv", 0)
                    put("yrv", 0)
                }
                handleEapi("/api/song/lyric/v1", data, cookies, allowAnonFallback)
            }
            "/song/chorus" -> {
                val id = query["id"] ?: "0"
                val data = JSONObject().apply { put("ids", "[\"$id\"]") }
                handleEapi("/api/song/chorus", data, cookies, allowAnonFallback)
            }

            // Out-of-scope optional auxiliary probes return clean empty payloads so shared controllers stay healthy
            "/user/cloud" -> BridgeResponse(200, """{"code":200,"count":0,"data":[],"hasMore":false}""")
            "/user/record" -> BridgeResponse(200, """{"code":200,"weekData":[],"allData":[]}""")
            "/personal_fm", "/personal/fm/mode" -> BridgeResponse(200, """{"code":200,"data":[]}""")
            "/scrobble/v1" -> BridgeResponse(200, """{"code":200}""")

            else -> BridgeResponse(404, """{"code":404,"msg":"Not Found","data":null}""")
        }
    }

    private fun cacheIfSuccess(accountFp: String, key: String, res: BridgeResponse, ttlMs: Long) {
        if (res.statusCode != 200) return
        val parsed = safeJsonObject(res.bodyJson)
        if (parsed.optInt("code", -1) == 200) {
            bridgeCache.putResponse(accountFp, key, res.bodyJson, ttlMs)
        }
    }

    private fun extractTrackIds(detailJson: JSONObject): List<Long> {
        val playlist = detailJson.optJSONObject("playlist")
        val trackIds = playlist?.optJSONArray("trackIds") ?: return emptyList()
        val out = ArrayList<Long>(trackIds.length())
        for (i in 0 until trackIds.length()) {
            val entry = trackIds.optJSONObject(i) ?: continue
            val id = entry.optLong("id", 0L)
            if (id > 0L) out.add(id)
        }
        return out
    }

    private fun handleRegisterAnonymous(cookies: MutableMap<String, String>): BridgeResponse {
        val devId = deviceId
        val encodedUsername = NeteaseCrypto.encodeAnonymousUsername(devId)
        val res = postXeapi("/api/register/anonimous", mapOf("username" to encodedUsername), cookies, allowAnonFallback = false)
        val json = safeJsonObject(res.bodyText)
        val joinedCookie = formatSetCookies(res.setCookies)
        if (json.optInt("code") == 200 && joinedCookie.isNotEmpty()) {
            val parsed = parseCookieString(joinedCookie)
            parsed["MUSIC_A"]?.let { cachedAnonToken = it }
            json.put("cookie", joinedCookie)
        }
        return BridgeResponse(200, json.toString())
    }

    private fun handleLoginQrKey(cookies: MutableMap<String, String>): BridgeResponse {
        val data = JSONObject().apply { put("type", 3) }
        val upstream = postEapi("/api/login/qrcode/unikey", data, cookies, allowAnonFallback = false)
        val inner = safeJsonObject(upstream.bodyText)
        val wrapped = JSONObject().apply {
            put("code", 200)
            put("data", inner)
        }
        return BridgeResponse(200, wrapped.toString())
    }

    private fun handleLoginQrCreate(query: Map<String, String>): BridgeResponse {
        val key = query["key"]?.trim().orEmpty()
        if (key.isEmpty()) {
            return BridgeResponse(400, """{"code":400,"msg":"Missing key"}""")
        }
        val qrUrl = "https://music.163.com/login?codekey=$key"
        val wantsImg = query["qrimg"] != "false" && query["qrimg"] != "0"
        val qrImg = if (wantsImg) NeteaseQrGenerator.toPngDataUrl(qrUrl, 280) else ""
        val wrapped = JSONObject().apply {
            put("code", 200)
            put("data", JSONObject().apply {
                put("qrurl", qrUrl)
                put("qrimg", qrImg)
            })
        }
        return BridgeResponse(200, wrapped.toString())
    }

    private fun handleLoginQrCheck(query: Map<String, String>, cookies: MutableMap<String, String>): BridgeResponse {
        val key = query["key"]?.trim().orEmpty()
        val data = JSONObject().apply {
            put("key", key)
            put("type", 3)
        }
        val upstream = postEapi("/api/login/qrcode/client/login", data, cookies, allowAnonFallback = false)
        val json = safeJsonObject(upstream.bodyText)
        val joinedCookie = formatSetCookies(upstream.setCookies)
        json.put("cookie", joinedCookie)
        return BridgeResponse(200, json.toString())
    }

    private fun handleLoginStatus(cookies: MutableMap<String, String>): BridgeResponse {
        val upstream = postWeapi("/api/w/nuser/account/get", JSONObject(), cookies, allowAnonFallback = false)
        val inner = safeJsonObject(upstream.bodyText)
        return if (inner.optInt("code") == 200) {
            val wrapped = JSONObject().apply {
                put("code", 200)
                put("data", inner)
            }
            BridgeResponse(200, wrapped.toString())
        } else {
            BridgeResponse(upstream.statusCode, inner.toString())
        }
    }

    private fun handlePlaylistTrackAll(
        query: Map<String, String>,
        cookies: MutableMap<String, String>,
        accountFp: String,
        bypassCache: Boolean,
    ): BridgeResponse {
        val playlistId = query["id"] ?: "0"
        val limit = (query["limit"]?.toIntOrNull() ?: 1000).coerceIn(1, 1000)
        val offset = (query["offset"]?.toIntOrNull() ?: 0).coerceAtLeast(0)

        var trackIds = if (!bypassCache) bridgeCache.getTrackIds(accountFp, playlistId) else null
        if (trackIds == null) {
            val detailData = JSONObject().apply {
                put("id", playlistId)
                put("n", 100000)
                put("s", query["s"]?.toIntOrNull() ?: 8)
            }
            val detailRes = postEapi("/api/v6/playlist/detail", detailData, cookies, allowAnonFallback = true)
            val detailJson = safeJsonObject(detailRes.bodyText)
            if (detailJson.optInt("code", -1) != 200) {
                invalidateAnonSessionIfRefused(cookies, detailRes.statusCode, detailRes.bodyText, parsedBody = detailJson, allowAnonFallback = true)
                return BridgeResponse(detailRes.statusCode, detailJson.toString())
            }
            trackIds = extractTrackIds(detailJson)
            bridgeCache.putTrackIds(accountFp, playlistId, trackIds, PLAYLIST_TRACK_IDS_TTL_MS)
        }

        val total = trackIds.size
        val end = minOf(offset + limit, total)
        if (offset >= end) {
            val emptyPayload = JSONObject().apply {
                put("code", 200)
                put("songs", JSONArray())
                put("privileges", JSONArray())
                put("total", total)
                put("hasMore", false)
                put("nextOffset", offset)
            }
            return BridgeResponse(200, emptyPayload.toString())
        }

        val pageIds = trackIds.subList(offset, end)
        val chunks = pageIds.chunked(SONG_DETAIL_CHUNK_SIZE)
        val mergedSongs = JSONArray()
        val mergedPrivileges = JSONArray()

        if (chunks.size == 1) {
            val cJson = "[" + chunks[0].joinToString(",") { """{"id":$it}""" } + "]"
            val songDetailData = JSONObject().apply { put("c", cJson) }
            val chunkRes = postEapi(
                "/api/v3/song/detail",
                songDetailData,
                cookies,
                allowAnonFallback = true,
                timeoutMs = playlistChunkDeadlineMs,
            )
            val chunkJson = safeJsonObject(chunkRes.bodyText)
            if (chunkRes.statusCode != 200 || chunkJson.optInt("code", -1) != 200) {
                invalidateAnonSessionIfRefused(cookies, chunkRes.statusCode, chunkRes.bodyText, parsedBody = chunkJson, allowAnonFallback = true)
                return BridgeResponse(chunkRes.statusCode, chunkJson.toString())
            }
            appendJsonArray(mergedSongs, chunkJson.optJSONArray("songs"))
            appendJsonArray(mergedPrivileges, chunkJson.optJSONArray("privileges"))
        } else {
            val deadlineNanos = monotonicNanos() + TimeUnit.MILLISECONDS.toNanos(playlistChunkDeadlineMs)
            val firstError = AtomicReference<BridgeResponse?>(null)
            val futures = ArrayList<Future<JSONObject?>?>(chunks.size)
            val cookiesSnapshot = LinkedHashMap(cookies)

            for (chunk in chunks) {
                val cJson = "[" + chunk.joinToString(",") { """{"id":$it}""" } + "]"
                val future = chunkExecutor.submit(Callable<JSONObject?> {
                    if (firstError.get() != null || Thread.currentThread().isInterrupted) {
                        return@Callable null
                    }
                    val remainingMs = remainingDeadlineMs(deadlineNanos)
                    if (remainingMs <= 0L) {
                        firstError.compareAndSet(null, BridgeResponse(504, """{"code":504,"msg":"Playlist detail chunk timed out"}"""))
                        return@Callable null
                    }
                    val songDetailData = JSONObject().apply { put("c", cJson) }
                    val chunkRes = postEapi(
                        "/api/v3/song/detail",
                        songDetailData,
                        LinkedHashMap(cookiesSnapshot),
                        allowAnonFallback = true,
                        timeoutMs = remainingMs,
                    )
                    val chunkJson = safeJsonObject(chunkRes.bodyText)
                    if (chunkRes.statusCode != 200 || chunkJson.optInt("code", -1) != 200) {
                        invalidateAnonSessionIfRefused(
                            cookies = cookiesSnapshot,
                            upstreamStatusCode = chunkRes.statusCode,
                            bodyText = chunkRes.bodyText,
                            parsedBody = chunkJson,
                            allowAnonFallback = true,
                        )
                        firstError.compareAndSet(null, BridgeResponse(chunkRes.statusCode, chunkJson.toString()))
                        return@Callable null
                    }
                    chunkJson
                })
                futures.add(future)
            }

            fun cancelRemainingFutures() {
                for (i in futures.indices) {
                    futures[i]?.cancel(true)
                    futures[i] = null
                }
            }

            for (i in futures.indices) {
                firstError.get()?.let { errRes ->
                    cancelRemainingFutures()
                    return errRes
                }
                val remainingMs = remainingDeadlineMs(deadlineNanos)
                if (remainingMs <= 0L) {
                    cancelRemainingFutures()
                    return BridgeResponse(504, """{"code":504,"msg":"Playlist detail chunk timed out"}""")
                }
                val future = futures[i] ?: continue
                val chunkJson = try {
                    future.get(remainingMs, TimeUnit.MILLISECONDS)
                } catch (_: TimeoutException) {
                    cancelRemainingFutures()
                    return BridgeResponse(504, """{"code":504,"msg":"Playlist detail chunk timed out"}""")
                } catch (_: CancellationException) {
                    cancelRemainingFutures()
                    return firstError.get() ?: BridgeResponse(502, """{"code":502,"msg":"Playlist detail chunk cancelled"}""")
                } catch (err: ExecutionException) {
                    cancelRemainingFutures()
                    rethrowIfVirtualMachineError(err.cause)
                    Log.w(TAG, "[NeteaseBridge] Playlist detail chunk execution failed", err)
                    return firstError.get() ?: BridgeResponse(
                        502,
                        JSONObject().apply {
                            put("code", 502)
                            put("msg", (err.cause ?: err).javaClass.simpleName)
                        }.toString(),
                    )
                } catch (_: InterruptedException) {
                    Thread.currentThread().interrupt()
                    cancelRemainingFutures()
                    return BridgeResponse(502, """{"code":502,"msg":"Playlist detail chunk interrupted"}""")
                } finally {
                    // Release reference to the completed Future and its JSONObject payload immediately.
                    futures[i] = null
                }
                if (chunkJson == null) {
                    cancelRemainingFutures()
                    return firstError.get() ?: BridgeResponse(502, """{"code":502,"msg":"Playlist detail chunk failed"}""")
                }
                // Merge in exact chunk order immediately so each chunk's JSONObject tree becomes GC-eligible right away.
                appendJsonArray(mergedSongs, chunkJson.optJSONArray("songs"))
                appendJsonArray(mergedPrivileges, chunkJson.optJSONArray("privileges"))
            }
        }

        val combined = JSONObject().apply {
            put("code", 200)
            put("songs", mergedSongs)
            put("privileges", mergedPrivileges)
            put("total", total)
            put("hasMore", end < total)
            put("nextOffset", end)
        }
        return BridgeResponse(200, combined.toString())
    }

    private fun appendJsonArray(target: JSONArray, source: JSONArray?) {
        if (source == null) return
        for (i in 0 until source.length()) {
            target.put(source.get(i))
        }
    }

    private fun handleCloudSearch(
        query: Map<String, String>,
        cookies: MutableMap<String, String>,
        allowAnonFallback: Boolean,
    ): BridgeResponse {
        val keywords = query["keywords"]?.trim().orEmpty()
        val type = query["type"]?.toIntOrNull() ?: 1
        val limit = (query["limit"]?.toIntOrNull() ?: 30).coerceIn(1, 100)
        val offset = (query["offset"]?.toIntOrNull() ?: 0).coerceAtLeast(0)
        if (keywords.isEmpty()) {
            return BridgeResponse(200, """{"code":200,"result":{"songs":[],"songCount":0,"albums":[],"albumCount":0,"playlists":[],"playlistCount":0}}""")
        }
        val data = JSONObject().apply {
            put("s", keywords)
            put("type", type)
            put("limit", limit)
            put("offset", offset)
            put("total", true)
        }
        val eapiRes = handleEapi("/api/cloudsearch/pc", data, cookies, allowAnonFallback)
        if (eapiRes.statusCode == 200 && safeJsonObject(eapiRes.bodyJson).optInt("code", -1) == 200) {
            return eapiRes
        }
        // Fallback to WEAPI cloudsearch when EAPI is unavailable or rate-limited.
        return handleWeapi("/api/cloudsearch/get/web", data, cookies, allowAnonFallback)
    }

    private fun handleLegacySearch(
        query: Map<String, String>,
        cookies: MutableMap<String, String>,
        allowAnonFallback: Boolean,
    ): BridgeResponse {
        val keywords = query["keywords"]?.trim().orEmpty()
        val type = query["type"]?.toIntOrNull() ?: 1
        val limit = (query["limit"]?.toIntOrNull() ?: 30).coerceIn(1, 100)
        val offset = (query["offset"]?.toIntOrNull() ?: 0).coerceAtLeast(0)
        if (keywords.isEmpty()) {
            return BridgeResponse(200, """{"code":200,"result":{"songs":[],"songCount":0,"albums":[],"albumCount":0,"playlists":[],"playlistCount":0}}""")
        }
        val data = JSONObject().apply {
            put("s", keywords)
            put("type", type)
            put("limit", limit)
            put("offset", offset)
        }
        return handleWeapi("/api/search/get", data, cookies, allowAnonFallback)
    }

    private fun handleSongUrlV1(query: Map<String, String>, cookies: MutableMap<String, String>): BridgeResponse {
        val id = query["id"]?.filter { it.isDigit() } ?: "0"
        val requestedLevel = query["level"]?.ifBlank { "exhigh" } ?: "exhigh"
        val forceHttps = query["https"] != "false"
        val signedIn = !cookies["MUSIC_U"].isNullOrBlank()
        val accountFp = NeteaseBridgeCache.accountFingerprint(cookies)
        val levels = fallbackLevelsFor(requestedLevel)
        val deadlineNanos = monotonicNanos() + TimeUnit.MILLISECONDS.toNanos(songUrlDeadlineMs)

        var firstResponse: BridgeResponse? = null
        var bestTrialResponse: BridgeResponse? = null
        var xeapiDisabledForCall = false

        for (level in levels) {
            val remainingBeforeTierMs = remainingDeadlineMs(deadlineNanos)
            if (remainingBeforeTierMs <= 0L) break

            val encodeType = encodeTypeForLevel(level)
            val params = LinkedHashMap<String, String>().apply {
                put("ids", "[$id]")
                put("level", level)
                put("encodeType", encodeType)
            }
            if (level == "sky") {
                params["immerseType"] = query["immerseType"]?.ifBlank { "c51" } ?: "c51"
            }
            val eapiData = JSONObject().apply {
                put("ids", "[$id]")
                put("level", level)
                put("encodeType", encodeType)
            }

            var xeapiConfirmedTrial = false
            var eapiConfirmedTrial = false
            val skipXeapi = xeapiDisabledForCall || shouldSkipXeapi(accountFp)

            fun handleXeapiOutcome(outcome: SongUrlProbeOutcome.Xeapi, callHolder: CancellableCallHolder?): BridgeResponse? {
                val err = outcome.error
                if (err != null) {
                    if (err is VirtualMachineError) throw err
                    if (callHolder?.isCancelled() != true) {
                        Log.w(TAG, "[NeteaseBridge] XEAPI /song/url/v1 failed for level=$level; skipping XEAPI for remaining levels", err)
                        recordXeapiFailure(accountFp)
                        xeapiDisabledForCall = true
                    } else {
                        finishXeapiHalfOpenIfNeeded(accountFp)
                    }
                    return null
                }
                val xeapiResult = outcome.result ?: return null
                val xeapiJson = safeJsonObject(xeapiResult.bodyText)
                val topCode = xeapiJson.optInt("code", 200)
                if (topCode in AUTH_REFUSAL_CODES || xeapiResult.statusCode in AUTH_REFUSAL_CODES) {
                    invalidateAnonSessionIfRefused(cookies, xeapiResult.statusCode, xeapiResult.bodyText, parsedBody = xeapiJson, allowAnonFallback = true)
                    finishXeapiHalfOpenIfNeeded(accountFp)
                    return BridgeResponse(xeapiResult.statusCode, xeapiResult.bodyText)
                }
                if (xeapiResult.bodyText.isBlank() || topCode == -460 || topCode == 400) {
                    recordXeapiFailure(accountFp)
                    xeapiDisabledForCall = true
                } else {
                    recordXeapiSuccess(accountFp)
                }
                val item = xeapiJson.optJSONArray("data")?.optJSONObject(0)
                val url = item?.optString("url", "") ?: ""
                val isTrial = item?.optJSONObject("freeTrialInfo") != null
                val candidate = BridgeResponse(xeapiResult.statusCode, normalizeHttpsAudioUrl(xeapiResult.bodyText, forceHttps))
                if (firstResponse == null) firstResponse = candidate

                if (topCode == 200 && url.startsWith("http")) {
                    if (!isTrial || !signedIn) {
                        return candidate
                    }
                    xeapiConfirmedTrial = true
                    if (bestTrialResponse == null) bestTrialResponse = candidate
                }
                return null
            }

            fun handleEapiOutcome(outcome: SongUrlProbeOutcome.Eapi, callHolder: CancellableCallHolder?): BridgeResponse? {
                val err = outcome.error
                if (err != null) {
                    if (err is VirtualMachineError) throw err
                    if (callHolder?.isCancelled() != true) {
                        Log.w(TAG, "[NeteaseBridge] EAPI /song/url/v1 failed for level=$level", err)
                    }
                    return null
                }
                val eapiResult = outcome.result ?: return null
                val eapiJson = safeJsonObject(eapiResult.bodyText)
                val topCode = eapiJson.optInt("code", 200)
                if (topCode in AUTH_REFUSAL_CODES || eapiResult.statusCode in AUTH_REFUSAL_CODES) {
                    invalidateAnonSessionIfRefused(cookies, eapiResult.statusCode, eapiResult.bodyText, parsedBody = eapiJson, allowAnonFallback = true)
                    return BridgeResponse(eapiResult.statusCode, eapiResult.bodyText)
                }
                val item = eapiJson.optJSONArray("data")?.optJSONObject(0)
                val url = item?.optString("url", "") ?: ""
                val isTrial = item?.optJSONObject("freeTrialInfo") != null
                val candidate = BridgeResponse(eapiResult.statusCode, normalizeHttpsAudioUrl(eapiResult.bodyText, forceHttps))
                if (firstResponse == null) firstResponse = candidate

                if (topCode == 200 && url.startsWith("http")) {
                    if (!isTrial) {
                        return candidate
                    }
                    eapiConfirmedTrial = true
                    if (bestTrialResponse == null) bestTrialResponse = candidate
                    // Both XEAPI and EAPI (or EAPI when XEAPI is disabled/cooling down) confirmed a definitive
                    // trial restriction; lower quality tiers will remain trial-restricted, so short-circuit immediately.
                    if (xeapiConfirmedTrial || xeapiDisabledForCall || skipXeapi) {
                        return bestTrialResponse
                    }
                }
                return null
            }

            fun runEapiDirect(): BridgeResponse? {
                val remainingBeforeEapiMs = remainingDeadlineMs(deadlineNanos)
                if (remainingBeforeEapiMs <= 0L) return null
                val eapiProbeTimeoutMs = minOf(DEFAULT_SONG_URL_PROBE_TIMEOUT_MS, remainingBeforeEapiMs)
                val outcome = try {
                    SongUrlProbeOutcome.Eapi(
                        result = postEapi(
                            "/api/song/enhance/player/url/v1",
                            eapiData,
                            cookies,
                            allowAnonFallback = true,
                            timeoutMs = eapiProbeTimeoutMs,
                            deadlineNanos = deadlineNanos,
                        ),
                        error = null,
                    )
                } catch (err: Throwable) {
                    if (err is VirtualMachineError) throw err
                    SongUrlProbeOutcome.Eapi(result = null, error = err)
                }
                return handleEapiOutcome(outcome, callHolder = null)
            }

            if (skipXeapi) {
                runEapiDirect()?.let { return it }
                continue
            }

            val xeapiCallHolder = CancellableCallHolder()
            val eapiCallHolder = CancellableCallHolder()
            val outcomes = ArrayBlockingQueue<SongUrlProbeOutcome>(2)
            var xeapiCompleted = false
            var eapiCompleted = false
            var xeapiFuture: Future<*>? = null
            var eapiFuture: Future<*>? = null

            val submittedXeapi = try {
                val probeTimeoutMs = minOf(DEFAULT_SONG_URL_PROBE_TIMEOUT_MS, remainingBeforeTierMs)
                xeapiFuture = probeExecutor.submit {
                    val outcome = try {
                        SongUrlProbeOutcome.Xeapi(
                            result = postXeapi(
                                "/api/song/enhance/player/url/v1",
                                params,
                                cookies,
                                allowAnonFallback = true,
                                timeoutMs = probeTimeoutMs,
                                deadlineNanos = deadlineNanos,
                                callHolder = xeapiCallHolder,
                            ),
                            error = null,
                        )
                    } catch (err: Throwable) {
                        if (err is VirtualMachineError) {
                            outcomes.offer(SongUrlProbeOutcome.Xeapi(null, err))
                            throw err
                        }
                        SongUrlProbeOutcome.Xeapi(result = null, error = err)
                    }
                    outcomes.offer(outcome)
                }
                true
            } catch (_: RejectedExecutionException) {
                false
            }

            if (!submittedXeapi) {
                // Fallback to direct sequential execution if probeExecutor has been shut down.
                val probeTimeoutMs = minOf(DEFAULT_SONG_URL_PROBE_TIMEOUT_MS, remainingBeforeTierMs)
                val xeapiOutcome = try {
                    SongUrlProbeOutcome.Xeapi(
                        result = postXeapi(
                            "/api/song/enhance/player/url/v1",
                            params,
                            cookies,
                            allowAnonFallback = true,
                            timeoutMs = probeTimeoutMs,
                            deadlineNanos = deadlineNanos,
                        ),
                        error = null,
                    )
                } catch (err: Throwable) {
                    if (err is VirtualMachineError) throw err
                    SongUrlProbeOutcome.Xeapi(result = null, error = err)
                }
                handleXeapiOutcome(xeapiOutcome, callHolder = null)?.let { return it }
                runEapiDirect()?.let { return it }
                continue
            }

            try {
                val hedgeWaitMs = minOf(songUrlHedgeDelayMs.coerceAtLeast(0L), remainingDeadlineMs(deadlineNanos).coerceAtLeast(0L))
                val earlyOutcome = if (hedgeWaitMs > 0L) {
                    try {
                        outcomes.poll(hedgeWaitMs, TimeUnit.MILLISECONDS)
                    } catch (_: InterruptedException) {
                        Thread.currentThread().interrupt()
                        break
                    }
                } else {
                    outcomes.poll()
                }

                if (earlyOutcome is SongUrlProbeOutcome.Xeapi) {
                    xeapiCompleted = true
                    handleXeapiOutcome(earlyOutcome, xeapiCallHolder)?.let { return it }
                    // XEAPI finished within the hedge window with a fallbackable result; run EAPI directly.
                    runEapiDirect()?.let { return it }
                    continue
                }

                val remainingAfterHedgeMs = remainingDeadlineMs(deadlineNanos)
                if (remainingAfterHedgeMs <= 0L) break

                // Staggered hedge: XEAPI has not returned a playable URL within hedge delay; launch EAPI concurrently.
                val eapiProbeTimeoutMs = minOf(DEFAULT_SONG_URL_PROBE_TIMEOUT_MS, remainingAfterHedgeMs)
                val submittedEapi = try {
                    eapiFuture = probeExecutor.submit {
                        val outcome = try {
                            SongUrlProbeOutcome.Eapi(
                                result = postEapi(
                                    "/api/song/enhance/player/url/v1",
                                    eapiData,
                                    cookies,
                                    allowAnonFallback = true,
                                    timeoutMs = eapiProbeTimeoutMs,
                                    deadlineNanos = deadlineNanos,
                                    callHolder = eapiCallHolder,
                                ),
                                error = null,
                            )
                        } catch (err: Throwable) {
                            if (err is VirtualMachineError) {
                                outcomes.offer(SongUrlProbeOutcome.Eapi(null, err))
                                throw err
                            }
                            SongUrlProbeOutcome.Eapi(result = null, error = err)
                        }
                        outcomes.offer(outcome)
                    }
                    true
                } catch (_: RejectedExecutionException) {
                    false
                }

                var pendingCount = if (submittedEapi) 2 else 1
                while (pendingCount > 0) {
                    val waitMs = remainingDeadlineMs(deadlineNanos)
                    if (waitMs <= 0L) break
                    val next = try {
                        outcomes.poll(waitMs, TimeUnit.MILLISECONDS)
                    } catch (_: InterruptedException) {
                        Thread.currentThread().interrupt()
                        break
                    } ?: break
                    pendingCount--

                    when (next) {
                        is SongUrlProbeOutcome.Xeapi -> {
                            xeapiCompleted = true
                            handleXeapiOutcome(next, xeapiCallHolder)?.let { return it }
                            if (eapiConfirmedTrial && (xeapiConfirmedTrial || xeapiDisabledForCall)) {
                                bestTrialResponse?.let { return it }
                            }
                        }
                        is SongUrlProbeOutcome.Eapi -> {
                            eapiCompleted = true
                            handleEapiOutcome(next, eapiCallHolder)?.let { return it }
                        }
                    }
                }
            } finally {
                if (!xeapiCompleted) {
                    xeapiCallHolder.cancel()
                    xeapiFuture?.cancel(true)
                    finishXeapiHalfOpenIfNeeded(accountFp)
                }
                if (eapiFuture != null && !eapiCompleted) {
                    eapiCallHolder.cancel()
                    eapiFuture?.cancel(true)
                }
            }
        }

        return bestTrialResponse
            ?: firstResponse
            ?: BridgeResponse(502, """{"code":502,"msg":"No audio URL resolved"}""")
    }

    private fun handleWeapi(
        uri: String,
        data: JSONObject,
        cookies: MutableMap<String, String>,
        allowAnonFallback: Boolean = true,
    ): BridgeResponse {
        val upstream = postWeapi(uri, data, cookies, allowAnonFallback)
        invalidateAnonSessionIfRefused(cookies, upstream.statusCode, upstream.bodyText, allowAnonFallback = allowAnonFallback)
        return BridgeResponse(upstream.statusCode, upstream.bodyText)
    }

    private fun handleEapi(
        uri: String,
        data: JSONObject,
        cookies: MutableMap<String, String>,
        allowAnonFallback: Boolean = true,
    ): BridgeResponse {
        val upstream = postEapi(uri, data, cookies, allowAnonFallback)
        invalidateAnonSessionIfRefused(cookies, upstream.statusCode, upstream.bodyText, allowAnonFallback = allowAnonFallback)
        return BridgeResponse(upstream.statusCode, upstream.bodyText)
    }

    private fun invalidateAnonSessionIfRefused(
        cookies: Map<String, String>,
        upstreamStatusCode: Int,
        bodyText: String,
        parsedBody: JSONObject? = null,
        allowAnonFallback: Boolean = true,
    ) {
        if (!cookies["MUSIC_U"].isNullOrBlank()) return
        if (!allowAnonFallback && cookies["MUSIC_A"].isNullOrBlank()) return
        val json = parsedBody ?: safeJsonObject(bodyText)
        val bodyCode = json.optInt("code", upstreamStatusCode)
        val nestedCode = json.optJSONObject("data")?.optInt("code", -1) ?: -1
        if (
            bodyCode !in AUTH_REFUSAL_CODES &&
            nestedCode !in AUTH_REFUSAL_CODES &&
            upstreamStatusCode !in AUTH_REFUSAL_CODES
        ) {
            return
        }
        invalidateAnonSession(cookies)
    }

    private fun invalidateAnonSession(cookies: Map<String, String>) {
        val previousAnonToken = cachedAnonToken
        cachedAnonToken = ""
        bridgeCache.invalidateAccount(NeteaseBridgeCache.accountFingerprint(cookies))
        bridgeCache.invalidateAccount("anon")
        if (previousAnonToken.isNotEmpty()) {
            bridgeCache.invalidateAccount(NeteaseBridgeCache.accountFingerprint(mapOf("MUSIC_A" to previousAnonToken)))
        }
    }

    private fun postWeapi(
        uri: String,
        data: JSONObject,
        rawCookies: MutableMap<String, String>,
        allowAnonFallback: Boolean = true,
    ): UpstreamResult {
        val cookies = enrichCookies(rawCookies, allowAnonFallback)
        val payload = JSONObject(data.toString()).apply {
            put("csrf_token", cookies["__csrf"] ?: "")
        }
        val encrypted = NeteaseCrypto.weapi(payload.toString())
        val url = "$DOMAIN/weapi/${uri.removePrefix("/api/")}"
        val req = Request.Builder()
            .url(url)
            .post(NeteaseCrypto.encodeForm(encrypted).toRequestBody(FORM_MEDIA_TYPE))
            .header("User-Agent", UA_WEAPI)
            .header("Referer", DOMAIN)
            .header("Cookie", serializeCookies(cookies))
            .apply { if (requestTag != null) tag(requestTag) }
            .build()
        return executePlainRequest(req)
    }

    private fun postEapi(
        uri: String,
        data: JSONObject,
        rawCookies: MutableMap<String, String>,
        allowAnonFallback: Boolean = true,
        timeoutMs: Long? = null,
        deadlineNanos: Long? = null,
        callHolder: CancellableCallHolder? = null,
    ): UpstreamResult {
        val effectiveTimeoutMs = computeEffectiveTimeoutMs(timeoutMs, deadlineNanos)
        val cookies = enrichCookies(rawCookies, allowAnonFallback)
        val headerObj = JSONObject().apply {
            put("osver", cookies["osver"] ?: "14")
            put("deviceId", cookies["deviceId"] ?: deviceId)
            put("os", cookies["os"] ?: "pc")
            put("appver", cookies["appver"] ?: "3.1.17.204416")
            put("versioncode", cookies["versioncode"] ?: "140")
            put("mobilename", "")
            put("buildver", (System.currentTimeMillis() / 1000L).toString())
            put("resolution", "1920x1080")
            put("__csrf", cookies["__csrf"] ?: "")
            put("channel", cookies["channel"] ?: "netease")
            put("requestId", "${System.currentTimeMillis()}_0420")
            cookies["MUSIC_U"]?.let { put("MUSIC_U", it) }
            cookies["MUSIC_A"]?.let { put("MUSIC_A", it) }
        }
        val payload = JSONObject(data.toString()).apply {
            put("e_r", false)
            put("header", headerObj)
        }
        val encrypted = NeteaseCrypto.eapi(uri, payload.toString())
        val url = "$EAPI_DOMAIN/eapi/${uri.removePrefix("/api/")}"
        val req = Request.Builder()
            .url(url)
            .post(NeteaseCrypto.encodeForm(encrypted).toRequestBody(FORM_MEDIA_TYPE))
            .header("User-Agent", UA_EAPI)
            .header("Cookie", serializeHeaderCookies(headerObj))
            .apply { if (requestTag != null) tag(requestTag) }
            .build()
        return executePlainRequest(req, effectiveTimeoutMs, callHolder)
    }

    private fun postXeapi(
        uri: String,
        params: Map<String, String>,
        rawCookies: MutableMap<String, String>,
        allowKeyRetry: Boolean = true,
        allowAnonFallback: Boolean = true,
        timeoutMs: Long? = null,
        deadlineNanos: Long? = null,
        callHolder: CancellableCallHolder? = null,
    ): UpstreamResult {
        val cookies = enrichCookies(rawCookies, allowAnonFallback)
        val baseKeyWaitMs = if (timeoutMs != null) minOf(keyRefreshWaitTimeoutMs, timeoutMs) else keyRefreshWaitTimeoutMs
        val initialKeyWaitMs = computeEffectiveTimeoutMs(baseKeyWaitMs, deadlineNanos) ?: baseKeyWaitMs
        val keyState = ensureXeapiPublicKey(
            forceRefresh = false,
            waitTimeoutMs = initialKeyWaitMs,
            deadlineNanos = deadlineNanos,
            callHolder = callHolder,
        )
        val xeapiOs = "android"
        val xeapiAppver = if (cookies["os"] == "android" && !cookies["appver"].isNullOrBlank()) cookies["appver"]!! else "9.1.65"
        val xeapiOsver = if (cookies["os"] == "android" && !cookies["osver"].isNullOrBlank()) cookies["osver"]!! else "16"
        val buildver = (System.currentTimeMillis() / 1000L).toString()
        val devId = cookies["deviceId"] ?: deviceId

        cookies["os"] = xeapiOs
        cookies["osver"] = xeapiOsver
        cookies["appver"] = xeapiAppver
        cookies["buildver"] = buildver
        cookies["deviceId"] = devId
        cookies["sDeviceId"] = devId

        val encrypted = NeteaseCrypto.xeapi(uri, params, keyState, xeapiOs)
        val url = "$XEAPI_DOMAIN/xeapi/${uri.removePrefix("/api/")}"
        val builder = Request.Builder()
            .url(url)
            .post(NeteaseCrypto.encodeForm(encrypted).toRequestBody(FORM_MEDIA_TYPE))
            .header("User-Agent", UA_ANDROID)
            .header("X-Client-Enc-State", "ENCRYPTED")
            .header("x-aeapi", "true")
            .header("x-deviceid", devId)
            .header("x-os", xeapiOs)
            .header("x-osver", xeapiOsver)
            .header("x-appver", xeapiAppver)
            .header("x-sdeviceid", devId)
            .header("x-buildver", buildver)
            .header("Cookie", serializeCookies(cookies))
        if (requestTag != null) {
            builder.tag(requestTag)
        }
        cookies["MUSIC_U"]?.let { builder.header("x-music-u", it) }

        val callTimeoutMs = computeEffectiveTimeoutMs(timeoutMs, deadlineNanos)
        val call = clientWithTimeout(callTimeoutMs).newCall(builder.build())
        val response = callHolder?.execute(call) ?: call.execute()
        response.use { res ->
            val rawBytes = res.body?.bytes() ?: ByteArray(0)
            val setCookies = res.headers("Set-Cookie")
            val bodyText = try {
                NeteaseCrypto.xeapiResDecrypt(rawBytes)
            } catch (_: Exception) {
                String(rawBytes, StandardCharsets.UTF_8)
            }
            val parsed = safeJsonObject(bodyText)
            val code = parsed.optInt("code", 200)
            if (allowKeyRetry && (code == -460 || code == 400 || rawBytes.isEmpty())) {
                if (callHolder?.isCancelled() == true) {
                    return UpstreamResult(res.code, bodyText, setCookies)
                }
                if (deadlineNanos != null && remainingDeadlineMs(deadlineNanos) <= 0L) {
                    return UpstreamResult(res.code, bodyText, setCookies)
                }
                val refreshWaitMs = computeEffectiveTimeoutMs(baseKeyWaitMs, deadlineNanos) ?: baseKeyWaitMs
                ensureXeapiPublicKey(
                    forceRefresh = true,
                    waitTimeoutMs = refreshWaitMs,
                    deadlineNanos = deadlineNanos,
                    callHolder = callHolder,
                )
                if (callHolder?.isCancelled() == true) {
                    return UpstreamResult(res.code, bodyText, setCookies)
                }
                if (deadlineNanos != null && remainingDeadlineMs(deadlineNanos) <= 0L) {
                    return UpstreamResult(res.code, bodyText, setCookies)
                }
                val retryTimeoutMs = computeEffectiveTimeoutMs(timeoutMs, deadlineNanos)
                return postXeapi(
                    uri,
                    params,
                    rawCookies,
                    allowKeyRetry = false,
                    allowAnonFallback = allowAnonFallback,
                    timeoutMs = retryTimeoutMs,
                    deadlineNanos = deadlineNanos,
                    callHolder = callHolder,
                )
            }
            return UpstreamResult(res.code, bodyText, setCookies)
        }
    }

    private fun ensureXeapiPublicKey(
        forceRefresh: Boolean,
        waitTimeoutMs: Long = keyRefreshWaitTimeoutMs,
        deadlineNanos: Long? = null,
        callHolder: CancellableCallHolder? = null,
    ): NeteaseCrypto.XeapiPublicKeyState {
        if (!forceRefresh) {
            cachedXeapiKey?.let { return it }
        }
        val previousKey = cachedXeapiKey
        var isLeader = false
        val flight: InFlightKeyRefresh
        synchronized(keyLock) {
            if (!forceRefresh) {
                cachedXeapiKey?.let { return it }
            }
            val existing = inFlightKeyRefresh
            if (existing != null) {
                flight = existing
            } else {
                flight = InFlightKeyRefresh()
                inFlightKeyRefresh = flight
                isLeader = true
            }
        }

        if (!isLeader) {
            val effectiveWaitMs = computeEffectiveTimeoutMs(waitTimeoutMs, deadlineNanos) ?: waitTimeoutMs
            val completed = try {
                flight.latch.await(effectiveWaitMs.coerceAtLeast(1L), TimeUnit.MILLISECONDS)
            } catch (err: InterruptedException) {
                Thread.currentThread().interrupt()
                throw SocketTimeoutException("Interrupted while waiting for XEAPI key refresh")
            }
            if (!completed) {
                throw SocketTimeoutException("Timed out waiting for XEAPI key refresh")
            }
            flight.keyState?.let { return it }
            flight.error?.let { throw it }
            cachedXeapiKey?.let { return it }
            throw IllegalStateException("XEAPI key refresh completed without key state")
        }

        try {
            val effectiveWaitMs = computeEffectiveTimeoutMs(waitTimeoutMs, deadlineNanos) ?: waitTimeoutMs
            val nonce = NeteaseCrypto.generateNumericNonce(16)
            val timestamp = System.currentTimeMillis().toString()
            val devId = deviceId
            val form = linkedMapOf(
                "appVersion" to "9.5.61",
                "currentKeyVersion" to (previousKey?.version ?: ""),
                "deviceId" to devId,
                "nonce" to nonce,
                "os" to "android",
                "requestType" to "active",
                "signature" to NeteaseCrypto.xeapiSign(timestamp, nonce),
                "t1" to "",
                "t2" to "",
                "timestamp" to timestamp,
                "uid" to "",
            )
            val req = Request.Builder()
                .url("$API_DOMAIN/api/bsr/sk/get")
                .post(NeteaseCrypto.encodeForm(form).toRequestBody(FORM_MEDIA_TYPE))
                .header("User-Agent", UA_ANDROID)
                .header("Cookie", "deviceId=${URLEncoder.encode(devId, "UTF-8")}")
                .apply { if (requestTag != null) tag(requestTag) }
                .build()
            val call = clientWithTimeout(effectiveWaitMs).newCall(req)
            val response = callHolder?.execute(call) ?: call.execute()
            response.use { res ->
                val text = res.body?.string() ?: throw IllegalStateException("Empty key exchange body")
                val json = JSONObject(text)
                if (json.optInt("code") != 200) {
                    throw IllegalStateException("Key exchange failed with code ${json.optInt("code")}")
                }
                val data = json.getJSONObject("data")
                val encryptedData = data.getString("encryptedData")
                val decoded = NeteaseCrypto.xeapiDecryptPublicKey(encryptedData)
                val merged = if (decoded.sk.isEmpty() && previousKey != null) {
                    decoded.copy(sk = previousKey.sk)
                } else {
                    decoded
                }
                require(merged.publicKey.isNotEmpty() && merged.sk.isNotEmpty()) {
                    "Incomplete XEAPI key state"
                }
                cachedXeapiKey = merged
                flight.keyState = merged
                return merged
            }
        } catch (err: Throwable) {
            flight.error = err
            throw err
        } finally {
            synchronized(keyLock) {
                if (inFlightKeyRefresh === flight) {
                    inFlightKeyRefresh = null
                }
            }
            flight.latch.countDown()
        }
    }

    private fun executePlainRequest(
        req: Request,
        timeoutMs: Long? = null,
        callHolder: CancellableCallHolder? = null,
    ): UpstreamResult {
        val call = clientWithTimeout(timeoutMs).newCall(req)
        val response = callHolder?.execute(call) ?: call.execute()
        response.use { res ->
            val bodyText = res.body?.string() ?: "{}"
            val setCookies = res.headers("Set-Cookie")
            return UpstreamResult(res.code, bodyText, setCookies)
        }
    }

    private fun enrichCookies(input: Map<String, String>, allowAnonFallback: Boolean): MutableMap<String, String> {
        val out = LinkedHashMap<String, String>(input)
        out.putIfAbsent("__remember_me", "true")
        out.putIfAbsent("ntes_kaola_ad", "1")
        out.putIfAbsent("_ntes_nuid", sessionNuid)
        out.putIfAbsent("_ntes_nnid", "$sessionNuid,${System.currentTimeMillis()}")
        out.putIfAbsent("WNMCID", sessionWnmcid)
        out.putIfAbsent("WEVNSM", "1.0.0")
        out.putIfAbsent("NMTID", sessionNmtid)
        out.putIfAbsent("os", "pc")
        out.putIfAbsent("appver", "3.1.17.204416")
        out.putIfAbsent("osver", "Microsoft-Windows-10-Professional-build-19045-64bit")
        out.putIfAbsent("channel", "netease")
        out.putIfAbsent("deviceId", deviceId)
        if (allowAnonFallback && !out.containsKey("MUSIC_U") && !out.containsKey("MUSIC_A") && cachedAnonToken.isNotEmpty()) {
            out["MUSIC_A"] = cachedAnonToken
        }
        return out
    }

    private fun serializeCookies(cookies: Map<String, String>): String =
        cookies.entries.joinToString("; ") { (k, v) -> "$k=$v" }

    private fun serializeHeaderCookies(header: JSONObject): String {
        val parts = ArrayList<String>()
        val keys = header.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            val v = header.optString(k, "")
            parts.add("${URLEncoder.encode(k, "UTF-8")}=${URLEncoder.encode(v, "UTF-8")}")
        }
        return parts.joinToString("; ")
    }

    private fun formatSetCookies(setCookies: List<String>): String =
        setCookies.joinToString(";") { it.trim() }

    private fun safeJsonObject(text: String): JSONObject =
        try {
            JSONObject(text)
        } catch (_: Exception) {
            JSONObject().apply { put("code", 502) }
        }
}
