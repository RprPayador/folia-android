package top.izuna.foliamajor.android.media

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationManagerCompat

// 非导出静态广播接收器：处理媒体通知栏关闭、滑动删除及控制广播，进程重建后无需拉起前台服务即可可靠清理通知。
class MediaNotificationActionReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context?, intent: Intent?) {
        val ctx = context ?: return
        val action = intent?.action ?: return
        handleAction(ctx, action)
    }

    companion object {
        private const val TAG = MediaPlaybackService.TAG

        @Volatile
        internal var notificationCancellerOverride: ((Context, Int) -> Unit)? = null

        internal fun handleAction(context: Context, action: String) {
            val running = MediaPlaybackService.activeInstance
            if (running != null && running.isAliveForUpdates()) {
                if (action == MediaPlaybackService.ACTION_CLEAR) {
                    running.postClear()
                    return
                }
                val mapped = MediaPlaybackService.resolveControlActionFromIntentAction(action) ?: return
                running.postControlAction(mapped)
                return
            }

            when (action) {
                MediaPlaybackService.ACTION_CLOSE -> {
                    MediaPlaybackService.markDismissedByUserFromReceiver()
                    cancelNotificationSafely(context)
                }
                MediaPlaybackService.ACTION_CLEAR -> {
                    MediaPlaybackService.dispatchClear(null)
                    cancelNotificationSafely(context)
                }
            }
        }

        private fun cancelNotificationSafely(context: Context) {
            val override = notificationCancellerOverride
            if (override != null) {
                override.invoke(context, MediaPlaybackService.NOTIFICATION_ID)
                return
            }
            try {
                NotificationManagerCompat.from(context).cancel(MediaPlaybackService.NOTIFICATION_ID)
            } catch (err: SecurityException) {
                Log.w(
                    TAG,
                    "[MediaNotificationActionReceiver] Failed to cancel notification (${err.javaClass.simpleName})",
                )
            } catch (err: IllegalStateException) {
                Log.w(
                    TAG,
                    "[MediaNotificationActionReceiver] Failed to cancel notification (${err.javaClass.simpleName})",
                )
            } catch (err: IllegalArgumentException) {
                Log.w(
                    TAG,
                    "[MediaNotificationActionReceiver] Failed to cancel notification (${err.javaClass.simpleName})",
                )
            }
        }
    }
}
