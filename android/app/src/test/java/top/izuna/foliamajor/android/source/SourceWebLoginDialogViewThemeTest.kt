package top.izuna.foliamajor.android.source

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

// 校验 SourceWebLoginDialogView 主题与语言纯 Kotlin 渲染状态解析在深浅主题、中英文与提示高亮分支下的完整映射。
class SourceWebLoginDialogViewThemeTest {

    private val zhLocalized: (String, String) -> String = { zh, _ -> zh }
    private val enLocalized: (String, String) -> String = { _, en -> en }

    @Test
    fun resolveThemeAndLocaleRenderStateMapsDarkChineseNormalHint() {
        val palette = SourceWebLoginDialogPalette.resolve(isDaylight = false)
        val state = SourceWebLoginDialogView.resolveThemeAndLocaleRenderState(
            palette = palette,
            displayName = "网易云音乐",
            guidanceHint = "请完成登录后等待自动识别",
            isVerificationStepHint = false,
            localized = zhLocalized,
        )

        // 6 containers
        assertEquals(palette.rootBackgroundHex, state.rootBackgroundHex)
        assertEquals(palette.toolbarBackgroundHex, state.toolbarBackgroundHex)
        assertEquals(palette.auxBarBackgroundHex, state.hintBannerBackgroundHex)
        assertEquals(palette.clipBannerBackgroundHex, state.clipboardBannerBackgroundHex)
        assertEquals(palette.errorBannerBackgroundHex, state.errorBannerBackgroundHex)
        assertEquals(palette.webContainerBackgroundHex, state.webContainerBackgroundHex)

        // Text colors & non-verification muted hint color
        assertEquals(palette.secondaryTextHex, state.backBtnTextHex)
        assertEquals(palette.primaryTextHex, state.titleTextHex)
        assertEquals(palette.refreshBtnTextHex, state.refreshBtnTextHex)
        assertEquals(palette.externalBtnTextHex, state.externalBtnTextHex)
        assertEquals(palette.primaryTextHex, state.closeBtnTextHex)
        assertEquals(palette.pasteLinkBtnTextHex, state.pasteLinkBtnTextHex)
        assertEquals(palette.mutedTextHex, state.hintTextHex)
        assertEquals(palette.clipBannerTextHex, state.clipboardBannerTextHex)
        assertEquals(palette.clipOpenBtnTextHex, state.clipboardOpenBtnTextHex)
        assertEquals(palette.errorBannerTextHex, state.errorBannerTextHex)
        assertEquals(palette.errorEmailBtnTextHex, state.errorEmailFallbackBtnTextHex)
        assertEquals(palette.errorBrowserBtnTextHex, state.errorBrowserBtnTextHex)
        assertEquals(palette.errorRetryBtnTextHex, state.errorRetryBtnTextHex)

        // Pill styles (fill, stroke, corner radius)
        assertEquals(
            SourceWebLoginDialogView.SourceWebLoginDialogPillStyle(
                fillHex = palette.refreshBtnFillHex,
                strokeHex = palette.refreshBtnStrokeHex,
                radiusDp = 10,
            ),
            state.refreshBtnBackground,
        )
        assertEquals(
            SourceWebLoginDialogView.SourceWebLoginDialogPillStyle(
                fillHex = palette.externalBtnFillHex,
                strokeHex = palette.externalBtnStrokeHex,
                radiusDp = 10,
            ),
            state.externalBtnBackground,
        )
        assertEquals(
            SourceWebLoginDialogView.SourceWebLoginDialogPillStyle(
                fillHex = palette.pasteLinkBtnFillHex,
                strokeHex = palette.pasteLinkBtnStrokeHex,
                radiusDp = 10,
            ),
            state.pasteLinkBtnBackground,
        )
        assertEquals(
            SourceWebLoginDialogView.SourceWebLoginDialogPillStyle(
                fillHex = palette.clipOpenBtnFillHex,
                strokeHex = null,
                radiusDp = 8,
            ),
            state.clipboardOpenBtnBackground,
        )
        assertNull(state.clipboardOpenBtnBackground.strokeHex)
        assertEquals(
            SourceWebLoginDialogView.SourceWebLoginDialogPillStyle(
                fillHex = palette.errorEmailBtnFillHex,
                strokeHex = null,
                radiusDp = 8,
            ),
            state.errorEmailFallbackBtnBackground,
        )
        assertEquals(
            SourceWebLoginDialogView.SourceWebLoginDialogPillStyle(
                fillHex = palette.errorBrowserBtnFillHex,
                strokeHex = null,
                radiusDp = 8,
            ),
            state.errorBrowserBtnBackground,
        )
        assertEquals(
            SourceWebLoginDialogView.SourceWebLoginDialogPillStyle(
                fillHex = palette.errorRetryBtnFillHex,
                strokeHex = palette.errorRetryBtnStrokeHex,
                radiusDp = 8,
            ),
            state.errorRetryBtnBackground,
        )

        // Chinese localized strings
        assertEquals("返回上一步", state.backBtnContentDescription)
        assertEquals("网易云音乐 登录", state.titleText)
        assertEquals("刷新检查", state.refreshBtnText)
        assertEquals("浏览器", state.externalBtnText)
        assertEquals("关闭", state.closeBtnText)
        assertEquals("粘贴验证链接", state.pasteLinkBtnText)
        assertEquals("请完成登录后等待自动识别", state.hintText)
        assertEquals("立即打开", state.clipboardOpenBtnText)
        assertEquals("改用邮箱密码登录", state.errorEmailFallbackBtnText)
        assertEquals("用系统浏览器打开", state.errorBrowserBtnText)
        assertEquals("重试页面", state.errorRetryBtnText)
    }

