package top.izuna.foliamajor.android

// MainActivity 纯 Kotlin 生命周期协作者（冷启动待交接、Edge-to-Edge 安全区、返回键、内存回收与销毁清理）的 JVM 单元测试。
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.source.DetectedVerificationLink
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

class MainActivityLifecycleCoordinatorTest {

    private val expectedRedirectUri = "folia://oauth/soundcloud/callback"

    @Test
    fun coldStartOAuthRedirectStagesWhenPluginNotReadyDeduplicatesAndSurvivesEarlyOnResume() {
        val intentState = MainActivityIntentState()
        val coordinator = MainActivityPendingHandoffCoordinator(intentState)
        val clearedCount = AtomicInteger(0)
        val deliveredOAuth = mutableListOf<String>()
        val hostResumedCount = AtomicInteger(0)
        val deliveredVerification = mutableListOf<DetectedVerificationLink>()
        val callbackUrl = "$expectedRedirectUri?code=demo_code_1&state=demo_state_1"

        // 插件未就绪时收到 OAuth 回调 -> 暂存并清理 Intent，不立即交付。
        coordinator.handleIncomingOAuthRedirect(
            action = MainActivityPendingHandoffCoordinator.ACTION_VIEW,
            dataUrl = callbackUrl,
            flags = 0,
            expectedRedirectUri = expectedRedirectUri,
            isPluginReady = false,
            onClearConsumedIntent = { clearedCount.incrementAndGet() },
            onDeliverImmediately = { deliveredOAuth.add(it) },
        )
        assertEquals(1, clearedCount.get())
        assertTrue(deliveredOAuth.isEmpty())
        assertTrue(coordinator.hasPendingOAuthCallback())

        // 重复的相同 OAuth Intent 被去重，只清理 Intent 不重复入队。
        coordinator.handleIncomingOAuthRedirect(
            action = MainActivityPendingHandoffCoordinator.ACTION_VIEW,
            dataUrl = callbackUrl,
            flags = 0,
            expectedRedirectUri = expectedRedirectUri,
            isPluginReady = true,
            onClearConsumedIntent = { clearedCount.incrementAndGet() },
            onDeliverImmediately = { deliveredOAuth.add(it) },
        )
        assertEquals(2, clearedCount.get())
        assertTrue(deliveredOAuth.isEmpty())

        // onResume 期间若插件仍为空，不得过早消费待交接数据。
        coordinator.dispatchOnResume(
            pluginAvailable = false,
            onDeliverOAuth = { deliveredOAuth.add(it) },
            onHostResumed = { hostResumedCount.incrementAndGet() },
            onDeliverVerification = { deliveredVerification.add(it) },
            webViewPageLoaded = false,
            onFlushSharedContent = {},
        )
        assertTrue("Pending OAuth callback must be preserved while plugin is unavailable", coordinator.hasPendingOAuthCallback())
        assertTrue(deliveredOAuth.isEmpty())
        assertEquals(0, hostResumedCount.get())

        // 插件就绪后（例如 FoliaAndroidPlugin.load() 或后续 onResume）精确消费一次。
        coordinator.dispatchOnResume(
            pluginAvailable = true,
            onDeliverOAuth = { deliveredOAuth.add(it) },
            onHostResumed = { hostResumedCount.incrementAndGet() },
            onDeliverVerification = { deliveredVerification.add(it) },
            webViewPageLoaded = false,
            onFlushSharedContent = {},
        )
        assertEquals(listOf(callbackUrl), deliveredOAuth)
        assertFalse(coordinator.hasPendingOAuthCallback())
        assertNull(coordinator.consumePendingOAuthCallbackUrl())
        assertEquals("onHostResumed should not fire when pending OAuth was delivered", 0, hostResumedCount.get())

        // 再次 onResume 时已无待交接 OAuth，正常通知 onHostResumed。
        coordinator.dispatchOnResume(
            pluginAvailable = true,
            onDeliverOAuth = { deliveredOAuth.add(it) },
            onHostResumed = { hostResumedCount.incrementAndGet() },
            onDeliverVerification = { deliveredVerification.add(it) },
            webViewPageLoaded = false,
            onFlushSharedContent = {},
        )
        assertEquals(1, hostResumedCount.get())
    }

    @Test
    fun oauthRedirectFiltersHistoryFlagAndUnmatchedUri() {
        val intentState = MainActivityIntentState()
        val coordinator = MainActivityPendingHandoffCoordinator(intentState)
        val clearedCount = AtomicInteger(0)
        val deliveredOAuth = mutableListOf<String>()

        // FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY 必须被忽略。
        coordinator.handleIncomingOAuthRedirect(
            action = MainActivityPendingHandoffCoordinator.ACTION_VIEW,
            dataUrl = "$expectedRedirectUri?code=hist_code&state=hist_state",
            flags = MainActivityPendingHandoffCoordinator.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY,
            expectedRedirectUri = expectedRedirectUri,
            isPluginReady = true,
            onClearConsumedIntent = { clearedCount.incrementAndGet() },
            onDeliverImmediately = { deliveredOAuth.add(it) },
        )
        assertEquals(0, clearedCount.get())
        assertTrue(deliveredOAuth.isEmpty())
        assertFalse(coordinator.hasPendingOAuthCallback())

        // 非匹配的 redirect URI 被忽略。
        coordinator.handleIncomingOAuthRedirect(
            action = MainActivityPendingHandoffCoordinator.ACTION_VIEW,
            dataUrl = "https://example.com/other",
            flags = 0,
            expectedRedirectUri = expectedRedirectUri,
            isPluginReady = true,
            onClearConsumedIntent = { clearedCount.incrementAndGet() },
            onDeliverImmediately = { deliveredOAuth.add(it) },
        )
        assertEquals(0, clearedCount.get())
        assertTrue(deliveredOAuth.isEmpty())
    }

