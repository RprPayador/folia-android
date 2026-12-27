package top.izuna.foliamajor.android

import kotlin.math.roundToInt

/** Foldable device posture derived from Jetpack WindowManager FoldingFeature. */
enum class FoldPosture(val wireValue: String) {
    FLAT("flat"),
    TABLETOP("tabletop"),
    BOOK("book"),
}

/** Physical hinge orientation relative to the WebView viewport. */
enum class FoldOrientation(val wireValue: String) {
    NONE("none"),
    HORIZONTAL("horizontal"),
    VERTICAL("vertical"),
}

/** Whether the hinge physically occludes content pixels. */
enum class FoldOcclusionType(val wireValue: String) {
    NONE("none"),
    FULL("full"),
}

/** Pure Kotlin mirror of FoldingFeature.State so JVM unit tests run without Robolectric. */
enum class FoldFeatureState {
    FLAT,
    HALF_OPENED,
}

/** Fold bounding box expressed in CSS px (dp) relative to the WebView viewport. */
data class FoldBoundsDp(
    val left: Int,
    val top: Int,
    val right: Int,
    val bottom: Int,
) {
    val width: Int get() = (right - left).coerceAtLeast(0)
    val height: Int get() = (bottom - top).coerceAtLeast(0)

    companion object {
        val ZERO = FoldBoundsDp(left = 0, top = 0, right = 0, bottom = 0)
    }
}

/** Raw FoldingFeature sample in window physical pixels for pure Kotlin posture resolution. */
data class FoldFeatureSample(
    val leftPx: Int,
    val topPx: Int,
    val rightPx: Int,
    val bottomPx: Int,
    val state: FoldFeatureState,
    val orientation: FoldOrientation,
    val isSeparating: Boolean,
    val occlusionType: FoldOcclusionType = FoldOcclusionType.NONE,
)

/**
 * Snapshot of Android foldable posture and hinge geometry in WebView-relative CSS px.
 * Pure Kotlin model so JVM unit tests can verify posture classification, coordinate clamping,
 * deduplication, and idempotent WebView sync scripts directly.
 */
