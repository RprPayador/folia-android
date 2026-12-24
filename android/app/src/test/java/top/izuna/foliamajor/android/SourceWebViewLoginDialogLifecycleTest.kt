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
}
