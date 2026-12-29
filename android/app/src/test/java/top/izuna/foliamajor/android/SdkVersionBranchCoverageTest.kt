package top.izuna.foliamajor.android

// 覆盖全仓所有 Android SDK_INT 条件分支（API 24/26/28/29/31/33/34/35 上下阈值）的纯 Kotlin JVM 单元测试。
import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.PendingIntent
import android.content.ClipData
import android.content.ClipDescription
import android.content.ComponentName
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.content.pm.ResolveInfo
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.net.wifi.WifiManager
import android.os.Build
import android.os.PersistableBundle
import android.provider.Settings
import android.view.KeyEvent
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.ai.InMemoryAesGcmCipher
import top.izuna.foliamajor.android.ai.KeyValueStorage
import top.izuna.foliamajor.android.media.AudioInterruptionEvent
import top.izuna.foliamajor.android.media.AudioInterruptionObserver
import top.izuna.foliamajor.android.media.MediaPlaybackService
import top.izuna.foliamajor.android.media.MediaPlaybackStateSnapshot
import top.izuna.foliamajor.android.media.PlaybackPowerLockPolicy
import top.izuna.foliamajor.android.netease.NeteaseBridge
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import top.izuna.foliamajor.android.source.BrowserPackageResolver
import top.izuna.foliamajor.android.source.SourceProxyRegistry
import top.izuna.foliamajor.android.source.SourceWebViewLoginDialog
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.KeyGenerator

/**
 * Pure-Kotlin JVM unit tests verifying both sides of every Android API level threshold
 * (API 24, 26, 28, 29, 31, 33, 34, 35) across all native classes via injectable `sdkIntProvider`
 * and explicit stub interaction assertions (never relying on silent `returnDefaultValues`).
 */
class SdkVersionBranchCoverageTest {

    @After
    fun tearDown() {
        MediaPlaybackService.activeInstance = null
        MediaPlaybackService.actionListener = null
        MediaPlaybackService.audioInterruptionListener = null
        MediaPlaybackService.resetCloseDismissal()
    }

    private class CapturingPluginCall(
        methodName: String,
        data: JSObject = JSObject(),
    ) : PluginCall(null, "FoliaAndroid", "cb-sdk-branch", methodName, data) {
        val resolvedLatch = CountDownLatch(1)
        val rejectedLatch = CountDownLatch(1)
        val resolveCount = AtomicInteger(0)
        val rejectCount = AtomicInteger(0)
        val resolvedData = AtomicReference<JSObject?>()
        val rejectedMessage = AtomicReference<String?>()

        override fun resolve() {
            resolveCount.incrementAndGet()
            resolvedLatch.countDown()
        }

        override fun resolve(data: JSObject?) {
            resolveCount.incrementAndGet()
            resolvedData.set(data)
            resolvedLatch.countDown()
        }

        override fun reject(msg: String?) {
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
            rejectedLatch.countDown()
        }

        override fun reject(msg: String?, ex: Exception?) {
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
            rejectedLatch.countDown()
        }
    }

    @Suppress("DEPRECATION")
    private class RecordingRenderProcessGoneDetail(
        private val crashed: Boolean,
        private val priority: Int,
    ) : RenderProcessGoneDetail() {
        var didCrashCalls = 0
        var priorityCalls = 0

        override fun didCrash(): Boolean {
            didCrashCalls += 1
            return crashed
        }

        override fun rendererPriorityAtExit(): Int {
            priorityCalls += 1
            return priority
        }
    }

