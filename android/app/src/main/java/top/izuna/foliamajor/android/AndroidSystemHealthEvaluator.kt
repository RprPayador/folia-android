package top.izuna.foliamajor.android

// 评估 Android 后台省电受限、通知权限、通知总开关与媒体通知渠道静音状态的纯 Kotlin 健康快照评估器。
import android.Manifest
import android.app.ActivityManager
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.PowerManager
import androidx.core.content.ContextCompat
import top.izuna.foliamajor.android.media.MediaPlaybackService

/**
 * Structured snapshot of Android power, background-restriction, and media notification health.
 */
data class AndroidSystemHealthSnapshot(
    val sdkInt: Int,
    val ignoringBatteryOptimizations: Boolean,
    val powerSaveMode: Boolean,
    val backgroundRestricted: Boolean,
    val notificationsEnabled: Boolean,
    val notificationPermissionGranted: Boolean,
    val mediaChannelMuted: Boolean,
    val mediaChannelId: String = MediaPlaybackService.CHANNEL_ID,
) {
    /** True when runtime permission, app notification toggle, and media playback channel all permit notifications. */
    val notificationsUsable: Boolean
        get() = notificationPermissionGranted && notificationsEnabled && !mediaChannelMuted

    /** True when any battery optimization, power-save mode, or background restriction applies to the app. */
    val hasBatteryRestriction: Boolean
        get() = !ignoringBatteryOptimizations || powerSaveMode || backgroundRestricted
}

/**
 * Injectable system-service probe so [AndroidSystemHealthEvaluator] can be verified in pure JVM tests
 * across all Android API level thresholds without requiring Robolectric or an emulator.
 */
interface SystemHealthProbe {
    fun isIgnoringBatteryOptimizations(packageName: String): Boolean?
    fun isPowerSaveMode(): Boolean?
    fun isBackgroundRestricted(): Boolean?
    fun areNotificationsEnabled(): Boolean?
    fun isPostNotificationsPermissionGranted(): Boolean?
    fun isMediaChannelMuted(channelId: String): Boolean?
}

/**
 * Production [SystemHealthProbe] backed by Android's [PowerManager], [ActivityManager],
 * [NotificationManager], and [ContextCompat.checkSelfPermission]. Every platform call is SDK-guarded
 * and wrapped in [runCatching] so missing services or OEM ROM quirks degrade gracefully.
 */
class AndroidSystemHealthProbe(
    private val context: Context,
    private val sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
    private val logger: FoliaNativeLogger = FoliaNativeLogger.NOOP,
) : SystemHealthProbe {

    override fun isIgnoringBatteryOptimizations(packageName: String): Boolean? {
        if (!isAtLeastSdk(Build.VERSION_CODES.M, sdkIntProvider)) return true
        return runCatching {
            val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return@runCatching null
            pm.isIgnoringBatteryOptimizations(packageName)
        }.onFailure { err ->
            logger.warn("isIgnoringBatteryOptimizations", "Failed to query battery optimization exemption", err)
        }.getOrNull()
    }

    override fun isPowerSaveMode(): Boolean? {
        if (!isAtLeastSdk(Build.VERSION_CODES.LOLLIPOP, sdkIntProvider)) return false
        return runCatching {
            val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return@runCatching null
            pm.isPowerSaveMode
        }.onFailure { err ->
            logger.warn("isPowerSaveMode", "Failed to query power save mode", err)
        }.getOrNull()
    }

    override fun isBackgroundRestricted(): Boolean? {
        if (!isAtLeastSdk(Build.VERSION_CODES.P, sdkIntProvider)) return false
        return runCatching {
            val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return@runCatching null
            am.isBackgroundRestricted
        }.onFailure { err ->
            logger.warn("isBackgroundRestricted", "Failed to query background restriction state", err)
        }.getOrNull()
    }

    override fun areNotificationsEnabled(): Boolean? {
        if (!isAtLeastSdk(Build.VERSION_CODES.N, sdkIntProvider)) return true
        return runCatching {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                ?: return@runCatching null
            nm.areNotificationsEnabled()
        }.onFailure { err ->
            logger.warn("areNotificationsEnabled", "Failed to query app notification enabled state", err)
        }.getOrNull()
    }

    override fun isPostNotificationsPermissionGranted(): Boolean? {
        if (!isAtLeastSdk(Build.VERSION_CODES.TIRAMISU, sdkIntProvider)) return true
        return runCatching {
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
        }.onFailure { err ->
            logger.warn("isPostNotificationsPermissionGranted", "Failed to query POST_NOTIFICATIONS permission", err)
        }.getOrNull()
    }

    override fun isMediaChannelMuted(channelId: String): Boolean? {
        if (!isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) return false
        return runCatching {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                ?: return@runCatching null
            val channel = nm.getNotificationChannel(channelId) ?: return@runCatching false
            channel.importance == NotificationManager.IMPORTANCE_NONE
        }.onFailure { err ->
            logger.warn("isMediaChannelMuted", "Failed to query media notification channel state", err)
        }.getOrNull()
    }
}

