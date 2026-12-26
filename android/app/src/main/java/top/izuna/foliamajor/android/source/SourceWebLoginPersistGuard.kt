package top.izuna.foliamajor.android.source

// 协调 WebView 登录 Cookie 异步落盘与弹窗取消/单次结算的纯 Kotlin 原子守卫。
import java.util.concurrent.atomic.AtomicReference

/**
 * 协调 `SourceWebViewLoginDialog` 的 `persistCapturedCookie` 与 `finish` 并发竞态的无锁状态机。
 *
 * 状态迁移保证：
 * - 一旦进入取消/关闭终态（`SETTLED_TERMINATED`），后台线程写入前检查会被阻断；
 * - 若取消发生在 `saveCookie` 执行期间，写入后提交原子转换会失败并立即在后台线程回滚残留凭证；
 * - 若取消发生在 `saveCookie` 完成之后、主线程结算之前，取消结算方会收到 `needsRollback = true` 并清理残留凭证；
 * - 无论并发顺序如何，终态结算最多成功一次，确保 `onFinished` 严格单次回调。
 */
internal class SourceWebLoginPersistGuard {

    enum class State {
        IDLE,
        PERSISTING,
        PERSISTED_PENDING_SETTLE,
        SETTLED_AUTHENTICATED,
        SETTLED_TERMINATED,
    }

    enum class WriteOutcome {
        WRITTEN_PENDING_SETTLE,
        SKIPPED_CANCELLED,
        ROLLED_BACK_AFTER_CANCEL,
    }

    data class TerminateDecision(
        val settledNow: Boolean,
        val needsCookieRollback: Boolean,
    )

    private val state = AtomicReference(State.IDLE)

    val isSettled: Boolean
        get() = when (state.get()) {
            State.SETTLED_AUTHENTICATED, State.SETTLED_TERMINATED -> true
            else -> false
        }

    val isPersisting: Boolean
        get() = when (state.get()) {
            State.PERSISTING, State.PERSISTED_PENDING_SETTLE -> true
            else -> false
        }

    fun currentState(): State = state.get()

    /** 尝试将状态从 IDLE 切换至 PERSISTING；若已在持久化或已结算则返回 false。 */
    fun tryBeginPersist(): Boolean = state.compareAndSet(State.IDLE, State.PERSISTING)

    /** 写入前复查当前是否仍处于可提交的 PERSISTING 状态。 */
    fun canWriteNow(): Boolean = state.get() == State.PERSISTING

    /**
     * 在取消守卫保护下执行持久化写入：
     * - 写入前已取消或宿主已失活时直接跳过写入；
     * - 写入完成后原子推进至 `PERSISTED_PENDING_SETTLE`；若期间发生并发取消导致 CAS 失败，立即执行回滚。
     */
    fun executeProtectedWrite(
        isHostAlive: () -> Boolean,
        writeAction: () -> Unit,
        rollbackAction: () -> Unit,
    ): WriteOutcome {
        if (!canWriteNow() || !isHostAlive()) {
            state.compareAndSet(State.PERSISTING, State.IDLE)
            return WriteOutcome.SKIPPED_CANCELLED
        }
        writeAction()
        if (state.compareAndSet(State.PERSISTING, State.PERSISTED_PENDING_SETTLE)) {
            if (!isHostAlive()) {
                // 宿主在写入窗口内销毁时，如果尚未被取消则回滚并等待主线程收尾。
                if (state.compareAndSet(State.PERSISTED_PENDING_SETTLE, State.IDLE)) {
                    runCatching { rollbackAction() }
                    return WriteOutcome.ROLLED_BACK_AFTER_CANCEL
                }
            }
            return WriteOutcome.WRITTEN_PENDING_SETTLE
        }
        // 写入执行期间并发发生了取消/销毁，立即在后台线程撤销刚写入的残留凭证。
        runCatching { rollbackAction() }
        return WriteOutcome.ROLLED_BACK_AFTER_CANCEL
    }

    /** 写入异常或任务被拒绝时释放 PERSISTING 占位，允许用户在弹窗未关闭时重试。 */
    fun abortPersist() {
        state.compareAndSet(State.PERSISTING, State.IDLE)
    }

    /** 主线程尝试完成认证成功结算；仅在仍处于 PERSISTED_PENDING_SETTLE 时返回 true。 */
    fun trySettleAuthenticated(): Boolean =
        state.compareAndSet(State.PERSISTED_PENDING_SETTLE, State.SETTLED_AUTHENTICATED)

    /**
     * 尝试以取消或失败方式终结弹窗，严格保证单次结算；
     * 若此前已有凭证写入但尚未完成认证结算，返回 `needsCookieRollback = true` 以便清理残留凭证。
     */
    fun trySettleTerminated(): TerminateDecision {
        while (true) {
            val current = state.get()
            if (current == State.SETTLED_AUTHENTICATED || current == State.SETTLED_TERMINATED) {
                return TerminateDecision(settledNow = false, needsCookieRollback = false)
            }
            if (state.compareAndSet(current, State.SETTLED_TERMINATED)) {
                return TerminateDecision(
                    settledNow = true,
                    needsCookieRollback = current == State.PERSISTED_PENDING_SETTLE,
                )
            }
        }
    }
}
