package top.izuna.foliamajor.android

import android.app.Activity
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleObserver
import androidx.lifecycle.LifecycleOwner
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.ai.InMemoryAesGcmCipher
import top.izuna.foliamajor.android.ai.KeyValueStorage
import top.izuna.foliamajor.android.ai.KeystoreStorageException
import top.izuna.foliamajor.android.ai.SecretCipher
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import top.izuna.foliamajor.android.source.DialogInsetPadding
import top.izuna.foliamajor.android.source.LoginBackAction
import top.izuna.foliamajor.android.source.RenderProcessGoneOutcome
import top.izuna.foliamajor.android.source.RenderProcessGoneTarget
import top.izuna.foliamajor.android.source.SourceProxyRegistry
import top.izuna.foliamajor.android.source.SourceWebViewLoginDialog
import java.util.ArrayDeque
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import javax.crypto.KeyGenerator

class SourceWebViewLoginDialogLifecycleTest {

    private class MapStorage : KeyValueStorage {
        private val backing = LinkedHashMap<String, String>()
        override fun getString(key: String): String? = backing[key]
        override fun putString(key: String, value: String) {
            backing[key] = value
        }
        override fun remove(key: String) {
            backing.remove(key)
        }
    }

    private class FakeLifecycle : Lifecycle() {
        val observers = mutableListOf<LifecycleObserver>()
        var state: State = State.RESUMED

        override val currentState: State
            get() = state

        override fun addObserver(observer: LifecycleObserver) {
            observers.add(observer)
        }

        override fun removeObserver(observer: LifecycleObserver) {
            observers.remove(observer)
        }
    }

    private class FakeHostActivity(
        var finishingState: Boolean = false,
        var destroyedState: Boolean = false,
    ) : Activity(), LifecycleOwner {
        val fakeLifecycle = FakeLifecycle()
        override val lifecycle: Lifecycle
            get() = fakeLifecycle

        override fun isFinishing(): Boolean = finishingState
        override fun isDestroyed(): Boolean = destroyedState
    }

    private fun createSecretStore(): AndroidSourceSecretStore {
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        return AndroidSourceSecretStore(MapStorage(), InMemoryAesGcmCipher(keyGen.generateKey()))
    }

    private open class DirectTestExecutor : AbstractExecutorService() {
        val submittedCount = AtomicInteger(0)
        override fun shutdown() {}
        override fun shutdownNow(): MutableList<Runnable> = mutableListOf()
        override fun isShutdown(): Boolean = false
        override fun isTerminated(): Boolean = false
        override fun awaitTermination(timeout: Long, unit: TimeUnit): Boolean = true
        override fun execute(command: Runnable) {
            submittedCount.incrementAndGet()
            command.run()
        }
    }

    private class ToggleableRejectingExecutor(
        var rejectSubmissions: Boolean = true,
        var shutdownFlag: Boolean = false,
    ) : DirectTestExecutor() {
        override fun isShutdown(): Boolean = shutdownFlag
        override fun isTerminated(): Boolean = shutdownFlag
        override fun execute(command: Runnable) {
            submittedCount.incrementAndGet()
            if (rejectSubmissions) {
                throw RejectedExecutionException("Simulated executor saturation/shutdown")
            }
            command.run()
        }
    }

    private class ManualQueueExecutor : DirectTestExecutor() {
        val queue = ArrayDeque<Runnable>()
        override fun execute(command: Runnable) {
            submittedCount.incrementAndGet()
            queue.addLast(command)
        }

        fun drainAll() {
            while (queue.isNotEmpty()) {
                queue.removeFirst().run()
            }
        }
    }

    @After
    fun tearDown() {
        SourceWebViewLoginDialog.dismissActive()
    }

    @Test
    fun showOnDestroyedOrFinishingActivityDoesNotRegisterActiveDialogAndSettlesOnce() {
        val policy = SourceProxyRegistry().get("bandcamp")!!
        val store = createSecretStore()

        val destroyedHost = FakeHostActivity(destroyedState = true)
        val destroyedCalls = AtomicInteger(0)
        var lastResult: Pair<Boolean, Boolean>? = null
        val destroyedDialog = SourceWebViewLoginDialog(
            activity = destroyedHost,
            policy = policy,
            secretStore = store,
        ) { authenticated, cancelled ->
            destroyedCalls.incrementAndGet()
            lastResult = authenticated to cancelled
        }

        assertFalse(destroyedDialog.isHostAlive())
        destroyedDialog.show()
        assertNull(SourceWebViewLoginDialog.activeDialog)
        assertEquals(1, destroyedCalls.get())
        assertEquals(false to true, lastResult)
        assertTrue(destroyedHost.fakeLifecycle.observers.isEmpty())

        // Subsequent dismiss calls must remain idempotent.
        destroyedDialog.dismiss()
        assertEquals(1, destroyedCalls.get())

        val finishingHost = FakeHostActivity(finishingState = true)
        val finishingCalls = AtomicInteger(0)
        val finishingDialog = SourceWebViewLoginDialog(
            activity = finishingHost,
            policy = policy,
            secretStore = store,
        ) { _, _ ->
            finishingCalls.incrementAndGet()
        }

        assertFalse(finishingDialog.isHostAlive())
        finishingDialog.show()
        assertNull(SourceWebViewLoginDialog.activeDialog)
        assertEquals(1, finishingCalls.get())
    }

