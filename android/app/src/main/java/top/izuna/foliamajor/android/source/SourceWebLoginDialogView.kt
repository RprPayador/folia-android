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
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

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
    ): SourceWebLoginDialogViewBinding {
        val root = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#09090b"))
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
            setBackgroundColor(Color.parseColor("#14141a"))
            setPadding(toolbarHorizontalPad, toolbarVerticalPad, toolbarHorizontalPad, toolbarVerticalPad)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }

        val back = TextView(activity).apply {
            text = "←"
            setTextColor(Color.parseColor("#e4e4e7"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
            setPadding(dp(activity, 10), dp(activity, 6), dp(activity, 10), dp(activity, 6))
            contentDescription = localized("返回上一步", "Back")
            setOnClickListener { callbacks.onBackClick() }
        }

        val titleView = TextView(activity).apply {
            text = localized("$displayName 登录", "$displayName Login")
            setTextColor(Color.WHITE)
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
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(typeface, Typeface.BOLD)
            background = pillBackground(activity, "#27272a", "#3f3f46")
            setPadding(dp(activity, 10), dp(activity, 7), dp(activity, 10), dp(activity, 7))
            setOnClickListener { callbacks.onRefreshCheckClick() }
        }

        val externalBtn = TextView(activity).apply {
            text = localized("浏览器", "Browser")
            setTextColor(Color.parseColor("#e4e4e7"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            background = pillBackground(activity, "#1f1f26", "#3f3f46")
            setPadding(dp(activity, 10), dp(activity, 7), dp(activity, 10), dp(activity, 7))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { marginStart = dp(activity, 6) }
            setOnClickListener { callbacks.onExternalBrowserClick() }
        }

        val closeBtn = TextView(activity).apply {
            text = localized("关闭", "Close")
            setTextColor(Color.WHITE)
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
            setBackgroundColor(Color.parseColor("#111116"))
            setPadding(dp(activity, 12), dp(activity, 7), dp(activity, 12), dp(activity, 7))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }

        val pasteLinkBtn = TextView(activity).apply {
            text = localized("粘贴验证链接", "Paste Verify Link")
            setTextColor(Color.parseColor("#93c5fd"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(typeface, Typeface.BOLD)
            background = pillBackground(activity, "#172554", "#1d4ed8")
            setPadding(dp(activity, 10), dp(activity, 6), dp(activity, 10), dp(activity, 6))
            setOnClickListener { callbacks.onPasteLinkClick() }
        }

        val hintText = TextView(activity).apply {
            text = initialGuidanceHint
            setTextColor(Color.parseColor("#a1a1aa"))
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
            setBackgroundColor(Color.parseColor("#0c2b22"))
            setPadding(dp(activity, 12), dp(activity, 8), dp(activity, 12), dp(activity, 8))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }
        val clipText = TextView(activity).apply {
            text = localized("检测到验证链接，点此在软件内打开完成登录", "Verification link detected — tap to open in app")
            setTextColor(Color.parseColor("#a7f3d0"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            setTypeface(typeface, Typeface.BOLD)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        val clipOpenBtn = TextView(activity).apply {
            text = localized("立即打开", "Open")
            setTextColor(Color.parseColor("#052e16"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(typeface, Typeface.BOLD)
            background = pillBackground(activity, "#34d399", null, 8)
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
            setBackgroundColor(Color.parseColor("#3b1d0c"))
            setPadding(dp(activity, 12), dp(activity, 10), dp(activity, 12), dp(activity, 10))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }
        val errText = TextView(activity).apply {
            setTextColor(Color.parseColor("#fde68a"))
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
            setTextColor(Color.parseColor("#052e16"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(typeface, Typeface.BOLD)
            background = pillBackground(activity, "#34d399", null, 8)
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
            setTextColor(Color.parseColor("#18181b"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(typeface, Typeface.BOLD)
            background = pillBackground(activity, "#fbbf24", null, 8)
            setPadding(dp(activity, 12), dp(activity, 6), dp(activity, 12), dp(activity, 6))
            setOnClickListener { callbacks.onExternalBrowserClick() }
        }
        val errRetryBtn = TextView(activity).apply {
            text = localized("重试页面", "Reload")
            setTextColor(Color.parseColor("#fef3c7"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            background = pillBackground(activity, "#5c2d13", "#d97706", 8)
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
            setBackgroundColor(Color.parseColor("#09090b"))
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
            val padding = SourceWebLoginPolicy.computeDialogInsetPadding(
                systemBarsAndCutoutLeft = systemBarsAndCutout.left,
                systemBarsAndCutoutTop = systemBarsAndCutout.top,
                systemBarsAndCutoutRight = systemBarsAndCutout.right,
                systemBarsAndCutoutBottom = systemBarsAndCutout.bottom,
                imeBottom = imeInsets.bottom,
                baseToolbarHorizontalPx = toolbarHorizontalPad,
                baseToolbarVerticalPx = toolbarVerticalPad,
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
}