    @Test
    fun resolveThemeAndLocaleRenderStateMapsLightEnglishVerificationStepHint() {
        val palette = SourceWebLoginDialogPalette.resolve(isDaylight = true)
        val state = SourceWebLoginDialogView.resolveThemeAndLocaleRenderState(
            palette = palette,
            displayName = "SoundCloud",
            guidanceHint = "Paste the email verification link to continue",
            isVerificationStepHint = true,
            localized = enLocalized,
        )

        // 6 light containers
        assertEquals(palette.rootBackgroundHex, state.rootBackgroundHex)
        assertEquals(palette.toolbarBackgroundHex, state.toolbarBackgroundHex)
        assertEquals(palette.auxBarBackgroundHex, state.hintBannerBackgroundHex)
        assertEquals(palette.clipBannerBackgroundHex, state.clipboardBannerBackgroundHex)
        assertEquals(palette.errorBannerBackgroundHex, state.errorBannerBackgroundHex)
        assertEquals(palette.webContainerBackgroundHex, state.webContainerBackgroundHex)

        // Verification step switches hint text color to highlight token
        assertEquals(palette.hintHighlightTextHex, state.hintTextHex)
        assertEquals(palette.primaryTextHex, state.titleTextHex)
        assertEquals(palette.secondaryTextHex, state.backBtnTextHex)

        // English localized strings
        assertEquals("Back", state.backBtnContentDescription)
        assertEquals("SoundCloud Login", state.titleText)
        assertEquals("Check", state.refreshBtnText)
        assertEquals("Browser", state.externalBtnText)
        assertEquals("Close", state.closeBtnText)
        assertEquals("Paste Verify Link", state.pasteLinkBtnText)
        assertEquals("Paste the email verification link to continue", state.hintText)
        assertEquals("Open", state.clipboardOpenBtnText)
        assertEquals("Use Email & Password", state.errorEmailFallbackBtnText)
        assertEquals("Open in Browser", state.errorBrowserBtnText)
        assertEquals("Reload", state.errorRetryBtnText)

        // Light pill styles
        assertEquals(palette.refreshBtnFillHex, state.refreshBtnBackground.fillHex)
        assertEquals(palette.refreshBtnStrokeHex, state.refreshBtnBackground.strokeHex)
        assertEquals(palette.errorRetryBtnFillHex, state.errorRetryBtnBackground.fillHex)
        assertEquals(palette.errorRetryBtnStrokeHex, state.errorRetryBtnBackground.strokeHex)
        assertEquals(8, state.errorRetryBtnBackground.radiusDp)
    }

    @Test
    fun verificationHintHighlightSwitchUsesDistinctTokensForBothThemes() {
        for (isDaylight in listOf(false, true)) {
            val palette = SourceWebLoginDialogPalette.resolve(isDaylight = isDaylight)
            val normal = SourceWebLoginDialogView.resolveThemeAndLocaleRenderState(
                palette = palette,
                displayName = "QQ Music",
                guidanceHint = "Hint",
                isVerificationStepHint = false,
                localized = enLocalized,
            )
            val highlight = SourceWebLoginDialogView.resolveThemeAndLocaleRenderState(
                palette = palette,
                displayName = "QQ Music",
                guidanceHint = "Hint",
                isVerificationStepHint = true,
                localized = enLocalized,
            )
            assertEquals(palette.mutedTextHex, normal.hintTextHex)
            assertEquals(palette.hintHighlightTextHex, highlight.hintTextHex)
        }
    }
}