    @Test
    fun dismissForHostOnlyDismissesMatchingHostAndIsIdempotent() {
        val policy = SourceProxyRegistry().get("soundcloud")!!
        val store = createSecretStore()
        val hostA = FakeHostActivity()
        val hostB = FakeHostActivity()
        val finishedCount = AtomicInteger(0)

        val dialogA = SourceWebViewLoginDialog(
            activity = hostA,
            policy = policy,
            secretStore = store,
        ) { authenticated, cancelled ->
            assertFalse(authenticated)
            assertTrue(cancelled)
            finishedCount.incrementAndGet()
        }

        assertTrue(dialogA.isAttachedTo(hostA))
        assertFalse(dialogA.isAttachedTo(hostB))
        assertTrue(dialogA.isHostAlive())

        dialogA.activateHostBinding()
        assertSame(dialogA, SourceWebViewLoginDialog.activeDialog)
        assertEquals(1, hostA.fakeLifecycle.observers.size)

        // Destroying an unrelated host or null while hostA is still alive must not dismiss dialogA.
        SourceWebViewLoginDialog.dismissForHost(hostB)
        SourceWebViewLoginDialog.dismissForHost(null)
        assertSame(dialogA, SourceWebViewLoginDialog.activeDialog)
        assertEquals(0, finishedCount.get())

        // Destroying hostA dismisses dialogA, clears activeDialog, detaches lifecycle observer, and settles once.
        SourceWebViewLoginDialog.dismissForHost(hostA)
        assertNull(SourceWebViewLoginDialog.activeDialog)
        assertEquals(1, finishedCount.get())
        assertTrue(hostA.fakeLifecycle.observers.isEmpty())

        // Repeated teardown (e.g. from both MainActivity.onDestroy and FoliaAndroidPlugin.handleOnDestroy) is a no-op.
        SourceWebViewLoginDialog.dismissForHost(hostA)
        SourceWebViewLoginDialog.dismissActive()
        dialogA.dismiss()
        assertEquals(1, finishedCount.get())
    }

    @Test
    fun lifecycleOnDestroyObserverTriggersCleanTeardownAndUnregisters() {
        val policy = SourceProxyRegistry().get("bandcamp")!!
        val store = createSecretStore()
        val host = FakeHostActivity()
        val finishedCount = AtomicInteger(0)

        val dialog = SourceWebViewLoginDialog(
            activity = host,
            policy = policy,
            secretStore = store,
        ) { authenticated, cancelled ->
            assertFalse(authenticated)
            assertTrue(cancelled)
            finishedCount.incrementAndGet()
        }

        dialog.activateHostBinding()
        assertSame(dialog, SourceWebViewLoginDialog.activeDialog)
        assertEquals(1, host.fakeLifecycle.observers.size)

        val observer = host.fakeLifecycle.observers.first() as DefaultLifecycleObserver
        observer.onDestroy(host)

        assertNull(SourceWebViewLoginDialog.activeDialog)
        assertEquals(1, finishedCount.get())
        assertTrue(host.fakeLifecycle.observers.isEmpty())
    }

    @Test
    fun activatingNewDialogDismissesPriorActiveDialogCleanly() {
        val policy = SourceProxyRegistry().get("bandcamp")!!
        val store = createSecretStore()
        val hostA = FakeHostActivity()
        val hostB = FakeHostActivity()
        val firstFinished = AtomicInteger(0)
        val secondFinished = AtomicInteger(0)

        val firstDialog = SourceWebViewLoginDialog(
            activity = hostA,
            policy = policy,
            secretStore = store,
        ) { _, _ -> firstFinished.incrementAndGet() }

        val secondDialog = SourceWebViewLoginDialog(
            activity = hostB,
            policy = policy,
            secretStore = store,
        ) { _, _ -> secondFinished.incrementAndGet() }

        firstDialog.activateHostBinding()
        assertSame(firstDialog, SourceWebViewLoginDialog.activeDialog)

        secondDialog.activateHostBinding()
        assertSame(secondDialog, SourceWebViewLoginDialog.activeDialog)
        assertEquals(1, firstFinished.get())
        assertEquals(0, secondFinished.get())
        assertTrue(hostA.fakeLifecycle.observers.isEmpty())
        assertEquals(1, hostB.fakeLifecycle.observers.size)
    }

