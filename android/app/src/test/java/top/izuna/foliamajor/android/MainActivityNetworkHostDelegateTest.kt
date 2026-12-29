package top.izuna.foliamajor.android

// MainActivityNetworkHostDelegate 的纯 JVM 单元测试：覆盖回调与广播注册/注销异常、ConnectivityManager 降级读取与 HTTP 清理异常分级日志。
import android.content.BroadcastReceiver
import android.content.Intent
import android.net.ConnectivityManager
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
}
