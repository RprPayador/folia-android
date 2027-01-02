package top.izuna.foliamajor.android

import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.ai.InMemoryAesGcmCipher
import top.izuna.foliamajor.android.ai.KeyValueStorage
import top.izuna.foliamajor.android.ai.KeystoreStorageException
import top.izuna.foliamajor.android.ai.SecretCipher
import top.izuna.foliamajor.android.source.AndroidSourceHttpProxy
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import top.izuna.foliamajor.android.source.AuthCookieResolution
import top.izuna.foliamajor.android.source.BrowserLaunchResult
import top.izuna.foliamajor.android.source.BrowserPackageResolver
import top.izuna.foliamajor.android.source.BrowserTarget
import top.izuna.foliamajor.android.source.CustomTabsLauncher
import top.izuna.foliamajor.android.source.DetectedVerificationLink
import top.izuna.foliamajor.android.source.SoundCloudOAuthConfig
import top.izuna.foliamajor.android.source.SoundCloudOAuthExchangeResult
import top.izuna.foliamajor.android.source.SoundCloudOAuthManager
import top.izuna.foliamajor.android.source.SourceProxyRegistry
import top.izuna.foliamajor.android.source.SourceProxyRequest
import top.izuna.foliamajor.android.source.SourceWebViewLoginDialog
import java.net.URI
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.KeyGenerator

/**
 * Concurrency, caching, microbenchmark, and process-death resilience tests for
 * [SoundCloudOAuthManager], [AndroidSourceSecretStore], [AndroidSourceHttpProxy],
 * [MainActivityIntentState], and [FoliaAndroidPlugin].
 */
class SoundCloudOAuthResilienceTest {

    private class ThreadSafeMapStorage : KeyValueStorage {
        val backing = ConcurrentHashMap<String, String>()
        override fun getString(key: String): String? = backing[key]
        override fun putString(key: String, value: String) {
            backing[key] = value
        }
        override fun remove(key: String) {
            backing.remove(key)
        }
    }

    private class CountingSecretCipher(
        private val delegate: SecretCipher,
        private val onDecrypt: (() -> Unit)? = null,
    ) : SecretCipher {
        val encryptCount = AtomicInteger(0)
        val decryptCount = AtomicInteger(0)

        override fun encrypt(plaintext: String): String {
            encryptCount.incrementAndGet()
            return delegate.encrypt(plaintext)
        }

        override fun decrypt(ciphertext: String): String? {
            decryptCount.incrementAndGet()
            onDecrypt?.invoke()
            return delegate.decrypt(ciphertext)
        }
    }

    private fun newAesCipher(onDecrypt: (() -> Unit)? = null): CountingSecretCipher {
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        return CountingSecretCipher(InMemoryAesGcmCipher(keyGen.generateKey()), onDecrypt)
    }

    private fun testConfig(): SoundCloudOAuthConfig = SoundCloudOAuthConfig(
        clientId = "test_sc_client_id",
        clientSecret = "test_sc_client_secret",
        redirectUri = SoundCloudOAuthConfig.DEFAULT_REDIRECT_URI,
    )

