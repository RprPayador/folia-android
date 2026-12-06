package top.izuna.foliamajor.android

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.webkit.WebSettings
import androidx.activity.OnBackPressedCallback
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.BridgeActivity
import top.izuna.foliamajor.android.netease.NeteaseBridge
import kotlin.math.roundToInt

/**
 * Folia Android MainActivity:
 * - Registers FoliaAndroidPlugin and same-origin Kotlin NeteaseBridge WebView interceptor
 * - Enables edge-to-edge display with live safe-area CSS custom properties for Tab S8U & phones
 * - Configures WebView for uninterrupted audio autoplay and strict HTTPS mixed-content blocking
 * - Routes hardware/gesture Back presses into Folia JS with safe moveTaskToBack fallback
 */
class MainActivity : BridgeActivity() {

    data class SafeInsetsDp(val top: Int, val right: Int, val bottom: Int, val left: Int)

    @Volatile
    var currentSafeInsetsDp: SafeInsetsDp = SafeInsetsDp(0, 0, 0, 0)
        private set

    private val neteaseBridge = NeteaseBridge()
    private var notificationPermissionRequested = false

    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(FoliaAndroidPlugin::class.java)
        super.onCreate(savedInstanceState)

        configureEdgeToEdge()
        configureWebView()
        installBackHandler()
    }

    @Suppress("DEPRECATION")
    private fun configureEdgeToEdge() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            window.statusBarColor = Color.TRANSPARENT
            window.navigationBarColor = Color.TRANSPARENT
        }
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }

        val root = window.decorView
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, windowInsets ->
            val sysBars = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val density = resources.displayMetrics.density.coerceAtLeast(1f)
            val next = SafeInsetsDp(
                top = (sysBars.top / density).roundToInt(),
                right = (sysBars.right / density).roundToInt(),
                bottom = (sysBars.bottom / density).roundToInt(),
                left = (sysBars.left / density).roundToInt(),
            )
            currentSafeInsetsDp = next
            pushSafeInsetsToWebView(next)
            ViewCompat.onApplyWindowInsets(view, windowInsets)
        }
        ViewCompat.requestApplyInsets(root)
    }

    private fun pushSafeInsetsToWebView(insets: SafeInsetsDp) {
        val webView = bridge?.webView ?: return
        val js = """
            (function(){
                var r = document.documentElement;
                if (!r) return;
                r.style.setProperty('--android-safe-top', '${insets.top}px');
                r.style.setProperty('--android-safe-right', '${insets.right}px');
                r.style.setProperty('--android-safe-bottom', '${insets.bottom}px');
                r.style.setProperty('--android-safe-left', '${insets.left}px');
            })();
        """.trimIndent()
        webView.post { webView.evaluateJavascript(js, null) }
    }

    private fun configureWebView() {
        val webView = bridge?.webView ?: return
        webView.setBackgroundColor(Color.parseColor("#09090b"))
        webView.overScrollMode = android.view.View.OVER_SCROLL_NEVER
        webView.settings.apply {
            mediaPlaybackRequiresUserGesture = false
            domStorageEnabled = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
        }
        bridge.webViewClient = FoliaBridgeWebViewClient(bridge, neteaseBridge)
    }

    private fun installBackHandler() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val webView = bridge?.webView
                if (webView == null) {
                    moveTaskToBack(true)
                    return
                }
                val js = """
                    (function(){
                        var ev = new CustomEvent('folia-android-back', { cancelable: true });
                        window.dispatchEvent(ev);
                        return ev.defaultPrevented ? 'handled' : 'unhandled';
                    })();
                """.trimIndent()
                webView.evaluateJavascript(js) { raw ->
                    val handled = raw != null && raw.contains("handled") && !raw.contains("unhandled")
                    if (!handled) {
                        moveTaskToBack(true)
                    }
                }
            }
        })
    }

    fun ensureNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || notificationPermissionRequested) {
            return
        }
        val granted = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
            notificationPermissionRequested = true
            runOnUiThread {
                ActivityCompat.requestPermissions(
                    this,
                    arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                    4102,
                )
            }
        }
    }

    override fun onStart() {
        super.onStart()
        FoliaAndroidPlugin.activeInstance?.emitBackgroundState(false)
        pushSafeInsetsToWebView(currentSafeInsetsDp)
    }

    override fun onStop() {
        FoliaAndroidPlugin.activeInstance?.emitBackgroundState(true)
        super.onStop()
    }
}
