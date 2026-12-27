package top.izuna.foliamajor.android

// 覆盖边缘手势排除矩形规划器（密度换算、边界裁剪、优先级排序、每侧 200dp 预算分配、去重与清理）的纯 Kotlin JVM 单元测试。
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.atomic.AtomicInteger

class SystemGestureExclusionStateTest {

    private class ImmediatePluginCall(
        methodName: String,
        data: JSObject = JSObject(),
    ) : PluginCall(null, "FoliaAndroid", "cb-gesture-exclusion", methodName, data) {
        val resolveCount = AtomicInteger(0)

        override fun resolve() {
            resolveCount.incrementAndGet()
        }

        override fun resolve(data: JSObject?) {
            resolveCount.incrementAndGet()
        }
    }

    @Test
    fun convertsCssPixelsToPhysicalPixelsAndClampsToViewBounds() {
        val density = 3f
        val viewWidthPx = 1080 // 360dp
        val viewHeightPx = 2400 // 800dp

        val planned = SystemGestureExclusionPlanner.plan(
            cssRects = listOf(
                // Extends slightly outside left/right/bottom bounds; should clamp cleanly to [0..1080] x [0..2400].
                CssExclusionRect(left = -10.0, top = 760.0, right = 380.0, bottom = 820.0, priority = 100),
            ),
            viewWidthPx = viewWidthPx,
            viewHeightPx = viewHeightPx,
            density = density,
        )

        assertEquals(listOf(ExclusionRectPx(left = 0, top = 2280, right = 1080, bottom = 2400)), planned)
    }

    @Test
    fun filtersInvalidOffscreenAndCenterOnlyRects() {
        val density = 2f
        val viewWidthPx = 720 // 360dp, edgeZone = 96px (48dp)
        val viewHeightPx = 1600 // 800dp

        val planned = SystemGestureExclusionPlanner.plan(
            cssRects = listOf(
                CssExclusionRect(Double.NaN, 10.0, 100.0, 50.0, priority = 100),
                CssExclusionRect(0.0, 10.0, 0.0, 50.0, priority = 100),
                CssExclusionRect(0.0, 50.0, 100.0, 10.0, priority = 100),
                // Completely offscreen
                CssExclusionRect(0.0, 900.0, 360.0, 950.0, priority = 100),
                // Center-only rect (100dp..260dp) does not touch left (<48dp) or right (>312dp) edge
                CssExclusionRect(100.0, 200.0, 260.0, 260.0, priority = 100),
            ),
            viewWidthPx = viewWidthPx,
            viewHeightPx = viewHeightPx,
            density = density,
        )

        assertTrue("Invalid, offscreen, and center-only rects must be filtered out", planned.isEmpty())
    }

    @Test
    fun prioritizesHigherPriorityRectsAndEnforcesPerSide200dpBudget() {
        val density = 3f
        val viewWidthPx = 1080 // 360dp
        val viewHeightPx = 2400 // 800dp
        val maxSidePx = 200 * 3 // 600px

        // Low-priority full-screen poster wall (800dp) + medium carousel (120dp) + high-priority scrubber (48dp)
        val planned = SystemGestureExclusionPlanner.plan(
            cssRects = listOf(
                CssExclusionRect(left = 0.0, top = 0.0, right = 360.0, bottom = 800.0, priority = 20),
                CssExclusionRect(left = 0.0, top = 200.0, right = 360.0, bottom = 320.0, priority = 50),
                CssExclusionRect(left = 0.0, top = 680.0, right = 360.0, bottom = 728.0, priority = 100),
            ),
            viewWidthPx = viewWidthPx,
            viewHeightPx = viewHeightPx,
            density = density,
        )

        assertEquals(3, planned.size)
        // 1st: Scrubber (priority 100) gets full 48dp = 144px
        assertEquals(ExclusionRectPx(0, 2040, 1080, 2184), planned[0])
        assertEquals(144, planned[0].height)

        // 2nd: Carousel row (priority 50) gets full 120dp = 360px
        assertEquals(ExclusionRectPx(0, 600, 1080, 960), planned[1])
        assertEquals(360, planned[1].height)

        // 3rd: Poster wall (priority 20) gets remaining 32dp = 96px, center-cropped around 400dp (1200px)
        assertEquals(96, planned[2].height)
        assertEquals(1152, planned[2].top)
        assertEquals(1248, planned[2].bottom)

        // Total height touching left & right edges must not exceed 200dp (600px).
        val totalHeight = planned.sumOf { it.height }
        assertEquals(maxSidePx, totalHeight)
    }

    @Test
    fun allocatesLeftAndRight200dpBudgetsIndependentlyAndSplitsFullWidthWhenOneSideExhausted() {
        val density = 2f
        val viewWidthPx = 800 // 400dp, edgeZone = 96px (48dp)
        val viewHeightPx = 1600 // 800dp
        val maxSidePx = 200 * 2 // 400px

        val planned = SystemGestureExclusionPlanner.plan(
            cssRects = listOf(
                // Left-only rect consuming full 200dp on left edge (priority 100)
                CssExclusionRect(left = 0.0, top = 100.0, right = 40.0, bottom = 300.0, priority = 100),
                // Full-width rect (priority 50): left budget is 0, right budget still has 200dp -> right edge band only
                CssExclusionRect(left = 0.0, top = 400.0, right = 400.0, bottom = 500.0, priority = 50),
                // Right-only rect (priority 10): right budget has 100dp remaining -> trimmed from 150dp to 100dp
                CssExclusionRect(left = 360.0, top = 550.0, right = 400.0, bottom = 700.0, priority = 10),
            ),
            viewWidthPx = viewWidthPx,
            viewHeightPx = viewHeightPx,
            density = density,
        )

        assertEquals(3, planned.size)
        // Left-only full 200dp (400px)
        assertEquals(ExclusionRectPx(0, 200, 80, 600), planned[0])
        // Right edge band from full-width rect: [800 - 96, 800] x [800, 1000] (200px height)
        assertEquals(ExclusionRectPx(704, 800, 800, 1000), planned[1])
        // Right-only trimmed to remaining 100dp (200px), center-cropped inside [1100, 1400]
        assertEquals(ExclusionRectPx(720, 1150, 800, 1350), planned[2])

        val edgeZonePx = (SystemGestureExclusionPlanner.EDGE_ZONE_DP * density).toInt()
        val leftSum = planned.filter { it.left < edgeZonePx }.sumOf { it.height }
        val rightSum = planned.filter { it.right > viewWidthPx - edgeZonePx }.sumOf { it.height }
        assertTrue("Left edge sum ($leftSum) must be <= $maxSidePx", leftSum <= maxSidePx)
        assertTrue("Right edge sum ($rightSum) must be <= $maxSidePx", rightSum <= maxSidePx)
    }

