package top.izuna.foliamajor.android.source

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

// 覆盖 SourceWebLoginPersistGuard 全部 5 种状态、CAS 迁移、异常回滚隔离与并发竞态的纯 JVM 单元测试。
class SourceWebLoginPersistGuardTest {

    @Test
    fun normalPersistAndAuthenticatedSettlementFollowsExpectedStateMachine() {
        val guard = SourceWebLoginPersistGuard()
        assertEquals(SourceWebLoginPersistGuard.State.IDLE, guard.currentState())
        assertFalse(guard.isPersisting)
        assertFalse(guard.isSettled)
        assertFalse(guard.canWriteNow())

        assertTrue(guard.tryBeginPersist())
        assertEquals(SourceWebLoginPersistGuard.State.PERSISTING, guard.currentState())
        assertTrue(guard.isPersisting)
        assertFalse(guard.isSettled)
        assertTrue(guard.canWriteNow())

        // Duplicate begin while PERSISTING must be rejected.
        assertFalse(guard.tryBeginPersist())

        val writes = AtomicInteger(0)
        val rollbacks = AtomicInteger(0)
        val outcome = guard.executeProtectedWrite(
            isHostAlive = { true },
            writeAction = { writes.incrementAndGet() },
            rollbackAction = { rollbacks.incrementAndGet() },
        )
        assertEquals(SourceWebLoginPersistGuard.WriteOutcome.WRITTEN_PENDING_SETTLE, outcome)
        assertEquals(1, writes.get())
        assertEquals(0, rollbacks.get())
        assertEquals(SourceWebLoginPersistGuard.State.PERSISTED_PENDING_SETTLE, guard.currentState())
        assertTrue(guard.isPersisting)
        assertFalse(guard.isSettled)
        assertFalse(guard.canWriteNow())
        assertFalse(guard.tryBeginPersist())

        assertTrue(guard.trySettleAuthenticated())
        assertEquals(SourceWebLoginPersistGuard.State.SETTLED_AUTHENTICATED, guard.currentState())
        assertFalse(guard.isPersisting)
        assertTrue(guard.isSettled)
        assertFalse(guard.tryBeginPersist())
        assertFalse(guard.trySettleAuthenticated())

        // Terminating after authenticated settlement must be a no-op.
        val afterAuth = guard.trySettleTerminated()
        assertFalse(afterAuth.settledNow)
        assertFalse(afterAuth.needsCookieRollback)
        assertEquals(SourceWebLoginPersistGuard.State.SETTLED_AUTHENTICATED, guard.currentState())
    }

    @Test
    fun executeProtectedWriteSkipsWhenNotPersistingOrHostDeadAndRestoresIdle() {
        // 1) Calling executeProtectedWrite before tryBeginPersist skips write and stays IDLE.
        val idleGuard = SourceWebLoginPersistGuard()
        val idleWrites = AtomicInteger(0)
        val idleRollbacks = AtomicInteger(0)
        val idleOutcome = idleGuard.executeProtectedWrite(
            isHostAlive = { true },
            writeAction = { idleWrites.incrementAndGet() },
            rollbackAction = { idleRollbacks.incrementAndGet() },
        )
        assertEquals(SourceWebLoginPersistGuard.WriteOutcome.SKIPPED_CANCELLED, idleOutcome)
        assertEquals(0, idleWrites.get())
        assertEquals(0, idleRollbacks.get())
        assertEquals(SourceWebLoginPersistGuard.State.IDLE, idleGuard.currentState())

        // 2) Host dead before write skips write and releases PERSISTING back to IDLE.
        val deadHostGuard = SourceWebLoginPersistGuard()
        assertTrue(deadHostGuard.tryBeginPersist())
        val deadWrites = AtomicInteger(0)
        val deadRollbacks = AtomicInteger(0)
        val deadOutcome = deadHostGuard.executeProtectedWrite(
            isHostAlive = { false },
            writeAction = { deadWrites.incrementAndGet() },
            rollbackAction = { deadRollbacks.incrementAndGet() },
        )
        assertEquals(SourceWebLoginPersistGuard.WriteOutcome.SKIPPED_CANCELLED, deadOutcome)
        assertEquals(0, deadWrites.get())
        assertEquals(0, deadRollbacks.get())
        assertEquals(SourceWebLoginPersistGuard.State.IDLE, deadHostGuard.currentState())

        // 3) Terminated before write skips write and remains SETTLED_TERMINATED.
        val cancelledGuard = SourceWebLoginPersistGuard()
        assertTrue(cancelledGuard.tryBeginPersist())
        val decision = cancelledGuard.trySettleTerminated()
        assertTrue(decision.settledNow)
        assertFalse(decision.needsCookieRollback)
        val cancelledWrites = AtomicInteger(0)
        val cancelledOutcome = cancelledGuard.executeProtectedWrite(
            isHostAlive = { true },
            writeAction = { cancelledWrites.incrementAndGet() },
            rollbackAction = { throw AssertionError("Rollback should not run when write was skipped") },
        )
        assertEquals(SourceWebLoginPersistGuard.WriteOutcome.SKIPPED_CANCELLED, cancelledOutcome)
        assertEquals(0, cancelledWrites.get())
        assertEquals(SourceWebLoginPersistGuard.State.SETTLED_TERMINATED, cancelledGuard.currentState())
    }

