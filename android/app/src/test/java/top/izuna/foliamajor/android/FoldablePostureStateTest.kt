package top.izuna.foliamajor.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FoldablePostureStateTest {

    @Test
    fun horizontalHalfOpenedMapsToTabletopAndConvertsPixelsToCssDp() {
        val state = FoldablePostureState.fromFeaturePixels(
            featureLeftPx = 0,
            featureTopPx = 1080,
            featureRightPx = 2208,
            featureBottomPx = 1128,
            webViewLeftInWindowPx = 0,
            webViewTopInWindowPx = 48,
            webViewWidthPx = 2208,
            webViewHeightPx = 1800,
            density = 2f,
            state = FoldFeatureState.HALF_OPENED,
            orientation = FoldOrientation.HORIZONTAL,
            isSeparating = true,
            occlusionType = FoldOcclusionType.FULL,
        )

        assertEquals(FoldPosture.TABLETOP, state.posture)
        assertEquals(FoldOrientation.HORIZONTAL, state.orientation)
        assertTrue(state.isSeparating)
        assertEquals(FoldOcclusionType.FULL, state.occlusionType)
        assertEquals(0, state.left)
        assertEquals(516, state.top)
        assertEquals(1104, state.right)
        assertEquals(540, state.bottom)
        assertEquals(1104, state.width)
        assertEquals(24, state.height)
    }

    @Test
    fun verticalHalfOpenedAndZeroThicknessFoldMapsToBook() {
        val state = FoldablePostureState.fromFeaturePixels(
            featureLeftPx = 1104,
            featureTopPx = 0,
            featureRightPx = 1104,
            featureBottomPx = 1840,
            webViewLeftInWindowPx = 0,
            webViewTopInWindowPx = 0,
            webViewWidthPx = 2208,
            webViewHeightPx = 1840,
            density = 2.5f,
            state = FoldFeatureState.HALF_OPENED,
            orientation = FoldOrientation.VERTICAL,
            isSeparating = true,
            occlusionType = FoldOcclusionType.NONE,
        )

        assertEquals(FoldPosture.BOOK, state.posture)
        assertEquals(FoldOrientation.VERTICAL, state.orientation)
        assertTrue(state.isSeparating)
        assertEquals(442, state.left)
        assertEquals(0, state.top)
        assertEquals(442, state.right)
        assertEquals(736, state.bottom)
        assertEquals(0, state.width)
        assertEquals(736, state.height)
    }

    @Test
    fun nonSeparatingFlatFoldDegradesToFlatAndZeroesBounds() {
        val state = FoldablePostureState.fromFeaturePixels(
            featureLeftPx = 900,
            featureTopPx = 0,
            featureRightPx = 920,
            featureBottomPx = 1800,
            webViewLeftInWindowPx = 0,
            webViewTopInWindowPx = 0,
            webViewWidthPx = 1800,
            webViewHeightPx = 1800,
            density = 2f,
            state = FoldFeatureState.FLAT,
            orientation = FoldOrientation.VERTICAL,
            isSeparating = false,
        )

        assertEquals(FoldablePostureState.FLAT, state)
        assertEquals(FoldPosture.FLAT, state.posture)
        assertEquals(FoldOrientation.NONE, state.orientation)
        assertFalse(state.isSeparating)
        assertEquals(0, state.left)
        assertEquals(0, state.top)
        assertEquals(0, state.right)
        assertEquals(0, state.bottom)
        assertEquals(0, state.width)
        assertEquals(0, state.height)
    }

    @Test
    fun clampsWebViewOffsetOverflowsAndLowDensityAndDropsOutOfBoundsFold() {
        // Feature partially overflows left/bottom relative to WebView and density < 1f is clamped to 1f.
        val clamped = FoldablePostureState.fromFeaturePixels(
            featureLeftPx = -40,
            featureTopPx = 500,
            featureRightPx = 1200,
            featureBottomPx = 560,
            webViewLeftInWindowPx = 20,
            webViewTopInWindowPx = 100,
            webViewWidthPx = 800,
            webViewHeightPx = 900,
            density = 0.5f,
            state = FoldFeatureState.HALF_OPENED,
            orientation = FoldOrientation.HORIZONTAL,
            isSeparating = true,
        )

        assertEquals(FoldPosture.TABLETOP, clamped.posture)
        assertEquals(0, clamped.left)
        assertEquals(400, clamped.top)
        assertEquals(800, clamped.right)
        assertEquals(460, clamped.bottom)
        assertEquals(800, clamped.width)
        assertEquals(60, clamped.height)

        // Feature completely outside the WebView viewport (e.g. multi-window on one side of hinge).
        val outside = FoldablePostureState.fromFeaturePixels(
            featureLeftPx = 1100,
            featureTopPx = 0,
            featureRightPx = 1140,
            featureBottomPx = 1800,
            webViewLeftInWindowPx = 0,
            webViewTopInWindowPx = 0,
            webViewWidthPx = 1000,
            webViewHeightPx = 1800,
            density = 2f,
            state = FoldFeatureState.HALF_OPENED,
            orientation = FoldOrientation.VERTICAL,
            isSeparating = true,
        )
        assertEquals(FoldablePostureState.FLAT, outside)
    }

    @Test
    fun multiFeatureSelectionPrioritizesIntersectingSeparatingFold() {
        val features = listOf(
            FoldFeatureSample(
                leftPx = 1900,
                topPx = 0,
                rightPx = 1940,
                bottomPx = 1800,
                state = FoldFeatureState.HALF_OPENED,
                orientation = FoldOrientation.VERTICAL,
                isSeparating = true,
            ),
            FoldFeatureSample(
                leftPx = 0,
                topPx = 700,
                rightPx = 1600,
                bottomPx = 720,
                state = FoldFeatureState.HALF_OPENED,
                orientation = FoldOrientation.HORIZONTAL,
                isSeparating = false,
            ),
            FoldFeatureSample(
                leftPx = 780,
                topPx = 0,
                rightPx = 820,
                bottomPx = 1800,
                state = FoldFeatureState.FLAT,
                orientation = FoldOrientation.VERTICAL,
                isSeparating = true,
                occlusionType = FoldOcclusionType.FULL,
            ),
        )

        val resolved = FoldablePostureState.fromFeatures(
            features = features,
            webViewLeftInWindowPx = 0,
            webViewTopInWindowPx = 0,
            webViewWidthPx = 1600,
            webViewHeightPx = 1800,
            density = 2f,
        )

        assertEquals(FoldPosture.BOOK, resolved.posture)
        assertTrue(resolved.isSeparating)
        assertEquals(390, resolved.left)
        assertEquals(410, resolved.right)
        assertEquals(20, resolved.width)
    }

    @Test
    fun trackerDeduplicatesAndReplaysAfterPageReload() {
        val tracker = FoldablePostureStateTracker()
        val book = FoldablePostureState(
            posture = FoldPosture.BOOK,
            orientation = FoldOrientation.VERTICAL,
            isSeparating = true,
            occlusionType = FoldOcclusionType.FULL,
            bounds = FoldBoundsDp(left = 440, top = 0, right = 464, bottom = 900),
        )
        val tabletop = FoldablePostureState(
            posture = FoldPosture.TABLETOP,
            orientation = FoldOrientation.HORIZONTAL,
            isSeparating = true,
            occlusionType = FoldOcclusionType.NONE,
            bounds = FoldBoundsDp(left = 0, top = 420, right = 900, bottom = 420),
        )

        assertTrue(tracker.update(book))
        assertFalse(tracker.update(book))
        assertNull(tracker.consumePendingSync())

        assertTrue(tracker.update(tabletop))
        assertFalse(tracker.update(tabletop))
        assertEquals(tabletop, tracker.snapshot())

        tracker.markPageReloaded()
        assertEquals(tabletop, tracker.consumePendingSync())
        assertNull(tracker.consumePendingSync())
    }

    @Test
    fun buildWebSyncScriptContainsIdempotentGuardDomAttributesCssVarsAndEvent() {
        val book = FoldablePostureState(
            posture = FoldPosture.BOOK,
            orientation = FoldOrientation.VERTICAL,
            isSeparating = true,
            occlusionType = FoldOcclusionType.FULL,
            bounds = FoldBoundsDp(left = 440, top = 0, right = 464, bottom = 900),
        )

        val bookScript = FoldablePostureState.buildWebSyncScript(book)
        assertTrue(bookScript.contains("__foliaAndroidFoldPostureKey"))
        assertTrue(bookScript.contains("data-android-fold-posture"))
        assertTrue(bookScript.contains("data-android-fold-orientation"))
        assertTrue(bookScript.contains("data-android-fold-separating"))
        assertTrue(bookScript.contains("['--android-fold-left', '440px']"))
        assertTrue(bookScript.contains("['--android-fold-top', '0px']"))
        assertTrue(bookScript.contains("['--android-fold-right', '464px']"))
        assertTrue(bookScript.contains("['--android-fold-bottom', '900px']"))
        assertTrue(bookScript.contains("['--android-fold-width', '24px']"))
        assertTrue(bookScript.contains("['--android-fold-height', '900px']"))
        assertTrue(bookScript.contains("folia-android-fold-posture-changed"))
        assertTrue(bookScript.contains("posture: 'book'"))
        assertTrue(bookScript.contains("orientation: 'vertical'"))
        assertTrue(bookScript.contains("isSeparating: true"))

        val flatScript = FoldablePostureState.buildWebSyncScript(FoldablePostureState.FLAT)
        assertTrue(flatScript.contains("['--android-fold-left', '0px']"))
        assertTrue(flatScript.contains("['--android-fold-top', '0px']"))
        assertTrue(flatScript.contains("['--android-fold-right', '0px']"))
        assertTrue(flatScript.contains("['--android-fold-bottom', '0px']"))
        assertTrue(flatScript.contains("['--android-fold-width', '0px']"))
        assertTrue(flatScript.contains("['--android-fold-height', '0px']"))
        assertTrue(flatScript.contains("posture: 'flat'"))
        assertTrue(flatScript.contains("orientation: 'none'"))
        assertTrue(flatScript.contains("isSeparating: false"))
    }
}
