package top.izuna.foliamajor.android

// 覆盖系统健康评估器 API 分层、FoliaAndroidPlugin 健康快照与渠道跳转兜底、以及 MainActivity 回前台通知恢复闭环的纯 JVM 单测。
import android.content.ActivityNotFoundException
import android.content.Intent
import android.provider.Settings
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.media.MediaPlaybackService
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

class AndroidSystemHealthTest {

    private class CapturingPluginCall(
        methodName: String,
        data: JSObject = JSObject(),
    ) : PluginCall(null, "FoliaAndroid", "cb-health", methodName, data) {
        val resolveCount = AtomicInteger(0)
        val rejectCount = AtomicInteger(0)
        val resolvedData = AtomicReference<JSObject?>()
        val rejectedMessage = AtomicReference<String?>()

        override fun resolve() {
            resolveCount.incrementAndGet()
        }

        override fun resolve(data: JSObject?) {
            resolveCount.incrementAndGet()
            resolvedData.set(data)
        }

        override fun reject(msg: String?) {
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
        }

        override fun reject(msg: String?, ex: Exception?) {
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
        }
    }

    private class RecordingProbe(
        var ignoringBattery: Boolean? = true,
        var powerSave: Boolean? = false,
        var backgroundRestricted: Boolean? = false,
        var notificationsEnabled: Boolean? = true,
        var postNotificationsGranted: Boolean? = true,
        var mediaChannelMuted: Boolean? = false,
    ) : SystemHealthProbe {
        var ignoringBatteryCalls = 0
        var powerSaveCalls = 0
        var backgroundRestrictedCalls = 0
        var notificationsEnabledCalls = 0
        var postNotificationsCalls = 0
        var mediaChannelMutedCalls = 0
        var lastChannelId: String? = null
        var lastPackageName: String? = null

        override fun isIgnoringBatteryOptimizations(packageName: String): Boolean? {
            ignoringBatteryCalls += 1
            lastPackageName = packageName
            return ignoringBattery
        }

        override fun isPowerSaveMode(): Boolean? {
            powerSaveCalls += 1
            return powerSave
        }

        override fun isBackgroundRestricted(): Boolean? {
            backgroundRestrictedCalls += 1
            return backgroundRestricted
        }

        override fun areNotificationsEnabled(): Boolean? {
            notificationsEnabledCalls += 1
            return notificationsEnabled
        }

        override fun isPostNotificationsPermissionGranted(): Boolean? {
            postNotificationsCalls += 1
            return postNotificationsGranted
        }

        override fun isMediaChannelMuted(channelId: String): Boolean? {
            mediaChannelMutedCalls += 1
            lastChannelId = channelId
            return mediaChannelMuted
        }
    }

    private class RecordingIntent(val recordedAction: String) : Intent(recordedAction) {
        val extrasMap = LinkedHashMap<String, String?>()

        override fun putExtra(name: String?, value: String?): Intent {
            if (name != null) {
                extrasMap[name] = value
            }
            return this
        }

        override fun addFlags(flags: Int): Intent = this
    }

