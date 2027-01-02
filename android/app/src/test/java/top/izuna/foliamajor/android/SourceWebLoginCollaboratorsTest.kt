package top.izuna.foliamajor.android

// 针对音源登录拆分协作者与脱敏告警日志路径的纯 JVM 单元测试。
import android.app.Activity
import android.content.res.Configuration
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.ai.InMemoryAesGcmCipher
import top.izuna.foliamajor.android.ai.KeyValueStorage
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import top.izuna.foliamajor.android.source.RenderProcessGoneTarget
import top.izuna.foliamajor.android.source.SourceExternalAppRegistry
import top.izuna.foliamajor.android.source.SourceProxyPolicy
import top.izuna.foliamajor.android.source.SourceProxyRegistry
import top.izuna.foliamajor.android.source.SourceWebLoginClipboardHelper
import top.izuna.foliamajor.android.source.SourceWebLoginCookieCoordinator
import top.izuna.foliamajor.android.source.SourceWebLoginCookieHost
import top.izuna.foliamajor.android.source.SourceWebLoginWebViewCallbacks
import top.izuna.foliamajor.android.source.SourceWebLoginWebViewFactory
import top.izuna.foliamajor.android.source.SourceWebViewLoginDialog
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import javax.crypto.KeyGenerator

class SourceWebLoginCollaboratorsTest {

    private val registry = SourceProxyRegistry()
    private val bandcampPolicy: SourceProxyPolicy = requireNotNull(registry.get("bandcamp"))
    private val soundCloudPolicy: SourceProxyPolicy = requireNotNull(registry.get("soundcloud"))

    private class InMemoryKeyValueStorage : KeyValueStorage {
        private val map = LinkedHashMap<String, String>()
        override fun getString(key: String): String? = map[key]
        override fun putString(key: String, value: String) {
            map[key] = value
        }
        override fun remove(key: String) {
            map.remove(key)
        }
    }

    private class DirectExecutor : AbstractExecutorService() {
        var rejectSubmissions: Boolean = false
        private var shutdownFlag: Boolean = false

        override fun shutdown() {
            shutdownFlag = true
        }

        override fun shutdownNow(): MutableList<Runnable> {
            shutdownFlag = true
            return mutableListOf()
        }

        override fun isShutdown(): Boolean = shutdownFlag
        override fun isTerminated(): Boolean = shutdownFlag
        override fun awaitTermination(timeout: Long, unit: TimeUnit): Boolean = true

        override fun execute(command: Runnable) {
            if (shutdownFlag || rejectSubmissions) {
                throw RejectedExecutionException("executor saturated")
            }
            command.run()
        }
    }

    private class StubActivity(
        var finishingFlag: Boolean = false,
        var destroyedFlag: Boolean = false,
    ) : Activity() {
        override fun isFinishing(): Boolean = finishingFlag
        override fun isDestroyed(): Boolean = destroyedFlag
    }

    private fun createSecretStore(): AndroidSourceSecretStore {
        val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        return AndroidSourceSecretStore(
            storage = InMemoryKeyValueStorage(),
            cipher = InMemoryAesGcmCipher(key),
        )
    }

