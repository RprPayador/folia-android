package top.izuna.foliamajor.android

// 全面屏窗口策略（API 29+ 导航栏对比度遮罩关闭、API 30+ 挖孔样式资源）与浅深色底色映射及状态恢复的 JVM 单元测试。
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.charset.StandardCharsets

class EdgeToEdgeWindowPolicyTest {

    @Test
    fun disablesNavigationBarContrastEnforcementOnApi29AndAboveOnly() {
        assertFalse(EdgeToEdgeWindowPolicy.shouldDisableNavigationBarContrastEnforcement(24))
        assertFalse(EdgeToEdgeWindowPolicy.shouldDisableNavigationBarContrastEnforcement(28))
        assertTrue(EdgeToEdgeWindowPolicy.shouldDisableNavigationBarContrastEnforcement(29))
        assertTrue(EdgeToEdgeWindowPolicy.shouldDisableNavigationBarContrastEnforcement(30))
        assertTrue(EdgeToEdgeWindowPolicy.shouldDisableNavigationBarContrastEnforcement(35))
        assertTrue(EdgeToEdgeWindowPolicy.shouldDisableNavigationBarContrastEnforcement(36))
    }

    @Test
    fun setsLegacyTransparentSystemBarColorsOnlyBelowApi35() {
        assertTrue(EdgeToEdgeWindowPolicy.shouldSetLegacyTransparentSystemBarColors(24))
        assertTrue(EdgeToEdgeWindowPolicy.shouldSetLegacyTransparentSystemBarColors(29))
        assertTrue(EdgeToEdgeWindowPolicy.shouldSetLegacyTransparentSystemBarColors(34))
        assertFalse(EdgeToEdgeWindowPolicy.shouldSetLegacyTransparentSystemBarColors(35))
        assertFalse(EdgeToEdgeWindowPolicy.shouldSetLegacyTransparentSystemBarColors(36))
    }

    @Test
    fun mapsLightAndDarkSystemBarsToMatchingNativeSurfaceColors() {
        assertEquals(
            EdgeToEdgeWindowPolicy.DARK_SURFACE_COLOR_HEX,
            EdgeToEdgeWindowPolicy.resolveSurfaceBackgroundColorHex(lightSystemBars = false),
        )
        assertEquals("#09090b", EdgeToEdgeWindowPolicy.resolveSurfaceBackgroundColorHex(lightSystemBars = false))
        assertEquals(
            0xFF09090B.toInt(),
            EdgeToEdgeWindowPolicy.resolveSurfaceBackgroundColorInt(lightSystemBars = false),
        )

        assertEquals(
            EdgeToEdgeWindowPolicy.LIGHT_SURFACE_COLOR_HEX,
            EdgeToEdgeWindowPolicy.resolveSurfaceBackgroundColorHex(lightSystemBars = true),
        )
        assertEquals("#fafaf9", EdgeToEdgeWindowPolicy.resolveSurfaceBackgroundColorHex(lightSystemBars = true))
        assertEquals(
            0xFFFAFAF9.toInt(),
            EdgeToEdgeWindowPolicy.resolveSurfaceBackgroundColorInt(lightSystemBars = true),
        )
    }

    @Test
    fun intentStatePersistsAndRestoresLightSystemBarsForNativeSurfaceSync() {
        val original = MainActivityIntentState().apply {
            immersiveRequested = true
            lightSystemBarsRequested = true
        }
        val saved = original.saveToMap()

        val restored = MainActivityIntentState()
        assertFalse(restored.lightSystemBarsRequested)
        assertEquals(
            EdgeToEdgeWindowPolicy.DARK_SURFACE_COLOR_INT,
            EdgeToEdgeWindowPolicy.resolveSurfaceBackgroundColorInt(restored.lightSystemBarsRequested),
        )

        restored.restoreFromMap(saved)
        assertTrue(restored.immersiveRequested)
        assertTrue(restored.lightSystemBarsRequested)
        assertEquals(
            EdgeToEdgeWindowPolicy.LIGHT_SURFACE_COLOR_INT,
            EdgeToEdgeWindowPolicy.resolveSurfaceBackgroundColorInt(restored.lightSystemBarsRequested),
        )
    }

    @Test
    fun cutoutStyleResourcesDeclareShortEdgesForV28AndAlwaysForV30() {
        val mainDir = locateAndroidAppMainDir()
        val v28Styles = File(mainDir, "res/values-v28/styles.xml")
        val v30Styles = File(mainDir, "res/values-v30/styles.xml")

        assertTrue("Expected values-v28/styles.xml at ${v28Styles.absolutePath}", v28Styles.isFile)
        assertTrue("Expected values-v30/styles.xml at ${v30Styles.absolutePath}", v30Styles.isFile)

        val v28Content = v28Styles.readText(StandardCharsets.UTF_8)
        assertTrue(v28Content.contains("android:windowLayoutInDisplayCutoutMode"))
        assertTrue(v28Content.contains(">shortEdges<"))

        val v30Content = v30Styles.readText(StandardCharsets.UTF_8)
        assertTrue(v30Content.contains("""name="AppTheme""""))
        assertTrue(v30Content.contains("android:windowLayoutInDisplayCutoutMode"))
        assertTrue(v30Content.contains(">always<"))
    }

    private fun locateAndroidAppMainDir(): File {
        val cwd = File(System.getProperty("user.dir") ?: ".")
        val candidates = listOf(
            File(cwd, "src/main"),
            File(cwd, "app/src/main"),
            File(cwd, "android/app/src/main"),
        )
        return candidates.firstOrNull { File(it, "res").isDirectory }
            ?: error("Could not locate android/app/src/main from working dir ${cwd.absolutePath}")
    }
}