    @Test
    fun evaluatorGatesSystemQueriesAcrossSdkThresholdsAndAppliesSafeDefaults() {
        // API 22 (< 23): only powerSaveMode is queried; all higher-API checks use safe defaults.
        val probe22 = RecordingProbe(
            ignoringBattery = false,
            powerSave = true,
            backgroundRestricted = true,
            notificationsEnabled = false,
            postNotificationsGranted = false,
            mediaChannelMuted = true,
        )
        val snap22 = AndroidSystemHealthEvaluator(sdkIntProvider = { 22 }, probe = probe22)
            .evaluate("top.izuna.foliamajor.android")
        assertEquals(22, snap22.sdkInt)
        assertTrue(snap22.ignoringBatteryOptimizations)
        assertTrue(snap22.powerSaveMode)
        assertFalse(snap22.backgroundRestricted)
        assertTrue(snap22.notificationsEnabled)
        assertTrue(snap22.notificationPermissionGranted)
        assertFalse(snap22.mediaChannelMuted)
        assertTrue(snap22.notificationsUsable)
        assertTrue(snap22.hasBatteryRestriction)
        assertEquals(0, probe22.ignoringBatteryCalls)
        assertEquals(1, probe22.powerSaveCalls)
        assertEquals(0, probe22.notificationsEnabledCalls)
        assertEquals(0, probe22.mediaChannelMutedCalls)
        assertEquals(0, probe22.backgroundRestrictedCalls)
        assertEquals(0, probe22.postNotificationsCalls)

        // API 26: queries battery optimization (23+), notificationsEnabled (24+), and mediaChannelMuted (26+),
        // but NOT backgroundRestricted (28+) or POST_NOTIFICATIONS (33+).
        val probe26 = RecordingProbe(
            ignoringBattery = false,
            powerSave = false,
            backgroundRestricted = true,
            notificationsEnabled = true,
            postNotificationsGranted = false,
            mediaChannelMuted = true,
        )
        val snap26 = AndroidSystemHealthEvaluator(sdkIntProvider = { 26 }, probe = probe26)
            .evaluate("top.izuna.foliamajor.android")
        assertFalse(snap26.ignoringBatteryOptimizations)
        assertFalse(snap26.backgroundRestricted)
        assertTrue(snap26.notificationsEnabled)
        assertTrue(snap26.notificationPermissionGranted)
        assertTrue(snap26.mediaChannelMuted)
        assertFalse(snap26.notificationsUsable)
        assertTrue(snap26.hasBatteryRestriction)
        assertEquals(MediaPlaybackService.CHANNEL_ID, probe26.lastChannelId)
        assertEquals(1, probe26.ignoringBatteryCalls)
        assertEquals(1, probe26.notificationsEnabledCalls)
        assertEquals(1, probe26.mediaChannelMutedCalls)
        assertEquals(0, probe26.backgroundRestrictedCalls)
        assertEquals(0, probe26.postNotificationsCalls)

        // API 28: adds backgroundRestricted, still does not query POST_NOTIFICATIONS (33+).
        val probe28 = RecordingProbe(
            ignoringBattery = true,
            powerSave = false,
            backgroundRestricted = true,
            notificationsEnabled = false,
            postNotificationsGranted = false,
            mediaChannelMuted = false,
        )
        val snap28 = AndroidSystemHealthEvaluator(sdkIntProvider = { 28 }, probe = probe28)
            .evaluate("top.izuna.foliamajor.android")
        assertTrue(snap28.backgroundRestricted)
        assertFalse(snap28.notificationsEnabled)
        assertTrue(snap28.notificationPermissionGranted)
        assertFalse(snap28.notificationsUsable)
        assertTrue(snap28.hasBatteryRestriction)
        assertEquals(1, probe28.backgroundRestrictedCalls)
        assertEquals(0, probe28.postNotificationsCalls)

        // API 33+: queries every signal including POST_NOTIFICATIONS.
        val probe33 = RecordingProbe(
            ignoringBattery = true,
            powerSave = false,
            backgroundRestricted = false,
            notificationsEnabled = true,
            postNotificationsGranted = false,
            mediaChannelMuted = false,
        )
        val snap33 = AndroidSystemHealthEvaluator(sdkIntProvider = { 33 }, probe = probe33)
            .evaluate("top.izuna.foliamajor.android")
        assertFalse(snap33.notificationPermissionGranted)
        assertFalse(snap33.notificationsUsable)
        assertFalse(snap33.hasBatteryRestriction)
        assertEquals(1, probe33.postNotificationsCalls)

        // Null probe responses degrade safely without throwing or false alarms.
        val nullProbe = RecordingProbe(
            ignoringBattery = null,
            powerSave = null,
            backgroundRestricted = null,
            notificationsEnabled = null,
            postNotificationsGranted = null,
            mediaChannelMuted = null,
        )
        val snapNull = AndroidSystemHealthEvaluator(sdkIntProvider = { 34 }, probe = nullProbe)
            .evaluate("top.izuna.foliamajor.android")
        assertTrue(snapNull.ignoringBatteryOptimizations)
        assertFalse(snapNull.powerSaveMode)
        assertFalse(snapNull.backgroundRestricted)
        assertTrue(snapNull.notificationsEnabled)
        assertTrue(snapNull.notificationPermissionGranted)
        assertFalse(snapNull.mediaChannelMuted)
        assertTrue(snapNull.notificationsUsable)
        assertFalse(snapNull.hasBatteryRestriction)
    }

