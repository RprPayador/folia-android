package top.izuna.foliamajor.android

// 纯 Kotlin 轻量结构化脱敏日志契约与 NOOP 实现，零 android.* 依赖，供原生协作者在生产与纯 JVM 单测中复用。
interface FoliaNativeLogger {
    fun warn(operation: String, message: String, err: Throwable? = null)

    fun debug(operation: String, message: String, err: Throwable? = null)

    companion object {
        /** 零副作用空实现，供纯 JVM 测试或纯协议组件默认使用。 */
        val NOOP: FoliaNativeLogger = object : FoliaNativeLogger {
            override fun warn(operation: String, message: String, err: Throwable?) = Unit

            override fun debug(operation: String, message: String, err: Throwable?) = Unit
        }

        /**
         * 统一结构化脱敏日志格式化，输出格式对齐 `PluginBridgeRuntime.formatLogMessage`：
         * `[Tag] [operation] message (ExceptionSimpleName)`。
         * 严禁拼接 `err.message`、堆栈、明文凭据、Token 或原始文件路径。
         */
        fun formatMessage(
            tag: String,
            operation: String,
            message: String,
            err: Throwable? = null,
        ): String {
            val suffix = err?.let {
                val typeName = it.javaClass.simpleName.ifEmpty { it.javaClass.name }
                " ($typeName)"
            }.orEmpty()
            return "[$tag] [$operation] $message$suffix"
        }
    }
}
