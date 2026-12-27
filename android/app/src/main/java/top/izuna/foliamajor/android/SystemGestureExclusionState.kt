package top.izuna.foliamajor.android

// 纯 Kotlin 系统边缘手势排除矩形规划器与去重追踪器：CSS 像素换算、视口裁剪、优先级排序与每侧 200dp 预算分配。
import kotlin.math.floor
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** CSS 像素坐标描述的前端边缘交互矩形，priority 越高越优先分配每侧 200dp 系统手势排除预算。 */
data class CssExclusionRect(
    val left: Double,
    val top: Double,
    val right: Double,
    val bottom: Double,
    val priority: Int = 0,
)

/** 物理像素坐标描述的排除矩形，避免纯 Kotlin 规划逻辑依赖 Android `android.graphics.Rect`。 */
data class ExclusionRectPx(
    val left: Int,
    val top: Int,
    val right: Int,
    val bottom: Int,
) {
    val width: Int
        get() = (right - left).coerceAtLeast(0)

    val height: Int
        get() = (bottom - top).coerceAtLeast(0)
}

/**
 * Plans Android system gesture exclusion rects from web CSS rects while enforcing:
 * - Conversion from CSS pixels to physical pixels using WebView scale / display density
 * - Clamping to visible WebView bounds `[0, viewWidthPx] x [0, viewHeightPx]`
 * - Stable priority ordering (e.g. player scrubber > carousel rows > poster/radio walls)
 * - Independent per-side 200dp vertical exclusion budget (left edge and right edge)
 */
internal object SystemGestureExclusionPlanner {
    /** Android gesture navigation specification limit per vertical edge. */
    const val MAX_EXCLUSION_HEIGHT_DP = 200

    /** Horizontal edge zone width in dp used to classify left/right system back gesture overlap. */
    const val EDGE_ZONE_DP = 48

    /** CustomEvent name dispatched on `window` after native clears gesture exclusion rects on config/window changes. */
    const val WEB_RESYNC_EVENT_NAME = "folia-android-gesture-exclusion-resync"

    /** Builds the minimal JS snippet that tells the WebView to invalidate its exclusion cache and resync. */
    fun buildWebResyncScript(): String =
        "(function(){window.dispatchEvent(new CustomEvent('$WEB_RESYNC_EVENT_NAME'));})();"

    private data class IndexedCandidate(
        val index: Int,
        val priority: Int,
        val rect: ExclusionRectPx,
    )

