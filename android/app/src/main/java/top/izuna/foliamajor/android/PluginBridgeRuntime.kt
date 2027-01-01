package top.izuna.foliamajor.android

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.getcapacitor.Bridge
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadFactory
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

// 共享插件桥接运行时：统一管理线程池、主线程调度、生命周期状态、WebView 事件派发以及结构化日志与双错误返回契约。
internal class PluginBridgeRuntime(
    private val bridgeProvider: () -> Bridge? = { null },
    private val contextProvider: () -> Context? = { bridgeProvider()?.context },
    private val activityProvider: () -> Activity? = { bridgeProvider()?.activity },
    private val startActivityForResultInvoker: (PluginCall, Intent, String) -> Unit = { _, _, _ ->
        throw IllegalStateException("startActivityForResult is unavailable")
    },
    private val notifyListenersInvoker: (String, JSObject, Boolean) -> Unit = { _, _, _ -> },
    private val warnLogger: (tag: String, message: String) -> Unit = { tag, message -> Log.w(tag, message) },
    private val errorLogger: (tag: String, message: String) -> Unit = { tag, message -> Log.e(tag, message) },
) {
    companion object {
        const val TAG = "FoliaAndroidPlugin"
        const val LOG_PREFIX = "[FoliaAndroidPlugin]"

        internal fun createBoundedExecutor(
            namePrefix: String,
            corePoolSize: Int,
            maxPoolSize: Int,
            queueCapacity: Int = 64,
        ): ThreadPoolExecutor {
            // 将核心线程数对齐至 maxPoolSize 并启用 allowCoreThreadTimeOut(true)：
            // 并发数未达上限时立即按需创建工作线程而非滞留有界队列，空闲 30s 后自动回收全部线程。
            val effectiveMaxPoolSize = maxOf(1, corePoolSize, maxPoolSize)
            val effectiveQueueCapacity = maxOf(1, queueCapacity)
            val threadSeq = AtomicInteger(0)
            return ThreadPoolExecutor(
                effectiveMaxPoolSize,
                effectiveMaxPoolSize,
                30L,
                TimeUnit.SECONDS,
                LinkedBlockingQueue(effectiveQueueCapacity),
                ThreadFactory { runnable ->
                    Thread(runnable, "$namePrefix-${threadSeq.incrementAndGet()}").apply {
                        isDaemon = true
                    }
                },
            ).apply {
                allowCoreThreadTimeOut(true)
            }
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val pendingMainThreadDestroyCallbacks = ConcurrentHashMap<Runnable, () -> Unit>()
    val isDestroyed = AtomicBoolean(false)
    val httpScopeTag = Any()

    val aiExecutor: ThreadPoolExecutor = createBoundedExecutor(
        namePrefix = "folia-plugin-net",
        corePoolSize = 4,
        maxPoolSize = 4,
        queueCapacity = 64,
    )
    val sourceNetworkExecutor: ThreadPoolExecutor = createBoundedExecutor(
        namePrefix = "folia-plugin-source-net",
        corePoolSize = 4,
        maxPoolSize = 4,
        queueCapacity = 64,
    )
    val neteaseApiExecutor: ThreadPoolExecutor = createBoundedExecutor(
        namePrefix = "folia-plugin-netease-api",
        corePoolSize = 6,
        maxPoolSize = 6,
        queueCapacity = 64,
    )
    val pluginIoExecutor: ThreadPoolExecutor = createBoundedExecutor(
        namePrefix = "folia-plugin-io",
        corePoolSize = 4,
        maxPoolSize = 4,
        queueCapacity = 64,
    )
    val heavyIoExecutor: ThreadPoolExecutor = createBoundedExecutor(
        namePrefix = "folia-plugin-heavy-io",
        corePoolSize = 2,
        maxPoolSize = 2,
        queueCapacity = 32,
    )
    val stagedExportExecutor: ThreadPoolExecutor = createBoundedExecutor(
        namePrefix = "folia-plugin-export",
        corePoolSize = 2,
        maxPoolSize = 2,
        queueCapacity = 8,
    )
    val safScanExecutor: ThreadPoolExecutor = createBoundedExecutor(
        namePrefix = "folia-plugin-saf-scan",
        corePoolSize = 2,
        maxPoolSize = 2,
        queueCapacity = 16,
    )

    var sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER
    var mainThreadPosterOverride: ((Runnable) -> Unit)? = null
    var mainThreadDelayedPosterOverride: ((Runnable, Long) -> Unit)? = null
    var mainThreadRemoveCallbackOverride: ((Runnable) -> Unit)? = null
    var mainThreadClearOverride: (() -> Unit)? = null
    var isOnMainThreadOverride: (() -> Boolean)? = null
    var isChangingConfigurationsOverride: (() -> Boolean)? = null
    var cacheDirOverride: (() -> File?)? = null
    var filesDirOverride: (() -> File?)? = null
    var clockMsOverride: (() -> Long)? = null
    var packageManagerOverride: PackageManager? = null
    var packageNameOverride: String? = null
    var packageInfoOverride: ((String) -> PackageInfo)? = null
    var startActivityOverride: ((Intent) -> Unit)? = null
    var startActivityForResultOverride: ((PluginCall, Intent, String) -> Unit)? = null

    /**
     * 格式化结构化日志行，仅包含操作名、脱敏描述与异常类名，严禁输出明文凭据、Token、Cookie、完整剪贴板文本或敏感 URL 查询参数。
     */
    private fun formatLogMessage(operation: String, message: String, err: Throwable?): String {
        val suffix = err?.let { " (${it.javaClass.simpleName})" }.orEmpty()
        return "$LOG_PREFIX [$operation] $message$suffix"
    }

    /** 记录预期内的可恢复降级、清理忽略或生命周期竞态告警。 */
    fun logWarn(operation: String, message: String, err: Throwable? = null) {
        warnLogger(TAG, formatLogMessage(operation, message, err))
    }

    /** 记录非预期的原生执行故障。 */
    fun logError(operation: String, message: String, err: Throwable? = null) {
        errorLogger(TAG, formatLogMessage(operation, message, err))
    }

    fun markLoaded() {
        isDestroyed.set(false)
    }

    fun markDestroyed() {
        isDestroyed.set(true)
    }

    fun shutdownExecutors() {
        aiExecutor.shutdownNow()
        sourceNetworkExecutor.shutdownNow()
        neteaseApiExecutor.shutdownNow()
        pluginIoExecutor.shutdownNow()
        heavyIoExecutor.shutdownNow()
        stagedExportExecutor.shutdownNow()
        safScanExecutor.shutdownNow()
    }

    fun resolveBridge(): Bridge? = bridgeProvider()

    fun resolveBridgeContext(): Context? = try {
        bridgeProvider()?.context
    } catch (err: Exception) {
        logWarn("resolveBridgeContext", "Failed to access bridge context", err)
        null
    }

    fun resolveContext(): Context? = try {
        contextProvider()
    } catch (err: Exception) {
        logWarn("resolveContext", "Failed to access Android context", err)
        null
    }

    fun requireContext(): Context =
        resolveContext() ?: throw IllegalStateException("Android context is unavailable")

    fun resolveActivity(): Activity? = try {
        activityProvider()
    } catch (err: Exception) {
        logWarn("resolveActivity", "Failed to access host Activity", err)
        null
    }

    /** 在当前调用线程（应为主线程）原子检查并返回仍存活的宿主 Activity；若为空或正在销毁则返回 null。 */
    fun resolveLiveActivity(): Activity? =
        resolveActivity()?.takeIf { !it.isFinishing && !it.isDestroyed }

    /**
     * 解析适合发起外部跳转的上下文：优先返回仍存活的宿主 Activity；若宿主 Activity 不可用或正在销毁，
     * 降级至非 Activity 的 applicationContext，避免将失效 Activity 令牌传入外部启动器。
     */
    fun resolveLaunchContext(): Context {
        val liveActivity = resolveLiveActivity()
        if (liveActivity != null) return liveActivity
        val ctx = requireContext()
        return ctx.applicationContext ?: ctx
    }

    fun isActivityChangingConfigurations(): Boolean {
        isChangingConfigurationsOverride?.let { return it.invoke() }
        return try {
            bridgeProvider()?.activity?.isChangingConfigurations == true
        } catch (err: Exception) {
            logWarn("isActivityChangingConfigurations", "Failed to inspect Activity configuration state", err)
            false
        }
    }

    fun resolveCacheDir(): File? {
        cacheDirOverride?.let { return it.invoke() }
        return try {
            bridgeProvider()?.context?.cacheDir ?: contextProvider()?.cacheDir
        } catch (err: Exception) {
            logWarn("resolveCacheDir", "Failed to resolve Android cacheDir", err)
            null
        }
    }

    fun resolveFilesDir(): File? {
        filesDirOverride?.let { return it.invoke() }
        return try {
            bridgeProvider()?.context?.filesDir ?: contextProvider()?.filesDir
        } catch (err: Exception) {
            logWarn("resolveFilesDir", "Failed to resolve Android filesDir", err)
            null
        }
    }

    fun resolvePackageManager(): PackageManager =
        packageManagerOverride ?: requireContext().packageManager

    fun resolvePackageName(): String =
        packageNameOverride ?: requireContext().packageName

    fun currentTimeMs(): Long = clockMsOverride?.invoke() ?: System.currentTimeMillis()

    fun launchActivity(intent: Intent) {
        val override = startActivityOverride
        if (override != null) {
            override.invoke(intent)
        } else {
            requireContext().startActivity(intent)
        }
    }

    fun launchActivityForResult(call: PluginCall, intent: Intent, callbackName: String) {
        val override = startActivityForResultOverride
        if (override != null) {
            override.invoke(call, intent, callbackName)
        } else {
            startActivityForResultInvoker(call, intent, callbackName)
        }
    }

    fun notifyListeners(eventName: String, payload: JSObject, retainUntilConsumed: Boolean) {
        notifyListenersInvoker(eventName, payload, retainUntilConsumed)
    }

    fun isOnMainThread(): Boolean =
        isOnMainThreadOverride?.invoke() ?: run {
            val mainLooper = Looper.getMainLooper()
            mainLooper != null && Looper.myLooper() == mainLooper
        }

    fun postToMainHandler(runnable: Runnable) {
        val override = mainThreadPosterOverride
        if (override != null) {
            override.invoke(runnable)
        } else {
            mainHandler.post(runnable)
        }
    }

    fun postDelayedToMainHandler(runnable: Runnable, delayMs: Long) {
        val override = mainThreadDelayedPosterOverride
        if (override != null) {
            override.invoke(runnable, delayMs)
        } else {
            mainHandler.postDelayed(runnable, delayMs)
        }
    }

    fun removeMainHandlerCallback(runnable: Runnable) {
        val override = mainThreadRemoveCallbackOverride
        if (override != null) {
            override.invoke(runnable)
        } else {
            mainHandler.removeCallbacks(runnable)
        }
    }

    fun clearMainHandlerCallbacks() {
        val override = mainThreadClearOverride
        if (override != null) {
            override.invoke()
        } else {
            mainHandler.removeCallbacksAndMessages(null)
        }
        val callbacks = ArrayList<() -> Unit>()
        val iterator = pendingMainThreadDestroyCallbacks.entries.iterator()
        while (iterator.hasNext()) {
            val entry = iterator.next()
            if (pendingMainThreadDestroyCallbacks.remove(entry.key, entry.value)) {
                callbacks.add(entry.value)
            }
        }
        for (callback in callbacks) {
            try {
                callback()
            } catch (err: Exception) {
                logWarn("clearMainHandlerCallbacks", "Destroy fallback callback failed", err)
            }
        }
    }

    fun runOnMainThread(block: () -> Unit) {
        if (isDestroyed.get()) return
        val guarded = Runnable {
            if (isDestroyed.get()) return@Runnable
            block()
        }
        if (isOnMainThread()) {
            guarded.run()
        } else {
            postToMainHandler(guarded)
        }
    }

    /**
     * 将任务切换至主线程执行，并在插件已销毁或任务执行前进入销毁态（含清理主线程队列）时
     * 确定性触发一次 [onDestroyed] 以结算挂起的 [PluginCall]。
     */
    fun runOnMainThread(
        onDestroyed: () -> Unit,
        block: () -> Unit,
    ) {
        val settled = AtomicBoolean(false)
        val invokeDestroyed = {
            if (settled.compareAndSet(false, true)) {
                onDestroyed()
            }
        }
        if (isDestroyed.get()) {
            invokeDestroyed()
            return
        }
        lateinit var guarded: Runnable
        guarded = Runnable {
            pendingMainThreadDestroyCallbacks.remove(guarded)
            if (isDestroyed.get()) {
                invokeDestroyed()
                return@Runnable
            }
            if (settled.compareAndSet(false, true)) {
                block()
            }
        }
        if (isOnMainThread()) {
            guarded.run()
        } else {
            pendingMainThreadDestroyCallbacks[guarded] = invokeDestroyed
            if (isDestroyed.get()) {
                pendingMainThreadDestroyCallbacks.remove(guarded)
                invokeDestroyed()
                return
            }
            try {
                postToMainHandler(guarded)
            } catch (err: Exception) {
                pendingMainThreadDestroyCallbacks.remove(guarded)
                logError("runOnMainThread", "Failed to post runnable to main thread", err)
                invokeDestroyed()
            }
        }
    }

    /**
     * 在主线程安全执行普通 Activity 启动，统一处理销毁态兜底结算与启动异常回调。
     */
    fun launchActivityOnMainThread(
        onDestroyed: () -> Unit,
        onError: (Exception) -> Unit,
        onLaunched: () -> Unit = {},
        intentBuilder: () -> Intent,
    ) {
        runOnMainThread(onDestroyed = onDestroyed) {
            try {
                launchActivity(intentBuilder())
                onLaunched()
            } catch (err: Exception) {
                onError(err)
            }
        }
    }

    /**
     * 在主线程安全执行带结果回调的 Activity 启动（如 SAF 目录/文件选择器），统一处理销毁态兜底结算与异常回调。
     */
    fun launchActivityForResultOnMainThread(
        call: PluginCall,
        intent: Intent,
        callbackName: String,
        onDestroyed: () -> Unit,
        onError: (Exception) -> Unit,
    ) {
        runOnMainThread(onDestroyed = onDestroyed) {
            try {
                launchActivityForResult(call, intent, callbackName)
            } catch (err: Exception) {
                onError(err)
            }
        }
    }

    /**
     * 统一双通道事件派发：在主线程依次向 WebView `window.dispatchEvent` 与 Capacitor `notifyListeners` 投递事件。
     * WebView 通道失败时记告警并降级至 Capacitor 监听通道，避免静默吞错。
     */
    fun dispatchWebViewEvent(
        operation: String,
        eventName: String,
        payload: JSObject,
        script: String,
        retainUntilConsumed: Boolean = false,
    ) {
        if (isDestroyed.get()) return
        val deliver = Runnable {
            if (isDestroyed.get()) return@Runnable
            try {
                bridgeProvider()?.webView?.evaluateJavascript(script, null)
            } catch (err: Exception) {
                logWarn(operation, "WebView evaluateJavascript failed for event=$eventName; falling back to Capacitor listeners", err)
            }
            try {
                notifyListenersInvoker(eventName, payload, retainUntilConsumed)
            } catch (err: Exception) {
                logWarn(operation, "notifyListeners failed for event=$eventName", err)
            }
        }
        if (isOnMainThread()) {
            deliver.run()
        } else {
            postToMainHandler(deliver)
        }
    }

    // -------------------------------------------------------------------------
    // 跨端错误返回契约说明（前端消费方强依赖以下两类契约，请勿混用）：
    //
    // 契约 A（resolveFailedPayload / buildFailedPayload）：
    //   仅用于文件导出链路（exportFile、beginStagedExport、commitStagedExport、
    //   handleExportFileResult、shareStagedExportFile）与 SAF 目录选择
    //   （pickLocalDirectory、handlePickLocalDirectoryResult）。
    //   这些方法在业务失败时通过 `resolve({ status: "failed", reason, message, ... })`
    //   返回结构化结果，供 `src/utils/system/fileExport.ts` 与
    //   `src/services/androidLocalMusicBridge.ts` 按 `status`/`reason` 分支处理。
    //
    // 契约 B（safeResolve / safeReject）：
    //   用于其余所有标准 `@PluginMethod`，失败时通过 `call.reject(message, err?)`
    //   拒绝 Promise。
    // -------------------------------------------------------------------------

    /** 构建契约 A 所需的 `{ status: "failed", reason, message }` 载荷。 */
    fun buildFailedPayload(
        reason: String,
        message: String,
        extras: (JSObject.() -> Unit)? = null,
    ): JSObject = JSObject().apply {
        put("status", "failed")
        put("reason", reason)
        put("message", message)
        extras?.invoke(this)
    }

    /**
     * 契约 A 辅助：记录结构化日志并通过 `resolve` 返回 `{ status: "failed", reason, message }` 载荷。
     * 仅适用于导出与 `pickLocalDirectory` 链路。
     */
    fun resolveFailedPayload(
        call: PluginCall,
        operation: String,
        reason: String,
        message: String,
        err: Throwable? = null,
        isWarning: Boolean = false,
        respectDestroyed: Boolean = true,
        extras: (JSObject.() -> Unit)? = null,
    ) {
        if (err != null) {
            if (isWarning) {
                logWarn(operation, "Resolving failed payload reason=$reason", err)
            } else {
                logError(operation, "Resolving failed payload reason=$reason", err)
            }
        }
        val payload = buildFailedPayload(reason, message, extras)
        if (respectDestroyed) {
            safeResolve(call, payload, operation)
        } else {
            try {
                call.resolve(payload)
            } catch (resolveErr: Exception) {
                logWarn(operation, "call.resolve failed for failed payload reason=$reason", resolveErr)
            }
        }
    }

    /** 契约 B 成功返回辅助：在插件未销毁时安全 resolve，桥接销毁异常记录告警。 */
    fun safeResolve(
        call: PluginCall,
        payload: JSObject? = null,
        operation: String = "safeResolve",
    ) {
        if (isDestroyed.get()) return
        try {
            if (payload != null) {
                call.resolve(payload)
            } else {
                call.resolve()
            }
        } catch (err: Exception) {
            logWarn(operation, "call.resolve failed during bridge teardown", err)
        }
    }

    /** 契约 B 错误返回辅助：在插件未销毁时安全 reject 并记录结构化日志。 */
    fun safeReject(
        call: PluginCall,
        message: String,
        err: Exception? = null,
        operation: String = "safeReject",
        includeExceptionInReject: Boolean = true,
    ) {
        if (err != null) {
            logError(operation, message, err)
        } else {
            logWarn(operation, message)
        }
        if (isDestroyed.get()) return
        try {
            if (err != null && includeExceptionInReject) {
                call.reject(message, err)
            } else {
                call.reject(message)
            }
        } catch (rejectErr: Exception) {
            logWarn(operation, "call.reject failed during bridge teardown", rejectErr)
        }
    }

    /** 即使插件已标记销毁也尽力 reject 挂起调用（用于销毁清理与拒绝后置提交），异常时记告警。 */
    fun rejectCallSafelyIgnoringDestroyed(
        call: PluginCall,
        message: String,
        operation: String,
    ) {
        try {
            call.reject(message)
        } catch (err: Exception) {
            logWarn(operation, "call.reject failed during teardown", err)
        }
    }

    fun submitNetworkTask(
        call: PluginCall? = null,
        rejectedMessage: String = "Plugin is destroyed",
        task: () -> Unit,
    ): Boolean = submitToExecutor(aiExecutor, "submitNetworkTask", call, rejectedMessage, task = task)

    fun submitSourceNetworkTask(
        call: PluginCall? = null,
        rejectedMessage: String = "Plugin is destroyed",
        task: () -> Unit,
    ): Boolean = submitToExecutor(sourceNetworkExecutor, "submitSourceNetworkTask", call, rejectedMessage, task = task)

    fun submitNeteaseApiTask(
        call: PluginCall? = null,
        rejectedMessage: String = "NetEase API request cancelled",
        busyMessage: String = "NetEase API executor is saturated",
        task: () -> Unit,
    ): Boolean = submitToExecutor(
        executor = neteaseApiExecutor,
        operation = "submitNeteaseApiTask",
        call = call,
        rejectedMessage = rejectedMessage,
        busyMessage = busyMessage,
        task = task,
    )

    fun submitIoTask(
        call: PluginCall? = null,
        rejectedMessage: String = "Plugin is destroyed",
        task: () -> Unit,
    ): Boolean = submitToExecutor(pluginIoExecutor, "submitIoTask", call, rejectedMessage, task = task)

    fun submitHeavyIoTask(
        call: PluginCall? = null,
        rejectedMessage: String = "Plugin is destroyed",
        task: () -> Unit,
    ): Boolean = submitToExecutor(heavyIoExecutor, "submitHeavyIoTask", call, rejectedMessage, task = task)

    fun submitSafScanTask(
        call: PluginCall? = null,
        rejectedMessage: String = "Plugin is destroyed",
        task: () -> Unit,
    ): Boolean = submitToExecutor(safScanExecutor, "submitSafScanTask", call, rejectedMessage, task = task)

    private fun submitToExecutor(
        executor: ExecutorService,
        operation: String,
        call: PluginCall?,
        rejectedMessage: String,
        busyMessage: String = rejectedMessage,
        task: () -> Unit,
    ): Boolean {
        if (isDestroyed.get()) {
            if (call != null) {
                logWarn(operation, "Rejected task because plugin is destroyed")
                rejectCallSafelyIgnoringDestroyed(call, rejectedMessage, operation)
            }
            return false
        }
        return try {
            executor.execute {
                if (isDestroyed.get()) {
                    if (call != null) {
                        logWarn(operation, "Rejected queued task because plugin is destroyed")
                        rejectCallSafelyIgnoringDestroyed(call, rejectedMessage, operation)
                    }
                    return@execute
                }
                try {
                    task()
                } catch (err: Exception) {
                    logError(operation, "Uncaught exception in executor task", err)
                    if (call != null) {
                        rejectCallSafelyIgnoringDestroyed(call, rejectedMessage, operation)
                    }
                }
            }
            true
        } catch (err: RejectedExecutionException) {
            logWarn(operation, "Executor rejected task", err)
            if (call != null) {
                val rejectionReason = if (isDestroyed.get() || executor.isShutdown) rejectedMessage else busyMessage
                rejectCallSafelyIgnoringDestroyed(call, rejectionReason, operation)
            }
            false
        }
    }

    fun submitBackgroundTask(
        onRejected: (() -> Unit)? = null,
        task: () -> Unit,
    ): Boolean = submitGuardedBackgroundTask(
        executor = heavyIoExecutor,
        operation = "submitBackgroundTask",
        onRejected = onRejected,
        task = task,
    )

    fun submitStagedExportTask(
        onRejected: (() -> Unit)? = null,
        task: () -> Unit,
    ): Boolean = submitGuardedBackgroundTask(
        executor = stagedExportExecutor,
        operation = "submitStagedExportTask",
        onRejected = onRejected,
        task = task,
    )

    private fun submitGuardedBackgroundTask(
        executor: ExecutorService,
        operation: String,
        onRejected: (() -> Unit)?,
        task: () -> Unit,
    ): Boolean {
        if (isDestroyed.get() || executor.isShutdown) {
            onRejected?.invoke()
            return false
        }
        return try {
            executor.execute {
                if (isDestroyed.get()) {
                    onRejected?.invoke()
                    return@execute
                }
                try {
                    task()
                } catch (err: Exception) {
                    logError(operation, "Uncaught exception in background task", err)
                }
            }
            true
        } catch (err: RejectedExecutionException) {
            logWarn(operation, "Executor rejected task", err)
            onRejected?.invoke()
            false
        }
    }
}
