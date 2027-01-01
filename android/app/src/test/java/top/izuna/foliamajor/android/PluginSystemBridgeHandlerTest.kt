package top.izuna.foliamajor.android

import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList

// PluginSystemBridgeHandler 纯 JVM 单元测试：覆盖手势排除区解析过滤、后台状态事件派发与外部 Intent 载荷序列化。
class PluginSystemBridgeHandlerTest {

    private data class DispatchedEvent(
        val eventName: String,
        val payload: JSObject,
        val retainUntilConsumed: Boolean,
    )

    private class NonFiniteRectJsonObject(
        private val overrides: Map<String, Double>,
    ) : JSONObject() {
        override fun optDouble(name: String?, fallback: Double): Double =
            (if (name != null) overrides[name] else null) ?: super.optDouble(name, fallback)
    }

    private fun newRuntime(events: CopyOnWriteArrayList<DispatchedEvent>): PluginBridgeRuntime = PluginBridgeRuntime(
        notifyListenersInvoker = { eventName, payload, retain ->
            events.add(DispatchedEvent(eventName, payload, retain))
        },
        warnLogger = { _, _ -> },
        errorLogger = { _, _ -> },
    ).apply {
        isOnMainThreadOverride = { true }
        mainThreadPosterOverride = { it.run() }
    }

    @Test
    fun parseCssExclusionRectsFiltersInvalidEntriesAndDefaultsPriority() {
        assertTrue(PluginSystemBridgeHandler.parseCssExclusionRects(null).isEmpty())
        assertTrue(PluginSystemBridgeHandler.parseCssExclusionRects(JSArray()).isEmpty())

        val raw = JSArray().apply {
            put("not-an-object")
            put(42)
            put(JSONObject.NULL)
            put(
                JSONObject().apply {
                    put("left", 10.0)
                    put("top", 20.0)
                    put("right", 30.0)
                    // Missing bottom -> NaN fallback
                },
            )
            put(
                NonFiniteRectJsonObject(
                    mapOf("left" to Double.NaN, "top" to 1.0, "right" to 2.0, "bottom" to 3.0),
                ),
            )
            put(
                NonFiniteRectJsonObject(
                    mapOf("left" to 1.0, "top" to Double.POSITIVE_INFINITY, "right" to 2.0, "bottom" to 3.0),
                ),
            )
            put(
                NonFiniteRectJsonObject(
                    mapOf("left" to 1.0, "top" to 2.0, "right" to Double.NEGATIVE_INFINITY, "bottom" to 3.0),
                ),
            )
            put(
                JSONObject().apply {
                    put("left", 1.5)
                    put("top", 2.5)
                    put("right", 100.5)
                    put("bottom", 200.5)
                    // Omitted priority -> defaults to 0
                },
            )
            put(
                JSONObject().apply {
                    put("left", 10.0)
                    put("top", 20.0)
                    put("right", 300.0)
                    put("bottom", 400.0)
                    put("priority", 75)
                },
            )
        }

        val parsed = PluginSystemBridgeHandler.parseCssExclusionRects(raw)
        assertEquals(2, parsed.size)
        assertEquals(
            CssExclusionRect(left = 1.5, top = 2.5, right = 100.5, bottom = 200.5, priority = 0),
            parsed[0],
        )
        assertEquals(
            CssExclusionRect(left = 10.0, top = 20.0, right = 300.0, bottom = 400.0, priority = 75),
            parsed[1],
        )
    }