    @Test
    fun trackerDeduplicatesAndClearsCleanly() {
        val tracker = SystemGestureExclusionTracker()
        assertTrue(tracker.current().isEmpty())
        assertFalse("Clearing empty tracker is a no-op", tracker.clear())

        val rectsA = listOf(ExclusionRectPx(0, 100, 1080, 244))
        assertTrue(tracker.update(rectsA))
        assertEquals(rectsA, tracker.current())

        // Identical list is deduplicated.
        assertFalse(tracker.update(listOf(ExclusionRectPx(0, 100, 1080, 244))))

        // Clearing non-empty tracker succeeds once, then becomes a no-op.
        assertTrue(tracker.clear())
        assertTrue(tracker.current().isEmpty())
        assertFalse(tracker.clear())

        // After clear(), resubmitting the exact same physical rects returns true again.
        assertTrue(tracker.update(listOf(ExclusionRectPx(0, 100, 1080, 244))))
        assertEquals(rectsA, tracker.current())
    }

    @Test
    fun buildWebResyncScriptDispatchesExpectedCustomEvent() {
        assertEquals("folia-android-gesture-exclusion-resync", SystemGestureExclusionPlanner.WEB_RESYNC_EVENT_NAME)
        val script = SystemGestureExclusionPlanner.buildWebResyncScript()
        assertTrue(script.contains("window.dispatchEvent"))
        assertTrue(script.contains("CustomEvent('folia-android-gesture-exclusion-resync')"))
    }

    @Test
    fun mainActivityResyncDispatchRespectsApi29AndPageLoadedGuards() {
        val unsafeClass = Class.forName("sun.misc.Unsafe")
        val unsafe = unsafeClass.getDeclaredField("theUnsafe").apply { isAccessible = true }.get(null)
        @Suppress("UNCHECKED_CAST")
        val activity = unsafeClass.getMethod("allocateInstance", Class::class.java)
            .invoke(unsafe, MainActivity::class.java) as MainActivity

        var dispatchCount = 0
        activity.gestureExclusionResyncDispatcher = { dispatchCount += 1 }

        // Below API 29: always skipped even when page is loaded.
        activity.webViewPageLoaded = true
        for (api in listOf(24, 28)) {
            activity.sdkIntProvider = { api }
            assertFalse("API $api must skip gesture exclusion resync", activity.dispatchGestureExclusionResyncToWebView())
        }
        assertEquals(0, dispatchCount)

        // API 29+ before page load: skipped so script is never injected into an unloaded WebView.
        activity.sdkIntProvider = { 29 }
        activity.webViewPageLoaded = false
        assertFalse(activity.dispatchGestureExclusionResyncToWebView())
        assertEquals(0, dispatchCount)

        // API 29+ with loaded page: dispatches resync event to WebView.
        activity.webViewPageLoaded = true
        for (api in listOf(29, 34, 35)) {
            activity.sdkIntProvider = { api }
            assertTrue("API $api must dispatch gesture exclusion resync", activity.dispatchGestureExclusionResyncToWebView())
        }
        assertEquals(3, dispatchCount)
    }

    @Test
    fun pluginParsesAndRoutesGestureExclusionRectsSafely() {
        val captured = mutableListOf<List<CssExclusionRect>>()
        val plugin = FoliaAndroidPlugin().apply {
            setGestureExclusionRectsOverride = { rects -> captured.add(rects) }
        }

        val rectsArray = JSArray().apply {
            put(
                JSObject().apply {
                    put("left", 0)
                    put("top", 600)
                    put("right", 360)
                    put("bottom", 644)
                    put("priority", 100)
                },
            )
            // Malformed item without numeric bounds should be skipped safely.
            put(JSObject().apply { put("left", "invalid") })
        }

        val call = ImmediatePluginCall(
            "setGestureExclusionRects",
            JSObject().apply { put("rects", rectsArray) },
        )
        plugin.setGestureExclusionRects(call)
        assertEquals(1, call.resolveCount.get())
        assertEquals(1, captured.size)
        assertEquals(
            listOf(CssExclusionRect(0.0, 600.0, 360.0, 644.0, 100)),
            captured[0],
        )

        // Empty / missing rects array clears safely.
        val clearCall = ImmediatePluginCall("setGestureExclusionRects")
        plugin.setGestureExclusionRects(clearCall)
        assertEquals(1, clearCall.resolveCount.get())
        assertEquals(emptyList<CssExclusionRect>(), captured[1])

        plugin.aiExecutor.shutdownNow()
        plugin.pluginIoExecutor.shutdownNow()
        plugin.stagedExportExecutor.shutdownNow()
    }
}
