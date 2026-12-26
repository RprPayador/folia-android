package top.izuna.foliamajor.android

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
        )
        assertTrue(initial.snapshot.connected)
        assertEquals(NetworkTransportKind.WIFI, initial.snapshot.transport)
        assertEquals(1L, initial.snapshot.seq)
        assertFalse(initial.shouldEvictConnections)
        assertTrue(initial.shouldNotifyWeb)

        // Identical snapshot is deduplicated.
        val dup = tracker.onNetworkState(
            connected = true,
            validated = true,
            transport = NetworkTransportKind.WIFI,
            networkHandle = 101L,
            reason = "capabilities",
        )
        assertFalse(dup.shouldEvictConnections)
        assertFalse(dup.shouldNotifyWeb)
        assertEquals(1L, dup.snapshot.seq)

        // Switch Wi-Fi -> Cellular: evict idle pool & notify web.
        val switched = tracker.onNetworkState(
            connected = true,
            validated = true,
            transport = NetworkTransportKind.CELLULAR,
            networkHandle = 202L,
            reason = "capabilities",
        )
        assertTrue(switched.shouldEvictConnections)
        assertTrue(switched.shouldNotifyWeb)
        assertTrue(switched.transportChanged)
        assertFalse(switched.transitionedToOnline)
        assertEquals(NetworkTransportKind.CELLULAR, switched.snapshot.transport)
        assertEquals(2L, switched.snapshot.seq)

        // Stale onLost for superseded Wi-Fi handle (101L) is ignored.
        val staleLost = tracker.onNetworkLost(lostNetworkHandle = 101L)
        assertFalse(staleLost.shouldEvictConnections)
        assertFalse(staleLost.shouldNotifyWeb)
        assertTrue(staleLost.snapshot.connected)
        assertEquals(2L, staleLost.snapshot.seq)

        // Active Cellular handle lost -> offline + evict + notify.
        val lost = tracker.onNetworkLost(lostNetworkHandle = 202L)
        assertFalse(lost.snapshot.connected)
        assertEquals(NetworkTransportKind.NONE, lost.snapshot.transport)
        assertTrue(lost.shouldEvictConnections)
        assertTrue(lost.shouldNotifyWeb)
        assertEquals(3L, lost.snapshot.seq)

        // Reconnect on Wi-Fi -> online + evict + notify.
        val reconnected = tracker.onNetworkState(
            connected = true,
            validated = true,
            transport = NetworkTransportKind.WIFI,
            networkHandle = 303L,
            reason = "available",
        )
        assertTrue(reconnected.snapshot.connected)
        assertTrue(reconnected.transitionedToOnline)
        assertTrue(reconnected.shouldEvictConnections)
        assertTrue(reconnected.shouldNotifyWeb)
        assertEquals(4L, reconnected.snapshot.seq)

        val script = FoliaAndroidPlugin.buildNetworkStateDispatchScript(reconnected.snapshot)
        assertTrue(script.contains(FoliaAndroidPlugin.NETWORK_CHANGED_BROWSER_EVENT))
        assertTrue(script.contains("\"wifi\""))
    }
}
