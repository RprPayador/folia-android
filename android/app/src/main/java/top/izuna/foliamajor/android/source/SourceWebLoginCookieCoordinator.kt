package top.izuna.foliamajor.android.source

// 协调音源登录弹窗的后台 Cookie 轮询、并发防重检查、持久化提交与取消回滚。
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean

/** Cookie 轮询与持久化协作者所需的宿主运行时桥接。 */
internal interface SourceWebLoginCookieHost {
    fun isHostAlive(): Boolean
    fun isExecutorShutdown(): Boolean
    fun dispatchToMain(action: () -> Unit)
    fun postDelayedMain(runnable: Runnable, delayMs: Long)
    fun removeMainCallbacks(runnable: Runnable)
    fun submitIoTask(taskName: String, onRejected: (() -> Unit)? = null, task: () -> Unit): Boolean
    fun executeIoRaw(task: Runnable)
    fun readCookie(url: String): String?
    fun flushCookies()
    fun activeUrl(): String
    fun commitCredential(sourceId: String, rawCookie: String)
    fun rollbackCredential(sourceId: String)
    fun localized(zh: String, en: String): String
    fun onShowInlineErrorBanner(message: String)
    fun onFinish(authenticated: Boolean, cancelled: Boolean)
    fun onStopAuxWatchdogs()
    fun logWarning(message: String, throwable: Throwable?)
}

/**
 * 封装登录弹窗的后台 Cookie 轮询与凭证落盘状态机，复用 [SourceWebLoginPersistGuard]
 * 保障取消与异步写入竞态下的零残留与单次结算。
 */