    fun plan(
        cssRects: List<CssExclusionRect>,
        viewWidthPx: Int,
        viewHeightPx: Int,
        density: Float,
        scale: Float = density,
    ): List<ExclusionRectPx> {
        if (cssRects.isEmpty() || viewWidthPx <= 0 || viewHeightPx <= 0) return emptyList()
        if (!density.isFinite() || density <= 0f) return emptyList()
        val effectiveScale = if (scale.isFinite() && scale > 0f) scale else density

        val maxSideHeightPx = (MAX_EXCLUSION_HEIGHT_DP * density).roundToInt().coerceAtLeast(0)
        if (maxSideHeightPx <= 0) return emptyList()
        val edgeZonePx = (EDGE_ZONE_DP * density).roundToInt().coerceAtLeast(1)

        val candidates = ArrayList<IndexedCandidate>(cssRects.size)
        cssRects.forEachIndexed { index, css ->
            if (
                !css.left.isFinite() ||
                !css.top.isFinite() ||
                !css.right.isFinite() ||
                !css.bottom.isFinite()
            ) {
                return@forEachIndexed
            }
            if (css.right <= css.left || css.bottom <= css.top) return@forEachIndexed

            val leftPx = floor(css.left * effectiveScale).toInt().coerceIn(0, viewWidthPx)
            val topPx = floor(css.top * effectiveScale).toInt().coerceIn(0, viewHeightPx)
            val rightPx = ceil(css.right * effectiveScale).toInt().coerceIn(0, viewWidthPx)
            val bottomPx = ceil(css.bottom * effectiveScale).toInt().coerceIn(0, viewHeightPx)

            if (rightPx <= leftPx || bottomPx <= topPx) return@forEachIndexed
            candidates.add(
                IndexedCandidate(
                    index = index,
                    priority = css.priority,
                    rect = ExclusionRectPx(leftPx, topPx, rightPx, bottomPx),
                ),
            )
        }

        if (candidates.isEmpty()) return emptyList()

        // Stable sort by priority descending (higher priority allocates edge budget first).
        candidates.sortWith(compareByDescending<IndexedCandidate> { it.priority }.thenBy { it.index })

        var remainingLeftPx = maxSideHeightPx
        var remainingRightPx = maxSideHeightPx
        val result = ArrayList<ExclusionRectPx>(candidates.size)

        for (candidate in candidates) {
            if (remainingLeftPx <= 0 && remainingRightPx <= 0) break
            val rect = candidate.rect
            val touchesLeft = rect.left < edgeZonePx
            val touchesRight = rect.right > viewWidthPx - edgeZonePx
            if (!touchesLeft && !touchesRight) continue

            when {
                touchesLeft && touchesRight -> {
                    val commonBudget = min(remainingLeftPx, remainingRightPx)
                    if (commonBudget > 0) {
                        val fitted = fitVerticalBudget(rect, commonBudget)
                        if (fitted != null) {
                            result.add(fitted)
                            remainingLeftPx -= fitted.height
                            remainingRightPx -= fitted.height
                        }
                    } else if (remainingLeftPx > 0) {
                        val leftBandRight = min(rect.right, edgeZonePx)
                        if (leftBandRight > rect.left) {
                            val fitted = fitVerticalBudget(
                                rect.copy(right = leftBandRight),
                                remainingLeftPx,
                            )
                            if (fitted != null) {
                                result.add(fitted)
                                remainingLeftPx -= fitted.height
                            }
                        }
                    } else if (remainingRightPx > 0) {
                        val rightBandLeft = max(rect.left, viewWidthPx - edgeZonePx)
                        if (rect.right > rightBandLeft) {
                            val fitted = fitVerticalBudget(
                                rect.copy(left = rightBandLeft),
                                remainingRightPx,
                            )
                            if (fitted != null) {
                                result.add(fitted)
                                remainingRightPx -= fitted.height
                            }
                        }
                    }
                }
                touchesLeft -> {
                    if (remainingLeftPx <= 0) continue
                    val fitted = fitVerticalBudget(rect, remainingLeftPx)
                    if (fitted != null) {
                        result.add(fitted)
                        remainingLeftPx -= fitted.height
                    }
                }
                touchesRight -> {
                    if (remainingRightPx <= 0) continue
                    val fitted = fitVerticalBudget(rect, remainingRightPx)
                    if (fitted != null) {
                        result.add(fitted)
                        remainingRightPx -= fitted.height
                    }
                }
            }
        }

        return result
    }

    /**
     * Fits [rect] into [budgetPx] vertical pixels. When [rect] exceeds [budgetPx], center-crops
     * vertically so full-height surfaces (like poster/radio walls) protect the middle thumb band.
     */
    private fun fitVerticalBudget(rect: ExclusionRectPx, budgetPx: Int): ExclusionRectPx? {
        if (budgetPx <= 0 || rect.height <= 0) return null
        if (rect.height <= budgetPx) return rect
        val centerY = rect.top + rect.height / 2
        val halfBudget = budgetPx / 2
        val croppedTop = (centerY - halfBudget).coerceIn(rect.top, rect.bottom - budgetPx)
        val croppedBottom = croppedTop + budgetPx
        if (croppedBottom <= croppedTop) return null
        return rect.copy(top = croppedTop, bottom = croppedBottom)
    }
}

/** Deduplicates planned system gesture exclusion rect lists to avoid redundant view invalidations. */
internal class SystemGestureExclusionTracker {
    @Volatile
    private var lastApplied: List<ExclusionRectPx> = emptyList()

    @Synchronized
    fun current(): List<ExclusionRectPx> = lastApplied

    /** Returns `true` if [next] differs from the last applied list and records it. */
    @Synchronized
    fun update(next: List<ExclusionRectPx>): Boolean {
        if (next == lastApplied) return false
        lastApplied = next.toList()
        return true
    }

    /** Clears tracked rects; returns `true` if previously non-empty. */
    @Synchronized
    fun clear(): Boolean {
        if (lastApplied.isEmpty()) return false
        lastApplied = emptyList()
        return true
    }
}