    @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
    private class RecordingPackageManager(
        private val installedPackages: Map<String, PackageInfo> = emptyMap(),
        private val resolvedActivities: List<ResolveInfo> = emptyList(),
    ) : Api33PackageManagerStubBase() {
        var legacyGetPackageInfoCalls = 0
        var api33GetPackageInfoCalls = 0
        var legacyQueryIntentActivitiesCalls = 0
        var api33QueryIntentActivitiesCalls = 0

        override fun getPackageInfo(packageName: String, flags: Int): PackageInfo {
            legacyGetPackageInfoCalls += 1
            return installedPackages[packageName] ?: throw NameNotFoundException(packageName)
        }

        override fun onGetPackageInfoApi33(packageName: String): PackageInfo {
            api33GetPackageInfoCalls += 1
            return installedPackages[packageName] ?: throw NameNotFoundException(packageName)
        }

        override fun queryIntentActivities(intent: Intent, flags: Int): MutableList<ResolveInfo> {
            legacyQueryIntentActivitiesCalls += 1
            return resolvedActivities.toMutableList()
        }

        override fun onQueryIntentActivitiesApi33(intent: Intent): MutableList<ResolveInfo> {
            api33QueryIntentActivitiesCalls += 1
            return resolvedActivities.toMutableList()
        }

        override fun getPackageInfo(versionedPackage: android.content.pm.VersionedPackage, flags: Int): PackageInfo = throw UnsupportedOperationException()
        override fun currentToCanonicalPackageNames(packageNames: Array<out String>): Array<String> = emptyArray()
        override fun canonicalToCurrentPackageNames(packageNames: Array<out String>): Array<String> = emptyArray()
        override fun getLaunchIntentForPackage(packageName: String): Intent? = null
        override fun getLeanbackLaunchIntentForPackage(packageName: String): Intent? = null
        override fun getPackageGids(packageName: String): IntArray = intArrayOf()
        override fun getPackageGids(packageName: String, flags: Int): IntArray = intArrayOf()
        override fun getPackageUid(packageName: String, flags: Int): Int = 0
        override fun getPermissionInfo(permName: String, flags: Int): android.content.pm.PermissionInfo = throw UnsupportedOperationException()
        override fun queryPermissionsByGroup(permissionGroup: String?, flags: Int): MutableList<android.content.pm.PermissionInfo> = mutableListOf()
        override fun getPermissionGroupInfo(groupName: String, flags: Int): android.content.pm.PermissionGroupInfo = throw UnsupportedOperationException()
        override fun getAllPermissionGroups(flags: Int): MutableList<android.content.pm.PermissionGroupInfo> = mutableListOf()
        override fun getApplicationInfo(packageName: String, flags: Int): android.content.pm.ApplicationInfo = throw UnsupportedOperationException()
        override fun getActivityInfo(component: ComponentName, flags: Int): ActivityInfo = throw UnsupportedOperationException()
        override fun getReceiverInfo(component: ComponentName, flags: Int): ActivityInfo = throw UnsupportedOperationException()
        override fun getServiceInfo(component: ComponentName, flags: Int): ServiceInfo = throw UnsupportedOperationException()
        override fun getProviderInfo(component: ComponentName, flags: Int): android.content.pm.ProviderInfo = throw UnsupportedOperationException()
        override fun getInstalledPackages(flags: Int): MutableList<PackageInfo> = mutableListOf()
        override fun getPackagesHoldingPermissions(permissions: Array<out String>, flags: Int): MutableList<PackageInfo> = mutableListOf()
        override fun checkPermission(permName: String, packageName: String): Int = PERMISSION_DENIED
        override fun isPermissionRevokedByPolicy(permName: String, packageName: String): Boolean = false
        override fun addPermission(info: android.content.pm.PermissionInfo): Boolean = false
        override fun addPermissionAsync(info: android.content.pm.PermissionInfo): Boolean = false
        override fun removePermission(permName: String) {}
        override fun checkSignatures(packageName1: String, packageName2: String): Int = SIGNATURE_NO_MATCH
        override fun checkSignatures(uid1: Int, uid2: Int): Int = SIGNATURE_NO_MATCH
        override fun getPackagesForUid(uid: Int): Array<String>? = null
        override fun getNameForUid(uid: Int): String? = null
        override fun getInstalledApplications(flags: Int): MutableList<android.content.pm.ApplicationInfo> = mutableListOf()
        override fun isInstantApp(): Boolean = false
        override fun isInstantApp(packageName: String): Boolean = false
        override fun getInstantAppCookieMaxBytes(): Int = 0
        override fun getInstantAppCookie(): ByteArray = byteArrayOf()
        override fun clearInstantAppCookie() {}
        override fun updateInstantAppCookie(cookie: ByteArray?) {}
        override fun getSystemSharedLibraryNames(): Array<String>? = null
        override fun getSharedLibraries(flags: Int): MutableList<android.content.pm.SharedLibraryInfo> = mutableListOf()
        override fun getChangedPackages(sequenceNumber: Int): android.content.pm.ChangedPackages? = null
        override fun getSystemAvailableFeatures(): Array<android.content.pm.FeatureInfo> = emptyArray()
        override fun hasSystemFeature(featureName: String): Boolean = false
        override fun hasSystemFeature(featureName: String, version: Int): Boolean = false
        override fun resolveActivity(intent: Intent, flags: Int): ResolveInfo? = null
        override fun queryIntentActivityOptions(caller: ComponentName?, specifics: Array<out Intent>?, intent: Intent, flags: Int): MutableList<ResolveInfo> = mutableListOf()
        override fun queryBroadcastReceivers(intent: Intent, flags: Int): MutableList<ResolveInfo> = mutableListOf()
        override fun resolveService(intent: Intent, flags: Int): ResolveInfo? = null
        override fun queryIntentServices(intent: Intent, flags: Int): MutableList<ResolveInfo> = mutableListOf()
        override fun queryIntentContentProviders(intent: Intent, flags: Int): MutableList<ResolveInfo> = mutableListOf()
        override fun resolveContentProvider(authority: String, flags: Int): android.content.pm.ProviderInfo? = null
        override fun queryContentProviders(processName: String?, uid: Int, flags: Int): MutableList<android.content.pm.ProviderInfo> = mutableListOf()
        override fun getInstrumentationInfo(className: ComponentName, flags: Int): android.content.pm.InstrumentationInfo = throw UnsupportedOperationException()
        override fun queryInstrumentation(targetPackage: String, flags: Int): MutableList<android.content.pm.InstrumentationInfo> = mutableListOf()
        override fun getDrawable(packageName: String, resid: Int, appInfo: android.content.pm.ApplicationInfo?): android.graphics.drawable.Drawable? = null
        override fun getActivityIcon(activityName: ComponentName): android.graphics.drawable.Drawable = throw UnsupportedOperationException()
        override fun getActivityIcon(intent: Intent): android.graphics.drawable.Drawable = throw UnsupportedOperationException()
        override fun getActivityBanner(activityName: ComponentName): android.graphics.drawable.Drawable? = null
        override fun getActivityBanner(intent: Intent): android.graphics.drawable.Drawable? = null
        override fun getDefaultActivityIcon(): android.graphics.drawable.Drawable = throw UnsupportedOperationException()
        override fun getApplicationIcon(info: android.content.pm.ApplicationInfo): android.graphics.drawable.Drawable = throw UnsupportedOperationException()
        override fun getApplicationIcon(packageName: String): android.graphics.drawable.Drawable = throw UnsupportedOperationException()
        override fun getApplicationBanner(info: android.content.pm.ApplicationInfo): android.graphics.drawable.Drawable? = null
        override fun getApplicationBanner(packageName: String): android.graphics.drawable.Drawable? = null
        override fun getActivityLogo(activityName: ComponentName): android.graphics.drawable.Drawable? = null
        override fun getActivityLogo(intent: Intent): android.graphics.drawable.Drawable? = null
        override fun getApplicationLogo(info: android.content.pm.ApplicationInfo): android.graphics.drawable.Drawable? = null
        override fun getApplicationLogo(packageName: String): android.graphics.drawable.Drawable? = null
        override fun getUserBadgedIcon(drawable: android.graphics.drawable.Drawable, user: android.os.UserHandle): android.graphics.drawable.Drawable = drawable
        override fun getUserBadgedDrawableForDensity(drawable: android.graphics.drawable.Drawable, user: android.os.UserHandle, badgeLocation: android.graphics.Rect?, badgeDensity: Int): android.graphics.drawable.Drawable = drawable
        override fun getUserBadgedLabel(label: CharSequence, user: android.os.UserHandle): CharSequence = label
        override fun getText(packageName: String, resid: Int, appInfo: android.content.pm.ApplicationInfo?): CharSequence? = null
        override fun getXml(packageName: String, resid: Int, appInfo: android.content.pm.ApplicationInfo?): android.content.res.XmlResourceParser? = null
        override fun getApplicationLabel(info: android.content.pm.ApplicationInfo): CharSequence = ""
        override fun getResourcesForActivity(activityName: ComponentName): android.content.res.Resources = throw UnsupportedOperationException()
        override fun getResourcesForApplication(app: android.content.pm.ApplicationInfo): android.content.res.Resources = throw UnsupportedOperationException()
        override fun getResourcesForApplication(packageName: String): android.content.res.Resources = throw UnsupportedOperationException()
        override fun verifyPendingInstall(id: Int, verificationCode: Int) {}
        override fun extendVerificationTimeout(id: Int, verificationCodeAtTimeout: Int, millisecondsToDelay: Long) {}
        override fun setInstallerPackageName(targetPackage: String, installerPackageName: String?) {}
        override fun getInstallerPackageName(packageName: String): String? = null
        override fun addPackageToPreferred(packageName: String) {}
        override fun removePackageFromPreferred(packageName: String) {}
        override fun getPreferredPackages(flags: Int): MutableList<PackageInfo> = mutableListOf()
        override fun addPreferredActivity(filter: android.content.IntentFilter, match: Int, set: Array<out ComponentName>?, activity: ComponentName) {}
        override fun clearPackagePreferredActivities(packageName: String) {}
        override fun getPreferredActivities(outFilters: MutableList<android.content.IntentFilter>, outActivities: MutableList<ComponentName>, packageName: String?): Int = 0
        override fun setComponentEnabledSetting(componentName: ComponentName, newState: Int, flags: Int) {}
        override fun getComponentEnabledSetting(componentName: ComponentName): Int = COMPONENT_ENABLED_STATE_DEFAULT
        override fun setApplicationEnabledSetting(packageName: String, newState: Int, flags: Int) {}
        override fun getApplicationEnabledSetting(packageName: String): Int = COMPONENT_ENABLED_STATE_DEFAULT
        override fun isSafeMode(): Boolean = false
        override fun setApplicationCategoryHint(packageName: String, categoryHint: Int) {}
        override fun getPackageInstaller(): android.content.pm.PackageInstaller = throw UnsupportedOperationException()
        override fun canRequestPackageInstalls(): Boolean = false
    }