    private class RecordingWebViewCallbacks(
        var active: Boolean = true,
        var zh: Boolean = false,
        var renderTarget: RenderProcessGoneTarget = RenderProcessGoneTarget.MAIN,
    ) : SourceWebLoginWebViewCallbacks {
        val checkedUrls = mutableListOf<String>()
        val fallbackUrls = mutableListOf<String>()
        val guidanceUrls = mutableListOf<String>()
        val inlineErrors = mutableListOf<String>()
        val scheduledGoogleUrls = mutableListOf<String>()
        val scheduledUpsellUrls = mutableListOf<String>()
        var syncBackCount = 0
        var googleBlockedBannerCount = 0
        var googleProbeCount = 0
        var soundCloudFitScriptCount = 0
        var lastRenderProcessEvent: Quad? = null

        data class Quad(
            val target: RenderProcessGoneTarget,
            val currentUrl: String?,
            val didCrash: Boolean?,
            val priorityAtExit: Int?,
        )

        override fun isActiveForWork(): Boolean = active
        override fun isZh(): Boolean = zh
        override fun onProgressChanged(newProgress: Int) = Unit
        override fun onOpenOAuthPopupWindow(resultMsg: android.os.Message?): Boolean = false
        override fun onCloseOAuthPopupWindow(window: WebView?, isPopup: Boolean) = Unit
        override fun onSyncBackInterceptionState() {
            syncBackCount += 1
        }
        override fun onCheckCookies(targetUrl: String) {
            checkedUrls.add(targetUrl)
        }
        override fun onUpdateContextualGuidance(url: String) {
            guidanceUrls.add(url)
        }
        override fun onShowInlineErrorBanner(message: String) {
            inlineErrors.add(message)
        }
        override fun onShowGoogleBlockedBanner() {
            googleBlockedBannerCount += 1
        }
        override fun onProbeGoogleWebViewBlock(view: WebView) {
            googleProbeCount += 1
        }
        override fun onScheduleGoogleWebViewBlockCheck(view: WebView, url: String) {
            scheduledGoogleUrls.add(url)
        }
        override fun onScheduleSoundCloudUpsellWatchdog(view: WebView, url: String) {
            scheduledUpsellUrls.add(url)
        }
        override fun onInjectSoundCloudSigninFitScript(view: WebView) {
            soundCloudFitScriptCount += 1
        }
        override fun onLoadFallbackUrl(view: WebView?, fallbackUrl: String) {
            fallbackUrls.add(fallbackUrl)
        }
        override fun onClassifyRenderProcessTarget(view: WebView?): RenderProcessGoneTarget = renderTarget
        override fun onExtractRenderProcessGoneDetails(detail: RenderProcessGoneDetail?): Pair<Boolean?, Int?> = true to 2
        override fun onRenderProcessGone(
            target: RenderProcessGoneTarget,
            currentUrl: String?,
            didCrash: Boolean?,
            priorityAtExit: Int?,
        ): Boolean {
            lastRenderProcessEvent = Quad(target, currentUrl, didCrash, priorityAtExit)
            return true
        }
    }

    private fun <T> allocateInstance(clazz: Class<T>): T {
        val unsafeClass = Class.forName("sun.misc.Unsafe")
        val unsafeField = unsafeClass.getDeclaredField("theUnsafe")
        unsafeField.isAccessible = true
        val unsafe = unsafeField.get(null)
        val allocateMethod = unsafeClass.getMethod("allocateInstance", Class::class.java)
        @Suppress("UNCHECKED_CAST")
        return allocateMethod.invoke(unsafe, clazz) as T
    }

    private fun allocateDummyWebView(): WebView = allocateInstance(WebView::class.java)

    @Test
    fun externalAppRegistryReturnsExpectedEntriesAndNormalizesLookup() {
        val all = SourceExternalAppRegistry.all()
        assertEquals(2, all.size)
        assertEquals("com.bandcamp.android", SourceExternalAppRegistry.get("  BANDCAMP ")?.packageName)
        assertEquals("com.soundcloud.android", SourceExternalAppRegistry.get("SoundCloud")?.packageName)
        assertNull(SourceExternalAppRegistry.get("unknown-source"))
    }

