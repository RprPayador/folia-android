package top.izuna.foliamajor.android

// 提供可替换的 Android SDK_INT 读取器与受 Lint @ChecksSdkIntAtLeast 识别的版本守卫，便于纯 JVM 单测覆盖高版本分支。
import android.os.Build
import androidx.annotation.ChecksSdkIntAtLeast

typealias SdkIntProvider = () -> Int

internal val DEFAULT_SDK_INT_PROVIDER: SdkIntProvider = { Build.VERSION.SDK_INT }

/**
 * Evaluates whether the current Android API level (from [sdkIntProvider]) is at least [apiLevel].
 * Annotated with [ChecksSdkIntAtLeast] so Android Lint's `NewApi` and `InlinedApi` checks
 * continue to validate guarded API calls accurately without weakening static analysis.
 */
@ChecksSdkIntAtLeast(parameter = 0)
internal fun isAtLeastSdk(
    apiLevel: Int,
    sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
): Boolean = sdkIntProvider() >= apiLevel
