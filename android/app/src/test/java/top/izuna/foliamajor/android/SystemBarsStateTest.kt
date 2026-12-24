package top.izuna.foliamajor.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SystemBarsStateTest {

    @Test
    fun pixelConversionRoundsToDpAndClampsInvalidValues() {
        val state = SystemBarsState.fromPixels(
            topPx = 48,
            rightPx = 0,
            bottomPx = 30,
            leftPx = -12,
            density = 2f,
            immersive = false,
            statusBarVisible = true,
            navigationBarVisible = true,
        )

        assertEquals(24, state.top)
        assertEquals(0, state.right)
        assertEquals(15, state.bottom)
        assertEquals(0, state.left)
        assertFalse(state.immersive)
        assertTrue(state.statusBarVisible)
        assertTrue(state.navigationBarVisible)
    }

    @Test
    fun trackerDeduplicatesIdenticalSnapshotsAndReEmitsAfterPageReload() {
        val tracker = SystemBarsStateTracker()
        val normal = SystemBarsState(
            insets = SafeInsetsDp(24, 0, 16, 0),
            immersive = false,
            statusBarVisible = true,
            navigationBarVisible = true,
        )
        val immersive = SystemBarsState(
            insets = SafeInsetsDp(0, 0, 0, 0),
            immersive = true,
            statusBarVisible = false,
            navigationBarVisible = false,
        )

        assertTrue(tracker.update(normal))
        assertFalse(tracker.update(normal))
        assertNull(tracker.consumePendingSync())

        assertTrue(tracker.update(immersive))
        assertFalse(tracker.update(immersive))
        assertEquals(immersive, tracker.snapshot())

        tracker.markPageReloaded()
        assertEquals(immersive, tracker.consumePendingSync())
        assertNull(tracker.consumePendingSync())
    }

    @Test
    fun webSyncScriptIncludesGuardsAndImmersiveDetail() {
        val state = SystemBarsState(
            insets = SafeInsetsDp(0, 0, 0, 0),
            immersive = true,
            statusBarVisible = false,
            navigationBarVisible = false,
        )

        val script = SystemBarsState.buildWebSyncScript(state)
        assertNotNull(script)
        assertTrue(script.contains("__foliaAndroidSystemBarsKey"))
        assertTrue(script.contains("data-android-immersive"))
        assertTrue(script.contains("'true'"))
        assertTrue(script.contains("folia-android-insets-changed"))
        assertTrue(script.contains("statusBarVisible: false"))
        assertTrue(script.contains("navigationBarVisible: false"))
    }

    @Test
    fun trackerPersistsLightSystemBarsPolarityAcrossUpdatesAndReloads() {
        val tracker = SystemBarsStateTracker()
        assertFalse(tracker.isLightSystemBars())

        tracker.setLightSystemBars(true)
        assertTrue(tracker.isLightSystemBars())

        val landscape = SystemBarsState(
            insets = SafeInsetsDp(24, 0, 16, 0),
            immersive = false,
            statusBarVisible = true,
            navigationBarVisible = true,
        )
        assertTrue(tracker.update(landscape))
        tracker.markPageReloaded()
        assertTrue(tracker.isLightSystemBars())

        tracker.setLightSystemBars(false)
        assertFalse(tracker.isLightSystemBars())
    }

    @Test
    fun imeVisibleZeroesBottomSafeInsetAndRestoresOnClose() {
        val tracker = SystemBarsStateTracker()

        val closed = SystemBarsState.fromPixels(
            topPx = 72,
            rightPx = 0,
            bottomPx = 48,
            leftPx = 0,
            density = 2f,
            immersive = false,
            statusBarVisible = true,
            navigationBarVisible = true,
            imeVisible = false,
        )
        assertEquals(36, closed.top)
        assertEquals(24, closed.bottom)
        assertTrue(tracker.update(closed))

        val imeOpen = SystemBarsState.fromPixels(
            topPx = 72,
            rightPx = 0,
            bottomPx = 48,
            leftPx = 0,
            density = 2f,
            immersive = false,
            statusBarVisible = true,
            navigationBarVisible = true,
            imeVisible = true,
        )
        assertEquals(36, imeOpen.top)
        assertEquals(0, imeOpen.bottom)
        assertTrue(tracker.update(imeOpen))
        val imeScript = SystemBarsState.buildWebSyncScript(imeOpen)
        assertTrue(imeScript.contains("['--android-safe-bottom', '0px']"))

        val restored = SystemBarsState.fromPixels(
            topPx = 72,
            rightPx = 0,
            bottomPx = 48,
            leftPx = 0,
            density = 2f,
            immersive = false,
            statusBarVisible = true,
            navigationBarVisible = true,
            imeVisible = false,
        )
        assertEquals(24, restored.bottom)
        assertTrue(tracker.update(restored))
        val restoredScript = SystemBarsState.buildWebSyncScript(restored)
        assertTrue(restoredScript.contains("['--android-safe-bottom', '24px']"))
    }
}