    @Test
    fun persistCapturedCookieHandlesSaveExceptionWithoutUncaughtCrashAndShowsErrorBanner() {
        val policy = SourceProxyRegistry().get("bandcamp")!!
        val failingCipher = object : SecretCipher {
            override fun encrypt(plaintext: String): String {
                throw KeystoreStorageException("Simulated Keystore failure")
            }

            override fun decrypt(ciphertext: String): String? = null
        }
        val failingStore = AndroidSourceSecretStore(MapStorage(), failingCipher)
        val host = FakeHostActivity()
        val finishedCount = AtomicInteger(0)
        val directExecutor = object : AbstractExecutorService() {
            override fun shutdown() {}
            override fun shutdownNow(): MutableList<Runnable> = mutableListOf()
            override fun isShutdown(): Boolean = false
            override fun isTerminated(): Boolean = false
            override fun awaitTermination(timeout: Long, unit: TimeUnit): Boolean = true
            override fun execute(command: Runnable) {
                command.run()
            }
        }

        val dialog = SourceWebViewLoginDialog(
            activity = host,
            policy = policy,
            secretStore = failingStore,
            ioExecutor = directExecutor,
        ) { _, _ ->
            finishedCount.incrementAndGet()
        }
        dialog.mainDispatcher = { runnable -> runnable.run() }

        // Must not throw when saveCookie fails; must display inline error banner and keep dialog open for retry/close.
        dialog.persistCapturedCookie("identity=secret_cookie_value_123456") {}

        assertEquals("Dialog must not finish on storage failure", 0, finishedCount.get())
        assertFalse("persistingCookie flag must reset after failure", dialog.persistingCookie)
        assertNotNull("Localized inline error banner must be triggered", dialog.lastErrorBannerMessage)
        assertFalse(
            "Error banner must never leak raw cookie plaintext",
            dialog.lastErrorBannerMessage.orEmpty().contains("secret_cookie_value_123456"),
        )
    }

    @Test
    fun computeDialogInsetPaddingHandlesPortraitCutoutLandscapeAndImeWithoutStacking() {
        // Portrait with top status bar + cutout and bottom gesture bar, IME hidden.
        val portrait = SourceWebViewLoginDialog.computeDialogInsetPadding(
            systemBarsAndCutoutLeft = 0,
            systemBarsAndCutoutTop = 126,
            systemBarsAndCutoutRight = 0,
            systemBarsAndCutoutBottom = 72,
            imeBottom = 0,
            baseToolbarHorizontalPx = 30,
            baseToolbarVerticalPx = 30,
        )
        assertEquals(
            DialogInsetPadding(
                rootLeft = 0,
                rootTop = 0,
                rootRight = 0,
                rootBottom = 72,
                toolbarLeft = 30,
                toolbarTop = 156,
                toolbarRight = 30,
                toolbarBottom = 30,
            ),
            portrait,
        )

        // IME opens (already includes nav bar height): bottom uses max(72, 840) = 840, never 72 + 840.
        val imeOpen = SourceWebViewLoginDialog.computeDialogInsetPadding(
            systemBarsAndCutoutLeft = 0,
            systemBarsAndCutoutTop = 126,
            systemBarsAndCutoutRight = 0,
            systemBarsAndCutoutBottom = 72,
            imeBottom = 840,
            baseToolbarHorizontalPx = 30,
            baseToolbarVerticalPx = 30,
        )
        assertEquals(840, imeOpen.rootBottom)
        assertEquals(156, imeOpen.toolbarTop)
        assertEquals(0, imeOpen.rootTop)

        // IME closes: bottom reverts to navigation bar height.
        val imeClosed = SourceWebViewLoginDialog.computeDialogInsetPadding(
            systemBarsAndCutoutLeft = 0,
            systemBarsAndCutoutTop = 126,
            systemBarsAndCutoutRight = 0,
            systemBarsAndCutoutBottom = 72,
            imeBottom = 0,
            baseToolbarHorizontalPx = 30,
            baseToolbarVerticalPx = 30,
        )
        assertEquals(72, imeClosed.rootBottom)

        // Landscape with left display cutout and right navigation bar, plus negative clamping check.
        val landscape = SourceWebViewLoginDialog.computeDialogInsetPadding(
            systemBarsAndCutoutLeft = 96,
            systemBarsAndCutoutTop = 48,
            systemBarsAndCutoutRight = 132,
            systemBarsAndCutoutBottom = 42,
            imeBottom = -10,
            baseToolbarHorizontalPx = 24,
            baseToolbarVerticalPx = 24,
        )
        assertEquals(
            DialogInsetPadding(
                rootLeft = 96,
                rootTop = 0,
                rootRight = 132,
                rootBottom = 42,
                toolbarLeft = 24,
                toolbarTop = 72,
                toolbarRight = 24,
                toolbarBottom = 24,
            ),
            landscape,
        )
    }

    @Test
    fun resolveBackActionEnforcesHierarchyAndBackDismissIsIdempotent() {
        assertEquals(
            LoginBackAction.POPUP_GO_BACK,
            SourceWebViewLoginDialog.resolveBackAction(
                hasPopupWebView = true,
                popupCanGoBack = true,
                mainCanGoBack = true,
            ),
        )
        assertEquals(
            LoginBackAction.CLOSE_POPUP,
            SourceWebViewLoginDialog.resolveBackAction(
                hasPopupWebView = true,
                popupCanGoBack = false,
                mainCanGoBack = true,
            ),
        )
        assertEquals(
            LoginBackAction.MAIN_GO_BACK,
            SourceWebViewLoginDialog.resolveBackAction(
                hasPopupWebView = false,
                popupCanGoBack = false,
                mainCanGoBack = true,
            ),
        )
        assertEquals(
            LoginBackAction.DISMISS_DIALOG,
            SourceWebViewLoginDialog.resolveBackAction(
                hasPopupWebView = false,
                popupCanGoBack = false,
                mainCanGoBack = false,
            ),
        )

        val policy = SourceProxyRegistry().get("bandcamp")!!
        val store = createSecretStore()
        val host = FakeHostActivity()
        val finishedCount = AtomicInteger(0)
        var lastResult: Pair<Boolean, Boolean>? = null
        val dialog = SourceWebViewLoginDialog(
            activity = host,
            policy = policy,
            secretStore = store,
        ) { authenticated, cancelled ->
            finishedCount.incrementAndGet()
            lastResult = authenticated to cancelled
        }

        dialog.activateHostBinding()
        dialog.handleBackAction()
        assertEquals(1, finishedCount.get())
        assertEquals(false to true, lastResult)
        assertNull(SourceWebViewLoginDialog.activeDialog)

        // Repeated predictive-back / button invocations after settle must remain a no-op.
        dialog.handleBackAction()
        assertEquals(1, finishedCount.get())
    }