    @Test
    fun shareVerificationLinkStagesWhenPluginNotReadyDeduplicatesAndFiltersHistory() {
        val intentState = MainActivityIntentState()
        val coordinator = MainActivityPendingHandoffCoordinator(intentState)
        val seq = AtomicLong(0L)
        val clearedCount = AtomicInteger(0)
        val deliveredLinks = mutableListOf<DetectedVerificationLink>()
        val verifyUrl = "https://bandcamp.com/login_verify?token=demo_verify_001"

        // 历史恢复启动的分享 Intent 被忽略。
        coordinator.handleIncomingShareIntent(
            input = IncomingShareInput(
                action = IncomingShareIntentResolver.ACTION_SEND,
                mimeType = "text/plain",
                flags = IncomingShareIntentResolver.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY,
                extraText = "Verify: $verifyUrl",
            ),
            isPluginReady = false,
            isWebViewLoaded = false,
            nextSeq = { seq.incrementAndGet() },
            onClearConsumedIntent = { clearedCount.incrementAndGet() },
            onDeliverVerificationImmediately = { deliveredLinks.add(it) },
            onFlushSharedContent = {},
        )
        assertEquals(0, clearedCount.get())
        assertFalse(coordinator.hasPendingVerificationLink())

        // 插件未就绪时收到验证链接 -> 暂存并清理 Intent。
        coordinator.handleIncomingShareIntent(
            input = IncomingShareInput(
                action = IncomingShareIntentResolver.ACTION_SEND,
                mimeType = "text/plain",
                flags = 0,
                extraText = "Verify: $verifyUrl",
            ),
            isPluginReady = false,
            isWebViewLoaded = false,
            nextSeq = { seq.incrementAndGet() },
            onClearConsumedIntent = { clearedCount.incrementAndGet() },
            onDeliverVerificationImmediately = { deliveredLinks.add(it) },
            onFlushSharedContent = {},
        )
        assertEquals(1, clearedCount.get())
        assertTrue(coordinator.hasPendingVerificationLink())
        assertTrue(deliveredLinks.isEmpty())

        // 重复的相同验证链接被去重。
        coordinator.handleIncomingShareIntent(
            input = IncomingShareInput(
                action = IncomingShareIntentResolver.ACTION_SEND,
                mimeType = "text/plain",
                flags = 0,
                extraText = "Verify: $verifyUrl",
            ),
            isPluginReady = true,
            isWebViewLoaded = true,
            nextSeq = { seq.incrementAndGet() },
            onClearConsumedIntent = { clearedCount.incrementAndGet() },
            onDeliverVerificationImmediately = { deliveredLinks.add(it) },
            onFlushSharedContent = {},
        )
        assertEquals(2, clearedCount.get())
        assertTrue(deliveredLinks.isEmpty())

        // onResume 期间插件尚未就绪 -> 保留验证链接。
        coordinator.dispatchOnResume(
            pluginAvailable = false,
            onDeliverOAuth = {},
            onHostResumed = {},
            onDeliverVerification = { deliveredLinks.add(it) },
            webViewPageLoaded = false,
            onFlushSharedContent = {},
        )
        assertTrue(coordinator.hasPendingVerificationLink())

        // 插件主动消费（模拟 FoliaAndroidPlugin.load()）精确交付一次。
        val consumed = coordinator.consumePendingVerificationLink()
        assertEquals(DetectedVerificationLink("bandcamp", verifyUrl), consumed)
        assertNull(coordinator.consumePendingVerificationLink())
        assertFalse(coordinator.hasPendingVerificationLink())
    }

    @Test
    fun sharedContentStagesUntilWebViewLoadedThenFlushesOnce() {
        val intentState = MainActivityIntentState()
        val coordinator = MainActivityPendingHandoffCoordinator(intentState)
        val seq = AtomicLong(0L)
        val flushed = mutableListOf<SharedContentPayload>()

        coordinator.handleIncomingShareIntent(
            input = IncomingShareInput(
                action = IncomingShareIntentResolver.ACTION_SEND,
                mimeType = "text/plain",
                flags = 0,
                extraText = "Check this track https://music.163.com/song?id=12345",
            ),
            isPluginReady = false,
            isWebViewLoaded = false,
            nextSeq = { seq.incrementAndGet() },
            onClearConsumedIntent = {},
            onDeliverVerificationImmediately = {},
            onFlushSharedContent = { flushed.add(it) },
        )
        assertTrue(coordinator.hasPendingSharedContent())
        assertTrue(flushed.isEmpty())

        coordinator.dispatchOnResume(
            pluginAvailable = false,
            onDeliverOAuth = {},
            onHostResumed = {},
            onDeliverVerification = {},
            webViewPageLoaded = true,
            onFlushSharedContent = { flushed.add(it) },
        )
        assertEquals(1, flushed.size)
        assertEquals("https://music.163.com/song?id=12345", flushed[0].url)
        assertFalse(coordinator.hasPendingSharedContent())
    }

    @Test
    fun intentStateSplitsOneTimeSecurityDedupeFromRepeatableUserIntents() {
        assertEquals(
            MainActivityIntentState.IntentDedupePolicy.ONE_TIME_PERSISTENT,
            MainActivityIntentState.dedupePolicyFor(MainActivityIntentState.KIND_OAUTH_REDIRECT),
        )
        assertEquals(
            MainActivityIntentState.IntentDedupePolicy.ONE_TIME_PERSISTENT,
            MainActivityIntentState.dedupePolicyFor(MainActivityIntentState.KIND_SHARE_VERIFICATION),
        )
        assertEquals(
            MainActivityIntentState.IntentDedupePolicy.REPEATABLE_CONSUMPTION,
            MainActivityIntentState.dedupePolicyFor(MainActivityIntentState.KIND_EXTERNAL_AUDIO),
        )
        assertEquals(
            MainActivityIntentState.IntentDedupePolicy.REPEATABLE_CONSUMPTION,
            MainActivityIntentState.dedupePolicyFor(MainActivityIntentState.KIND_DEEP_LINK),
        )
        assertEquals(
            MainActivityIntentState.IntentDedupePolicy.REPEATABLE_CONSUMPTION,
            MainActivityIntentState.dedupePolicyFor(MainActivityIntentState.KIND_SHARE_CONTENT),
        )

        val state = MainActivityIntentState()
        // Repeatable user intents always return true for non-blank payloads and never pollute persisted fingerprints.
        assertTrue(state.markConsumedIfNew(MainActivityIntentState.KIND_EXTERNAL_AUDIO, "android.intent.action.VIEW:content://media/external/audio/1"))
        assertTrue(state.markConsumedIfNew(MainActivityIntentState.KIND_EXTERNAL_AUDIO, "android.intent.action.VIEW:content://media/external/audio/1"))
        assertTrue(state.markConsumedIfNew(MainActivityIntentState.KIND_DEEP_LINK, "folia://open/settings"))
        assertTrue(state.markConsumedIfNew(MainActivityIntentState.KIND_DEEP_LINK, "folia://open/settings"))
        assertTrue(state.markConsumedIfNew(MainActivityIntentState.KIND_SHARE_CONTENT, "https://music.163.com/song?id=186016"))
        assertTrue(state.markConsumedIfNew(MainActivityIntentState.KIND_SHARE_CONTENT, "https://music.163.com/song?id=186016"))
        assertTrue("Repeatable intents must not write permanent fingerprints", state.exportFingerprints().isEmpty())

        // Blank payloads remain rejected.
        assertFalse(state.markConsumedIfNew(MainActivityIntentState.KIND_EXTERNAL_AUDIO, "   "))

        // One-time security intents remain permanently deduplicated and persisted as SHA-256 fingerprints.
        val oauthUrl = "$expectedRedirectUri?code=once_code&state=once_state"
        val verifyUrl = "https://bandcamp.com/login_verify?token=once_tok"
        assertTrue(state.markConsumedIfNew(MainActivityIntentState.KIND_OAUTH_REDIRECT, oauthUrl))
        assertFalse(state.markConsumedIfNew(MainActivityIntentState.KIND_OAUTH_REDIRECT, oauthUrl))
        assertTrue(state.markConsumedIfNew(MainActivityIntentState.KIND_SHARE_VERIFICATION, verifyUrl))
        assertFalse(state.markConsumedIfNew(MainActivityIntentState.KIND_SHARE_VERIFICATION, verifyUrl))
        assertEquals(2, state.exportFingerprints().size)

        // Persisted state restores one-time blocks without storing plaintext tokens.
        val saved = state.saveToMap()
        val serialized = saved.toString()
        assertFalse(serialized.contains("once_code"))
        assertFalse(serialized.contains("once_state"))
        assertFalse(serialized.contains("once_tok"))

        val restored = MainActivityIntentState()
        restored.restoreFromMap(saved)
        assertFalse(restored.markConsumedIfNew(MainActivityIntentState.KIND_OAUTH_REDIRECT, oauthUrl))
        assertFalse(restored.markConsumedIfNew(MainActivityIntentState.KIND_SHARE_VERIFICATION, verifyUrl))
        assertTrue(restored.markConsumedIfNew(MainActivityIntentState.KIND_EXTERNAL_AUDIO, "android.intent.action.VIEW:content://media/external/audio/1"))
    }