    @Test
    fun concurrentCancelDuringWriteTriggersCasRollbackAndBlocksAuthSettlement() {
        val guard = SourceWebLoginPersistGuard()
        assertTrue(guard.tryBeginPersist())

        val writes = AtomicInteger(0)
        val rollbacks = AtomicInteger(0)
        val outcome = guard.executeProtectedWrite(
            isHostAlive = { true },
            writeAction = {
                writes.incrementAndGet()
                val decision = guard.trySettleTerminated()
                assertTrue(decision.settledNow)
                assertFalse("Cancel during PERSISTING relies on writer CAS rollback", decision.needsCookieRollback)
            },
            rollbackAction = { rollbacks.incrementAndGet() },
        )
        assertEquals(SourceWebLoginPersistGuard.WriteOutcome.ROLLED_BACK_AFTER_CANCEL, outcome)
        assertEquals(1, writes.get())
        assertEquals(1, rollbacks.get())
        assertEquals(SourceWebLoginPersistGuard.State.SETTLED_TERMINATED, guard.currentState())
        assertTrue(guard.isSettled)
        assertFalse(guard.trySettleAuthenticated())
    }

    @Test
    fun hostDeathDuringWriteRollsBackAndReturnsToIdle() {
        val guard = SourceWebLoginPersistGuard()
        assertTrue(guard.tryBeginPersist())

        val hostAlive = AtomicBoolean(true)
        val writes = AtomicInteger(0)
        val rollbacks = AtomicInteger(0)
        val outcome = guard.executeProtectedWrite(
            isHostAlive = { hostAlive.get() },
            writeAction = {
                writes.incrementAndGet()
                hostAlive.set(false)
            },
            rollbackAction = { rollbacks.incrementAndGet() },
        )
        assertEquals(SourceWebLoginPersistGuard.WriteOutcome.ROLLED_BACK_AFTER_CANCEL, outcome)
        assertEquals(1, writes.get())
        assertEquals(1, rollbacks.get())
        assertEquals(SourceWebLoginPersistGuard.State.IDLE, guard.currentState())
        assertFalse(guard.isSettled)
    }

    @Test
    fun terminateDuringPendingSettleRequestsCookieRollbackExactlyOnce() {
        val guard = SourceWebLoginPersistGuard()
        assertTrue(guard.tryBeginPersist())
        val outcome = guard.executeProtectedWrite(
            isHostAlive = { true },
            writeAction = {},
            rollbackAction = {},
        )
        assertEquals(SourceWebLoginPersistGuard.WriteOutcome.WRITTEN_PENDING_SETTLE, outcome)
        assertEquals(SourceWebLoginPersistGuard.State.PERSISTED_PENDING_SETTLE, guard.currentState())

        val firstTerminate = guard.trySettleTerminated()
        assertTrue(firstTerminate.settledNow)
        assertTrue(firstTerminate.needsCookieRollback)
        assertEquals(SourceWebLoginPersistGuard.State.SETTLED_TERMINATED, guard.currentState())

        val secondTerminate = guard.trySettleTerminated()
        assertFalse(secondTerminate.settledNow)
        assertFalse(secondTerminate.needsCookieRollback)
        assertFalse(guard.trySettleAuthenticated())
    }

    @Test
    fun abortPersistReleasesSlotForRetryAndIsNoOpOutsidePersisting() {
        val guard = SourceWebLoginPersistGuard()
        assertTrue(guard.tryBeginPersist())
        guard.abortPersist()
        assertEquals(SourceWebLoginPersistGuard.State.IDLE, guard.currentState())

        // Retry succeeds after abortPersist.
        assertTrue(guard.tryBeginPersist())
        val outcome = guard.executeProtectedWrite(
            isHostAlive = { true },
            writeAction = {},
            rollbackAction = {},
        )
        assertEquals(SourceWebLoginPersistGuard.WriteOutcome.WRITTEN_PENDING_SETTLE, outcome)

        // Calling abortPersist in PERSISTED_PENDING_SETTLE or SETTLED states must not revert state.
        guard.abortPersist()
        assertEquals(SourceWebLoginPersistGuard.State.PERSISTED_PENDING_SETTLE, guard.currentState())
        assertTrue(guard.trySettleAuthenticated())
        guard.abortPersist()
        assertEquals(SourceWebLoginPersistGuard.State.SETTLED_AUTHENTICATED, guard.currentState())
    }

