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
import top.izuna.foliamajor.android.source.GoogleOAuthCheckAction
import top.izuna.foliamajor.android.source.LoginBackAction
import top.izuna.foliamajor.android.source.LoginCookieStoreAdapter
import top.izuna.foliamajor.android.source.RenderProcessGoneOutcome
import top.izuna.foliamajor.android.source.RenderProcessGoneTarget
import top.izuna.foliamajor.android.source.SoundCloudOAuthConfig
import top.izuna.foliamajor.android.source.SoundCloudOAuthManager
import top.izuna.foliamajor.android.source.SourceProxyRegistry
import top.izuna.foliamajor.android.source.SourceWebLoginDialogPalette
import top.izuna.foliamajor.android.source.SourceWebLoginPolicy
import top.izuna.foliamajor.android.source.SourceWebViewLoginDialog
import top.izuna.foliamajor.android.source.WebViewNavigationHandling
import java.io.File
import java.util.ArrayDeque
import java.util.Collections
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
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
        override fun shutdown() = Unit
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
            override fun shutdown() = Unit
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

    @Test
    fun cookiePollingAndFlushExecuteOnBackgroundExecutorNotMainThread() {
        val policy = SourceProxyRegistry().get("bandcamp")!!
        val store = createSecretStore()
        val host = FakeHostActivity()
        val mainThreadName = Thread.currentThread().name
        val bgExecutor = Executors.newSingleThreadExecutor { runnable ->
            Thread(runnable, "test-bg-login-io").apply { isDaemon = true }
        }
        try {
            val mainQueue = Collections.synchronizedList(mutableListOf<Runnable>())
            val delayedPolls = Collections.synchronizedList(mutableListOf<Pair<Runnable, Long>>())
            val readerThreads = Collections.synchronizedList(mutableListOf<String>())
            val flusherThreads = Collections.synchronizedList(mutableListOf<String>())
            val finishThreads = Collections.synchronizedList(mutableListOf<String>())
            val firstPollDone = CountDownLatch(1)
            val secondPollDone = CountDownLatch(1)
            val persistDone = CountDownLatch(1)
            val pollRound = AtomicInteger(0)
            val finishedCount = AtomicInteger(0)
            var lastResult: Pair<Boolean, Boolean>? = null

            val dialog = SourceWebViewLoginDialog(
                activity = host,
                policy = policy,
                secretStore = store,
                ioExecutor = bgExecutor,
            ) { authenticated, cancelled ->
                finishThreads.add(Thread.currentThread().name)
                finishedCount.incrementAndGet()
                lastResult = authenticated to cancelled
            }
            dialog.mainDispatcher = { runnable ->
                mainQueue.add(runnable)
                if (pollRound.get() == 1 && firstPollDone.count > 0) {
                    firstPollDone.countDown()
                } else if (pollRound.get() == 2 && secondPollDone.count > 0) {
                    secondPollDone.countDown()
                } else if (store.readCookie(policy.sourceId) != null && persistDone.count > 0) {
                    persistDone.countDown()
                }
            }
            dialog.mainDelayedDispatcher = { runnable, delayMs ->
                delayedPolls.add(runnable to delayMs)
            }
            dialog.mainCallbacksRemover = { runnable ->
                delayedPolls.removeAll { it.first === runnable }
            }
            dialog.mainAllCallbacksRemover = {
                delayedPolls.clear()
                mainQueue.clear()
            }
            dialog.activeUrlProvider = { "https://bandcamp.com/login" }
            dialog.cookieReader = { url ->
                readerThreads.add(Thread.currentThread().name)
                if (pollRound.get() >= 2 && url == policy.loginCookieDomain) {
                    "identity=valid_bg_cookie_123456"
                } else {
                    null
                }
            }
            dialog.cookieFlusher = {
                flusherThreads.add(Thread.currentThread().name)
                assertNull(
                    "flush() must run before secretStore.saveCookie()",
                    store.readCookie(policy.sourceId),
                )
            }

            // Starting polling only schedules a delayed main runnable; no cookie read occurs synchronously on main thread.
            dialog.startPolling()
            assertTrue(dialog.isPollingActive)
            assertEquals(1, delayedPolls.size)
            assertEquals(SourceWebViewLoginDialog.INITIAL_POLL_DELAY_MS, delayedPolls[0].second)
            assertTrue("cookieReader must not be called on main thread during startPolling", readerThreads.isEmpty())

            // Round 1: miss -> cookieReader runs on background thread, then main thread schedules next 650ms poll.
            pollRound.set(1)
            val firstPoll = delayedPolls.removeAt(0).first
            firstPoll.run()
            assertTrue("First background poll timed out", firstPollDone.await(5, TimeUnit.SECONDS))
            while (mainQueue.isNotEmpty()) {
                mainQueue.removeAt(0).run()
            }
            assertTrue(readerThreads.isNotEmpty())
            assertTrue(
                "All cookieReader calls must execute on background worker thread",
                readerThreads.all { it == "test-bg-login-io" && it != mainThreadName },
            )
            assertFalse(dialog.isCheckingCookies)
            assertEquals(1, delayedPolls.size)
            assertEquals(SourceWebViewLoginDialog.POLL_INTERVAL_MS, delayedPolls[0].second)

            // Round 2: hit -> cookieReader on background thread -> dispatchToMain -> persistCapturedCookie -> flush + save on background thread -> finish on main thread.
            pollRound.set(2)
            val secondPoll = delayedPolls.removeAt(0).first
            secondPoll.run()
            assertTrue("Second background poll timed out", secondPollDone.await(5, TimeUnit.SECONDS))
            while (mainQueue.isNotEmpty()) {
                mainQueue.removeAt(0).run()
            }
            assertFalse("Polling must stop once valid cookie enters persistCapturedCookie", dialog.isPollingActive)
            assertTrue("Delayed polls must be cleared when persisting starts", delayedPolls.isEmpty())

            assertTrue("Background persist/flush timed out", persistDone.await(5, TimeUnit.SECONDS))
            while (mainQueue.isNotEmpty()) {
                mainQueue.removeAt(0).run()
            }

            assertEquals(1, flusherThreads.size)
            assertEquals("test-bg-login-io", flusherThreads[0])
            assertTrue(flusherThreads[0] != mainThreadName)
            assertEquals(listOf(mainThreadName), finishThreads)
            assertEquals("identity=valid_bg_cookie_123456", store.readCookie(policy.sourceId))
            assertTrue(dialog.isDestroyed)
            assertFalse(dialog.persistingCookie)
            assertFalse(dialog.isCheckingCookies)
            assertEquals(1, finishedCount.get())
            assertEquals(true to false, lastResult)
        } finally {
            bgExecutor.shutdownNow()
        }
    }

    @Test
    fun slowBackgroundCookieCheckPreventsConcurrentReentryAndTaskPileUp() {
        val policy = SourceProxyRegistry().get("bandcamp")!!
        val store = createSecretStore()
        val host = FakeHostActivity()
        val queuedExecutor = ManualQueueExecutor()
        val mainQueue = ArrayDeque<Runnable>()
        val delayedPolls = mutableListOf<Pair<Runnable, Long>>()
        val readCalls = AtomicInteger(0)

        val dialog = SourceWebViewLoginDialog(
            activity = host,
            policy = policy,
            secretStore = store,
            ioExecutor = queuedExecutor,
        ) { _, _ -> }
        dialog.mainDispatcher = { runnable -> mainQueue.addLast(runnable) }
        dialog.mainDelayedDispatcher = { runnable, delayMs -> delayedPolls.add(runnable to delayMs) }
        dialog.mainCallbacksRemover = { runnable -> delayedPolls.removeAll { it.first === runnable } }
        dialog.mainAllCallbacksRemover = {
            delayedPolls.clear()
            mainQueue.clear()
        }
        dialog.activeUrlProvider = { "https://bandcamp.com/login" }
        dialog.cookieReader = {
            readCalls.incrementAndGet()
            null
        }

        dialog.startPolling()
        assertEquals(1, delayedPolls.size)
        val firstPoll = delayedPolls.removeAt(0).first
        firstPoll.run()

        // Exactly one background check is queued; no next poll is scheduled while it is still running.
        assertTrue(dialog.isCheckingCookies)
        assertEquals(1, queuedExecutor.queue.size)
        assertEquals(1, queuedExecutor.submittedCount.get())
        assertTrue("Next poll must wait until in-flight check finishes", delayedPolls.isEmpty())

        // Repeated calls while the first check is still in flight must NOT pile up background tasks.
        assertFalse(dialog.checkCookiesAndMaybeFinish("https://bandcamp.com/login"))
        assertFalse(dialog.checkCookiesAndMaybeFinish("https://bandcamp.com/login"))
        assertEquals(1, queuedExecutor.queue.size)
        assertEquals(1, queuedExecutor.submittedCount.get())

        // Even if a poll tick fires while a one-shot check is in flight, it reschedules without submitting a duplicate IO task.
        firstPoll.run()
        assertEquals(1, queuedExecutor.queue.size)
        assertEquals(1, queuedExecutor.submittedCount.get())
        assertEquals(1, delayedPolls.size)
        assertEquals(SourceWebViewLoginDialog.POLL_INTERVAL_MS, delayedPolls[0].second)

        // Complete the single in-flight background check -> flag resets and next 650ms poll is scheduled cleanly.
        queuedExecutor.drainAll()
        assertFalse(dialog.isCheckingCookies)
        assertTrue(readCalls.get() > 0)
        while (mainQueue.isNotEmpty()) {
            mainQueue.removeFirst().run()
        }
        assertEquals(1, delayedPolls.size)
        assertEquals(SourceWebViewLoginDialog.POLL_INTERVAL_MS, delayedPolls[0].second)

        // Running the next poll submits exactly one new background check.
        val nextPoll = delayedPolls.removeAt(0).first
        nextPoll.run()
        assertEquals(1, queuedExecutor.queue.size)
        assertEquals(2, queuedExecutor.submittedCount.get())
    }

    @Test
    fun destroyDuringBackgroundCheckOrFlushCancelsPollingAndSuppressesLateCallbacks() {
        val policy = SourceProxyRegistry().get("bandcamp")!!

        // Case 1: Dismiss while background cookieReader is running and returns a valid cookie.
        val storeA = createSecretStore()
        val hostA = FakeHostActivity()
        val mainQueueA = ArrayDeque<Runnable>()
        val delayedPollsA = mutableListOf<Pair<Runnable, Long>>()
        val finishedA = AtomicInteger(0)
        var resultA: Pair<Boolean, Boolean>? = null
        val flushCountA = AtomicInteger(0)

        val dialogA = SourceWebViewLoginDialog(
            activity = hostA,
            policy = policy,
            secretStore = storeA,
            ioExecutor = DirectTestExecutor(),
        ) { authenticated, cancelled ->
            finishedA.incrementAndGet()
            resultA = authenticated to cancelled
        }
        dialogA.mainDispatcher = { runnable -> mainQueueA.addLast(runnable) }
        dialogA.mainDelayedDispatcher = { runnable, delayMs -> delayedPollsA.add(runnable to delayMs) }
        dialogA.mainCallbacksRemover = { runnable -> delayedPollsA.removeAll { it.first === runnable } }
        dialogA.mainAllCallbacksRemover = {
            delayedPollsA.clear()
            mainQueueA.clear()
        }
        dialogA.cookieFlusher = { flushCountA.incrementAndGet() }
        dialogA.cookieReader = {
            dialogA.dismiss()
            "identity=late_cookie_after_dismiss_123"
        }

        dialogA.startPolling()
        assertEquals(1, delayedPollsA.size)
        delayedPollsA.removeAt(0).first.run()
        while (mainQueueA.isNotEmpty()) {
            mainQueueA.removeFirst().run()
        }

        assertTrue(dialogA.isDestroyed)
        assertFalse(dialogA.isPollingActive)
        assertFalse(dialogA.isCheckingCookies)
        assertFalse(dialogA.persistingCookie)
        assertTrue("No new poll may be scheduled after destroy", delayedPollsA.isEmpty())
        assertEquals(0, flushCountA.get())
        assertNull("Cookie must not be persisted after mid-check destroy", storeA.readCookie(policy.sourceId))
        assertEquals(1, finishedA.get())
        assertEquals(false to true, resultA)

        // Case 2: Dismiss during cookieFlusher() in onHostResumed() -> no cookie check or late UI callback.
        val storeB = createSecretStore()
        val hostB = FakeHostActivity()
        val mainQueueB = ArrayDeque<Runnable>()
        val delayedPollsB = mutableListOf<Pair<Runnable, Long>>()
        val readCountB = AtomicInteger(0)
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
        dialogB.mainDelayedDispatcher = { runnable, delayMs -> delayedPollsB.add(runnable to delayMs) }
        dialogB.mainCallbacksRemover = { runnable -> delayedPollsB.removeAll { it.first === runnable } }
        dialogB.mainAllCallbacksRemover = {
            delayedPollsB.clear()
            mainQueueB.clear()
        }
        dialogB.cookieFlusher = { dialogB.dismiss() }
        dialogB.cookieReader = {
            readCountB.incrementAndGet()
            "identity=should_never_read_123456"
        }

        dialogB.startPolling()
        dialogB.onHostResumed()
        while (mainQueueB.isNotEmpty()) {
            mainQueueB.removeFirst().run()
        }

        assertTrue(dialogB.isDestroyed)
        assertFalse(dialogB.isPollingActive)
        assertTrue(delayedPollsB.isEmpty())
        assertEquals(0, readCountB.get())
        assertEquals(1, finishedB.get())
        assertEquals(false to true, resultB)

        // Case 3: Dismiss before initial delayed poll fires -> stale poll runnable is removed and no-ops if invoked.
        val storeC = createSecretStore()
        val hostC = FakeHostActivity()
        val executorC = DirectTestExecutor()
        val delayedPollsC = mutableListOf<Pair<Runnable, Long>>()
        val removedCallbacksC = AtomicInteger(0)
        val allRemovedC = AtomicInteger(0)

        val dialogC = SourceWebViewLoginDialog(
            activity = hostC,
            policy = policy,
            secretStore = storeC,
            ioExecutor = executorC,
        ) { _, _ -> }
        dialogC.mainDispatcher = { runnable -> runnable.run() }
        dialogC.mainDelayedDispatcher = { runnable, delayMs -> delayedPollsC.add(runnable to delayMs) }
        dialogC.mainCallbacksRemover = { runnable ->
            if (delayedPollsC.removeAll { it.first === runnable }) {
                removedCallbacksC.incrementAndGet()
            }
        }
        dialogC.mainAllCallbacksRemover = {
            delayedPollsC.clear()
            allRemovedC.incrementAndGet()
        }

        dialogC.startPolling()
        val stalePollRunnable = delayedPollsC.first().first
        dialogC.dismiss()
        assertTrue(delayedPollsC.isEmpty())
        assertTrue(removedCallbacksC.get() >= 1)
        assertTrue(allRemovedC.get() >= 1)

        // Even if Android Handler already dequeued the stale runnable, it must be a no-op.
        stalePollRunnable.run()
        assertEquals(0, executorC.submittedCount.get())
        assertTrue(delayedPollsC.isEmpty())
    }

    @Test
    fun cookieReaderFlusherExceptionsAndRejectionResetStateWithoutCrashing() {
        val policy = SourceProxyRegistry().get("bandcamp")!!
        val store = createSecretStore()
        val host = FakeHostActivity()
        val executor = ToggleableRejectingExecutor(rejectSubmissions = true)
        val delayedPolls = mutableListOf<Pair<Runnable, Long>>()
        val finishedCount = AtomicInteger(0)
        var lastResult: Pair<Boolean, Boolean>? = null
        val readerAttempts = AtomicInteger(0)
        val flushAttempts = AtomicInteger(0)
        val throwOnAllReads = AtomicBoolean(true)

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
        dialog.mainDelayedDispatcher = { runnable, delayMs -> delayedPolls.add(runnable to delayMs) }
        dialog.mainCallbacksRemover = { runnable -> delayedPolls.removeAll { it.first === runnable } }
        dialog.mainAllCallbacksRemover = { delayedPolls.clear() }
        dialog.activeUrlProvider = { "https://bandcamp.com/login_verify?token=abc" }
        dialog.cookieReader = { url ->
            readerAttempts.incrementAndGet()
            if (throwOnAllReads.get()) {
                throw IllegalStateException("Simulated CookieManager IPC error for $url")
            }
            if (url == policy.loginCookieDomain) {
                throw RuntimeException("Transient domain read failure")
            }
            "identity=recovered_after_error_123456"
        }
        dialog.cookieFlusher = {
            flushAttempts.incrementAndGet()
            throw RuntimeException("Simulated SQLite flush error")
        }

        // 1. Transient RejectedExecutionException during polling resets checkingCookies and reschedules cleanly.
        dialog.startPolling()
        assertEquals(1, delayedPolls.size)
        delayedPolls.removeAt(0).first.run()
        assertFalse("isCheckingCookies must reset after RejectedExecutionException", dialog.isCheckingCookies)
        assertEquals(0, readerAttempts.get())
        assertEquals(1, delayedPolls.size)
        assertEquals(SourceWebViewLoginDialog.POLL_INTERVAL_MS, delayedPolls[0].second)

        // 2. Shutdown executor must NOT spin-reschedule polls.
        executor.shutdownFlag = true
        delayedPolls.removeAt(0).first.run()
        assertFalse(dialog.isCheckingCookies)
        assertTrue("Shutdown executor must not reschedule polling", delayedPolls.isEmpty())

        // 3. Recover executor: cookieReader throws on every candidate -> no crash, flag resets, next poll scheduled.
        executor.shutdownFlag = false
        executor.rejectSubmissions = false
        dialog.startPolling()
        delayedPolls.removeAt(0).first.run()
        assertTrue(readerAttempts.get() > 0)
        assertFalse("isCheckingCookies must reset after cookieReader exception", dialog.isCheckingCookies)
        assertEquals(0, finishedCount.get())
        assertEquals(1, delayedPolls.size)

        // 4. onHostResumed & handleManualRefreshAndCheck tolerate cookieFlusher exceptions without crashing.
        dialog.onHostResumed()
        dialog.handleManualRefreshAndCheck()
        assertEquals(2, flushAttempts.get())
        assertFalse(dialog.isCheckingCookies)
        assertFalse(dialog.persistingCookie)
        assertFalse(dialog.isDestroyed)

        // 5. Partial cookieReader failure (domain 1 throws, domain 2 returns valid cookie) + cookieFlusher exception
        // still completes persistence and resets all state flags cleanly.
        throwOnAllReads.set(false)
        delayedPolls.removeAt(0).first.run()
        assertEquals("identity=recovered_after_error_123456", store.readCookie(policy.sourceId))
        assertEquals(3, flushAttempts.get())
        assertTrue(dialog.isDestroyed)
        assertFalse(dialog.isPollingActive)
        assertFalse(dialog.isCheckingCookies)
        assertFalse(dialog.persistingCookie)
        assertEquals(1, finishedCount.get())
        assertEquals(true to false, lastResult)
    }

    @Test
    fun concurrentCancelDuringSaveCookieRollsBackPersistedCredentialAndSettlesOnce() {
        val policy = SourceProxyRegistry().get("bandcamp")!!
        val enteredSaveLatch = CountDownLatch(1)
        val allowSaveFinishLatch = CountDownLatch(1)
        val rollbackCompletedLatch = CountDownLatch(1)
        val backing = Collections.synchronizedMap(LinkedHashMap<String, String>())
        val coordinatedStorage = object : KeyValueStorage {
            override fun getString(key: String): String? = backing[key]

            override fun putString(key: String, value: String) {
                backing[key] = value
                if (key.startsWith("enc_source_cookie_")) {
                    enteredSaveLatch.countDown()
                    assertTrue(
                        "Timed out waiting for concurrent dismiss during saveCookie",
                        allowSaveFinishLatch.await(5, TimeUnit.SECONDS),
                    )
                }
            }

            override fun remove(key: String) {
                backing.remove(key)
                if (key.startsWith("enc_source_cookie_")) {
                    rollbackCompletedLatch.countDown()
                }
            }
        }
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        val store = AndroidSourceSecretStore(coordinatedStorage, InMemoryAesGcmCipher(keyGen.generateKey()))
        val host = FakeHostActivity()
        val bgExecutor = Executors.newSingleThreadExecutor { runnable ->
            Thread(runnable, "test-concurrent-cancel-io").apply { isDaemon = true }
        }
        val mainQueue = Collections.synchronizedList(mutableListOf<Runnable>())
        val finishedCount = AtomicInteger(0)
        var lastResult: Pair<Boolean, Boolean>? = null

        try {
            val dialog = SourceWebViewLoginDialog(
                activity = host,
                policy = policy,
                secretStore = store,
                ioExecutor = bgExecutor,
            ) { authenticated, cancelled ->
                finishedCount.incrementAndGet()
                lastResult = authenticated to cancelled
            }
            dialog.mainDispatcher = { runnable -> mainQueue.add(runnable) }

            dialog.persistCapturedCookie("identity=concurrent_race_secret_123456") {}
            assertTrue("Background thread did not enter saveCookie", enteredSaveLatch.await(5, TimeUnit.SECONDS))

            // 模拟用户在后台写入 Cookie 期间主动取消弹窗。
            dialog.dismiss()
            assertEquals(1, finishedCount.get())
            assertEquals(false to true, lastResult)
            assertTrue(dialog.isDestroyed)
            assertFalse(dialog.persistingCookie)

            allowSaveFinishLatch.countDown()
            assertTrue("Rollback did not clear cookie after concurrent cancel", rollbackCompletedLatch.await(5, TimeUnit.SECONDS))
            bgExecutor.submit {}.get(5, TimeUnit.SECONDS)

            while (mainQueue.isNotEmpty()) {
                mainQueue.removeAt(0).run()
            }

            assertNull("Safe storage must not retain cookie after cancel race", store.readCookie(policy.sourceId))
            assertFalse("hasCookie must be false after rollback", store.hasCookie(policy.sourceId))
            assertEquals("onFinished must only be invoked once", 1, finishedCount.get())
            assertEquals(false to true, lastResult)
        } finally {
            allowSaveFinishLatch.countDown()
            bgExecutor.shutdownNow()
        }
    }

    @Test
    fun cancelAfterSaveCookieBeforeMainSettlementRollsBackCookie() {
        val policy = SourceProxyRegistry().get("soundcloud")!!
        val store = createSecretStore()
        val host = FakeHostActivity()
        val mainQueue = ArrayDeque<Runnable>()
        val finishedCount = AtomicInteger(0)
        var lastResult: Pair<Boolean, Boolean>? = null

        val dialog = SourceWebViewLoginDialog(
            activity = host,
            policy = policy,
            secretStore = store,
            ioExecutor = DirectTestExecutor(),
        ) { authenticated, cancelled ->
            finishedCount.incrementAndGet()
            lastResult = authenticated to cancelled
        }
        dialog.mainDispatcher = { runnable -> mainQueue.addLast(runnable) }

        dialog.persistCapturedCookie("oauth_token=sc_pending_settle_123456") {}
        assertEquals("Cookie should be written while awaiting main settlement", "oauth_token=sc_pending_settle_123456", store.readCookie(policy.sourceId))
        assertEquals(1, mainQueue.size)

        dialog.dismiss()
        assertNull("Dismiss before main settlement must roll back written cookie", store.readCookie(policy.sourceId))
        assertEquals(1, finishedCount.get())
        assertEquals(false to true, lastResult)

        while (mainQueue.isNotEmpty()) {
            mainQueue.removeFirst().run()
        }
        assertNull(store.readCookie(policy.sourceId))
        assertEquals(1, finishedCount.get())
        assertEquals(false to true, lastResult)
    }

    @Test
    fun sourceWebLoginPolicyDirectCallsMatchDialogForwarding() {
        val bandcamp = SourceProxyRegistry().get("bandcamp")!!
        val soundcloud = SourceProxyRegistry().get("soundcloud")!!

        assertEquals(
            SourceWebLoginPolicy.MAX_MAIN_RENDERER_RECOVERY_ATTEMPTS,
            SourceWebViewLoginDialog.MAX_MAIN_RENDERER_RECOVERY_ATTEMPTS,
        )
        assertEquals(
            SourceWebLoginPolicy.DESKTOP_LOGIN_USER_AGENT,
            SourceWebViewLoginDialog.DESKTOP_LOGIN_USER_AGENT,
        )
        assertEquals(
            SourceWebLoginPolicy.computeDialogInsetPadding(12, 84, 12, 48, 600, 20, 16),
            SourceWebViewLoginDialog.computeDialogInsetPadding(12, 84, 12, 48, 600, 20, 16),
        )
        assertEquals(
            SourceWebLoginPolicy.resolveBackAction(hasPopupWebView = true, popupCanGoBack = false, mainCanGoBack = true),
            SourceWebViewLoginDialog.resolveBackAction(hasPopupWebView = true, popupCanGoBack = false, mainCanGoBack = true),
        )
        assertEquals(
            SourceWebLoginPolicy.resolveLoginUserAgent("soundcloud", "Mozilla/5.0 Chrome/120.0.0.0"),
            SourceWebViewLoginDialog.resolveLoginUserAgent("soundcloud", "Mozilla/5.0 Chrome/120.0.0.0"),
        )
        assertEquals(
            SourceWebLoginPolicy.classifyLoginNavigationUrl("https://bandcamp.com/login", bandcamp),
            SourceWebViewLoginDialog.classifyLoginNavigationUrl("https://bandcamp.com/login", bandcamp),
        )
        assertEquals(
            SourceWebLoginPolicy.resolveRenderProcessRecoveryUrl("https://soundcloud.com/signin", soundcloud),
            SourceWebViewLoginDialog.resolveRenderProcessRecoveryUrl("https://soundcloud.com/signin", soundcloud),
        )
        assertEquals(
            SourceWebLoginPolicy.isCapturedAuthCookieValid("identity=valid_token_999", "identity"),
            SourceWebViewLoginDialog.isCapturedAuthCookieValid("identity=valid_token_999", "identity"),
        )
    }

    @Test
    fun webViewClientDecisionHelpersCoverNavigationGoogleOAuthErrorsAndPageFinished() {
        val soundcloud = SourceProxyRegistry().get("soundcloud")!!
        val bandcamp = SourceProxyRegistry().get("bandcamp")!!

        // 导航拦截：正常 HTTPS 允许、intent:// 提取合法 fallback、自定义 scheme 拦截。
        assertEquals(
            WebViewNavigationHandling.AllowAndCheckCookies("https://soundcloud.com/signin"),
            SourceWebLoginPolicy.resolveWebViewNavigationHandling("https://soundcloud.com/signin", soundcloud),
        )
        assertEquals(
            WebViewNavigationHandling.LoadFallbackUrl("https://soundcloud.com/signin"),
            SourceWebLoginPolicy.resolveWebViewNavigationHandling(
                "intent://signin#Intent;scheme=soundcloud;S.browser_fallback_url=https%3A%2F%2Fsoundcloud.com%2Fsignin;end",
                soundcloud,
            ),
        )
        assertEquals(
            WebViewNavigationHandling.BlockScheme("soundcloud"),
            SourceWebLoginPolicy.resolveWebViewNavigationHandling("soundcloud://tracks/123", soundcloud),
        )
        assertEquals(
            WebViewNavigationHandling.BlockScheme("bandcamp"),
            SourceWebLoginPolicy.resolveWebViewNavigationHandling("bandcamp://open", bandcamp),
        )

        // doUpdateVisitedHistory 的 Google OAuth 检测决策。
        assertEquals(
            GoogleOAuthCheckAction.SHOW_BLOCKED_BANNER,
            SourceWebLoginPolicy.resolveVisitedHistoryGoogleOAuthAction(
                "https://accounts.google.com/signin/rejected?error=disallowed_useragent",
            ),
        )
        assertEquals(
            GoogleOAuthCheckAction.SCHEDULE_CHECK_ONLY,
            SourceWebLoginPolicy.resolveVisitedHistoryGoogleOAuthAction("https://accounts.google.com/o/oauth2/v2/auth"),
        )
        assertEquals(
            GoogleOAuthCheckAction.NONE,
            SourceWebLoginPolicy.resolveVisitedHistoryGoogleOAuthAction("https://bandcamp.com/login"),
        )

        // onPageFinished：SoundCloud 主窗口注入适配脚本与 watchdog；弹窗不注入；Google OAuth 探测。
        val scMainDecision = SourceWebLoginPolicy.resolvePageFinishedDecision(
            url = "https://soundcloud.com/signin",
            sourceId = "soundcloud",
            isPopup = false,
        )
        assertTrue(scMainDecision.updateContextualGuidance)
        assertTrue(scMainDecision.injectSoundCloudSigninFitScript)
        assertTrue(scMainDecision.scheduleSoundCloudUpsellWatchdog)
        assertEquals(GoogleOAuthCheckAction.NONE, scMainDecision.googleOAuthCheckAction)

        val scPopupGoogleDecision = SourceWebLoginPolicy.resolvePageFinishedDecision(
            url = "https://accounts.google.com/o/oauth2/v2/auth",
            sourceId = "soundcloud",
            isPopup = true,
        )
        assertTrue(scPopupGoogleDecision.updateContextualGuidance)
        assertFalse(scPopupGoogleDecision.injectSoundCloudSigninFitScript)
        assertFalse(scPopupGoogleDecision.scheduleSoundCloudUpsellWatchdog)
        assertEquals(GoogleOAuthCheckAction.PROBE_AND_SCHEDULE_CHECK, scPopupGoogleDecision.googleOAuthCheckAction)

        val nonHttpsDecision = SourceWebLoginPolicy.resolvePageFinishedDecision(
            url = "about:blank",
            sourceId = "soundcloud",
            isPopup = false,
        )
        assertFalse(nonHttpsDecision.updateContextualGuidance)
        assertFalse(nonHttpsDecision.injectSoundCloudSigninFitScript)
        assertFalse(nonHttpsDecision.scheduleSoundCloudUpsellWatchdog)
        assertEquals(GoogleOAuthCheckAction.NONE, nonHttpsDecision.googleOAuthCheckAction)

        // onReceivedError：忽略子框架，区分 Google OAuth 与普通页面错误文案。
        assertNull(
            SourceWebLoginPolicy.resolveMainFrameErrorBannerMessage(
                isForMainFrame = false,
                failingUrl = "https://accounts.google.com/signin",
                description = "ERR_FAILED",
                isZh = true,
            ),
        )
        val googleErrZh = SourceWebLoginPolicy.resolveMainFrameErrorBannerMessage(
            isForMainFrame = true,
            failingUrl = "https://accounts.google.com/signin",
            description = "ERR_BLOCKED",
            isZh = true,
        )
        assertTrue(googleErrZh.orEmpty().contains("Google"))
        assertTrue(googleErrZh.orEmpty().contains("ERR_BLOCKED"))

        val genericErrEn = SourceWebLoginPolicy.resolveMainFrameErrorBannerMessage(
            isForMainFrame = true,
            failingUrl = "https://bandcamp.com/login",
            description = "ERR_TIMED_OUT",
            isZh = false,
        )
        assertTrue(genericErrEn.orEmpty().contains("Login page failed to load"))
        assertTrue(genericErrEn.orEmpty().contains("ERR_TIMED_OUT"))

        // onReceivedHttpError：仅主框架 403 且为 Google OAuth 时触发受限横幅。
        assertTrue(
            SourceWebLoginPolicy.shouldShowGoogleBlockedBannerOnHttpError(
                isForMainFrame = true,
                statusCode = 403,
                failingUrl = "https://accounts.google.com/o/oauth2/auth",
            ),
        )
        assertFalse(
            SourceWebLoginPolicy.shouldShowGoogleBlockedBannerOnHttpError(
                isForMainFrame = false,
                statusCode = 403,
                failingUrl = "https://accounts.google.com/o/oauth2/auth",
            ),
        )
        assertFalse(
            SourceWebLoginPolicy.shouldShowGoogleBlockedBannerOnHttpError(
                isForMainFrame = true,
                statusCode = 500,
                failingUrl = "https://accounts.google.com/o/oauth2/auth",
            ),
        )
        assertFalse(
            SourceWebLoginPolicy.shouldShowGoogleBlockedBannerOnHttpError(
                isForMainFrame = true,
                statusCode = 403,
                failingUrl = "https://bandcamp.com/login",
            ),
        )
    }

    @Test
    fun clearAuthSessionCookiesPreservesSoundCloudAntiBotCookiesAndClearsAllForOtherSources() {
        class FakeCookieStore(
            initial: Map<String, MutableMap<String, String>>,
        ) : LoginCookieStoreAdapter {
            val cookiesByDomain = LinkedHashMap<String, MutableMap<String, String>>().apply {
                for ((domain, map) in initial) {
                    put(domain, LinkedHashMap(map))
                }
            }
            val setCalls = mutableListOf<Pair<String, String>>()
            var flushCount = 0

            override fun getCookie(url: String): String? {
                val map = cookiesByDomain[url] ?: return null
                if (map.isEmpty()) return null
                return map.entries.joinToString("; ") { "${it.key}=${it.value}" }
            }

            override fun setCookie(url: String, value: String) {
                setCalls.add(url to value)
                val name = value.substringBefore('=').trim()
                if (value.contains("Max-Age=0", ignoreCase = true)) {
                    cookiesByDomain[url]?.remove(name)
                } else {
                    val cookieVal = value.substringAfter('=', "").substringBefore(';').trim()
                    cookiesByDomain.getOrPut(url) { LinkedHashMap() }[name] = cookieVal
                }
            }

            override fun flush() {
                flushCount += 1
            }
        }

        // SoundCloud：仅清除认证 Cookie，保留 sc_anonymous_id 与 datadome。
        val soundcloud = SourceProxyRegistry().get("soundcloud")!!
        val scDomains = buildList {
            add(soundcloud.loginCookieDomain)
            addAll(soundcloud.additionalCookieDomains)
        }.distinct()
        val scInitial = scDomains.associateWith {
            linkedMapOf(
                "oauth_token" to "old_token",
                "oauth_session" to "old_session",
                "connect_session" to "old_connect",
                "sc_anonymous_id" to "anon-device-123",
                "datadome" to "bot-shield-xyz",
            )
        }
        val scStore = FakeCookieStore(scInitial)

        SourceWebLoginPolicy.clearAuthSessionCookies(soundcloud, scStore)

        assertEquals(1, scStore.flushCount)
        for (domain in scDomains) {
            val remaining = scStore.cookiesByDomain[domain]!!
            assertFalse("oauth_token must be cleared on $domain", remaining.containsKey("oauth_token"))
            assertFalse("oauth_session must be cleared on $domain", remaining.containsKey("oauth_session"))
            assertFalse("connect_session must be cleared on $domain", remaining.containsKey("connect_session"))
            assertEquals("anon-device-123", remaining["sc_anonymous_id"])
            assertEquals("bot-shield-xyz", remaining["datadome"])
        }

        // Bandcamp（非 SoundCloud）：清除策略域名的全部 Cookie。
        val bandcamp = SourceProxyRegistry().get("bandcamp")!!
        val bcDomains = buildList {
            add(bandcamp.loginCookieDomain)
            addAll(bandcamp.additionalCookieDomains)
        }.distinct()
        val bcInitial = bcDomains.associateWith {
            linkedMapOf(
                "identity" to "old_identity_val",
                "client_id" to "old_client_val",
                "prefs" to "dark",
            )
        }
        val bcStore = FakeCookieStore(bcInitial)

        SourceWebLoginPolicy.clearAuthSessionCookies(bandcamp, bcStore)

        assertTrue("flush() must be called when clearing Bandcamp cookies", bcStore.flushCount >= 1)
        for (domain in bcDomains) {
            assertTrue("All Bandcamp cookies must be cleared on $domain", bcStore.cookiesByDomain[domain]!!.isEmpty())
        }
    }

    @Test
    fun predictiveBackInterceptionPolicyAndSyncBackInterceptionState() {
        assertFalse(
            SourceWebViewLoginDialog.shouldInterceptBackGesture(
                hasPopupWebView = false,
                popupCanGoBack = false,
                mainCanGoBack = false,
            ),
        )
        assertTrue(
            SourceWebViewLoginDialog.shouldInterceptBackGesture(
                hasPopupWebView = true,
                popupCanGoBack = false,
                mainCanGoBack = false,
            ),
        )
        assertTrue(
            SourceWebViewLoginDialog.shouldInterceptBackGesture(
                hasPopupWebView = true,
                popupCanGoBack = true,
                mainCanGoBack = false,
            ),
        )
        assertTrue(
            SourceWebViewLoginDialog.shouldInterceptBackGesture(
                hasPopupWebView = false,
                popupCanGoBack = false,
                mainCanGoBack = true,
            ),
        )

        val host = FakeHostActivity()
        val policy = SourceProxyRegistry().get("bandcamp")!!
        val dialog = SourceWebViewLoginDialog(
            activity = host,
            policy = policy,
            secretStore = createSecretStore(),
            ioExecutor = DirectTestExecutor(),
            onFinished = { _, _ -> },
        )
        val recorded = mutableListOf<Boolean>()
        dialog.backCallbackEnabledSetter = { enabled -> recorded.add(enabled) }

        assertFalse(dialog.syncBackInterceptionState(hasPopupWebView = false, popupCanGoBack = false, mainCanGoBack = false))
        assertTrue(dialog.syncBackInterceptionState(hasPopupWebView = false, popupCanGoBack = false, mainCanGoBack = true))
        assertTrue(dialog.syncBackInterceptionState(hasPopupWebView = true, popupCanGoBack = false, mainCanGoBack = false))
        assertFalse(dialog.syncBackInterceptionState(hasPopupWebView = false, popupCanGoBack = false, mainCanGoBack = false))

        assertEquals(listOf(false, true, true, false), recorded)
    }

    @Test
    fun loginDialogPaletteResolvesDistinctLightAndDarkTokens() {
        val dark = SourceWebLoginDialogPalette.resolve(isDaylight = false)
        val light = SourceWebLoginDialogPalette.resolve(isDaylight = true)

        assertFalse(dark.isDaylight)
        assertFalse(dark.lightSystemBars)
        assertEquals("#09090b", dark.rootBackgroundHex)
        assertEquals("#14141a", dark.toolbarBackgroundHex)

        assertTrue(light.isDaylight)
        assertTrue(light.lightSystemBars)
        assertEquals("#fafaf9", light.rootBackgroundHex)
        assertTrue(light.rootBackgroundHex != dark.rootBackgroundHex)
        assertTrue(light.primaryTextHex != dark.primaryTextHex)

        val hexPattern = Regex("^#[0-9a-fA-F]{6}$")
        listOf(dark, light).forEach { palette ->
            listOf(
                palette.rootBackgroundHex,
                palette.toolbarBackgroundHex,
                palette.auxBarBackgroundHex,
                palette.webContainerBackgroundHex,
                palette.primaryTextHex,
                palette.secondaryTextHex,
                palette.mutedTextHex,
                palette.hintHighlightTextHex,
                palette.refreshBtnFillHex,
                palette.refreshBtnStrokeHex,
                palette.refreshBtnTextHex,
                palette.externalBtnFillHex,
                palette.externalBtnStrokeHex,
                palette.externalBtnTextHex,
                palette.pasteLinkBtnFillHex,
                palette.pasteLinkBtnStrokeHex,
                palette.pasteLinkBtnTextHex,
                palette.clipBannerBackgroundHex,
                palette.clipBannerTextHex,
                palette.clipOpenBtnFillHex,
                palette.clipOpenBtnTextHex,
                palette.errorBannerBackgroundHex,
                palette.errorBannerTextHex,
                palette.errorEmailBtnFillHex,
                palette.errorEmailBtnTextHex,
                palette.errorBrowserBtnFillHex,
                palette.errorBrowserBtnTextHex,
                palette.errorRetryBtnFillHex,
                palette.errorRetryBtnStrokeHex,
                palette.errorRetryBtnTextHex,
            ).forEach { hex ->
                assertTrue("Expected valid #RRGGBB color token, got $hex", hexPattern.matches(hex))
            }
        }
    }

    @Test
    fun applyDialogWindowEdgeToEdgePolicyAppliesDisplayCutoutModeBySdkLevel() {
        val policy = SourceProxyRegistry().get("bandcamp")!!
        val store = createSecretStore()
        val cases = listOf(
            24 to null,
            27 to null,
            28 to EdgeToEdgeWindowPolicy.DISPLAY_CUTOUT_MODE_SHORT_EDGES,
            29 to EdgeToEdgeWindowPolicy.DISPLAY_CUTOUT_MODE_SHORT_EDGES,
            30 to EdgeToEdgeWindowPolicy.DISPLAY_CUTOUT_MODE_ALWAYS,
            35 to EdgeToEdgeWindowPolicy.DISPLAY_CUTOUT_MODE_ALWAYS,
        )

        cases.forEach { (sdkInt, expectedCutoutMode) ->
            val dialog = SourceWebViewLoginDialog(
                activity = FakeHostActivity(),
                policy = policy,
                secretStore = store,
                ioExecutor = DirectTestExecutor(),
                sdkIntProvider = { sdkInt },
                onFinished = { _, _ -> },
            )
            val recordedCutoutModes = mutableListOf<Int>()
            dialog.legacySystemBarColorSetter = { _, _ -> }
            dialog.contrastEnforcementDisabler = {}
            dialog.displayCutoutModeSetter = { mode -> recordedCutoutModes.add(mode) }

            dialog.applyDialogWindowEdgeToEdgePolicy(window = null)

            if (expectedCutoutMode == null) {
                assertTrue("API $sdkInt should not set display cutout mode", recordedCutoutModes.isEmpty())
            } else {
                assertEquals(
                    "API $sdkInt should set cutout mode $expectedCutoutMode",
                    listOf(expectedCutoutMode),
                    recordedCutoutModes,
                )
            }
        }
    }

    @Test
    fun sourceWebViewLoginDialogUsesAppCompatAlertDialogInsteadOfPlatformAlertDialog() {
        val candidates = listOf(
            File("src/main/java/top/izuna/foliamajor/android/source/SourceWebViewLoginDialog.kt"),
            File("app/src/main/java/top/izuna/foliamajor/android/source/SourceWebViewLoginDialog.kt"),
            File("android/app/src/main/java/top/izuna/foliamajor/android/source/SourceWebViewLoginDialog.kt"),
        )
        val sourceFile = candidates.firstOrNull { it.isFile }
            ?: error("Could not locate SourceWebViewLoginDialog.kt from ${File(".").absolutePath}")
        val content = sourceFile.readText()

        assertTrue(
            "SourceWebViewLoginDialog must import androidx.appcompat.app.AlertDialog",
            content.contains("import androidx.appcompat.app.AlertDialog"),
        )
        assertFalse(
            "SourceWebViewLoginDialog must not import android.app.AlertDialog",
            content.contains("import android.app.AlertDialog"),
        )
    }

    @Test
    fun stopPollingPreservesUnrelatedMainQueueCallbacksWhileFinishClearsAllCallbacks() {
        val policy = SourceProxyRegistry().get("bandcamp")!!
        val store = createSecretStore()
        val host = FakeHostActivity()
        val queuedExecutor = ManualQueueExecutor()
        val mainQueue = ArrayDeque<Runnable>()
        val delayedPolls = mutableListOf<Pair<Runnable, Long>>()
        val allCallbacksRemovedCount = AtomicInteger(0)
        val finishedCount = AtomicInteger(0)
        var lastResult: Pair<Boolean, Boolean>? = null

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
        dialog.mainDelayedDispatcher = { runnable, delayMs -> delayedPolls.add(runnable to delayMs) }
        dialog.mainCallbacksRemover = { runnable -> delayedPolls.removeAll { it.first === runnable } }
        dialog.mainAllCallbacksRemover = {
            allCallbacksRemovedCount.incrementAndGet()
            delayedPolls.clear()
            mainQueue.clear()
        }

        // 1. Pre-existing unrelated UI callback in mainQueue survives startPolling() (which calls stopPolling()).
        val uiBannerRan = AtomicBoolean(false)
        mainQueue.addLast(Runnable { uiBannerRan.set(true) })

        dialog.startPolling()
        assertEquals(1, delayedPolls.size)
        assertEquals("startPolling must not invoke mainAllCallbacksRemover", 0, allCallbacksRemovedCount.get())
        assertEquals("Unrelated mainQueue callback must survive startPolling", 1, mainQueue.size)

        // 2. Pre-existing unrelated callback in mainQueue survives persistCapturedCookie() (which calls stopPolling()).
        val lifecycleCallbackRan = AtomicBoolean(false)
        mainQueue.addLast(Runnable { lifecycleCallbackRan.set(true) })

        dialog.persistCapturedCookie("identity=valid_cookie_123456") {}
        assertTrue("Polling delayed callbacks must be removed by persistCapturedCookie", delayedPolls.isEmpty())
        assertEquals("persistCapturedCookie must not invoke mainAllCallbacksRemover", 0, allCallbacksRemovedCount.get())
        assertEquals("All unrelated mainQueue callbacks must survive persistCapturedCookie", 2, mainQueue.size)

        // Drain the two unrelated callbacks to confirm both execute normally.
        mainQueue.removeFirst().run()
        mainQueue.removeFirst().run()
        assertTrue(uiBannerRan.get())
        assertTrue(lifecycleCallbackRan.get())

        // 3. Terminal finish() (via dismiss()) invokes mainAllCallbacksRemover once and clears remaining callbacks.
        val lateCallbackRan = AtomicBoolean(false)
        mainQueue.addLast(Runnable { lateCallbackRan.set(true) })
        dialog.dismiss()

        assertTrue(dialog.isDestroyed)
        assertEquals("Terminal finish must invoke mainAllCallbacksRemover exactly once", 1, allCallbacksRemovedCount.get())
        assertTrue("Terminal finish must clear remaining mainQueue callbacks", mainQueue.isEmpty())
        assertTrue("Terminal finish must clear remaining delayed callbacks", delayedPolls.isEmpty())
        assertFalse(lateCallbackRan.get())
        assertEquals(1, finishedCount.get())
        assertEquals(false to true, lastResult)

        // Repeated dismiss() is idempotent and must not invoke mainAllCallbacksRemover again.
        dialog.dismiss()
        assertEquals(1, allCallbacksRemovedCount.get())
    }

    @Test
    fun configRefreshPolicyHandlesThemeLocaleMultiWindowSoundCloudAndIdempotency() {
        // 1. Initial SoundCloud dark Chinese config.
        val initialSc = SourceWebLoginPolicy.resolveDialogConfigRefresh(
            previous = null,
            sourceId = "soundcloud",
            effectiveIsDaylight = false,
            locale = java.util.Locale.SIMPLIFIED_CHINESE,
            isInMultiWindowMode = false,
        )
        assertTrue(initialSc.shouldRefreshUi)
        assertTrue(initialSc.themeChanged)
        assertTrue(initialSc.localeChanged)
        assertTrue(initialSc.multiWindowChanged)
        assertFalse(initialSc.nextState.isDaylight)
        assertFalse(initialSc.nextState.lightSystemBars)
        assertTrue(initialSc.nextState.isZh)
        assertEquals(SourceWebLoginDialogPalette.DARK, initialSc.nextState.palette)
        assertEquals(
            SourceWebLoginPolicy.SOUNDCLOUD_DARK_WEBVIEW_BG_INT,
            initialSc.nextState.mainWebViewBackgroundColorInt,
        )

        // 2. Identical config is idempotent (no redundant redraw).
        val identical = SourceWebLoginPolicy.resolveDialogConfigRefresh(
            previous = initialSc.nextState,
            sourceId = "soundcloud",
            effectiveIsDaylight = false,
            locale = java.util.Locale.SIMPLIFIED_CHINESE,
            isInMultiWindowMode = false,
        )
        assertFalse(identical.shouldRefreshUi)
        assertFalse(identical.themeChanged)
        assertFalse(identical.localeChanged)
        assertFalse(identical.multiWindowChanged)

        // 3. Theme switches to daylight -> SoundCloud WebView switches to white and lightSystemBars becomes true.
        val daylightSc = SourceWebLoginPolicy.resolveDialogConfigRefresh(
            previous = initialSc.nextState,
            sourceId = "soundcloud",
            effectiveIsDaylight = true,
            locale = java.util.Locale.SIMPLIFIED_CHINESE,
            isInMultiWindowMode = false,
        )
        assertTrue(daylightSc.shouldRefreshUi)
        assertTrue(daylightSc.themeChanged)
        assertFalse(daylightSc.localeChanged)
        assertFalse(daylightSc.multiWindowChanged)
        assertTrue(daylightSc.nextState.isDaylight)
        assertTrue(daylightSc.nextState.lightSystemBars)
        assertEquals(SourceWebLoginDialogPalette.LIGHT, daylightSc.nextState.palette)
        assertEquals(
            SourceWebLoginPolicy.WHITE_WEBVIEW_BG_INT,
            daylightSc.nextState.mainWebViewBackgroundColorInt,
        )

        // 4. Locale switches to English and enters multi-window mode.
        val enMultiWindow = SourceWebLoginPolicy.resolveDialogConfigRefresh(
            previous = daylightSc.nextState,
            sourceId = "soundcloud",
            effectiveIsDaylight = true,
            locale = java.util.Locale.US,
            isInMultiWindowMode = true,
        )
        assertTrue(enMultiWindow.shouldRefreshUi)
        assertFalse(enMultiWindow.themeChanged)
        assertTrue(enMultiWindow.localeChanged)
        assertTrue(enMultiWindow.multiWindowChanged)
        assertFalse(enMultiWindow.nextState.isZh)
        assertTrue(enMultiWindow.nextState.isInMultiWindowMode)

        // 5. Bandcamp always uses white main WebView background even in dark mode; SoundCloud popup also uses white.
        assertEquals(
            SourceWebLoginPolicy.WHITE_WEBVIEW_BG_INT,
            SourceWebLoginPolicy.resolveMainWebViewBackgroundColorInt("bandcamp", isDaylight = false, isPopup = false),
        )
        assertEquals(
            SourceWebLoginPolicy.WHITE_WEBVIEW_BG_INT,
            SourceWebLoginPolicy.resolveMainWebViewBackgroundColorInt("soundcloud", isDaylight = false, isPopup = true),
        )
    }

    @Test
    fun onHostConfigurationChangedIsSafeNoOpWhenDestroyedOrHostDeadOrNotShown() {
        val policy = SourceProxyRegistry().get("bandcamp")!!
        val store = createSecretStore()

        // 1. Live host but dialog not shown yet (viewBinding == null, dialog == null) -> safe no-op.
        val liveHost = FakeHostActivity()
        val liveDialog = SourceWebViewLoginDialog(
            activity = liveHost,
            policy = policy,
            secretStore = store,
            ioExecutor = DirectTestExecutor(),
        ) { _, _ -> }
        liveDialog.onHostConfigurationChanged(newConfig = null, isInMultiWindowMode = true)
        assertFalse(liveDialog.isDestroyed)

        // 2. Dismissed/destroyed dialog -> safe no-op.
        liveDialog.dismiss()
        assertTrue(liveDialog.isDestroyed)
        liveDialog.onHostConfigurationChanged(newConfig = null, isInMultiWindowMode = false)

        // 3. Finishing or destroyed host -> safe no-op.
        val deadHost = FakeHostActivity(finishingState = true)
        val deadHostDialog = SourceWebViewLoginDialog(
            activity = deadHost,
            policy = policy,
            secretStore = store,
            ioExecutor = DirectTestExecutor(),
        ) { _, _ -> }
        deadHostDialog.onHostConfigurationChanged(newConfig = null, isInMultiWindowMode = true)
    }

    @Test
    fun cancellingSoundCloudLoginDialogPreservesExistingValidCredentialsAndGeneration() {
        val nowMs = 1_750_000_000_000L
        val policy = SourceProxyRegistry().get("soundcloud")!!
        val store = createSecretStore()
        store.saveCookieWithOAuthMetadata(
            sourceId = "soundcloud",
            rawCookie = "oauth_token=existing-valid-account",
            refreshToken = "existing-valid-refresh",
            expiresAtMs = nowMs + 3_600_000L,
        )
        val manager = SoundCloudOAuthManager(
            config = SoundCloudOAuthConfig(
                clientId = "test_sc_client_id",
                clientSecret = "test_sc_client_secret",
                redirectUri = SoundCloudOAuthConfig.DEFAULT_REDIRECT_URI,
            ),
            secretStore = store,
            pendingStorage = MapStorage(),
            clock = { nowMs },
        )
        val runtime = PluginBridgeRuntime()
        val coordinator = PluginSourceAuthCoordinator(
            runtime = runtime,
            sourceSecretStoreOverride = store,
            soundCloudOAuthManagerOverride = manager,
        )
        val host = FakeHostActivity()
        val commitCalls = AtomicInteger(0)
        val rollbackCalls = AtomicInteger(0)
        val finishedCount = AtomicInteger(0)
        var lastResult: Pair<Boolean, Boolean>? = null
        val genBefore = manager.currentCredentialGenerationForTest()

        try {
            val dialog = SourceWebViewLoginDialog(
                activity = host,
                policy = policy,
                secretStore = store,
                ioExecutor = DirectTestExecutor(),
                credentialCommitter = { sourceId, rawCookie ->
                    commitCalls.incrementAndGet()
                    coordinator.commitWebLoginCredential(sourceId, rawCookie, store, manager)
                },
                credentialRollbacker = { sourceId ->
                    rollbackCalls.incrementAndGet()
                    coordinator.rollbackWebLoginCredential(sourceId, store, manager)
                },
            ) { authenticated, cancelled ->
                finishedCount.incrementAndGet()
                lastResult = authenticated to cancelled
            }
            dialog.mainDispatcher = { runnable -> runnable.run() }

            // User cancels dialog without capturing a new cookie.
            dialog.dismiss()

            assertEquals(1, finishedCount.get())
            assertEquals(false to true, lastResult)
            assertEquals("Committer must not run when user cancels before capture", 0, commitCalls.get())
            assertEquals("Rollbacker must not run when user cancels before capture", 0, rollbackCalls.get())
            assertEquals("oauth_token=existing-valid-account", store.readCookie("soundcloud"))
            assertEquals("existing-valid-refresh", store.readOAuthMetadata("soundcloud")?.refreshToken)
            assertEquals(
                "Cancelling login must not invalidate normal refresh generation of existing account",
                genBefore,
                manager.currentCredentialGenerationForTest(),
            )
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun midFlightCancelDuringProtectedWriteInvokesRollbackerAndInvalidatesSoundCloudRefresh() {
        val nowMs = 1_750_000_000_000L
        val policy = SourceProxyRegistry().get("soundcloud")!!
        val store = createSecretStore()
        val manager = SoundCloudOAuthManager(
            config = SoundCloudOAuthConfig(
                clientId = "test_sc_client_id",
                clientSecret = "test_sc_client_secret",
                redirectUri = SoundCloudOAuthConfig.DEFAULT_REDIRECT_URI,
            ),
            secretStore = store,
            pendingStorage = MapStorage(),
            clock = { nowMs },
        )
        val runtime = PluginBridgeRuntime()
        val coordinator = PluginSourceAuthCoordinator(
            runtime = runtime,
            sourceSecretStoreOverride = store,
            soundCloudOAuthManagerOverride = manager,
        )
        val host = FakeHostActivity()
        val mainQueue = ArrayDeque<Runnable>()
        val rollbackCalls = AtomicInteger(0)
        val finishedCount = AtomicInteger(0)
        var lastResult: Pair<Boolean, Boolean>? = null
        val genBefore = manager.currentCredentialGenerationForTest()

        try {
            val dialog = SourceWebViewLoginDialog(
                activity = host,
                policy = policy,
                secretStore = store,
                ioExecutor = DirectTestExecutor(),
                credentialCommitter = { sourceId, rawCookie ->
                    coordinator.commitWebLoginCredential(sourceId, rawCookie, store, manager)
                },
                credentialRollbacker = { sourceId ->
                    rollbackCalls.incrementAndGet()
                    coordinator.rollbackWebLoginCredential(sourceId, store, manager)
                },
            ) { authenticated, cancelled ->
                finishedCount.incrementAndGet()
                lastResult = authenticated to cancelled
            }
            dialog.mainDispatcher = { runnable -> mainQueue.addLast(runnable) }

            // Persist succeeds on IO thread, queueing finish(true, false) on main thread.
            dialog.persistCapturedCookie("oauth_token=transient-cancelled-cookie") {}
            assertEquals(1, mainQueue.size)
            assertEquals("oauth_token=transient-cancelled-cookie", store.readCookie("soundcloud"))

            // Dialog is cancelled before main thread settles authenticated -> triggers rollbacker.
            dialog.dismiss()

            assertEquals(1, finishedCount.get())
            assertEquals(false to true, lastResult)
            assertEquals("Rollbacker must run when cancel happens after write but before settle", 1, rollbackCalls.get())
            assertNull("Transient cookie must be rolled back", store.readCookie("soundcloud"))
            assertTrue(
                "credentialGeneration must have advanced across commit and rollback",
                manager.currentCredentialGenerationForTest() >= genBefore + 2L,
            )
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun clearAuthSessionCookiesAndClearDomainCookiesEmitSanitizedWarningsOnStoreFailures() {
        val warnings = mutableListOf<String>()

        // 1. SoundCloud clearAuthSessionCookies failure logs sourceId and exception class, never cookie values.
        val soundcloud = SourceProxyRegistry().get("soundcloud")!!
        val failingSoundCloudStore = object : LoginCookieStoreAdapter {
            override fun getCookie(url: String): String? = null
            override fun setCookie(url: String, value: String) = Unit
            override fun flush() {
                throw IllegalStateException("oauth_token=super_secret_sc_cookie")
            }
        }
        SourceWebLoginPolicy.clearAuthSessionCookies(
            policy = soundcloud,
            cookieStore = failingSoundCloudStore,
            warningLogger = { warnings.add(it) },
        )
        assertTrue(
            "Expected clearAuthSessionCookies warning log, got: $warnings",
            warnings.any {
                it.contains("clearAuthSessionCookies failed") &&
                    it.contains("source=soundcloud") &&
                    it.contains("IllegalStateException")
            },
        )
        assertFalse(
            "Warning log must not leak cookie value",
            warnings.any { it.contains("super_secret_sc_cookie") },
        )

        // 2. Non-SoundCloud clearAuthSessionCookies delegates warningLogger through clearPolicyCookies -> clearDomainCookies.
        warnings.clear()
        val bandcamp = SourceProxyRegistry().get("bandcamp")!!
        val failingBandcampStore = object : LoginCookieStoreAdapter {
            override fun getCookie(url: String): String? {
                throw SecurityException("identity=secret_bandcamp_cookie")
            }

            override fun setCookie(url: String, value: String) = Unit
            override fun flush() = Unit
        }
        SourceWebLoginPolicy.clearAuthSessionCookies(
            policy = bandcamp,
            cookieStore = failingBandcampStore,
            warningLogger = { warnings.add(it) },
        )
        assertTrue(
            "Expected clearDomainCookies warning log with host, got: $warnings",
            warnings.any {
                it.contains("clearDomainCookies failed") &&
                    it.contains("host=bandcamp.com") &&
                    it.contains("SecurityException")
            },
        )
        assertFalse(
            "Warning log must not leak cookie value",
            warnings.any { it.contains("secret_bandcamp_cookie") },
        )

        // 3. clearDomainCookies strips query parameters and only logs host.
        warnings.clear()
        SourceWebLoginPolicy.clearDomainCookies(
            domainUrl = "https://bandcamp.com/login?token=secret_query_param_123",
            cookieStore = failingBandcampStore,
            warningLogger = { warnings.add(it) },
        )
        assertTrue(warnings.any { it.contains("host=bandcamp.com") && it.contains("SecurityException") })
        assertFalse(warnings.any { it.contains("secret_query_param_123") })
    }
}