    @Test
    fun unifiedCoordinatorAllowsRepeatedDeepLinkShareAndAudioWhileBlockingOAuthAndVerificationReplay() {
        val intentState = MainActivityIntentState()
        val coordinator = MainActivityPendingHandoffCoordinator(intentState)
        val seq = AtomicLong(0L)
        val clearedCount = AtomicInteger(0)
        val deliveredOAuth = mutableListOf<String>()
        val deliveredVerifications = mutableListOf<DetectedVerificationLink>()
        val deliveredExternal = mutableListOf<ExternalIntentPayload>()

        fun dispatch(input: IncomingIntentInput, isRestoredFromSavedState: Boolean = false) {
            coordinator.handleIncomingIntent(
                input = input,
                isPluginReady = true,
                isWebViewLoaded = true,
                nextSeq = { seq.incrementAndGet() },
                onClearConsumedIntent = { clearedCount.incrementAndGet() },
                onDeliverOAuthImmediately = { deliveredOAuth.add(it) },
                onDeliverVerificationImmediately = { deliveredVerifications.add(it) },
                onDeliverExternalIntentImmediately = { deliveredExternal.add(it) },
                isRestoredFromSavedState = isRestoredFromSavedState,
            )
        }

        // 1. Static deep link delivered twice -> both succeed and clear consumed intent.
        val deepLinkInput = IncomingIntentInput(
            action = IncomingIntentParser.ACTION_VIEW,
            dataUri = "folia://open/settings",
        )
        dispatch(deepLinkInput)
        dispatch(deepLinkInput)
        assertEquals(2, deliveredExternal.size)
        assertEquals("deeplink", deliveredExternal[0].kind)
        assertEquals("settings", deliveredExternal[0].target)
        assertEquals("deeplink", deliveredExternal[1].kind)
        assertEquals("settings", deliveredExternal[1].target)
        assertTrue(deliveredExternal[1].seq > deliveredExternal[0].seq)

        // 2. Shared music link delivered twice -> both succeed.
        val shareInput = IncomingIntentInput(
            action = IncomingIntentParser.ACTION_SEND,
            mimeType = "text/plain",
            extraText = "https://music.163.com/song?id=186016",
        )
        dispatch(shareInput)
        dispatch(shareInput)
        assertEquals(4, deliveredExternal.size)
        assertEquals("share", deliveredExternal[2].kind)
        assertEquals("share", deliveredExternal[3].kind)
        assertEquals("https://music.163.com/song?id=186016", deliveredExternal[3].url)

        // 3. External audio opened twice -> both succeed.
        val audioUri = "folia-external-audio://staged/0123456789abcdef0123456789abcdef"
        val audioInput = IncomingIntentInput(
            action = IncomingIntentParser.ACTION_VIEW,
            dataUri = audioUri,
            mimeType = "audio/mpeg",
        )
        dispatch(audioInput)
        dispatch(audioInput)
        assertEquals(6, deliveredExternal.size)
        assertEquals("audio", deliveredExternal[4].kind)
        assertEquals("audio", deliveredExternal[5].kind)
        assertEquals(audioUri, deliveredExternal[5].audioUri)
        assertEquals(6, clearedCount.get())

        // 4. Activity recreation from savedInstanceState with un-cleared launch intent must NOT replay,
        //    but must still clear the intent to ACTION_MAIN.
        dispatch(deepLinkInput, isRestoredFromSavedState = true)
        dispatch(audioInput, isRestoredFromSavedState = true)
        assertEquals(6, deliveredExternal.size)
        assertEquals(8, clearedCount.get())

        // 5. FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY continues to be ignored without delivering.
        dispatch(
            deepLinkInput.copy(flags = IncomingIntentParser.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY),
        )
        assertEquals(6, deliveredExternal.size)
        assertEquals(8, clearedCount.get())

        // 6. OAuth callback delivered twice -> second replay is still blocked.
        val oauthInput = IncomingIntentInput(
            action = IncomingIntentParser.ACTION_VIEW,
            dataUri = "$expectedRedirectUri?code=replay_code&state=replay_state",
            expectedOAuthRedirectUri = expectedRedirectUri,
        )
        dispatch(oauthInput)
        dispatch(oauthInput)
        assertEquals(1, deliveredOAuth.size)
        assertEquals(10, clearedCount.get())

        // 7. Verification link delivered twice -> second replay is still blocked.
        val verifyInput = IncomingIntentInput(
            action = IncomingIntentParser.ACTION_SEND,
            mimeType = "text/plain",
            extraText = "Verify: https://bandcamp.com/login_verify?token=replay_verify_001",
        )
        dispatch(verifyInput)
        dispatch(verifyInput)
        assertEquals(1, deliveredVerifications.size)
        assertEquals(12, clearedCount.get())
    }

    @Test
    fun edgeToEdgePolicyComputesNormalImmersiveAndImeSafeAreaForwarding() {
        val sysAndCutout = EdgeInsetsPx(left = 0, top = 96, right = 0, bottom = 72)
        val cutoutOnly = EdgeInsetsPx(left = 0, top = 66, right = 0, bottom = 0)

        // 普通模式、无软键盘：decorView 底边距为 0，转发完整 systemBars + cutout。
        val normal = MainActivityEdgeToEdgePolicy.compute(
            immersive = false,
            imeVisible = false,
            imeBottomPx = 0,
            systemBarsAndCutout = sysAndCutout,
            displayCutout = cutoutOnly,
            density = 3f,
            statusBarVisible = true,
            navigationBarVisible = true,
        )
        assertEquals(0, normal.decorBottomPaddingPx)
        assertEquals(sysAndCutout, normal.forwardedInsets)
        assertEquals(EdgeInsetsPx(left = 0, top = 0, right = 0, bottom = 0), normal.forwardedImeInsets)
        assertEquals(SafeInsetsDp(top = 32, right = 0, bottom = 24, left = 0), normal.systemBarsState.insets)
        assertFalse(normal.systemBarsState.immersive)
        assertFalse(normal.systemBarsState.isInMultiWindowMode)

        // 普通模式、软键盘弹出：decorView 应用 IME 底部 padding，转发底部安全区与 IME insets 全部归零避免视口双重压缩。
        val normalWithIme = MainActivityEdgeToEdgePolicy.compute(
            immersive = false,
            imeVisible = true,
            imeBottomPx = 840,
            systemBarsAndCutout = sysAndCutout,
            displayCutout = cutoutOnly,
            density = 3f,
            statusBarVisible = true,
            navigationBarVisible = true,
            imeInsets = EdgeInsetsPx(left = 0, top = 0, right = 0, bottom = 840),
        )
        assertEquals(840, normalWithIme.decorBottomPaddingPx)
        assertEquals(EdgeInsetsPx(left = 0, top = 96, right = 0, bottom = 0), normalWithIme.forwardedInsets)
        assertEquals(EdgeInsetsPx(left = 0, top = 0, right = 0, bottom = 0), normalWithIme.forwardedImeInsets)
        assertEquals(SafeInsetsDp(top = 32, right = 0, bottom = 0, left = 0), normalWithIme.systemBarsState.insets)

        // 沉浸式模式：仅转发物理刘海 cutout，忽略临时滑出的系统栏。
        val immersive = MainActivityEdgeToEdgePolicy.compute(
            immersive = true,
            imeVisible = false,
            imeBottomPx = 0,
            systemBarsAndCutout = sysAndCutout,
            displayCutout = cutoutOnly,
            density = 3f,
            statusBarVisible = false,
            navigationBarVisible = false,
        )
        assertEquals(0, immersive.decorBottomPaddingPx)
        assertEquals(cutoutOnly, immersive.forwardedInsets)
        assertEquals(SafeInsetsDp(top = 22, right = 0, bottom = 0, left = 0), immersive.systemBarsState.insets)
        assertTrue(immersive.systemBarsState.immersive)
        assertFalse(immersive.systemBarsState.isInMultiWindowMode)

        // 多窗口 / 分屏模式下即使请求沉浸式，也强制降级为非沉浸并保留完整 systemBars（含 captionBar）与 cutout。
        val freeformSysAndCutout = EdgeInsetsPx(left = 0, top = 120, right = 0, bottom = 72)
        val multiWindowImmersive = MainActivityEdgeToEdgePolicy.compute(
            immersive = true,
            imeVisible = false,
            imeBottomPx = 0,
            systemBarsAndCutout = freeformSysAndCutout,
            displayCutout = cutoutOnly,
            density = 3f,
            statusBarVisible = true,
            navigationBarVisible = true,
            isInMultiWindowMode = true,
        )
        assertEquals(0, multiWindowImmersive.decorBottomPaddingPx)
        assertEquals(freeformSysAndCutout, multiWindowImmersive.forwardedInsets)
        assertEquals(
            SafeInsetsDp(top = 40, right = 0, bottom = 24, left = 0),
            multiWindowImmersive.systemBarsState.insets,
        )
        assertFalse(multiWindowImmersive.systemBarsState.immersive)
        assertTrue(multiWindowImmersive.systemBarsState.statusBarVisible)
        assertTrue(multiWindowImmersive.systemBarsState.navigationBarVisible)
        assertTrue(multiWindowImmersive.systemBarsState.isInMultiWindowMode)
    }