    @Test
    fun pluginGetSystemHealthStatusResolvesStructuredSnapshotAndHandlesErrors() {
        val plugin = FoliaAndroidPlugin().apply {
            packageNameOverride = "top.izuna.foliamajor.android"
            systemHealthStatusOverride = {
                AndroidSystemHealthSnapshot(
                    sdkInt = 34,
                    ignoringBatteryOptimizations = false,
                    powerSaveMode = true,
                    backgroundRestricted = true,
                    notificationsEnabled = true,
                    notificationPermissionGranted = true,
                    mediaChannelMuted = true,
                )
            }
        }
        try {
            val call = CapturingPluginCall("getSystemHealthStatus")
            plugin.getSystemHealthStatus(call)
            assertEquals(1, call.resolveCount.get())
            val payload = call.resolvedData.get()
            assertEquals(34, payload?.getInteger("sdkInt"))
            assertEquals(false, payload?.getBoolean("ignoringBatteryOptimizations"))
            assertEquals(true, payload?.getBoolean("powerSaveMode"))
            assertEquals(true, payload?.getBoolean("backgroundRestricted"))
            assertEquals(true, payload?.getBoolean("notificationsEnabled"))
            assertEquals(true, payload?.getBoolean("notificationPermissionGranted"))
            assertEquals(true, payload?.getBoolean("mediaChannelMuted"))
            assertEquals(MediaPlaybackService.CHANNEL_ID, payload?.getString("mediaChannelId"))
            assertEquals(false, payload?.getBoolean("notificationsUsable"))
            assertEquals(true, payload?.getBoolean("hasBatteryRestriction"))

            plugin.systemHealthStatusOverride = { throw IllegalStateException("service error") }
            val errorCall = CapturingPluginCall("getSystemHealthStatus")
            plugin.getSystemHealthStatus(errorCall)
            assertEquals(1, errorCall.rejectCount.get())
            assertEquals("Failed to query Android system health status", errorCall.rejectedMessage.get())
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun pluginOpenAppSettingsSupportsNotificationChannelWithApiGateAndFallbackChain() {
        val createdIntents = mutableListOf<RecordingIntent>()
        val plugin = FoliaAndroidPlugin().apply {
            mainThreadPosterOverride = { it.run() }
            packageNameOverride = "top.izuna.foliamajor.android"
            settingsIntentFactory = { action ->
                RecordingIntent(action).also { createdIntents.add(it) }
            }
        }
        try {
            // 1) API 26+: targets ACTION_CHANNEL_NOTIFICATION_SETTINGS with package & folia_media_playback channel extras.
            plugin.sdkIntProvider = { 26 }
            plugin.startActivityOverride = {}
            val call26 = CapturingPluginCall("openAppSettings", JSObject().apply { put("target", "notification_channel") })
            plugin.openAppSettings(call26)
            assertEquals(1, call26.resolveCount.get())
            assertEquals(1, createdIntents.size)
            assertEquals(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS, createdIntents[0].recordedAction)
            assertEquals("top.izuna.foliamajor.android", createdIntents[0].extrasMap[Settings.EXTRA_APP_PACKAGE])
            assertEquals(MediaPlaybackService.CHANNEL_ID, createdIntents[0].extrasMap[Settings.EXTRA_CHANNEL_ID])

            // 2) API 25 (< 26): degrades directly to ACTION_APPLICATION_DETAILS_SETTINGS.
            createdIntents.clear()
            plugin.sdkIntProvider = { 25 }
            val call25 = CapturingPluginCall("openAppSettings", JSObject().apply { put("target", "notification_channel") })
            plugin.openAppSettings(call25)
            assertEquals(1, call25.resolveCount.get())
            assertEquals(listOf(Settings.ACTION_APPLICATION_DETAILS_SETTINGS), createdIntents.map { it.recordedAction })

            // 3) API 26+: channel intent fails -> falls back to ACTION_APP_NOTIFICATION_SETTINGS.
            createdIntents.clear()
            plugin.sdkIntProvider = { 33 }
            var attempt = 0
            plugin.startActivityOverride = {
                attempt += 1
                if (attempt == 1) throw ActivityNotFoundException("missing channel screen")
            }
            val fallbackToAppNotif = CapturingPluginCall(
                "openAppSettings",
                JSObject().apply { put("target", "notification_channel") },
            )
            plugin.openAppSettings(fallbackToAppNotif)
            assertEquals(1, fallbackToAppNotif.resolveCount.get())
            assertEquals(
                listOf(
                    Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS,
                    Settings.ACTION_APP_NOTIFICATION_SETTINGS,
                ),
                createdIntents.map { it.recordedAction },
            )

            // 4) API 26+: both channel and app notification intents fail -> falls back to ACTION_APPLICATION_DETAILS_SETTINGS.
            createdIntents.clear()
            attempt = 0
            plugin.startActivityOverride = {
                attempt += 1
                if (attempt <= 2) throw ActivityNotFoundException("missing notification screens")
            }
            val fallbackToDetails = CapturingPluginCall(
                "openAppSettings",
                JSObject().apply { put("target", "notification_channel") },
            )
            plugin.openAppSettings(fallbackToDetails)
            assertEquals(1, fallbackToDetails.resolveCount.get())
            assertEquals(
                listOf(
                    Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS,
                    Settings.ACTION_APP_NOTIFICATION_SETTINGS,
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                ),
                createdIntents.map { it.recordedAction },
            )

            // 5) All three fail -> rejects cleanly.
            createdIntents.clear()
            plugin.startActivityOverride = { throw ActivityNotFoundException("no settings") }
            val allFail = CapturingPluginCall(
                "openAppSettings",
                JSObject().apply { put("target", "notification_channel") },
            )
            plugin.openAppSettings(allFail)
            assertEquals(1, allFail.rejectCount.get())
            assertEquals("Failed to open Android system settings", allFail.rejectedMessage.get())
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun mainActivityResumeTriggersRepostWhenNotificationsRecoverFromToggleOrChannelMute() {
        // Pure transition helper checks.
        assertTrue(MainActivity.shouldRepostNotificationOnAvailabilityChange(false, true))
        assertFalse(MainActivity.shouldRepostNotificationOnAvailabilityChange(true, true))
        assertFalse(MainActivity.shouldRepostNotificationOnAvailabilityChange(true, false))
        assertFalse(MainActivity.shouldRepostNotificationOnAvailabilityChange(false, false))

        // End-to-end MainActivity recovery tracking across resume cycles.
        val unsafeClass = Class.forName("sun.misc.Unsafe")
        val unsafeField = unsafeClass.getDeclaredField("theUnsafe").apply { isAccessible = true }
        val unsafe = unsafeField.get(null)
        val allocateInstance = unsafeClass.getMethod("allocateInstance", Class::class.java)
        val activity = allocateInstance.invoke(unsafe, MainActivity::class.java) as MainActivity
        var notificationsEnabled = false
        var channelMuted = true
        var permissionGranted = true
        val repostCount = AtomicInteger(0)

        activity.sdkIntProvider = { 34 }
        activity.notificationPermissionChecker = { permissionGranted }
        activity.notificationAvailabilityChecker = {
            permissionGranted && notificationsEnabled && !channelMuted
        }
        activity.notificationRepostHandler = { repostCount.incrementAndGet() }

        // 1) Initial resume while master toggle is off & channel muted -> no repost.
        assertFalse(activity.checkAndRepostNotificationOnResume())
        assertEquals(0, repostCount.get())

        // 2) User enables master toggle, but channel is still muted -> still unusable, no repost.
        notificationsEnabled = true
        assertFalse(activity.checkAndRepostNotificationOnResume())
        assertEquals(0, repostCount.get())

        // 3) User unmutes folia_media_playback channel and returns to foreground -> triggers repost!
        channelMuted = false
        assertTrue(activity.checkAndRepostNotificationOnResume())
        assertEquals(1, repostCount.get())

        // 4) Subsequent resume while already usable -> no duplicate repost.
        assertFalse(activity.checkAndRepostNotificationOnResume())
        assertEquals(1, repostCount.get())

        // 5) User disables master toggle, returns -> no repost; then re-enables master toggle -> triggers repost again.
        notificationsEnabled = false
        assertFalse(activity.checkAndRepostNotificationOnResume())
        assertEquals(1, repostCount.get())

        notificationsEnabled = true
        assertTrue(activity.checkAndRepostNotificationOnResume())
        assertEquals(2, repostCount.get())
    }
}
