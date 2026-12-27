package top.izuna.foliamajor.android

// 校验 AndroidX 启动屏首帧保持条件、安全超时兜底以及 MainActivity/capacitor.config.ts 契约的纯 JVM 单测。

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.atomic.AtomicLong

class SplashScreenHoldControllerTest {

    @Test
    fun keepsSplashUntilWebViewReadyAndReleasesImmediatelyWhenReady() {
        val nowMs = AtomicLong(1_000L)
        val controller = SplashScreenHoldController(
            maxHoldMs = 2_500L,
            clockMs = { nowMs.get() },
        )

        assertTrue(controller.shouldKeepOnScreen())
        nowMs.set(2_000L)
        assertTrue(controller.shouldKeepOnScreen())

        controller.markWebViewReady()
        assertTrue(controller.isWebViewReady)
        assertFalse(controller.shouldKeepOnScreen())
    }

    @Test
    fun releasesSplashWhenSafetyTimeoutElapsesWithoutWebViewReady() {
        val nowMs = AtomicLong(5_000L)
        val controller = SplashScreenHoldController(
            maxHoldMs = 2_500L,
            clockMs = { nowMs.get() },
        )

        assertTrue(controller.shouldKeepOnScreen())
        nowMs.set(7_499L)
        assertTrue(controller.shouldKeepOnScreen())

        nowMs.set(7_500L)
        assertFalse(controller.shouldKeepOnScreen())
        assertFalse(controller.isWebViewReady)
    }

    @Test
    fun releasesSplashSafelyOnClockRegressionOrZeroLimit() {
        val nowMs = AtomicLong(10_000L)
        val controller = SplashScreenHoldController(
            maxHoldMs = 2_500L,
            clockMs = { nowMs.get() },
        )
        nowMs.set(9_999L)
        assertFalse(controller.shouldKeepOnScreen())

        val zeroLimit = SplashScreenHoldController(maxHoldMs = 0L, clockMs = { 100L })
        assertFalse(zeroLimit.shouldKeepOnScreen())
    }

    @Test
    fun mainActivityInstallsSplashBeforeSuperOnCreateAndCapacitorDisablesHardcodedDarkHold() {
        val repoRoot = locateRepoRoot()
        val mainActivity = File(
            repoRoot,
            "android/app/src/main/java/top/izuna/foliamajor/android/MainActivity.kt",
        ).readText()
        val installIdx = mainActivity.indexOf("installSplashScreen()")
        val superOnCreateIdx = mainActivity.indexOf("super.onCreate(savedInstanceState)")
        assertTrue("MainActivity.onCreate must call installSplashScreen()", installIdx > 0)
        assertTrue("MainActivity.onCreate must call super.onCreate(savedInstanceState)", superOnCreateIdx > 0)
        assertTrue(
            "installSplashScreen() must be called before super.onCreate(savedInstanceState)",
            installIdx < superOnCreateIdx,
        )
        assertTrue(
            "MainActivity must bind setKeepOnScreenCondition",
            mainActivity.contains("setKeepOnScreenCondition"),
        )
        assertTrue(
            "MainActivity must resolve folia_window_background",
            mainActivity.contains("R.color.folia_window_background"),
        )

        val capacitorConfig = File(repoRoot, "capacitor.config.ts").readText()
        assertFalse(
            "capacitor.config.ts must not hardcode launchShowDuration: 600",
            capacitorConfig.contains("launchShowDuration: 600"),
        )
        assertTrue(
            "capacitor.config.ts should set launchShowDuration: 0",
            capacitorConfig.contains("launchShowDuration: 0"),
        )
    }

    private fun locateRepoRoot(): File {
        val cwd = File(System.getProperty("user.dir") ?: ".")
        val candidates = listOf(cwd, cwd.parentFile, cwd.parentFile?.parentFile)
        return candidates.firstOrNull { it != null && File(it, "capacitor.config.ts").isFile }
            ?: error("Could not locate repo root from ${cwd.absolutePath}")
    }
}
