package top.izuna.foliamajor.android.netease

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.concurrent.TimeUnit

/**
 * Self-contained Android native bridge for scoped NetEase Cloud Music API endpoints:
 * - Authentication (QR code login, login status, user account, anonymous session, logout)
 * - Collected playlists (/user/playlist, /playlist/detail, /playlist/track/all, /likelist, /like)
 * - Collected albums (/album/sublist, /album, /album/detail/dynamic)
 * - Personalized recommended playlists (/personalized, /recommend/resource)
 * - Track playback & lyrics (/song/detail, /song/url/v1, /lyric/new, /song/chorus)
 *
 * Strictly avoids logging cookies, tokens, or raw credentials.
 */
class NeteaseBridge(
    private val httpClient: OkHttpClient = defaultClient(),
) {
    companion object {
        private const val DOMAIN = "https://music.163.com"
        private const val API_DOMAIN = "https://interface.music.163.com"
        private const val EAPI_DOMAIN = "https://interfacepc.music.163.com"
        private const val XEAPI_DOMAIN = "https://interface3.music.163.com"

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

        private fun defaultClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(25, TimeUnit.SECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .followRedirects(true)
            .build()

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

    private val keyLock = Any()

    fun handleRequest(routePath: String, rawQuery: String?, extraCookieHeader: String? = null): BridgeResponse {
        val route = "/" + routePath.trim().trimStart('/')
        val query = parseQueryParams(rawQuery)
        val mergedCookies = LinkedHashMap<String, String>()
        if (!extraCookieHeader.isNullOrBlank()) {
            mergedCookies.putAll(parseCookieString(extraCookieHeader))
        }
        val queryCookie = query["cookie"]
        if (!queryCookie.isNullOrBlank()) {
            mergedCookies.putAll(parseCookieString(queryCookie))
        }

        return try {
            dispatchRoute(route, query, mergedCookies)
        } catch (err: Exception) {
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
        return when (route) {
            "/register/anonimous" -> handleRegisterAnonymous(cookies)
            "/login/qr/key" -> handleLoginQrKey(cookies)
            "/login/qr/create" -> handleLoginQrCreate(query)
            "/login/qr/check" -> handleLoginQrCheck(query, cookies)
            "/login/status" -> handleLoginStatus(cookies)
            "/user/account" -> handleWeapi("/api/nuser/account/get", JSONObject(), cookies)
            "/logout" -> handleEapi("/api/logout", JSONObject(), cookies)

            // Scoped: Collected Playlists
            "/user/playlist" -> {
                val data = JSONObject().apply {
                    put("uid", query["uid"] ?: "0")
                    put("limit", query["limit"]?.toIntOrNull() ?: 50)
                    put("offset", query["offset"]?.toIntOrNull() ?: 0)
                    put("includeVideo", true)
                }
                handleWeapi("/api/user/playlist", data, cookies)
            }
            "/playlist/detail" -> {
                val data = JSONObject().apply {
                    put("id", query["id"] ?: "0")
                    put("n", 100000)
                    put("s", query["s"]?.toIntOrNull() ?: 8)
                }
                handleEapi("/api/v6/playlist/detail", data, cookies)
            }
            "/playlist/track/all" -> handlePlaylistTrackAll(query, cookies)
            "/playlist/detail/dynamic" -> {
                val data = JSONObject().apply {
                    put("id", query["id"] ?: "0")
                    put("n", 100000)
                    put("s", query["s"]?.toIntOrNull() ?: 8)
                }
                handleEapi("/api/playlist/detail/dynamic", data, cookies)
            }
            "/playlist/subscribe" -> {
                val action = if (query["t"] == "1") "subscribe" else "unsubscribe"
                val data = JSONObject().apply { put("id", query["id"] ?: "0") }
                handleWeapi("/api/playlist/$action", data, cookies)
            }
            "/likelist" -> {
                val data = JSONObject().apply { put("uid", query["uid"] ?: "0") }
                handleEapi("/api/song/like/get", data, cookies)
            }
            "/like" -> {
                val isLike = query["like"] != "false"
                val data = JSONObject().apply {
                    put("alg", "itembased")
                    put("trackId", query["id"] ?: "0")
                    put("like", isLike)
                    put("time", "3")
                }
                handleWeapi("/api/radio/like", data, cookies)
            }

            // Scoped: Collected Albums
            "/album/sublist" -> {
                val data = JSONObject().apply {
                    put("limit", query["limit"]?.toIntOrNull() ?: 25)
                    put("offset", query["offset"]?.toIntOrNull() ?: 0)
                    put("total", true)
                }
                handleWeapi("/api/album/sublist", data, cookies)
            }
            "/album" -> {
                val albumId = query["id"]?.filter { it.isDigit() } ?: "0"
                handleWeapi("/api/v1/album/$albumId", JSONObject(), cookies)
            }
            "/album/detail/dynamic" -> {
                val data = JSONObject().apply { put("id", query["id"] ?: "0") }
                handleWeapi("/api/album/detail/dynamic", data, cookies)
            }
            "/album/sub" -> {
                val action = if (query["t"] == "1") "sub" else "unsub"
                val data = JSONObject().apply { put("id", query["id"] ?: "0") }
                handleWeapi("/api/album/$action", data, cookies)
            }

            // Scoped: Personalized Account-Generated Recommendations (Daily Songs + Personal Radar)
            "/personalized" -> {
                val data = JSONObject().apply {
                    put("limit", query["limit"]?.toIntOrNull() ?: 35)
                    put("total", true)
                    put("n", 1000)
                }
                handleWeapi("/api/personalized/playlist", data, cookies)
            }
            "/recommend/resource" -> handleWeapi("/api/v1/discovery/recommend/resource", JSONObject(), cookies)
            "/recommend/songs" -> {
                val data = JSONObject().apply {
                    query["afresh"]?.takeIf { it.isNotEmpty() }?.let { put("afresh", it) }
                }
                handleWeapi("/api/v3/discovery/recommend/songs", data, cookies)
            }
            "/homepage/block/page" -> {
                val data = JSONObject().apply {
                    put("refresh", query["refresh"] == "true")
                    query["cursor"]?.takeIf { it.isNotEmpty() }?.let { put("cursor", it) }
                }
                handleWeapi("/api/homepage/block/page", data, cookies)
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
                    handleWeapi("/api/v3/song/detail", data, cookies)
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
                handleEapi("/api/song/lyric/v1", data, cookies)
            }
            "/song/chorus" -> {
                val id = query["id"] ?: "0"
                val data = JSONObject().apply { put("ids", "[\"$id\"]") }
                handleEapi("/api/song/chorus", data, cookies)
            }

            // Out-of-scope optional auxiliary probes return clean empty payloads so shared controllers stay healthy
            "/user/cloud" -> BridgeResponse(200, """{"code":200,"count":0,"data":[],"hasMore":false}""")
            "/user/record" -> BridgeResponse(200, """{"code":200,"weekData":[],"allData":[]}""")
            "/personal_fm", "/personal/fm/mode" -> BridgeResponse(200, """{"code":200,"data":[]}""")
            "/scrobble/v1" -> BridgeResponse(200, """{"code":200}""")

            else -> BridgeResponse(404, """{"code":404,"msg":"Not Found","data":null}""")
        }
    }

    private fun handleRegisterAnonymous(cookies: MutableMap<String, String>): BridgeResponse {
        val devId = deviceId
        val encodedUsername = NeteaseCrypto.encodeAnonymousUsername(devId)
        val res = postXeapi("/api/register/anonimous", mapOf("username" to encodedUsername), cookies)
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
        val upstream = postEapi("/api/login/qrcode/unikey", data, cookies)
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
        val upstream = postEapi("/api/login/qrcode/client/login", data, cookies)
        val json = safeJsonObject(upstream.bodyText)
        val joinedCookie = formatSetCookies(upstream.setCookies)
        json.put("cookie", joinedCookie)
        return BridgeResponse(200, json.toString())
    }

    private fun handleLoginStatus(cookies: MutableMap<String, String>): BridgeResponse {
        val upstream = postWeapi("/api/w/nuser/account/get", JSONObject(), cookies)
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

    private fun handlePlaylistTrackAll(query: Map<String, String>, cookies: MutableMap<String, String>): BridgeResponse {
        val detailData = JSONObject().apply {
            put("id", query["id"] ?: "0")
            put("n", 100000)
            put("s", query["s"]?.toIntOrNull() ?: 8)
        }
        val limit = (query["limit"]?.toIntOrNull() ?: 1000).coerceIn(1, 1000)
        val offset = (query["offset"]?.toIntOrNull() ?: 0).coerceAtLeast(0)

        val detailRes = postEapi("/api/v6/playlist/detail", detailData, cookies)
        val detailJson = safeJsonObject(detailRes.bodyText)
        if (detailJson.optInt("code", -1) != 200) {
            return BridgeResponse(detailRes.statusCode, detailJson.toString())
        }

        val playlist = detailJson.optJSONObject("playlist")
        val trackIds = playlist?.optJSONArray("trackIds") ?: JSONArray()
        val end = minOf(offset + limit, trackIds.length())
        if (offset >= end) {
            return BridgeResponse(200, """{"code":200,"songs":[],"privileges":[]}""")
        }

        val slice = ArrayList<String>(end - offset)
        for (i in offset until end) {
            val entry = trackIds.optJSONObject(i) ?: continue
            val id = entry.optLong("id", 0L)
            if (id > 0L) slice.add("""{"id":$id}""")
        }
        if (slice.isEmpty()) {
            return BridgeResponse(200, """{"code":200,"songs":[],"privileges":[]}""")
        }

        val songDetailData = JSONObject().apply {
            put("c", "[" + slice.joinToString(",") + "]")
        }
        return handleEapi("/api/v3/song/detail", songDetailData, cookies)
    }

    private fun handleSongUrlV1(query: Map<String, String>, cookies: MutableMap<String, String>): BridgeResponse {
        val id = query["id"]?.filter { it.isDigit() } ?: "0"
        val level = query["level"]?.ifBlank { "exhigh" } ?: "exhigh"
        val encodeType = if (level == "vivid") "mp3" else "flac"
        val params = LinkedHashMap<String, String>().apply {
            put("ids", "[$id]")
            put("level", level)
            put("encodeType", encodeType)
        }
        if (level == "sky") {
            params["immerseType"] = query["immerseType"]?.ifBlank { "c51" } ?: "c51"
        }

        return try {
            val upstream = postXeapi("/api/song/enhance/player/url/v1", params, cookies)
            val parsed = safeJsonObject(upstream.bodyText)
            val firstUrl = parsed.optJSONArray("data")?.optJSONObject(0)?.optString("url", "") ?: ""
            if (parsed.optInt("code") == 200 && firstUrl.startsWith("http")) {
                BridgeResponse(upstream.statusCode, upstream.bodyText)
            } else {
                // Fallback to EAPI player url, then download url v1 when XEAPI is risk-controlled or empty
                val eapiData = JSONObject().apply {
                    put("ids", "[$id]")
                    put("level", level)
                    put("encodeType", encodeType)
                }
                val eapiRes = postEapi("/api/song/enhance/player/url/v1", eapiData, cookies)
                val eapiJson = safeJsonObject(eapiRes.bodyText)
                val eapiUrl = eapiJson.optJSONArray("data")?.optJSONObject(0)?.optString("url", "") ?: ""
                if (eapiJson.optInt("code") == 200 && eapiUrl.startsWith("http")) {
                    BridgeResponse(eapiRes.statusCode, eapiRes.bodyText)
                } else {
                    BridgeResponse(upstream.statusCode, upstream.bodyText)
                }
            }
        } catch (_: Exception) {
            // Fallback to EAPI if XEAPI key exchange fails transiently
            val eapiData = JSONObject().apply {
                put("ids", "[$id]")
                put("level", level)
                put("encodeType", encodeType)
            }
            handleEapi("/api/song/enhance/player/url/v1", eapiData, cookies)
        }
    }

    private fun handleWeapi(uri: String, data: JSONObject, cookies: MutableMap<String, String>): BridgeResponse {
        val upstream = postWeapi(uri, data, cookies)
        return BridgeResponse(upstream.statusCode, upstream.bodyText)
    }

    private fun handleEapi(uri: String, data: JSONObject, cookies: MutableMap<String, String>): BridgeResponse {
        val upstream = postEapi(uri, data, cookies)
        return BridgeResponse(upstream.statusCode, upstream.bodyText)
    }

    private fun postWeapi(uri: String, data: JSONObject, rawCookies: MutableMap<String, String>): UpstreamResult {
        val cookies = enrichCookies(rawCookies)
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
            .build()
        return executePlainRequest(req)
    }

    private fun postEapi(uri: String, data: JSONObject, rawCookies: MutableMap<String, String>): UpstreamResult {
        val cookies = enrichCookies(rawCookies)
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
            .build()
        return executePlainRequest(req)
    }

    private fun postXeapi(
        uri: String,
        params: Map<String, String>,
        rawCookies: MutableMap<String, String>,
        allowKeyRetry: Boolean = true,
    ): UpstreamResult {
        val cookies = enrichCookies(rawCookies)
        val keyState = ensureXeapiPublicKey(forceRefresh = false)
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
        cookies["MUSIC_U"]?.let { builder.header("x-music-u", it) }

        httpClient.newCall(builder.build()).execute().use { response ->
            val rawBytes = response.body?.bytes() ?: ByteArray(0)
            val setCookies = response.headers("Set-Cookie")
            val bodyText = try {
                NeteaseCrypto.xeapiResDecrypt(rawBytes)
            } catch (_: Exception) {
                String(rawBytes, StandardCharsets.UTF_8)
            }
            val parsed = safeJsonObject(bodyText)
            val code = parsed.optInt("code", 200)
            if (allowKeyRetry && (code == -460 || code == 400 || rawBytes.isEmpty())) {
                ensureXeapiPublicKey(forceRefresh = true)
                return postXeapi(uri, params, rawCookies, allowKeyRetry = false)
            }
            return UpstreamResult(response.code, bodyText, setCookies)
        }
    }

    private fun ensureXeapiPublicKey(forceRefresh: Boolean): NeteaseCrypto.XeapiPublicKeyState {
        if (!forceRefresh) {
            cachedXeapiKey?.let { return it }
        }
        synchronized(keyLock) {
            if (!forceRefresh) {
                cachedXeapiKey?.let { return it }
            }
            val nonce = NeteaseCrypto.generateNumericNonce(16)
            val timestamp = System.currentTimeMillis().toString()
            val devId = deviceId
            val form = linkedMapOf(
                "appVersion" to "9.5.61",
                "currentKeyVersion" to (cachedXeapiKey?.version ?: ""),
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
                .build()
            httpClient.newCall(req).execute().use { response ->
                val text = response.body?.string() ?: throw IllegalStateException("Empty key exchange body")
                val json = JSONObject(text)
                if (json.optInt("code") != 200) {
                    throw IllegalStateException("Key exchange failed with code ${json.optInt("code")}")
                }
                val data = json.getJSONObject("data")
                val encryptedData = data.getString("encryptedData")
                val decoded = NeteaseCrypto.xeapiDecryptPublicKey(encryptedData)
                val merged = if (decoded.sk.isEmpty() && cachedXeapiKey != null) {
                    decoded.copy(sk = cachedXeapiKey!!.sk)
                } else {
                    decoded
                }
                require(merged.publicKey.isNotEmpty() && merged.sk.isNotEmpty()) {
                    "Incomplete XEAPI key state"
                }
                cachedXeapiKey = merged
                return merged
            }
        }
    }

    private fun executePlainRequest(req: Request): UpstreamResult {
        httpClient.newCall(req).execute().use { response ->
            val bodyText = response.body?.string() ?: "{}"
            val setCookies = response.headers("Set-Cookie")
            return UpstreamResult(response.code, bodyText, setCookies)
        }
    }

    private fun enrichCookies(input: Map<String, String>): MutableMap<String, String> {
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
        if (!out.containsKey("MUSIC_U") && !out.containsKey("MUSIC_A") && cachedAnonToken.isNotEmpty()) {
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