/**
 * Evaluates an [AndroidSystemHealthSnapshot] with strict API-level gating and safe fallback defaults
 * when individual system services are unavailable.
 */
class AndroidSystemHealthEvaluator(
    private val sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
    private val probe: SystemHealthProbe,
) {
    fun evaluate(
        packageName: String,
        channelId: String = MediaPlaybackService.CHANNEL_ID,
    ): AndroidSystemHealthSnapshot {
        val sdkInt = sdkIntProvider()
        val ignoringBatteryOptimizations = if (isAtLeastSdk(Build.VERSION_CODES.M, sdkIntProvider)) {
            probe.isIgnoringBatteryOptimizations(packageName) ?: true
        } else {
            true
        }
        val powerSaveMode = if (isAtLeastSdk(Build.VERSION_CODES.LOLLIPOP, sdkIntProvider)) {
            probe.isPowerSaveMode() ?: false
        } else {
            false
        }
        val backgroundRestricted = if (isAtLeastSdk(Build.VERSION_CODES.P, sdkIntProvider)) {
            probe.isBackgroundRestricted() ?: false
        } else {
            false
        }
        val notificationsEnabled = if (isAtLeastSdk(Build.VERSION_CODES.N, sdkIntProvider)) {
            probe.areNotificationsEnabled() ?: true
        } else {
            true
        }
        val notificationPermissionGranted = if (isAtLeastSdk(Build.VERSION_CODES.TIRAMISU, sdkIntProvider)) {
            probe.isPostNotificationsPermissionGranted() ?: true
        } else {
            true
        }
        val mediaChannelMuted = if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) {
            probe.isMediaChannelMuted(channelId) ?: false
        } else {
            false
        }
        return AndroidSystemHealthSnapshot(
            sdkInt = sdkInt,
            ignoringBatteryOptimizations = ignoringBatteryOptimizations,
            powerSaveMode = powerSaveMode,
            backgroundRestricted = backgroundRestricted,
            notificationsEnabled = notificationsEnabled,
            notificationPermissionGranted = notificationPermissionGranted,
            mediaChannelMuted = mediaChannelMuted,
            mediaChannelId = channelId,
        )
    }

    companion object {
        fun forContext(
            context: Context,
            sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
            logger: FoliaNativeLogger = AndroidNativeLogger("AndroidSystemHealthProbe"),
        ): AndroidSystemHealthEvaluator = AndroidSystemHealthEvaluator(
            sdkIntProvider = sdkIntProvider,
            probe = AndroidSystemHealthProbe(context, sdkIntProvider, logger),
        )

        /**
         * Returns `true` only when effective notification usability transitions from unusable to usable
         * (covering runtime permission grant, app-level notification re-enable, and channel unmute).
         */
        fun shouldRepostNotificationOnAvailabilityRecovery(
            previouslyUsable: Boolean,
            currentlyUsable: Boolean,
        ): Boolean = !previouslyUsable && currentlyUsable
    }
}
