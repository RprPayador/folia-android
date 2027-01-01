package top.izuna.foliamajor.android

import android.content.res.Configuration
import androidx.webkit.WebViewFeature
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

    @Test
    fun returningToSystemModeRefreshesSystemPolarityAfterFlipDuringManualOverride() {
        val tracker = SystemThemeStateTracker(
            initialMode = NativeThemeMode.SYSTEM,
            initialUiMode = Configuration.UI_MODE_NIGHT_NO,
        )
        assertTrue(tracker.snapshot().systemIsDaylight)
        assertTrue(tracker.snapshot().effectiveIsDaylight)

        // User manually forces DARK mode while OS is daylight.
        val forcedDark = tracker.setThemeMode(NativeThemeMode.DARK)
        assertNotNull(forcedDark)
        assertEquals(1L, forcedDark!!.seq)
        assertTrue(forcedDark.systemIsDaylight)
        assertFalse(forcedDark.effectiveIsDaylight)

        // App-override fallback config change is ignored so systemIsDaylight remains stale true.
        assertNull(
            tracker.updateSystemUiMode(
                uiMode = Configuration.UI_MODE_NIGHT_YES,
                isAppNightModeOverridden = true,
            ),
        )
        assertTrue(tracker.snapshot().systemIsDaylight)

        // Meanwhile OS flips to dark mode; switching back to SYSTEM passes refreshed global uiMode.
        val backToSystem = tracker.setThemeMode(
            mode = NativeThemeMode.SYSTEM,
            refreshedSystemUiMode = Configuration.UI_MODE_NIGHT_YES,
        )
        assertNotNull(backToSystem)
        assertEquals(NativeThemeMode.SYSTEM, backToSystem!!.mode)
        assertFalse(backToSystem.systemIsDaylight)
        assertFalse(backToSystem.effectiveIsDaylight)
        assertEquals(EdgeToEdgeWindowPolicy.DARK_SURFACE_COLOR_HEX, backToSystem.surfaceColorHex)
        assertEquals(2L, backToSystem.seq)

        // Calling setThemeMode again with identical mode & polarity deduplicates.
        assertNull(
            tracker.setThemeMode(
                mode = NativeThemeMode.SYSTEM,
                refreshedSystemUiMode = Configuration.UI_MODE_NIGHT_YES,
            ),
        )

        // Calling setThemeMode with same SYSTEM mode but flipped refreshedSystemUiMode updates polarity & seq.
        val refreshedLight = tracker.setThemeMode(
            mode = NativeThemeMode.SYSTEM,
            refreshedSystemUiMode = Configuration.UI_MODE_NIGHT_NO,
        )
        assertNotNull(refreshedLight)
        assertEquals(NativeThemeMode.SYSTEM, refreshedLight!!.mode)
        assertTrue(refreshedLight.systemIsDaylight)
        assertTrue(refreshedLight.effectiveIsDaylight)
        assertEquals(EdgeToEdgeWindowPolicy.LIGHT_SURFACE_COLOR_HEX, refreshedLight.surfaceColorHex)
        assertEquals(3L, refreshedLight.seq)
    }

    @Test
    fun coldStartManualModeInitializedFromRealSystemPolarityRestoresAccuratelyOnReturnToSystem() {
        // Cold start in persisted DARK mode while real OS is light (UI_MODE_NIGHT_NO).
        val darkTracker = SystemThemeStateTracker(
            initialMode = NativeThemeMode.DARK,
            initialUiMode = Configuration.UI_MODE_NIGHT_NO,
        )
        assertEquals(NativeThemeMode.DARK, darkTracker.snapshot().mode)
        assertTrue(darkTracker.snapshot().systemIsDaylight)
        assertFalse(darkTracker.snapshot().effectiveIsDaylight)

        // Global system resource reports OS flipped to night while still in manual DARK mode:
        // systemIsDaylight updates while effectiveIsDaylight remains dark.
        val updatedWhileDark = darkTracker.updateSystemUiMode(
            uiMode = Configuration.UI_MODE_NIGHT_YES,
            isAppNightModeOverridden = false,
        )
        assertNotNull(updatedWhileDark)
        assertEquals(NativeThemeMode.DARK, updatedWhileDark!!.mode)
        assertFalse(updatedWhileDark.systemIsDaylight)
        assertFalse(updatedWhileDark.effectiveIsDaylight)
        assertEquals(1L, updatedWhileDark.seq)

        // Switching back to SYSTEM restores real OS night polarity.
        val systemNight = darkTracker.setThemeMode(
            mode = NativeThemeMode.SYSTEM,
            refreshedSystemUiMode = Configuration.UI_MODE_NIGHT_YES,
        )
        assertNotNull(systemNight)
        assertEquals(NativeThemeMode.SYSTEM, systemNight!!.mode)
        assertFalse(systemNight.systemIsDaylight)
        assertFalse(systemNight.effectiveIsDaylight)
        assertEquals(2L, systemNight.seq)

        // Cold start in persisted LIGHT mode while real OS is dark (UI_MODE_NIGHT_YES).
        val lightTracker = SystemThemeStateTracker(
            initialMode = NativeThemeMode.LIGHT,
            initialUiMode = Configuration.UI_MODE_NIGHT_YES,
        )
        assertEquals(NativeThemeMode.LIGHT, lightTracker.snapshot().mode)
        assertFalse(lightTracker.snapshot().systemIsDaylight)
        assertTrue(lightTracker.snapshot().effectiveIsDaylight)

        val systemFromLight = lightTracker.setThemeMode(
            mode = NativeThemeMode.SYSTEM,
            refreshedSystemUiMode = Configuration.UI_MODE_NIGHT_YES,
        )
        assertNotNull(systemFromLight)
        assertEquals(NativeThemeMode.SYSTEM, systemFromLight!!.mode)
        assertFalse(systemFromLight.systemIsDaylight)
        assertFalse(systemFromLight.effectiveIsDaylight)
    }

    @Test
    fun resolvesPreferredSystemUiModeWithGlobalResourcesPriorityAndUndefinedFallback() {
        // Global system resources take precedence over polluted applicationContext uiMode.
        val fromGlobal = SystemThemeStateTracker.resolvePreferredSystemUiMode(
            globalSystemUiMode = Configuration.UI_MODE_NIGHT_NO or Configuration.UI_MODE_TYPE_NORMAL,
            applicationUiMode = Configuration.UI_MODE_NIGHT_YES,
            fallbackUiMode = Configuration.UI_MODE_NIGHT_YES,
        )
        assertTrue(fromGlobal.fromGlobalSystemResources)
        assertTrue(SystemThemeStateTracker.resolveSystemIsDaylight(fromGlobal.uiMode))

        // When global system resources return UI_MODE_NIGHT_UNDEFINED, fall back to applicationContext.
        val fromAppFallback = SystemThemeStateTracker.resolvePreferredSystemUiMode(
            globalSystemUiMode = Configuration.UI_MODE_NIGHT_UNDEFINED,
            applicationUiMode = Configuration.UI_MODE_NIGHT_YES,
            fallbackUiMode = Configuration.UI_MODE_NIGHT_NO,
        )
        assertFalse(fromAppFallback.fromGlobalSystemResources)
        assertFalse(SystemThemeStateTracker.resolveSystemIsDaylight(fromAppFallback.uiMode))

        // When both global and applicationContext are null/undefined, fall back to fallbackUiMode.
        val fromActivityFallback = SystemThemeStateTracker.resolvePreferredSystemUiMode(
            globalSystemUiMode = null,
            applicationUiMode = Configuration.UI_MODE_NIGHT_UNDEFINED,
            fallbackUiMode = Configuration.UI_MODE_NIGHT_NO,
        )
        assertFalse(fromActivityFallback.fromGlobalSystemResources)
        assertTrue(SystemThemeStateTracker.resolveSystemIsDaylight(fromActivityFallback.uiMode))
    }

    @Suppress("UNCHECKED_CAST")
    private fun <T> allocateJvmStub(clazz: Class<T>): T {
        val unsafeClass = Class.forName("sun.misc.Unsafe")
        val theUnsafeField = unsafeClass.getDeclaredField("theUnsafe").apply { isAccessible = true }
        val unsafe = theUnsafeField.get(null)
        val allocateMethod = unsafeClass.getMethod("allocateInstance", Class::class.java)
        return allocateMethod.invoke(unsafe, clazz) as T
    }

    @Test
    fun mainActivityReadResolvedSystemUiModePrefersInjectedGlobalProviderAndFallsBackOnUndefined() {
        val activity = allocateJvmStub(MainActivity::class.java)
        activity.globalSystemUiModeProvider = { Configuration.UI_MODE_NIGHT_YES }

        val resolvedFromGlobal = activity.readResolvedSystemUiMode(Configuration.UI_MODE_NIGHT_NO)
        assertTrue(resolvedFromGlobal.fromGlobalSystemResources)
        assertEquals(Configuration.UI_MODE_NIGHT_YES, resolvedFromGlobal.uiMode)

        activity.globalSystemUiModeProvider = { Configuration.UI_MODE_NIGHT_UNDEFINED }
        val resolvedFallback = activity.readResolvedSystemUiMode(Configuration.UI_MODE_NIGHT_NO)
        assertFalse(resolvedFallback.fromGlobalSystemResources)
        assertEquals(Configuration.UI_MODE_NIGHT_NO, resolvedFallback.uiMode)
    }

    @Test
    fun resolvesInitialLightSystemBarsAcrossColdStartAndSavedStateRecreation() {
        val systemLight = SystemThemeStateTracker.buildSnapshot(NativeThemeMode.SYSTEM, systemIsDaylight = true)
        val systemDark = SystemThemeStateTracker.buildSnapshot(NativeThemeMode.SYSTEM, systemIsDaylight = false)
        val manualLight = SystemThemeStateTracker.buildSnapshot(NativeThemeMode.LIGHT, systemIsDaylight = false)

        // 1. 冷启动直接使用最新主题快照的 effectiveIsDaylight。
        assertTrue(
            SystemThemeStateTracker.resolveInitialLightSystemBars(
                isRestoredFromSavedState = false,
                initialThemeSnapshot = systemLight,
                savedLightSystemBarsRequested = false,
                savedThemeModeWireValue = "system",
                savedSystemIsDaylight = true,
            ),
        )

        // 2. 重建且处于 SYSTEM 模式，后台系统从暗色切为浅色 -> 采用最新 effectiveIsDaylight (true)。
        assertTrue(
            SystemThemeStateTracker.resolveInitialLightSystemBars(
                isRestoredFromSavedState = true,
                initialThemeSnapshot = systemLight,
                savedLightSystemBarsRequested = false,
                savedThemeModeWireValue = "system",
                savedSystemIsDaylight = false,
            ),
        )

        // 3. 重建且处于 SYSTEM 模式，后台系统从浅色切为暗色 -> 采用最新 effectiveIsDaylight (false)。
        assertFalse(
            SystemThemeStateTracker.resolveInitialLightSystemBars(
                isRestoredFromSavedState = true,
                initialThemeSnapshot = systemDark,
                savedLightSystemBarsRequested = true,
                savedThemeModeWireValue = "system",
                savedSystemIsDaylight = true,
            ),
        )

        // 4. 重建且旧保存状态缺失极性指纹 -> 采用最新 effectiveIsDaylight。
        assertTrue(
            SystemThemeStateTracker.resolveInitialLightSystemBars(
                isRestoredFromSavedState = true,
                initialThemeSnapshot = systemLight,
                savedLightSystemBarsRequested = false,
                savedThemeModeWireValue = null,
                savedSystemIsDaylight = null,
            ),
        )

        // 5. 重建且处于 SYSTEM 模式、系统极性未变化 -> 保留前端显式请求的 lightSystemBarsRequested。
        assertFalse(
            SystemThemeStateTracker.resolveInitialLightSystemBars(
                isRestoredFromSavedState = true,
                initialThemeSnapshot = systemLight,
                savedLightSystemBarsRequested = false,
                savedThemeModeWireValue = "system",
                savedSystemIsDaylight = true,
            ),
        )

        // 6. 重建且主题模式发生变化 -> 采用最新 effectiveIsDaylight。
        assertTrue(
            SystemThemeStateTracker.resolveInitialLightSystemBars(
                isRestoredFromSavedState = true,
                initialThemeSnapshot = manualLight,
                savedLightSystemBarsRequested = false,
                savedThemeModeWireValue = "dark",
                savedSystemIsDaylight = false,
            ),
        )

        // 7. 重建且手动模式未变化 -> 保留前端显式请求的 lightSystemBarsRequested。
        assertFalse(
            SystemThemeStateTracker.resolveInitialLightSystemBars(
                isRestoredFromSavedState = true,
                initialThemeSnapshot = manualLight,
                savedLightSystemBarsRequested = false,
                savedThemeModeWireValue = "light",
                savedSystemIsDaylight = true,
            ),
        )
    }

    @Test
    fun intentStatePersistsAndRestoresThemePolarityFingerprintAndHandlesLegacyMap() {
        val original = MainActivityIntentState().apply {
            lightSystemBarsRequested = true
            savedThemeModeWireValue = NativeThemeMode.SYSTEM.wireValue
            savedSystemIsDaylight = false
        }
        val savedMap = original.saveToMap()
        val restored = MainActivityIntentState()
        restored.restoreFromMap(savedMap)
        assertTrue(restored.lightSystemBarsRequested)
        assertEquals("system", restored.savedThemeModeWireValue)
        assertEquals(false, restored.savedSystemIsDaylight)

        // 旧版保存状态不含主题指纹字段时，应恢复为 null。
        val legacyRestored = MainActivityIntentState()
        legacyRestored.restoreFromMap(
            mapOf(
                MainActivityIntentState.KEY_LIGHT_SYSTEM_BARS to true,
            ),
        )
        assertTrue(legacyRestored.lightSystemBarsRequested)
        assertNull(legacyRestored.savedThemeModeWireValue)
        assertNull(legacyRestored.savedSystemIsDaylight)
    }

    @Test
    @Suppress("DEPRECATION")
    fun webViewDarkeningPolicyFollowsAlgorithmicDarkeningThenLegacyForceDarkFallback() {
        assertEquals(
            WebViewDarkeningGuardAction.DISABLE_ALGORITHMIC_DARKENING,
            MainActivity.resolveWebViewDarkeningGuardAction(
                isAlgorithmicDarkeningSupported = true,
                isLegacyForceDarkSupported = true,
            ),
        )
        assertEquals(
            WebViewDarkeningGuardAction.DISABLE_LEGACY_FORCE_DARK,
            MainActivity.resolveWebViewDarkeningGuardAction(
                isAlgorithmicDarkeningSupported = false,
                isLegacyForceDarkSupported = true,
            ),
        )
        assertEquals(
            WebViewDarkeningGuardAction.NONE,
            MainActivity.resolveWebViewDarkeningGuardAction(
                isAlgorithmicDarkeningSupported = false,
                isLegacyForceDarkSupported = false,
            ),
        )

        val activity = allocateJvmStub(MainActivity::class.java)

        var algorithmicCalls = 0
        var legacyForceDarkCalls = 0
        val actionModern = activity.applyWebViewDarkeningPolicy(
            settings = null,
            isFeatureSupported = { it == WebViewFeature.ALGORITHMIC_DARKENING || it == WebViewFeature.FORCE_DARK },
            disableAlgorithmicDarkening = { algorithmicCalls += 1 },
            disableLegacyForceDark = { legacyForceDarkCalls += 1 },
        )
        assertEquals(WebViewDarkeningGuardAction.DISABLE_ALGORITHMIC_DARKENING, actionModern)
        assertEquals(1, algorithmicCalls)
        assertEquals(0, legacyForceDarkCalls)

        val actionLegacy = activity.applyWebViewDarkeningPolicy(
            settings = null,
            isFeatureSupported = { it == WebViewFeature.FORCE_DARK },
            disableAlgorithmicDarkening = { algorithmicCalls += 1 },
            disableLegacyForceDark = { legacyForceDarkCalls += 1 },
        )
        assertEquals(WebViewDarkeningGuardAction.DISABLE_LEGACY_FORCE_DARK, actionLegacy)
        assertEquals(1, algorithmicCalls)
        assertEquals(1, legacyForceDarkCalls)

        val actionNone = activity.applyWebViewDarkeningPolicy(
            settings = null,
            isFeatureSupported = { false },
            disableAlgorithmicDarkening = { algorithmicCalls += 1 },
            disableLegacyForceDark = { legacyForceDarkCalls += 1 },
        )
        assertEquals(WebViewDarkeningGuardAction.NONE, actionNone)
        assertEquals(1, algorithmicCalls)
        assertEquals(1, legacyForceDarkCalls)
    }

    @Test
    fun v29StylesDisablesForceDarkWithoutBreakingBaseStylesOrCutoutInheritance() {
        val resDir = resolveAndroidResDir()
        val baseStyles = File(resDir, "values/styles.xml")
        val v29Styles = File(resDir, "values-v29/styles.xml")

        assertTrue("values-v29/styles.xml must exist", v29Styles.isFile)
        val baseContent = baseStyles.readText()
        val v29Content = v29Styles.readText()

        assertFalse(
            "values/styles.xml must not declare API 29+ android:forceDarkAllowed (minSdk=24 UnusedAttribute)",
            baseContent.contains("android:forceDarkAllowed"),
        )
        assertTrue(v29Content.contains("""name="Base.AppTheme""""))
        assertTrue(v29Content.contains("""parent="Theme.AppCompat.DayNight.NoActionBar""""))
        assertTrue(v29Content.contains("""<item name="android:forceDarkAllowed">false</item>"""))
        assertTrue(v29Content.contains("@color/folia_window_background"))
    }
}