    @Suppress("UNCHECKED_CAST")
    private fun <T> allocateJvmStub(clazz: Class<T>): T {
        val unsafeClass = Class.forName("sun.misc.Unsafe")
        val theUnsafeField = unsafeClass.getDeclaredField("theUnsafe").apply { isAccessible = true }
        val unsafe = theUnsafeField.get(null)
        val allocateMethod = unsafeClass.getMethod("allocateInstance", Class::class.java)
        return allocateMethod.invoke(unsafe, clazz) as T
    }

    private fun newTestSecretStore(): AndroidSourceSecretStore {
        val storage = object : KeyValueStorage {
            val map = LinkedHashMap<String, String>()
            override fun getString(key: String): String? = map[key]
            override fun putString(key: String, value: String) {
                map[key] = value
            }
            override fun remove(key: String) {
                map.remove(key)
            }
        }
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        return AndroidSourceSecretStore(storage, InMemoryAesGcmCipher(keyGen.generateKey()))
    }

    // -----------------------------------------------------------------------
    // 1. MediaPlaybackService (API 24, 26, 29, 31, 33, 34, 35)
    // -----------------------------------------------------------------------

    @Test
    fun mediaPlaybackServiceDispatchStateUpdateSplitsAtApi26() {
        var startServiceCalls = 0
        var startForegroundServiceCalls = 0
        val context = object : ContextWrapper(null) {
            override fun startService(service: Intent?): ComponentName? {
                startServiceCalls += 1
                return null
            }
        }
        val playingState = MediaPlaybackStateSnapshot(
            title = "Track",
            artist = "Artist",
            album = "Album",
            coverUrl = "",
            isPlaying = true,
            durationMs = 180_000L,
            positionMs = 1_000L,
        )

        // API 24 & 25: must use startService, never foregroundServiceStarter
        for (api in listOf(24, 25)) {
            startServiceCalls = 0
            startForegroundServiceCalls = 0
            assertTrue(
                MediaPlaybackService.dispatchStateUpdate(
                    context = context,
                    state = playingState,
                    sdkIntProvider = { api },
                    foregroundServiceStarter = { _, _ -> startForegroundServiceCalls += 1 },
                ),
            )
            assertEquals("API $api should call startService", 1, startServiceCalls)
            assertEquals("API $api should not call startForegroundService", 0, startForegroundServiceCalls)
        }

        // API 26, 31, 35: playing state must use foregroundServiceStarter
        for (api in listOf(26, 31, 35)) {
            startServiceCalls = 0
            startForegroundServiceCalls = 0
            assertTrue(
                MediaPlaybackService.dispatchStateUpdate(
                    context = context,
                    state = playingState,
                    sdkIntProvider = { api },
                    foregroundServiceStarter = { _, _ -> startForegroundServiceCalls += 1 },
                ),
            )
            assertEquals("API $api should not call startService for playing state", 0, startServiceCalls)
            assertEquals("API $api should call startForegroundService for playing state", 1, startForegroundServiceCalls)
        }
    }

