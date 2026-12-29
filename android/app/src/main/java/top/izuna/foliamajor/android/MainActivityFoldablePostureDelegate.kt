package top.izuna.foliamajor.android

// MainActivity 的折叠屏姿态监听、布局变化重投影与 WebView 同步宿主委托。
import android.app.Activity
import android.util.Log
import android.view.View
import android.webkit.WebView
import androidx.core.content.ContextCompat
import androidx.core.util.Consumer
import androidx.window.java.layout.WindowInfoTrackerCallbackAdapter
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import androidx.window.layout.WindowLayoutInfo

internal class MainActivityFoldablePostureDelegate(
    private val coordinator: FoldablePostureReprojectionCoordinator = FoldablePostureReprojectionCoordinator(),
    private val webViewProvider: () -> View?,
    private val decorViewProvider: () -> View?,
    private val densityProvider: () -> Float,
    private val registerWindowLayoutListener: (Consumer<WindowLayoutInfo>) -> Unit,
    private val unregisterWindowLayoutListener: (Consumer<WindowLayoutInfo>) -> Unit,
    private val pushStateToWebView: (FoldablePostureState) -> Unit,
    private val viewportMetricsOverride: (() -> IntArray)? = null,
    private val logWarn: (tag: String, message: String, error: Throwable) -> Unit = { tag, msg, err ->
        Log.w(tag, msg, err)
    },
    private val logDebug: (tag: String, message: String, error: Throwable) -> Unit = { tag, msg, err ->
        Log.d(tag, msg, err)
    },
) {
    companion object {
        internal const val TAG = "FoliaFoldableHost"

        fun createForHost(
            activity: Activity,
            webViewProvider: () -> WebView?,
        ): MainActivityFoldablePostureDelegate {
            var adapter: WindowInfoTrackerCallbackAdapter? = null
            return MainActivityFoldablePostureDelegate(
                webViewProvider = webViewProvider,
                decorViewProvider = { activity.window?.decorView },
                densityProvider = { activity.resources.displayMetrics.density },
                registerWindowLayoutListener = { consumer ->
                    val currentAdapter = adapter
                        ?: WindowInfoTrackerCallbackAdapter(WindowInfoTracker.getOrCreate(activity)).also {
                            adapter = it
                        }
                    currentAdapter.addWindowLayoutInfoListener(
                        activity,
                        ContextCompat.getMainExecutor(activity),
                        consumer,
                    )
                },
                unregisterWindowLayoutListener = { consumer ->
                    adapter?.removeWindowLayoutInfoListener(consumer)
                },
                pushStateToWebView = { state ->
                    val webView = webViewProvider()
                    if (webView != null) {
                        val js = FoldablePostureState.buildWebSyncScript(state)
                        webView.post { webView.evaluateJavascript(js, null) }
                    }
                },
            )
        }
    }

    private var windowLayoutInfoConsumer: Consumer<WindowLayoutInfo>? = null
    private var foldableLayoutChangeListener: View.OnLayoutChangeListener? = null
    private var foldableObservedWebView: View? = null
    private var foldableObservedDecorView: View? = null

    internal val isWindowLayoutListenerRegistered: Boolean
        get() = windowLayoutInfoConsumer != null

    internal val isLayoutChangeListenerRegistered: Boolean
        get() = foldableLayoutChangeListener != null

    fun currentState(): FoldablePostureState = coordinator.snapshot()

    fun registerListener() {
        if (windowLayoutInfoConsumer == null) {
            val consumer = Consumer<WindowLayoutInfo> { layoutInfo ->
                handleWindowLayoutInfo(layoutInfo)
            }
            try {
                registerWindowLayoutListener(consumer)
                windowLayoutInfoConsumer = consumer
            } catch (e: Exception) {
                windowLayoutInfoConsumer = null
                logWarn(TAG, "[registerListener] Failed to register WindowLayoutInfo listener", e)
            }
        }
        if (foldableLayoutChangeListener == null) {
            val listener = View.OnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
                reproject()
            }
            foldableLayoutChangeListener = listener
            val webView = webViewProvider()
            if (webView != null) {
                webView.addOnLayoutChangeListener(listener)
                foldableObservedWebView = webView
            }
            val decorView = decorViewProvider()
            if (decorView != null && decorView !== webView) {
                decorView.addOnLayoutChangeListener(listener)
                foldableObservedDecorView = decorView
            }
        }
    }

    fun unregisterListener() {
        val consumer = windowLayoutInfoConsumer
        if (consumer != null) {
            windowLayoutInfoConsumer = null
            try {
                unregisterWindowLayoutListener(consumer)
            } catch (e: Exception) {
                logDebug(TAG, "[unregisterListener] Failed to unregister WindowLayoutInfo listener during cleanup", e)
            }
        }
        val listener = foldableLayoutChangeListener
        if (listener != null) {
            foldableLayoutChangeListener = null
            try {
                foldableObservedWebView?.removeOnLayoutChangeListener(listener)
            } catch (e: Exception) {
                logDebug(TAG, "[unregisterListener] Failed to detach WebView layout change listener", e)
            }
            try {
                foldableObservedDecorView?.removeOnLayoutChangeListener(listener)
            } catch (e: Exception) {
                logDebug(TAG, "[unregisterListener] Failed to detach DecorView layout change listener", e)
            }
            foldableObservedWebView = null
            foldableObservedDecorView = null
        }
        coordinator.onListenerStopped()
    }

    fun onStart() {
        registerListener()
        consumePendingSyncAndPush()
    }

    fun onPageReady() {
        coordinator.markPageReloaded()
        reproject()
        consumePendingSyncAndPush()
    }

    fun consumePendingSyncAndPush() {
        coordinator.consumePendingSync()?.let(pushStateToWebView)
    }

    private fun resolveTargetView(): View? {
        val webView = webViewProvider()
        return if (webView != null && webView.width > 0 && webView.height > 0) {
            webView
        } else {
            decorViewProvider()
        }
    }

    private fun readViewportMetrics(): IntArray {
        viewportMetricsOverride?.let { return it() }
        val targetView = resolveTargetView()
        val targetWidth = targetView?.width ?: 0
        val targetHeight = targetView?.height ?: 0
        val loc = IntArray(2)
        targetView?.getLocationInWindow(loc)
        return intArrayOf(loc[0], loc[1], targetWidth, targetHeight)
    }

    fun reproject() {
        val metrics = readViewportMetrics()
        val density = densityProvider()
        coordinator.onLayoutMetricsChanged(
            leftInWindowPx = metrics[0],
            topInWindowPx = metrics[1],
            widthPx = metrics[2],
            heightPx = metrics[3],
            density = density,
        )?.let(pushStateToWebView)
    }

    internal fun handleWindowLayoutInfo(layoutInfo: WindowLayoutInfo) {
        val metrics = readViewportMetrics()
        val density = densityProvider()

        val samples = layoutInfo.displayFeatures
            .filterIsInstance<FoldingFeature>()
            .map { feature ->
                val bounds = feature.bounds
                FoldFeatureSample(
                    leftPx = bounds.left,
                    topPx = bounds.top,
                    rightPx = bounds.right,
                    bottomPx = bounds.bottom,
                    state = if (feature.state == FoldingFeature.State.HALF_OPENED) {
                        FoldFeatureState.HALF_OPENED
                    } else {
                        FoldFeatureState.FLAT
                    },
                    orientation = when (feature.orientation) {
                        FoldingFeature.Orientation.HORIZONTAL -> FoldOrientation.HORIZONTAL
                        FoldingFeature.Orientation.VERTICAL -> FoldOrientation.VERTICAL
                        else -> FoldOrientation.NONE
                    },
                    isSeparating = feature.isSeparating,
                    occlusionType = if (feature.occlusionType == FoldingFeature.OcclusionType.FULL) {
                        FoldOcclusionType.FULL
                    } else {
                        FoldOcclusionType.NONE
                    },
                )
            }

        coordinator.onFeaturesChanged(
            features = samples,
            leftInWindowPx = metrics[0],
            topInWindowPx = metrics[1],
            widthPx = metrics[2],
            heightPx = metrics[3],
            density = density,
        )?.let(pushStateToWebView)
    }
}