    @Test
    fun edgeToEdgePolicyDeductsOnlyAbsorbedImeBottomPixelsAndPreservesFloatingAndPartialOverlap() {
        val sysAndCutout = EdgeInsetsPx(left = 0, top = 96, right = 0, bottom = 72)
        val cutoutOnly = EdgeInsetsPx(left = 0, top = 66, right = 0, bottom = 0)

        // 悬浮键盘 / 分屏上方窗口：imeVisible=true 但 imeBottomPx=0，保留完整底部安全区。
        val floatingIme = MainActivityEdgeToEdgePolicy.compute(
            immersive = false,
            imeVisible = true,
            imeBottomPx = 0,
            systemBarsAndCutout = sysAndCutout,
            displayCutout = cutoutOnly,
            density = 3f,
            statusBarVisible = true,
            navigationBarVisible = true,
            imeInsets = EdgeInsetsPx(left = 0, top = 0, right = 0, bottom = 0),
        )
        assertEquals(0, floatingIme.decorBottomPaddingPx)
        assertEquals(sysAndCutout, floatingIme.forwardedInsets)
        assertEquals(EdgeInsetsPx(left = 0, top = 0, right = 0, bottom = 0), floatingIme.forwardedImeInsets)
        assertEquals(SafeInsetsDp(top = 32, right = 0, bottom = 24, left = 0), floatingIme.systemBarsState.insets)

        // 部分重叠：decorView 吸收 30px，仅扣减 30px，剩余 42px (14dp) 由 forwardedInsets 与 SystemBarsState 一致透传。
        val partialIme = MainActivityEdgeToEdgePolicy.compute(
            immersive = false,
            imeVisible = true,
            imeBottomPx = 30,
            systemBarsAndCutout = sysAndCutout,
            displayCutout = cutoutOnly,
            density = 3f,
            statusBarVisible = true,
            navigationBarVisible = true,
            imeInsets = EdgeInsetsPx(left = 0, top = 0, right = 0, bottom = 30),
        )
        assertEquals(30, partialIme.decorBottomPaddingPx)
        assertEquals(EdgeInsetsPx(left = 0, top = 96, right = 0, bottom = 42), partialIme.forwardedInsets)
        assertEquals(sysAndCutout.bottom, partialIme.decorBottomPaddingPx + partialIme.forwardedInsets.bottom)
        assertEquals(EdgeInsetsPx(left = 0, top = 0, right = 0, bottom = 0), partialIme.forwardedImeInsets)
        assertEquals(SafeInsetsDp(top = 32, right = 0, bottom = 14, left = 0), partialIme.systemBarsState.insets)

        // 负值 imeBottomPx 钳制为 0，不影响底部安全区。
        val negativeIme = MainActivityEdgeToEdgePolicy.compute(
            immersive = false,
            imeVisible = true,
            imeBottomPx = -24,
            systemBarsAndCutout = sysAndCutout,
            displayCutout = cutoutOnly,
            density = 3f,
            statusBarVisible = true,
            navigationBarVisible = true,
        )
        assertEquals(0, negativeIme.decorBottomPaddingPx)
        assertEquals(72, negativeIme.forwardedInsets.bottom)
        assertEquals(24, negativeIme.systemBarsState.insets.bottom)

        // 多窗口 + 悬浮键盘：保持非沉浸并完整保留底部导航栏安全区。
        val multiWindowFloating = MainActivityEdgeToEdgePolicy.compute(
            immersive = true,
            imeVisible = true,
            imeBottomPx = 0,
            systemBarsAndCutout = sysAndCutout,
            displayCutout = cutoutOnly,
            density = 3f,
            statusBarVisible = true,
            navigationBarVisible = true,
            isInMultiWindowMode = true,
        )
        assertEquals(0, multiWindowFloating.decorBottomPaddingPx)
        assertEquals(72, multiWindowFloating.forwardedInsets.bottom)
        assertEquals(24, multiWindowFloating.systemBarsState.insets.bottom)
        assertFalse(multiWindowFloating.systemBarsState.immersive)
        assertTrue(multiWindowFloating.systemBarsState.isInMultiWindowMode)

        // 多窗口 + 部分 IME 重叠：按像素准确扣减。
        val multiWindowPartial = MainActivityEdgeToEdgePolicy.compute(
            immersive = true,
            imeVisible = true,
            imeBottomPx = 36,
            systemBarsAndCutout = sysAndCutout,
            displayCutout = cutoutOnly,
            density = 3f,
            statusBarVisible = true,
            navigationBarVisible = true,
            isInMultiWindowMode = true,
        )
        assertEquals(36, multiWindowPartial.decorBottomPaddingPx)
        assertEquals(36, multiWindowPartial.forwardedInsets.bottom)
        assertEquals(12, multiWindowPartial.systemBarsState.insets.bottom)
    }

