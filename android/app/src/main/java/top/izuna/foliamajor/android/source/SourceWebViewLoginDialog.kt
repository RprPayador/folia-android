package top.izuna.foliamajor.android.source

import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.graphics.Color
import android.graphics.Typeface
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView

/**
 * Full-screen native Android modal dialog hosting a WebView for user-driven source login (e.g. Bandcamp).
 * The user completes credentials, 2FA, or any verification directly in the WebView.
 * Once the policy's required session cookie appears, it is saved directly to AndroidSourceSecretStore
 * (AES-256-GCM Keystore) and the dialog closes without ever exposing the raw cookie string to JS.
 */
class SourceWebViewLoginDialog(
    private val activity: Activity,
    private val policy: SourceProxyPolicy,
    private val secretStore: AndroidSourceSecretStore,
    private val onFinished: (authenticated: Boolean, cancelled: Boolean) -> Unit,
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var dialog: Dialog? = null
    private var webView: WebView? = null
    private var settled = false
    private var pollRunnable: Runnable? = null

    private fun dp(value: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), activity.resources.displayMetrics).toInt()

    @SuppressLint("SetJavaScriptEnabled")
    fun show() {
        val dlg = Dialog(activity, android.R.style.Theme_Black_NoTitleBar_Fullscreen)
        dlg.requestWindowFeature(Window.FEATURE_NO_TITLE)
        dlg.setCancelable(true)

        val root = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#09090b"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        val toolbar = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor("#14141a"))
            setPadding(dp(16), dp(12), dp(12), dp(12))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }

        val titleView = TextView(activity).apply {
            text = "${policy.displayName} Login"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            setTypeface(typeface, Typeface.BOLD)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }

        val reloadBtn = TextView(activity).apply {
            text = "Reload"
            setTextColor(Color.parseColor("#d4d4d8"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            setPadding(dp(14), dp(8), dp(14), dp(8))
            setOnClickListener { webView?.reload() }
        }

        val closeBtn = TextView(activity).apply {
            text = "Close"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            setTypeface(typeface, Typeface.BOLD)
            setPadding(dp(14), dp(8), dp(14), dp(8))
            setOnClickListener { finish(authenticated = false, cancelled = true) }
        }

        toolbar.addView(titleView)
        toolbar.addView(reloadBtn)
        toolbar.addView(closeBtn)

        val progressBar = ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progress = 0
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(3),
            )
        }

        val wv = WebView(activity).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f,
            )
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                javaScriptCanOpenWindowsAutomatically = true
                setSupportMultipleWindows(false)
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                userAgentString = SourceProxyRegistry.DEFAULT_USER_AGENT
                useWideViewPort = true
                loadWithOverviewMode = true
            }
        }

        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(wv, true)
        clearPolicyCookies(policy)

        wv.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                progressBar.progress = newProgress
                progressBar.visibility = if (newProgress in 1..99) View.VISIBLE else View.GONE
            }
        }

        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val targetUrl = request?.url?.toString().orEmpty()
                val scheme = request?.url?.scheme?.lowercase().orEmpty()
                if (scheme != "https" && scheme != "http") {
                    return true
                }
                checkCookiesAndMaybeFinish(targetUrl)
                return false
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                checkCookiesAndMaybeFinish(url.orEmpty())
            }
        }

        root.addView(toolbar)
        root.addView(progressBar)
        root.addView(wv)
        dlg.setContentView(root)
        dlg.setOnCancelListener { finish(authenticated = false, cancelled = true) }
        dlg.setOnDismissListener {
            stopPolling()
            destroyWebView()
            if (!settled) {
                settled = true
                onFinished(false, true)
            }
        }

        dialog = dlg
        webView = wv
        dlg.show()
        wv.loadUrl(policy.loginUrl)
        startPolling()
    }

    private fun startPolling() {
        stopPolling()
        val task = object : Runnable {
            override fun run() {
                if (settled) return
                checkCookiesAndMaybeFinish(webView?.url.orEmpty())
                if (!settled) {
                    mainHandler.postDelayed(this, 650L)
                }
            }
        }
        pollRunnable = task
        mainHandler.postDelayed(task, 800L)
    }

    private fun stopPolling() {
        pollRunnable?.let { mainHandler.removeCallbacks(it) }
        pollRunnable = null
    }

    private fun checkCookiesAndMaybeFinish(currentUrl: String) {
        if (settled) return
        val cookieManager = CookieManager.getInstance()
        val candidateUrls = buildList {
            add(policy.loginCookieDomain)
            addAll(policy.additionalCookieDomains)
            if (currentUrl.isNotBlank()) add(currentUrl)
        }.distinct()

        for (candidate in candidateUrls) {
            val rawCookie = cookieManager.getCookie(candidate)
            if (isCapturedAuthCookieValid(rawCookie, policy.requiredCookieName) && !rawCookie.isNullOrBlank()) {
                cookieManager.flush()
                secretStore.saveCookie(policy.sourceId, rawCookie)
                finish(authenticated = true, cancelled = false)
                return
            }
        }
    }

    private fun finish(authenticated: Boolean, cancelled: Boolean) {
        if (settled) return
        settled = true
        stopPolling()
        destroyWebView()
        try {
            dialog?.dismiss()
        } catch (_: Exception) {
            // Dialog already dismissed.
        }
        dialog = null
        onFinished(authenticated, cancelled)
    }

    private fun destroyWebView() {
        val wv = webView ?: return
        webView = null
        try {
            wv.stopLoading()
            wv.webViewClient = WebViewClient()
            wv.webChromeClient = null
            (wv.parent as? ViewGroup)?.removeView(wv)
            wv.destroy()
        } catch (_: Exception) {
            // Ignore teardown errors.
        }
    }

    companion object {
        /** Validates that a WebView CookieManager header contains a real, non-placeholder required session cookie. */
        fun isCapturedAuthCookieValid(rawCookie: String?, requiredCookieName: String): Boolean {
            val token = AndroidSourceHttpProxy.extractCookieValue(rawCookie, requiredCookieName) ?: return false
            val trimmed = token.trim()
            if (trimmed.isEmpty() || trimmed == "0" || trimmed.equals("null", ignoreCase = true) || trimmed.equals("undefined", ignoreCase = true)) {
                return false
            }
            return trimmed.length >= 6
        }

        fun clearPolicyCookies(policy: SourceProxyPolicy) {
            clearDomainCookies(policy.loginCookieDomain)
            for (extra in policy.additionalCookieDomains) {
                clearDomainCookies(extra)
            }
        }

        fun clearDomainCookies(domainUrl: String) {
            try {
                val cm = CookieManager.getInstance()
                val existing = cm.getCookie(domainUrl) ?: return
                for (pair in existing.split(';')) {
                    val name = pair.substringBefore('=').trim()
                    if (name.isNotEmpty()) {
                        cm.setCookie(domainUrl, "$name=; Max-Age=0; Path=/")
                    }
                }
                cm.flush()
            } catch (_: Exception) {
                // Best-effort cookie cleanup.
            }
        }
    }
}