    @Test
    fun emitBackgroundStateDispatchesEventAndSuppressesWhenDestroyed() {
        val events = CopyOnWriteArrayList<DispatchedEvent>()
        val runtime = newRuntime(events)
        val handler = PluginSystemBridgeHandler(runtime = runtime)
        try {
            assertEquals(
                "(function(){window.dispatchEvent(new CustomEvent('folia-android-background',{detail:{\"background\":true}}));})();",
                PluginSystemBridgeHandler.buildBackgroundStateDispatchScript(true),
            )
            assertEquals(
                "(function(){window.dispatchEvent(new CustomEvent('folia-android-background',{detail:{\"background\":false}}));})();",
                PluginSystemBridgeHandler.buildBackgroundStateDispatchScript(false),
            )

            handler.emitBackgroundState(true)
            handler.emitBackgroundState(false)

            assertEquals(2, events.size)
            assertEquals("appBackgroundChanged", events[0].eventName)
            assertTrue(events[0].payload.getBoolean("background"))
            assertFalse(events[0].retainUntilConsumed)

            assertEquals("appBackgroundChanged", events[1].eventName)
            assertFalse(events[1].payload.getBoolean("background"))
            assertFalse(events[1].retainUntilConsumed)

            runtime.isDestroyed.set(true)
            handler.emitBackgroundState(true)
            assertEquals("Destroyed runtime must suppress background state dispatch", 2, events.size)
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun buildExternalIntentPayloadSerializesFullAudioFieldsAndAudioItems() {
        val runtime = newRuntime(CopyOnWriteArrayList())
        val handler = PluginSystemBridgeHandler(runtime = runtime)
        try {
            val fullIntent = ExternalIntentPayload(
                seq = 12L,
                kind = "audio",
                action = "android.intent.action.VIEW",
                audioUri = "content://media/external/audio/1",
                audioProxyUrl = "http://127.0.0.1:43210/audio/1",
                mimeType = "audio/flac",
                displayName = "01 - Track.flac",
                durationMs = 245_000L,
                fileSize = 32_000_000L,
                title = "Track One",
                artist = "Artist A",
                album = "Album X",
                hasEmbeddedCover = true,
                audioItems = listOf(
                    ExternalAudioIntentItem(
                        audioUri = "content://media/external/audio/1",
                        audioProxyUrl = "http://127.0.0.1:43210/audio/1",
                        mimeType = "audio/flac",
                        displayName = "01.flac",
                        durationMs = 245_000L,
                        fileSize = 32_000_000L,
                        title = "Track One",
                        artist = "Artist A",
                        album = "Album X",
                        hasEmbeddedCover = true,
                    ),
                    ExternalAudioIntentItem(
                        audioUri = "content://media/external/audio/2",
                        audioProxyUrl = "http://127.0.0.1:43210/audio/2",
                        mimeType = "audio/mpeg",
                        displayName = "02.mp3",
                        durationMs = 180_000L,
                        fileSize = 5_000_000L,
                        hasEmbeddedCover = false,
                    ),
                ),
                skippedCount = 3,
                reason = "unsupported-mime",
            )

            val payload = handler.buildExternalIntentPayload(fullIntent)
            assertEquals(12L, payload.getLong("seq"))
            assertEquals("audio", payload.getString("kind"))
            assertEquals("content://media/external/audio/1", payload.getString("audioUri"))
            assertEquals("http://127.0.0.1:43210/audio/1", payload.getString("audioProxyUrl"))
            assertEquals("audio/flac", payload.getString("mimeType"))
            assertEquals("01 - Track.flac", payload.getString("displayName"))
            assertEquals(245_000L, payload.getLong("durationMs"))
            assertEquals(32_000_000L, payload.getLong("fileSize"))
            assertEquals("Track One", payload.getString("title"))
            assertEquals("Artist A", payload.getString("artist"))
            assertEquals("Album X", payload.getString("album"))
            assertTrue(payload.getBoolean("hasEmbeddedCover"))
            assertEquals(3, payload.getInt("skippedCount"))
            assertEquals("unsupported-mime", payload.getString("reason"))

            val items = payload.getJSONArray("audioItems")
            assertEquals(2, items.length())
            assertEquals("Track One", items.getJSONObject(0).getString("title"))
            assertEquals("Artist A", items.getJSONObject(0).getString("artist"))
            assertEquals("Album X", items.getJSONObject(0).getString("album"))
            assertTrue(items.getJSONObject(0).getBoolean("hasEmbeddedCover"))

            val secondItem = items.getJSONObject(1)
            assertEquals("02.mp3", secondItem.getString("displayName"))
            assertFalse(secondItem.has("title"))
            assertFalse(secondItem.has("artist"))
            assertFalse(secondItem.has("album"))
            assertFalse(secondItem.getBoolean("hasEmbeddedCover"))
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun buildExternalIntentPayloadOmitsEmptyAudioItemsAndNonPositiveSkippedCount() {
        val runtime = newRuntime(CopyOnWriteArrayList())
        val handler = PluginSystemBridgeHandler(runtime = runtime)
        try {
            val emptyAndZero = handler.buildExternalIntentPayload(
                ExternalIntentPayload(
                    seq = 13L,
                    kind = "audio",
                    audioItems = emptyList(),
                    skippedCount = 0,
                ),
            )
            assertFalse(emptyAndZero.has("audioItems"))
            assertFalse(emptyAndZero.has("skippedCount"))

            val negativeSkipped = handler.buildExternalIntentPayload(
                ExternalIntentPayload(
                    seq = 14L,
                    kind = "audio",
                    skippedCount = -2,
                ),
            )
            assertFalse(negativeSkipped.has("skippedCount"))
        } finally {
            runtime.shutdownExecutors()
        }
    }
}
