package top.izuna.foliamajor.android

// MainActivityNetworkHostDelegate 的纯 JVM 单元测试：覆盖回调与广播注册/注销异常、ConnectivityManager 降级读取与 HTTP 清理异常分级日志。
import android.content.BroadcastReceiver
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.RejectedExecutionException

class MainActivityNetworkHostDelegateTest {

    private data class RecordedLog(
        val level: String,
        val tag: String,
        val message: String,
        val error: Throwable,
    )

    @Suppress("UNCHECKED_CAST")
    private fun <T> allocateJvmStub(clazz: Class<T>): T {
        val unsafeClass = Class.forName("sun.misc.Unsafe")
        val theUnsafeField = unsafeClass.getDeclaredField("theUnsafe").apply { isAccessible = true }
        val unsafe = theUnsafeField.get(null)
        val allocateMethod = unsafeClass.getMethod("allocateInstance", Class::class.java)
        return allocateMethod.invoke(unsafe, clazz) as T
    }

    @Test
    fun registerNetworkCallbackAndDataSaverReceiverFailuresLogWarnAndResetState() {
        val logs = mutableListOf<RecordedLog>()
        val cm = allocateJvmStub(ConnectivityManager::class.java)
        val delegate = MainActivityNetworkHostDelegate(
            networkTracker = NetworkTransitionTracker(),
            connectivityManagerProvider = { cm },
            sdkIntProvider = { 34 },
            registerDataSaverReceiverAction = { _, _ -> throw SecurityException("receiver blocked") },
            unregisterDataSaverReceiverAction = {},
            isCoverSourceProxyInitialized = { false },
            onAbortCoverStreams = { _, _ -> },
            executeHttpCleanupAsync = {},
            evictIdleConnections = {},
            emitNetworkStateToPlugin = {},
            readActiveNetworkOverride = { throw SecurityException("no network state") },
            readActiveNetworkMeteredOverride = { throw IllegalStateException("metered failed") },
            readRestrictBackgroundStatusOverride = { throw IllegalStateException("data saver failed") },
            registerDefaultNetworkCallbackOverride = { _, _ -> throw RuntimeException("too many callbacks") },
            logWarn = { tag, msg, err -> logs.add(RecordedLog("W", tag, msg, err)) },
            logDebug = { tag, msg, err -> logs.add(RecordedLog("D", tag, msg, err)) },
        )

        delegate.registerNetworkCallback()
        assertFalse(delegate.isNetworkCallbackRegistered)

        delegate.registerDataSaverReceiver()
        assertFalse(delegate.isDataSaverReceiverRegistered)

        val warnLogs = logs.filter { it.level == "W" }
        assertEquals(2, warnLogs.size)
        assertTrue(warnLogs.any { it.tag == MainActivityNetworkHostDelegate.TAG && it.message.contains("registerNetworkCallback") })
        assertTrue(warnLogs.any { it.tag == MainActivityNetworkHostDelegate.TAG && it.message.contains("registerDataSaverReceiver") })

        val debugLogs = logs.filter { it.level == "D" }
        assertTrue(debugLogs.any { it.message.contains("activeNetwork") })
        assertTrue(debugLogs.any { it.message.contains("readDataSaverRestricted") })
    }

    @Test
    fun unregisterCleanupFailuresLogDebugAndClearRegisteredReferences() {
        val logs = mutableListOf<RecordedLog>()
        val cm = allocateJvmStub(ConnectivityManager::class.java)
        var capturedReceiver: BroadcastReceiver? = null
        var capturedCallback: ConnectivityManager.NetworkCallback? = null

        val delegate = MainActivityNetworkHostDelegate(
            networkTracker = NetworkTransitionTracker(),
            connectivityManagerProvider = { cm },
            sdkIntProvider = { 33 },
            registerDataSaverReceiverAction = { receiver, _ -> capturedReceiver = receiver },
            unregisterDataSaverReceiverAction = { throw IllegalArgumentException("receiver not registered") },
            isCoverSourceProxyInitialized = { false },
            onAbortCoverStreams = { _, _ -> },
            executeHttpCleanupAsync = {},
            evictIdleConnections = {},
            emitNetworkStateToPlugin = {},
            readActiveNetworkOverride = { null },
            readActiveNetworkMeteredOverride = { false },
            readRestrictBackgroundStatusOverride = { ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED },
            registerDefaultNetworkCallbackOverride = { _, cb -> capturedCallback = cb },
            unregisterNetworkCallbackOverride = { _, _ -> throw IllegalArgumentException("callback not registered") },
            logWarn = { tag, msg, err -> logs.add(RecordedLog("W", tag, msg, err)) },
            logDebug = { tag, msg, err -> logs.add(RecordedLog("D", tag, msg, err)) },
        )

        delegate.registerNetworkCallback()
        delegate.registerDataSaverReceiver()
        assertTrue(delegate.isNetworkCallbackRegistered)
        assertTrue(delegate.isDataSaverReceiverRegistered)
        assertTrue(capturedCallback != null && capturedReceiver != null)

        delegate.unregisterNetworkCallback()
        delegate.unregisterDataSaverReceiver()
        assertFalse(delegate.isNetworkCallbackRegistered)
        assertFalse(delegate.isDataSaverReceiverRegistered)

        val debugLogs = logs.filter { it.level == "D" }
        assertEquals(2, debugLogs.size)
        assertTrue(debugLogs.any { it.message.contains("unregisterNetworkCallback") })
        assertTrue(debugLogs.any { it.message.contains("unregisterDataSaverReceiver") })
        assertTrue(logs.none { it.level == "W" })
    }

