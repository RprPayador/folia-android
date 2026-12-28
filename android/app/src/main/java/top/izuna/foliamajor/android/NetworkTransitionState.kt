package top.izuna.foliamajor.android

import android.net.ConnectivityManager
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
    val metered: Boolean = false,
    val dataSaver: Boolean = false,
    val networkHandle: Long = 0L,
    val seq: Long = 0L,
    val reason: String = "initial",
    val generation: Long = 0L,
)

data class NetworkTransitionDecision(
    val snapshot: NetworkSnapshot,
    val shouldEvictConnections: Boolean,
    val shouldAbortActiveStreams: Boolean = false,
    val shouldNotifyWeb: Boolean,
    val transitionedToOnline: Boolean,
    val transportChanged: Boolean,
)

/**
 * Pure-JVM network transition state machine.
 * Deduplicates identical snapshots and flags when OkHttp idle connections should be evicted
 * and when stale active proxy streams should be aborted.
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
        metered: Boolean = false,
        dataSaver: Boolean = false,
    ): NetworkTransitionDecision {
        val prev = currentSnapshot
        val normalizedTransport = if (connected) transport else NetworkTransportKind.NONE
        val normalizedValidated = connected && validated
        val normalizedMetered = connected && metered
        val normalizedDataSaver = dataSaver
        val normalizedHandle = if (connected) networkHandle else 0L

        val sameLogicalState = initialized &&
            prev.connected == connected &&
            prev.validated == normalizedValidated &&
            prev.transport == normalizedTransport &&
            prev.metered == normalizedMetered &&
            prev.dataSaver == normalizedDataSaver &&
            prev.networkHandle == normalizedHandle

        if (sameLogicalState) {
            return NetworkTransitionDecision(
                snapshot = prev,
                shouldEvictConnections = false,
                shouldAbortActiveStreams = false,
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

        val validatedBecameTrue = wasInitialized &&
            prev.connected &&
            connected &&
            !prev.validated &&
            normalizedValidated
        val networkTransitioned = transitionedToOnline ||
            transportChanged ||
            handleChanged ||
            validatedBecameTrue

        val shouldAbortActiveStreams = transitionedToOffline || transportChanged || handleChanged
        val shouldEvict = shouldAbortActiveStreams || transitionedToOnline || validatedBecameTrue
        val nextSeq = prev.seq + 1L
        val nextGeneration = if (networkTransitioned) prev.generation + 1L else prev.generation
        val next = NetworkSnapshot(
            connected = connected,
            validated = normalizedValidated,
            transport = normalizedTransport,
            metered = normalizedMetered,
            dataSaver = normalizedDataSaver,
            networkHandle = normalizedHandle,
            seq = nextSeq,
            reason = reason,
            generation = nextGeneration,
        )
        currentSnapshot = next

        val shouldNotify = !wasInitialized ||
            prev.connected != next.connected ||
            prev.transport != next.transport ||
            prev.validated != next.validated ||
            prev.metered != next.metered ||
            prev.dataSaver != next.dataSaver ||
            handleChanged

        return NetworkTransitionDecision(
            snapshot = next,
            shouldEvictConnections = shouldEvict,
            shouldAbortActiveStreams = shouldAbortActiveStreams,
            shouldNotifyWeb = shouldNotify,
            transitionedToOnline = transitionedToOnline,
            transportChanged = transportChanged,
        )
    }

    @Synchronized
    fun onNetworkLost(
        lostNetworkHandle: Long? = null,
        reason: String = "lost",
        dataSaver: Boolean? = null,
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
                shouldAbortActiveStreams = false,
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
            metered = false,
            dataSaver = dataSaver ?: prev.dataSaver,
        )
    }

    companion object {
        fun classifyCapabilities(
            capabilities: NetworkCapabilities?,
        ): Triple<Boolean, Boolean, NetworkTransportKind> {
            if (capabilities == null) {
                return Triple(false, false, NetworkTransportKind.NONE)
            }
            return classifyCapabilities(
                hasInternet = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET),
                validated = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED),
                hasTransport = { transport -> capabilities.hasTransport(transport) },
            )
        }

        internal fun classifyCapabilities(
            hasInternet: Boolean,
            validated: Boolean,
            hasTransport: (Int) -> Boolean,
        ): Triple<Boolean, Boolean, NetworkTransportKind> {
            if (!hasInternet) {
                return Triple(false, false, NetworkTransportKind.NONE)
            }
            val transport = when {
                hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> NetworkTransportKind.VPN
                hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> NetworkTransportKind.WIFI
                hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> NetworkTransportKind.CELLULAR
                hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> NetworkTransportKind.ETHERNET
                else -> NetworkTransportKind.OTHER
            }
            return Triple(true, validated, transport)
        }

        fun resolveMetered(
            capabilities: NetworkCapabilities?,
            activeNetworkMetered: Boolean? = null,
        ): Boolean {
            if (capabilities != null) {
                if (!capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
                    return false
                }
                return !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
            }
            return activeNetworkMetered == true
        }

        fun isDataSaverRestricted(restrictBackgroundStatus: Int): Boolean =
            restrictBackgroundStatus == ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED
    }
}
