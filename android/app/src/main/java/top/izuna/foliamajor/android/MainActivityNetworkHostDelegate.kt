package top.izuna.foliamajor.android

// MainActivity 的网络策略、Data Saver 广播与 ConnectivityManager 回调宿主委托。
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.util.Log
import androidx.core.content.ContextCompat

internal class MainActivityNetworkHostDelegate(
    private val networkTracker: NetworkTransitionTracker,
    private val connectivityManagerProvider: () -> ConnectivityManager?,
    private val sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
    private val registerDataSaverReceiverAction: (BroadcastReceiver, IntentFilter) -> Unit,
    private val unregisterDataSaverReceiverAction: (BroadcastReceiver) -> Unit,
    private val isCoverSourceProxyInitialized: () -> Boolean,
    private val onAbortCoverStreams: (activeNetworkHandle: Long, abortDispatcher: (Runnable) -> Unit) -> Unit,
    private val executeHttpCleanupAsync: (Runnable) -> Unit,
    private val evictIdleConnections: () -> Unit,
    private val emitNetworkStateToPlugin: (NetworkSnapshot) -> Unit,
    private val readActiveNetworkMeteredOverride: ((ConnectivityManager) -> Boolean)? = null,
    private val readRestrictBackgroundStatusOverride: ((ConnectivityManager) -> Int)? = null,
    private val readActiveNetworkOverride: ((ConnectivityManager) -> Network?)? = null,
    private val readNetworkCapabilitiesOverride: ((ConnectivityManager, Network) -> NetworkCapabilities?)? = null,
    private val readNetworkHandleOverride: ((Network) -> Long)? = null,
    private val classifyCapabilitiesOverride: ((NetworkCapabilities?) -> Triple<Boolean, Boolean, NetworkTransportKind>)? = null,
    private val resolveMeteredOverride: ((NetworkCapabilities?, Boolean) -> Boolean)? = null,
    private val registerDefaultNetworkCallbackOverride: ((ConnectivityManager, ConnectivityManager.NetworkCallback) -> Unit)? = null,
    private val unregisterNetworkCallbackOverride: ((ConnectivityManager, ConnectivityManager.NetworkCallback) -> Unit)? = null,
    private val logWarn: (tag: String, message: String, error: Throwable) -> Unit = { tag, msg, err ->
        Log.w(tag, msg, err)
    },
    private val logDebug: (tag: String, message: String, error: Throwable) -> Unit = { tag, msg, err ->
        Log.d(tag, msg, err)
    },
) {
    companion object {
        internal const val TAG = "FoliaNetworkHost"

        fun createForHost(
            context: Context,
            networkTracker: NetworkTransitionTracker,
            sdkIntProvider: SdkIntProvider,
            isCoverSourceProxyInitialized: () -> Boolean,
            onAbortCoverStreams: (activeNetworkHandle: Long, abortDispatcher: (Runnable) -> Unit) -> Unit,
        ): MainActivityNetworkHostDelegate = MainActivityNetworkHostDelegate(
            networkTracker = networkTracker,
            connectivityManagerProvider = {
                context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            },
            sdkIntProvider = sdkIntProvider,
            registerDataSaverReceiverAction = { receiver, filter ->
                ContextCompat.registerReceiver(context, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
            },
            unregisterDataSaverReceiverAction = { receiver -> context.unregisterReceiver(receiver) },
            isCoverSourceProxyInitialized = isCoverSourceProxyInitialized,
            onAbortCoverStreams = onAbortCoverStreams,
            executeHttpCleanupAsync = { task -> FoliaHttpClients.dispatcher.executorService.execute(task) },
            evictIdleConnections = { FoliaHttpClients.evictIdleConnections() },
            emitNetworkStateToPlugin = { snapshot ->
                FoliaAndroidPlugin.activeInstance?.emitNetworkState(snapshot)
            },
        )
    }

    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var dataSaverReceiver: BroadcastReceiver? = null

    internal val isNetworkCallbackRegistered: Boolean
        get() = networkCallback != null

    internal val isDataSaverReceiverRegistered: Boolean
        get() = dataSaverReceiver != null

    internal fun readActiveNetworkMetered(cm: ConnectivityManager): Boolean = try {
        readActiveNetworkMeteredOverride?.invoke(cm) ?: cm.isActiveNetworkMetered
    } catch (e: Exception) {
        logDebug(TAG, "[readActiveNetworkMetered] Failed to query active network metered state; defaulting to false", e)
        false
    }

    internal fun readDataSaverRestricted(cm: ConnectivityManager): Boolean {
        if (!isAtLeastSdk(Build.VERSION_CODES.N, sdkIntProvider)) {
            return false
        }
        return try {
            val status = readRestrictBackgroundStatusOverride?.invoke(cm) ?: cm.restrictBackgroundStatus
            NetworkTransitionTracker.isDataSaverRestricted(status)
        } catch (e: Exception) {
            logDebug(TAG, "[readDataSaverRestricted] Failed to query Data Saver status; defaulting to false", e)
            false
        }
    }

    private fun readActiveNetwork(cm: ConnectivityManager, operation: String): Network? = try {
        readActiveNetworkOverride?.invoke(cm) ?: cm.activeNetwork
    } catch (e: Exception) {
        logDebug(TAG, "[$operation] Failed to read activeNetwork; falling back to null", e)
        null
    }

    private fun readNetworkCapabilities(
        cm: ConnectivityManager,
        network: Network?,
        operation: String,
    ): NetworkCapabilities? = try {
        network?.let { target ->
            readNetworkCapabilitiesOverride?.invoke(cm, target) ?: cm.getNetworkCapabilities(target)
        }
    } catch (e: Exception) {
        logDebug(TAG, "[$operation] Failed to read network capabilities; falling back to null", e)
        null
    }

    private fun readNetworkHandle(network: Network): Long =
        readNetworkHandleOverride?.invoke(network) ?: network.networkHandle

    private fun classifyCapabilities(
        capabilities: NetworkCapabilities?,
    ): Triple<Boolean, Boolean, NetworkTransportKind> =
        classifyCapabilitiesOverride?.invoke(capabilities)
            ?: NetworkTransitionTracker.classifyCapabilities(capabilities)

    private fun resolveMetered(
        capabilities: NetworkCapabilities?,
        activeNetworkMetered: Boolean,
    ): Boolean =
        resolveMeteredOverride?.invoke(capabilities, activeNetworkMetered)
            ?: NetworkTransitionTracker.resolveMetered(capabilities, activeNetworkMetered)

    private fun resolveConnectedMetered(cm: ConnectivityManager, operation: String): Boolean {
        val activeNetwork = readActiveNetwork(cm, operation)
        val activeCapabilities = readNetworkCapabilities(cm, activeNetwork, operation)
        return resolveMetered(activeCapabilities, readActiveNetworkMetered(cm))
    }

    fun refreshNetworkPolicyOnResume() {
        refreshNetworkPolicy(MainActivityNetworkPolicyCoordinator.REASON_RESUME_POLICY)
    }

    fun refreshNetworkPolicy(reason: String) {
        val cm = connectivityManagerProvider() ?: return
        val dataSaver = readDataSaverRestricted(cm)
        val decision = MainActivityNetworkPolicyCoordinator.refreshPolicy(
            tracker = networkTracker,
            dataSaver = dataSaver,
            resolveConnectedMetered = { resolveConnectedMetered(cm, "refreshNetworkPolicy") },
            reason = reason,
        )
        if (decision != null) {
            applyNetworkDecision(decision)
        }
    }

    fun registerDataSaverReceiver() {
        if (dataSaverReceiver != null) return
        if (!MainActivityNetworkPolicyCoordinator.shouldRegisterDataSaverReceiver(sdkIntProvider)) {
            return
        }
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                val cm = connectivityManagerProvider() ?: return
                val decision = MainActivityNetworkPolicyCoordinator.handleDataSaverBroadcast(
                    action = intent?.action,
                    expectedAction = ConnectivityManager.ACTION_RESTRICT_BACKGROUND_CHANGED,
                    tracker = networkTracker,
                    dataSaver = readDataSaverRestricted(cm),
                    resolveConnectedMetered = { resolveConnectedMetered(cm, "dataSaverBroadcast") },
                )
                if (decision != null) {
                    applyNetworkDecision(decision)
                }
            }
        }
        try {
            registerDataSaverReceiverAction(
                receiver,
                IntentFilter(ConnectivityManager.ACTION_RESTRICT_BACKGROUND_CHANGED),
            )
            dataSaverReceiver = receiver
        } catch (e: Exception) {
            dataSaverReceiver = null
            logWarn(TAG, "[registerDataSaverReceiver] Failed to register Data Saver broadcast receiver", e)
        }
    }

    fun unregisterDataSaverReceiver() {
        val receiver = dataSaverReceiver ?: return
        dataSaverReceiver = null
        try {
            unregisterDataSaverReceiverAction(receiver)
        } catch (e: Exception) {
            logDebug(TAG, "[unregisterDataSaverReceiver] Failed to unregister Data Saver receiver during cleanup", e)
        }
    }

    fun registerNetworkCallback() {
        val cm = connectivityManagerProvider() ?: return
        val activeNetwork = readActiveNetwork(cm, "registerNetworkCallback")
        val activeCapabilities = readNetworkCapabilities(cm, activeNetwork, "registerNetworkCallback")
        val (connected, validated, transport) = classifyCapabilities(activeCapabilities)
        val initialMetered = if (connected) {
            resolveMetered(activeCapabilities, readActiveNetworkMetered(cm))
        } else {
            false
        }
        val initialDataSaver = readDataSaverRestricted(cm)
        val initialHandle = activeNetwork?.let(::readNetworkHandle) ?: 0L
        networkTracker.onNetworkState(
            connected = connected,
            validated = validated,
            transport = transport,
            networkHandle = initialHandle,
            reason = "initial",
            metered = initialMetered,
            dataSaver = initialDataSaver,
        )

        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                val caps = readNetworkCapabilities(cm, network, "networkCallback.onAvailable")
                val (isConn, isVal, kind) = classifyCapabilities(caps)
                val effectiveConnected = isConn || caps == null
                val metered = if (effectiveConnected) {
                    resolveMetered(caps, readActiveNetworkMetered(cm))
                } else {
                    false
                }
                val dataSaver = readDataSaverRestricted(cm)
                applyNetworkDecision(
                    networkTracker.onNetworkState(
                        connected = effectiveConnected,
                        validated = isVal,
                        transport = if (isConn) kind else NetworkTransportKind.OTHER,
                        networkHandle = readNetworkHandle(network),
                        reason = "available",
                        metered = metered,
                        dataSaver = dataSaver,
                    ),
                )
            }

            override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
                val (isConn, isVal, kind) = classifyCapabilities(networkCapabilities)
                val metered = if (isConn) {
                    resolveMetered(networkCapabilities, readActiveNetworkMetered(cm))
                } else {
                    false
                }
                val dataSaver = readDataSaverRestricted(cm)
                applyNetworkDecision(
                    networkTracker.onNetworkState(
                        connected = isConn,
                        validated = isVal,
                        transport = kind,
                        networkHandle = readNetworkHandle(network),
                        reason = "capabilities",
                        metered = metered,
                        dataSaver = dataSaver,
                    ),
                )
            }

            override fun onLost(network: Network) {
                applyNetworkDecision(
                    networkTracker.onNetworkLost(
                        lostNetworkHandle = readNetworkHandle(network),
                        reason = "lost",
                        dataSaver = readDataSaverRestricted(cm),
                    ),
                )
            }
        }

        try {
            val customRegister = registerDefaultNetworkCallbackOverride
            if (customRegister != null) {
                customRegister(cm, callback)
            } else {
                cm.registerDefaultNetworkCallback(callback)
            }
            networkCallback = callback
        } catch (e: Exception) {
            networkCallback = null
            logWarn(TAG, "[registerNetworkCallback] Failed to register default network callback", e)
        }
    }

    fun unregisterNetworkCallback() {
        val callback = networkCallback ?: return
        networkCallback = null
        val cm = connectivityManagerProvider() ?: return
        try {
            val customUnregister = unregisterNetworkCallbackOverride
            if (customUnregister != null) {
                customUnregister(cm, callback)
            } else {
                cm.unregisterNetworkCallback(callback)
            }
        } catch (e: Exception) {
            logDebug(TAG, "[unregisterNetworkCallback] Failed to unregister network callback during cleanup", e)
        }
    }

    internal fun applyNetworkDecision(decision: NetworkTransitionDecision) {
        if (decision.shouldAbortActiveStreams && isCoverSourceProxyInitialized()) {
            onAbortCoverStreams(decision.snapshot.networkHandle) { abortTask ->
                try {
                    executeHttpCleanupAsync(abortTask)
                } catch (e: Exception) {
                    logWarn(
                        TAG,
                        "[applyNetworkDecision] Failed to dispatch active stream abort asynchronously; running inline",
                        e,
                    )
                    abortTask.run()
                }
            }
        }
        if (decision.shouldEvictConnections) {
            try {
                executeHttpCleanupAsync(Runnable { evictIdleConnections() })
            } catch (e: Exception) {
                logWarn(
                    TAG,
                    "[applyNetworkDecision] Failed to dispatch idle HTTP connection eviction",
                    e,
                )
            }
        }
        if (decision.shouldNotifyWeb) {
            emitNetworkStateToPlugin(decision.snapshot)
        }
    }
}