    @Test
    fun mediaPlaybackServicePendingIntentFlagsSplitAtApi31() {
        val service = MediaPlaybackService()

        for (api in listOf(24, 26, 29, 30)) {
            service.sdkIntProvider = { api }
            val flags = service.resolveMediaButtonPendingIntentFlags()
            assertEquals(PendingIntent.FLAG_UPDATE_CURRENT, flags)
            assertEquals(0, flags and PendingIntent.FLAG_MUTABLE)
        }

        for (api in listOf(31, 33, 35)) {
            service.sdkIntProvider = { api }
            val flags = service.resolveMediaButtonPendingIntentFlags()
            assertEquals(PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE, flags)
        }
    }

    @Test
    fun mediaPlaybackServiceExtractMediaKeyEventSplitsAtApi33() {
        val legacyEvent = KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_PLAY)
        val typedEvent = KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_NEXT)
        var legacyCalls = 0
        var typedCalls = 0
        val fakeIntent = object : Intent() {
            @Suppress("DEPRECATION")
            override fun <T : android.os.Parcelable?> getParcelableExtra(name: String?): T? {
                legacyCalls += 1
                @Suppress("UNCHECKED_CAST")
                return legacyEvent as T
            }

            override fun <T : Any?> getParcelableExtra(name: String?, clazz: Class<T>): T? {
                typedCalls += 1
                @Suppress("UNCHECKED_CAST")
                return typedEvent as T
            }
        }

        val service = MediaPlaybackService()

        service.sdkIntProvider = { 32 }
        assertEquals(legacyEvent, service.extractMediaKeyEvent(fakeIntent))
        assertEquals(1, legacyCalls)
        assertEquals(0, typedCalls)

        service.sdkIntProvider = { 33 }
        assertEquals(typedEvent, service.extractMediaKeyEvent(fakeIntent))
        assertEquals(1, legacyCalls)
        assertEquals(1, typedCalls)
    }

    @Test
    fun mediaPlaybackServiceStartForegroundAndChannelAndWifiLockSplitByApiLevel() {
        val recordedForeground2Arg = AtomicInteger(0)
        val recordedForeground3ArgTypes = mutableListOf<Int>()
        val recordedChannelCalls = AtomicInteger(0)
        val recordedWifiLockModes = mutableListOf<Int>()

        val service = object : MediaPlaybackService() {
            override fun invokeStartForegroundLegacy(id: Int, notification: Notification) {
                recordedForeground2Arg.incrementAndGet()
            }

            override fun invokeStartForegroundApi29(
                id: Int,
                notification: Notification,
                foregroundServiceType: Int,
            ) {
                recordedForeground3ArgTypes.add(foregroundServiceType)
            }

            override fun registerNotificationChannelApi26(channel: NotificationChannel) {
                recordedChannelCalls.incrementAndGet()
            }

            override fun createPlatformWifiLock(lockMode: Int): WifiManager.WifiLock? {
                recordedWifiLockModes.add(lockMode)
                return null
            }
        }

        // performStartForeground: API 24/28 -> 2-arg, API 29/33/35 -> 3-arg with MEDIA_PLAYBACK
        service.sdkIntProvider = { 28 }
        service.performStartForeground(Notification())
        assertEquals(1, recordedForeground2Arg.get())
        assertTrue(recordedForeground3ArgTypes.isEmpty())

        service.sdkIntProvider = { 29 }
        service.performStartForeground(Notification())
        assertEquals(1, recordedForeground2Arg.get())
        assertEquals(listOf(ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK), recordedForeground3ArgTypes)

        // createNotificationChannel: API 25 skipped, API 26+ registered
        service.sdkIntProvider = { 25 }
        service.createNotificationChannel()
        assertEquals(0, recordedChannelCalls.get())

        service.sdkIntProvider = { 26 }
        service.createNotificationChannel()
        assertEquals(1, recordedChannelCalls.get())

        // initLocks WifiLock mode: API 24/29/33 -> HIGH_PERF, API 34/35 -> LOW_LATENCY
        for (api in listOf(24, 29, 33)) {
            recordedWifiLockModes.clear()
            service.sdkIntProvider = { api }
            service.initLocks()
            @Suppress("DEPRECATION")
            assertEquals(listOf(WifiManager.WIFI_MODE_FULL_HIGH_PERF), recordedWifiLockModes)
        }
        for (api in listOf(34, 35)) {
            recordedWifiLockModes.clear()
            service.sdkIntProvider = { api }
            service.initLocks()
            assertEquals(listOf(WifiManager.WIFI_MODE_FULL_LOW_LATENCY), recordedWifiLockModes)
        }
        assertEquals(WifiManager.WIFI_MODE_FULL_LOW_LATENCY, PlaybackPowerLockPolicy.resolveWifiLockMode(34))
    }

    // -----------------------------------------------------------------------
    // 2. FoliaBridgeWebViewClient (API 24/25 vs API 26+)
    // -----------------------------------------------------------------------

    @Test
    fun foliaBridgeWebViewClientRenderProcessGoneSplitsAtApi26() {
        val bridge = NeteaseBridge(OkHttpClient())
        val capacitorBridge = allocateJvmStub(com.getcapacitor.Bridge::class.java)
        var superCalls = 0
        var superReturnValue = true

        // API 24 & 25: must not touch detail methods or call super, returns false
        for (api in listOf(24, 25)) {
            superCalls = 0
            val detail = RecordingRenderProcessGoneDetail(crashed = true, priority = 2)
            val client = object : FoliaBridgeWebViewClient(
                bridge = capacitorBridge,
                neteaseBridge = bridge,
                sdkIntProvider = { api },
            ) {
                override fun callSuperOnRenderProcessGone(
                    view: WebView?,
                    detail: RenderProcessGoneDetail?,
                ): Boolean {
                    superCalls += 1
                    return superReturnValue
                }
            }
            val handled = client.onRenderProcessGone(null, detail)
            assertFalse("API $api must return false", handled)
            assertEquals("API $api must not call detail.didCrash()", 0, detail.didCrashCalls)
            assertEquals("API $api must not call detail.rendererPriorityAtExit()", 0, detail.priorityCalls)
            assertEquals("API $api must not delegate to super.onRenderProcessGone", 0, superCalls)
        }

        // API 26 & 33: must inspect detail and delegate to super
        for (api in listOf(26, 33)) {
            superCalls = 0
            superReturnValue = api == 33
            val detail = RecordingRenderProcessGoneDetail(crashed = true, priority = 2)
            val client = object : FoliaBridgeWebViewClient(
                bridge = capacitorBridge,
                neteaseBridge = bridge,
                sdkIntProvider = { api },
            ) {
                override fun callSuperOnRenderProcessGone(
                    view: WebView?,
                    detail: RenderProcessGoneDetail?,
                ): Boolean {
                    superCalls += 1
                    return superReturnValue
                }
            }
            val handled = client.onRenderProcessGone(null, detail)
            assertEquals(superReturnValue, handled)
            assertEquals("API $api must call detail.didCrash()", 1, detail.didCrashCalls)
            assertEquals("API $api must call detail.rendererPriorityAtExit()", 1, detail.priorityCalls)
            assertEquals("API $api must delegate to super.onRenderProcessGone", 1, superCalls)
        }
    }

    // -----------------------------------------------------------------------
    // 3. FoliaAndroidPlugin (API 24/25, 26, 28, 32, 33+)
    // -----------------------------------------------------------------------

    @Test
    fun foliaAndroidPluginGetAppInfoAndIsPackageInstalledSplitAtApi28And33() {
        val pkgName = "top.izuna.foliamajor.android"
        val pkgInfo = object : PackageInfo() {
            override fun getLongVersionCode(): Long = 4200L
        }.apply {
            versionName = "1.2.3"
            @Suppress("DEPRECATION")
            versionCode = 42
        }
        val bandcampInfo = PackageInfo()
        val pm = RecordingPackageManager(
            installedPackages = mapOf(
                pkgName to pkgInfo,
                "com.bandcamp.android" to bandcampInfo,
            ),
        )

        val plugin = FoliaAndroidPlugin().apply {
            packageNameOverride = pkgName
            packageManagerOverride = pm
        }

        // API 24: legacy getPackageInfo(Int) + legacy versionCode (42)
        plugin.sdkIntProvider = { 24 }
        val call24 = CapturingPluginCall("getAppInfo")
        plugin.getAppInfo(call24)
        assertTrue(call24.resolvedLatch.await(5, TimeUnit.SECONDS))
        assertEquals(1, pm.legacyGetPackageInfoCalls)
        assertEquals(0, pm.api33GetPackageInfoCalls)
        assertEquals(42L, call24.resolvedData.get()?.getLong("versionCode"))

        // API 28: legacy getPackageInfo(Int) + longVersionCode (4200)
        plugin.sdkIntProvider = { 28 }
        val call28 = CapturingPluginCall("getAppInfo")
        plugin.getAppInfo(call28)
        assertTrue(call28.resolvedLatch.await(5, TimeUnit.SECONDS))
        assertEquals(2, pm.legacyGetPackageInfoCalls)
        assertEquals(0, pm.api33GetPackageInfoCalls)
        assertEquals(4200L, call28.resolvedData.get()?.getLong("versionCode"))

        // API 33: PackageInfoFlags overload + longVersionCode (4200)
        plugin.sdkIntProvider = { 33 }
        val call33 = CapturingPluginCall("getAppInfo")
        plugin.getAppInfo(call33)
        assertTrue(call33.resolvedLatch.await(5, TimeUnit.SECONDS))
        assertEquals(2, pm.legacyGetPackageInfoCalls)
        assertEquals(1, pm.api33GetPackageInfoCalls)
        assertEquals(4200L, call33.resolvedData.get()?.getLong("versionCode"))

        // getSourceExternalApps (isPackageInstalled): API 32 uses Int overload, API 33 uses PackageInfoFlags overload
        val legacyBefore = pm.legacyGetPackageInfoCalls
        val api33Before = pm.api33GetPackageInfoCalls
        plugin.sdkIntProvider = { 32 }
        val apps32 = CapturingPluginCall("getSourceExternalApps")
        plugin.getSourceExternalApps(apps32)
        assertTrue(apps32.resolvedLatch.await(5, TimeUnit.SECONDS))
        assertTrue(pm.legacyGetPackageInfoCalls > legacyBefore)
        assertEquals(api33Before, pm.api33GetPackageInfoCalls)
        assertEquals(true, apps32.resolvedData.get()?.getJSONObject("bandcamp")?.getBoolean("installed"))

        val legacyBefore33 = pm.legacyGetPackageInfoCalls
        plugin.sdkIntProvider = { 33 }
        val apps33 = CapturingPluginCall("getSourceExternalApps")
        plugin.getSourceExternalApps(apps33)
        assertTrue(apps33.resolvedLatch.await(5, TimeUnit.SECONDS))
        assertEquals(legacyBefore33, pm.legacyGetPackageInfoCalls)
        assertTrue(pm.api33GetPackageInfoCalls > api33Before)
        assertEquals(true, apps33.resolvedData.get()?.getJSONObject("bandcamp")?.getBoolean("installed"))

        plugin.aiExecutor.shutdownNow()
        plugin.pluginIoExecutor.shutdownNow()
        plugin.stagedExportExecutor.shutdownNow()
    }

    @Test
    fun foliaAndroidPluginOpenAppSettingsNotificationsSplitsAtApi26() {
        val createdActions = mutableListOf<String>()
        var launchedCount = 0
        val plugin = FoliaAndroidPlugin().apply {
            mainThreadPosterOverride = { it.run() }
            packageNameOverride = "top.izuna.foliamajor.android"
            settingsIntentFactory = { action ->
                createdActions.add(action)
                Intent()
            }
            startActivityOverride = { launchedCount += 1 }
        }

        plugin.sdkIntProvider = { 25 }
        val call25 = CapturingPluginCall("openAppSettings", JSObject().apply { put("target", "notifications") })
        plugin.openAppSettings(call25)
        assertEquals(1, call25.resolveCount.get())
        assertEquals(listOf(Settings.ACTION_APPLICATION_DETAILS_SETTINGS), createdActions)
        assertEquals(1, launchedCount)

        createdActions.clear()
        plugin.sdkIntProvider = { 26 }
        val call26 = CapturingPluginCall("openAppSettings", JSObject().apply { put("target", "notifications") })
        plugin.openAppSettings(call26)
        assertEquals(1, call26.resolveCount.get())
        assertEquals(listOf(Settings.ACTION_APP_NOTIFICATION_SETTINGS), createdActions)
        assertEquals(2, launchedCount)

        plugin.aiExecutor.shutdownNow()
        plugin.pluginIoExecutor.shutdownNow()
        plugin.stagedExportExecutor.shutdownNow()
    }

    @Test
    fun foliaAndroidPluginWriteClipboardSensitiveSplitsAtApi33() {
        var setExtrasCalls = 0
        var lastExtras: PersistableBundle? = null
        var bundleFactoryCalls = 0
        var primaryClipCalls = 0

        val recordingDescription = object : ClipDescription("Folia", arrayOf(ClipDescription.MIMETYPE_TEXT_PLAIN)) {
            override fun setExtras(extras: PersistableBundle?) {
                setExtrasCalls += 1
                lastExtras = extras
            }
        }
        val recordingClip = object : ClipData(recordingDescription, Item("secret")) {
            override fun getDescription(): ClipDescription = recordingDescription
        }

        val plugin = FoliaAndroidPlugin().apply {
            mainThreadPosterOverride = { it.run() }
            clipboardPrimaryClipSetter = { primaryClipCalls += 1 }
            clipDataFactory = { _, _ -> recordingClip }
            sensitiveBundleFactory = {
                bundleFactoryCalls += 1
                PersistableBundle()
            }
        }

        // API 32: sensitive=true must NOT attach PersistableBundle extras
        plugin.sdkIntProvider = { 32 }
        val call32 = CapturingPluginCall(
            "writeClipboardText",
            JSObject().apply {
                put("text", "secret-token")
                put("sensitive", true)
            },
        )
        plugin.writeClipboardText(call32)
        assertEquals(1, call32.resolveCount.get())
        assertEquals(1, primaryClipCalls)
        assertEquals(0, bundleFactoryCalls)
        assertEquals(0, setExtrasCalls)
        assertNull(lastExtras)

        // API 33: sensitive=true MUST attach PersistableBundle extras on ClipDescription
        plugin.sdkIntProvider = { 33 }
        val call33 = CapturingPluginCall(
            "writeClipboardText",
            JSObject().apply {
                put("text", "secret-token")
                put("sensitive", true)
            },
        )
        plugin.writeClipboardText(call33)
        assertEquals(1, call33.resolveCount.get())
        assertEquals(2, primaryClipCalls)
        assertEquals(1, bundleFactoryCalls)
        assertEquals(1, setExtrasCalls)
        assertNotNull(lastExtras)

        plugin.aiExecutor.shutdownNow()
        plugin.pluginIoExecutor.shutdownNow()
        plugin.stagedExportExecutor.shutdownNow()
    }

    // -----------------------------------------------------------------------
    // 4. MainActivity (API 24, 26, 29, 33, 35)
    // -----------------------------------------------------------------------

    @Test
    fun mainActivityEdgeToEdgeWindowPolicySplitsAtApi29And35() {
        val activity = allocateJvmStub(MainActivity::class.java)
        var legacyColorCalls = 0
        var lastLegacyColors: Pair<Int, Int>? = null
        var contrastDisableCalls = 0
        activity.legacySystemBarColorSetter = { status, nav ->
            legacyColorCalls += 1
            lastLegacyColors = status to nav
        }
        activity.contrastEnforcementDisabler = {
            contrastDisableCalls += 1
        }

        // API 24 & 28: legacy transparent colors only
        for (api in listOf(24, 28)) {
            legacyColorCalls = 0
            contrastDisableCalls = 0
            activity.sdkIntProvider = { api }
            activity.applyEdgeToEdgeWindowPolicy(null)
            assertEquals("API $api should set legacy bar colors", 1, legacyColorCalls)
            assertEquals(Color.TRANSPARENT to Color.TRANSPARENT, lastLegacyColors)
            assertEquals("API $api should not disable contrast enforcement", 0, contrastDisableCalls)
        }

        // API 29 & 34: legacy transparent colors + contrast enforcement disabled
        for (api in listOf(29, 34)) {
            legacyColorCalls = 0
            contrastDisableCalls = 0
            activity.sdkIntProvider = { api }
            activity.applyEdgeToEdgeWindowPolicy(null)
            assertEquals("API $api should set legacy bar colors", 1, legacyColorCalls)
            assertEquals("API $api should disable contrast enforcement", 1, contrastDisableCalls)
        }

        // API 35 & 36: skip legacy transparent colors, still disable contrast enforcement
        for (api in listOf(35, 36)) {
            legacyColorCalls = 0
            contrastDisableCalls = 0
            activity.sdkIntProvider = { api }
            activity.applyEdgeToEdgeWindowPolicy(null)
            assertEquals("API $api should skip legacy bar colors", 0, legacyColorCalls)
            assertEquals("API $api should disable contrast enforcement", 1, contrastDisableCalls)
        }
    }

    @Test
    fun mainActivityWebViewRendererPrioritySplitsAtApi26() {
        var setPolicyCalls = 0
        var capturedPriority: Int? = null
        var capturedWaived: Boolean? = null
        val recordingWebView = object : WebView(ContextWrapper(null)) {
            override fun setRendererPriorityPolicy(rendererRequestedPriority: Int, waivedWhenNotVisible: Boolean) {
                setPolicyCalls += 1
                capturedPriority = rendererRequestedPriority
                capturedWaived = waivedWhenNotVisible
            }
        }

        val activity = allocateJvmStub(MainActivity::class.java)
        activity.sdkIntProvider = { 25 }
        activity.applyWebViewRendererPriority(recordingWebView)
        assertEquals(0, setPolicyCalls)

        activity.sdkIntProvider = { 26 }
        activity.applyWebViewRendererPriority(recordingWebView)
        assertEquals(1, setPolicyCalls)
        assertEquals(WebView.RENDERER_PRIORITY_IMPORTANT, capturedPriority)
        assertEquals(false, capturedWaived)
    }

    @Test
    fun mainActivityNotificationPermissionSplitsAtApi33() {
        val activity = allocateJvmStub(MainActivity::class.java)
        var checkerCalls = 0
        var requesterCalls = 0
        var requestedPermissions: List<String> = emptyList()
        var requestedCode = -1

        activity.notificationPermissionChecker = {
            checkerCalls += 1
            false
        }
        activity.notificationPermissionRequester = { perms, code ->
            requesterCalls += 1
            requestedPermissions = perms.toList()
            requestedCode = code
        }

        // API 32: always granted without consulting checker or requester
        activity.sdkIntProvider = { 32 }
        assertTrue(activity.hasNotificationPermission())
        activity.ensureNotificationPermissionIfNeeded()
        assertEquals(0, checkerCalls)
        assertEquals(0, requesterCalls)

        // API 33: consults checker and requests POST_NOTIFICATIONS once
        activity.sdkIntProvider = { 33 }
        assertFalse(activity.hasNotificationPermission())
        assertEquals(1, checkerCalls)

        activity.ensureNotificationPermissionIfNeeded()
        assertEquals(2, checkerCalls)
        assertEquals(1, requesterCalls)
        assertEquals(listOf(Manifest.permission.POST_NOTIFICATIONS), requestedPermissions)
        assertEquals(MainActivity.REQUEST_CODE_POST_NOTIFICATIONS, requestedCode)

        // Second call is deduplicated
        activity.ensureNotificationPermissionIfNeeded()
        assertEquals(1, requesterCalls)
    }

    @Test
    fun mainActivityGestureExclusionRectsSplitsAtApi29() {
        val activity = allocateJvmStub(MainActivity::class.java)
        var applierCalls = 0
        var lastRectCount = -1
        activity.gestureExclusionRectsApplier = { rects ->
            applierCalls += 1
            lastRectCount = rects.size
        }

        val sampleRects = listOf(ExclusionRectPx(0, 1200, 1080, 1344))

        // API 24 & 28: must safely no-op without invoking gesture exclusion applier
        for (api in listOf(24, 28)) {
            applierCalls = 0
            lastRectCount = -1
            activity.sdkIntProvider = { api }
            assertFalse("API $api must no-op gesture exclusion rects", activity.applyGestureExclusionRects(null, sampleRects))
            assertEquals(0, applierCalls)
            assertEquals(-1, lastRectCount)
        }

        // API 29, 33, 35: must invoke gesture exclusion applier with mapped Rect list
        for (api in listOf(29, 33, 35)) {
            applierCalls = 0
            lastRectCount = -1
            activity.sdkIntProvider = { api }
            assertTrue("API $api must apply gesture exclusion rects", activity.applyGestureExclusionRects(null, sampleRects))
            assertEquals(1, applierCalls)
            assertEquals(1, lastRectCount)
        }
    }

    // -----------------------------------------------------------------------
    // 5. SourceWebViewLoginDialog (API 24/25, 26, 29, 35)
    // -----------------------------------------------------------------------

    @Test
    fun sourceWebViewLoginDialogRenderProcessGoneAndEdgeToEdgeSplitByApiLevel() {
        val policy = SourceProxyRegistry().get("bandcamp")!!
        val store = newTestSecretStore()
        val host = Activity()

        // RenderProcessGoneDetail: API 25 skips detail methods; API 26 reads both
        val detail25 = RecordingRenderProcessGoneDetail(crashed = true, priority = 2)
        val dialog25 = SourceWebViewLoginDialog(
            activity = host,
            policy = policy,
            secretStore = store,
            sdkIntProvider = { 25 },
        ) { _, _ -> }
        assertEquals(null to null, dialog25.extractRenderProcessGoneDetails(detail25))
        assertEquals(0, detail25.didCrashCalls)
        assertEquals(0, detail25.priorityCalls)

        val detail26 = RecordingRenderProcessGoneDetail(crashed = true, priority = 1)
        val dialog26 = SourceWebViewLoginDialog(
            activity = host,
            policy = policy,
            secretStore = store,
            sdkIntProvider = { 26 },
        ) { _, _ -> }
        assertEquals(true to 1, dialog26.extractRenderProcessGoneDetails(detail26))
        assertEquals(1, detail26.didCrashCalls)
        assertEquals(1, detail26.priorityCalls)

        // Dialog edge-to-edge policy: API 24 vs 29 vs 35
        for ((api, expectLegacy, expectContrast) in listOf(
            Triple(24, 1, 0),
            Triple(29, 1, 1),
            Triple(35, 0, 1),
        )) {
            var legacyCalls = 0
            var contrastCalls = 0
            val dialog = SourceWebViewLoginDialog(
                activity = host,
                policy = policy,
                secretStore = store,
                sdkIntProvider = { api },
            ) { _, _ -> }.apply {
                legacySystemBarColorSetter = { _, _ -> legacyCalls += 1 }
                contrastEnforcementDisabler = { contrastCalls += 1 }
            }
            dialog.applyDialogWindowEdgeToEdgePolicy(null)
            assertEquals("API $api legacy color calls", expectLegacy, legacyCalls)
            assertEquals("API $api contrast disable calls", expectContrast, contrastCalls)
        }
    }

    // -----------------------------------------------------------------------
    // 6. SoundCloudOAuthManager / BrowserPackageResolver (API 32 vs API 33+)
    // -----------------------------------------------------------------------

    @Test
    fun browserPackageResolverQueryInstalledBrowsersSplitsAtApi33() {
        fun resolveInfo(pkg: String, enabled: Boolean = true, exported: Boolean = true): ResolveInfo =
            ResolveInfo().apply {
                activityInfo = ActivityInfo().apply {
                    packageName = pkg
                    this.enabled = enabled
                    this.exported = exported
                }
            }

        val pm = RecordingPackageManager(
            resolvedActivities = listOf(
                resolveInfo("com.soundcloud.android"),
                resolveInfo("com.android.chrome"),
                resolveInfo("top.izuna.foliamajor.android"),
                resolveInfo("org.mozilla.firefox"),
            ),
        )
        val context = object : ContextWrapper(null) {
            override fun getPackageManager(): PackageManager = pm
            override fun getPackageName(): String = "top.izuna.foliamajor.android"
        }

        val browsers32 = BrowserPackageResolver.queryInstalledBrowserPackages(context, sdkIntProvider = { 32 })
        assertEquals(listOf("com.android.chrome", "org.mozilla.firefox"), browsers32)
        assertEquals(1, pm.legacyQueryIntentActivitiesCalls)
        assertEquals(0, pm.api33QueryIntentActivitiesCalls)

        val browsers33 = BrowserPackageResolver.queryInstalledBrowserPackages(context, sdkIntProvider = { 33 })
        assertEquals(listOf("com.android.chrome", "org.mozilla.firefox"), browsers33)
        assertEquals(1, pm.legacyQueryIntentActivitiesCalls)
        assertEquals(1, pm.api33QueryIntentActivitiesCalls)
    }

    // -----------------------------------------------------------------------
    // 7. AudioInterruptionObserver (API 24/25 vs API 26..30 vs API 31+)
    // -----------------------------------------------------------------------

    @Test
    fun audioInterruptionObserverStartStopSplitsAtApi26And31() {
        for ((api, expectApi26, expectApi31) in listOf(
            Triple(24, 0, 0),
            Triple(25, 0, 0),
            Triple(26, 1, 0),
            Triple(30, 1, 0),
            Triple(31, 1, 1),
            Triple(35, 1, 1),
        )) {
            var reg26 = 0
            var unreg26 = 0
            var reg31 = 0
            var unreg31 = 0
            var pollCalls = 0
            val events = mutableListOf<AudioInterruptionEvent>()

            val observer = object : AudioInterruptionObserver(
                context = null,
                mainHandler = null,
                sdkIntProvider = { api },
                onEvent = { events.add(it) },
            ) {
                override fun hasAudioManager(): Boolean = true
                override fun readCurrentAudioMode(): Int {
                    pollCalls += 1
                    return 0
                }
                override fun registerPlaybackCallbackApi26() {
                    reg26 += 1
                }
                override fun unregisterPlaybackCallbackApi26() {
                    unreg26 += 1
                }
                override fun registerModeChangedListenerApi31() {
                    reg31 += 1
                }
                override fun unregisterModeChangedListenerApi31() {
                    unreg31 += 1
                }
            }

            observer.start()
            assertEquals("API $api initial poll", 1, pollCalls)
            assertEquals("API $api registerPlaybackCallbackApi26", expectApi26, reg26)
            assertEquals("API $api registerModeChangedListenerApi31", expectApi31, reg31)

            observer.stop()
            assertEquals("API $api unregisterPlaybackCallbackApi26", expectApi26, unreg26)
            assertEquals("API $api unregisterModeChangedListenerApi31", expectApi31, unreg31)
        }
    }
}