data class FoldablePostureState(
    val posture: FoldPosture,
    val orientation: FoldOrientation,
    val isSeparating: Boolean,
    val occlusionType: FoldOcclusionType = FoldOcclusionType.NONE,
    val bounds: FoldBoundsDp = FoldBoundsDp.ZERO,
) {
    val left: Int get() = bounds.left
    val top: Int get() = bounds.top
    val right: Int get() = bounds.right
    val bottom: Int get() = bounds.bottom
    val width: Int get() = bounds.width
    val height: Int get() = bounds.height

    companion object {
        val FLAT = FoldablePostureState(
            posture = FoldPosture.FLAT,
            orientation = FoldOrientation.NONE,
            isSeparating = false,
            occlusionType = FoldOcclusionType.NONE,
            bounds = FoldBoundsDp.ZERO,
        )

        /**
         * Resolves a single FoldingFeature's window-relative physical pixel bounds into a
         * WebView-relative CSS px snapshot, degrading cleanly to [FLAT] when non-separating/flat
         * or completely outside the WebView viewport.
         */
        fun fromFeaturePixels(
            featureLeftPx: Int,
            featureTopPx: Int,
            featureRightPx: Int,
            featureBottomPx: Int,
            webViewLeftInWindowPx: Int,
            webViewTopInWindowPx: Int,
            webViewWidthPx: Int,
            webViewHeightPx: Int,
            density: Float,
            state: FoldFeatureState,
            orientation: FoldOrientation,
            isSeparating: Boolean,
            occlusionType: FoldOcclusionType = FoldOcclusionType.NONE,
        ): FoldablePostureState {
            if (webViewWidthPx <= 0 || webViewHeightPx <= 0) {
                return FLAT
            }
            val isActivePosture = state == FoldFeatureState.HALF_OPENED || isSeparating
            if (!isActivePosture || orientation == FoldOrientation.NONE) {
                return FLAT
            }

            val posture = when (orientation) {
                FoldOrientation.HORIZONTAL -> FoldPosture.TABLETOP
                FoldOrientation.VERTICAL -> FoldPosture.BOOK
                FoldOrientation.NONE -> return FLAT
            }

            val rawLeft = minOf(featureLeftPx, featureRightPx) - webViewLeftInWindowPx
            val rawRight = maxOf(featureLeftPx, featureRightPx) - webViewLeftInWindowPx
            val rawTop = minOf(featureTopPx, featureBottomPx) - webViewTopInWindowPx
            val rawBottom = maxOf(featureTopPx, featureBottomPx) - webViewTopInWindowPx

            // A 0-thickness flexible fold (rawLeft == rawRight or rawTop == rawBottom) still splits
            // the viewport when it lies strictly inside the perpendicular axis and overlaps the span axis.
            val intersectsWebView = when (orientation) {
                FoldOrientation.HORIZONTAL ->
                    rawBottom > 0 && rawTop < webViewHeightPx && rawRight > 0 && rawLeft < webViewWidthPx
                FoldOrientation.VERTICAL ->
                    rawRight > 0 && rawLeft < webViewWidthPx && rawBottom > 0 && rawTop < webViewHeightPx
                FoldOrientation.NONE -> false
            }
            if (!intersectsWebView) {
                return FLAT
            }

            val clampedLeftPx = rawLeft.coerceIn(0, webViewWidthPx)
            val clampedTopPx = rawTop.coerceIn(0, webViewHeightPx)
            val clampedRightPx = rawRight.coerceIn(clampedLeftPx, webViewWidthPx)
            val clampedBottomPx = rawBottom.coerceIn(clampedTopPx, webViewHeightPx)

            val safeDensity = density.coerceAtLeast(1f)
            val leftDp = (clampedLeftPx / safeDensity).roundToInt()
            val topDp = (clampedTopPx / safeDensity).roundToInt()
            val rightDp = (clampedRightPx / safeDensity).roundToInt().coerceAtLeast(leftDp)
            val bottomDp = (clampedBottomPx / safeDensity).roundToInt().coerceAtLeast(topDp)

            return FoldablePostureState(
                posture = posture,
                orientation = orientation,
                isSeparating = isSeparating,
                occlusionType = occlusionType,
                bounds = FoldBoundsDp(
                    left = leftDp,
                    top = topDp,
                    right = rightDp,
                    bottom = bottomDp,
                ),
            )
        }

        /**
         * Selects the primary active folding feature intersecting the WebView from a WindowLayoutInfo
         * feature list, prioritizing features where `isSeparating == true`.
         */
        fun fromFeatures(
            features: List<FoldFeatureSample>,
            webViewLeftInWindowPx: Int,
            webViewTopInWindowPx: Int,
            webViewWidthPx: Int,
            webViewHeightPx: Int,
            density: Float,
        ): FoldablePostureState {
            if (features.isEmpty() || webViewWidthPx <= 0 || webViewHeightPx <= 0) {
                return FLAT
            }
            var fallbackHalfOpened: FoldablePostureState? = null
            for (feature in features) {
                val resolved = fromFeaturePixels(
                    featureLeftPx = feature.leftPx,
                    featureTopPx = feature.topPx,
                    featureRightPx = feature.rightPx,
                    featureBottomPx = feature.bottomPx,
                    webViewLeftInWindowPx = webViewLeftInWindowPx,
                    webViewTopInWindowPx = webViewTopInWindowPx,
                    webViewWidthPx = webViewWidthPx,
                    webViewHeightPx = webViewHeightPx,
                    density = density,
                    state = feature.state,
                    orientation = feature.orientation,
                    isSeparating = feature.isSeparating,
                    occlusionType = feature.occlusionType,
                )
                if (resolved.posture == FoldPosture.FLAT) {
                    continue
                }
                if (resolved.isSeparating) {
                    return resolved
                }
                if (fallbackHalfOpened == null) {
                    fallbackHalfOpened = resolved
                }
            }
            return fallbackHalfOpened ?: FLAT
        }

        /**
         * Builds an idempotent JS snippet that only writes changed DOM attributes and CSS custom
         * properties and dispatches `folia-android-fold-posture-changed` when the snapshot differs.
         */
        fun buildWebSyncScript(state: FoldablePostureState): String {
            val effectiveBounds = if (state.posture == FoldPosture.FLAT) FoldBoundsDp.ZERO else state.bounds
            val effectiveOrientation = if (state.posture == FoldPosture.FLAT) FoldOrientation.NONE else state.orientation
            val effectiveSeparating = if (state.posture == FoldPosture.FLAT) false else state.isSeparating
            val effectiveOcclusion = if (state.posture == FoldPosture.FLAT) FoldOcclusionType.NONE else state.occlusionType
            val stateKey =
                "${state.posture.wireValue},${effectiveOrientation.wireValue},$effectiveSeparating," +
                    "${effectiveOcclusion.wireValue},${effectiveBounds.left},${effectiveBounds.top}," +
                    "${effectiveBounds.right},${effectiveBounds.bottom},${effectiveBounds.width},${effectiveBounds.height}"
            return """
                (function(){
                    var r = document.documentElement;
                    if (!r) return;
                    var key = '$stateKey';
                    if (window.__foliaAndroidFoldPostureKey === key) return;
                    window.__foliaAndroidFoldPostureKey = key;
                    var props = [
                        ['--android-fold-left', '${effectiveBounds.left}px'],
                        ['--android-fold-top', '${effectiveBounds.top}px'],
                        ['--android-fold-right', '${effectiveBounds.right}px'],
                        ['--android-fold-bottom', '${effectiveBounds.bottom}px'],
                        ['--android-fold-width', '${effectiveBounds.width}px'],
                        ['--android-fold-height', '${effectiveBounds.height}px']
                    ];
                    for (var i = 0; i < props.length; i++) {
                        if (r.style.getPropertyValue(props[i][0]) !== props[i][1]) {
                            r.style.setProperty(props[i][0], props[i][1]);
                        }
                    }
                    var postureAttr = '${state.posture.wireValue}';
                    if (r.getAttribute('data-android-fold-posture') !== postureAttr) {
                        r.setAttribute('data-android-fold-posture', postureAttr);
                    }
                    var orientationAttr = '${effectiveOrientation.wireValue}';
                    if (r.getAttribute('data-android-fold-orientation') !== orientationAttr) {
                        r.setAttribute('data-android-fold-orientation', orientationAttr);
                    }
                    var separatingAttr = '${if (effectiveSeparating) "true" else "false"}';
                    if (r.getAttribute('data-android-fold-separating') !== separatingAttr) {
                        r.setAttribute('data-android-fold-separating', separatingAttr);
                    }
                    window.dispatchEvent(new CustomEvent('folia-android-fold-posture-changed', {
                        detail: {
                            posture: '${state.posture.wireValue}',
                            orientation: '${effectiveOrientation.wireValue}',
                            isSeparating: $effectiveSeparating,
                            occlusionType: '${effectiveOcclusion.wireValue}',
                            left: ${effectiveBounds.left},
                            top: ${effectiveBounds.top},
                            right: ${effectiveBounds.right},
                            bottom: ${effectiveBounds.bottom},
                            width: ${effectiveBounds.width},
                            height: ${effectiveBounds.height}
                        }
                    }));
                })();
            """.trimIndent()
        }
    }
}

