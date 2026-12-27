package top.izuna.foliamajor.android

import android.net.ConnectivityManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NetworkTransitionStateTest {

    @Test
    fun deduplicatesIdenticalSnapshotsAndEvictsOnDisconnectSwitchAndReconnect() {
        val tracker = NetworkTransitionTracker()

        // Initial Wi-Fi snapshot notifies web without unnecessary eviction.
        val initial = tracker.onNetworkState(
            connected = true,
            validated = true,
            transport = NetworkTransportKind.WIFI,
            networkHandle = 101L,
            reason = "initial",
            metered = false,
            dataSaver = false,
        )
        assertTrue(initial.snapshot.connected)
        assertEquals(NetworkTransportKind.WIFI, initial.snapshot.transport)
        assertFalse(initial.snapshot.metered)
        assertFalse(initial.snapshot.dataSaver)
        assertEquals(1L, initial.snapshot.seq)
        assertFalse(initial.shouldEvictConnections)
        assertFalse(initial.shouldAbortActiveStreams)
        assertTrue(initial.shouldNotifyWeb)

        // Identical snapshot is deduplicated.
        val dup = tracker.onNetworkState(
            connected = true,
            validated = true,
            transport = NetworkTransportKind.WIFI,
            networkHandle = 101L,
            reason = "capabilities",
            metered = false,
            dataSaver = false,
        )
        assertFalse(dup.shouldEvictConnections)
        assertFalse(dup.shouldAbortActiveStreams)
        assertFalse(dup.shouldNotifyWeb)
        assertEquals(1L, dup.snapshot.seq)

        // Switch Wi-Fi -> Metered Cellular: abort stale streams, evict idle pool & notify web.
        val switched = tracker.onNetworkState(
            connected = true,
            validated = true,
            transport = NetworkTransportKind.CELLULAR,
            networkHandle = 202L,
            reason = "capabilities",
            metered = true,
            dataSaver = true,
        )
        assertTrue(switched.shouldEvictConnections)
        assertTrue(switched.shouldAbortActiveStreams)
        assertTrue(switched.shouldNotifyWeb)
        assertTrue(switched.transportChanged)
        assertFalse(switched.transitionedToOnline)
        assertEquals(NetworkTransportKind.CELLULAR, switched.snapshot.transport)
        assertTrue(switched.snapshot.metered)
        assertTrue(switched.snapshot.dataSaver)
        assertEquals(2L, switched.snapshot.seq)

        // Stale onLost for superseded Wi-Fi handle (101L) is ignored.
        val staleLost = tracker.onNetworkLost(lostNetworkHandle = 101L)
        assertFalse(staleLost.shouldEvictConnections)
        assertFalse(staleLost.shouldAbortActiveStreams)
        assertFalse(staleLost.shouldNotifyWeb)
        assertTrue(staleLost.snapshot.connected)
        assertEquals(2L, staleLost.snapshot.seq)

        // Active Cellular handle lost -> offline + abort + evict + notify, preserving dataSaver while clearing metered.
        val lost = tracker.onNetworkLost(lostNetworkHandle = 202L)
        assertFalse(lost.snapshot.connected)
        assertEquals(NetworkTransportKind.NONE, lost.snapshot.transport)
        assertFalse(lost.snapshot.metered)
        assertTrue(lost.snapshot.dataSaver)
        assertTrue(lost.shouldEvictConnections)
        assertTrue(lost.shouldAbortActiveStreams)
        assertTrue(lost.shouldNotifyWeb)
        assertEquals(3L, lost.snapshot.seq)

        // Reconnect on Wi-Fi -> online + evict + notify (no stale stream abort required on offline->online).
        val reconnected = tracker.onNetworkState(
            connected = true,
            validated = true,
            transport = NetworkTransportKind.WIFI,
            networkHandle = 303L,
            reason = "available",
            metered = false,
            dataSaver = true,
        )
        assertTrue(reconnected.snapshot.connected)
        assertTrue(reconnected.transitionedToOnline)
        assertTrue(reconnected.shouldEvictConnections)
        assertFalse(reconnected.shouldAbortActiveStreams)
        assertTrue(reconnected.shouldNotifyWeb)
        assertFalse(reconnected.snapshot.metered)
        assertTrue(reconnected.snapshot.dataSaver)
        assertEquals(4L, reconnected.snapshot.seq)

        val script = FoliaAndroidPlugin.buildNetworkStateDispatchScript(reconnected.snapshot)
        assertTrue(script.contains(FoliaAndroidPlugin.NETWORK_CHANGED_BROWSER_EVENT))
        assertTrue(script.contains("\"wifi\""))
        assertTrue(script.contains("\"metered\":false"))
        assertTrue(script.contains("\"dataSaver\":true"))
    }

    @Test
    fun notifiesOnMeteredOrDataSaverChangeWithoutAbortingActiveStreams() {
        val tracker = NetworkTransitionTracker()
        tracker.onNetworkState(
            connected = true,
            validated = true,
            transport = NetworkTransportKind.WIFI,
            networkHandle = 500L,
            reason = "initial",
            metered = false,
            dataSaver = false,
        )

        val meteredChanged = tracker.onNetworkState(
            connected = true,
            validated = true,
            transport = NetworkTransportKind.WIFI,
            networkHandle = 500L,
            reason = "capabilities",
            metered = true,
            dataSaver = false,
        )
        assertTrue(meteredChanged.shouldNotifyWeb)
        assertFalse(meteredChanged.shouldEvictConnections)
        assertFalse(meteredChanged.shouldAbortActiveStreams)
        assertTrue(meteredChanged.snapshot.metered)
        assertFalse(meteredChanged.snapshot.dataSaver)

        val dataSaverChanged = tracker.onNetworkState(
            connected = true,
            validated = true,
            transport = NetworkTransportKind.WIFI,
            networkHandle = 500L,
            reason = "resume-policy",
            metered = true,
            dataSaver = true,
        )
        assertTrue(dataSaverChanged.shouldNotifyWeb)
        assertFalse(dataSaverChanged.shouldEvictConnections)
        assertFalse(dataSaverChanged.shouldAbortActiveStreams)
        assertTrue(dataSaverChanged.snapshot.dataSaver)

        // Same transport, different network handle (e.g. Wi-Fi AP handoff) must abort stale active streams.
        val handleChanged = tracker.onNetworkState(
            connected = true,
            validated = true,
            transport = NetworkTransportKind.WIFI,
            networkHandle = 501L,
            reason = "available",
            metered = true,
            dataSaver = true,
        )
        assertTrue(handleChanged.shouldAbortActiveStreams)
        assertTrue(handleChanged.shouldEvictConnections)
        assertTrue(handleChanged.shouldNotifyWeb)
    }

    @Test
    fun resolvesMeteredFallbackAndDataSaverRestrictBackgroundStatus() {
        assertTrue(NetworkTransitionTracker.resolveMetered(capabilities = null, activeNetworkMetered = true))
        assertFalse(NetworkTransitionTracker.resolveMetered(capabilities = null, activeNetworkMetered = false))
        assertFalse(NetworkTransitionTracker.resolveMetered(capabilities = null, activeNetworkMetered = null))

        assertTrue(
            NetworkTransitionTracker.isDataSaverRestricted(ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED),
        )
        assertFalse(
            NetworkTransitionTracker.isDataSaverRestricted(ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED),
        )
        assertFalse(
            NetworkTransitionTracker.isDataSaverRestricted(ConnectivityManager.RESTRICT_BACKGROUND_STATUS_WHITELISTED),
        )
    }
}
