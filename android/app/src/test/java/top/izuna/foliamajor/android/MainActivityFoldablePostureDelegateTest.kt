package top.izuna.foliamajor.android

// MainActivityFoldablePostureDelegate 的纯 JVM 单元测试：覆盖监听器注册/注销异常日志、重投影与页面重载重放。
import android.graphics.Rect
import androidx.core.util.Consumer
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowLayoutInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MainActivityFoldablePostureDelegateTest {

    private data class RecordedLog(
        val level: String,
        val tag: String,
        val message: String,
        val error: Throwable,
    )

    @Test
    fun registerListenerFailureLogsWarnAndKeepsUnregisteredState() {
        val logs = mutableListOf<RecordedLog>()
        val delegate = MainActivityFoldablePostureDelegate(
            webViewProvider = { null },
            decorViewProvider = { null },
            densityProvider = { 2f },
            registerWindowLayoutListener = { throw IllegalStateException("window tracker unavailable") },
            unregisterWindowLayoutListener = {},
            pushStateToWebView = {},
            logWarn = { tag, msg, err -> logs.add(RecordedLog("W", tag, msg, err)) },
            logDebug = { tag, msg, err -> logs.add(RecordedLog("D", tag, msg, err)) },
        )

        delegate.registerListener()

        assertFalse(delegate.isWindowLayoutListenerRegistered)
        assertEquals(1, logs.size)
        assertEquals("W", logs.first().level)
        assertEquals(MainActivityFoldablePostureDelegate.TAG, logs.first().tag)
        assertTrue(logs.first().message.contains("registerListener"))
    }

    @Test
    fun unregisterListenerFailureLogsDebugAndStopsCoordinator() {
        val logs = mutableListOf<RecordedLog>()
        val coordinator = FoldablePostureReprojectionCoordinator()
        var registeredConsumer: Consumer<WindowLayoutInfo>? = null

        val delegate = MainActivityFoldablePostureDelegate(
            coordinator = coordinator,
            webViewProvider = { null },
            decorViewProvider = { null },
            densityProvider = { 2f },
            registerWindowLayoutListener = { consumer -> registeredConsumer = consumer },
            unregisterWindowLayoutListener = { throw IllegalArgumentException("listener already removed") },
            pushStateToWebView = {},
            logWarn = { tag, msg, err -> logs.add(RecordedLog("W", tag, msg, err)) },
            logDebug = { tag, msg, err -> logs.add(RecordedLog("D", tag, msg, err)) },
        )

        delegate.registerListener()
        assertTrue(delegate.isWindowLayoutListenerRegistered)
        assertTrue(registeredConsumer != null)

        // Seed deferred state to verify unregisterListener stops coordinator cleanly.
        coordinator.onFeaturesChanged(
            features = listOf(
                FoldFeatureSample(
                    leftPx = 0,
                    topPx = 900,
                    rightPx = 1800,
                    bottomPx = 920,
                    state = FoldFeatureState.HALF_OPENED,
                    orientation = FoldOrientation.HORIZONTAL,
                    isSeparating = true,
                ),
            ),
            leftInWindowPx = 0,
            topInWindowPx = 0,
            widthPx = 0,
            heightPx = 0,
            density = 2f,
        )
        assertTrue(coordinator.isPendingReprojection())

        delegate.unregisterListener()

        assertFalse(delegate.isWindowLayoutListenerRegistered)
        assertFalse(delegate.isLayoutChangeListenerRegistered)
        assertFalse(coordinator.isPendingReprojection())
        assertEquals(1, logs.size)
        assertEquals("D", logs.first().level)
        assertTrue(logs.first().message.contains("unregisterListener"))
    }

    @Test
    fun handleWindowLayoutInfoMapsFoldingFeatureAndReplaysOnPageReady() {
        val pushed = mutableListOf<FoldablePostureState>()
        val coordinator = FoldablePostureReprojectionCoordinator()
        val fakeFeature = object : FoldingFeature {
            override val bounds: Rect = Rect().apply {
                left = 0
                top = 1080
                right = 2208
                bottom = 1128
            }
            override val isSeparating: Boolean = true
            override val occlusionType: FoldingFeature.OcclusionType = FoldingFeature.OcclusionType.FULL
            override val orientation: FoldingFeature.Orientation = FoldingFeature.Orientation.HORIZONTAL
            override val state: FoldingFeature.State = FoldingFeature.State.HALF_OPENED
        }

        var viewport = intArrayOf(0, 0, 0, 0)
        val delegate = MainActivityFoldablePostureDelegate(
            coordinator = coordinator,
            webViewProvider = { null },
            decorViewProvider = { null },
            densityProvider = { 2f },
            registerWindowLayoutListener = {},
            unregisterWindowLayoutListener = {},
            pushStateToWebView = { pushed.add(it) },
            viewportMetricsOverride = { viewport },
        )

        // With 0x0 viewport, handleWindowLayoutInfo defers projection.
        delegate.handleWindowLayoutInfo(WindowLayoutInfo(listOf(fakeFeature)))
        assertTrue(coordinator.isPendingReprojection())
        assertTrue(pushed.isEmpty())

        // Once real layout dimensions arrive, reproject() resolves TABLETOP and pushes to WebView.
        viewport = intArrayOf(0, 0, 2208, 1800)
        delegate.reproject()
        assertEquals(FoldPosture.TABLETOP, delegate.currentState().posture)
        assertEquals(1, pushed.size)
        assertEquals(FoldPosture.TABLETOP, pushed.first().posture)

        // onPageReady replays current posture state to WebView.
        delegate.onPageReady()
        assertEquals(2, pushed.size)
        assertEquals(FoldPosture.TABLETOP, pushed.last().posture)
    }
}
