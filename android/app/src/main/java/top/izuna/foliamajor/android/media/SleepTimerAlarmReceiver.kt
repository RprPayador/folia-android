package top.izuna.foliamajor.android.media

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

// 非导出静态广播接收器：接收 Doze 兼容睡眠定时 AlarmManager 唤醒广播，即使 MediaPlaybackService 已停止也能可靠触发停播。
class SleepTimerAlarmReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context?, intent: Intent?) {
        if (intent?.action != MediaPlaybackService.ACTION_SLEEP_TIMER_EXPIRED) return
        val token = intent.getStringExtra(MediaPlaybackService.EXTRA_SLEEP_TIMER_TOKEN)?.trim().orEmpty()
        if (token.isEmpty()) return
        MediaPlaybackService.handleAppSleepTimerTrigger(token, context)
    }
}