    @Test
    fun clipboardHelperDetectsDeduplicatesFiltersAndLogsSanitizedReadErrors() {
        var clipValue: String? = "Verify: https://bandcamp.com/login_verify?token=abc123"
        var shouldThrow = false
        val warnings = mutableListOf<Pair<String, Throwable?>>()
        val helper = SourceWebLoginClipboardHelper(
            sourceId = "bandcamp",
            clipboardTextProvider = {
                if (shouldThrow) {
                    throw SecurityException("clipboard_secret_token=top_secret_value")
                }
                clipValue
            },
            warningLogger = { msg, err -> warnings.add(msg to err) },
        )

        val first = helper.inspectForNewVerificationLink()
        assertEquals("https://bandcamp.com/login_verify?token=abc123", first)
        assertEquals(first, helper.lastDetectedUrl)
        assertEquals(first, helper.lastOfferedUrl)

        // Same URL is deduplicated on subsequent inspection.
        assertNull(helper.inspectForNewVerificationLink())

        // Different source URL is ignored for bandcamp helper.
        clipValue = "https://soundcloud.com/signin?token=xyz"
        assertNull(helper.inspectForNewVerificationLink())

        // Paste click with unrelated text returns null URL plus raw text for manual dialog prefill.
        clipValue = "hello world"
        val (detectedOnClick, rawOnClick) = helper.resolvePasteClickInput()
        assertNull(detectedOnClick)
        assertEquals("hello world", rawOnClick)

        // Clipboard exception is caught, logged with sanitized metadata, and never leaks secret text.
        shouldThrow = true
        assertNull(helper.readClipboardText())
        assertEquals(1, warnings.size)
        assertTrue(warnings[0].first.contains("source=bandcamp"))
        assertTrue(warnings[0].first.contains("SecurityException"))
        assertFalse(warnings[0].first.contains("top_secret_value"))
        assertTrue(warnings[0].second is SecurityException)
    }

    @Test
    fun webViewFactoryRoutesNavigationPageEventsErrorsAndLogsTeardownFailures() {
        val callbacks = RecordingWebViewCallbacks(zh = true)
        val warnings = mutableListOf<Pair<String, Throwable?>>()
        val factory = SourceWebLoginWebViewFactory(
            policy = soundCloudPolicy,
            callbacks = callbacks,
            warningLogger = { msg, err -> warnings.add(msg to err) },
        )
        val dummyWebView = allocateDummyWebView()

        // 1. Navigation handling: allow, fallback, block custom scheme.
        assertFalse(factory.handleNavigationUrl(dummyWebView, "https://soundcloud.com/signin"))
        assertEquals(listOf("https://soundcloud.com/signin"), callbacks.checkedUrls)

        val intentWithFallback = "intent://soundcloud.com/signin#Intent;" +
            "S.browser_fallback_url=https%3A%2F%2Fsoundcloud.com%2Fsignin;end"
        assertTrue(factory.handleNavigationUrl(dummyWebView, intentWithFallback))
        assertEquals(listOf("https://soundcloud.com/signin"), callbacks.fallbackUrls)
        assertTrue(factory.handleNavigationUrl(dummyWebView, "soundcloud://tracks/123"))

        // 2. Visited history & page finished dispatch.
        factory.handleVisitedHistory(dummyWebView, "https://accounts.google.com/v3/signin/rejected")
        assertEquals(1, callbacks.googleBlockedBannerCount)

        factory.handlePageFinished(dummyWebView, "https://soundcloud.com/signin", isPopup = false)
        assertTrue(callbacks.syncBackCount >= 2)
        assertEquals(listOf("https://soundcloud.com/signin"), callbacks.guidanceUrls)
        assertEquals(1, callbacks.soundCloudFitScriptCount)
        assertEquals(listOf("https://soundcloud.com/signin"), callbacks.scheduledUpsellUrls)

        // 3. Main frame errors and Google HTTP 403 error.
        factory.handleMainFrameError(isForMainFrame = false, failingUrl = "https://soundcloud.com/a.js", description = "ERR_FAILED")
        assertTrue(callbacks.inlineErrors.isEmpty())
        factory.handleMainFrameError(isForMainFrame = true, failingUrl = "https://soundcloud.com/signin", description = "ERR_TIMED_OUT")
        assertEquals(1, callbacks.inlineErrors.size)
        factory.handleMainFrameHttpError(isForMainFrame = true, statusCode = 403, failingUrl = "https://accounts.google.com/o/oauth2/v2/auth")
        assertEquals(2, callbacks.googleBlockedBannerCount)

        // 4. RenderProcessGone URL read failure logs warning and still forwards event.
        val handled = factory.handleRenderProcessGoneEvent(
            view = dummyWebView,
            detail = null,
            urlReader = { throw UnsupportedOperationException("url_secret=abc") },
        )
        assertTrue(handled)
        assertNotNull(callbacks.lastRenderProcessEvent)
        assertNull(callbacks.lastRenderProcessEvent?.currentUrl)
        assertTrue(warnings.any { it.first.contains("renderProcessGone") && it.first.contains("UnsupportedOperationException") })
        assertTrue(warnings.none { it.first.contains("url_secret=abc") })
    }

