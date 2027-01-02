package top.izuna.foliamajor.android.source

// 音源 WebView 登录全屏对话框的编程式视图构建与 WindowInsets 边距绑定器。
import android.app.Activity
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.view.ContextThemeWrapper
import androidx.core.graphics.toColorInt
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import top.izuna.foliamajor.android.EdgeToEdgeWindowPolicy
import top.izuna.foliamajor.android.SystemThemeStateTracker

/** 纯 Kotlin 登录弹窗深浅双主题配色令牌，供视图构建与 JVM 单元测试复用。 */
internal data class SourceWebLoginDialogPalette(
    val isDaylight: Boolean,
    val lightSystemBars: Boolean,
    val rootBackgroundHex: String,
    val toolbarBackgroundHex: String,
    val auxBarBackgroundHex: String,
    val webContainerBackgroundHex: String,
    val primaryTextHex: String,
    val secondaryTextHex: String,
    val mutedTextHex: String,
    val hintHighlightTextHex: String,
    val refreshBtnFillHex: String,
    val refreshBtnStrokeHex: String,
    val refreshBtnTextHex: String,
    val externalBtnFillHex: String,
    val externalBtnStrokeHex: String,
    val externalBtnTextHex: String,
    val pasteLinkBtnFillHex: String,
    val pasteLinkBtnStrokeHex: String,
    val pasteLinkBtnTextHex: String,
    val clipBannerBackgroundHex: String,
    val clipBannerTextHex: String,
    val clipOpenBtnFillHex: String,
    val clipOpenBtnTextHex: String,
    val errorBannerBackgroundHex: String,
    val errorBannerTextHex: String,
    val errorEmailBtnFillHex: String,
    val errorEmailBtnTextHex: String,
    val errorBrowserBtnFillHex: String,
    val errorBrowserBtnTextHex: String,
    val errorRetryBtnFillHex: String,
    val errorRetryBtnStrokeHex: String,
    val errorRetryBtnTextHex: String,
) {
    companion object {
        val DARK = SourceWebLoginDialogPalette(
            isDaylight = false,
            lightSystemBars = false,
            rootBackgroundHex = EdgeToEdgeWindowPolicy.DARK_SURFACE_COLOR_HEX,
            toolbarBackgroundHex = "#14141a",
            auxBarBackgroundHex = "#111116",
            webContainerBackgroundHex = EdgeToEdgeWindowPolicy.DARK_SURFACE_COLOR_HEX,
            primaryTextHex = "#ffffff",
            secondaryTextHex = "#e4e4e7",
            mutedTextHex = "#a1a1aa",
            hintHighlightTextHex = "#fde68a",
            refreshBtnFillHex = "#27272a",
            refreshBtnStrokeHex = "#3f3f46",
            refreshBtnTextHex = "#ffffff",
            externalBtnFillHex = "#1f1f26",
            externalBtnStrokeHex = "#3f3f46",
            externalBtnTextHex = "#e4e4e7",
            pasteLinkBtnFillHex = "#172554",
            pasteLinkBtnStrokeHex = "#1d4ed8",
            pasteLinkBtnTextHex = "#93c5fd",
            clipBannerBackgroundHex = "#0c2b22",
            clipBannerTextHex = "#a7f3d0",
            clipOpenBtnFillHex = "#34d399",
            clipOpenBtnTextHex = "#052e16",
            errorBannerBackgroundHex = "#3b1d0c",
            errorBannerTextHex = "#fde68a",
            errorEmailBtnFillHex = "#34d399",
            errorEmailBtnTextHex = "#052e16",
            errorBrowserBtnFillHex = "#fbbf24",
            errorBrowserBtnTextHex = "#18181b",
            errorRetryBtnFillHex = "#5c2d13",
            errorRetryBtnStrokeHex = "#d97706",
            errorRetryBtnTextHex = "#fef3c7",
        )

        val LIGHT = SourceWebLoginDialogPalette(
            isDaylight = true,
            lightSystemBars = true,
            rootBackgroundHex = EdgeToEdgeWindowPolicy.LIGHT_SURFACE_COLOR_HEX,
            toolbarBackgroundHex = "#f4f4f5",
            auxBarBackgroundHex = "#f5f5f4",
            webContainerBackgroundHex = EdgeToEdgeWindowPolicy.LIGHT_SURFACE_COLOR_HEX,
            primaryTextHex = "#18181b",
            secondaryTextHex = "#27272a",
            mutedTextHex = "#52525b",
            hintHighlightTextHex = "#92400e",
            refreshBtnFillHex = "#e4e4e7",
            refreshBtnStrokeHex = "#d4d4d8",
            refreshBtnTextHex = "#18181b",
            externalBtnFillHex = "#ffffff",
            externalBtnStrokeHex = "#d4d4d8",
            externalBtnTextHex = "#27272a",
            pasteLinkBtnFillHex = "#eff6ff",
            pasteLinkBtnStrokeHex = "#93c5fd",
            pasteLinkBtnTextHex = "#1d4ed8",
            clipBannerBackgroundHex = "#ecfdf5",
            clipBannerTextHex = "#065f46",
            clipOpenBtnFillHex = "#10b981",
            clipOpenBtnTextHex = "#ffffff",
            errorBannerBackgroundHex = "#fffbeb",
            errorBannerTextHex = "#92400e",
            errorEmailBtnFillHex = "#10b981",
            errorEmailBtnTextHex = "#ffffff",
            errorBrowserBtnFillHex = "#f59e0b",
            errorBrowserBtnTextHex = "#18181b",
            errorRetryBtnFillHex = "#fef3c7",
            errorRetryBtnStrokeHex = "#d97706",
            errorRetryBtnTextHex = "#92400e",
        )

        fun resolve(isDaylight: Boolean): SourceWebLoginDialogPalette =
            if (isDaylight) LIGHT else DARK
    }
}

