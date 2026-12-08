package top.izuna.foliamajor.android

import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import top.izuna.foliamajor.android.ai.InMemoryAesGcmCipher
import top.izuna.foliamajor.android.ai.KeyValueStorage
import top.izuna.foliamajor.android.netease.NeteaseBridge
import top.izuna.foliamajor.android.source.AndroidSourceHttpProxy
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import top.izuna.foliamajor.android.source.SourceProxyRegistry
import java.io.File
import java.nio.charset.StandardCharsets
import java.util.Base64
import java.util.Random
import java.util.concurrent.atomic.AtomicInteger
import javax.crypto.KeyGenerator

/**
 * Regression suite for Issue #20 (Android <= 12 / API <= 32 NoSuchFieldError crash on BigInteger.TWO,
 * minSdk 24 Base64 compatibility, bridge Throwable fallback guards, and static source API checks).
 */
class Base64CompatAndApiGuardTest {

    private class MapStorage : KeyValueStorage {
        private val backing = LinkedHashMap<String, String>()
        override fun getString(key: String): String? = backing[key]
        override fun putString(key: String, value: String) {
            backing[key] = value
        }
        override fun remove(key: String) {
            backing.remove(key)
        }
    }

    @Test
    fun base64CompatMatchesJdkBase64AcrossStandardUrlSafeUnpaddedAndBoundaryLengths() {
        // RFC 4648 Section 10 test vectors
        val rfcVectors = listOf(
            "" to "",
            "f" to "Zg==",
            "fo" to "Zm8=",
            "foo" to "Zm9v",
            "foob" to "Zm9vYg==",
            "fooba" to "Zm9vYmE=",
            "foobar" to "Zm9vYmFy",
        )
        for ((plain, expected) in rfcVectors) {
            val bytes = plain.toByteArray(StandardCharsets.UTF_8)
            assertEquals(expected, Base64Compat.encodeToString(bytes))
            assertArrayEquals(bytes, Base64Compat.decode(expected))
            assertArrayEquals(bytes, Base64Compat.decode(expected.trimEnd('=')))
        }

        // Full 0x00..0xFF byte range exercises '+', '/', '-', '_', and all padding lengths.
        val allBytes = ByteArray(256) { it.toByte() }
        assertEquivalentToJdk(allBytes)

        val rng = Random(20261208L)
        val lengths = (0..68).toList() + listOf(127, 128, 129, 255, 256, 257, 1023, 1024, 1025)
        for (len in lengths) {
            val payload = ByteArray(len).also { rng.nextBytes(it) }
            assertEquivalentToJdk(payload)
        }

        // Explicitly verify bytes that map to '+' / '/' in standard vs '-' / '_' in URL-safe.
        val specialBytes = byteArrayOf(0xfb.toByte(), 0xff.toByte(), 0xfe.toByte(), 0xf8.toByte())
        val std = Base64Compat.encodeToString(specialBytes)
        val url = Base64Compat.encodeUrlSafeToString(specialBytes, padding = false)
        assertTrue(std.contains('+') || std.contains('/'))
        assertTrue(url.contains('-') || url.contains('_'))
        assertFalse(url.contains('='))
        assertEquivalentToJdk(specialBytes)

        // Malformed inputs must throw IllegalArgumentException (matching java.util.Base64).
        val invalidInputs = listOf(
            "A",
            "Zg=",
            "====",
            "A===",
            "AA==AA==",
            "abc\$",
            "Zm9v\n",
            "Zm9v ",
            "中===",
        )
        for (bad in invalidInputs) {
            assertThrowsIllegalArgument("standard decode($bad)") { Base64Compat.decode(bad) }
            assertThrowsIllegalArgument("urlSafe decode($bad)") { Base64Compat.decodeUrlSafe(bad) }
        }
        // Cross-alphabet characters must be rejected by the opposite decoder.
        assertThrowsIllegalArgument("standard decode rejects URL-safe chars") { Base64Compat.decode(url) }
        assertThrowsIllegalArgument("urlSafe decode rejects standard chars") { Base64Compat.decodeUrlSafe(std) }
    }

    private fun assertEquivalentToJdk(payload: ByteArray) {
        val jdkStd = Base64.getEncoder().encodeToString(payload)
        val jdkStdNoPad = Base64.getEncoder().withoutPadding().encodeToString(payload)
        val jdkUrl = Base64.getUrlEncoder().encodeToString(payload)
        val jdkUrlNoPad = Base64.getUrlEncoder().withoutPadding().encodeToString(payload)

        assertEquals(jdkStd, Base64Compat.encodeToString(payload))
        assertEquals(jdkStdNoPad, Base64Compat.encodeToString(payload, padding = false))
        assertEquals(jdkUrl, Base64Compat.encodeUrlSafeToString(payload, padding = true))
        assertEquals(jdkUrlNoPad, Base64Compat.encodeUrlSafeToString(payload, padding = false))

        assertArrayEquals(payload, Base64Compat.decode(jdkStd))
        assertArrayEquals(payload, Base64Compat.decode(jdkStdNoPad))
        assertArrayEquals(payload, Base64Compat.decodeUrlSafe(jdkUrl))
        assertArrayEquals(payload, Base64Compat.decodeUrlSafe(jdkUrlNoPad))
    }