    @Test
    fun resolveRenderProcessRecoveryUrlOnlyKeepsValidatedSourceHttpsUrls() {
        val bandcamp = SourceProxyRegistry().get("bandcamp")!!
        val soundcloud = SourceProxyRegistry().get("soundcloud")!!

        val validBandcampVerify = "https://bandcamp.com/login_verify?token=abc123"
        assertEquals(
            validBandcampVerify,
            SourceWebViewLoginDialog.resolveRenderProcessRecoveryUrl(validBandcampVerify, bandcamp),
        )
        val validSoundCloudSignin = "https://secure.soundcloud.com/web-auth?client_id=test"
        assertEquals(
            validSoundCloudSignin,
            SourceWebViewLoginDialog.resolveRenderProcessRecoveryUrl(validSoundCloudSignin, soundcloud),
        )

        // Untrusted hosts, OAuth popups, non-HTTPS, userinfo, and blank URLs fall back to policy.loginUrl.
        assertEquals(
            bandcamp.loginUrl,
            SourceWebViewLoginDialog.resolveRenderProcessRecoveryUrl("https://accounts.google.com/o/oauth2/auth", bandcamp),
        )
        assertEquals(
            bandcamp.loginUrl,
            SourceWebViewLoginDialog.resolveRenderProcessRecoveryUrl("http://bandcamp.com/login", bandcamp),
        )
        assertEquals(
            bandcamp.loginUrl,
            SourceWebViewLoginDialog.resolveRenderProcessRecoveryUrl("https://user:pass@bandcamp.com/login", bandcamp),
        )
        assertEquals(
            soundcloud.loginUrl,
            SourceWebViewLoginDialog.resolveRenderProcessRecoveryUrl("about:blank", soundcloud),
        )
        assertEquals(
            soundcloud.loginUrl,
            SourceWebViewLoginDialog.resolveRenderProcessRecoveryUrl(null, soundcloud),
        )
    }

    @Test
    fun resolveRenderProcessGoneOutcomeCoversAllBranches() {
        assertEquals(
            RenderProcessGoneOutcome.DESTROY_POPUP_AND_NOTIFY,
            SourceWebViewLoginDialog.resolveRenderProcessGoneOutcome(
                target = RenderProcessGoneTarget.POPUP,
                settled = false,
                hostAlive = true,
                mainGoneCountAfterEvent = 0,
            ),
        )
        assertEquals(
            RenderProcessGoneOutcome.RECREATE_MAIN_WEBVIEW,
            SourceWebViewLoginDialog.resolveRenderProcessGoneOutcome(
                target = RenderProcessGoneTarget.MAIN,
                settled = false,
                hostAlive = true,
                mainGoneCountAfterEvent = 1,
            ),
        )
        assertEquals(
            RenderProcessGoneOutcome.FINISH_FAILED,
            SourceWebViewLoginDialog.resolveRenderProcessGoneOutcome(
                target = RenderProcessGoneTarget.MAIN,
                settled = false,
                hostAlive = true,
                mainGoneCountAfterEvent = 2,
            ),
        )
        assertEquals(
            RenderProcessGoneOutcome.IGNORE_STALE,
            SourceWebViewLoginDialog.resolveRenderProcessGoneOutcome(
                target = RenderProcessGoneTarget.STALE,
                settled = false,
                hostAlive = true,
                mainGoneCountAfterEvent = 0,
            ),
        )
        assertEquals(
            RenderProcessGoneOutcome.CLEANUP_ONLY,
            SourceWebViewLoginDialog.resolveRenderProcessGoneOutcome(
                target = RenderProcessGoneTarget.MAIN,
                settled = true,
                hostAlive = true,
                mainGoneCountAfterEvent = 1,
            ),
        )
        assertEquals(
            RenderProcessGoneOutcome.CLEANUP_ONLY,
            SourceWebViewLoginDialog.resolveRenderProcessGoneOutcome(
                target = RenderProcessGoneTarget.MAIN,
                settled = false,
                hostAlive = false,
                mainGoneCountAfterEvent = 1,
            ),
        )
    }

