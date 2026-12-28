package top.izuna.foliamajor.android

// FoliaBridgeWebViewClient 页面生命周期回调分发契约与 502 代理错误响应头契约的 JVM 单元测试。
import android.graphics.Bitmap
import android.webkit.WebView
import com.getcapacitor.Bridge
import okhttp3.OkHttpClient
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import top.izuna.foliamajor.android.netease.NeteaseBridge
import java.nio.charset.StandardCharsets

class FoliaBridgeWebViewClientTest {

    @Suppress("UNCHECKED_CAST")
    private fun <T> allocateJvmStub(clazz: Class<T>): T {
        val unsafeClass = Class.forName("sun.misc.Unsafe")
        val field = unsafeClass.getDeclaredField("theUnsafe")
        field.isAccessible = true
        val unsafe = field.get(null)
        val allocateInstance = unsafeClass.getMethod("allocateInstance", Class::class.java)
        return allocateInstance.invoke(unsafe, clazz) as T
    }

    @Test
    fun dispatchPageLifecycleCallbackRoutesEachEventToExactCallbackAndIgnoresNulls() {
        val events = mutableListOf<String>()

        FoliaBridgeWebViewClient.dispatchPageLifecycleCallback(
            event = PageLifecycleEvent.PAGE_STARTED,
            onPageReloadStarted = { events.add("started") },
            onPageCommitVisibleCallback = { events.add("commit_visible") },
            onPageReady = { events.add("ready") },
        )
        FoliaBridgeWebViewClient.dispatchPageLifecycleCallback(
            event = PageLifecycleEvent.PAGE_COMMIT_VISIBLE,
            onPageReloadStarted = { events.add("started") },
            onPageCommitVisibleCallback = { events.add("commit_visible") },
            onPageReady = { events.add("ready") },
        )
        FoliaBridgeWebViewClient.dispatchPageLifecycleCallback(
            event = PageLifecycleEvent.PAGE_FINISHED,
            onPageReloadStarted = { events.add("started") },
            onPageCommitVisibleCallback = { events.add("commit_visible") },
            onPageReady = { events.add("ready") },
        )

        assertEquals(listOf("started", "commit_visible", "ready"), events)

        // Null callbacks must be safe no-ops.
        FoliaBridgeWebViewClient.dispatchPageLifecycleCallback(event = PageLifecycleEvent.PAGE_STARTED)
        FoliaBridgeWebViewClient.dispatchPageLifecycleCallback(event = PageLifecycleEvent.PAGE_COMMIT_VISIBLE)
        FoliaBridgeWebViewClient.dispatchPageLifecycleCallback(event = PageLifecycleEvent.PAGE_FINISHED)
        assertEquals(listOf("started", "commit_visible", "ready"), events)
    }

    @Test
    fun pageLifecycleOverridesInvokeSuperThenCorrespondingCallbacksAndTolerateNullCallbacks() {
        val capacitorBridge = allocateJvmStub(Bridge::class.java)
        val webViewStub = allocateJvmStub(WebView::class.java)
        val neteaseBridge = NeteaseBridge(OkHttpClient())
        val events = mutableListOf<String>()

        val client = object : FoliaBridgeWebViewClient(
            bridge = capacitorBridge,
            neteaseBridge = neteaseBridge,
            onPageReloadStarted = { events.add("callback:reload_started") },
            onPageCommitVisibleCallback = { events.add("callback:commit_visible") },
            onPageReady = { events.add("callback:page_ready") },
        ) {
            override fun callSuperOnPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                events.add("super:started:$url")
            }

            override fun callSuperOnPageCommitVisible(view: WebView?, url: String?) {
                events.add("super:commit_visible:$url")
            }

            override fun callSuperOnPageFinished(view: WebView, url: String) {
                events.add("super:finished:$url")
            }
        }

        client.onPageStarted(webViewStub, "https://localhost/", null)
        client.onPageCommitVisible(webViewStub, "https://localhost/")
        client.onPageFinished(webViewStub, "https://localhost/")

        assertEquals(
            listOf(
                "super:started:https://localhost/",
                "callback:reload_started",
                "super:commit_visible:https://localhost/",
                "callback:commit_visible",
                "super:finished:https://localhost/",
                "callback:page_ready",
            ),
            events,
        )

        // Client constructed without optional callbacks must not throw on any page event.
        val silentEvents = mutableListOf<String>()
        val silentClient = object : FoliaBridgeWebViewClient(
            bridge = capacitorBridge,
            neteaseBridge = neteaseBridge,
        ) {
            override fun callSuperOnPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                silentEvents.add("super:started")
            }

            override fun callSuperOnPageCommitVisible(view: WebView?, url: String?) {
                silentEvents.add("super:commit_visible")
            }

            override fun callSuperOnPageFinished(view: WebView, url: String) {
                silentEvents.add("super:finished")
            }
        }

        silentClient.onPageStarted(null, "https://localhost/", null)
        silentClient.onPageCommitVisible(null, "https://localhost/")
        silentClient.onPageFinished(webViewStub, "https://localhost/")

        assertEquals(listOf("super:started", "super:commit_visible", "super:finished"), silentEvents)
    }

    @Test
    fun buildProxyErrorResponseReturns502JsonWithNoStoreAndLocalCorsHeaders() {
        val response = FoliaBridgeWebViewClient.buildProxyErrorResponse(
            IllegalStateException("proxy stream broke"),
        )

        assertEquals(502, response.statusCode)
        assertEquals("Bad Gateway", response.reasonPhrase)
        assertEquals("application/json", response.mimeType)
        assertEquals("utf-8", response.encoding)

        val bodyJson = JSONObject(String(response.body, StandardCharsets.UTF_8))
        assertEquals(502, bodyJson.getInt("code"))
        assertEquals("IllegalStateException", bodyJson.getString("msg"))

        assertEquals(
            mapOf(
                "Cache-Control" to "no-store",
                "Access-Control-Allow-Origin" to "https://localhost",
                "Access-Control-Allow-Credentials" to "true",
            ),
            response.headers,
        )
    }

    @Test
    fun isBackgroundCoverRequestParsesQueryAndHeaderMarkers() {
        assertEquals(false, FoliaBridgeWebViewClient.isBackgroundCoverRequest("url=https%3A%2F%2Fp1.music.126.net%2Fa.jpg", null))
        assertEquals(true, FoliaBridgeWebViewClient.isBackgroundCoverRequest("url=https%3A%2F%2Fp1.music.126.net%2Fa.jpg&bg=1", null))
        assertEquals(true, FoliaBridgeWebViewClient.isBackgroundCoverRequest("url=https%3A%2F%2Fp1.music.126.net%2Fa.jpg&bg=true", null))
        assertEquals(true, FoliaBridgeWebViewClient.isBackgroundCoverRequest("url=https%3A%2F%2Fp1.music.126.net%2Fa.jpg&priority=low", null))
        assertEquals(
            true,
            FoliaBridgeWebViewClient.isBackgroundCoverRequest(
                "url=https%3A%2F%2Fp1.music.126.net%2Fa.jpg",
                mapOf("x-folia-cover-priority" to "low"),
            ),
        )
        assertEquals(
            false,
            FoliaBridgeWebViewClient.isBackgroundCoverRequest(
                "url=https%3A%2F%2Fp1.music.126.net%2Fa.jpg",
                mapOf("X-Folia-Cover-Priority" to "high"),
            ),
        )
    }
}