    @Test
    fun applyNetworkDecisionLogsWarnAndFallsBackInlineWhenExecutorRejects() {
        val logs = mutableListOf<RecordedLog>()
        var inlineAbortExecuted = false
        val emittedSnapshots = mutableListOf<NetworkSnapshot>()
        val tracker = NetworkTransitionTracker()
        tracker.onNetworkState(
            connected = true,
            validated = true,
            transport = NetworkTransportKind.WIFI,
            networkHandle = 10L,
            reason = "initial",
        )
        val decision = tracker.onNetworkState(
            connected = true,
            validated = true,
            transport = NetworkTransportKind.CELLULAR,
            networkHandle = 20L,
            reason = "capabilities",
            metered = true,
        )

        val delegate = MainActivityNetworkHostDelegate(
            networkTracker = tracker,
            connectivityManagerProvider = { null },
            registerDataSaverReceiverAction = { _, _ -> },
            unregisterDataSaverReceiverAction = {},
            isCoverSourceProxyInitialized = { true },
            onAbortCoverStreams = { _, abortDispatcher ->
                abortDispatcher(Runnable { inlineAbortExecuted = true })
            },
            executeHttpCleanupAsync = { throw RejectedExecutionException("pool shutting down") },
            evictIdleConnections = {},
            emitNetworkStateToPlugin = { emittedSnapshots.add(it) },
            logWarn = { tag, msg, err -> logs.add(RecordedLog("W", tag, msg, err)) },
            logDebug = { tag, msg, err -> logs.add(RecordedLog("D", tag, msg, err)) },
        )

        delegate.applyNetworkDecision(decision)

        assertTrue("Active stream abort should fall back to inline execution", inlineAbortExecuted)
        assertEquals(1, emittedSnapshots.size)
        assertEquals(20L, emittedSnapshots.first().networkHandle)
        val warnLogs = logs.filter { it.level == "W" }
        assertEquals(2, warnLogs.size)
        assertTrue(warnLogs.any { it.message.contains("active stream abort") })
        assertTrue(warnLogs.any { it.message.contains("idle HTTP connection eviction") })
    }

    @Test
    fun dataSaverBroadcastUpdatesTrackerAndLogsDebugOnReadFallbacks() {
        val logs = mutableListOf<RecordedLog>()
        val emittedSnapshots = mutableListOf<NetworkSnapshot>()
        val tracker = NetworkTransitionTracker()
        tracker.onNetworkState(
            connected = true,
            validated = true,
            transport = NetworkTransportKind.WIFI,
            networkHandle = 42L,
            reason = "initial",
            metered = false,
            dataSaver = false,
        )
        val cm = allocateJvmStub(ConnectivityManager::class.java)
        var capturedReceiver: BroadcastReceiver? = null

        val delegate = MainActivityNetworkHostDelegate(
            networkTracker = tracker,
            connectivityManagerProvider = { cm },
            sdkIntProvider = { 34 },
            registerDataSaverReceiverAction = { receiver, _ -> capturedReceiver = receiver },
            unregisterDataSaverReceiverAction = {},
            isCoverSourceProxyInitialized = { false },
            onAbortCoverStreams = { _, _ -> },
            executeHttpCleanupAsync = { it.run() },
            evictIdleConnections = {},
            emitNetworkStateToPlugin = { emittedSnapshots.add(it) },
            readActiveNetworkOverride = { throw SecurityException("denied") },
            readActiveNetworkMeteredOverride = { true },
            readRestrictBackgroundStatusOverride = { ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED },
            logWarn = { tag, msg, err -> logs.add(RecordedLog("W", tag, msg, err)) },
            logDebug = { tag, msg, err -> logs.add(RecordedLog("D", tag, msg, err)) },
        )

        delegate.registerDataSaverReceiver()
        val intent = object : Intent() {
            override fun getAction(): String = ConnectivityManager.ACTION_RESTRICT_BACKGROUND_CHANGED
        }
        capturedReceiver!!.onReceive(null, intent)

        assertEquals(1, emittedSnapshots.size)
        assertTrue(emittedSnapshots.first().dataSaver)
        assertTrue(emittedSnapshots.first().metered)
        assertTrue(logs.any { it.level == "D" && it.message.contains("dataSaverBroadcast") })
    }