    @Test
    fun backPolicyHandlesHandledUnhandledNullAndMissingWebView() {
        assertTrue(MainActivityBackPolicy.BACK_DISPATCH_SCRIPT.contains("folia-android-back"))
        assertEquals(
            MainActivityBackDecision.HANDLED_BY_WEB,
            MainActivityBackPolicy.resolveBackDecision(hasWebView = true, jsResult = "\"handled\""),
        )
        assertEquals(
            MainActivityBackDecision.HANDLED_BY_WEB,
            MainActivityBackPolicy.resolveBackDecision(hasWebView = true, jsResult = "handled"),
        )
        assertEquals(
            MainActivityBackDecision.MOVE_TASK_TO_BACK,
            MainActivityBackPolicy.resolveBackDecision(hasWebView = true, jsResult = "\"unhandled\""),
        )
        assertEquals(
            MainActivityBackDecision.MOVE_TASK_TO_BACK,
            MainActivityBackPolicy.resolveBackDecision(hasWebView = true, jsResult = "null"),
        )
        assertEquals(
            MainActivityBackDecision.MOVE_TASK_TO_BACK,
            MainActivityBackPolicy.resolveBackDecision(hasWebView = true, jsResult = null),
        )
        assertEquals(
            MainActivityBackDecision.MOVE_TASK_TO_BACK,
            MainActivityBackPolicy.resolveBackDecision(hasWebView = false, jsResult = "\"handled\""),
        )
    }

    @Test
    fun lifecycleCleanupRespectsTrimMemoryThresholdAndDestroyOrder() {
        val asyncTasks = mutableListOf<Runnable>()
        val evictCount = AtomicInteger(0)

        // 低于 TRIM_MEMORY_RUNNING_LOW (10) 不驱逐。
        assertFalse(
            MainActivityLifecycleCleanup.handleTrimMemory(
                level = MainActivityLifecycleCleanup.TRIM_MEMORY_RUNNING_LOW - 1,
                isPlaybackActive = false,
                executeAsync = { asyncTasks.add(it) },
                evictIdleConnections = { evictCount.incrementAndGet() },
            ),
        )
        // 普通切后台信号 TRIM_MEMORY_UI_HIDDEN (20) 无论是否播放均不驱逐空闲连接池。
        assertFalse(
            MainActivityLifecycleCleanup.handleTrimMemory(
                level = MainActivityLifecycleCleanup.TRIM_MEMORY_UI_HIDDEN,
                isPlaybackActive = false,
                executeAsync = { asyncTasks.add(it) },
                evictIdleConnections = { evictCount.incrementAndGet() },
            ),
        )
        assertFalse(
            MainActivityLifecycleCleanup.handleTrimMemory(
                level = MainActivityLifecycleCleanup.TRIM_MEMORY_UI_HIDDEN,
                isPlaybackActive = true,
                executeAsync = { asyncTasks.add(it) },
                evictIdleConnections = { evictCount.incrementAndGet() },
            ),
        )
        // 活跃播放期间，非临界信号 TRIM_MEMORY_RUNNING_LOW (10) 与 TRIM_MEMORY_BACKGROUND (40) 不驱逐连接池。
        assertFalse(
            MainActivityLifecycleCleanup.handleTrimMemory(
                level = MainActivityLifecycleCleanup.TRIM_MEMORY_RUNNING_LOW,
                isPlaybackActive = true,
                executeAsync = { asyncTasks.add(it) },
                evictIdleConnections = { evictCount.incrementAndGet() },
            ),
        )
        assertFalse(
            MainActivityLifecycleCleanup.handleTrimMemory(
                level = MainActivityLifecycleCleanup.TRIM_MEMORY_BACKGROUND,
                isPlaybackActive = true,
                executeAsync = { asyncTasks.add(it) },
                evictIdleConnections = { evictCount.incrementAndGet() },
            ),
        )
        assertTrue(asyncTasks.isEmpty())
        assertEquals(0, evictCount.get())

        // 非播放状态下，TRIM_MEMORY_RUNNING_LOW (10) 与 TRIM_MEMORY_BACKGROUND (40) 按策略异步驱逐。
        assertTrue(
            MainActivityLifecycleCleanup.handleTrimMemory(
                level = MainActivityLifecycleCleanup.TRIM_MEMORY_RUNNING_LOW,
                isPlaybackActive = false,
                executeAsync = { asyncTasks.add(it) },
                evictIdleConnections = { evictCount.incrementAndGet() },
            ),
        )
        assertTrue(
            MainActivityLifecycleCleanup.handleTrimMemory(
                level = MainActivityLifecycleCleanup.TRIM_MEMORY_BACKGROUND,
                isPlaybackActive = false,
                executeAsync = { asyncTasks.add(it) },
                evictIdleConnections = { evictCount.incrementAndGet() },
            ),
        )
        // 真实内存压力级别（RUNNING_CRITICAL=15、MODERATE=60、COMPLETE=80）即使活跃播放也异步驱逐空闲连接。
        assertTrue(
            MainActivityLifecycleCleanup.handleTrimMemory(
                level = MainActivityLifecycleCleanup.TRIM_MEMORY_RUNNING_CRITICAL,
                isPlaybackActive = true,
                executeAsync = { asyncTasks.add(it) },
                evictIdleConnections = { evictCount.incrementAndGet() },
            ),
        )
        assertTrue(
            MainActivityLifecycleCleanup.handleTrimMemory(
                level = MainActivityLifecycleCleanup.TRIM_MEMORY_MODERATE,
                isPlaybackActive = true,
                executeAsync = { asyncTasks.add(it) },
                evictIdleConnections = { evictCount.incrementAndGet() },
            ),
        )
        assertTrue(
            MainActivityLifecycleCleanup.handleTrimMemory(
                level = MainActivityLifecycleCleanup.TRIM_MEMORY_COMPLETE,
                isPlaybackActive = true,
                executeAsync = { asyncTasks.add(it) },
                evictIdleConnections = { evictCount.incrementAndGet() },
            ),
        )
        assertEquals(5, asyncTasks.size)
        assertEquals("Eviction must be dispatched asynchronously", 0, evictCount.get())
        asyncTasks.forEach { it.run() }
        assertEquals(5, evictCount.get())

        // onDestroy 严格按顺序清理：取消请求 -> 关闭 neteaseBridge -> 销毁登录弹窗。
        val destroySteps = mutableListOf<String>()
        MainActivityLifecycleCleanup.handleDestroy(
            cancelScopedRequests = { destroySteps.add("cancel_http") },
            closeNeteaseBridge = { destroySteps.add("close_netease_bridge") },
            dismissLoginDialog = { destroySteps.add("dismiss_login_dialog") },
        )
        assertEquals(
            listOf("cancel_http", "close_netease_bridge", "dismiss_login_dialog"),
            destroySteps,
        )
    }

    @Test
    fun pageReloadUrlFilterAcceptsAppOriginsAndIgnoresNonAppNavigations() {
        assertTrue(FoliaBridgeWebViewClient.shouldTriggerPageReloadStarted("https://localhost/"))
        assertTrue(FoliaBridgeWebViewClient.shouldTriggerPageReloadStarted("https://localhost/index.html?android=1#player"))
        assertTrue(FoliaBridgeWebViewClient.shouldTriggerPageReloadStarted("http://127.0.0.1:5173/"))
        assertTrue(FoliaBridgeWebViewClient.shouldTriggerPageReloadStarted("capacitor://localhost/"))

        assertFalse(FoliaBridgeWebViewClient.shouldTriggerPageReloadStarted(null))
        assertFalse(FoliaBridgeWebViewClient.shouldTriggerPageReloadStarted(""))
        assertFalse(FoliaBridgeWebViewClient.shouldTriggerPageReloadStarted("about:blank"))
        assertFalse(FoliaBridgeWebViewClient.shouldTriggerPageReloadStarted("javascript:void(0)"))
        assertFalse(FoliaBridgeWebViewClient.shouldTriggerPageReloadStarted("data:text/html,hello"))
        assertFalse(FoliaBridgeWebViewClient.shouldTriggerPageReloadStarted("https://example.com/oauth/callback"))
    }

