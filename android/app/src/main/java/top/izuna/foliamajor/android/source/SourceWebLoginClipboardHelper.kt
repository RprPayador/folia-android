package top.izuna.foliamajor.android.source

// 管理音源登录弹窗的剪贴板读取、验证链接识别与横幅去重状态。
import android.content.ClipboardManager
import android.content.Context

/** 剪贴板验证链接读取、来源过滤与重复提示去重协作者。 */
internal class SourceWebLoginClipboardHelper(
    private val sourceId: String,
    private val clipboardTextProvider: () -> String?,
    private val warningLogger: (String, Throwable?) -> Unit,
) {
    var lastDetectedUrl: String? = null
        private set

    var lastOfferedUrl: String? = null
        private set

    /** 后台安全读取剪贴板文本；任何系统或权限异常均经脱敏日志记录并返回 null。 */
    fun readClipboardText(): String? {
        return runCatching {
            clipboardTextProvider()?.trim()?.takeIf { it.isNotEmpty() }
        }.onFailure { err ->
            warningLogger(
                "[SourceWebViewLoginDialog] readClipboardText failed for source=$sourceId: ${err.javaClass.simpleName}",
                err,
            )
        }.getOrNull()
    }

    /** 检测剪贴板中尚未提示过的当前音源验证链接；若命中则记录并返回 URL，否则返回 null。 */
    fun inspectForNewVerificationLink(): String? {
        val clipText = readClipboardText() ?: return null
        val detected = SourceWebLoginPolicy.extractVerificationLink(clipText, preferredSourceId = sourceId) ?: return null
        if (detected.sourceId != sourceId) return null
        if (detected.url == lastOfferedUrl) return null
        lastDetectedUrl = detected.url
        lastOfferedUrl = detected.url
        return detected.url
    }

    /** 读取剪贴板用于点击「粘贴验证链接」：若已含当前音源有效链接直接返回，否则回传原始文本供预填输入框。 */
    fun resolvePasteClickInput(): Pair<String?, String?> {
        val clipText = readClipboardText()
        val detected = extractMatchingVerificationUrl(clipText)
        return detected to clipText
    }

    /** 从用户手动粘贴的文本中提取匹配当前音源的 HTTPS 验证链接。 */
    fun extractMatchingVerificationUrl(rawText: String?): String? {
        val detected = SourceWebLoginPolicy.extractVerificationLink(rawText, preferredSourceId = sourceId)
        return detected?.takeIf { it.sourceId == sourceId }?.url
    }

    companion object {
        fun createSystemClipboardTextProvider(context: Context): () -> String? = {
            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            if (cm != null && cm.hasPrimaryClip()) {
                val clip = cm.primaryClip
                if (clip != null && clip.itemCount > 0) {
                    clip.getItemAt(0)?.coerceToText(context)?.toString()
                } else {
                    null
                }
            } else {
                null
            }
        }
    }
}