    @Test
    fun refreshNetworkPolicyHandlesNullManagerChangeAndNoOp() {
        val tracker = NetworkTransitionTracker()
        tracker.onNetworkState(
            connected = true,
            validated = true,
            transport = NetworkTransportKind.WIFI,
            networkHandle = 50L,
            reason = "initial",
            metered = false,
            dataSaver = false,
        )
        val emittedSnapshots = mutableListOf<NetworkSnapshot>()
        val cm = allocateJvmStub(ConnectivityManager::class.java)
        var cmAvailable = false
        var restrictStatus = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED
        var meteredFlag = false

        val delegate = MainActivityNetworkHostDelegate(
            networkTracker = tracker,
            connectivityManagerProvider = { if (cmAvailable) cm else null },
            sdkIntProvider = { 34 },
            registerDataSaverReceiverAction = { _, _ -> },
            unregisterDataSaverReceiverAction = {},
            isCoverSourceProxyInitialized = { false },
            onAbortCoverStreams = { _, _ -> },
            executeHttpCleanupAsync = { it.run() },
            evictIdleConnections = {},
            emitNetworkStateToPlugin = { emittedSnapshots.add(it) },
            readActiveNetworkOverride = { null },
            readActiveNetworkMeteredOverride = { meteredFlag },
            readRestrictBackgroundStatusOverride = { restrictStatus },
        )

        // ConnectivityManager unavailable -> returns safely without notifying.
        delegate.refreshNetworkPolicyOnResume()
        assertTrue(emittedSnapshots.isEmpty())

        // ConnectivityManager available, no policy change -> no duplicate notification.
        cmAvailable = true
        delegate.refreshNetworkPolicyOnResume()
        assertTrue(emittedSnapshots.isEmpty())

        // Data Saver enabled & metered flips -> applies decision and pushes snapshot.
        restrictStatus = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED
        meteredFlag = true
        delegate.refreshNetworkPolicyOnResume()
        assertEquals(1, emittedSnapshots.size)
        assertEquals(MainActivityNetworkPolicyCoordinator.REASON_RESUME_POLICY, emittedSnapshots[0].reason)
        assertTrue(emittedSnapshots[0].dataSaver)
        assertTrue(emittedSnapshots[0].metered)

        // Calling refreshNetworkPolicy again with identical state -> no-op.
        delegate.refreshNetworkPolicy("manual-check")
        assertEquals(1, emittedSnapshots.size)
    }

    private inner class NetworkCallbackHarness {
        val tracker = NetworkTransitionTracker()
        val cm = allocateJvmStub(ConnectivityManager::class.java)
        val net1 = allocateJvmStub(Network::class.java)
        val net2 = allocateJvmStub(Network::class.java)
        val wifiCaps = allocateJvmStub(NetworkCapabilities::class.java)
        val cellCaps = allocateJvmStub(NetworkCapabilities::class.java)

        var net1Caps: NetworkCapabilities? = null
        var net2Caps: NetworkCapabilities? = null
        val emittedSnapshots = mutableListOf<NetworkSnapshot>()
        val abortedHandles = mutableListOf<Long>()
        var evictCount = 0
        var activeMetered = false
        var restrictStatus = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED
        private var capturedCallback: ConnectivityManager.NetworkCallback? = null

        val delegate = MainActivityNetworkHostDelegate(
            networkTracker = tracker,
            connectivityManagerProvider = { cm },
            sdkIntProvider = { 34 },
            registerDataSaverReceiverAction = { _, _ -> },
            unregisterDataSaverReceiverAction = {},
            isCoverSourceProxyInitialized = { true },
            onAbortCoverStreams = { activeHandle, abortDispatcher ->
                abortDispatcher(Runnable { abortedHandles.add(activeHandle) })
            },
            executeHttpCleanupAsync = { it.run() },
            evictIdleConnections = { evictCount += 1 },
            emitNetworkStateToPlugin = { emittedSnapshots.add(it) },
            readActiveNetworkOverride = { null },
            readNetworkCapabilitiesOverride = { _, target ->
                when {
                    target === net1 -> net1Caps
                    target === net2 -> net2Caps
                    else -> null
                }
            },
            readActiveNetworkMeteredOverride = { activeMetered },
            readRestrictBackgroundStatusOverride = { restrictStatus },
            registerDefaultNetworkCallbackOverride = { _, cb -> capturedCallback = cb },
        ).apply {
            readNetworkHandleOverride = { target ->
                when {
                    target === net1 -> 101L
                    target === net2 -> 202L
                    else -> 0L
                }
            }
            classifyCapabilitiesOverride = { caps ->
                when {
                    caps === wifiCaps -> Triple(true, true, NetworkTransportKind.WIFI)
                    caps === cellCaps -> Triple(true, true, NetworkTransportKind.CELLULAR)
                    else -> Triple(false, false, NetworkTransportKind.NONE)
                }
            }
            resolveMeteredOverride = { caps, fallbackMetered ->
                when {
                    caps === wifiCaps -> false
                    caps === cellCaps -> true
                    else -> fallbackMetered
                }
            }
        }

        fun registerAndGetCallback(): ConnectivityManager.NetworkCallback {
            delegate.registerNetworkCallback()
            return requireNotNull(capturedCallback)
        }
    }

