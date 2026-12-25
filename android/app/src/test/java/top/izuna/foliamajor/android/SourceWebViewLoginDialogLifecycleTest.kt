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
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.TimeUnit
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
}
