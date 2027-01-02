package android.media

// 纯 JVM 单元测试用 AudioManager 桩类，用于模拟系统音频服务查询与回调注册/注销抛出异常。
import android.os.Handler
import java.util.concurrent.Executor

class TestAudioManager : AudioManager() {
    var isMusicActiveError: RuntimeException? = null
    var modeError: RuntimeException? = null
    var activePlaybackConfigsError: RuntimeException? = null
    var getDevicesError: RuntimeException? = null
    var registerDeviceCallbackError: RuntimeException? = null
    var unregisterDeviceCallbackError: RuntimeException? = null
    var addModeChangedListenerError: RuntimeException? = null
    var removeModeChangedListenerError: RuntimeException? = null
    var registerPlaybackCallbackError: RuntimeException? = null
    var unregisterPlaybackCallbackError: RuntimeException? = null

    override fun isMusicActive(): Boolean {
        isMusicActiveError?.let { throw it }
        return false
    }

    override fun getMode(): Int {
        modeError?.let { throw it }
        return MODE_NORMAL
    }

    override fun getActivePlaybackConfigurations(): MutableList<AudioPlaybackConfiguration> {
        activePlaybackConfigsError?.let { throw it }
        return mutableListOf()
    }

    override fun getDevices(flags: Int): Array<AudioDeviceInfo> {
        getDevicesError?.let { throw it }
        return emptyArray()
    }

    override fun registerAudioDeviceCallback(callback: AudioDeviceCallback?, handler: Handler?) {
        registerDeviceCallbackError?.let { throw it }
    }

    override fun unregisterAudioDeviceCallback(callback: AudioDeviceCallback?) {
        unregisterDeviceCallbackError?.let { throw it }
    }

    override fun addOnModeChangedListener(executor: Executor, listener: OnModeChangedListener) {
        addModeChangedListenerError?.let { throw it }
    }

    override fun removeOnModeChangedListener(listener: OnModeChangedListener) {
        removeModeChangedListenerError?.let { throw it }
    }

    override fun registerAudioPlaybackCallback(cb: AudioPlaybackCallback, handler: Handler?) {
        registerPlaybackCallbackError?.let { throw it }
    }

    override fun unregisterAudioPlaybackCallback(cb: AudioPlaybackCallback) {
        unregisterPlaybackCallbackError?.let { throw it }
    }
}