    @Test
    fun handleRenderProcessGoneRecoversOnceThenGracefullyFailsWithoutCrashingHost() {
        val policy = SourceProxyRegistry().get("bandcamp")!!
        val store = createSecretStore()
        val host = FakeHostActivity()
        val finishedCount = AtomicInteger(0)
        var lastResult: Pair<Boolean, Boolean>? = null
        val recreatedUrls = mutableListOf<String>()

        val dialog = SourceWebViewLoginDialog(
            activity = host,
            policy = policy,
            secretStore = store,
        ) { authenticated, cancelled ->
            finishedCount.incrementAndGet()
            lastResult = authenticated to cancelled
        }
        dialog.activateHostBinding()

        // Stale WebView callback must return true and leave active dialog & crash budget untouched.
        assertTrue(
            dialog.handleRenderProcessGone(
                target = RenderProcessGoneTarget.STALE,
                currentUrl = "https://bandcamp.com/login",
                didCrash = true,
                priorityAtExit = 2,
            ) { url ->
                recreatedUrls.add(url)
                true
            },
        )
        assertTrue(recreatedUrls.isEmpty())
        assertEquals(0, finishedCount.get())

        // OAuth popup exit must return true and keep main dialog open.
        assertTrue(
            dialog.handleRenderProcessGone(
                target = RenderProcessGoneTarget.POPUP,
                currentUrl = "https://accounts.google.com/signin",
                didCrash = false,
                priorityAtExit = 1,
            ) { url ->
                recreatedUrls.add(url)
                true
            },
        )
        assertTrue(recreatedUrls.isEmpty())
        assertEquals(0, finishedCount.get())

        // First main WebView exit must recreate with safe fallback URL and not settle dialog.
        assertTrue(
            dialog.handleRenderProcessGone(
                target = RenderProcessGoneTarget.MAIN,
                currentUrl = "https://accounts.google.com/o/oauth2/auth",
                didCrash = true,
                priorityAtExit = 2,
            ) { url ->
                recreatedUrls.add(url)
                true
            },
        )
        assertEquals(listOf(policy.loginUrl), recreatedUrls)
        assertEquals(0, finishedCount.get())
        assertSame(dialog, SourceWebViewLoginDialog.activeDialog)

        // Second main WebView exit exceeds retry limit and finishes cleanly with failed (false, false).
        assertTrue(
            dialog.handleRenderProcessGone(
                target = RenderProcessGoneTarget.MAIN,
                currentUrl = "https://bandcamp.com/login",
                didCrash = true,
                priorityAtExit = 2,
            ) { url ->
                recreatedUrls.add(url)
                true
            },
        )
        assertEquals(1, recreatedUrls.size)
        assertEquals(1, finishedCount.get())
        assertEquals(false to false, lastResult)
        assertNull(SourceWebViewLoginDialog.activeDialog)

        // Further callbacks after settle remain idempotent and still return true.
        assertTrue(
            dialog.handleRenderProcessGone(
                target = RenderProcessGoneTarget.MAIN,
                currentUrl = "https://bandcamp.com/login",
                didCrash = true,
                priorityAtExit = 2,
            ) { true },
        )
        assertEquals(1, finishedCount.get())
    }

    @Test
    fun handleRenderProcessGoneFinishesFailedWhenRecreateFailsAndCleansUpDeadHost() {
        val policy = SourceProxyRegistry().get("soundcloud")!!
        val store = createSecretStore()

        val liveHost = FakeHostActivity()
        val recreateFailCount = AtomicInteger(0)
        var recreateFailResult: Pair<Boolean, Boolean>? = null
        val recreateFailDialog = SourceWebViewLoginDialog(
            activity = liveHost,
            policy = policy,
            secretStore = store,
        ) { authenticated, cancelled ->
            recreateFailCount.incrementAndGet()
            recreateFailResult = authenticated to cancelled
        }
        recreateFailDialog.activateHostBinding()

        assertTrue(
            recreateFailDialog.handleRenderProcessGone(
                target = RenderProcessGoneTarget.MAIN,
                currentUrl = "https://soundcloud.com/signin",
                didCrash = true,
                priorityAtExit = 2,
            ) { false },
        )
        assertEquals(1, recreateFailCount.get())
        assertEquals(false to false, recreateFailResult)

        // Dead host triggers clean idempotent teardown and still returns true.
        val deadHost = FakeHostActivity(destroyedState = true)
        val deadHostCount = AtomicInteger(0)
        var deadHostResult: Pair<Boolean, Boolean>? = null
        val deadHostDialog = SourceWebViewLoginDialog(
            activity = deadHost,
            policy = policy,
            secretStore = store,
        ) { authenticated, cancelled ->
            deadHostCount.incrementAndGet()
            deadHostResult = authenticated to cancelled
        }
        deadHostDialog.activateHostBinding()

        assertTrue(
            deadHostDialog.handleRenderProcessGone(
                target = RenderProcessGoneTarget.MAIN,
                currentUrl = "https://soundcloud.com/signin",
                didCrash = false,
                priorityAtExit = 0,
            ) { true },
        )
        assertEquals(1, deadHostCount.get())
        assertEquals(false to true, deadHostResult)
    }