    @Test
    fun rollbackExceptionIsIsolatedInBothCancelAndHostDeathPaths() {
        // 1) Concurrent cancel path
        val cancelGuard = SourceWebLoginPersistGuard()
        assertTrue(cancelGuard.tryBeginPersist())
        val cancelOutcome = cancelGuard.executeProtectedWrite(
            isHostAlive = { true },
            writeAction = { cancelGuard.trySettleTerminated() },
            rollbackAction = { throw IllegalStateException("cookie store busy") },
        )
        assertEquals(SourceWebLoginPersistGuard.WriteOutcome.ROLLED_BACK_AFTER_CANCEL, cancelOutcome)
        assertEquals(SourceWebLoginPersistGuard.State.SETTLED_TERMINATED, cancelGuard.currentState())

        // 2) Host death after write path
        val hostGuard = SourceWebLoginPersistGuard()
        assertTrue(hostGuard.tryBeginPersist())
        val hostAlive = AtomicBoolean(true)
        val hostOutcome = hostGuard.executeProtectedWrite(
            isHostAlive = { hostAlive.get() },
            writeAction = { hostAlive.set(false) },
            rollbackAction = { throw RuntimeException("rollback failed") },
        )
        assertEquals(SourceWebLoginPersistGuard.WriteOutcome.ROLLED_BACK_AFTER_CANCEL, hostOutcome)
        assertEquals(SourceWebLoginPersistGuard.State.IDLE, hostGuard.currentState())
    }

    @Test
    fun concurrentWriteAuthenticateAndTerminateRacesGuaranteeSingleSettlementAndNoCookieLeak() {
        val workers = 4
        val executor = Executors.newFixedThreadPool(workers)
        try {
            repeat(60) {
                val guard = SourceWebLoginPersistGuard()
                assertTrue(guard.tryBeginPersist())

                val barrier = CyclicBarrier(workers)
                val writeEntered = CountDownLatch(1)
                val cookieWritten = AtomicBoolean(false)
                val rollbackCount = AtomicInteger(0)
                val authSettledCount = AtomicInteger(0)
                val terminateSettledCount = AtomicInteger(0)

                val writerFuture = executor.submit {
                    barrier.await(5, TimeUnit.SECONDS)
                    val outcome = guard.executeProtectedWrite(
                        isHostAlive = { true },
                        writeAction = {
                            writeEntered.countDown()
                            cookieWritten.set(true)
                        },
                        rollbackAction = { rollbackCount.incrementAndGet() },
                    )
                    if (outcome == SourceWebLoginPersistGuard.WriteOutcome.WRITTEN_PENDING_SETTLE) {
                        if (guard.trySettleAuthenticated()) {
                            authSettledCount.incrementAndGet()
                        }
                    }
                }

                val terminatorFutures = (0 until workers - 1).map {
                    executor.submit {
                        barrier.await(5, TimeUnit.SECONDS)
                        val decision = guard.trySettleTerminated()
                        if (decision.settledNow) {
                            terminateSettledCount.incrementAndGet()
                        }
                        if (decision.needsCookieRollback) {
                            rollbackCount.incrementAndGet()
                        }
                    }
                }

                writerFuture.get(5, TimeUnit.SECONDS)
                terminatorFutures.forEach { it.get(5, TimeUnit.SECONDS) }

                val totalSettled = authSettledCount.get() + terminateSettledCount.get()
                assertEquals("Guard must settle strictly once across all contenders", 1, totalSettled)
                assertTrue(guard.isSettled)

                if (guard.currentState() == SourceWebLoginPersistGuard.State.SETTLED_TERMINATED) {
                    if (cookieWritten.get()) {
                        assertEquals(
                            "Terminated run that wrote a cookie must roll back strictly once",
                            1,
                            rollbackCount.get(),
                        )
                    } else {
                        assertEquals(0, rollbackCount.get())
                    }
                } else {
                    assertEquals(SourceWebLoginPersistGuard.State.SETTLED_AUTHENTICATED, guard.currentState())
                    assertTrue(cookieWritten.get())
                    assertEquals(0, rollbackCount.get())
                }
            }
        } finally {
            executor.shutdownNow()
        }
    }
}