/** 登录弹窗界面交互的强类型回调集合。 */
internal data class SourceWebLoginDialogViewCallbacks(
    val onBackClick: () -> Unit,
    val onRefreshCheckClick: () -> Unit,
    val onExternalBrowserClick: () -> Unit,
    val onCloseClick: () -> Unit,
    val onPasteLinkClick: () -> Unit,
    val onOpenDetectedLinkClick: () -> Unit,
    val onEmailFallbackClick: () -> Unit,
    val onRetryPageClick: () -> Unit,
)

/** 登录弹窗界面子视图引用绑定，供控制器更新可见性与文案。 */
internal data class SourceWebLoginDialogViewBinding(
    val root: LinearLayout,
    val toolbar: LinearLayout,
    val titleView: TextView,
    val refreshBtn: TextView,
    val externalBtn: TextView,
    val closeBtn: TextView,
    val pasteLinkBtn: TextView,
    val clipboardOpenBtn: TextView,
    val errorBrowserBtn: TextView,
    val errorRetryBtn: TextView,
    val webContainer: FrameLayout,
    val progressBar: ProgressBar,
    val backBtn: TextView,
    val hintBanner: LinearLayout,
    val hintTextView: TextView,
    val clipboardBanner: LinearLayout,
    val clipboardBannerText: TextView,
    val errorBanner: LinearLayout,
    val errorBannerText: TextView,
    val errorEmailFallbackBtn: TextView,
)

/** 构建音源登录全屏对话框的原生视图树并绑定 Edge-to-Edge 安全区边距。 */
internal object SourceWebLoginDialogView {