    @Test
    fun persistCapturedCookieHandlesRejectedExecutionResetsFlagAndAllowsRetry() {
        val policy = SourceProxyRegistry().get("bandcamp")!!
        val store = createSecretStore()
        val host = FakeHostActivity()
        val executor = ToggleableRejectingExecutor(rejectSubmissions = true)
        val finishedCount = AtomicInteger(0)
        var lastResult: Pair<Boolean, Boolean>? = null

        val dialog = SourceWebViewLoginDialog(
            activity = host,
            policy = policy,
            secretStore = store,
            ioExecutor = executor,
        ) { authenticated, cancelled ->
            finishedCount.incrementAndGet()
            lastResult = authenticated to cancelled
        }
        dialog.mainDispatcher = { runnable -> runnable.run() }

        // First attempt hits RejectedExecutionException: must not crash, must reset persistingCookie and show error banner.
        dialog.persistCapturedCookie("identity=secret_retry_token_999") {}

        assertEquals(1, executor.submittedCount.get())
        assertFalse("persistingCookie must reset after RejectedExecutionException", dialog.persistingCookie)
        assertFalse("Dialog must remain open so user can retry or dismiss", dialog.isDestroyed)
        assertEquals(0, finishedCount.get())
        assertNull("Cookie must not be saved on rejected execution", store.readCookie(policy.sourceId))
        assertNotNull("Inline error banner must be displayed on rejection", dialog.lastErrorBannerMessage)
        assertFalse(
            "Error banner must never leak cookie secret",
            dialog.lastErrorBannerMessage.orEmpty().contains("secret_retry_token_999"),
        )

        // Once executor recovers, retry must succeed because persistingCookie was properly reset.
        executor.rejectSubmissions = false
        val flushed = AtomicBoolean(false)
        dialog.persistCapturedCookie("identity=secret_retry_token_999") {
            flushed.set(true)
        }

        assertTrue("Flush must run on retry", flushed.get())
        assertEquals("identity=secret_retry_token_999", store.readCookie(policy.sourceId))
        assertFalse("persistingCookie must reset after completion", dialog.persistingCookie)
        assertTrue("Dialog must be marked destroyed after authenticated finish", dialog.isDestroyed)
        assertEquals(1, finishedCount.get())
        assertEquals(true to false, lastResult)
    }

    @Test
    fun shutdownExecutorRejectsSafelyWithoutThrowingOrLockingState() {
        val policy = SourceProxyRegistry().get("soundcloud")!!
        val store = createSecretStore()
        val host = FakeHostActivity()
        val shutdownExecutor = ToggleableRejectingExecutor(rejectSubmissions = true, shutdownFlag = true)
        val finishedCount = AtomicInteger(0)
        var lastResult: Pair<Boolean, Boolean>? = null

        val dialog = SourceWebViewLoginDialog(
            activity = host,
            policy = policy,
            secretStore = store,
            ioExecutor = shutdownExecutor,
        ) { authenticated, cancelled ->
            finishedCount.incrementAndGet()
            lastResult = authenticated to cancelled
        }
        dialog.mainDispatcher = { runnable -> runnable.run() }

        dialog.persistCapturedCookie("oauth_token=sc_secret_token_123456") {}

        // Pre-check skips execute() when executor.isShutdown is already true.
        assertEquals(0, shutdownExecutor.submittedCount.get())
        assertFalse(dialog.persistingCookie)
        assertFalse(dialog.isDestroyed)
        assertEquals(0, finishedCount.get())
        assertNotNull(dialog.lastErrorBannerMessage)

        // Safe teardown via dismiss() after rejection.
        dialog.dismiss()
        assertTrue(dialog.isDestroyed)
        assertFalse(dialog.persistingCookie)
        assertEquals(1, finishedCount.get())
        assertEquals(false to true, lastResult)
    }

    @Test
    fun ioEntryPointsHandleRejectedExecutionGracefullyWithoutCrashing() {
        val policy = SourceProxyRegistry().get("bandcamp")!!
        val store = createSecretStore()
        val host = FakeHostActivity()
        val rejectingExecutor = ToggleableRejectingExecutor(rejectSubmissions = true)
        val finishedCount = AtomicInteger(0)
        val readyCalls = AtomicInteger(0)
        val flushCalls = AtomicInteger(0)

        val dialog = SourceWebViewLoginDialog(
            activity = host,
            policy = policy,
            secretStore = store,
            ioExecutor = rejectingExecutor,
        ) { _, _ ->
            finishedCount.incrementAndGet()
        }
        dialog.mainDispatcher = { runnable -> runnable.run() }
        dialog.cookieFlusher = { flushCalls.incrementAndGet() }

        // scheduleInitialCookieClear falls back to onReady when IO submission is rejected while active.
        val clearedSubmitted = dialog.scheduleInitialCookieClear(
            clearCookies = { flushCalls.incrementAndGet() },
            onReady = { readyCalls.incrementAndGet() },
        )
        assertFalse(clearedSubmitted)
        assertEquals(0, flushCalls.get())
        assertEquals(1, readyCalls.get())

        // onHostResumed and handleManualRefreshAndCheck must not throw on RejectedExecutionException.
        dialog.onHostResumed()
        dialog.handleManualRefreshAndCheck()

        assertEquals(0, flushCalls.get())
        assertEquals(0, finishedCount.get())
        assertFalse(dialog.isDestroyed)
        assertFalse(dialog.persistingCookie)
    }

