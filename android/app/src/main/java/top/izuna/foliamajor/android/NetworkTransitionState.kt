package top.izuna.foliamajor.android

import android.net.NetworkCapabilities

enum class NetworkTransportKind(val wireValue: String) {
    NONE("none"),
    WIFI("wifi"),
    CELLULAR("cellular"),
    ETHERNET("ethernet"),
    VPN("vpn"),
    OTHER("other"),
}

data class NetworkSnapshot(
    val connected: Boolean = true,
    val validated: Boolean = true,
    val transport: NetworkTransportKind = NetworkTransportKind.OTHER,
    val networkHandle: Long = 0L,
    val seq: Long = 0L,
    val reason: String = "initial",
)

data class NetworkTransitionDecision(
    val snapshot: NetworkSnapshot,
    val shouldEvictConnections: Boolean,
    val shouldNotifyWeb: Boolean,
    val transitionedToOnline: Boolean,
    val transportChanged: Boolean,
)

/**
 * Pure-JVM network transition state machine.
 * Deduplicates identical snapshots and flags when OkHttp idle connections should be evicted.
 */
class NetworkTransitionTracker(
    initial: NetworkSnapshot = NetworkSnapshot(),
) {
    private var currentSnapshot: NetworkSnapshot = initial
    private var initialized: Boolean = false

    @Synchronized
    fun current(): NetworkSnapshot = currentSnapshot

    @Synchronized
    fun onNetworkState(
        connected: Boolean,
        validated: Boolean,
        transport: NetworkTransportKind,
        networkHandle: Long = 0L,
        reason: String = "capabilities",
    ): NetworkTransitionDecision {
        val prev = currentSnapshot
        val normalizedTransport = if (connected) transport else NetworkTransportKind.NONE
        val normalizedValidated = connected && validated
        val normalizedHandle = if (connected) networkHandle else 0L

        val sameLogicalState = initialized &&
            prev.connected == connected &&
            prev.validated == normalizedValidated &&
            prev.transport == normalizedTransport &&
            prev.networkHandle == normalizedHandle

        if (sameLogicalState) {
            return NetworkTransitionDecision(
                snapshot = prev,
                shouldEvictConnections = false,
                shouldNotifyWeb = false,
                transitionedToOnline = false,
                transportChanged = false,
            )
        }

        val wasInitialized = initialized
        initialized = true

        val transitionedToOffline = wasInitialized && prev.connected && !connected
        val transitionedToOnline = wasInitialized && !prev.connected && connected
        val transportChanged = wasInitialized &&
            prev.connected &&
            connected &&
            prev.transport != normalizedTransport
        val handleChanged = wasInitialized &&
            prev.connected &&
            connected &&
            prev.networkHandle != 0L &&
            normalizedHandle != 0L &&
            prev.networkHandle != normalizedHandle

        val shouldEvict = transitionedToOffline || transitionedToOnline || transportChanged || handleChanged
        val nextSeq = prev.seq + 1L
        val next = NetworkSnapshot(
            connected = connected,
            validated = normalizedValidated,
            transport = normalizedTransport,
            networkHandle = normalizedHandle,
            seq = nextSeq,
            reason = reason,
        )
        currentSnapshot = next

        val shouldNotify = !wasInitialized ||
            prev.connected != next.connected ||
            prev.transport != next.transport ||
            prev.validated != next.validated ||
            handleChanged

        return NetworkTransitionDecision(
            snapshot = next,
            shouldEvictConnections = shouldEvict,
            shouldNotifyWeb = shouldNotify,
            transitionedToOnline = transitionedToOnline,
            transportChanged = transportChanged,
        )
    }

    @Synchronized
    fun onNetworkLost(
        lostNetworkHandle: Long? = null,
        reason: String = "lost",
    ): NetworkTransitionDecision {
        val prev = currentSnapshot
        // Ignore stale onLost callback for a network that was already superseded by a newer handle.
        if (
            initialized &&
            lostNetworkHandle != null &&
            lostNetworkHandle != 0L &&
            prev.connected &&
            prev.networkHandle != 0L &&
            prev.networkHandle != lostNetworkHandle
        ) {
            return NetworkTransitionDecision(
                snapshot = prev,
                shouldEvictConnections = false,
                shouldNotifyWeb = false,
                transitionedToOnline = false,
                transportChanged = false,
            )
        }
        return onNetworkState(
            connected = false,
            validated = false,
            transport = NetworkTransportKind.NONE,
            networkHandle = 0L,
            reason = reason,
        )
    }

    companion object {
        fun classifyCapabilities(
            capabilities: NetworkCapabilities?,
        ): Triple<Boolean, Boolean, NetworkTransportKind> {
            if (capabilities == null) {
                return Triple(false, false, NetworkTransportKind.NONE)
            }
            val hasInternet = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            if (!hasInternet) {
                return Triple(false, false, NetworkTransportKind.NONE)
            }
            val validated = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
            val transport = when {
                capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> NetworkTransportKind.WIFI
                capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> NetworkTransportKind.CELLULAR
                capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> NetworkTransportKind.ETHERNET
                capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> NetworkTransportKind.VPN
                else -> NetworkTransportKind.OTHER
            }
            return Triple(true, validated, transport)
        }
    }
}