    private fun dp(activity: Activity, value: Int): Int =
        TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            activity.resources.displayMetrics,
        ).toInt()

    private fun pillBackground(
        activity: Activity,
        fillHex: String,
        strokeHex: String? = null,
        radiusDp: Int = 10,
    ): GradientDrawable = GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        cornerRadius = dp(activity, radiusDp).toFloat()
        setColor(Color.parseColor(fillHex))
        if (strokeHex != null) {
            setStroke(dp(activity, 1), Color.parseColor(strokeHex))
        }
    }

    fun create(
        activity: Activity,
        displayName: String,
        initialGuidanceHint: String,
        localized: (zh: String, en: String) -> String,
        callbacks: SourceWebLoginDialogViewCallbacks,
        isDaylight: Boolean = false,
    ): SourceWebLoginDialogViewBinding {
        val palette = SourceWebLoginDialogPalette.resolve(isDaylight)
        val root = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor(palette.rootBackgroundHex))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        val toolbarHorizontalPad = dp(activity, 10)
        val toolbarVerticalPad = dp(activity, 10)
        val toolbar = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor(palette.toolbarBackgroundHex))
            setPadding(toolbarHorizontalPad, toolbarVerticalPad, toolbarHorizontalPad, toolbarVerticalPad)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }

        val back = TextView(activity).apply {
            text = "←"
            setTextColor(Color.parseColor(palette.secondaryTextHex))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
            setPadding(dp(activity, 10), dp(activity, 6), dp(activity, 10), dp(activity, 6))
            contentDescription = localized("返回上一步", "Back")
            setOnClickListener { callbacks.onBackClick() }
        }

        val titleView = TextView(activity).apply {
            text = localized("$displayName 登录", "$displayName Login")
            setTextColor(Color.parseColor(palette.primaryTextHex))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            setTypeface(typeface, Typeface.BOLD)
            maxLines = 1
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginStart = dp(activity, 4)
                marginEnd = dp(activity, 6)
            }
        }

        val refreshBtn = TextView(activity).apply {
            text = localized("刷新检查", "Check")
            setTextColor(Color.parseColor(palette.refreshBtnTextHex))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(typeface, Typeface.BOLD)
            background = pillBackground(activity, palette.refreshBtnFillHex, palette.refreshBtnStrokeHex)
            setPadding(dp(activity, 10), dp(activity, 7), dp(activity, 10), dp(activity, 7))
            setOnClickListener { callbacks.onRefreshCheckClick() }
        }

        val externalBtn = TextView(activity).apply {
            text = localized("浏览器", "Browser")
            setTextColor(Color.parseColor(palette.externalBtnTextHex))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            background = pillBackground(activity, palette.externalBtnFillHex, palette.externalBtnStrokeHex)
            setPadding(dp(activity, 10), dp(activity, 7), dp(activity, 10), dp(activity, 7))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { marginStart = dp(activity, 6) }
            setOnClickListener { callbacks.onExternalBrowserClick() }
        }

        val closeBtn = TextView(activity).apply {
            text = localized("关闭", "Close")
            setTextColor(Color.parseColor(palette.primaryTextHex))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setTypeface(typeface, Typeface.BOLD)
            setPadding(dp(activity, 10), dp(activity, 7), dp(activity, 8), dp(activity, 7))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { marginStart = dp(activity, 4) }
            setOnClickListener { callbacks.onCloseClick() }
        }

        toolbar.addView(back)
        toolbar.addView(titleView)
        toolbar.addView(refreshBtn)
        toolbar.addView(externalBtn)
        toolbar.addView(closeBtn)

        // Compact auxiliary strip: paste verification link + brief Bandcamp/SoundCloud guidance.
        val auxBar = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor(palette.auxBarBackgroundHex))
            setPadding(dp(activity, 12), dp(activity, 7), dp(activity, 12), dp(activity, 7))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }

        val pasteLinkBtn = TextView(activity).apply {
            text = localized("粘贴验证链接", "Paste Verify Link")
            setTextColor(Color.parseColor(palette.pasteLinkBtnTextHex))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(typeface, Typeface.BOLD)
            background = pillBackground(activity, palette.pasteLinkBtnFillHex, palette.pasteLinkBtnStrokeHex)
            setPadding(dp(activity, 10), dp(activity, 6), dp(activity, 10), dp(activity, 6))
            setOnClickListener { callbacks.onPasteLinkClick() }
        }

        val hintText = TextView(activity).apply {
            text = initialGuidanceHint
            setTextColor(Color.parseColor(palette.mutedTextHex))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginStart = dp(activity, 10)
            }
        }

        auxBar.addView(pasteLinkBtn)
        auxBar.addView(hintText)

        // One-tap clipboard detected verification link banner (hidden until detected).
        val clipBanner = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            visibility = View.GONE
            setBackgroundColor(Color.parseColor(palette.clipBannerBackgroundHex))
            setPadding(dp(activity, 12), dp(activity, 8), dp(activity, 12), dp(activity, 8))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }
        val clipText = TextView(activity).apply {
            text = localized("检测到验证链接，点此在软件内打开完成登录", "Verification link detected — tap to open in app")
            setTextColor(Color.parseColor(palette.clipBannerTextHex))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            setTypeface(typeface, Typeface.BOLD)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        val clipOpenBtn = TextView(activity).apply {
            text = localized("立即打开", "Open")
            setTextColor(Color.parseColor(palette.clipOpenBtnTextHex))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(typeface, Typeface.BOLD)
            background = pillBackground(activity, palette.clipOpenBtnFillHex, null, 8)
            setPadding(dp(activity, 10), dp(activity, 6), dp(activity, 10), dp(activity, 6))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { marginStart = dp(activity, 8) }
        }
        val openDetectedLink = View.OnClickListener {
            clipBanner.visibility = View.GONE
            callbacks.onOpenDetectedLinkClick()
        }
        clipBanner.setOnClickListener(openDetectedLink)
        clipOpenBtn.setOnClickListener(openDetectedLink)
        clipBanner.addView(clipText)
        clipBanner.addView(clipOpenBtn)

        // Inline load/OAuth error guidance banner (never leave a blank white screen).
        val errBanner = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            setBackgroundColor(Color.parseColor(palette.errorBannerBackgroundHex))
            setPadding(dp(activity, 12), dp(activity, 10), dp(activity, 12), dp(activity, 10))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }
        val errText = TextView(activity).apply {
            setTextColor(Color.parseColor(palette.errorBannerTextHex))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }
        val errActions = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(activity, 8), 0, 0)
        }
        val errEmailBtn = TextView(activity).apply {
            text = localized("改用邮箱密码登录", "Use Email & Password")
            setTextColor(Color.parseColor(palette.errorEmailBtnTextHex))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(typeface, Typeface.BOLD)
            background = pillBackground(activity, palette.errorEmailBtnFillHex, null, 8)
            setPadding(dp(activity, 12), dp(activity, 6), dp(activity, 12), dp(activity, 6))
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { marginEnd = dp(activity, 8) }
            setOnClickListener {
                errBanner.visibility = View.GONE
                callbacks.onEmailFallbackClick()
            }
        }
        val errBrowserBtn = TextView(activity).apply {
            text = localized("用系统浏览器打开", "Open in Browser")
            setTextColor(Color.parseColor(palette.errorBrowserBtnTextHex))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(typeface, Typeface.BOLD)
            background = pillBackground(activity, palette.errorBrowserBtnFillHex, null, 8)
            setPadding(dp(activity, 12), dp(activity, 6), dp(activity, 12), dp(activity, 6))
            setOnClickListener { callbacks.onExternalBrowserClick() }
        }
        val errRetryBtn = TextView(activity).apply {
            text = localized("重试页面", "Reload")
            setTextColor(Color.parseColor(palette.errorRetryBtnTextHex))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            background = pillBackground(activity, palette.errorRetryBtnFillHex, palette.errorRetryBtnStrokeHex, 8)
            setPadding(dp(activity, 12), dp(activity, 6), dp(activity, 12), dp(activity, 6))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { marginStart = dp(activity, 8) }
            setOnClickListener {
                errBanner.visibility = View.GONE
                callbacks.onRetryPageClick()
            }
        }
        errActions.addView(errEmailBtn)
        errActions.addView(errBrowserBtn)
        errActions.addView(errRetryBtn)
        errBanner.addView(errText)
        errBanner.addView(errActions)

        val progress = ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progress = 0
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(activity, 3),
            )
        }

        val container = FrameLayout(activity).apply {
            setBackgroundColor(Color.parseColor(palette.webContainerBackgroundHex))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f,
            )
        }

        root.addView(toolbar)
        root.addView(auxBar)
        root.addView(clipBanner)
        root.addView(errBanner)
        root.addView(progress)
        root.addView(container)

        ViewCompat.setOnApplyWindowInsetsListener(root) { view, windowInsets ->
            val systemBarsAndCutout = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
            )
            val imeInsets = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
            val dynamicToolbarHorizontalPad = dp(activity, 10)
            val dynamicToolbarVerticalPad = dp(activity, 10)
            val padding = SourceWebLoginPolicy.computeDialogInsetPadding(
                systemBarsAndCutoutLeft = systemBarsAndCutout.left,
                systemBarsAndCutoutTop = systemBarsAndCutout.top,
                systemBarsAndCutoutRight = systemBarsAndCutout.right,
                systemBarsAndCutoutBottom = systemBarsAndCutout.bottom,
                imeBottom = imeInsets.bottom,
                baseToolbarHorizontalPx = dynamicToolbarHorizontalPad,
                baseToolbarVerticalPx = dynamicToolbarVerticalPad,
            )
            if (
                toolbar.paddingLeft != padding.toolbarLeft ||
                toolbar.paddingTop != padding.toolbarTop ||
                toolbar.paddingRight != padding.toolbarRight ||
                toolbar.paddingBottom != padding.toolbarBottom
            ) {
                toolbar.setPadding(
                    padding.toolbarLeft,
                    padding.toolbarTop,
                    padding.toolbarRight,
                    padding.toolbarBottom,
                )
            }
            if (
                view.paddingLeft != padding.rootLeft ||
                view.paddingTop != padding.rootTop ||
                view.paddingRight != padding.rootRight ||
                view.paddingBottom != padding.rootBottom
            ) {
                view.setPadding(
                    padding.rootLeft,
                    padding.rootTop,
                    padding.rootRight,
                    padding.rootBottom,
                )
            }
            WindowInsetsCompat.CONSUMED
        }

        return SourceWebLoginDialogViewBinding(
            root = root,
            toolbar = toolbar,
            titleView = titleView,
            refreshBtn = refreshBtn,
            externalBtn = externalBtn,
            closeBtn = closeBtn,
            pasteLinkBtn = pasteLinkBtn,
            clipboardOpenBtn = clipOpenBtn,
            errorBrowserBtn = errBrowserBtn,
            errorRetryBtn = errRetryBtn,
            webContainer = container,
            progressBar = progress,
            backBtn = back,
            hintBanner = auxBar,
            hintTextView = hintText,
            clipboardBanner = clipBanner,
            clipboardBannerText = clipText,
            errorBanner = errBanner,
            errorBannerText = errText,
            errorEmailFallbackBtn = errEmailBtn,
        )
    }

    /** 纯 Kotlin 登录弹窗胶囊按钮样式令牌（填充色、可选描边色与圆角 dp）。 */
    internal data class SourceWebLoginDialogPillStyle(
        val fillHex: String,
        val strokeHex: String?,
        val radiusDp: Int,
    )

    /** 纯 Kotlin 登录弹窗主题与语言刷新渲染状态，供视图绑定与纯 JVM 单元测试复用。 */
    internal data class SourceWebLoginDialogThemeRenderState(
        val rootBackgroundHex: String,
        val toolbarBackgroundHex: String,
        val hintBannerBackgroundHex: String,
        val clipboardBannerBackgroundHex: String,
        val errorBannerBackgroundHex: String,
        val webContainerBackgroundHex: String,
        val backBtnTextHex: String,
        val backBtnContentDescription: String,
        val titleText: String,
        val titleTextHex: String,
        val refreshBtnText: String,
        val refreshBtnTextHex: String,
        val refreshBtnBackground: SourceWebLoginDialogPillStyle,
        val externalBtnText: String,
        val externalBtnTextHex: String,
        val externalBtnBackground: SourceWebLoginDialogPillStyle,
        val closeBtnText: String,
        val closeBtnTextHex: String,
        val pasteLinkBtnText: String,
        val pasteLinkBtnTextHex: String,
        val pasteLinkBtnBackground: SourceWebLoginDialogPillStyle,
        val hintText: String,
        val hintTextHex: String,
        val clipboardBannerTextHex: String,
        val clipboardOpenBtnText: String,
        val clipboardOpenBtnTextHex: String,
        val clipboardOpenBtnBackground: SourceWebLoginDialogPillStyle,
        val errorBannerTextHex: String,
        val errorEmailFallbackBtnText: String,
        val errorEmailFallbackBtnTextHex: String,
        val errorEmailFallbackBtnBackground: SourceWebLoginDialogPillStyle,
        val errorBrowserBtnText: String,
        val errorBrowserBtnTextHex: String,
        val errorBrowserBtnBackground: SourceWebLoginDialogPillStyle,
        val errorRetryBtnText: String,
        val errorRetryBtnTextHex: String,
        val errorRetryBtnBackground: SourceWebLoginDialogPillStyle,
    )

    /** 计算登录弹窗在当前主题色板、语言回调与验证提示状态下的完整渲染模型。 */
    internal fun resolveThemeAndLocaleRenderState(
        palette: SourceWebLoginDialogPalette,
        displayName: String,
        guidanceHint: String,
        isVerificationStepHint: Boolean,
        localized: (zh: String, en: String) -> String,
    ): SourceWebLoginDialogThemeRenderState = SourceWebLoginDialogThemeRenderState(
        rootBackgroundHex = palette.rootBackgroundHex,
        toolbarBackgroundHex = palette.toolbarBackgroundHex,
        hintBannerBackgroundHex = palette.auxBarBackgroundHex,
        clipboardBannerBackgroundHex = palette.clipBannerBackgroundHex,
        errorBannerBackgroundHex = palette.errorBannerBackgroundHex,
        webContainerBackgroundHex = palette.webContainerBackgroundHex,
        backBtnTextHex = palette.secondaryTextHex,
        backBtnContentDescription = localized("返回上一步", "Back"),
        titleText = localized("$displayName 登录", "$displayName Login"),
        titleTextHex = palette.primaryTextHex,
        refreshBtnText = localized("刷新检查", "Check"),
        refreshBtnTextHex = palette.refreshBtnTextHex,
        refreshBtnBackground = SourceWebLoginDialogPillStyle(
            fillHex = palette.refreshBtnFillHex,
            strokeHex = palette.refreshBtnStrokeHex,
            radiusDp = 10,
        ),
        externalBtnText = localized("浏览器", "Browser"),
        externalBtnTextHex = palette.externalBtnTextHex,
        externalBtnBackground = SourceWebLoginDialogPillStyle(
            fillHex = palette.externalBtnFillHex,
            strokeHex = palette.externalBtnStrokeHex,
            radiusDp = 10,
        ),
        closeBtnText = localized("关闭", "Close"),
        closeBtnTextHex = palette.primaryTextHex,
        pasteLinkBtnText = localized("粘贴验证链接", "Paste Verify Link"),
        pasteLinkBtnTextHex = palette.pasteLinkBtnTextHex,
        pasteLinkBtnBackground = SourceWebLoginDialogPillStyle(
            fillHex = palette.pasteLinkBtnFillHex,
            strokeHex = palette.pasteLinkBtnStrokeHex,
            radiusDp = 10,
        ),
        hintText = guidanceHint,
        hintTextHex = if (isVerificationStepHint) palette.hintHighlightTextHex else palette.mutedTextHex,
        clipboardBannerTextHex = palette.clipBannerTextHex,
        clipboardOpenBtnText = localized("立即打开", "Open"),
        clipboardOpenBtnTextHex = palette.clipOpenBtnTextHex,
        clipboardOpenBtnBackground = SourceWebLoginDialogPillStyle(
            fillHex = palette.clipOpenBtnFillHex,
            strokeHex = null,
            radiusDp = 8,
        ),
        errorBannerTextHex = palette.errorBannerTextHex,
        errorEmailFallbackBtnText = localized("改用邮箱密码登录", "Use Email & Password"),
        errorEmailFallbackBtnTextHex = palette.errorEmailBtnTextHex,
        errorEmailFallbackBtnBackground = SourceWebLoginDialogPillStyle(
            fillHex = palette.errorEmailBtnFillHex,
            strokeHex = null,
            radiusDp = 8,
        ),
        errorBrowserBtnText = localized("用系统浏览器打开", "Open in Browser"),
        errorBrowserBtnTextHex = palette.errorBrowserBtnTextHex,
        errorBrowserBtnBackground = SourceWebLoginDialogPillStyle(
            fillHex = palette.errorBrowserBtnFillHex,
            strokeHex = null,
            radiusDp = 8,
        ),
        errorRetryBtnText = localized("重试页面", "Reload"),
        errorRetryBtnTextHex = palette.errorRetryBtnTextHex,
        errorRetryBtnBackground = SourceWebLoginDialogPillStyle(
            fillHex = palette.errorRetryBtnFillHex,
            strokeHex = palette.errorRetryBtnStrokeHex,
            radiusDp = 8,
        ),
    )

    private fun pillBackground(
        activity: Activity,
        style: SourceWebLoginDialogPillStyle,
    ): GradientDrawable = pillBackground(activity, style.fillHex, style.strokeHex, style.radiusDp)

    /** 运行时配置、主题或语言变化时，按最新色板、密度与本地化文案实时刷新登录弹窗控件。 */
    fun applyThemeAndLocale(
        activity: Activity,
        binding: SourceWebLoginDialogViewBinding,
        palette: SourceWebLoginDialogPalette,
        displayName: String,
        guidanceHint: String,
        isVerificationStepHint: Boolean,
        localized: (zh: String, en: String) -> String,
    ) {
        val state = resolveThemeAndLocaleRenderState(
            palette = palette,
            displayName = displayName,
            guidanceHint = guidanceHint,
            isVerificationStepHint = isVerificationStepHint,
            localized = localized,
        )
        binding.root.setBackgroundColor(state.rootBackgroundHex.toColorInt())
        binding.toolbar.setBackgroundColor(state.toolbarBackgroundHex.toColorInt())
        binding.hintBanner.setBackgroundColor(state.hintBannerBackgroundHex.toColorInt())
        binding.clipboardBanner.setBackgroundColor(state.clipboardBannerBackgroundHex.toColorInt())
        binding.errorBanner.setBackgroundColor(state.errorBannerBackgroundHex.toColorInt())
        binding.webContainer.setBackgroundColor(state.webContainerBackgroundHex.toColorInt())

        binding.backBtn.setTextColor(state.backBtnTextHex.toColorInt())
        binding.backBtn.contentDescription = state.backBtnContentDescription

        binding.titleView.text = state.titleText
        binding.titleView.setTextColor(state.titleTextHex.toColorInt())

        binding.refreshBtn.text = state.refreshBtnText
        binding.refreshBtn.setTextColor(state.refreshBtnTextHex.toColorInt())
        binding.refreshBtn.background = pillBackground(activity, state.refreshBtnBackground)

        binding.externalBtn.text = state.externalBtnText
        binding.externalBtn.setTextColor(state.externalBtnTextHex.toColorInt())
        binding.externalBtn.background = pillBackground(activity, state.externalBtnBackground)

        binding.closeBtn.text = state.closeBtnText
        binding.closeBtn.setTextColor(state.closeBtnTextHex.toColorInt())

        binding.pasteLinkBtn.text = state.pasteLinkBtnText
        binding.pasteLinkBtn.setTextColor(state.pasteLinkBtnTextHex.toColorInt())
        binding.pasteLinkBtn.background = pillBackground(activity, state.pasteLinkBtnBackground)

        binding.hintTextView.text = state.hintText
        binding.hintTextView.setTextColor(state.hintTextHex.toColorInt())

        binding.clipboardBannerText.setTextColor(state.clipboardBannerTextHex.toColorInt())
        binding.clipboardOpenBtn.text = state.clipboardOpenBtnText
        binding.clipboardOpenBtn.setTextColor(state.clipboardOpenBtnTextHex.toColorInt())
        binding.clipboardOpenBtn.background = pillBackground(activity, state.clipboardOpenBtnBackground)

        binding.errorBannerText.setTextColor(state.errorBannerTextHex.toColorInt())
        binding.errorEmailFallbackBtn.text = state.errorEmailFallbackBtnText
        binding.errorEmailFallbackBtn.setTextColor(state.errorEmailFallbackBtnTextHex.toColorInt())
        binding.errorEmailFallbackBtn.background = pillBackground(activity, state.errorEmailFallbackBtnBackground)

        binding.errorBrowserBtn.text = state.errorBrowserBtnText
        binding.errorBrowserBtn.setTextColor(state.errorBrowserBtnTextHex.toColorInt())
        binding.errorBrowserBtn.background = pillBackground(activity, state.errorBrowserBtnBackground)

        binding.errorRetryBtn.text = state.errorRetryBtnText
        binding.errorRetryBtn.setTextColor(state.errorRetryBtnTextHex.toColorInt())
        binding.errorRetryBtn.background = pillBackground(activity, state.errorRetryBtnBackground)
    }

    /** 构造手动粘贴验证链接的原生输入框对话框，复用统一深浅色主题与 dp 边距工具。 */
    fun createPasteVerificationLinkDialog(
        activity: Activity,
        sourceId: String,
        displayName: String,
        initialClipText: String?,
        isDaylight: Boolean,
        localized: (zh: String, en: String) -> String,
        onSubmitRawText: (String?) -> Unit,
    ): AlertDialog {
        val inputHorizontalPad = dp(activity, 20)
        val inputTopPad = dp(activity, 8)
        val alertThemeResId = SystemThemeStateTracker.resolveAlertDialogThemeResId(isDaylight)
        val dialogContext = ContextThemeWrapper(activity, alertThemeResId)
        val input = EditText(dialogContext).apply {
            hint = "https://${if (sourceId == "bandcamp") "bandcamp.com" else "soundcloud.com"}/..."
            setSingleLine(true)
            setText(initialClipText.orEmpty())
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }
        val inputContainer = FrameLayout(dialogContext).apply {
            setPadding(inputHorizontalPad, inputTopPad, inputHorizontalPad, 0)
            addView(input)
        }
        return AlertDialog.Builder(dialogContext, alertThemeResId)
            .setTitle(localized("粘贴 $displayName 验证链接", "Paste $displayName Verification Link"))
            .setMessage(
                localized(
                    "粘贴邮件中的 $displayName 登录验证链接，Folia 将在内置网页直接打开并自动完成登录。",
                    "Paste the $displayName email verification URL to open it directly inside Folia.",
                ),
            )
            .setView(inputContainer)
            .setNegativeButton(localized("取消", "Cancel"), null)
            .setPositiveButton(localized("打开验证", "Open Link")) { _, _ ->
                onSubmitRawText(input.text?.toString())
            }
            .create()
    }
}