    @Test
    fun destroyedDialogRejectsNewSubmissionsAcrossAllEntryPoints() {
        val policy = SourceProxyRegistry().get("bandcamp")!!
        val store = createSecretStore()
        val host = FakeHostActivity()
        val executor = DirectTestExecutor()
        val finishedCount = AtomicInteger(0)
        val flushCalls = AtomicInteger(0)
        val readyCalls = AtomicInteger(0)
        val rejectedCalls = AtomicInteger(0)

        val dialog = SourceWebViewLoginDialog(
            activity = host,
            policy = policy,
            secretStore = store,
            ioExecutor = executor,
        ) { _, _ ->
            finishedCount.incrementAndGet()
        }
        dialog.mainDispatcher = { runnable -> runnable.run() }
        dialog.cookieFlusher = { flushCalls.incrementAndGet() }

        dialog.dismiss()
        assertTrue(dialog.isDestroyed)
        assertEquals(1, finishedCount.get())

        val accepted = dialog.submitIoTask(
            taskName = "afterDestroy",
            onRejected = { rejectedCalls.incrementAndGet() },
        ) {
            flushCalls.incrementAndGet()
        }
        assertFalse(accepted)
        assertEquals(1, rejectedCalls.get())

        dialog.persistCapturedCookie("identity=should_not_save_123456") {
            flushCalls.incrementAndGet()
        }
        assertFalse(
            dialog.scheduleInitialCookieClear(
                clearCookies = { flushCalls.incrementAndGet() },
                onReady = { readyCalls.incrementAndGet() },
            ),
        )
        dialog.onHostResumed()
        dialog.handleManualRefreshAndCheck()
        assertFalse(dialog.loadVerificationUrl("https://bandcamp.com/login_verify?token=abc"))

        assertEquals("Executor must not receive tasks after destroy", 0, executor.submittedCount.get())
        assertEquals(0, flushCalls.get())
        assertEquals(0, readyCalls.get())
        assertNull(store.readCookie(policy.sourceId))
        assertNull(dialog.lastErrorBannerMessage)
        assertFalse(dialog.persistingCookie)
        assertEquals("onFinished must still be called only once", 1, finishedCount.get())
    }

    @Test
    fun queuedTasksAreSkippedAndFlagResetsWhenDialogDismissesBeforeExecution() {
        val policy = SourceProxyRegistry().get("bandcamp")!!
        val store = createSecretStore()
        val host = FakeHostActivity()
        val queuedExecutor = ManualQueueExecutor()
        val mainQueue = ArrayDeque<Runnable>()
        val finishedCount = AtomicInteger(0)
        var lastResult: Pair<Boolean, Boolean>? = null
        val flushCalls = AtomicInteger(0)
        val readyCalls = AtomicInteger(0)

        val dialog = SourceWebViewLoginDialog(
            activity = host,
            policy = policy,
            secretStore = store,
            ioExecutor = queuedExecutor,
        ) { authenticated, cancelled ->
            finishedCount.incrementAndGet()
            lastResult = authenticated to cancelled
        }
        dialog.mainDispatcher = { runnable -> mainQueue.addLast(runnable) }
        dialog.cookieFlusher = { flushCalls.incrementAndGet() }

        assertTrue(
            dialog.scheduleInitialCookieClear(
                clearCookies = { flushCalls.incrementAndGet() },
                onReady = { readyCalls.incrementAndGet() },
            ),
        )
        dialog.onHostResumed()
        dialog.handleManualRefreshAndCheck()
        dialog.persistCapturedCookie("identity=queued_secret_123456") {
            flushCalls.incrementAndGet()
        }

        assertTrue("persistingCookie should be true while persist task is queued", dialog.persistingCookie)
        assertEquals(4, queuedExecutor.queue.size)

        // Dismiss dialog before any queued background task runs.
        dialog.dismiss()
        assertTrue(dialog.isDestroyed)
        assertFalse("dismiss() must clear persistingCookie immediately", dialog.persistingCookie)
        assertEquals(1, finishedCount.get())
        assertEquals(false to true, lastResult)

        // Drain all queued IO tasks and any queued main-thread callbacks.
        queuedExecutor.drainAll()
        while (mainQueue.isNotEmpty()) {
            mainQueue.removeFirst().run()
        }

        assertEquals("No background flush should execute after destroy", 0, flushCalls.get())
        assertEquals("No onReady UI callback should execute after destroy", 0, readyCalls.get())
        assertNull("Cookie must not be persisted after destroy", store.readCookie(policy.sourceId))
        assertNull("Error banner must not be updated after destroy", dialog.lastErrorBannerMessage)
        assertFalse(dialog.persistingCookie)
        assertEquals(1, finishedCount.get())
        assertEquals(false to true, lastResult)
    }

