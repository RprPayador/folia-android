package top.izuna.foliamajor.android

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import top.izuna.foliamajor.android.netease.NeteaseBridge
import java.io.File
import java.net.URLEncoder

/**
 * Opt-in live end-to-end smoke test verifying Kotlin NeteaseBridge against real NetEase endpoints
 * (WEAPI, EAPI, XEAPI, QR creation, personalized recommendations, and optional account playlists/albums).
 * Skipped unless FOLIA_RUN_LIVE_NETEASE_SMOKE=true. Never prints cookies or tokens.
 */
class NeteaseBridgeLiveSmokeTest {

    private fun readOptionalSessionCookie(): String? {
        val direct = System.getenv("FOLIA_TEST_NETEASE_COOKIE")?.trim()
        if (!direct.isNullOrEmpty()) return direct
        val cookieFile = System.getenv("FOLIA_TEST_NETEASE_COOKIE_FILE")?.trim()
        if (!cookieFile.isNullOrEmpty()) {
            val file = File(cookieFile)
            if (file.exists() && file.isFile) {
                val raw = file.readText(Charsets.UTF_8).trim()
                if (raw.isNotEmpty()) {
                    return if (raw.contains('=')) raw else "MUSIC_U=$raw"
                }
            }
        }
        return null
    }

    @Test
    fun liveAnonymousAndQrAndPersonalizedEndpointsWork() {
        assumeTrue(System.getenv("FOLIA_RUN_LIVE_NETEASE_SMOKE") == "true")
        val bridge = NeteaseBridge()

        // 1. QR key + local QR PNG data URL
        val qrKeyRes = bridge.handleRequest("/login/qr/key", null)
        assertEquals(200, qrKeyRes.statusCode)
        val unikey = JSONObject(qrKeyRes.bodyJson).getJSONObject("data").optString("unikey", "")
        assertTrue("Expected non-empty QR unikey", unikey.isNotEmpty())

        val qrCreateRes = bridge.handleRequest("/login/qr/create", "key=$unikey&qrimg=true")
        assertEquals(200, qrCreateRes.statusCode)
        val qrImg = JSONObject(qrCreateRes.bodyJson).getJSONObject("data").optString("qrimg", "")
        assertTrue("Expected PNG data URL", qrImg.startsWith("data:image/png;base64,"))

        // 2. Anonymous registration probe (XEAPI) - upstream may return 400 on risk-controlled networks
        val anonRes = bridge.handleRequest("/register/anonimous", null)
        assertEquals(200, anonRes.statusCode)
        val anonJson = JSONObject(anonRes.bodyJson)
        val anonCode = anonJson.optInt("code", -1)
        assertTrue("Expected numeric NetEase code from /register/anonimous, got $anonCode", anonCode == 200 || anonCode == 400)

        // 3. Personalized playlists (WEAPI)
        val persRes = bridge.handleRequest("/personalized", "limit=10")
        assertEquals(200, persRes.statusCode)
        val persJson = JSONObject(persRes.bodyJson)
        assertEquals(200, persJson.optInt("code"))
        val playlists = persJson.getJSONArray("result")
        assertTrue("Expected personalized playlists", playlists.length() > 0)

        // 4. Playlist track listing (EAPI v6/playlist/detail + v3/song/detail)
        val firstPlId = playlists.getJSONObject(0).getLong("id")
        val tracksRes = bridge.handleRequest("/playlist/track/all", "id=$firstPlId&limit=5&offset=0")
        assertEquals(200, tracksRes.statusCode)
        val tracksJson = JSONObject(tracksRes.bodyJson)
        assertEquals(200, tracksJson.optInt("code"))
        val songs = tracksJson.getJSONArray("songs")
        assertTrue("Expected playlist tracks", songs.length() > 0)

        // 5. Lyrics (EAPI /api/song/lyric/v1)
        val firstSongId = songs.getJSONObject(0).getLong("id")
        val lyricRes = bridge.handleRequest("/lyric/new", "id=$firstSongId")
        assertEquals(200, lyricRes.statusCode)
        assertEquals(200, JSONObject(lyricRes.bodyJson).optInt("code"))

        println("[LiveSmoke] Anonymous(code=$anonCode)/QR/Personalized/Tracks/Lyrics OK: playlists=${playlists.length()}, sampleTracks=${songs.length()}")
    }

