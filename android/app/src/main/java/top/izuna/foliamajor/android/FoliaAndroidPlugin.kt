package top.izuna.foliamajor.android

import android.content.Intent
import android.os.Build
import android.view.WindowManager
import androidx.core.content.ContextCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import top.izuna.foliamajor.android.media.MediaPlaybackService

/**
 * Native Capacitor bridge exposing Android 14 Foreground MediaPlaybackService controls,
 * safe-area inset queries, keep-screen-on toggle, background lifecycle events, and
 * non-destructive moveTaskToBack navigation.
 */
@CapacitorPlugin(name = "FoliaAndroid")
class FoliaAndroidPlugin : Plugin() {

    companion object {
        @Volatile
        var activeInstance: FoliaAndroidPlugin? = null
    }

    override fun load() {
        super.load()
        activeInstance = this
        MediaPlaybackService.actionListener = { action, positionMs ->
            val payload = JSObject().apply {
                put("action", action)
                if (positionMs != null) put("positionMs", positionMs)
            }
            notifyListeners("mediaAction", payload, true)
        }
    }

    override fun handleOnDestroy() {
        if (activeInstance === this) {
            activeInstance = null
        }
        MediaPlaybackService.actionListener = null
        super.handleOnDestroy()
    }

    fun emitBackgroundState(isBackground: Boolean) {
        val payload = JSObject().apply {
            put("background", isBackground)
        }
        notifyListeners("appBackgroundChanged", payload, true)
    }

    @PluginMethod
    fun updateMediaState(call: PluginCall) {
        val title = call.getString("title") ?: "Folia"
        val artist = call.getString("artist") ?: ""
        val album = call.getString("album") ?: ""
        val coverUrl = call.getString("coverUrl") ?: ""
        val isPlaying = call.getBoolean("isPlaying", false) ?: false
        val durationMs = (call.getDouble("durationMs") ?: 0.0).toLong().coerceAtLeast(0L)
        val positionMs = (call.getDouble("positionMs") ?: 0.0).toLong().coerceAtLeast(0L)

        val act = activity
        if (act is MainActivity && isPlaying) {
            act.ensureNotificationPermissionIfNeeded()
        }

        val intent = Intent(context, MediaPlaybackService::class.java).apply {
            action = MediaPlaybackService.ACTION_UPDATE
            putExtra(MediaPlaybackService.EXTRA_TITLE, title)
            putExtra(MediaPlaybackService.EXTRA_ARTIST, artist)
            putExtra(MediaPlaybackService.EXTRA_ALBUM, album)
            putExtra(MediaPlaybackService.EXTRA_COVER_URL, coverUrl)
            putExtra(MediaPlaybackService.EXTRA_IS_PLAYING, isPlaying)
            putExtra(MediaPlaybackService.EXTRA_DURATION_MS, durationMs)
            putExtra(MediaPlaybackService.EXTRA_POSITION_MS, positionMs)
        }
        try {
            if (isPlaying && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ContextCompat.startForegroundService(context, intent)
            } else {
                context.startService(intent)
            }
            call.resolve()
        } catch (_: IllegalStateException) {
            // Android 12+ may restrict starting a non-foreground service when already backgrounded; keep quiet.
            call.resolve()
        } catch (err: Exception) {
            call.reject("Failed to update media service", err)
        }
    }

    @PluginMethod
    fun clearMediaState(call: PluginCall) {
        val intent = Intent(context, MediaPlaybackService::class.java).apply {
            action = MediaPlaybackService.ACTION_CLEAR
        }
        try {
            context.startService(intent)
        } catch (_: Exception) {
            // Service not running
        }
        call.resolve()
    }

    @PluginMethod
    fun moveTaskToBack(call: PluginCall) {
        activity?.runOnUiThread {
            activity?.moveTaskToBack(true)
        }
        call.resolve()
    }

    @PluginMethod
    fun getSafeAreaInsets(call: PluginCall) {
        val act = activity as? MainActivity
        val insets = act?.currentSafeInsetsDp ?: MainActivity.SafeInsetsDp(0, 0, 0, 0)
        val result = JSObject().apply {
            put("top", insets.top)
            put("right", insets.right)
            put("bottom", insets.bottom)
            put("left", insets.left)
        }
        call.resolve(result)
    }

    @PluginMethod
    fun setKeepScreenOn(call: PluginCall) {
        val enabled = call.getBoolean("enabled", false) ?: false
        activity?.runOnUiThread {
            if (enabled) {
                activity?.window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            } else {
                activity?.window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }
        call.resolve()
    }

    @PluginMethod
    fun setSystemBarAppearance(call: PluginCall) {
        val isLightPage = call.getBoolean("light", false) ?: false
        activity?.runOnUiThread {
            val win = activity?.window ?: return@runOnUiThread
            WindowInsetsControllerCompat(win, win.decorView).apply {
                isAppearanceLightStatusBars = isLightPage
                isAppearanceLightNavigationBars = isLightPage
            }
        }
        call.resolve()
    }
}
