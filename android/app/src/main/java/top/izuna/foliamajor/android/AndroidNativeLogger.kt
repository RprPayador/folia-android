package top.izuna.foliamajor.android

// 基于 android.util.Log 的默认原生日志适配器，输出带统一脱敏格式的告警与调试日志。
import android.util.Log

class AndroidNativeLogger(
    private val tag: String,
    private val warnSink: (tag: String, message: String) -> Unit = { logTag, formatted -> Log.w(logTag, formatted) },
    private val debugSink: (tag: String, message: String) -> Unit = { logTag, formatted -> Log.d(logTag, formatted) },
) : FoliaNativeLogger {
    override fun warn(operation: String, message: String, err: Throwable?) {
        warnSink(tag, FoliaNativeLogger.formatMessage(tag, operation, message, err))
    }

    override fun debug(operation: String, message: String, err: Throwable?) {
        debugSink(tag, FoliaNativeLogger.formatMessage(tag, operation, message, err))
    }
}
