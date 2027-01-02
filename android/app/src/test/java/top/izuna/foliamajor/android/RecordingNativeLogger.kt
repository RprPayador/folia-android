package top.izuna.foliamajor.android

// 供纯 JVM 单元测试共用的线程安全记录型日志测试替身，用于断言日志级别、操作标识与脱敏异常类名。
import java.util.concurrent.CopyOnWriteArrayList

internal class RecordingNativeLogger(
    private val tag: String = "TestLogger",
) : FoliaNativeLogger {
    enum class Level {
        WARN,
        DEBUG,
    }

    data class Entry(
        val level: Level,
        val operation: String,
        val message: String,
        val errorSimpleName: String?,
        val formatted: String,
    )

    val entries: CopyOnWriteArrayList<Entry> = CopyOnWriteArrayList()

    override fun warn(operation: String, message: String, err: Throwable?) {
        record(Level.WARN, operation, message, err)
    }

    override fun debug(operation: String, message: String, err: Throwable?) {
        record(Level.DEBUG, operation, message, err)
    }

    fun clear() {
        entries.clear()
    }

    fun hasEntry(
        level: Level,
        operation: String,
        errorSimpleName: String? = null,
    ): Boolean = entries.any { entry ->
        entry.level == level &&
            entry.operation == operation &&
            (errorSimpleName == null || entry.errorSimpleName == errorSimpleName)
    }

    private fun record(level: Level, operation: String, message: String, err: Throwable?) {
        entries.add(
            Entry(
                level = level,
                operation = operation,
                message = message,
                errorSimpleName = err?.javaClass?.simpleName?.ifEmpty { err.javaClass.name },
                formatted = FoliaNativeLogger.formatMessage(tag, operation, message, err),
            ),
        )
    }
}