    @Test
    fun mainActivityHandlePageReloadStartedResetsBackInterceptionAndMediaBridge() {
        val unsafeClass = Class.forName("sun.misc.Unsafe")
        val theUnsafeField = unsafeClass.getDeclaredField("theUnsafe").apply { isAccessible = true }
        val unsafe = theUnsafeField.get(null)
        val allocateInstance = unsafeClass.getMethod("allocateInstance", Class::class.java)
        val activity = allocateInstance.invoke(unsafe, MainActivity::class.java) as MainActivity

        val backControllerField = MainActivity::class.java.getDeclaredField("backInterceptionController").apply {
            isAccessible = true
        }
        val backController = BackInterceptionStateController()
        backControllerField.set(activity, backController)

        val gestureTrackerField = MainActivity::class.java.getDeclaredField("gestureExclusionTracker").apply {
            isAccessible = true
        }
        gestureTrackerField.set(activity, SystemGestureExclusionTracker())

        val sdkField = MainActivity::class.java.getDeclaredField("sdkIntProvider").apply {
            isAccessible = true
        }
        val sdk24: SdkIntProvider = { 24 }
        sdkField.set(activity, sdk24)

        val backStates = mutableListOf<Boolean>()
        val backSetterField = MainActivity::class.java.getDeclaredField("backCallbackEnabledSetter").apply {
            isAccessible = true
        }
        backSetterField.set(activity, { enabled: Boolean -> backStates.add(enabled) })

        activity.setBackInterceptionEnabled(true)
        assertEquals(listOf(true), backStates)

        val mediaResetCount = AtomicInteger(0)
        val stagedExportResetCount = AtomicInteger(0)
        activity.handlePageReloadStarted(
            onResetMediaBridge = { mediaResetCount.incrementAndGet() },
            onResetStagedExport = { stagedExportResetCount.incrementAndGet() },
        )

        assertEquals(listOf(true, false), backStates)
        assertEquals(1, mediaResetCount.get())
        assertEquals(1, stagedExportResetCount.get())
    }

    @Test
    fun handlePageReloadStartedResetsWebViewPageLoadedAndStagesExternalIntentAndSharedContentUntilNextPageReady() {
        val unsafeClass = Class.forName("sun.misc.Unsafe")
        val theUnsafeField = unsafeClass.getDeclaredField("theUnsafe").apply {
            isAccessible = true
        }
        val unsafe = theUnsafeField.get(null)
        val allocateInstance = unsafeClass.getMethod("allocateInstance", Class::class.java)
        val activity = allocateInstance.invoke(unsafe, MainActivity::class.java) as MainActivity

        MainActivity::class.java.getDeclaredField("backInterceptionController").apply {
            isAccessible = true
            set(activity, BackInterceptionStateController())
        }
        MainActivity::class.java.getDeclaredField("gestureExclusionTracker").apply {
            isAccessible = true
            set(activity, SystemGestureExclusionTracker())
        }
        val sdk24: SdkIntProvider = { 24 }
        MainActivity::class.java.getDeclaredField("sdkIntProvider").apply {
            isAccessible = true
            set(activity, sdk24)
        }
        MainActivity::class.java.getDeclaredField("backCallbackEnabledSetter").apply {
            isAccessible = true
            set(activity, { _: Boolean -> })
        }

        // 1. Page was previously loaded; handlePageReloadStarted must reset webViewPageLoaded to false.
        activity.webViewPageLoaded = true
        activity.handlePageReloadStarted(
            onResetMediaBridge = {},
            onResetStagedExport = {},
        )
        assertFalse("handlePageReloadStarted must reset webViewPageLoaded to false", activity.webViewPageLoaded)

        // 2. External intent and shared content arriving during the reload window must be staged, not delivered.
        val coordinator = MainActivityPendingHandoffCoordinator(MainActivityIntentState())
        val seq = AtomicLong(10L)
        val deliveredExternal = mutableListOf<ExternalIntentPayload>()
        val deliveredShared = mutableListOf<SharedContentPayload>()

        coordinator.handleIncomingIntent(
            input = IncomingIntentInput(
                action = MainActivityPendingHandoffCoordinator.ACTION_VIEW,
                dataUri = "folia://search?q=Chopin",
            ),
            isPluginReady = true,
            isWebViewLoaded = activity.webViewPageLoaded,
            nextSeq = { seq.incrementAndGet() },
            onClearConsumedIntent = {},
            onDeliverOAuthImmediately = {},
            onDeliverVerificationImmediately = {},
            onDeliverExternalIntentImmediately = { deliveredExternal.add(it) },
        )
        coordinator.handleIncomingShareIntent(
            input = IncomingShareInput(
                action = IncomingShareIntentResolver.ACTION_SEND,
                mimeType = "text/plain",
                flags = 0,
                extraText = "https://music.163.com/#/song?id=123456",
                extraSubject = "Shared Song",
            ),
            isPluginReady = true,
            isWebViewLoaded = activity.webViewPageLoaded,
            nextSeq = { seq.incrementAndGet() },
            onClearConsumedIntent = {},
            onDeliverVerificationImmediately = {},
            onFlushSharedContent = { deliveredShared.add(it) },
        )

        assertTrue("External intent must be staged while reload is in progress", deliveredExternal.isEmpty())
        assertTrue("Shared content must be staged while reload is in progress", deliveredShared.isEmpty())

        // 3. Early onResume during reload must keep staged shared content intact.
        coordinator.dispatchOnResume(
            pluginAvailable = true,
            onDeliverOAuth = {},
            onHostResumed = {},
            onDeliverVerification = {},
            webViewPageLoaded = activity.webViewPageLoaded,
            onFlushSharedContent = { deliveredShared.add(it) },
        )
        assertTrue("onResume must not flush shared content before page reload finishes", deliveredShared.isEmpty())

        // 4. Next onPageReady restores webViewPageLoaded = true and flushes both staged payloads once.
        activity.webViewPageLoaded = true
        coordinator.consumePendingSharedContent()?.let { deliveredShared.add(it) }
        coordinator.flushPendingExternalIntentIfReady(
            isPluginReady = true,
            isWebViewLoaded = activity.webViewPageLoaded,
            onDeliver = { deliveredExternal.add(it) },
        )

        assertEquals(1, deliveredExternal.size)
        assertEquals("deeplink", deliveredExternal.single().kind)
        assertEquals("Chopin", deliveredExternal.single().query)
        assertEquals(1, deliveredShared.size)
        assertEquals("https://music.163.com/#/song?id=123456", deliveredShared.single().text)

        // Second flush does not duplicate delivery.
        coordinator.flushPendingExternalIntentIfReady(
            isPluginReady = true,
            isWebViewLoaded = activity.webViewPageLoaded,
            onDeliver = { deliveredExternal.add(it) },
        )
        assertNull(coordinator.consumePendingSharedContent())
        assertEquals(1, deliveredExternal.size)
    }