/**
 * Tracks the latest foldable posture snapshot and suppresses duplicate WebView dispatches
 * across repeated WindowLayoutInfo emissions and Activity lifecycle transitions.
 */
class FoldablePostureStateTracker(initial: FoldablePostureState = FoldablePostureState.FLAT) {

    @Volatile
    private var current: FoldablePostureState = initial

    private var lastDispatched: FoldablePostureState? = null

    fun snapshot(): FoldablePostureState = current

    @Synchronized
    fun update(next: FoldablePostureState): Boolean {
        current = next
        if (lastDispatched == next) {
            return false
        }
        lastDispatched = next
        return true
    }

    @Synchronized
    fun markPageReloaded() {
        lastDispatched = null
    }

    @Synchronized
    fun consumePendingSync(): FoldablePostureState? {
        val snap = current
        if (lastDispatched == snap) {
            return null
        }
        lastDispatched = snap
        return snap
    }
}

/**
 * Pure Kotlin coordinator that caches the latest raw [FoldFeatureSample] list from
 * `WindowLayoutInfo` and reprojects hinge bounds whenever the WebView/window layout metrics
 * become valid or change (cold start 0x0 deferral, rotation, split-screen resize, page reload).
 */
class FoldablePostureReprojectionCoordinator(
    private val tracker: FoldablePostureStateTracker = FoldablePostureStateTracker(),
) {
    private var latestFeatures: List<FoldFeatureSample> = emptyList()
    private var hasReceivedFeatures: Boolean = false
    private var pendingReprojection: Boolean = false

    fun snapshot(): FoldablePostureState = tracker.snapshot()

    @Synchronized
    fun isPendingReprojection(): Boolean = pendingReprojection

    /**
     * Records a new [FoldFeatureSample] list from `WindowLayoutInfo`.
     * When the target view has non-positive dimensions (e.g. cold start before first layout),
     * the raw features are retained and reprojection is deferred instead of locking to [FoldablePostureState.FLAT].
     */
    @Synchronized
    fun onFeaturesChanged(
        features: List<FoldFeatureSample>,
        leftInWindowPx: Int,
        topInWindowPx: Int,
        widthPx: Int,
        heightPx: Int,
        density: Float,
    ): FoldablePostureState? {
        latestFeatures = features.toList()
        hasReceivedFeatures = true
        if (widthPx <= 0 || heightPx <= 0) {
            pendingReprojection = true
            return null
        }
        pendingReprojection = false
        val next = FoldablePostureState.fromFeatures(
            features = latestFeatures,
            webViewLeftInWindowPx = leftInWindowPx,
            webViewTopInWindowPx = topInWindowPx,
            webViewWidthPx = widthPx,
            webViewHeightPx = heightPx,
            density = density,
        )
        return if (tracker.update(next)) next else null
    }

    /**
     * Reprojects the cached [FoldFeatureSample] list against updated view/window metrics.
     * Returns a non-null [FoldablePostureState] only when the resolved posture or hinge bounds
     * changed relative to the last dispatched snapshot.
     */
    @Synchronized
    fun onLayoutMetricsChanged(
        leftInWindowPx: Int,
        topInWindowPx: Int,
        widthPx: Int,
        heightPx: Int,
        density: Float,
    ): FoldablePostureState? {
        if (!hasReceivedFeatures || widthPx <= 0 || heightPx <= 0) {
            return null
        }
        pendingReprojection = false
        val next = FoldablePostureState.fromFeatures(
            features = latestFeatures,
            webViewLeftInWindowPx = leftInWindowPx,
            webViewTopInWindowPx = topInWindowPx,
            webViewWidthPx = widthPx,
            webViewHeightPx = heightPx,
            density = density,
        )
        return if (tracker.update(next)) next else null
    }

    @Synchronized
    fun markPageReloaded() {
        tracker.markPageReloaded()
    }

    @Synchronized
    fun consumePendingSync(): FoldablePostureState? {
        if (pendingReprojection) {
            return null
        }
        return tracker.consumePendingSync()
    }

    /**
     * Clears cached raw features when listeners are unregistered in `onStop()` so stale
     * pre-background features cannot trigger misleading reprojections before fresh samples arrive.
     */
    @Synchronized
    fun onListenerStopped() {
        latestFeatures = emptyList()
        hasReceivedFeatures = false
        pendingReprojection = false
    }
}