internal class SourceWebLoginCookieCoordinator(
    private val policy: SourceProxyPolicy,
    private val host: SourceWebLoginCookieHost,
    private val initialPollDelayMs: Long = SourceWebViewLoginDialog.INITIAL_POLL_DELAY_MS,
    private val pollIntervalMs: Long = SourceWebViewLoginDialog.POLL_INTERVAL_MS,
) {
    private val persistGuard = SourceWebLoginPersistGuard()
    private val checkingCookiesState = AtomicBoolean(false)
    private val pollingActiveState = AtomicBoolean(false)
    private var pollRunnable: Runnable? = null

    val isDestroyed: Boolean
        get() = persistGuard.isSettled

    val persistingCookie: Boolean
        get() = persistGuard.isPersisting

    val isCheckingCookies: Boolean
        get() = checkingCookiesState.get()

    val isPollingActive: Boolean
        get() = pollingActiveState.get()

    fun isActiveForWork(): Boolean = !isDestroyed && host.isHostAlive()

    fun trySettleAuthenticated(): Boolean = persistGuard.trySettleAuthenticated()

    fun trySettleTerminated(): SourceWebLoginPersistGuard.TerminateDecision = persistGuard.trySettleTerminated()

    fun clearActiveStatesOnFinish() {
        pollingActiveState.set(false)
        checkingCookiesState.set(false)
    }

    fun startPolling() {
        stopPolling()
        if (!isActiveForWork() || persistingCookie) return
        pollingActiveState.set(true)
        scheduleNextPoll(initialPollDelayMs)
    }

    fun stopPolling() {
        pollingActiveState.set(false)
        pollRunnable?.let { host.removeMainCallbacks(it) }
        pollRunnable = null
        host.onStopAuxWatchdogs()
    }

    private fun scheduleNextPoll(delayMs: Long) {
        if (!pollingActiveState.get() || !isActiveForWork() || persistingCookie) return
        pollRunnable?.let { host.removeMainCallbacks(it) }
        val task = Runnable {
            if (isDestroyed || !pollingActiveState.get()) return@Runnable
            if (!host.isHostAlive()) {
                host.onFinish(authenticated = false, cancelled = true)
                return@Runnable
            }
            if (persistingCookie) return@Runnable
            checkCookiesAndMaybeFinish(
                currentUrl = host.activeUrl(),
                reschedulePollingOnMiss = true,
            )
        }
        pollRunnable = task
        host.postDelayedMain(task, delayMs)
    }

    fun checkCookiesAndMaybeFinish(
        currentUrl: String,
        reschedulePollingOnMiss: Boolean = false,
        onNoValidCookie: (() -> Unit)? = null,
    ): Boolean {
        if (!isActiveForWork() || persistingCookie) return false
        if (!checkingCookiesState.compareAndSet(false, true)) {
            handleAlreadyCheckingOverlap(reschedulePollingOnMiss, onNoValidCookie)
            return false
        }
        val candidateUrls = buildCandidateCookieUrls(currentUrl)
        return host.submitIoTask(
            taskName = "checkAuthCookies",
            onRejected = { handleCookieCheckRejected(reschedulePollingOnMiss, onNoValidCookie) },
        ) {
            runCookieCheckOnIo(candidateUrls, reschedulePollingOnMiss, onNoValidCookie)
        }
    }

    private fun handleAlreadyCheckingOverlap(
        reschedulePollingOnMiss: Boolean,
        onNoValidCookie: (() -> Unit)?,
    ) {
        if (!isActiveForWork() || persistingCookie) return
        onNoValidCookie?.invoke()
        if (reschedulePollingOnMiss && pollingActiveState.get()) {
            scheduleNextPoll(pollIntervalMs)
        }
    }

    private fun buildCandidateCookieUrls(currentUrl: String): List<String> = buildList {
        add(policy.loginCookieDomain)
        addAll(policy.additionalCookieDomains)
        if (SourceWebLoginPolicy.isAllowedCookieCaptureUrl(currentUrl, policy)) add(currentUrl)
    }.distinct()

    private fun handleCookieCheckRejected(
        reschedulePollingOnMiss: Boolean,
        onNoValidCookie: (() -> Unit)?,
    ) {
        checkingCookiesState.set(false)
        if (isDestroyed) return
        if (!host.isHostAlive()) {
            dispatchFinishIfNotDestroyed()
            return
        }
        val canReschedule = reschedulePollingOnMiss && pollingActiveState.get() && !host.isExecutorShutdown()
        if (onNoValidCookie != null || canReschedule) {
            dispatchNoValidCookieOnMain(
                reschedulePollingOnMiss = reschedulePollingOnMiss,
                requireExecutorOpen = true,
                onNoValidCookie = onNoValidCookie,
            )
        }
    }

    private fun runCookieCheckOnIo(
        candidateUrls: List<String>,
        reschedulePollingOnMiss: Boolean,
        onNoValidCookie: (() -> Unit)?,
    ) {
        val capturedCookie = try {
            readFirstValidCookie(candidateUrls)
        } finally {
            checkingCookiesState.set(false)
        }

        if (capturedCookie != null) {
            deliverCapturedCookieToMain(capturedCookie)
            return
        }
        if (isDestroyed) return
        if (!host.isHostAlive()) {
            dispatchFinishIfNotDestroyed()
            return
        }
        if (onNoValidCookie != null || (reschedulePollingOnMiss && pollingActiveState.get())) {
            dispatchNoValidCookieOnMain(
                reschedulePollingOnMiss = reschedulePollingOnMiss,
                requireExecutorOpen = false,
                onNoValidCookie = onNoValidCookie,
            )
        }
    }

    private fun readFirstValidCookie(candidateUrls: List<String>): String? {
        for (candidate in candidateUrls) {
            if (!isActiveForWork() || persistingCookie) {
                return null
            }
            val rawCookie = runCatching { host.readCookie(candidate) }
                .onFailure { err ->
                    host.logWarning(
                        "[SourceWebViewLoginDialog] checkAuthCookies readCookie failed " +
                            "for source=${policy.sourceId}: ${err.javaClass.simpleName}",
                        err,
                    )
                }
                .getOrNull()
            if (
                SourceWebLoginPolicy.isCapturedAuthCookieValid(rawCookie, policy.requiredCookieName) &&
                !rawCookie.isNullOrBlank()
            ) {
                return rawCookie
            }
        }
        return null
    }

    private fun deliverCapturedCookieToMain(validCookie: String) {
        if (!isActiveForWork() || persistingCookie) return
        host.dispatchToMain {
            if (isDestroyed) return@dispatchToMain
            if (!host.isHostAlive()) {
                host.onFinish(authenticated = false, cancelled = true)
                return@dispatchToMain
            }
            if (!persistingCookie) {
                persistCapturedCookie(validCookie)
            }
        }
    }

    private fun dispatchNoValidCookieOnMain(
        reschedulePollingOnMiss: Boolean,
        requireExecutorOpen: Boolean,
        onNoValidCookie: (() -> Unit)?,
    ) {
        host.dispatchToMain {
            if (isDestroyed) return@dispatchToMain
            if (!host.isHostAlive()) {
                host.onFinish(authenticated = false, cancelled = true)
                return@dispatchToMain
            }
            if (!persistingCookie) {
                onNoValidCookie?.invoke()
                val executorOk = !requireExecutorOpen || !host.isExecutorShutdown()
                if (canReschedulePolling(reschedulePollingOnMiss, executorOk)) {
                    scheduleNextPoll(pollIntervalMs)
                }
            }
        }
    }

    private fun canReschedulePolling(
        reschedulePollingOnMiss: Boolean,
        executorOk: Boolean,
    ): Boolean {
        if (!reschedulePollingOnMiss || !executorOk) return false
        return pollingActiveState.get() && isActiveForWork() && !persistingCookie
    }

    fun persistCapturedCookie(
        rawCookie: String,
        flushCookies: () -> Unit = { host.flushCookies() },
    ) {
        if (!isActiveForWork()) return
        if (!persistGuard.tryBeginPersist()) return
        stopPolling()
        val handleFailure: (Throwable?) -> Unit = { err ->
            if (err != null) {
                host.logWarning(
                    "[SourceWebViewLoginDialog] Failed to persist cookie for source=${policy.sourceId}: ${err.javaClass.simpleName}",
                    err,
                )
            }
            val message = host.localized(
                "保存 ${policy.displayName} 登录凭证失败，请点「刷新检查」重试或关闭后重试。",
                "Failed to save ${policy.displayName} credentials securely. Tap Check to retry or close and try again.",
            )
            persistGuard.abortPersist()
            host.dispatchToMain {
                persistGuard.abortPersist()
                if (isActiveForWork()) {
                    host.onShowInlineErrorBanner(message)
                }
            }
        }
        host.submitIoTask(
            taskName = "persistCapturedCookie",
            onRejected = {
                persistGuard.abortPersist()
                if (isActiveForWork()) {
                    handleFailure(null)
                }
            },
        ) {
            runPersistOnIo(rawCookie, flushCookies, handleFailure)
        }
    }

    private fun runPersistOnIo(
        rawCookie: String,
        flushCookies: () -> Unit,
        handleFailure: (Throwable?) -> Unit,
    ) {
        runCatching {
            runCatching { flushCookies() }
                .onFailure { err ->
                    host.logWarning(
                        "[SourceWebViewLoginDialog] persistCapturedCookie flush failed " +
                            "for source=${policy.sourceId}: ${err.javaClass.simpleName}",
                        err,
                    )
                }
            val writeOutcome = persistGuard.executeProtectedWrite(
                isHostAlive = host::isHostAlive,
                writeAction = { host.commitCredential(policy.sourceId, rawCookie) },
                rollbackAction = { rollbackCredentialLogged() },
            )
            if (writeOutcome != SourceWebLoginPersistGuard.WriteOutcome.WRITTEN_PENDING_SETTLE) {
                if (!isDestroyed && !host.isHostAlive()) {
                    dispatchFinishIfNotDestroyed()
                }
                return@runCatching
            }
            host.dispatchToMain {
                if (isActiveForWork()) {
                    host.onFinish(authenticated = true, cancelled = false)
                } else if (!isDestroyed) {
                    host.onFinish(authenticated = false, cancelled = true)
                }
            }
        }.onFailure { err ->
            handleFailure(err)
        }
    }

    fun rollbackPersistedCookieAsync() {
        val rollback = Runnable { rollbackCredentialLogged() }
        if (!host.isExecutorShutdown()) {
            try {
                host.executeIoRaw(rollback)
                return
            } catch (err: RejectedExecutionException) {
                host.logWarning(
                    "[SourceWebViewLoginDialog] rollbackPersistedCookie executor rejected " +
                        "for source=${policy.sourceId}, running inline: ${err.javaClass.simpleName}",
                    err,
                )
            }
        }
        rollback.run()
    }

    private fun rollbackCredentialLogged() {
        runCatching { host.rollbackCredential(policy.sourceId) }
            .onFailure { err ->
                host.logWarning(
                    "[SourceWebViewLoginDialog] rollbackPersistedCookie clear failed " +
                        "for source=${policy.sourceId}: ${err.javaClass.simpleName}",
                    err,
                )
            }
    }

    private fun dispatchFinishIfNotDestroyed() {
        host.dispatchToMain {
            if (!isDestroyed) {
                host.onFinish(authenticated = false, cancelled = true)
            }
        }
    }
}