    @Test
    fun windowResyncCoordinatorPreservesExecutionOrderAndUsesLatestMultiWindowOnPostedFrame() {
        val events = mutableListOf<String>()
        val postedTasks = mutableListOf<Runnable>()
        var currentMultiWindow = true

        MainActivityWindowResyncCoordinator.resyncOnWindowOrConfigChange(
            uiMode = 0x20,
            initialMultiWindow = true,
            latestMultiWindowProvider = { currentMultiWindow },
            clearGestureExclusionRects = { events.add("clear_gesture") },
            handleUiModeConfigurationChange = { mode -> events.add("ui_mode:$mode") },
            notifyActiveLoginDialog = { events.add("notify_login_dialog") },
            applyImmersiveForMultiWindow = { mw -> events.add("immersive:$mw") },
            applyNativeSurfaceBackground = { events.add("native_bg") },
            requestApplyInsets = { events.add("request_insets") },
            postToNextFrame = { task ->
                events.add("post_scheduled")
                postedTasks.add(task)
            },
            dispatchGestureExclusionResyncToWebView = { events.add("dispatch_gesture_resync") },
            reprojectFoldablePosture = { events.add("reproject_foldable") },
        )

        assertEquals(
            listOf(
                "clear_gesture",
                "ui_mode:32",
                "notify_login_dialog",
                "immersive:true",
                "native_bg",
                "request_insets",
                "post_scheduled",
            ),
            events,
        )
        assertEquals(1, postedTasks.size)

        // Simulate multi-window flag settling to false before the next-frame callback runs.
        currentMultiWindow = false
        postedTasks.single().run()

        assertEquals(
            listOf(
                "clear_gesture",
                "ui_mode:32",
                "notify_login_dialog",
                "immersive:true",
                "native_bg",
                "request_insets",
                "post_scheduled",
                "immersive:false",
                "native_bg",
                "request_insets",
                "reproject_foldable",
                "dispatch_gesture_resync",
            ),
            events,
        )
    }

    @Test
    fun networkPolicyCoordinatorRefreshesOnlyOnMeteredOrDataSaverChangeWithResumePolicyReason() {
        val tracker = NetworkTransitionTracker()
        tracker.onNetworkState(
            connected = true,
            validated = true,
            transport = NetworkTransportKind.WIFI,
            networkHandle = 77L,
            reason = "initial",
            metered = false,
            dataSaver = false,
        )

        // 1. Neither metered nor dataSaver changed -> returns null and does not bump seq.
        val unchanged = MainActivityNetworkPolicyCoordinator.refreshPolicyOnResume(
            tracker = tracker,
            dataSaver = false,
            resolveConnectedMetered = { false },
        )
        assertNull(unchanged)
        assertEquals(1L, tracker.current().seq)

        // 2. metered changed while connected -> emits decision with reason = "resume-policy".
        val meteredChanged = MainActivityNetworkPolicyCoordinator.refreshPolicyOnResume(
            tracker = tracker,
            dataSaver = false,
            resolveConnectedMetered = { true },
        )
        assertEquals(true, meteredChanged?.snapshot?.metered)
        assertEquals(false, meteredChanged?.snapshot?.dataSaver)
        assertEquals(MainActivityNetworkPolicyCoordinator.REASON_RESUME_POLICY, meteredChanged?.snapshot?.reason)
        assertEquals(NetworkTransportKind.WIFI, meteredChanged?.snapshot?.transport)
        assertEquals(77L, meteredChanged?.snapshot?.networkHandle)
        assertTrue(meteredChanged?.shouldNotifyWeb == true)

        // 3. dataSaver changed while connected -> emits decision with reason = "resume-policy".
        val dataSaverChanged = MainActivityNetworkPolicyCoordinator.refreshPolicyOnResume(
            tracker = tracker,
            dataSaver = true,
            resolveConnectedMetered = { true },
        )
        assertEquals(true, dataSaverChanged?.snapshot?.metered)
        assertEquals(true, dataSaverChanged?.snapshot?.dataSaver)
        assertEquals(MainActivityNetworkPolicyCoordinator.REASON_RESUME_POLICY, dataSaverChanged?.snapshot?.reason)
        assertTrue(dataSaverChanged?.shouldNotifyWeb == true)

        // 4. Offline state: resolveConnectedMetered must not be queried and metered stays false;
        //    unchanged dataSaver returns null, changed dataSaver updates with reason = "resume-policy".
        tracker.onNetworkLost(lostNetworkHandle = 77L, reason = "lost", dataSaver = true)
        var meteredProbeCalls = 0
        val offlineUnchanged = MainActivityNetworkPolicyCoordinator.refreshPolicyOnResume(
            tracker = tracker,
            dataSaver = true,
            resolveConnectedMetered = {
                meteredProbeCalls += 1
                true
            },
        )
        assertNull(offlineUnchanged)
        assertEquals(0, meteredProbeCalls)

        val offlineDataSaverDisabled = MainActivityNetworkPolicyCoordinator.refreshPolicyOnResume(
            tracker = tracker,
            dataSaver = false,
            resolveConnectedMetered = {
                meteredProbeCalls += 1
                true
            },
        )
        assertEquals(0, meteredProbeCalls)
        assertEquals(false, offlineDataSaverDisabled?.snapshot?.connected)
        assertEquals(false, offlineDataSaverDisabled?.snapshot?.metered)
        assertEquals(false, offlineDataSaverDisabled?.snapshot?.dataSaver)
        assertEquals(
            MainActivityNetworkPolicyCoordinator.REASON_RESUME_POLICY,
            offlineDataSaverDisabled?.snapshot?.reason,
        )
    }