    @Test
    fun liveSignedInAccountScopedEndpointsWork() {
        assumeTrue(System.getenv("FOLIA_RUN_LIVE_NETEASE_SMOKE") == "true")
        val sessionCookie = readOptionalSessionCookie()
        assumeTrue("No local test cookie provided", !sessionCookie.isNullOrBlank())

        val bridge = NeteaseBridge()
        val encodedCookie = URLEncoder.encode(sessionCookie, "UTF-8")

        // 1. Login status + user account
        val statusRes = bridge.handleRequest("/login/status", "cookie=$encodedCookie")
        assertEquals(200, statusRes.statusCode)
        val statusProfile = JSONObject(statusRes.bodyJson).getJSONObject("data").getJSONObject("profile")
        val uid = statusProfile.getLong("userId")
        assertTrue("Expected valid signed-in userId", uid > 0L)

        val accountRes = bridge.handleRequest("/user/account", "cookie=$encodedCookie")
        assertEquals(200, accountRes.statusCode)
        val accountUid = JSONObject(accountRes.bodyJson).getJSONObject("profile").getLong("userId")
        assertEquals(uid, accountUid)

        // 2. Collected playlists (/user/playlist)
        val plRes = bridge.handleRequest("/user/playlist", "uid=$uid&limit=30&offset=0&cookie=$encodedCookie")
        assertEquals(200, plRes.statusCode)
        val plJson = JSONObject(plRes.bodyJson)
        assertEquals(200, plJson.optInt("code"))
        val userPlaylists = plJson.getJSONArray("playlist")
        assertTrue("Expected user playlists", userPlaylists.length() > 0)

        // 3. Collected albums (/album/sublist)
        val albumRes = bridge.handleRequest("/album/sublist", "limit=25&offset=0&cookie=$encodedCookie")
        assertEquals(200, albumRes.statusCode)
        val albumJson = JSONObject(albumRes.bodyJson)
        assertEquals(200, albumJson.optInt("code"))
        val albums = albumJson.optJSONArray("data")

        // 4. Personalized daily songs (/recommend/songs), personal radar (/recommend/resource), & MGC radar block (/homepage/block/page)
        val dailySongsRes = bridge.handleRequest("/recommend/songs", "cookie=$encodedCookie")
        assertEquals(200, dailySongsRes.statusCode)
        val dailySongsJson = parseJsonObjectLenient(dailySongsRes.bodyJson)
        assertEquals(200, dailySongsJson.optInt("code"))
        val dailySongs = dailySongsJson.optJSONObject("data")?.optJSONArray("dailySongs")
        assertTrue("Expected daily recommended songs for signed-in account", dailySongs != null && dailySongs.length() > 0)

        // NetEase's upstream payload occasionally emits duplicate keys (e.g. "creator") which JS JSON.parse accepts.
        val rcmdRes = bridge.handleRequest("/recommend/resource", "cookie=$encodedCookie")
        assertEquals(200, rcmdRes.statusCode)
        val rcmdJson = parseJsonObjectLenient(rcmdRes.bodyJson)
        assertEquals(200, rcmdJson.optInt("code"))
        val rcmdList = rcmdJson.optJSONArray("recommend")
        assertTrue("Expected daily recommended playlists", rcmdList != null && rcmdList.length() > 0)

        val blocksRes = bridge.handleRequest("/homepage/block/page", "refresh=true&cookie=$encodedCookie")
        assertEquals(200, blocksRes.statusCode)
        val blocksJson = parseJsonObjectLenient(blocksRes.bodyJson)
        assertEquals(200, blocksJson.optInt("code"))
        val blocks = blocksJson.optJSONObject("data")?.optJSONArray("blocks")
        var mgcRadarCount = 0
        if (blocks != null) {
            for (i in 0 until blocks.length()) {
                val block = blocks.optJSONObject(i)
                if (block?.optString("blockCode") == "HOMEPAGE_BLOCK_MGC_PLAYLIST") {
                    mgcRadarCount = block.optJSONArray("creatives")?.length() ?: 0
                }
            }
        }
        assertTrue("Expected HOMEPAGE_BLOCK_MGC_PLAYLIST personal radar creatives", mgcRadarCount > 0)

        // 5. Track playback URL via XEAPI (/song/url/v1) from user's first playlist
        val plId = userPlaylists.getJSONObject(0).getLong("id")
        val tracksRes = bridge.handleRequest("/playlist/track/all", "id=$plId&limit=5&offset=0&cookie=$encodedCookie")
        val tracks = JSONObject(tracksRes.bodyJson).getJSONArray("songs")
        assertTrue("Expected tracks in user playlist", tracks.length() > 0)
        var playableUrlFound = false
        for (i in 0 until tracks.length()) {
            val sid = tracks.getJSONObject(i).getLong("id")
            val urlRes = bridge.handleRequest("/song/url/v1", "id=$sid&level=exhigh&cookie=$encodedCookie")
            val urlData = JSONObject(urlRes.bodyJson).optJSONArray("data")
            val streamUrl = urlData?.optJSONObject(0)?.optString("url", "") ?: ""
            if (streamUrl.startsWith("http")) {
                playableUrlFound = true
                break
            }
        }
        assertTrue("Expected at least one playable audio stream URL via XEAPI", playableUrlFound)

        // 6. Album detail if user has collected albums
        var albumTrackCount = 0
        if (albums != null && albums.length() > 0) {
            val albumId = albums.getJSONObject(0).getLong("id")
            val albumDetailRes = bridge.handleRequest("/album", "id=$albumId&cookie=$encodedCookie")
            assertEquals(200, albumDetailRes.statusCode)
            albumTrackCount = JSONObject(albumDetailRes.bodyJson).optJSONArray("songs")?.length() ?: 0
        }

        println(
            "[LiveSmoke] Signed-in account OK: uid=$uid, playlists=${userPlaylists.length()}, " +
                "albums=${albums?.length() ?: 0} (sampleAlbumTracks=$albumTrackCount), " +
                "dailySongs=${dailySongs?.length() ?: 0}, dailyRecommended=${rcmdList?.length() ?: 0}, " +
                "mgcRadar=$mgcRadarCount, playableUrl=$playableUrlFound"
        )
    }