    @Test
    fun networkCallbackOnAvailableHandlesNullCapabilitiesFallbackAndWifiTransition() {
        val harness = NetworkCallbackHarness()
        val callback = harness.registerAndGetCallback()
        assertFalse(harness.tracker.current().connected)

        // 1. onAvailable with caps == null falls back to connected=true, transport=OTHER, activeMetered=true.
        harness.activeMetered = true
        harness.net1Caps = null
        callback.onAvailable(harness.net1)
        assertEquals(1, harness.emittedSnapshots.size)
        assertTrue(harness.emittedSnapshots.last().connected)
        assertFalse(harness.emittedSnapshots.last().validated)
        assertEquals(NetworkTransportKind.OTHER, harness.emittedSnapshots.last().transport)
        assertEquals(101L, harness.emittedSnapshots.last().networkHandle)
        assertTrue(harness.emittedSnapshots.last().metered)
        assertEquals("available", harness.emittedSnapshots.last().reason)
        assertEquals(1, harness.evictCount)
        assertTrue(harness.abortedHandles.isEmpty())

        // 2. onAvailable with valid Wi-Fi capabilities transitions transport and clears metered.
        harness.net1Caps = harness.wifiCaps
        callback.onAvailable(harness.net1)
        assertEquals(2, harness.emittedSnapshots.size)
        assertEquals(NetworkTransportKind.WIFI, harness.emittedSnapshots.last().transport)
        assertTrue(harness.emittedSnapshots.last().validated)
        assertFalse(harness.emittedSnapshots.last().metered)
        assertEquals(1, harness.abortedHandles.size)
        assertEquals(101L, harness.abortedHandles.last())
        assertEquals(2, harness.evictCount)
    }

    @Test
    fun networkCallbackOnCapabilitiesChangedAndOnLostHandleActiveAndSupersededHandles() {
        val harness = NetworkCallbackHarness()
        val callback = harness.registerAndGetCallback()
        harness.net1Caps = harness.wifiCaps
        callback.onAvailable(harness.net1)
        assertEquals(1, harness.emittedSnapshots.size)
        assertEquals(1, harness.evictCount)

        // 1. onCapabilitiesChanged switching to metered cellular on new handle aborts old streams & evicts.
        harness.restrictStatus = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED
        callback.onCapabilitiesChanged(harness.net2, harness.cellCaps)
        assertEquals(2, harness.emittedSnapshots.size)
        assertEquals(NetworkTransportKind.CELLULAR, harness.emittedSnapshots.last().transport)
        assertEquals(202L, harness.emittedSnapshots.last().networkHandle)
        assertTrue(harness.emittedSnapshots.last().metered)
        assertTrue(harness.emittedSnapshots.last().dataSaver)
        assertEquals("capabilities", harness.emittedSnapshots.last().reason)
        assertEquals(1, harness.abortedHandles.size)
        assertEquals(202L, harness.abortedHandles.last())
        assertEquals(2, harness.evictCount)

        // 2. onLost for superseded handle (net1) is ignored without aborting or notifying.
        callback.onLost(harness.net1)
        assertEquals(2, harness.emittedSnapshots.size)
        assertEquals(1, harness.abortedHandles.size)
        assertEquals(2, harness.evictCount)
        assertTrue(harness.tracker.current().connected)

        // 3. onLost for active handle (net2) transitions offline, aborts streams, evicts idle connections, and notifies.
        callback.onLost(harness.net2)
        assertEquals(3, harness.emittedSnapshots.size)
        assertFalse(harness.emittedSnapshots.last().connected)
        assertEquals(NetworkTransportKind.NONE, harness.emittedSnapshots.last().transport)
        assertEquals(0L, harness.emittedSnapshots.last().networkHandle)
        assertEquals("lost", harness.emittedSnapshots.last().reason)
        assertEquals(2, harness.abortedHandles.size)
        assertEquals(0L, harness.abortedHandles.last())
        assertEquals(3, harness.evictCount)
    }
}
