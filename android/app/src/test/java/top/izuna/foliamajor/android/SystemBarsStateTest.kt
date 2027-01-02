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
        assertFalse(state.isInMultiWindowMode)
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
        assertTrue(script.contains("data-android-multi-window"))
        assertTrue(script.contains("'true'"))
        assertTrue(script.contains("folia-android-insets-changed"))
        assertTrue(script.contains("statusBarVisible: false"))
        assertTrue(script.contains("navigationBarVisible: false"))
        assertTrue(script.contains("isInMultiWindowMode: false"))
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
    fun explicitLightSystemBarsProtectsAgainstThemeDefaultWritesUntilPageReloaded() {
        val tracker = SystemBarsStateTracker()
        assertFalse(tracker.hasExplicitLightSystemBars())
        assertFalse(tracker.isLightSystemBars())

        // 冷启动阶段未显式接管：主题默认极性可正常写入。
        assertTrue(tracker.setThemeDefaultLightSystemBars(true))
        assertTrue(tracker.isLightSystemBars())
        assertFalse(tracker.hasExplicitLightSystemBars())

        // WebView 显式接管深色页面极性（light=false）后，主题默认写入不得覆写。
        tracker.setExplicitLightSystemBars(false)
        assertTrue(tracker.hasExplicitLightSystemBars())
        assertFalse(tracker.isLightSystemBars())
        assertFalse(tracker.setThemeDefaultLightSystemBars(true))
        assertFalse(tracker.isLightSystemBars())

        // 页面重载后重置显式标记，但保留当前极性值避免闪烁，随后主题默认写入恢复生效。
        tracker.markPageReloaded()
        assertFalse(tracker.hasExplicitLightSystemBars())
        assertFalse(tracker.isLightSystemBars())
        assertTrue(tracker.setThemeDefaultLightSystemBars(true))
        assertTrue(tracker.isLightSystemBars())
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
            imeBottomPx = 840,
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
            imeBottomPx = 0,
        )
        assertEquals(24, restored.bottom)
        assertTrue(tracker.update(restored))
        val restoredScript = SystemBarsState.buildWebSyncScript(restored)
        assertTrue(restoredScript.contains("['--android-safe-bottom', '24px']"))
    }

    @Test
    fun resolveEffectiveBottomSafeInsetPxHandlesFloatingPartialDockedAndNegativeValues() {
        // IME 不可见时保留完整 bottomPx（即使残留 imeBottomPx > 0 也不扣减）。
        assertEquals(48, SystemBarsState.resolveEffectiveBottomSafeInsetPx(48, imeVisible = false, imeBottomPx = 840))

        // 悬浮键盘 / 分屏上方窗口：imeVisible=true 但 imeBottomPx=0，保留完整底部安全区。
        assertEquals(48, SystemBarsState.resolveEffectiveBottomSafeInsetPx(48, imeVisible = true, imeBottomPx = 0))
        val floatingIme = SystemBarsState.fromPixels(
            topPx = 72,
            rightPx = 0,
            bottomPx = 48,
            leftPx = 0,
            density = 2f,
            immersive = false,
            statusBarVisible = true,
            navigationBarVisible = true,
            imeVisible = true,
            imeBottomPx = 0,
        )
        assertEquals(24, floatingIme.bottom)
        assertTrue(SystemBarsState.buildWebSyncScript(floatingIme).contains("['--android-safe-bottom', '24px']"))

        // 部分重叠（如 IME 动画过渡帧或小型扩展条）：仅扣减被 decorView 吸收的 imeBottomPx。
        assertEquals(42, SystemBarsState.resolveEffectiveBottomSafeInsetPx(72, imeVisible = true, imeBottomPx = 30))
        val partialIme = SystemBarsState.fromPixels(
            topPx = 96,
            rightPx = 0,
            bottomPx = 72,
            leftPx = 0,
            density = 3f,
            immersive = false,
            statusBarVisible = true,
            navigationBarVisible = true,
            imeVisible = true,
            imeBottomPx = 30,
        )
        assertEquals(14, partialIme.bottom)
        assertTrue(SystemBarsState.buildWebSyncScript(partialIme).contains("['--android-safe-bottom', '14px']"))

        // 贴底软键盘（imeBottomPx >= bottomPx）：底部安全区归零。
        assertEquals(0, SystemBarsState.resolveEffectiveBottomSafeInsetPx(72, imeVisible = true, imeBottomPx = 72))
        assertEquals(0, SystemBarsState.resolveEffectiveBottomSafeInsetPx(72, imeVisible = true, imeBottomPx = 840))

        // 负值输入防越界钳制。
        assertEquals(0, SystemBarsState.resolveEffectiveBottomSafeInsetPx(-12, imeVisible = false, imeBottomPx = 0))
        assertEquals(0, SystemBarsState.resolveEffectiveBottomSafeInsetPx(-12, imeVisible = true, imeBottomPx = 30))
        assertEquals(72, SystemBarsState.resolveEffectiveBottomSafeInsetPx(72, imeVisible = true, imeBottomPx = -24))
    }

    @Test
    fun multiWindowDowngradesEffectiveImmersiveAndPreservesSystemBarsAndCaptionBarInsets() {
        assertTrue(SystemBarsState.resolveEffectiveImmersive(immersiveRequested = true, isInMultiWindowMode = false))
        assertFalse(SystemBarsState.resolveEffectiveImmersive(immersiveRequested = true, isInMultiWindowMode = true))
        assertFalse(SystemBarsState.resolveEffectiveImmersive(immersiveRequested = false, isInMultiWindowMode = false))
        assertFalse(SystemBarsState.resolveEffectiveImmersive(immersiveRequested = false, isInMultiWindowMode = true))

        assertEquals(
            SafeAreaInsetSource.DISPLAY_CUTOUT_ONLY,
            SystemBarsState.resolveSafeAreaInsetSource(immersiveRequested = true, isInMultiWindowMode = false),
        )
        assertEquals(
            SafeAreaInsetSource.SYSTEM_BARS_AND_CUTOUT,
            SystemBarsState.resolveSafeAreaInsetSource(immersiveRequested = true, isInMultiWindowMode = true),
        )
        assertEquals(
            SafeAreaInsetSource.SYSTEM_BARS_AND_CUTOUT,
            SystemBarsState.resolveSafeAreaInsetSource(immersiveRequested = false, isInMultiWindowMode = false),
        )
        assertEquals(
            SafeAreaInsetSource.SYSTEM_BARS_AND_CUTOUT,
            SystemBarsState.resolveSafeAreaInsetSource(immersiveRequested = false, isInMultiWindowMode = true),
        )

        val tracker = SystemBarsStateTracker()

        // 自由窗口 / 分屏模式下：前端请求沉浸式，但生效沉浸态强制降级为 false，保留顶部 captionBar 与底部导航栏安全区。
        val multiWindowEffective = SystemBarsState.resolveEffectiveImmersive(
            immersiveRequested = true,
            isInMultiWindowMode = true,
        )
        assertFalse(multiWindowEffective)
        val multiWindowState = SystemBarsState.fromPixels(
            topPx = 84, // captionBar + status bar
            rightPx = 0,
            bottomPx = 72, // navigation bar
            leftPx = 0,
            density = 2f,
            immersive = multiWindowEffective,
            statusBarVisible = true,
            navigationBarVisible = true,
            isInMultiWindowMode = true,
        )
        assertEquals(SafeInsetsDp(top = 42, right = 0, bottom = 36, left = 0), multiWindowState.insets)
        assertFalse(multiWindowState.immersive)
        assertTrue(multiWindowState.statusBarVisible)
        assertTrue(multiWindowState.navigationBarVisible)
        assertTrue(multiWindowState.isInMultiWindowMode)
        assertTrue(tracker.update(multiWindowState))
        assertFalse(tracker.update(multiWindowState))

        val multiWindowScript = SystemBarsState.buildWebSyncScript(multiWindowState)
        assertTrue(multiWindowScript.contains("var key = '42,0,36,0,false,true,true,true';"))
        assertTrue(multiWindowScript.contains("['--android-safe-top', '42px']"))
        assertTrue(multiWindowScript.contains("['--android-safe-bottom', '36px']"))
        assertTrue(multiWindowScript.contains("var immersiveAttr = 'false';"))
        assertTrue(multiWindowScript.contains("var multiWindowAttr = 'true';"))
        assertTrue(multiWindowScript.contains("data-android-multi-window"))
        assertTrue(multiWindowScript.contains("immersive: false"))
        assertTrue(multiWindowScript.contains("statusBarVisible: true"))
        assertTrue(multiWindowScript.contains("navigationBarVisible: true"))
        assertTrue(multiWindowScript.contains("isInMultiWindowMode: true"))

        // 仅 isInMultiWindowMode 变更而安全区数值未变时，tracker 不得误去重，且 stateKey 与脚本需准确刷新。
        val sameInsetsFullscreenState = multiWindowState.copy(isInMultiWindowMode = false)
        assertTrue(tracker.update(sameInsetsFullscreenState))
        assertFalse(tracker.update(sameInsetsFullscreenState))
        val sameInsetsFullscreenScript = SystemBarsState.buildWebSyncScript(sameInsetsFullscreenState)
        assertTrue(sameInsetsFullscreenScript.contains("var key = '42,0,36,0,false,true,true,false';"))
        assertTrue(sameInsetsFullscreenScript.contains("var multiWindowAttr = 'false';"))
        assertTrue(sameInsetsFullscreenScript.contains("isInMultiWindowMode: false"))

        // 退出多窗口恢复全屏时，按既有 immersiveRequested = true 自动恢复全屏沉浸态并仅保留 cutout。
        val fullscreenEffective = SystemBarsState.resolveEffectiveImmersive(
            immersiveRequested = true,
            isInMultiWindowMode = false,
        )
        assertTrue(fullscreenEffective)
        val fullscreenState = SystemBarsState.fromPixels(
            topPx = 44, // displayCutout only
            rightPx = 0,
            bottomPx = 0,
            leftPx = 0,
            density = 2f,
            immersive = fullscreenEffective,
            statusBarVisible = false,
            navigationBarVisible = false,
            isInMultiWindowMode = false,
        )
        assertEquals(SafeInsetsDp(top = 22, right = 0, bottom = 0, left = 0), fullscreenState.insets)
        assertTrue(fullscreenState.immersive)
        assertFalse(fullscreenState.isInMultiWindowMode)
        assertTrue(tracker.update(fullscreenState))

        val fullscreenScript = SystemBarsState.buildWebSyncScript(fullscreenState)
        assertTrue(fullscreenScript.contains("var key = '22,0,0,0,true,false,false,false';"))
        assertTrue(fullscreenScript.contains("['--android-safe-top', '22px']"))
        assertTrue(fullscreenScript.contains("['--android-safe-bottom', '0px']"))
        assertTrue(fullscreenScript.contains("var immersiveAttr = 'true';"))
        assertTrue(fullscreenScript.contains("var multiWindowAttr = 'false';"))
        assertTrue(fullscreenScript.contains("immersive: true"))
        assertTrue(fullscreenScript.contains("isInMultiWindowMode: false"))
    }
}