    @Test
    fun webViewFactoryLogsSanitizedWarningsOnRequestedWithHeaderAndTeardownFailures() {
        val callbacks = RecordingWebViewCallbacks()
        val warnings = mutableListOf<Pair<String, Throwable?>>()
        val factory = SourceWebLoginWebViewFactory(
            policy = soundCloudPolicy,
            callbacks = callbacks,
            warningLogger = { msg, err -> warnings.add(msg to err) },
        )
        val dummyWebView = allocateDummyWebView()
        var ranSuccessAction = false
        factory.runDisableRequestedWithHeader { ranSuccessAction = true }
        assertTrue(ranSuccessAction)

        factory.runDisableRequestedWithHeader {
            throw UnsupportedOperationException("webkit_unavailable")
        }
        factory.destroyWebView(dummyWebView, stage = "destroyPopupWebView") {
            throw SecurityException("already_destroyed")
        }
        assertTrue(warnings.any { it.first.contains("disableRequestedWithHeader") && it.first.contains("UnsupportedOperationException") })
        assertTrue(warnings.any { it.first.contains("destroyPopupWebView") && it.first.contains("SecurityException") })
    }

    @Test
    fun cookieCoordinatorLogsSanitizedWarningsOnReadFlushCommitAndRollbackFailures() {
        val warnings = mutableListOf<Pair<String, Throwable?>>()
        val inlineErrors = mutableListOf<String>()
        val scheduledPolls = mutableListOf<Runnable>()
        val finishEvents = mutableListOf<Pair<Boolean, Boolean>>()
        val executor = DirectExecutor()
        var shouldFailFirstDomain = true
        var shouldFailFlush = true
        var shouldFailCommit = true
        var shouldFailRollback = true
        var rollbackCalls = 0
        lateinit var coordinator: SourceWebLoginCookieCoordinator

        val host = object : SourceWebLoginCookieHost {
            override fun isHostAlive(): Boolean = true
            override fun isExecutorShutdown(): Boolean = executor.isShutdown
            override fun dispatchToMain(action: () -> Unit) = action()
            override fun postDelayedMain(runnable: Runnable, delayMs: Long) {
                scheduledPolls.add(runnable)
            }
            override fun removeMainCallbacks(runnable: Runnable) {
                scheduledPolls.remove(runnable)
            }
            override fun submitIoTask(taskName: String, onRejected: (() -> Unit)?, task: () -> Unit): Boolean {
                return try {
                    executor.execute(task)
                    true
                } catch (_: RejectedExecutionException) {
                    onRejected?.invoke()
                    false
                }
            }
            override fun executeIoRaw(task: Runnable) = executor.execute(task)
            override fun readCookie(url: String): String? {
                if (shouldFailFirstDomain && url == bandcampPolicy.loginCookieDomain) {
                    shouldFailFirstDomain = false
                    throw SecurityException("identity=secret_bc_cookie_1")
                }
                return "identity=valid_bc_cookie_value"
            }
            override fun flushCookies() {
                if (shouldFailFlush) {
                    throw UnsupportedOperationException("flush_secret_bc_cookie")
                }
            }
            override fun activeUrl(): String = "https://bandcamp.com/login"
            override fun commitCredential(sourceId: String, rawCookie: String) {
                require(!shouldFailCommit) { "commit_secret=$rawCookie" }
            }
            override fun rollbackCredential(sourceId: String) {
                rollbackCalls += 1
                require(!shouldFailRollback) { "rollback_secret_value" }
            }
            override fun localized(zh: String, en: String): String = en
            override fun onShowInlineErrorBanner(message: String) {
                inlineErrors.add(message)
            }
            override fun onFinish(authenticated: Boolean, cancelled: Boolean) {
                finishEvents.add(authenticated to cancelled)
            }
            override fun onStopAuxWatchdogs() = Unit
            override fun logWarning(message: String, throwable: Throwable?) {
                warnings.add(message to throwable)
            }
        }

        coordinator = SourceWebLoginCookieCoordinator(policy = bandcampPolicy, host = host)
        coordinator.startPolling()
        assertTrue(coordinator.isPollingActive)
        assertEquals(1, scheduledPolls.size)

        // Trigger poll: first domain throws, second domain succeeds, flush throws, commit throws -> banner shown & state reset.
        scheduledPolls.first().run()
        assertFalse(coordinator.persistingCookie)
        assertFalse(coordinator.isCheckingCookies)
        assertEquals(1, inlineErrors.size)
        assertTrue(finishEvents.isEmpty())

        // Rollback with rejected executor falls back to inline execution and logs both rejection and rollback failure.
        executor.rejectSubmissions = true
        coordinator.rollbackPersistedCookieAsync()
        assertEquals(1, rollbackCalls)

        // Verify all warnings are sanitized and never contain secret values.
        assertTrue(warnings.any { it.first.contains("readCookie failed") && it.first.contains("SecurityException") })
        assertTrue(warnings.any { it.first.contains("persistCapturedCookie flush failed") && it.first.contains("UnsupportedOperationException") })
        assertTrue(warnings.any { it.first.contains("Failed to persist cookie") && it.first.contains("IllegalArgumentException") })
        assertTrue(warnings.any { it.first.contains("executor rejected") && it.first.contains("RejectedExecutionException") })
        assertTrue(warnings.any { it.first.contains("rollbackPersistedCookie clear failed") && it.first.contains("IllegalArgumentException") })
        for ((message, _) in warnings) {
            assertFalse("Warning leaked secret: $message", message.contains("secret_bc_cookie"))
            assertFalse("Warning leaked valid cookie: $message", message.contains("valid_bc_cookie_value"))
            assertFalse("Warning leaked rollback secret: $message", message.contains("rollback_secret_value"))
        }

        // Now allow commit to succeed and verify authenticated finish.
        executor.rejectSubmissions = false
        shouldFailCommit = false
        shouldFailFlush = false
        coordinator.persistCapturedCookie("identity=valid_bc_cookie_value")
        assertEquals(listOf(true to false), finishEvents)
    }