    /**
     * Minimal RFC 8259 JSON parser with last-key-wins semantics (matching JS JSON.parse & Android org.json),
     * avoiding JVM org.json's strict Duplicate key rejection on NetEase /recommend/resource payloads.
     */
    private fun parseJsonObjectLenient(src: String): JSONObject {
        var idx = 0
        fun skipWs() {
            while (idx < src.length && src[idx] <= ' ') idx++
        }
        fun parseString(): String {
            idx++ // skip opening quote
            val sb = StringBuilder()
            while (idx < src.length) {
                val c = src[idx++]
                if (c == '"') return sb.toString()
                if (c == '\\' && idx < src.length) {
                    when (val esc = src[idx++]) {
                        '"', '\\', '/' -> sb.append(esc)
                        'b' -> sb.append('\b')
                        'f' -> sb.append('\u000C')
                        'n' -> sb.append('\n')
                        'r' -> sb.append('\r')
                        't' -> sb.append('\t')
                        'u' -> {
                            val code = src.substring(idx, idx + 4).toInt(16)
                            sb.append(code.toChar())
                            idx += 4
                        }
                        else -> sb.append(esc)
                    }
                } else {
                    sb.append(c)
                }
            }
            return sb.toString()
        }
        fun parseValue(): Any? {
            skipWs()
            if (idx >= src.length) return JSONObject.NULL
            return when (src[idx]) {
                '{' -> {
                    idx++
                    val obj = JSONObject()
                    skipWs()
                    if (idx < src.length && src[idx] == '}') {
                        idx++
                        return obj
                    }
                    while (idx < src.length) {
                        skipWs()
                        val key = parseString()
                        skipWs()
                        if (idx < src.length && src[idx] == ':') idx++
                        val value = parseValue()
                        obj.put(key, value ?: JSONObject.NULL)
                        skipWs()
                        if (idx < src.length && src[idx] == ',') {
                            idx++
                        } else if (idx < src.length && src[idx] == '}') {
                            idx++
                            break
                        } else {
                            break
                        }
                    }
                    obj
                }
                '[' -> {
                    idx++
                    val arr = org.json.JSONArray()
                    skipWs()
                    if (idx < src.length && src[idx] == ']') {
                        idx++
                        return arr
                    }
                    while (idx < src.length) {
                        arr.put(parseValue() ?: JSONObject.NULL)
                        skipWs()
                        if (idx < src.length && src[idx] == ',') {
                            idx++
                        } else if (idx < src.length && src[idx] == ']') {
                            idx++
                            break
                        } else {
                            break
                        }
                    }
                    arr
                }
                '"' -> parseString()
                't' -> { idx += 4; true }
                'f' -> { idx += 5; false }
                'n' -> { idx += 4; JSONObject.NULL }
                else -> {
                    val start = idx
                    while (idx < src.length && src[idx] !in charArrayOf(',', '}', ']', ' ', '\t', '\r', '\n')) {
                        idx++
                    }
                    val token = src.substring(start, idx)
                    token.toLongOrNull() ?: token.toDoubleOrNull() ?: token
                }
            }
        }
        return parseValue() as JSONObject
    }
}