    @Test
    fun midFlightDestroyDuringFlushOrBeforeMainCallbackSuppressesLateCompletion() {
        val policy = SourceProxyRegistry().get("bandcamp")!!

        // Case 1: Dialog dismissed while flushCookies() is running -> saveCookie() must be skipped.
        val storeA = createSecretStore()
        val hostA = FakeHostActivity()
        val finishedA = AtomicInteger(0)
        var resultA: Pair<Boolean, Boolean>? = null
        val dialogA = SourceWebViewLoginDialog(
            activity = hostA,
            policy = policy,
            secretStore = storeA,
            ioExecutor = DirectTestExecutor(),
        ) { authenticated, cancelled ->
            finishedA.incrementAndGet()
            resultA = authenticated to cancelled
        }
        dialogA.mainDispatcher = { runnable -> runnable.run() }

        dialogA.persistCapturedCookie("identity=midflight_flush_123456") {
            dialogA.dismiss()
        }

        assertTrue(dialogA.isDestroyed)
        assertFalse(dialogA.persistingCookie)
        assertNull("saveCookie must be skipped when destroyed during flush", storeA.readCookie(policy.sourceId))
        assertEquals(1, finishedA.get())
        assertEquals(false to true, resultA)

        // Case 2: Dialog dismissed after saveCookie() completes but before main-thread finish(true, false) drains.
        val storeB = createSecretStore()
        val hostB = FakeHostActivity()
        val mainQueueB = ArrayDeque<Runnable>()
        val finishedB = AtomicInteger(0)
        var resultB: Pair<Boolean, Boolean>? = null
        val dialogB = SourceWebViewLoginDialog(
            activity = hostB,
            policy = policy,
            secretStore = storeB,
            ioExecutor = DirectTestExecutor(),
        ) { authenticated, cancelled ->
            finishedB.incrementAndGet()
            resultB = authenticated to cancelled
        }
        dialogB.mainDispatcher = { runnable -> mainQueueB.addLast(runnable) }

        dialogB.persistCapturedCookie("identity=midflight_main_123456") {}
        assertEquals(1, mainQueueB.size)

        dialogB.dismiss()
        assertEquals(1, finishedB.get())
        assertEquals(false to true, resultB)
        assertFalse(dialogB.persistingCookie)

        while (mainQueueB.isNotEmpty()) {
            mainQueueB.removeFirst().run()
        }

        assertEquals("Late main callback must not invoke onFinished again", 1, finishedB.get())
        assertEquals(false to true, resultB)
        assertFalse(dialogB.persistingCookie)
    }

    @Test
    fun deadHostActivityRejectsSubmissionAndSettlesOnResumeWithoutSubmittingIo() {
        val policy = SourceProxyRegistry().get("soundcloud")!!
        val store = createSecretStore()
        val host = FakeHostActivity(destroyedState = true)
        val executor = DirectTestExecutor()
        val finishedCount = AtomicInteger(0)
        var lastResult: Pair<Boolean, Boolean>? = null

        val dialog = SourceWebViewLoginDialog(
            activity = host,
            policy = policy,
            secretStore = store,
            ioExecutor = executor,
        ) { authenticated, cancelled ->
            finishedCount.incrementAndGet()
            lastResult = authenticated to cancelled
        }
        dialog.mainDispatcher = { runnable -> runnable.run() }

        assertFalse(dialog.submitIoTask("deadHostTask") {})
        assertEquals(0, executor.submittedCount.get())

        dialog.onHostResumed()
        assertEquals(0, executor.submittedCount.get())
        assertTrue(dialog.isDestroyed)
        assertEquals(1, finishedCount.get())
        assertEquals(false to true, lastResult)
    }

    @Test
    fun normalIoSubmissionAndCookiePersistenceFlowsSucceed() {
        val policy = SourceProxyRegistry().get("bandcamp")!!
        val store = createSecretStore()
        val host = FakeHostActivity()
        val executor = DirectTestExecutor()
        val finishedCount = AtomicInteger(0)
        var lastResult: Pair<Boolean, Boolean>? = null
        val events = mutableListOf<String>()

        val dialog = SourceWebViewLoginDialog(
            activity = host,
            policy = policy,
            secretStore = store,
            ioExecutor = executor,
        ) { authenticated, cancelled ->
            finishedCount.incrementAndGet()
            lastResult = authenticated to cancelled
            events.add("finished:$authenticated:$cancelled")
        }
        dialog.mainDispatcher = { runnable -> runnable.run() }
        dialog.cookieFlusher = { events.add("flush") }

        assertTrue(
            dialog.scheduleInitialCookieClear(
                clearCookies = { events.add("clear") },
                onReady = { events.add("ready") },
            ),
        )
        dialog.onHostResumed()
        dialog.handleManualRefreshAndCheck()
        assertEquals(listOf("clear", "ready", "flush", "flush"), events)
        assertFalse(dialog.isDestroyed)
        assertFalse(dialog.persistingCookie)

        dialog.persistCapturedCookie("identity=valid_session_cookie_999") {
            events.add("persist_flush")
        }

        assertEquals("identity=valid_session_cookie_999", store.readCookie(policy.sourceId))
        assertTrue(dialog.isDestroyed)
        assertFalse(dialog.persistingCookie)
        assertEquals(1, finishedCount.get())
        assertEquals(true to false, lastResult)
        assertEquals(
            listOf("clear", "ready", "flush", "flush", "persist_flush", "finished:true:false"),
            events,
        )
    }
}
