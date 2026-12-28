package top.izuna.foliamajor.android

import android.content.res.Configuration
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class SystemThemeStateTest {

    private fun resolveAndroidResDir(): File {
        val candidates = listOf(
            File("src/main/res"),
            File("app/src/main/res"),
            File("android/app/src/main/res"),
        )
        return candidates.firstOrNull { it.isDirectory }
            ?: error("Could not locate android/app/src/main/res from ${File(".").absolutePath}")
    }

    @Test
    fun dayNightColorResourcesAndStylesUseSemanticColorTokensWithoutHardcodedDarkHex() {
        val resDir = resolveAndroidResDir()
        val lightColors = File(resDir, "values/colors.xml")
        val nightColors = File(resDir, "values-night/colors.xml")
        val stylesXml = File(resDir, "values/styles.xml")

        assertTrue("values/colors.xml must exist", lightColors.isFile)
        assertTrue("values-night/colors.xml must exist", nightColors.isFile)
        assertTrue("values/styles.xml must exist", stylesXml.isFile)

        val lightContent = lightColors.readText()
        val nightContent = nightColors.readText()
        val stylesContent = stylesXml.readText()

        val requiredColors = listOf(
            "folia_window_background",
            "folia_color_primary",
            "folia_color_primary_dark",
            "folia_color_accent",
            "folia_splash_background",
        )
        for (token in requiredColors) {
            assertTrue("values/colors.xml missing $token", lightContent.contains("name=\"$token\""))
            assertTrue("values-night/colors.xml missing $token", nightContent.contains("name=\"$token\""))
        }

        assertFalse("styles.xml should not hardcode #09090b", stylesContent.contains("#09090b", ignoreCase = true))
        assertTrue(stylesContent.contains("@color/folia_window_background"))
        assertTrue(stylesContent.contains("@color/folia_splash_background"))
    }

    @Test
    fun parsesUiModeNightMaskAndResolvesModesAndSurfaceColors() {
        assertFalse(SystemThemeStateTracker.resolveSystemIsDaylight(Configuration.UI_MODE_NIGHT_YES))
        assertTrue(SystemThemeStateTracker.resolveSystemIsDaylight(Configuration.UI_MODE_NIGHT_NO))
        assertFalse(SystemThemeStateTracker.resolveSystemIsDaylight(Configuration.UI_MODE_NIGHT_UNDEFINED))
        assertTrue(
            SystemThemeStateTracker.resolveSystemIsDaylight(
                Configuration.UI_MODE_NIGHT_NO or Configuration.UI_MODE_TYPE_NORMAL,
            ),
        )

        assertEquals(NativeThemeMode.LIGHT, NativeThemeMode.fromWireValue("light"))
        assertEquals(NativeThemeMode.DARK, NativeThemeMode.fromWireValue("DARK"))
        assertEquals(NativeThemeMode.SYSTEM, NativeThemeMode.fromWireValue("system"))
        assertEquals(NativeThemeMode.SYSTEM, NativeThemeMode.fromWireValue("invalid"))

        val lightSnapshot = SystemThemeStateTracker.buildSnapshot(NativeThemeMode.LIGHT, systemIsDaylight = false)
        assertEquals(NativeThemeMode.LIGHT, lightSnapshot.mode)
        assertFalse(lightSnapshot.systemIsDaylight)
        assertTrue(lightSnapshot.effectiveIsDaylight)
        assertEquals(EdgeToEdgeWindowPolicy.LIGHT_SURFACE_COLOR_HEX, lightSnapshot.surfaceColorHex)

        val darkSnapshot = SystemThemeStateTracker.buildSnapshot(NativeThemeMode.DARK, systemIsDaylight = true)
        assertEquals(NativeThemeMode.DARK, darkSnapshot.mode)
        assertTrue(darkSnapshot.systemIsDaylight)
        assertFalse(darkSnapshot.effectiveIsDaylight)
        assertEquals(EdgeToEdgeWindowPolicy.DARK_SURFACE_COLOR_HEX, darkSnapshot.surfaceColorHex)

        val systemDarkSnapshot = SystemThemeStateTracker.buildSnapshot(NativeThemeMode.SYSTEM, systemIsDaylight = false)
        assertEquals(NativeThemeMode.SYSTEM, systemDarkSnapshot.mode)
        assertFalse(systemDarkSnapshot.effectiveIsDaylight)

        val systemLightSnapshot = SystemThemeStateTracker.buildSnapshot(NativeThemeMode.SYSTEM, systemIsDaylight = true)
        assertEquals(NativeThemeMode.SYSTEM, systemLightSnapshot.mode)
        assertTrue(systemLightSnapshot.effectiveIsDaylight)
    }

    @Test
    fun deduplicatesRepeatedSnapshotsAndBuildsDispatchScript() {
        val tracker = SystemThemeStateTracker(
            initialMode = NativeThemeMode.SYSTEM,
            initialUiMode = Configuration.UI_MODE_NIGHT_YES,
        )
        assertFalse(tracker.snapshot().effectiveIsDaylight)

        // Identical uiMode should not emit again.
        assertNull(tracker.updateSystemUiMode(Configuration.UI_MODE_NIGHT_YES))

        // Toggling uiMode should emit a new snapshot.
        val toggled = tracker.updateSystemUiMode(Configuration.UI_MODE_NIGHT_NO)
        assertNotNull(toggled)
        assertTrue(toggled!!.effectiveIsDaylight)
        assertEquals(1L, toggled.seq)

        // Changing explicit mode should emit a new snapshot.
        val forcedDark = tracker.setThemeMode(NativeThemeMode.DARK)
        assertNotNull(forcedDark)
        assertEquals(NativeThemeMode.DARK, forcedDark!!.mode)
        assertFalse(forcedDark.effectiveIsDaylight)
        assertEquals(2L, forcedDark.seq)

        // Same explicit mode should deduplicate.
        assertNull(tracker.setThemeMode(NativeThemeMode.DARK))

        val script = SystemThemeStateTracker.buildWebSyncScript(forcedDark)
        assertTrue(script.contains(FoliaAndroidPlugin.SYSTEM_THEME_CHANGED_BROWSER_EVENT))
        assertTrue(script.contains("\"mode\":\"dark\""))
        assertTrue(script.contains("\"systemIsDaylight\":true"))
        assertTrue(script.contains("\"effectiveIsDaylight\":false"))
    }

    @Test
    fun mapsNativeThemeModeToAppCompatAndUiModeManagerConstantsAndAlertDialogThemes() {
        assertEquals(
            androidx.appcompat.app.AppCompatDelegate.MODE_NIGHT_NO,
            SystemThemeStateTracker.resolveAppCompatNightMode(NativeThemeMode.LIGHT),
        )
        assertEquals(
            androidx.appcompat.app.AppCompatDelegate.MODE_NIGHT_YES,
            SystemThemeStateTracker.resolveAppCompatNightMode(NativeThemeMode.DARK),
        )
        assertEquals(
            androidx.appcompat.app.AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM,
            SystemThemeStateTracker.resolveAppCompatNightMode(NativeThemeMode.SYSTEM),
        )

        assertEquals(
            SystemThemeStateTracker.UI_MODE_MANAGER_NIGHT_NO,
            SystemThemeStateTracker.resolveUiModeManagerNightMode(NativeThemeMode.LIGHT),
        )
        assertEquals(
            SystemThemeStateTracker.UI_MODE_MANAGER_NIGHT_YES,
            SystemThemeStateTracker.resolveUiModeManagerNightMode(NativeThemeMode.DARK),
        )
        assertEquals(
            SystemThemeStateTracker.UI_MODE_MANAGER_NIGHT_AUTO,
            SystemThemeStateTracker.resolveUiModeManagerNightMode(NativeThemeMode.SYSTEM),
        )

        val lightDialogTheme = SystemThemeStateTracker.resolveAlertDialogThemeResId(effectiveIsDaylight = true)
        val darkDialogTheme = SystemThemeStateTracker.resolveAlertDialogThemeResId(effectiveIsDaylight = false)
        assertEquals(androidx.appcompat.R.style.Theme_AppCompat_Light_Dialog_Alert, lightDialogTheme)
        assertEquals(androidx.appcompat.R.style.Theme_AppCompat_Dialog_Alert, darkDialogTheme)
        assertTrue("Light and dark AlertDialog themes must differ", lightDialogTheme != darkDialogTheme)
    }

    @Test
    fun manualOverrideProtectsSystemPolarityWhenReturningToSystemMode() {
        val tracker = SystemThemeStateTracker(
            initialMode = NativeThemeMode.SYSTEM,
            initialUiMode = Configuration.UI_MODE_NIGHT_NO,
        )
        assertTrue(tracker.snapshot().systemIsDaylight)
        assertTrue(tracker.snapshot().effectiveIsDaylight)

        // User manually forces DARK mode while system is in daylight.
        val forcedDark = tracker.setThemeMode(NativeThemeMode.DARK)
        assertNotNull(forcedDark)
        assertTrue(forcedDark!!.systemIsDaylight)
        assertFalse(forcedDark.effectiveIsDaylight)

        // Simulated onConfigurationChanged triggered by app-level night mode override must NOT pollute systemIsDaylight.
        assertNull(
            tracker.updateSystemUiMode(
                uiMode = Configuration.UI_MODE_NIGHT_YES,
                isAppNightModeOverridden = true,
            ),
        )
        assertTrue(tracker.snapshot().systemIsDaylight)
        assertFalse(tracker.snapshot().effectiveIsDaylight)

        // Switching back to SYSTEM restores accurate daylight polarity.
        val backToSystem = tracker.setThemeMode(NativeThemeMode.SYSTEM)
        assertNotNull(backToSystem)
        assertEquals(NativeThemeMode.SYSTEM, backToSystem!!.mode)
        assertTrue(backToSystem.systemIsDaylight)
        assertTrue(backToSystem.effectiveIsDaylight)
    }
}