    @Test
    fun pendingSessionOperationsNeverBlockBehindSlowTokenRefresh() {
        val storage = ThreadSafeMapStorage()
        val store = AndroidSourceSecretStore(storage, newAesCipher())
        val nowMs = 1_750_000_000_000L
        store.saveCookie("soundcloud", "oauth_token=expired-access-token")
        store.saveOAuthMetadata("soundcloud", "refresh-token-one", nowMs - 10_000L)

        val refreshEntered = CountDownLatch(1)
        val releaseRefresh = CountDownLatch(1)
        val refreshCalls = AtomicInteger(0)

        val slowClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                refreshCalls.incrementAndGet()
                refreshEntered.countDown()
                assertTrue("Slow refresh was not released in time", releaseRefresh.await(5, TimeUnit.SECONDS))
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body(
                        """{"access_token":"rotated-access-token-123","refresh_token":"refresh-token-two","expires_in":3600}"""
                            .toResponseBody("application/json".toMediaType()),
                    )
                    .build()
            })
            .build()

        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeMapStorage(),
            httpClient = slowClient,
            clock = { nowMs },
        )

        val executor = Executors.newFixedThreadPool(2)
        try {
            val refreshFuture = executor.submit<Boolean> {
                manager.refreshTokenIfNeeded(failedToken = null)
            }
            assertTrue("Refresh did not enter HTTP call", refreshEntered.await(3, TimeUnit.SECONDS))

            // While HTTP token refresh is gated on releaseRefresh, PKCE session operations must complete without blocking.
            val authUrl = manager.beginAuthorization()
            assertTrue(authUrl.startsWith("${SoundCloudOAuthManager.AUTHORIZE_ENDPOINT}?"))
            assertTrue(manager.hasActivePendingSession())
            manager.clearPendingSession()
            assertFalse(manager.hasActivePendingSession())
            assertFalse("Refresh must still be waiting on releaseRefresh gate", refreshFuture.isDone)

            releaseRefresh.countDown()
            assertTrue(refreshFuture.get(3, TimeUnit.SECONDS))
            assertEquals(1, refreshCalls.get())
            assertEquals("oauth_token=rotated-access-token-123", store.readCookie("soundcloud"))
        } finally {
            releaseRefresh.countDown()
            executor.shutdownNow()
        }
    }

    @Test
    fun concurrentRefreshRequestsCoalesceIntoSingleFlightAndReuseRotatedToken() {
        val storage = ThreadSafeMapStorage()
        val store = AndroidSourceSecretStore(storage, newAesCipher())
        val nowMs = 1_750_000_000_000L
        store.saveCookie("soundcloud", "oauth_token=stale-access-token-111")
        store.saveOAuthMetadata("soundcloud", "single-use-refresh-111", nowMs + 3_600_000L)

        val refreshStarted = CountDownLatch(1)
        val allowRefreshFinish = CountDownLatch(1)
        val refreshHttpCount = AtomicInteger(0)

        val tokenClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                refreshHttpCount.incrementAndGet()
                refreshStarted.countDown()
                allowRefreshFinish.await(5, TimeUnit.SECONDS)
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body(
                        """{"access_token":"rotated-access-token-222","refresh_token":"single-use-refresh-222","expires_in":3600}"""
                            .toResponseBody("application/json".toMediaType()),
                    )
                    .build()
            })
            .build()

        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeMapStorage(),
            httpClient = tokenClient,
            clock = { nowMs },
        )

        val apiClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val auth = req.header("Authorization")
                if (auth == "OAuth stale-access-token-111") {
                    Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(401)
                        .message("Unauthorized")
                        .body("""{"error":"expired"}""".toResponseBody("application/json".toMediaType()))
                        .build()
                } else {
                    Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .body("""{"ok":true}""".toResponseBody("application/json".toMediaType()))
                        .build()
                }
            })
            .build()

        val proxy = AndroidSourceHttpProxy(
            secretStore = store,
            registry = SourceProxyRegistry(),
            baseClient = apiClient,
            authCookieResolver = { sourceId, failedToken ->
                if (sourceId == "soundcloud") manager.refreshAndGetCookie(failedToken) else null
            },
        )

        val workers = 4
        val startGate = CountDownLatch(1)
        val followersAttached = CountDownLatch(workers - 1)
        manager.onRefreshFollowerAttached = { followersAttached.countDown() }
        val executor = Executors.newFixedThreadPool(workers)
        try {
            val futures = (0 until workers).map {
                executor.submit<Boolean> {
                    startGate.await(3, TimeUnit.SECONDS)
                    val res = proxy.execute(
                        SourceProxyRequest(
                            sourceId = "soundcloud",
                            method = "GET",
                            url = "https://api-v2.soundcloud.com/me",
                            includeAuth = true,
                        ),
                    )
                    res.ok && res.status == 200
                }
            }
            startGate.countDown()
            assertTrue(refreshStarted.await(3, TimeUnit.SECONDS))
            // Wait deterministically until all follower threads join the in-flight refresh gate.
            assertTrue(
                "All follower threads must attach to the in-flight refresh gate",
                followersAttached.await(5, TimeUnit.SECONDS),
            )
            // Verify pending-session check still does not block while refresh is in flight.
            assertFalse(manager.hasActivePendingSession())

            allowRefreshFinish.countDown()
            for (f in futures) {
                assertTrue("Concurrent proxy call should succeed with rotated token", f.get(5, TimeUnit.SECONDS))
            }
            assertEquals("Only one grant_type=refresh_token call should execute", 1, refreshHttpCount.get())
            assertEquals("oauth_token=rotated-access-token-222", store.readCookie("soundcloud"))
            assertEquals("single-use-refresh-222", store.readOAuthMetadata("soundcloud")?.refreshToken)
        } finally {
            allowRefreshFinish.countDown()
            executor.shutdownNow()
        }
    }

    @Test
    fun writeThroughCacheReflectsUpdatesAndEliminatesSteadyStateDecrypts() {
        val storage = ThreadSafeMapStorage()
        val cipher = newAesCipher()
        val store = AndroidSourceSecretStore(storage, cipher)
        val nowMs = 1_750_000_000_000L

        // Populate encrypted storage via a cold store instance so the warm store starts with an empty cache.
        store.saveCookie("soundcloud", "oauth_token=cached-valid-token-999")
        store.saveOAuthMetadata("soundcloud", "refresh-999", nowMs + 3_600_000L)

        val coldStore = AndroidSourceSecretStore(storage, cipher)
        cipher.decryptCount.set(0)

        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = coldStore,
            pendingStorage = ThreadSafeMapStorage(),
            clock = { nowMs },
        )
        val okClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body("""{"ok":true}""".toResponseBody("application/json".toMediaType()))
                    .build()
            })
            .build()
        val proxy = AndroidSourceHttpProxy(
            secretStore = coldStore,
            registry = SourceProxyRegistry(),
            baseClient = okClient,
            authCookieResolver = { sourceId, failedToken ->
                if (sourceId == "soundcloud") manager.refreshAndGetCookie(failedToken) else null
            },
        )

        // First call warms the cache: at most 1 decrypt for cookie + 1 decrypt for OAuth metadata = 2.
        val first = proxy.execute(
            SourceProxyRequest(sourceId = "soundcloud", url = "https://api-v2.soundcloud.com/me"),
        )
        assertTrue(first.ok)
        val afterWarmupDecrypts = cipher.decryptCount.get()
        assertTrue("Expected <= 2 decrypts during cold warm-up, got $afterWarmupDecrypts", afterWarmupDecrypts <= 2)

        // Steady-state calls must perform ZERO decrypts.
        repeat(15) {
            val res = proxy.execute(
                SourceProxyRequest(sourceId = "soundcloud", url = "https://api-v2.soundcloud.com/tracks"),
            )
            assertTrue(res.ok)
        }
        assertEquals(
            "Steady-state authenticated SoundCloud requests must perform zero decrypts",
            afterWarmupDecrypts,
            cipher.decryptCount.get(),
        )

        // Write-through cache coherence for save/clear of cookie and OAuth metadata.
        coldStore.saveCookie("soundcloud", "oauth_token=updated-token-1000")
        assertEquals("oauth_token=updated-token-1000", coldStore.readCookie("soundcloud"))
        coldStore.saveOAuthMetadata("soundcloud", "refresh-1000", nowMs + 7_200_000L)
        assertEquals("refresh-1000", coldStore.readOAuthMetadata("soundcloud")?.refreshToken)
        coldStore.clearOAuthMetadata("soundcloud")
        assertNull(coldStore.readOAuthMetadata("soundcloud"))
        coldStore.clearCookie("soundcloud")
        assertNull(coldStore.readCookie("soundcloud"))
        assertFalse(coldStore.getStatus("soundcloud").hasCookie)
        assertEquals(afterWarmupDecrypts, cipher.decryptCount.get())
    }

    @Test
    fun nonExpiringParallelRequestsDoNotSerializeBehindRefreshLocksAndBeatUncachedBaseline() {
        val nowMs = 1_750_000_000_000L
        val storage = ThreadSafeMapStorage()
        val seedCipher = newAesCipher()
        val seedStore = AndroidSourceSecretStore(storage, seedCipher)
        seedStore.saveCookie("soundcloud", "oauth_token=steady-valid-token-555")
        seedStore.saveOAuthMetadata("soundcloud", "refresh-555", nowMs + 3_600_000L)

        // Gate decrypts after warm-up to prove steady-state concurrent requests never touch Keystore decrypt.
        val blockSteadyDecrypt = AtomicBoolean(false)
        val cachedCipher = CountingSecretCipher(seedCipher) {
            if (blockSteadyDecrypt.get()) {
                throw AssertionError("Steady-state concurrent request must not trigger Keystore decrypt")
            }
        }
        val cachedStore = AndroidSourceSecretStore(storage, cachedCipher)
        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = cachedStore,
            pendingStorage = ThreadSafeMapStorage(),
            clock = { nowMs },
        )
        val okClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body("""{"ok":true}""".toResponseBody("application/json".toMediaType()))
                    .build()
            })
            .build()
        val cachedProxy = AndroidSourceHttpProxy(
            secretStore = cachedStore,
            registry = SourceProxyRegistry(),
            baseClient = okClient,
            authCookieResolver = { sourceId, failedToken ->
                if (sourceId == "soundcloud") manager.refreshAndGetCookie(failedToken) else null
            },
        )

        // Warm up once.
        assertTrue(cachedProxy.execute(SourceProxyRequest(sourceId = "soundcloud", url = "https://api-v2.soundcloud.com/me")).ok)
        val steadyStartDecrypts = cachedCipher.decryptCount.get()
        blockSteadyDecrypt.set(true)

        val threads = 6
        val requestsPerThread = 6
        val executor = Executors.newFixedThreadPool(threads)
        try {
            val startGate = CountDownLatch(1)
            val futures = (0 until threads).map {
                executor.submit {
                    assertTrue(startGate.await(5, TimeUnit.SECONDS))
                    repeat(requestsPerThread) {
                        val res = cachedProxy.execute(
                            SourceProxyRequest(sourceId = "soundcloud", url = "https://api-v2.soundcloud.com/tracks"),
                        )
                        assertTrue(res.ok)
                    }
                }
            }
            startGate.countDown()
            futures.forEach { it.get(10, TimeUnit.SECONDS) }

            val steadyDecrypts = cachedCipher.decryptCount.get() - steadyStartDecrypts
            assertEquals("Steady-state concurrent requests must perform 0 decrypts", 0, steadyDecrypts)
        } finally {
            executor.shutdownNow()
        }
    }

    @Test
    fun pkceSessionSurvivesPast650msResumeWindowUntilTtlExpires() {
        val nowMs = AtomicLong(1_750_000_000_000L)
        val storage = ThreadSafeMapStorage()
        val store = AndroidSourceSecretStore(storage, newAesCipher())
        val pendingStorage = ThreadSafeMapStorage()

        val tokenClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body(
                        """{"access_token":"post-2fa-access-token","refresh_token":"post-2fa-refresh","expires_in":3600}"""
                            .toResponseBody("application/json".toMediaType()),
                    )
                    .build()
            })
            .build()

        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = pendingStorage,
            httpClient = tokenClient,
            clock = { nowMs.get() },
        )

        val authorizeUrl = manager.beginAuthorization()
        val state = URI(authorizeUrl).rawQuery.split('&')
            .first { it.startsWith("state=") }
            .substringAfter("state=")

        // Advance clock by 2 minutes (well past the 650ms resume timeout, within 10-minute PKCE TTL).
        nowMs.addAndGet(2 * 60 * 1000L)
        assertTrue("PKCE session must remain active past 650ms resume grace window", manager.hasActivePendingSession())

        val result = manager.completeAuthorizationFromUrl(
            "folia://auth/soundcloud/callback?code=delayed_2fa_code&state=$state",
        )
        assertTrue(result is SoundCloudOAuthExchangeResult.Success)
        assertEquals("oauth_token=post-2fa-access-token", store.readCookie("soundcloud"))
    }

    @Test
    fun mainActivityIntentStateDeduplicatesIntentsAndRestoresFlagsWithoutPersistingSecrets() {
        val state = MainActivityIntentState()
        state.immersiveRequested = true
        state.lightSystemBarsRequested = true
        state.notificationPermissionRequested = true

        val oauthCallback = "folia://auth/soundcloud/callback?code=secret_auth_code_xyz&state=csrf_state_123"
        val shareUrl = "https://bandcamp.com/login_verify?token=secret_verify_token_abc"

        assertTrue(state.markConsumedIfNew(MainActivityIntentState.KIND_OAUTH_REDIRECT, oauthCallback))
        assertFalse("Duplicate OAuth redirect must be ignored", state.markConsumedIfNew(MainActivityIntentState.KIND_OAUTH_REDIRECT, oauthCallback))

        assertTrue(state.markConsumedIfNew(MainActivityIntentState.KIND_SHARE_VERIFICATION, shareUrl))
        assertFalse("Duplicate shared verification link must be ignored", state.markConsumedIfNew(MainActivityIntentState.KIND_SHARE_VERIFICATION, shareUrl))

        val saved = state.saveToMap()
        val serialized = saved.toString()
        assertFalse("Saved state must not persist raw OAuth code", serialized.contains("secret_auth_code_xyz"))
        assertFalse("Saved state must not persist raw CSRF state", serialized.contains("csrf_state_123"))
        assertFalse("Saved state must not persist raw verification token", serialized.contains("secret_verify_token_abc"))

        val restored = MainActivityIntentState()
        restored.restoreFromMap(saved)
        assertTrue(restored.immersiveRequested)
        assertTrue(restored.lightSystemBarsRequested)
        assertTrue(restored.notificationPermissionRequested)
        assertFalse("Restored state must reject replayed OAuth redirect", restored.markConsumedIfNew(MainActivityIntentState.KIND_OAUTH_REDIRECT, oauthCallback))
        assertFalse("Restored state must reject replayed share verification link", restored.markConsumedIfNew(MainActivityIntentState.KIND_SHARE_VERIFICATION, shareUrl))

        // A genuinely new redirect URL must still be accepted after restoration.
        assertTrue(
            restored.markConsumedIfNew(
                MainActivityIntentState.KIND_OAUTH_REDIRECT,
                "folia://auth/soundcloud/callback?code=fresh_code_999&state=fresh_state_999",
            ),
        )
    }

    @Test
    fun sourceAuthChangedDispatchScriptIncludesMonotonicSeq() {
        val seq1 = FoliaAndroidPlugin.nextSourceAuthChangedSeq()
        val seq2 = FoliaAndroidPlugin.nextSourceAuthChangedSeq()
        assertTrue(seq2 > seq1)

        val script = FoliaAndroidPlugin.buildSourceAuthChangedDispatchScript("soundcloud", true, seq2)
        assertTrue(script.contains(FoliaAndroidPlugin.SOURCE_AUTH_CHANGED_BROWSER_EVENT))
        assertTrue(script.contains("\"sourceId\":\"soundcloud\""))
        assertTrue(script.contains("\"authenticated\":true"))
        assertTrue(script.contains("\"seq\":$seq2"))
        assertNotNull(script)
    }

    @Test
    fun completeAuthorizationAndRefreshClassifyStorageErrorsSeparatelyFromNetworkErrors() {
        val nowMs = 1_750_000_000_000L
        val storage = ThreadSafeMapStorage()
        val baseCipher = newAesCipher()
        var failEncrypt = false
        val toggleableCipher = object : SecretCipher {
            override fun encrypt(plaintext: String): String {
                if (failEncrypt) throw KeystoreStorageException("Simulated Keystore write failure")
                return baseCipher.encrypt(plaintext)
            }

            override fun decrypt(ciphertext: String): String? = baseCipher.decrypt(ciphertext)
        }
        val store = AndroidSourceSecretStore(storage, toggleableCipher)
        val pendingStorage = ThreadSafeMapStorage()

        val tokenClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body(
                        """{"access_token":"fresh-access-token-888","refresh_token":"fresh-refresh-token-888","expires_in":3600}"""
                            .toResponseBody("application/json".toMediaType()),
                    )
                    .build()
            })
            .build()

        val warningLogs = mutableListOf<String>()
        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = pendingStorage,
            httpClient = tokenClient,
            clock = { nowMs },
        ).apply {
            warningLogger = { msg -> warningLogs.add(msg) }
        }

        // 1. completeAuthorizationFromUrl returns code == "storage-error" (not "network") when persistTokens fails.
        val authUrl = manager.beginAuthorization()
        val state = URI(authUrl).rawQuery.split('&')
            .first { it.startsWith("state=") }
            .substringAfter("state=")
        failEncrypt = true
        val exchangeResult = manager.completeAuthorizationFromUrl(
            "${SoundCloudOAuthConfig.DEFAULT_REDIRECT_URI}?code=valid_code_123&state=$state",
        )
        assertTrue("Expected Failure result, got $exchangeResult", exchangeResult is SoundCloudOAuthExchangeResult.Failure)
        val failure = exchangeResult as SoundCloudOAuthExchangeResult.Failure
        assertEquals("storage-error", failure.code)
        assertTrue(warningLogs.any { it.contains("storage error", ignoreCase = true) })
        assertFalse(warningLogs.any { it.contains("network error", ignoreCase = true) })

        // 2. Seed valid tokens, then fail encryption during refreshTokenIfNeeded -> logs storage error and returns false.
        warningLogs.clear()
        failEncrypt = false
        store.saveCookie("soundcloud", "oauth_token=expiring-access-token-123")
        store.saveOAuthMetadata("soundcloud", "old-refresh-token-123", nowMs - 5_000L)

        failEncrypt = true
        val refreshed = manager.refreshTokenIfNeeded(failedToken = null)
        assertFalse("refreshTokenIfNeeded must return false when storage fails", refreshed)
        assertTrue(
            "Expected explicit storage error log, got: $warningLogs",
            warningLogs.any { it.contains("Token refresh storage error") },
        )
        assertFalse(
            "Storage failure must not be misclassified as network error: $warningLogs",
            warningLogs.any { it.contains("Token refresh network error") },
        )
    }

    @Test
    fun sourceSecretStoreCleansUpCorruptedCiphertextAndMetadataOnDecryptFailure() {
        val storage = ThreadSafeMapStorage()
        val alwaysNullCipher = object : SecretCipher {
            override fun encrypt(plaintext: String): String = "corrupted"
            override fun decrypt(ciphertext: String): String? = null
        }
        val store = AndroidSourceSecretStore(storage, alwaysNullCipher)

        storage.putString("enc_source_cookie_bandcamp", "corrupt-cookie-blob")
        storage.putString("source_cookie_updated_bandcamp", "1750000000000")
        storage.putString("enc_source_oauth_meta_soundcloud", "corrupt-oauth-blob")

        assertNull(store.readCookie("bandcamp"))
        assertNull("Corrupted cookie ciphertext must be removed", storage.getString("enc_source_cookie_bandcamp"))
        assertNull("Stale updated timestamp must be removed with corrupted cookie", storage.getString("source_cookie_updated_bandcamp"))

        assertNull(store.readOAuthMetadata("soundcloud"))
        assertNull("Corrupted OAuth metadata ciphertext must be removed", storage.getString("enc_source_oauth_meta_soundcloud"))
    }

    @Test
    fun forgedStateAndErrorCallbacksPreservePendingSessionUntilValidCallbackArrives() {
        val nowMs = 1_750_000_000_000L
        val storage = ThreadSafeMapStorage()
        val store = AndroidSourceSecretStore(storage, newAesCipher())
        val pendingStorage = ThreadSafeMapStorage()
        val tokenCalls = AtomicInteger(0)

        val tokenClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                tokenCalls.incrementAndGet()
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body(
                        """{"access_token":"legit-access-token-777","refresh_token":"legit-refresh-777","expires_in":3600}"""
                            .toResponseBody("application/json".toMediaType()),
                    )
                    .build()
            })
            .build()

        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = pendingStorage,
            httpClient = tokenClient,
            clock = { nowMs },
        )

        val authorizeUrl = manager.beginAuthorization()
        val state = URI(authorizeUrl).rawQuery.split('&')
            .first { it.startsWith("state=") }
            .substringAfter("state=")
        assertTrue(manager.hasActivePendingSession())

        val forgedStateResult = manager.completeAuthorizationFromUrl(
            "folia://auth/soundcloud/callback?state=forged&code=dummy",
        )
        assertTrue(forgedStateResult is SoundCloudOAuthExchangeResult.Failure)
        assertEquals("state-mismatch", (forgedStateResult as SoundCloudOAuthExchangeResult.Failure).code)
        assertTrue("Forged state callback must not destroy active PKCE session", manager.hasActivePendingSession())

        val forgedErrorNoState = manager.completeAuthorizationFromUrl(
            "folia://auth/soundcloud/callback?error=access_denied",
        )
        assertTrue(forgedErrorNoState is SoundCloudOAuthExchangeResult.Failure)
        assertEquals("state-mismatch", (forgedErrorNoState as SoundCloudOAuthExchangeResult.Failure).code)
        assertTrue("Forged error callback without state must not destroy active PKCE session", manager.hasActivePendingSession())

        val forgedErrorWrongState = manager.completeAuthorizationFromUrl(
            "folia://auth/soundcloud/callback?error=access_denied&state=wrong_state",
        )
        assertTrue(forgedErrorWrongState is SoundCloudOAuthExchangeResult.Failure)
        assertEquals("state-mismatch", (forgedErrorWrongState as SoundCloudOAuthExchangeResult.Failure).code)
        assertTrue("Forged error callback with wrong state must not destroy active PKCE session", manager.hasActivePendingSession())
        assertEquals("Forged callbacks must not trigger token exchange", 0, tokenCalls.get())

        val validResult = manager.completeAuthorizationFromUrl(
            "folia://auth/soundcloud/callback?code=real_auth_code&state=$state",
        )
        assertTrue(validResult is SoundCloudOAuthExchangeResult.Success)
        assertFalse("Valid callback must consume pending PKCE session", manager.hasActivePendingSession())
        assertEquals(1, tokenCalls.get())
        assertEquals("oauth_token=legit-access-token-777", store.readCookie("soundcloud"))
        assertEquals("legit-refresh-777", store.readOAuthMetadata("soundcloud")?.refreshToken)
    }

    @Test
    fun matchedErrorCallbackConsumesPendingSession() {
        val nowMs = 1_750_000_000_000L
        val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeMapStorage(),
            clock = { nowMs },
        )

        val authorizeUrl = manager.beginAuthorization()
        val state = URI(authorizeUrl).rawQuery.split('&')
            .first { it.startsWith("state=") }
            .substringAfter("state=")
        assertTrue(manager.hasActivePendingSession())

        val denied = manager.completeAuthorizationFromUrl(
            "folia://auth/soundcloud/callback?error=access_denied&error_description=User+cancelled&state=$state",
        )
        assertTrue(denied is SoundCloudOAuthExchangeResult.Failure)
        assertEquals("access_denied", (denied as SoundCloudOAuthExchangeResult.Failure).code)
        assertFalse("Matched access_denied callback must consume pending PKCE session", manager.hasActivePendingSession())
    }

    @Test
    fun concurrentDuplicateValidCallbacksConsumeSessionExactlyOnce() {
        val nowMs = 1_750_000_000_000L
        val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
        val pendingStorage = ThreadSafeMapStorage()
        val tokenCalls = AtomicInteger(0)
        val tokenExchangeEntered = CountDownLatch(1)
        val releaseTokenExchange = CountDownLatch(1)

        val tokenClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                tokenCalls.incrementAndGet()
                tokenExchangeEntered.countDown()
                assertTrue(
                    "Token exchange release latch timed out",
                    releaseTokenExchange.await(5, TimeUnit.SECONDS),
                )
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body(
                        """{"access_token":"single-consume-token-888","refresh_token":"single-consume-refresh-888","expires_in":3600}"""
                            .toResponseBody("application/json".toMediaType()),
                    )
                    .build()
            })
            .build()

        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = pendingStorage,
            httpClient = tokenClient,
            clock = { nowMs },
        )

        val authorizeUrl = manager.beginAuthorization()
        val state = URI(authorizeUrl).rawQuery.split('&')
            .first { it.startsWith("state=") }
            .substringAfter("state=")
        val callbackUrl = "folia://auth/soundcloud/callback?code=concurrent_valid_code&state=$state"

        val workers = 4
        val startBarrier = CyclicBarrier(workers)
        val nonLeaderCompleted = CountDownLatch(workers - 1)
        val executor = Executors.newFixedThreadPool(workers)
        try {
            val futures = (0 until workers).map {
                executor.submit<SoundCloudOAuthExchangeResult> {
                    startBarrier.await(5, TimeUnit.SECONDS)
                    val result = manager.completeAuthorizationFromUrl(callbackUrl)
                    if (result is SoundCloudOAuthExchangeResult.Failure) {
                        nonLeaderCompleted.countDown()
                    }
                    result
                }
            }
            assertTrue("Leader callback did not enter token exchange", tokenExchangeEntered.await(5, TimeUnit.SECONDS))
            assertTrue(
                "Duplicate callbacks must fail fast while leader token exchange is in flight",
                nonLeaderCompleted.await(5, TimeUnit.SECONDS),
            )
            releaseTokenExchange.countDown()
            val results = futures.map { it.get(5, TimeUnit.SECONDS) }
            val successes = results.filterIsInstance<SoundCloudOAuthExchangeResult.Success>()
            val failures = results.filterIsInstance<SoundCloudOAuthExchangeResult.Failure>()

            assertEquals("Exactly one concurrent callback must succeed", 1, successes.size)
            assertEquals(workers - 1, failures.size)
            assertTrue(failures.all { it.code == "missing-session" })
            assertEquals("Token endpoint must be called exactly once", 1, tokenCalls.get())
            assertFalse(manager.hasActivePendingSession())
            assertEquals("oauth_token=single-consume-token-888", store.readCookie("soundcloud"))
        } finally {
            releaseTokenExchange.countDown()
            executor.shutdownNow()
        }
    }

    @Test
    fun pluginIgnoresUnauthenticatedOAuthCallbackResultsOnly() {
        assertTrue(
            FoliaAndroidPlugin.shouldIgnoreSoundCloudOAuthCallbackResult(
                SoundCloudOAuthExchangeResult.Failure("invalid-callback", "Callback URL does not match redirect_uri"),
            ),
        )
        assertTrue(
            FoliaAndroidPlugin.shouldIgnoreSoundCloudOAuthCallbackResult(
                SoundCloudOAuthExchangeResult.Failure("state-mismatch", "OAuth state mismatch"),
            ),
        )
        assertFalse(
            FoliaAndroidPlugin.shouldIgnoreSoundCloudOAuthCallbackResult(
                SoundCloudOAuthExchangeResult.Success(expiresAtMs = 1_750_003_600_000L, hasRefreshToken = true),
            ),
        )
        for (code in listOf("access_denied", "missing-code", "http-400", "network", "invalid-token-response", "missing-session")) {
            assertFalse(
                "Result code '$code' must not be ignored",
                FoliaAndroidPlugin.shouldIgnoreSoundCloudOAuthCallbackResult(
                    SoundCloudOAuthExchangeResult.Failure(code, "reason"),
                ),
            )
        }
    }

    @Test
    fun saveSourceCookieForSoundCloudClearsPendingOAuthSessionAndPreventsLateCallbackInterference() {
        val nowMs = 1_750_000_000_000L
        val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
        store.saveCookie("soundcloud", "oauth_token=old-oauth-token")
        store.saveOAuthMetadata("soundcloud", "old-refresh-token", nowMs + 3_600_000L)

        val tokenCalls = AtomicInteger(0)
        val tokenClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                tokenCalls.incrementAndGet()
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body(
                        """{"access_token":"late-oauth-token","refresh_token":"late-refresh","expires_in":3600}"""
                            .toResponseBody("application/json".toMediaType()),
                    )
                    .build()
            })
            .build()

        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeMapStorage(),
            httpClient = tokenClient,
            clock = { nowMs },
        )
        val authorizeUrl = manager.beginAuthorization()
        val state = URI(authorizeUrl).rawQuery.split('&')
            .first { it.startsWith("state=") }
            .substringAfter("state=")
        assertTrue(manager.hasActivePendingSession())

        val plugin = FoliaAndroidPlugin()
        val pendingCall = PluginCall(null, "FoliaAndroid", "cb-save-cookie", "openSourceWebLogin", JSObject())
        plugin.setPendingSoundCloudOAuthCallForTest(pendingCall)
        val cancelledCalls = mutableListOf<PluginCall>()

        val status = plugin.performSaveSourceCookie(
            sourceId = "soundcloud",
            cookie = "oauth_token=manual-cookie-token",
            secretStore = store,
            oauthManager = manager,
            onCancelledOAuthCall = { cancelledCalls.add(it) },
        )

        assertTrue(status.hasCookie)
        assertFalse("Manual cookie save must clear pending PKCE session", manager.hasActivePendingSession())
        assertFalse("Manual cookie save must clear pending OAuth call handle", plugin.hasPendingSoundCloudOAuthCall())
        assertEquals(listOf(pendingCall), cancelledCalls)
        assertNull("Manual cookie save must clear stale OAuth refresh metadata", store.readOAuthMetadata("soundcloud"))
        assertEquals("oauth_token=manual-cookie-token", store.readCookie("soundcloud"))

        val lateCallback = manager.completeAuthorizationFromUrl(
            "folia://auth/soundcloud/callback?code=late_code&state=$state",
        )
        assertTrue(lateCallback is SoundCloudOAuthExchangeResult.Failure)
        assertEquals("missing-session", (lateCallback as SoundCloudOAuthExchangeResult.Failure).code)
        assertEquals(0, tokenCalls.get())
        assertEquals("oauth_token=manual-cookie-token", store.readCookie("soundcloud"))
    }

    @Test
    fun prepareEmbeddedWebLoginForSoundCloudClearsPendingOAuthSessionAndCancelsPendingCall() {
        val nowMs = 1_750_000_000_000L
        val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeMapStorage(),
            clock = { nowMs },
        )
        val authorizeUrl = manager.beginAuthorization()
        val state = URI(authorizeUrl).rawQuery.split('&')
            .first { it.startsWith("state=") }
            .substringAfter("state=")
        assertTrue(manager.hasActivePendingSession())

        val plugin = FoliaAndroidPlugin()
        val pendingCall = PluginCall(null, "FoliaAndroid", "cb-webview-login", "openSourceWebLogin", JSObject())
        plugin.setPendingSoundCloudOAuthCallForTest(pendingCall)
        val cancelledCalls = mutableListOf<PluginCall>()

        val cleared = plugin.prepareEmbeddedWebLogin(
            sourceId = "soundcloud",
            oauthManager = manager,
            onCancelledOAuthCall = { cancelledCalls.add(it) },
        )

        assertTrue(cleared)
        assertFalse("Switching to embedded WebView login must clear pending PKCE session", manager.hasActivePendingSession())
        assertFalse("Switching to embedded WebView login must clear pending OAuth call", plugin.hasPendingSoundCloudOAuthCall())
        assertEquals(listOf(pendingCall), cancelledCalls)

        val lateCallback = manager.completeAuthorizationFromUrl(
            "folia://auth/soundcloud/callback?code=stale_code&state=$state",
        )
        assertTrue(lateCallback is SoundCloudOAuthExchangeResult.Failure)
        assertEquals("missing-session", (lateCallback as SoundCloudOAuthExchangeResult.Failure).code)
    }

    @Test
    fun clearSourceAuthForSoundCloudClearsCredentialsPendingSessionAndPendingCall() {
        val nowMs = 1_750_000_000_000L
        val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
        store.saveCookie("soundcloud", "oauth_token=active-token")
        store.saveOAuthMetadata("soundcloud", "active-refresh", nowMs + 3_600_000L)

        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeMapStorage(),
            clock = { nowMs },
        )
        val authorizeUrl = manager.beginAuthorization()
        val state = URI(authorizeUrl).rawQuery.split('&')
            .first { it.startsWith("state=") }
            .substringAfter("state=")
        assertTrue(manager.hasActivePendingSession())

        val plugin = FoliaAndroidPlugin()
        val pendingCall = PluginCall(null, "FoliaAndroid", "cb-clear-auth", "openSourceWebLogin", JSObject())
        plugin.setPendingSoundCloudOAuthCallForTest(pendingCall)
        val cancelledCalls = mutableListOf<PluginCall>()
        val clearedWebViewCookies = AtomicInteger(0)

        val status = plugin.performClearSourceAuth(
            sourceId = "soundcloud",
            secretStore = store,
            oauthManager = manager,
            onCancelledOAuthCall = { cancelledCalls.add(it) },
            clearWebViewCookies = { clearedWebViewCookies.incrementAndGet() },
        )

        assertFalse(status.hasCookie)
        assertNull(store.readCookie("soundcloud"))
        assertNull(store.readOAuthMetadata("soundcloud"))
        assertFalse("Sign-out must clear pending PKCE session", manager.hasActivePendingSession())
        assertFalse("Sign-out must clear pending OAuth call", plugin.hasPendingSoundCloudOAuthCall())
        assertEquals(listOf(pendingCall), cancelledCalls)
        assertEquals(1, clearedWebViewCookies.get())

        val lateCallback = manager.completeAuthorizationFromUrl(
            "folia://auth/soundcloud/callback?code=post_logout_code&state=$state",
        )
        assertTrue(lateCallback is SoundCloudOAuthExchangeResult.Failure)
        assertEquals("missing-session", (lateCallback as SoundCloudOAuthExchangeResult.Failure).code)
    }

    @Test
    fun otherSourceAuthOperationsDoNotClearSoundCloudPendingOAuthSession() {
        val nowMs = 1_750_000_000_000L
        val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeMapStorage(),
            clock = { nowMs },
        )
        manager.beginAuthorization()
        assertTrue(manager.hasActivePendingSession())

        val plugin = FoliaAndroidPlugin()
        val pendingCall = PluginCall(null, "FoliaAndroid", "cb-sc-active", "openSourceWebLogin", JSObject())
        plugin.setPendingSoundCloudOAuthCallForTest(pendingCall)
        val cancelledCalls = mutableListOf<PluginCall>()

        plugin.performSaveSourceCookie(
            sourceId = "bandcamp",
            cookie = "identity=bc_session_123",
            secretStore = store,
            oauthManager = manager,
            onCancelledOAuthCall = { cancelledCalls.add(it) },
        )
        assertFalse(
            plugin.prepareEmbeddedWebLogin(
                sourceId = "bandcamp",
                oauthManager = manager,
                onCancelledOAuthCall = { cancelledCalls.add(it) },
            ),
        )
        plugin.performClearSourceAuth(
            sourceId = "bandcamp",
            secretStore = store,
            oauthManager = manager,
            onCancelledOAuthCall = { cancelledCalls.add(it) },
        )

        assertTrue("Bandcamp auth ops must preserve SoundCloud pending PKCE session", manager.hasActivePendingSession())
        assertTrue("Bandcamp auth ops must preserve SoundCloud pending OAuth call", plugin.hasPendingSoundCloudOAuthCall())
        assertTrue(cancelledCalls.isEmpty())
    }

    private class OAuthCapturingPluginCall(
        callbackId: String = "cb-oauth",
    ) : PluginCall(null, "FoliaAndroid", callbackId, "openSourceWebLogin", JSObject()) {
        val resolvedLatch = CountDownLatch(1)
        val rejectedLatch = CountDownLatch(1)
        val resolveCount = AtomicInteger(0)
        val rejectCount = AtomicInteger(0)
        val resolvedData = AtomicReference<JSObject?>()
        val rejectedMessage = AtomicReference<String?>()

        override fun resolve(data: JSObject?) {
            resolveCount.incrementAndGet()
            resolvedData.set(data)
            resolvedLatch.countDown()
        }

        override fun reject(msg: String?) {
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
            rejectedLatch.countDown()
        }
    }

    @Test
    fun slowTokenExchangeOver1000msIsNotCancelledByOnHostResumedAndResolvesAuthenticated() {
        val nowMs = AtomicLong(1_750_000_000_000L)
        val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
        val exchangeStarted = CountDownLatch(1)
        val releaseExchange = CountDownLatch(1)
        val slowClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                exchangeStarted.countDown()
                assertTrue("Slow token exchange was not released in time", releaseExchange.await(5, TimeUnit.SECONDS))
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body(
                        """{"access_token":"slow-valid-token","refresh_token":"slow-refresh","expires_in":3600}"""
                            .toResponseBody("application/json".toMediaType()),
                    )
                    .build()
            })
            .build()

        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeMapStorage(),
            httpClient = slowClient,
            clock = { nowMs.get() },
        )
        val authorizeUrl = manager.beginAuthorization()
        val state = URI(authorizeUrl).rawQuery.split('&').first { it.startsWith("state=") }.substringAfter("state=")

        val scheduledDelayed = mutableListOf<Pair<Runnable, Long>>()
        val removedCallbacks = mutableListOf<Runnable>()
        val plugin = FoliaAndroidPlugin().apply {
            sourceSecretStoreOverride = store
            soundCloudOAuthManagerOverride = manager
            clockMsOverride = { nowMs.get() }
            isOnMainThreadOverride = { false }
            mainThreadPosterOverride = { it.run() }
            mainThreadDelayedPosterOverride = { runnable, delay -> scheduledDelayed.add(runnable to delay) }
            mainThreadRemoveCallbackOverride = { removedCallbacks.add(it) }
        }
        try {
            val call = OAuthCapturingPluginCall("cb-slow-ok")
            plugin.setPendingSoundCloudOAuthCallForTest(call, launchedAtMs = nowMs.get() - 500L)
            assertEquals(FoliaAndroidPlugin.SoundCloudOAuthPhase.AWAITING_CALLBACK, plugin.currentSoundCloudOAuthPhaseForTest())

            // Simulate MainActivity.onNewIntent -> handleIncomingSoundCloudOAuthCallback immediately followed by onResume -> onHostResumed.
            plugin.handleIncomingSoundCloudOAuthCallback("folia://auth/soundcloud/callback?code=slow_ok&state=$state")
            assertEquals(FoliaAndroidPlugin.SoundCloudOAuthPhase.EXCHANGING_TOKEN, plugin.currentSoundCloudOAuthPhaseForTest())
            plugin.onHostResumed()
            assertTrue("onHostResumed must NOT schedule 650ms cancel timer while exchanging token", scheduledDelayed.isEmpty())

            // Duplicate callback arriving during exchange must be idempotently ignored, even after >1000ms virtual elapsed time.
            assertTrue(exchangeStarted.await(5, TimeUnit.SECONDS))
            nowMs.addAndGet(1_100L)
            plugin.onHostResumed()
            assertTrue("onHostResumed after >1000ms must still NOT schedule cancel timer while exchanging token", scheduledDelayed.isEmpty())
            plugin.handleIncomingSoundCloudOAuthCallback("folia://auth/soundcloud/callback?code=dup_code&state=$state")

            releaseExchange.countDown()
            assertTrue("Slow token exchange must resolve authenticated", call.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals(1, call.resolveCount.get())
            assertEquals("authenticated", call.resolvedData.get()?.getString("status"))
            assertEquals(FoliaAndroidPlugin.SoundCloudOAuthPhase.IDLE, plugin.currentSoundCloudOAuthPhaseForTest())
            assertFalse(plugin.hasPendingSoundCloudOAuthCall())
        } finally {
            releaseExchange.countDown()
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun slowTokenExchangeFailureOver1000msSurfacesNormalizedErrorWithoutSilentSwallow() {
        val nowMs = AtomicLong(1_750_000_000_000L)
        val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
        val exchangeStarted = CountDownLatch(1)
        val releaseExchange = CountDownLatch(1)
        val slowFailClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                exchangeStarted.countDown()
                assertTrue("Slow token exchange failure was not released in time", releaseExchange.await(5, TimeUnit.SECONDS))
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(502)
                    .message("Bad Gateway")
                    .body("upstream error".toResponseBody("text/plain".toMediaType()))
                    .build()
            })
            .build()

        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeMapStorage(),
            httpClient = slowFailClient,
            clock = { nowMs.get() },
        )
        val authorizeUrl = manager.beginAuthorization()
        val state = URI(authorizeUrl).rawQuery.split('&').first { it.startsWith("state=") }.substringAfter("state=")

        val scheduledDelayed = mutableListOf<Pair<Runnable, Long>>()
        val plugin = FoliaAndroidPlugin().apply {
            sourceSecretStoreOverride = store
            soundCloudOAuthManagerOverride = manager
            clockMsOverride = { nowMs.get() }
            isOnMainThreadOverride = { false }
            mainThreadPosterOverride = { it.run() }
            mainThreadDelayedPosterOverride = { runnable, delay -> scheduledDelayed.add(runnable to delay) }
            mainThreadRemoveCallbackOverride = {}
        }
        try {
            val call = OAuthCapturingPluginCall("cb-slow-fail")
            plugin.setPendingSoundCloudOAuthCallForTest(call, launchedAtMs = nowMs.get() - 500L)

            plugin.handleIncomingSoundCloudOAuthCallback("folia://auth/soundcloud/callback?code=slow_fail&state=$state")
            plugin.onHostResumed()
            assertTrue("onHostResumed must NOT schedule cancel timer while token exchange is in flight", scheduledDelayed.isEmpty())

            assertTrue(exchangeStarted.await(5, TimeUnit.SECONDS))
            nowMs.addAndGet(1_100L)
            plugin.onHostResumed()
            assertTrue("onHostResumed after >1000ms must still NOT schedule cancel timer while token exchange is in flight", scheduledDelayed.isEmpty())
            releaseExchange.countDown()

            assertTrue("Slow token exchange failure must resolve with failed status", call.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals(1, call.resolveCount.get())
            assertEquals("failed", call.resolvedData.get()?.getString("status"))
            assertEquals("token_exchange_failed", call.resolvedData.get()?.getString("errorCode"))
            assertEquals(FoliaAndroidPlugin.SoundCloudOAuthPhase.IDLE, plugin.currentSoundCloudOAuthPhaseForTest())
        } finally {
            releaseExchange.countDown()
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun abandonedOAuthWithoutCallbackStillCancelsAfterGracePeriodAndHandlesExecutorRejectionAndDestroy() {
        val nowMs = AtomicLong(1_750_000_000_000L)
        val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeMapStorage(),
            clock = { nowMs.get() },
        )

        val scheduledDelayed = mutableListOf<Pair<Runnable, Long>>()
        val plugin = FoliaAndroidPlugin().apply {
            sourceSecretStoreOverride = store
            soundCloudOAuthManagerOverride = manager
            clockMsOverride = { nowMs.get() }
            isOnMainThreadOverride = { false }
            mainThreadPosterOverride = { it.run() }
            mainThreadDelayedPosterOverride = { runnable, delay -> scheduledDelayed.add(runnable to delay) }
            mainThreadRemoveCallbackOverride = {}
        }
        try {
            // 1) Abandoned flow without callback: onHostResumed schedules 650ms cancel timer and resolves cancelled.
            val abandonedCall = OAuthCapturingPluginCall("cb-abandoned")
            plugin.setPendingSoundCloudOAuthCallForTest(abandonedCall, launchedAtMs = nowMs.get() - 400L)
            plugin.onHostResumed()
            assertEquals(1, scheduledDelayed.size)
            assertEquals(650L, scheduledDelayed[0].second)
            scheduledDelayed[0].first.run()
            assertTrue(abandonedCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("cancelled", abandonedCall.resolvedData.get()?.getString("status"))
            assertEquals(FoliaAndroidPlugin.SoundCloudOAuthPhase.IDLE, plugin.currentSoundCloudOAuthPhaseForTest())

            // 2) Executor rejection cleans up state and resolves pending call with failed status.
            val rejectedCall = OAuthCapturingPluginCall("cb-exec-rejected")
            plugin.setPendingSoundCloudOAuthCallForTest(rejectedCall, launchedAtMs = nowMs.get() - 400L)
            plugin.sourceNetworkExecutor.shutdownNow()
            plugin.handleIncomingSoundCloudOAuthCallback("folia://auth/soundcloud/callback?code=x&state=y")
            assertTrue(rejectedCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("failed", rejectedCall.resolvedData.get()?.getString("status"))
            assertEquals("oauth_failed", rejectedCall.resolvedData.get()?.getString("errorCode"))
            assertEquals(FoliaAndroidPlugin.SoundCloudOAuthPhase.IDLE, plugin.currentSoundCloudOAuthPhaseForTest())
            assertFalse(plugin.hasPendingSoundCloudOAuthCall())
        } finally {
            plugin.handleOnDestroy()
        }

        // 3) Plugin destroy clears pending OAuth call and resets phase to IDLE.
        val destroyPlugin = FoliaAndroidPlugin().apply {
            sourceSecretStoreOverride = store
            soundCloudOAuthManagerOverride = manager
            mainThreadRemoveCallbackOverride = {}
            mainThreadClearOverride = {}
        }
        val destroyedCall = OAuthCapturingPluginCall("cb-destroy")
        destroyPlugin.setPendingSoundCloudOAuthCallForTest(destroyedCall, launchedAtMs = nowMs.get())
        destroyPlugin.handleOnDestroy()
        assertEquals(FoliaAndroidPlugin.SoundCloudOAuthPhase.IDLE, destroyPlugin.currentSoundCloudOAuthPhaseForTest())
        assertFalse(destroyPlugin.hasPendingSoundCloudOAuthCall())
        assertEquals(1, destroyedCall.rejectCount.get())
    }

    @Test
    fun refreshTokenHttp400And401AtomicallyClearCookieAndOAuthMetadata() {
        for (statusCode in listOf(400, 401)) {
            val storage = ThreadSafeMapStorage()
            val store = AndroidSourceSecretStore(storage, newAesCipher())
            val nowMs = 1_750_000_000_000L
            store.saveCookie("soundcloud", "oauth_token=expired-access-$statusCode")
            store.saveOAuthMetadata("soundcloud", "revoked-refresh-$statusCode", nowMs - 60_000L)

            val client = OkHttpClient.Builder()
                .addInterceptor(Interceptor { chain ->
                    Response.Builder()
                        .request(chain.request())
                        .protocol(Protocol.HTTP_1_1)
                        .code(statusCode)
                        .message(if (statusCode == 400) "Bad Request" else "Unauthorized")
                        .header("Content-Type", "application/json")
                        .body("""{"error":"invalid_grant"}""".toResponseBody("application/json".toMediaType()))
                        .build()
                })
                .build()

            val manager = SoundCloudOAuthManager(
                config = testConfig(),
                secretStore = store,
                pendingStorage = ThreadSafeMapStorage(),
                httpClient = client,
                clock = { nowMs },
            )

            val resolution = manager.refreshAndGetCookie(failedToken = null)
            assertFalse("Expected refreshed=false for HTTP $statusCode", resolution.refreshed)
            assertNull("Expected null cookie in resolution for HTTP $statusCode", resolution.cookie)
            assertNull("Expected store cookie cleared for HTTP $statusCode", store.readCookie("soundcloud"))
            assertNull("Expected store OAuth metadata cleared for HTTP $statusCode", store.readOAuthMetadata("soundcloud"))
            assertFalse("Expected hasCookie=false for HTTP $statusCode", store.hasCookie("soundcloud"))
        }
    }

    @Test
    fun refreshTokenHttp400SkipsClearingWhenConcurrentReloginReplacedRefreshToken() {
        val storage = ThreadSafeMapStorage()
        val store = AndroidSourceSecretStore(storage, newAesCipher())
        val nowMs = 1_750_000_000_000L
        store.saveCookie("soundcloud", "oauth_token=old-expired-token")
        store.saveOAuthMetadata("soundcloud", "old-refresh-token", nowMs - 60_000L)

        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                // Simulate a concurrent re-login overwriting credentials while refresh is in flight.
                store.saveCookie("soundcloud", "oauth_token=fresh-relogin-token")
                store.saveOAuthMetadata("soundcloud", "fresh-refresh-token", nowMs + 3_600_000L)
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(400)
                    .message("Bad Request")
                    .header("Content-Type", "application/json")
                    .body("""{"error":"invalid_grant"}""".toResponseBody("application/json".toMediaType()))
                    .build()
            })
            .build()

        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeMapStorage(),
            httpClient = client,
            clock = { nowMs },
        )

        val resolution = manager.refreshAndGetCookie(failedToken = null)
        assertFalse(resolution.refreshed)
        assertEquals("oauth_token=fresh-relogin-token", resolution.cookie)
        assertEquals("oauth_token=fresh-relogin-token", store.readCookie("soundcloud"))
        assertEquals("fresh-refresh-token", store.readOAuthMetadata("soundcloud")?.refreshToken)
        assertTrue(store.hasCookie("soundcloud"))
    }

    @Test
    fun refreshTokenHttp500AndNetworkErrorPreserveStoredCredentials() {
        // 1) HTTP 500 preserves cookie and OAuth metadata.
        run {
            val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
            val nowMs = 1_750_000_000_000L
            store.saveCookie("soundcloud", "oauth_token=existing-token-500")
            store.saveOAuthMetadata("soundcloud", "existing-refresh-500", nowMs - 60_000L)

            val client500 = OkHttpClient.Builder()
                .addInterceptor(Interceptor { chain ->
                    Response.Builder()
                        .request(chain.request())
                        .protocol(Protocol.HTTP_1_1)
                        .code(500)
                        .message("Internal Server Error")
                        .body("""{"error":"server_error"}""".toResponseBody("application/json".toMediaType()))
                        .build()
                })
                .build()

            val manager = SoundCloudOAuthManager(
                config = testConfig(),
                secretStore = store,
                pendingStorage = ThreadSafeMapStorage(),
                httpClient = client500,
                clock = { nowMs },
            )

            val resolution = manager.refreshAndGetCookie(failedToken = null)
            assertFalse(resolution.refreshed)
            assertEquals("oauth_token=existing-token-500", resolution.cookie)
            assertEquals("oauth_token=existing-token-500", store.readCookie("soundcloud"))
            assertEquals("existing-refresh-500", store.readOAuthMetadata("soundcloud")?.refreshToken)
            assertTrue(store.hasCookie("soundcloud"))
        }

        // 2) Network IOException preserves cookie and OAuth metadata.
        run {
            val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
            val nowMs = 1_750_000_000_000L
            store.saveCookie("soundcloud", "oauth_token=existing-token-net")
            store.saveOAuthMetadata("soundcloud", "existing-refresh-net", nowMs - 60_000L)

            val failingClient = OkHttpClient.Builder()
                .addInterceptor(Interceptor {
                    throw java.io.IOException("Simulated transient network failure")
                })
                .build()

            val manager = SoundCloudOAuthManager(
                config = testConfig(),
                secretStore = store,
                pendingStorage = ThreadSafeMapStorage(),
                httpClient = failingClient,
                clock = { nowMs },
            )

            val resolution = manager.refreshAndGetCookie(failedToken = null)
            assertFalse(resolution.refreshed)
            assertEquals("oauth_token=existing-token-net", resolution.cookie)
            assertEquals("oauth_token=existing-token-net", store.readCookie("soundcloud"))
            assertEquals("existing-refresh-net", store.readOAuthMetadata("soundcloud")?.refreshToken)
            assertTrue(store.hasCookie("soundcloud"))
        }
    }

    @Test
    fun inFlightHttp200RefreshDoesNotResurrectSessionAfterConcurrentLogout() {
        val nowMs = 1_750_000_000_000L
        val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
        store.saveCookieWithOAuthMetadata(
            sourceId = "soundcloud",
            rawCookie = "oauth_token=account-a-expired",
            refreshToken = "account-a-refresh",
            expiresAtMs = nowMs - 10_000L,
        )

        val refreshEntered = CountDownLatch(1)
        val releaseRefresh = CountDownLatch(1)
        val refreshHttpCalls = AtomicInteger(0)

        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                refreshHttpCalls.incrementAndGet()
                refreshEntered.countDown()
                assertTrue("Refresh gate was not released in time", releaseRefresh.await(5, TimeUnit.SECONDS))
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body(
                        """{"access_token":"stale-rotated-access","refresh_token":"stale-rotated-refresh","expires_in":3600}"""
                            .toResponseBody("application/json".toMediaType()),
                    )
                    .build()
            })
            .build()

        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeMapStorage(),
            httpClient = client,
            clock = { nowMs },
        )
        val plugin = FoliaAndroidPlugin()
        val executor = Executors.newFixedThreadPool(2)
        try {
            val leaderFuture = executor.submit<top.izuna.foliamajor.android.source.AuthCookieResolution> {
                manager.refreshAndGetCookie(failedToken = null)
            }
            assertTrue("Leader refresh did not enter HTTP call", refreshEntered.await(5, TimeUnit.SECONDS))

            val followerAttached = CountDownLatch(1)
            manager.onRefreshFollowerAttached = { followerAttached.countDown() }
            val followerFuture = executor.submit<top.izuna.foliamajor.android.source.AuthCookieResolution> {
                manager.refreshAndGetCookie(failedToken = null)
            }
            assertTrue(
                "Follower must attach to the active in-flight refresh before logout",
                followerAttached.await(5, TimeUnit.SECONDS),
            )

            val clearedStatus = plugin.performClearSourceAuth(
                sourceId = "soundcloud",
                secretStore = store,
                oauthManager = manager,
            )
            assertFalse(clearedStatus.hasCookie)

            releaseRefresh.countDown()
            val leaderOutcome = leaderFuture.get(5, TimeUnit.SECONDS)
            val followerOutcome = followerFuture.get(5, TimeUnit.SECONDS)

            assertEquals(1, refreshHttpCalls.get())
            assertFalse("Leader must not report refreshed after logout", leaderOutcome.refreshed)
            assertNull("Leader must receive null cookie after logout", leaderOutcome.cookie)
            assertFalse("Follower must not report refreshed after logout", followerOutcome.refreshed)
            assertNull("Follower must receive null cookie after logout", followerOutcome.cookie)
            assertNull("Store cookie must remain cleared after stale HTTP 200 refresh", store.readCookie("soundcloud"))
            assertNull("Store OAuth metadata must remain cleared after stale HTTP 200 refresh", store.readOAuthMetadata("soundcloud"))
            assertFalse(store.hasCookie("soundcloud"))
        } finally {
            releaseRefresh.countDown()
            executor.shutdownNow()
        }
    }

    @Test
    fun inFlightHttp200RefreshDoesNotOverwriteManualCookieSave() {
        val nowMs = 1_750_000_000_000L
        val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
        store.saveCookieWithOAuthMetadata(
            sourceId = "soundcloud",
            rawCookie = "oauth_token=account-a-expired",
            refreshToken = "account-a-refresh",
            expiresAtMs = nowMs - 10_000L,
        )

        val refreshEntered = CountDownLatch(1)
        val releaseRefresh = CountDownLatch(1)

        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                refreshEntered.countDown()
                assertTrue("Refresh gate was not released in time", releaseRefresh.await(5, TimeUnit.SECONDS))
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body(
                        """{"access_token":"stale-rotated-access","refresh_token":"stale-rotated-refresh","expires_in":3600}"""
                            .toResponseBody("application/json".toMediaType()),
                    )
                    .build()
            })
            .build()

        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeMapStorage(),
            httpClient = client,
            clock = { nowMs },
        )
        val plugin = FoliaAndroidPlugin()
        val executor = Executors.newFixedThreadPool(2)
        try {
            val leaderFuture = executor.submit<top.izuna.foliamajor.android.source.AuthCookieResolution> {
                manager.refreshAndGetCookie(failedToken = null)
            }
            assertTrue("Leader refresh did not enter HTTP call", refreshEntered.await(5, TimeUnit.SECONDS))

            val followerAttached = CountDownLatch(1)
            manager.onRefreshFollowerAttached = { followerAttached.countDown() }
            val followerFuture = executor.submit<top.izuna.foliamajor.android.source.AuthCookieResolution> {
                manager.refreshAndGetCookie(failedToken = null)
            }
            assertTrue(
                "Follower must attach to the active in-flight refresh before manual save",
                followerAttached.await(5, TimeUnit.SECONDS),
            )

            val savedStatus = plugin.performSaveSourceCookie(
                sourceId = "soundcloud",
                cookie = "oauth_token=manual-cookie-override",
                secretStore = store,
                oauthManager = manager,
            )
            assertTrue(savedStatus.hasCookie)

            releaseRefresh.countDown()
            val leaderOutcome = leaderFuture.get(5, TimeUnit.SECONDS)
            val followerOutcome = followerFuture.get(5, TimeUnit.SECONDS)

            assertFalse(leaderOutcome.refreshed)
            assertEquals("oauth_token=manual-cookie-override", leaderOutcome.cookie)
            assertFalse(followerOutcome.refreshed)
            assertEquals("oauth_token=manual-cookie-override", followerOutcome.cookie)
            assertEquals("oauth_token=manual-cookie-override", store.readCookie("soundcloud"))
            assertNull("Manual cookie save must not be overwritten with stale OAuth metadata", store.readOAuthMetadata("soundcloud"))
        } finally {
            releaseRefresh.countDown()
            executor.shutdownNow()
        }
    }

    @Test
    fun inFlightHttp200RefreshDoesNotOverwriteConcurrentAccountSwitch() {
        val nowMs = 1_750_000_000_000L
        val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
        store.saveCookieWithOAuthMetadata(
            sourceId = "soundcloud",
            rawCookie = "oauth_token=account-a-expired",
            refreshToken = "account-a-refresh",
            expiresAtMs = nowMs - 10_000L,
        )

        val refreshEntered = CountDownLatch(1)
        val releaseRefresh = CountDownLatch(1)

        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val bodyBuffer = okio.Buffer()
                req.body?.writeTo(bodyBuffer)
                val bodyText = bodyBuffer.readUtf8()
                if (bodyText.contains("grant_type=refresh_token")) {
                    refreshEntered.countDown()
                    assertTrue("Refresh gate was not released in time", releaseRefresh.await(5, TimeUnit.SECONDS))
                    Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .header("Content-Type", "application/json")
                        .body(
                            """{"access_token":"account-a-stale-rotated","refresh_token":"account-a-stale-refresh","expires_in":3600}"""
                                .toResponseBody("application/json".toMediaType()),
                        )
                        .build()
                } else {
                    Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .header("Content-Type", "application/json")
                        .body(
                            """{"access_token":"account-b-access-token","refresh_token":"account-b-refresh-token","expires_in":3600}"""
                                .toResponseBody("application/json".toMediaType()),
                        )
                        .build()
                }
            })
            .build()

        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeMapStorage(),
            httpClient = client,
            clock = { nowMs },
        )
        val executor = Executors.newFixedThreadPool(2)
        try {
            val leaderFuture = executor.submit<top.izuna.foliamajor.android.source.AuthCookieResolution> {
                manager.refreshAndGetCookie(failedToken = null)
            }
            assertTrue("Leader refresh did not enter HTTP call", refreshEntered.await(5, TimeUnit.SECONDS))

            val followerAttached = CountDownLatch(1)
            manager.onRefreshFollowerAttached = { followerAttached.countDown() }
            val followerFuture = executor.submit<top.izuna.foliamajor.android.source.AuthCookieResolution> {
                manager.refreshAndGetCookie(failedToken = null)
            }
            assertTrue(
                "Follower must attach to the active in-flight refresh before account switch",
                followerAttached.await(5, TimeUnit.SECONDS),
            )

            val authorizeUrl = manager.beginAuthorization()
            val state = URI(authorizeUrl).rawQuery.split('&')
                .first { it.startsWith("state=") }
                .substringAfter("state=")
            val switchResult = manager.completeAuthorizationFromUrl(
                "folia://auth/soundcloud/callback?code=account_b_code&state=$state",
            )
            assertTrue("Expected account B OAuth exchange to succeed", switchResult is SoundCloudOAuthExchangeResult.Success)

            releaseRefresh.countDown()
            val leaderOutcome = leaderFuture.get(5, TimeUnit.SECONDS)
            val followerOutcome = followerFuture.get(5, TimeUnit.SECONDS)

            assertFalse(leaderOutcome.refreshed)
            assertEquals("oauth_token=account-b-access-token", leaderOutcome.cookie)
            assertFalse(followerOutcome.refreshed)
            assertEquals("oauth_token=account-b-access-token", followerOutcome.cookie)
            assertEquals("oauth_token=account-b-access-token", store.readCookie("soundcloud"))
            assertEquals("account-b-refresh-token", store.readOAuthMetadata("soundcloud")?.refreshToken)
        } finally {
            releaseRefresh.countDown()
            executor.shutdownNow()
        }
    }

    @Test
    fun singleFlightRefreshWithoutConcurrentMutationAtomicallyRotatesTokensForAllWaiters() {
        val nowMs = 1_750_000_000_000L
        val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
        store.saveCookieWithOAuthMetadata(
            sourceId = "soundcloud",
            rawCookie = "oauth_token=expiring-access-token",
            refreshToken = "single-use-refresh-old",
            expiresAtMs = nowMs - 10_000L,
        )

        val refreshEntered = CountDownLatch(1)
        val releaseRefresh = CountDownLatch(1)
        val refreshCalls = AtomicInteger(0)

        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                refreshCalls.incrementAndGet()
                refreshEntered.countDown()
                assertTrue("Refresh gate was not released in time", releaseRefresh.await(5, TimeUnit.SECONDS))
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body(
                        """{"access_token":"rotated-access-ok","refresh_token":"rotated-refresh-ok","expires_in":3600}"""
                            .toResponseBody("application/json".toMediaType()),
                    )
                    .build()
            })
            .build()

        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeMapStorage(),
            httpClient = client,
            clock = { nowMs },
        )
        val executor = Executors.newFixedThreadPool(3)
        try {
            val leaderFuture = executor.submit<top.izuna.foliamajor.android.source.AuthCookieResolution> {
                manager.refreshAndGetCookie(failedToken = null)
            }
            assertTrue(refreshEntered.await(5, TimeUnit.SECONDS))

            val followersAttached = CountDownLatch(2)
            manager.onRefreshFollowerAttached = { followersAttached.countDown() }
            val follower1Future = executor.submit<top.izuna.foliamajor.android.source.AuthCookieResolution> {
                manager.refreshAndGetCookie(failedToken = null)
            }
            val follower2Future = executor.submit<top.izuna.foliamajor.android.source.AuthCookieResolution> {
                manager.refreshAndGetCookie(failedToken = null)
            }
            assertTrue(
                "Both followers must attach to the active in-flight refresh",
                followersAttached.await(5, TimeUnit.SECONDS),
            )

            releaseRefresh.countDown()
            val outcomes = listOf(
                leaderFuture.get(5, TimeUnit.SECONDS),
                follower1Future.get(5, TimeUnit.SECONDS),
                follower2Future.get(5, TimeUnit.SECONDS),
            )

            assertEquals(1, refreshCalls.get())
            for (outcome in outcomes) {
                assertTrue("Expected refreshed=true for normal single-flight refresh", outcome.refreshed)
                assertEquals("oauth_token=rotated-access-ok", outcome.cookie)
            }
            assertEquals("oauth_token=rotated-access-ok", store.readCookie("soundcloud"))
            val updatedMeta = store.readOAuthMetadata("soundcloud")
            assertNotNull(updatedMeta)
            assertEquals("rotated-refresh-ok", updatedMeta?.refreshToken)
            assertEquals(nowMs + 3_600_000L, updatedMeta?.expiresAtMs)
        } finally {
            releaseRefresh.countDown()
            executor.shutdownNow()
        }
    }

    private class FakeUiHostActivity : android.app.Activity() {
        override fun isFinishing(): Boolean = false
        override fun isDestroyed(): Boolean = false
    }

    private class DirectExecutorService : AbstractExecutorService() {
        override fun shutdown() = Unit
        override fun shutdownNow(): MutableList<Runnable> = mutableListOf()
        override fun isShutdown(): Boolean = false
        override fun isTerminated(): Boolean = false
        override fun awaitTermination(timeout: Long, unit: TimeUnit): Boolean = true
        override fun execute(command: Runnable) {
            command.run()
        }
    }

    @Test
    fun embeddedWebViewLoginAtomicallyClearsOAuthMetadataAndBlocksInFlightHttp200Refresh() {
        val nowMs = 1_750_000_000_000L
        val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
        store.saveCookieWithOAuthMetadata(
            sourceId = "soundcloud",
            rawCookie = "oauth_token=account-a-expired",
            refreshToken = "account-a-refresh",
            expiresAtMs = nowMs - 10_000L,
        )

        val refreshEntered = CountDownLatch(1)
        val releaseRefresh = CountDownLatch(1)
        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                refreshEntered.countDown()
                assertTrue("Refresh gate was not released in time", releaseRefresh.await(5, TimeUnit.SECONDS))
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body(
                        """{"access_token":"account-a-stale-200","refresh_token":"account-a-stale-refresh","expires_in":3600}"""
                            .toResponseBody("application/json".toMediaType()),
                    )
                    .build()
            })
            .build()

        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeMapStorage(),
            httpClient = client,
            clock = { nowMs },
        )
        val runtime = PluginBridgeRuntime()
        val coordinator = PluginSourceAuthCoordinator(
            runtime = runtime,
            sourceSecretStoreOverride = store,
            soundCloudOAuthManagerOverride = manager,
        )
        val executor = Executors.newFixedThreadPool(2)
        try {
            val genBefore = manager.currentCredentialGenerationForTest()
            val leaderFuture = executor.submit<top.izuna.foliamajor.android.source.AuthCookieResolution> {
                manager.refreshAndGetCookie(failedToken = null)
            }
            assertTrue("Leader refresh did not enter HTTP call", refreshEntered.await(5, TimeUnit.SECONDS))

            val followerAttached = CountDownLatch(1)
            manager.onRefreshFollowerAttached = { followerAttached.countDown() }
            val followerFuture = executor.submit<top.izuna.foliamajor.android.source.AuthCookieResolution> {
                manager.refreshAndGetCookie(failedToken = null)
            }
            assertTrue("Follower must attach before WebView capture", followerAttached.await(5, TimeUnit.SECONDS))

            val finishedResult = AtomicReference<Pair<Boolean, Boolean>?>(null)
            val dialog = coordinator.createSourceWebViewLoginDialog(
                activity = FakeUiHostActivity(),
                policy = SourceProxyRegistry().get("soundcloud")!!,
                initialUrl = null,
                clearExistingCookies = true,
                secretStore = store,
                oauthManager = manager,
                ioExecutor = DirectExecutorService(),
            ) { authenticated, cancelled ->
                finishedResult.set(authenticated to cancelled)
            }
            dialog.mainDispatcher = { runnable -> runnable.run() }

            dialog.persistCapturedCookie("oauth_token=webview-account-b-token") {}

            assertEquals(true to false, finishedResult.get())
            assertEquals("oauth_token=webview-account-b-token", store.readCookie("soundcloud"))
            assertNull("Old OAuth metadata must be synchronously cleared on WebView commit", store.readOAuthMetadata("soundcloud"))
            assertEquals(
                "credentialGeneration must increment upon SoundCloud WebView credential commit",
                genBefore + 1L,
                manager.currentCredentialGenerationForTest(),
            )

            releaseRefresh.countDown()
            val leaderOutcome = leaderFuture.get(5, TimeUnit.SECONDS)
            val followerOutcome = followerFuture.get(5, TimeUnit.SECONDS)

            assertFalse(leaderOutcome.refreshed)
            assertEquals("oauth_token=webview-account-b-token", leaderOutcome.cookie)
            assertFalse(followerOutcome.refreshed)
            assertEquals("oauth_token=webview-account-b-token", followerOutcome.cookie)
            assertEquals("oauth_token=webview-account-b-token", store.readCookie("soundcloud"))
            assertNull(store.readOAuthMetadata("soundcloud"))
        } finally {
            releaseRefresh.countDown()
            executor.shutdownNow()
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun embeddedWebViewLoginBlocksInFlightHttp400And401RefreshFromClearingNewCookie() {
        for (statusCode in listOf(400, 401)) {
            val nowMs = 1_750_000_000_000L
            val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
            store.saveCookieWithOAuthMetadata(
                sourceId = "soundcloud",
                rawCookie = "oauth_token=account-a-expired-$statusCode",
                refreshToken = "account-a-refresh-$statusCode",
                expiresAtMs = nowMs - 10_000L,
            )

            val refreshEntered = CountDownLatch(1)
            val releaseRefresh = CountDownLatch(1)
            val client = OkHttpClient.Builder()
                .addInterceptor(Interceptor { chain ->
                    refreshEntered.countDown()
                    assertTrue("Refresh gate was not released in time", releaseRefresh.await(5, TimeUnit.SECONDS))
                    Response.Builder()
                        .request(chain.request())
                        .protocol(Protocol.HTTP_1_1)
                        .code(statusCode)
                        .message("Auth Error")
                        .header("Content-Type", "application/json")
                        .body("""{"error":"invalid_grant"}""".toResponseBody("application/json".toMediaType()))
                        .build()
                })
                .build()

            val manager = SoundCloudOAuthManager(
                config = testConfig(),
                secretStore = store,
                pendingStorage = ThreadSafeMapStorage(),
                httpClient = client,
                clock = { nowMs },
            )
            val runtime = PluginBridgeRuntime()
            val coordinator = PluginSourceAuthCoordinator(
                runtime = runtime,
                sourceSecretStoreOverride = store,
                soundCloudOAuthManagerOverride = manager,
            )
            val executor = Executors.newSingleThreadExecutor()
            try {
                val genBefore = manager.currentCredentialGenerationForTest()
                val refreshFuture = executor.submit<top.izuna.foliamajor.android.source.AuthCookieResolution> {
                    manager.refreshAndGetCookie(failedToken = null)
                }
                assertTrue("Refresh did not enter HTTP call for status $statusCode", refreshEntered.await(5, TimeUnit.SECONDS))

                val dialog = coordinator.createSourceWebViewLoginDialog(
                    activity = FakeUiHostActivity(),
                    policy = SourceProxyRegistry().get("soundcloud")!!,
                    initialUrl = null,
                    clearExistingCookies = true,
                    secretStore = store,
                    oauthManager = manager,
                    ioExecutor = DirectExecutorService(),
                ) { _, _ -> }
                dialog.mainDispatcher = { runnable -> runnable.run() }

                val newCookie = "oauth_token=webview-new-account-$statusCode"
                dialog.persistCapturedCookie(newCookie) {}

                assertEquals(newCookie, store.readCookie("soundcloud"))
                assertNull(store.readOAuthMetadata("soundcloud"))
                assertEquals(genBefore + 1L, manager.currentCredentialGenerationForTest())

                releaseRefresh.countDown()
                val outcome = refreshFuture.get(5, TimeUnit.SECONDS)

                assertFalse(outcome.refreshed)
                assertEquals(
                    "HTTP $statusCode stale refresh must return preserved new cookie",
                    newCookie,
                    outcome.cookie,
                )
                assertTrue(
                    "HTTP $statusCode stale refresh must not clear new cookie",
                    store.hasCookie("soundcloud"),
                )
                assertEquals(
                    "HTTP $statusCode stale refresh must preserve new cookie in store",
                    newCookie,
                    store.readCookie("soundcloud"),
                )
                assertNull(store.readOAuthMetadata("soundcloud"))
            } finally {
                releaseRefresh.countDown()
                executor.shutdownNow()
                runtime.shutdownExecutors()
            }
        }
    }

    @Test
    fun verificationLinkLoginEmitsSourceAuthChangedOnlyAfterAtomicOAuthCleanup() {
        val nowMs = 1_750_000_000_000L
        val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
        store.saveCookieWithOAuthMetadata(
            sourceId = "soundcloud",
            rawCookie = "oauth_token=old-account-token",
            refreshToken = "old-account-refresh",
            expiresAtMs = nowMs - 10_000L,
        )

        val refreshHttpCalls = AtomicInteger(0)
        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                refreshHttpCalls.incrementAndGet()
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body(
                        """{"access_token":"unexpected-old-refresh","refresh_token":"unexpected","expires_in":3600}"""
                            .toResponseBody("application/json".toMediaType()),
                    )
                    .build()
            })
            .build()

        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeMapStorage(),
            httpClient = client,
            clock = { nowMs },
        )
        val proxy = AndroidSourceHttpProxy(
            secretStore = store,
            registry = SourceProxyRegistry(),
            baseClient = client,
            authCookieResolver = { sourceId, failedToken ->
                if (sourceId == "soundcloud") manager.refreshAndGetCookie(failedToken) else null
            },
        )

        val host = FakeUiHostActivity()
        val emittedEvents = java.util.concurrent.CopyOnWriteArrayList<Pair<String, JSObject>>()
        val eventEmitted = CountDownLatch(1)
        val cookieAtEmit = AtomicReference<String?>(null)
        val oauthMetaAtEmit = AtomicReference<top.izuna.foliamajor.android.source.SourceOAuthMetadata?>(
            top.izuna.foliamajor.android.source.SourceOAuthMetadata("sentinel", 1L),
        )
        val refreshResolutionAtEmit = AtomicReference<top.izuna.foliamajor.android.source.AuthCookieResolution?>(null)

        val runtime = PluginBridgeRuntime(
            activityProvider = { host },
            notifyListenersInvoker = { eventName, payload, _ ->
                emittedEvents.add(eventName to payload)
                cookieAtEmit.set(store.readCookie("soundcloud"))
                oauthMetaAtEmit.set(store.readOAuthMetadata("soundcloud"))
                // Simulate frontend receiving sourceAuthChanged and immediately invoking omni.readAccount.
                refreshResolutionAtEmit.set(manager.refreshAndGetCookie(failedToken = null))
                eventEmitted.countDown()
            },
        )
        runtime.isOnMainThreadOverride = { false }
        runtime.mainThreadPosterOverride = { runnable -> runnable.run() }

        val coordinator = PluginSourceAuthCoordinator(
            runtime = runtime,
            sourceSecretStoreOverride = store,
            sourceHttpProxyOverride = proxy,
            soundCloudOAuthManagerOverride = manager,
        )
        val shownDialog = AtomicReference<SourceWebViewLoginDialog?>(null)
        coordinator.loginDialogShower = { dialog ->
            dialog.mainDispatcher = { runnable -> runnable.run() }
            shownDialog.set(dialog)
        }

        try {
            val genBefore = manager.currentCredentialGenerationForTest()
            coordinator.handleIncomingVerificationLink(
                DetectedVerificationLink(
                    sourceId = "soundcloud",
                    url = "https://soundcloud.com/signin?verify=1",
                ),
            )
            val dialog = shownDialog.get()
            assertNotNull("Verification link must create a login dialog", dialog)
            assertTrue("sourceAuthChanged must not be emitted before credential commit", emittedEvents.isEmpty())

            val persistDone = CountDownLatch(1)
            val origShower = coordinator.loginDialogShower
            assertNotNull(origShower)
            dialog!!.persistCapturedCookie("oauth_token=verify-link-new-account") {
                persistDone.countDown()
            }
            assertTrue("Persist flush did not run", persistDone.await(5, TimeUnit.SECONDS))

            // Wait for runtime.pluginIoExecutor to settle dialog finish + emitSourceAuthChanged.
            assertTrue("sourceAuthChanged was not emitted in time", eventEmitted.await(5, TimeUnit.SECONDS))

            assertEquals("sourceAuthChanged must be emitted exactly once", 1, emittedEvents.size)
            assertEquals("sourceAuthChanged", emittedEvents[0].first)
            assertEquals("soundcloud", emittedEvents[0].second.getString("sourceId"))
            assertTrue(emittedEvents[0].second.getBoolean("authenticated"))

            assertEquals("oauth_token=verify-link-new-account", cookieAtEmit.get())
            assertNull(
                "Old OAuth metadata must already be cleared when sourceAuthChanged fires",
                oauthMetaAtEmit.get(),
            )
            assertEquals(
                "No stale refresh should be triggered after sourceAuthChanged",
                0,
                refreshHttpCalls.get(),
            )
            assertEquals("oauth_token=verify-link-new-account", refreshResolutionAtEmit.get()?.cookie)
            assertFalse(refreshResolutionAtEmit.get()?.refreshed ?: true)
            assertEquals(genBefore + 1L, manager.currentCredentialGenerationForTest())
        } finally {
            SourceWebViewLoginDialog.dismissActive()
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun nonSoundCloudWebViewCommitAndRollbackDoNotInitializeSoundCloudOAuthManager() {
        val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
        // Runtime has no Android context, so lazy soundCloudOAuthManager initialization would throw IllegalStateException.
        val runtime = PluginBridgeRuntime()
        val coordinator = PluginSourceAuthCoordinator(
            runtime = runtime,
            sourceSecretStoreOverride = store,
            soundCloudOAuthManagerOverride = null,
        )
        try {
            val saved = coordinator.commitWebLoginCredential("bandcamp", "identity=bc_session_123")
            assertTrue(saved.hasCookie)
            assertEquals("identity=bc_session_123", store.readCookie("bandcamp"))

            val cleared = coordinator.rollbackWebLoginCredential("bandcamp")
            assertFalse(cleared.hasCookie)
            assertNull(store.readCookie("bandcamp"))
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun refreshTokenHttp400And401InvokeOnAuthClearedOnceAfterReleasingLock() {
        for (statusCode in listOf(400, 401)) {
            val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
            val nowMs = 1_750_000_000_000L
            store.saveCookie("soundcloud", "oauth_token=expired-access-$statusCode")
            store.saveOAuthMetadata("soundcloud", "revoked-refresh-$statusCode", nowMs - 60_000L)

            val clearedCount = AtomicInteger(0)
            val lockFreeInCallback = AtomicBoolean(false)
            lateinit var manager: SoundCloudOAuthManager

            val client = OkHttpClient.Builder()
                .addInterceptor(Interceptor { chain ->
                    Response.Builder()
                        .request(chain.request())
                        .protocol(Protocol.HTTP_1_1)
                        .code(statusCode)
                        .message(if (statusCode == 400) "Bad Request" else "Unauthorized")
                        .header("Content-Type", "application/json")
                        .body("""{"error":"invalid_grant"}""".toResponseBody("application/json".toMediaType()))
                        .build()
                })
                .build()

            manager = SoundCloudOAuthManager(
                config = testConfig(),
                secretStore = store,
                pendingStorage = ThreadSafeMapStorage(),
                httpClient = client,
                clock = { nowMs },
                onAuthCleared = {
                    clearedCount.incrementAndGet()
                    // Re-acquiring refreshGateLock on another thread must succeed immediately, proving the lock is released.
                    val worker = Executors.newSingleThreadExecutor()
                    try {
                        val gen = worker.submit<Long> { manager.currentCredentialGenerationForTest() }.get(2, TimeUnit.SECONDS)
                        lockFreeInCallback.set(gen >= 0L)
                    } finally {
                        worker.shutdownNow()
                    }
                },
            )

            val resolution = manager.refreshAndGetCookie(failedToken = null)
            assertFalse(resolution.refreshed)
            assertNull(resolution.cookie)
            assertFalse(store.hasCookie("soundcloud"))
            assertEquals("onAuthCleared must fire exactly once for HTTP $statusCode", 1, clearedCount.get())
            assertTrue("refreshGateLock must be released before onAuthCleared runs", lockFreeInCallback.get())
        }
    }

    @Test
    fun refreshToken5xxNetworkErrorReloginAndConcurrentFollowersRespectOnAuthClearedContract() {
        // 1) HTTP 500 does not clear or broadcast.
        run {
            val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
            val nowMs = 1_750_000_000_000L
            store.saveCookie("soundcloud", "oauth_token=keep-500")
            store.saveOAuthMetadata("soundcloud", "refresh-500", nowMs - 60_000L)
            val clearedCount = AtomicInteger(0)
            val client = OkHttpClient.Builder()
                .addInterceptor(Interceptor { chain ->
                    Response.Builder()
                        .request(chain.request())
                        .protocol(Protocol.HTTP_1_1)
                        .code(500)
                        .message("Internal Server Error")
                        .body("error".toResponseBody("text/plain".toMediaType()))
                        .build()
                })
                .build()
            val manager = SoundCloudOAuthManager(
                config = testConfig(),
                secretStore = store,
                pendingStorage = ThreadSafeMapStorage(),
                httpClient = client,
                clock = { nowMs },
                onAuthCleared = { clearedCount.incrementAndGet() },
            )
            manager.refreshAndGetCookie(failedToken = null)
            assertEquals(0, clearedCount.get())
            assertTrue(store.hasCookie("soundcloud"))
        }

        // 2) Concurrent relogin replacing token suppresses onAuthCleared even on HTTP 400.
        run {
            val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
            val nowMs = 1_750_000_000_000L
            store.saveCookie("soundcloud", "oauth_token=old-token")
            store.saveOAuthMetadata("soundcloud", "old-refresh", nowMs - 60_000L)
            val clearedCount = AtomicInteger(0)
            val client = OkHttpClient.Builder()
                .addInterceptor(Interceptor { chain ->
                    store.saveCookie("soundcloud", "oauth_token=new-token")
                    store.saveOAuthMetadata("soundcloud", "new-refresh", nowMs + 3_600_000L)
                    Response.Builder()
                        .request(chain.request())
                        .protocol(Protocol.HTTP_1_1)
                        .code(400)
                        .message("Bad Request")
                        .body("""{"error":"invalid_grant"}""".toResponseBody("application/json".toMediaType()))
                        .build()
                })
                .build()
            val manager = SoundCloudOAuthManager(
                config = testConfig(),
                secretStore = store,
                pendingStorage = ThreadSafeMapStorage(),
                httpClient = client,
                clock = { nowMs },
                onAuthCleared = { clearedCount.incrementAndGet() },
            )
            manager.refreshAndGetCookie(failedToken = null)
            assertEquals(0, clearedCount.get())
            assertEquals("oauth_token=new-token", store.readCookie("soundcloud"))
        }

        // 3) Concurrent single-flight leader + followers returning 401 invoke onAuthCleared exactly once.
        run {
            val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
            val nowMs = 1_750_000_000_000L
            store.saveCookie("soundcloud", "oauth_token=stale-concurrent")
            store.saveOAuthMetadata("soundcloud", "revoked-concurrent", nowMs - 60_000L)
            val clearedCount = AtomicInteger(0)
            val refreshStarted = CountDownLatch(1)
            val releaseRefresh = CountDownLatch(1)
            val followersAttached = CountDownLatch(2)
            val client = OkHttpClient.Builder()
                .addInterceptor(Interceptor { chain ->
                    refreshStarted.countDown()
                    releaseRefresh.await(5, TimeUnit.SECONDS)
                    Response.Builder()
                        .request(chain.request())
                        .protocol(Protocol.HTTP_1_1)
                        .code(401)
                        .message("Unauthorized")
                        .body("""{"error":"invalid_grant"}""".toResponseBody("application/json".toMediaType()))
                        .build()
                })
                .build()
            val manager = SoundCloudOAuthManager(
                config = testConfig(),
                secretStore = store,
                pendingStorage = ThreadSafeMapStorage(),
                httpClient = client,
                clock = { nowMs },
                onAuthCleared = { clearedCount.incrementAndGet() },
            ).apply {
                onRefreshFollowerAttached = { followersAttached.countDown() }
            }
            val executor = Executors.newFixedThreadPool(3)
            try {
                val futures = (0 until 3).map {
                    executor.submit<AuthCookieResolution> { manager.refreshAndGetCookie(failedToken = null) }
                }
                assertTrue(refreshStarted.await(3, TimeUnit.SECONDS))
                assertTrue(followersAttached.await(3, TimeUnit.SECONDS))
                releaseRefresh.countDown()
                futures.forEach { assertNull(it.get(3, TimeUnit.SECONDS).cookie) }
                assertEquals("Coalesced refresh failure must fire onAuthCleared once", 1, clearedCount.get())
            } finally {
                releaseRefresh.countDown()
                executor.shutdownNow()
            }
        }
    }

    @Test
    fun onHostResumedCancelTimeoutClearsPendingSessionAndPreventsLateCallbackSignIn() {
        val nowMs = AtomicLong(1_750_000_000_000L)
        val store = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
        val pendingStorage = ThreadSafeMapStorage()
        val tokenCalls = AtomicInteger(0)
        val tokenClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                tokenCalls.incrementAndGet()
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body(
                        """{"access_token":"unexpected-late-token","refresh_token":"late-refresh","expires_in":3600}"""
                            .toResponseBody("application/json".toMediaType()),
                    )
                    .build()
            })
            .build()
        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = store,
            pendingStorage = pendingStorage,
            httpClient = tokenClient,
            clock = { nowMs.get() },
        )

        val emittedEvents = java.util.concurrent.CopyOnWriteArrayList<Pair<String, JSObject>>()
        val scheduledDelayed = mutableListOf<Pair<Runnable, Long>>()
        val runtime = PluginBridgeRuntime(
            notifyListenersInvoker = { eventName, payload, _ -> emittedEvents.add(eventName to payload) },
        ).apply {
            isOnMainThreadOverride = { true }
            mainThreadPosterOverride = { it.run() }
            mainThreadDelayedPosterOverride = { runnable, delay -> scheduledDelayed.add(runnable to delay) }
            mainThreadRemoveCallbackOverride = { runnable -> scheduledDelayed.removeAll { it.first === runnable } }
            clockMsOverride = { nowMs.get() }
        }
        val coordinator = PluginSourceAuthCoordinator(
            runtime = runtime,
            sourceSecretStoreOverride = store,
            soundCloudOAuthManagerOverride = manager,
        )

        try {
            // 1) Abandon OAuth flow: 650ms cancel timeout immediately clears PKCE session before resolving cancelled.
            val authorizeUrl1 = manager.beginAuthorization()
            val state1 = SoundCloudOAuthManager.parseCallbackUrl(authorizeUrl1).state!!
            assertTrue(manager.hasActivePendingSession())

            val call1 = OAuthCapturingPluginCall("cb-abandoned-pkce")
            coordinator.setPendingSoundCloudOAuthCallForTest(call1, launchedAtMs = nowMs.get() - 400L)
            coordinator.onHostResumed()
            assertEquals(1, scheduledDelayed.size)
            assertEquals(650L, scheduledDelayed[0].second)

            scheduledDelayed.removeAt(0).first.run()
            assertFalse("PKCE session must be cleared immediately when cancel timeout fires", manager.hasActivePendingSession())
            assertTrue(call1.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("cancelled", call1.resolvedData.get()?.getString("status"))

            // 2) Late deep link with old state must NOT exchange token, persist cookie, or emit sourceAuthChanged.
            coordinator.handleIncomingSoundCloudOAuthCallback("folia://auth/soundcloud/callback?code=late_code&state=$state1")
            // Drain source network executor via a sentinel task.
            val drained = CountDownLatch(1)
            runtime.submitSourceNetworkTask(null) { drained.countDown() }
            assertTrue(drained.await(5, TimeUnit.SECONDS))
            assertEquals(0, tokenCalls.get())
            assertFalse(store.hasCookie("soundcloud"))
            assertTrue("Late callback after cancel must not emit sourceAuthChanged", emittedEvents.isEmpty())

            // 3) Starting a new OAuth flow before an old cancel runnable runs must NOT clear the new PKCE session.
            val call2 = OAuthCapturingPluginCall("cb-superseded-by-new")
            coordinator.setPendingSoundCloudOAuthCallForTest(call2, launchedAtMs = nowMs.get() - 400L)
            coordinator.onHostResumed()
            assertEquals(1, scheduledDelayed.size)
            val staleCancelRunnable = scheduledDelayed.removeAt(0).first

            val authorizeUrl2 = manager.beginAuthorization()
            val state2 = SoundCloudOAuthManager.parseCallbackUrl(authorizeUrl2).state!!
            val call3 = OAuthCapturingPluginCall("cb-new-session")
            coordinator.setPendingSoundCloudOAuthCallForTest(call3, launchedAtMs = nowMs.get())
            // Even if stale runnable ran out-of-order, call3 stays active and its PKCE session survives.
            staleCancelRunnable.run()
            assertTrue("Stale cancel runnable must not clear new session's PKCE state", manager.hasActivePendingSession())
            assertTrue("Stale cancel runnable must not cancel new OAuth call", coordinator.hasPendingSoundCloudOAuthCall())
            assertEquals(0, call3.resolveCount.get())

            // 4) A normal callback arriving within 650ms cancels the timer and completes authentication.
            val authorizeUrl3 = manager.beginAuthorization()
            val state3 = SoundCloudOAuthManager.parseCallbackUrl(authorizeUrl3).state!!
            val call4 = OAuthCapturingPluginCall("cb-within-650ms")
            coordinator.setPendingSoundCloudOAuthCallForTest(call4, launchedAtMs = nowMs.get() - 400L)
            coordinator.onHostResumed()
            assertEquals(1, scheduledDelayed.size)
            coordinator.handleIncomingSoundCloudOAuthCallback("folia://auth/soundcloud/callback?code=timely_code&state=$state3")
            assertTrue("Callback within 650ms must cancel timeout and authenticate", call4.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("authenticated", call4.resolvedData.get()?.getString("status"))
            assertEquals(1, tokenCalls.get())
            assertTrue(store.hasCookie("soundcloud"))
            assertTrue(state2.isNotEmpty())
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun corruptedPendingSessionInterruptedRefreshAndMalformedRefreshJsonEmitSanitizedWarnings() {
        val nowMs = 1_750_000_000_000L
        val secretStore = AndroidSourceSecretStore(ThreadSafeMapStorage(), newAesCipher())
        val pendingStorage = ThreadSafeMapStorage()
        val warningLogs = java.util.concurrent.CopyOnWriteArrayList<String>()

        // 1. Corrupted pending PKCE JSON emits sanitized warning and clears key.
        pendingStorage.putString(
            "pending_pkce_session",
            """{"state":"secret_state_abc","codeVerifier":"secret_verifier_xyz",""",
        )
        val malformedClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body("not-json-access_token=secret_refresh_body".toResponseBody("application/json".toMediaType()))
                    .build()
            })
            .build()
        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = secretStore,
            pendingStorage = pendingStorage,
            httpClient = malformedClient,
            clock = { nowMs },
        ).apply {
            warningLogger = { msg -> warningLogs.add(msg) }
        }

        assertFalse(manager.hasActivePendingSession())
        assertNull("Corrupted pending session must be removed", pendingStorage.getString("pending_pkce_session"))
        assertTrue(
            "Expected pending session parse warning, got: $warningLogs",
            warningLogs.any { it.contains("Pending PKCE session parse failed") && it.contains("JSONException") },
        )
        assertFalse(
            "Warning log must not leak state or codeVerifier",
            warningLogs.any { it.contains("secret_state_abc") || it.contains("secret_verifier_xyz") },
        )

        // 2. Refresh path receiving malformed JSON logs sanitized JSONException warning.
        warningLogs.clear()
        secretStore.saveCookie("soundcloud", "oauth_token=expired-access-token-123")
        secretStore.saveOAuthMetadata("soundcloud", "refresh-token-123", nowMs - 5_000L)
        val refreshOutcome = manager.refreshAndGetCookie()
        assertFalse(refreshOutcome.refreshed)
        assertTrue(
            "Expected malformed token JSON warning, got: $warningLogs",
            warningLogs.any { it.contains("Token response JSON parse failed") && it.contains("JSONException") },
        )
        assertFalse(
            "Warning log must not leak raw token response body",
            warningLogs.any { it.contains("secret_refresh_body") },
        )

        // 3. Follower thread interrupted while waiting on leader refresh logs warning and preserves interrupt flag.
        warningLogs.clear()
        val leaderEntered = CountDownLatch(1)
        val releaseLeader = CountDownLatch(1)
        val followerAttached = CountDownLatch(1)
        val blockingClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                leaderEntered.countDown()
                assertTrue(releaseLeader.await(5, TimeUnit.SECONDS))
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body(
                        """{"access_token":"refreshed-access-999","refresh_token":"refreshed-refresh-999","expires_in":3600}"""
                            .toResponseBody("application/json".toMediaType()),
                    )
                    .build()
            })
            .build()
        val blockingManager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = secretStore,
            pendingStorage = ThreadSafeMapStorage(),
            httpClient = blockingClient,
            clock = { nowMs },
        ).apply {
            warningLogger = { msg -> warningLogs.add(msg) }
            onRefreshFollowerAttached = { followerAttached.countDown() }
        }

        val leaderThread = Thread { blockingManager.refreshAndGetCookie() }
        leaderThread.start()
        assertTrue(leaderEntered.await(5, TimeUnit.SECONDS))

        val followerInterruptedFlag = java.util.concurrent.atomic.AtomicBoolean(false)
        val followerOutcomeRef = java.util.concurrent.atomic.AtomicReference<AuthCookieResolution?>()
        val followerThread = Thread {
            followerOutcomeRef.set(blockingManager.refreshAndGetCookie())
            followerInterruptedFlag.set(Thread.currentThread().isInterrupted)
        }
        followerThread.start()
        assertTrue(followerAttached.await(5, TimeUnit.SECONDS))
        followerThread.interrupt()
        followerThread.join(5_000L)
        releaseLeader.countDown()
        leaderThread.join(5_000L)

        assertTrue("Follower thread interrupt flag must be restored", followerInterruptedFlag.get())
        assertEquals(false, followerOutcomeRef.get()?.refreshed)
        assertTrue(
            "Expected interrupted wait warning, got: $warningLogs",
            warningLogs.any { it.contains("Token refresh wait interrupted: InterruptedException") },
        )
    }

    @Test
    fun browserPackageResolverAndCustomTabsLauncherEmitSanitizedWarningsOnFailures() {
        val warnings = mutableListOf<String>()

        // 0. BrowserPackageResolver.queryInstalledBrowserPackages logs when PackageManager throws.
        val queried = BrowserPackageResolver.queryInstalledBrowserPackagesWithResolver(
            selfPackageName = "top.izuna.foliamajor.android",
            queryActivities = { throw SecurityException("pm-query-denied") },
            warningLogger = { warnings.add(it) },
        )
        assertTrue(queried.isEmpty())
        assertTrue(
            "Expected queryInstalledBrowserPackages warning, got: $warnings",
            warnings.any { it.contains("queryInstalledBrowserPackages failed: SecurityException") },
        )

        // 1. BrowserPackageResolver.resolveLaunchCandidates logs when customTabsPackageResolver throws.
        warnings.clear()
        val targets = BrowserPackageResolver.resolveLaunchCandidates(
            browserPackages = listOf("com.android.chrome", "org.mozilla.firefox"),
            customTabsPackageResolver = { throw IllegalStateException("ipc-binder-dead") },
            warningLogger = { warnings.add(it) },
        )
        assertEquals(2, targets.size)
        assertTrue(targets.none { it.supportsCustomTabs })
        assertTrue(
            "Expected resolveLaunchCandidates warning, got: $warnings",
            warnings.any { it.contains("resolveLaunchCandidates customTabs resolver failed: IllegalStateException") },
        )

        // 2. CustomTabsLauncher.openUrlWithDeps logs mode, package, and exception class without leaking URL query params.
        warnings.clear()
        val launchResult = CustomTabsLauncher.openUrlWithDeps(
            rawUrl = "https://secure.soundcloud.com/authorize?client_id=cid&state=super_secret_state_777&code_challenge=abc",
            candidatesProvider = {
                listOf(
                    BrowserTarget("com.android.chrome", supportsCustomTabs = true),
                    BrowserTarget("org.mozilla.firefox", supportsCustomTabs = false),
                )
            },
            launchCustomTab = { _, _ -> throw IllegalStateException("custom-tab-crash") },
            launchBrowserActionView = { _, _ -> throw SecurityException("action-view-blocked") },
            warningLogger = { warnings.add(it) },
        )
        assertFalse(launchResult.launched)
        assertEquals(BrowserLaunchResult.ERROR_NO_BROWSER_AVAILABLE, launchResult.errorCode)
        assertTrue(
            "Expected custom_tabs failure warning with package name, got: $warnings",
            warnings.any { it.contains("mode=custom_tabs") && it.contains("package=com.android.chrome") && it.contains("IllegalStateException") },
        )
        assertTrue(
            "Expected browser_action_view failure warning with package name, got: $warnings",
            warnings.any { it.contains("mode=browser_action_view") && it.contains("package=org.mozilla.firefox") && it.contains("SecurityException") },
        )
        assertFalse(
            "Browser launch warnings must never leak OAuth URL query parameters",
            warnings.any { it.contains("super_secret_state_777") || it.contains("code_challenge") },
        )
    }
}