    private fun assertThrowsIllegalArgument(label: String, block: () -> Unit) {
        try {
            block()
            fail("Expected IllegalArgumentException for $label")
        } catch (_: IllegalArgumentException) {
            // Expected
        }
    }

    @Test
    fun neteaseBridgeDegradesToEapiWhenXeapiThrowsNoSuchFieldOrLinkageError() {
        val jsonType = "application/json; charset=utf-8".toMediaType()
        val eapiHits = AtomicInteger(0)

        fun buildClient(xeapiErrorFactory: () -> Throwable): OkHttpClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val url = req.url.toString()
                if (url.contains("/api/bsr/sk/get") || url.contains("/xeapi/")) {
                    throw xeapiErrorFactory()
                }
                if (url.contains("/eapi/song/enhance/player/url/v1")) {
                    eapiHits.incrementAndGet()
                    return@Interceptor Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .body(
                            """{"code":200,"data":[{"id":12345,"url":"http://m701.music.126.net/fallback.mp3","code":200}]}"""
                                .toResponseBody(jsonType),
                        )
                        .build()
                }
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body("""{"code":200}""".toResponseBody(jsonType))
                    .build()
            })
            .build()

        // 1. Simulated Android 12 NoSuchFieldError on XEAPI degrades cleanly to EAPI.
        val noSuchFieldBridge = NeteaseBridge(
            httpClient = buildClient { NoSuchFieldError("No static field TWO of type Ljava/math/BigInteger;") },
        )
        val res1 = noSuchFieldBridge.handleRequest("/song/url/v1", "id=12345&level=exhigh&https=true")
        assertEquals(200, res1.statusCode)
        val url1 = JSONObject(res1.bodyJson).getJSONArray("data").getJSONObject(0).getString("url")
        assertEquals("https://m701.music.126.net/fallback.mp3", url1)
        assertEquals(1, eapiHits.get())

        // 2. Generic LinkageError on XEAPI also degrades cleanly to EAPI.
        val linkageBridge = NeteaseBridge(
            httpClient = buildClient { LinkageError("Simulated linkage failure") },
        )
        val res2 = linkageBridge.handleRequest("/song/url/v1", "id=12345&level=standard&https=true")
        assertEquals(200, res2.statusCode)
        val url2 = JSONObject(res2.bodyJson).getJSONArray("data").getJSONObject(0).getString("url")
        assertEquals("https://m701.music.126.net/fallback.mp3", url2)
        assertEquals(2, eapiHits.get())
    }

    @Test
    fun neteaseBridgeReturns502JsonOnUnhandledLinkageErrorAndRethrowsVirtualMachineError() {
        fun failingBridge(errorFactory: () -> Throwable): NeteaseBridge {
            val client = OkHttpClient.Builder()
                .addInterceptor(Interceptor {
                    throw errorFactory()
                })
                .build()
            return NeteaseBridge(httpClient = client)
        }

        // Non-VM LinkageError on a route without fallback returns structured 502 JSON instead of crashing.
        val linkageRes = failingBridge { NoSuchFieldError("Simulated API mismatch") }
            .handleRequest("/song/detail", "ids=12345")
        assertEquals(502, linkageRes.statusCode)
        val json = JSONObject(linkageRes.bodyJson)
        assertEquals(502, json.getInt("code"))
        assertEquals("NoSuchFieldError", json.getString("msg"))

        // VirtualMachineError (e.g. OutOfMemoryError) must propagate instead of being swallowed.
        val oomBridge = failingBridge { OutOfMemoryError("Simulated OOM") }
        try {
            oomBridge.handleRequest("/song/url/v1", "id=12345&level=standard")
            fail("Expected OutOfMemoryError to propagate from /song/url/v1")
        } catch (_: OutOfMemoryError) {
            // Expected
        }
        try {
            oomBridge.handleRequest("/song/detail", "ids=12345")
            fail("Expected OutOfMemoryError to propagate from handleRequest")
        } catch (_: OutOfMemoryError) {
            // Expected
        }
    }

    @Test
    fun foliaBridgeWebViewClientGuardsLocalProxiesReturns502OnLinkageErrorAndFormatsRendererLogs() {
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        val secretStore = AndroidSourceSecretStore(MapStorage(), InMemoryAesGcmCipher(keyGen.generateKey()))
        val throwingClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor {
                throw NoSuchFieldError("Simulated WebView IO thread linkage error")
            })
            .build()
        val throwingProxy = AndroidSourceHttpProxy(secretStore, SourceProxyRegistry(), throwingClient)

        // 1. Source media proxy throwing NoSuchFieldError is caught by FoliaBridgeWebViewClient outer guard -> HTTP 502 JSON.
        val mediaFallback = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = FoliaBridgeWebViewClient.SOURCE_MEDIA_PROXY_PATH,
            method = "GET",
            encodedQuery = "url=https%3A%2F%2Ff4.bcbits.com%2Fimg%2Fa100_10.jpg",
            targetUrlParam = "https://f4.bcbits.com/img/a100_10.jpg",
            requestHeaders = emptyMap(),
            neteaseBridge = NeteaseBridge(),
            sourceHttpProxy = throwingProxy,
        )
        assertNotNull(mediaFallback)
        assertEquals(502, mediaFallback!!.statusCode)
        assertEquals("application/json", mediaFallback.mimeType)
        assertEquals("https://localhost", mediaFallback.headers["Access-Control-Allow-Origin"])
        val mediaJson = JSONObject(String(mediaFallback.body, StandardCharsets.UTF_8))
        assertEquals(502, mediaJson.getInt("code"))
        assertEquals("NoSuchFieldError", mediaJson.getString("msg"))

        // 2. Direct outer guard catches LinkageError and returns 502 JSON, while rethrowing VirtualMachineError.
        val directFallback = FoliaBridgeWebViewClient.runLocalInterceptSafely("/test") {
            throw LinkageError("Simulated direct linkage error")
        }
        assertNotNull(directFallback)
        assertEquals(502, directFallback!!.statusCode)
        assertEquals("LinkageError", JSONObject(String(directFallback.body, StandardCharsets.UTF_8)).getString("msg"))

        try {
            FoliaBridgeWebViewClient.runLocalInterceptSafely("/test") {
                throw OutOfMemoryError("Simulated OOM in proxy")
            }
            fail("Expected OutOfMemoryError to propagate from runLocalInterceptSafely")
        } catch (_: OutOfMemoryError) {
            // Expected
        }

        // 3. Render-process-gone diagnostic formatter includes crash state, priority label, and strips query secrets.
        val crashLog = FoliaBridgeWebViewClient.formatRenderProcessGoneLog(
            didCrash = true,
            priorityAtExit = 2,
            rawUrl = "https://localhost/playback?cookie=SECRET_TOKEN#top",
        )
        assertTrue(crashLog.contains("didCrash=true"))
        assertTrue(crashLog.contains("IMPORTANT(2)"))
        assertTrue(crashLog.contains("url=https://localhost/playback"))
        assertFalse(crashLog.contains("SECRET_TOKEN"))

        val unknownLog = FoliaBridgeWebViewClient.formatRenderProcessGoneLog(
            didCrash = null,
            priorityAtExit = null,
            rawUrl = null,
        )
        assertTrue(unknownLog.contains("didCrash=null"))
        assertTrue(unknownLog.contains("rendererPriorityAtExit=unknown"))
        assertTrue(unknownLog.contains("url=<null>"))
    }

    @Test
    fun mainSourcesDoNotContainBannedHigherApiSymbols() {
        val mainDir = locateAndroidAppMainDir()
        val javaDir = File(mainDir, "java")
        assertTrue("Expected android/app/src/main/java at ${javaDir.absolutePath}", javaDir.isDirectory)

        val sourceFiles = javaDir.walkTopDown()
            .filter { it.isFile && (it.extension == "kt" || it.extension == "java") }
            .toList()
        assertTrue("Expected at least 10 Android source files, found ${sourceFiles.size}", sourceFiles.size >= 10)

        val bannedCodePatterns = listOf(
            "BigInteger.TWO (API 33+)" to Regex("""\bBigInteger\s*\.\s*TWO\b"""),
            "java.util.Base64 (API 26+)" to Regex("""\bjava\s*\.\s*util\s*\.\s*Base64\b"""),
        )

        val violations = ArrayList<String>()
        for (file in sourceFiles) {
            val stripped = stripComments(file.readText(StandardCharsets.UTF_8))
            for ((label, regex) in bannedCodePatterns) {
                if (regex.containsMatchIn(stripped)) {
                    violations.add("${file.name}: banned $label")
                }
            }
        }
        assertTrue("Found banned API > 24 symbols in android/app/src/main:\n${violations.joinToString("\n")}", violations.isEmpty())

        val baseStyles = File(mainDir, "res/values/styles.xml")
        assertTrue("Expected base styles.xml at ${baseStyles.absolutePath}", baseStyles.isFile)
        val baseStylesText = baseStyles.readText(StandardCharsets.UTF_8)
        assertFalse(
            "android:windowLayoutInDisplayCutoutMode must reside in values-v28+ instead of base values/styles.xml",
            baseStylesText.contains("windowLayoutInDisplayCutoutMode"),
        )
    }

    private fun locateAndroidAppMainDir(): File {
        val cwd = File(System.getProperty("user.dir") ?: ".")
        val candidates = listOf(
            File(cwd, "src/main"),
            File(cwd, "app/src/main"),
            File(cwd, "android/app/src/main"),
        )
        return candidates.firstOrNull { File(it, "java").isDirectory }
            ?: error("Could not locate android/app/src/main from working dir ${cwd.absolutePath}")
    }

    private fun stripComments(source: String): String {
        val withoutBlockComments = source.replace(Regex("""/\*[\s\S]*?\*/"""), "")
        return withoutBlockComments.replace(Regex("""//[^\n]*"""), "")
    }
}