    @Test
    fun networkPolicyCoordinatorHandlesDataSaverBroadcastDeduplicationOfflineAndApiGuard() {
        // 1. API version guard: API 23 does not register receiver, API 24+ does.
        assertFalse(MainActivityNetworkPolicyCoordinator.shouldRegisterDataSaverReceiver { 23 })
        assertTrue(MainActivityNetworkPolicyCoordinator.shouldRegisterDataSaverReceiver { 24 })
        assertTrue(MainActivityNetworkPolicyCoordinator.shouldRegisterDataSaverReceiver { 34 })

        val tracker = NetworkTransitionTracker()
        tracker.onNetworkState(
            connected = true,
            validated = true,
            transport = NetworkTransportKind.WIFI,
            networkHandle = 88L,
            reason = "initial",
            metered = false,
            dataSaver = false,
        )
        val expectedAction = "android.net.conn.RESTRICT_BACKGROUND_CHANGED"

        // 2. Unrelated broadcast action is ignored.
        val ignoredAction = MainActivityNetworkPolicyCoordinator.handleDataSaverBroadcast(
            action = "android.net.conn.CONNECTIVITY_CHANGE",
            expectedAction = expectedAction,
            tracker = tracker,
            dataSaver = true,
            resolveConnectedMetered = { false },
        )
        assertNull(ignoredAction)
        assertEquals(1L, tracker.current().seq)

        // 3. Quick Settings toggles Data Saver ON -> emits data-saver-broadcast.
        val enabledDecision = MainActivityNetworkPolicyCoordinator.handleDataSaverBroadcast(
            action = expectedAction,
            expectedAction = expectedAction,
            tracker = tracker,
            dataSaver = true,
            resolveConnectedMetered = { false },
        )
        assertEquals(true, enabledDecision?.snapshot?.dataSaver)
        assertEquals(false, enabledDecision?.snapshot?.metered)
        assertEquals(
            MainActivityNetworkPolicyCoordinator.REASON_DATA_SAVER_BROADCAST,
            enabledDecision?.snapshot?.reason,
        )
        assertTrue(enabledDecision?.shouldNotifyWeb == true)

        // 4. Duplicate broadcast with unchanged state is deduplicated (returns null, seq unchanged).
        val seqAfterEnable = tracker.current().seq
        val duplicateDecision = MainActivityNetworkPolicyCoordinator.handleDataSaverBroadcast(
            action = expectedAction,
            expectedAction = expectedAction,
            tracker = tracker,
            dataSaver = true,
            resolveConnectedMetered = { false },
        )
        assertNull(duplicateDecision)
        assertEquals(seqAfterEnable, tracker.current().seq)

        // 5. Quick Settings toggles Data Saver OFF -> emits data-saver-broadcast.
        val disabledDecision = MainActivityNetworkPolicyCoordinator.handleDataSaverBroadcast(
            action = expectedAction,
            expectedAction = expectedAction,
            tracker = tracker,
            dataSaver = false,
            resolveConnectedMetered = { false },
        )
        assertEquals(false, disabledDecision?.snapshot?.dataSaver)
        assertEquals(
            MainActivityNetworkPolicyCoordinator.REASON_DATA_SAVER_BROADCAST,
            disabledDecision?.snapshot?.reason,
        )
        assertTrue(disabledDecision?.shouldNotifyWeb == true)

        // 6. Offline state: toggling Data Saver updates dataSaver without probing connected metered.
        tracker.onNetworkLost(lostNetworkHandle = 88L, reason = "lost", dataSaver = false)
        var meteredProbes = 0
        val offlineEnabled = MainActivityNetworkPolicyCoordinator.handleDataSaverBroadcast(
            action = expectedAction,
            expectedAction = expectedAction,
            tracker = tracker,
            dataSaver = true,
            resolveConnectedMetered = {
                meteredProbes += 1
                true
            },
        )
        assertEquals(0, meteredProbes)
        assertEquals(false, offlineEnabled?.snapshot?.connected)
        assertEquals(false, offlineEnabled?.snapshot?.metered)
        assertEquals(true, offlineEnabled?.snapshot?.dataSaver)
        assertEquals(
            MainActivityNetworkPolicyCoordinator.REASON_DATA_SAVER_BROADCAST,
            offlineEnabled?.snapshot?.reason,
        )
        assertTrue(offlineEnabled?.shouldNotifyWeb == true)
    }

    @Test
    fun launchContextPolicySerializesReadOnlyGlobalForColdStartAndRestoredState() {
        val coldSnapshot = AndroidLaunchContextSnapshot(
            restoredFromSavedState = false,
            immersiveRequested = false,
            lightSystemBarsRequested = true,
        )
        val coldScript = AndroidLaunchContextPolicy.buildWebSyncScript(coldSnapshot)
        assertTrue(coldScript.contains("\"restoredFromSavedState\":false"))
        assertTrue(coldScript.contains("\"immersiveRequested\":false"))
        assertTrue(coldScript.contains("\"lightSystemBarsRequested\":true"))
        assertTrue(coldScript.contains("Object.freeze"))
        assertTrue(coldScript.contains("Object.defineProperty(window,'${AndroidLaunchContextPolicy.WEB_STATE_GLOBAL}'"))
        assertTrue(coldScript.contains("configurable:true,writable:false,enumerable:true"))

        val restoredSnapshot = AndroidLaunchContextSnapshot(
            restoredFromSavedState = true,
            immersiveRequested = true,
            lightSystemBarsRequested = false,
        )
        val restoredScript = AndroidLaunchContextPolicy.buildWebSyncScript(restoredSnapshot)
        assertTrue(restoredScript.contains("\"restoredFromSavedState\":true"))
        assertTrue(restoredScript.contains("\"immersiveRequested\":true"))
        assertTrue(restoredScript.contains("\"lightSystemBarsRequested\":false"))
    }

    @Test
    fun intentStateRestoresSystemBarFlagsAndKeepsOneTimeSecurityDedupeAcrossRecreation() {
        val original = MainActivityIntentState()
        original.immersiveRequested = true
        original.lightSystemBarsRequested = false
        assertTrue(original.markConsumedIfNew(MainActivityIntentState.KIND_OAUTH_REDIRECT, "oauth-callback-1"))

        val saved = original.saveToMap()

        val restored = MainActivityIntentState()
        restored.restoreFromMap(saved)

        assertTrue(restored.immersiveRequested)
        assertFalse(restored.lightSystemBarsRequested)
        assertFalse(
            "Consumed OAuth redirect must not replay after Activity recreation",
            restored.markConsumedIfNew(MainActivityIntentState.KIND_OAUTH_REDIRECT, "oauth-callback-1"),
        )
    }

    @Test
    fun backgroundTransitionCoordinatorThrottlesEarlyOnNonMultiWindowPauseAndRecoversOnResume() {
        val events = mutableListOf<String>()

        MainActivityBackgroundTransitionCoordinator.onStart(
            emitBackgroundState = { bg -> events.add("bg:$bg") },
        )
        MainActivityBackgroundTransitionCoordinator.onResume(
            emitBackgroundState = { bg -> events.add("bg:$bg") },
        )
        // Non-multi-window onPause emits background=true and requests foreground service promotion early.
        MainActivityBackgroundTransitionCoordinator.onPause(
            isInMultiWindowMode = false,
            ensureForegroundForBackground = { events.add("ensure_fg") },
            emitBackgroundState = { bg -> events.add("bg:$bg") },
        )
        // Transient cancel gesture / system dialog dismissal returns directly to onResume without onStop/onStart.
        MainActivityBackgroundTransitionCoordinator.onResume(
            emitBackgroundState = { bg -> events.add("bg:$bg") },
        )

        assertEquals(
            listOf("bg:false", "bg:false", "bg:true", "ensure_fg", "bg:false"),
            events,
        )
    }

    @Test
    fun backgroundTransitionCoordinatorSkipsMultiWindowPauseAndFallsBackOnStop() {
        val events = mutableListOf<String>()

        // Split-screen / multi-window onPause must not freeze the still-visible pane.
        MainActivityBackgroundTransitionCoordinator.onPause(
            isInMultiWindowMode = true,
            ensureForegroundForBackground = { events.add("ensure_fg") },
            emitBackgroundState = { bg -> events.add("bg:$bg") },
        )
        assertTrue("Multi-window onPause must not emit background state or promote", events.isEmpty())

        // When the multi-window activity actually stops, onStop provides the fallback.
        MainActivityBackgroundTransitionCoordinator.onStop(
            ensureForegroundForBackground = { events.add("ensure_fg") },
            emitBackgroundState = { bg -> events.add("bg:$bg") },
        )
        // Returning to foreground via onStart -> onResume restores background=false.
        MainActivityBackgroundTransitionCoordinator.onStart(
            emitBackgroundState = { bg -> events.add("bg:$bg") },
        )
        MainActivityBackgroundTransitionCoordinator.onResume(
            emitBackgroundState = { bg -> events.add("bg:$bg") },
        )

        assertEquals(
            listOf("ensure_fg", "bg:true", "bg:false", "bg:false"),
            events,
        )
    }
}