    @Test
    fun loginDialogRoutesResumedManualRefreshAndConfigErrorsThroughWarningLogger() {
        val activity = StubActivity()
        val executor = DirectExecutor()
        val warnings = mutableListOf<Pair<String, Throwable?>>()
        val finished = mutableListOf<Pair<Boolean, Boolean>>()
        val dialog = SourceWebViewLoginDialog(
            activity = activity,
            policy = soundCloudPolicy,
            secretStore = createSecretStore(),
            ioExecutor = executor,
            onFinished = { auth, cancelled -> finished.add(auth to cancelled) },
        )
        dialog.mainDispatcher = { it.run() }
        dialog.mainAllCallbacksRemover = {}
        dialog.warningLogger = { msg, err -> warnings.add(msg to err) }
        dialog.cookieReader = { null }
        dialog.cookieFlusher = { throw UnsupportedOperationException("oauth_token=never_log_this") }

        dialog.onHostResumed()
        dialog.handleManualRefreshAndCheck()
        assertTrue(warnings.any { it.first.contains("onHostResumed.cookieFlush") && it.first.contains("UnsupportedOperationException") })
        assertTrue(warnings.any { it.first.contains("manualRefresh.cookieFlush") && it.first.contains("UnsupportedOperationException") })

        // Rejected IO task logs sanitized warning and invokes onRejected.
        executor.rejectSubmissions = true
        var rejectedCalled = false
        assertFalse(dialog.submitIoTask("testTask", onRejected = { rejectedCalled = true }) {})
        assertTrue(rejectedCalled)
        assertTrue(warnings.any { it.first.contains("Rejected IO task=testTask") && it.first.contains("RejectedExecutionException") })

        // Locale resolution with empty Configuration never crashes.
        assertNotNull(dialog.resolveLocaleFromConfig(Configuration()))

        // Dismiss settles cleanly without leaking secrets in any warning.
        dialog.dismiss()
        assertEquals(listOf(false to true), finished)
        for ((message, _) in warnings) {
            assertFalse("Warning leaked secret token: $message", message.contains("never_log_this"))
        }
    }
}
