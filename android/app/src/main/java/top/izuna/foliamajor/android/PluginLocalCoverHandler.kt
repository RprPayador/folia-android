package top.izuna.foliamajor.android

import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import top.izuna.foliamajor.android.local.AndroidLocalCoverStore
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

// 本地歌曲封面资产存储协作者：负责在后台 IO 线程处理内容寻址封面的存在性校验、写入、单删、批删与全量清空。
internal class PluginLocalCoverHandler(
    private val runtime: PluginBridgeRuntime,
    var localCoverStoreOverride: AndroidLocalCoverStore? = null,
    private val base64Decoder: (String) -> ByteArray = Base64Compat::decode,
) {
    companion object {
        internal fun estimateBase64DecodedBytes(rawBase64: String): Long {
            val trimmed = rawBase64.trim()
            val len = trimmed.length
            if (len == 0) return 0L
            val padCount = when {
                trimmed[len - 1] != '=' -> 0
                len >= 2 && trimmed[len - 2] == '=' -> 2
                else -> 1
            }
            val dataLen = (len - padCount).toLong().coerceAtLeast(0L)
            val fullGroupsBytes = (dataLen / 4L) * 3L
            val remBytes = when ((dataLen % 4L).toInt()) {
                2 -> 1L
                3 -> 2L
                else -> 0L
            }
            return fullGroupsBytes + remBytes
        }
    }

    private val localCoverStoreInitialized = AtomicBoolean(false)
    private val localCoverStore: AndroidLocalCoverStore by lazy {
        localCoverStoreInitialized.set(true)
        val filesDir = runtime.resolveFilesDir()
            ?: runtime.requireContext().applicationContext.filesDir
        AndroidLocalCoverStore(File(filesDir, AndroidLocalCoverStore.LOCAL_COVER_DIR_NAME))
    }

    fun close() {
        if (localCoverStoreInitialized.get()) {
            localCoverStore.close()
        }
    }

    private fun resolveStore(): AndroidLocalCoverStore = localCoverStoreOverride ?: localCoverStore

    fun hasLocalCoverAsset(call: PluginCall) {
        val assetId = call.getString("assetId")?.trim().orEmpty()
        if (AndroidLocalCoverStore.parseAssetId(assetId) == null) {
            runtime.safeResolve(
                call,
                JSObject().apply {
                    put("exists", false)
                },
                "hasLocalCoverAsset",
            )
            return
        }
        runtime.submitIoTask(call = call, rejectedMessage = "Plugin is destroyed") {
            try {
                val exists = resolveStore().has(assetId)
                runtime.safeResolve(
                    call,
                    JSObject().apply {
                        put("exists", exists)
                    },
                    "hasLocalCoverAsset",
                )
            } catch (err: Exception) {
                runtime.safeReject(
                    call = call,
                    message = "Failed to check local cover asset: ${err.javaClass.simpleName}",
                    err = err,
                    operation = "hasLocalCoverAsset",
                )
            }
        }
    }

    fun saveLocalCoverAsset(call: PluginCall) {
        val assetId = call.getString("assetId")?.trim().orEmpty()
        val mimeType = call.getString("mimeType")?.trim().orEmpty()
        val dataBase64 = call.getString("dataBase64")?.trim().orEmpty()
        if (AndroidLocalCoverStore.parseAssetId(assetId) == null) {
            runtime.safeReject(call = call, message = "Invalid local cover asset id", operation = "saveLocalCoverAsset")
            return
        }
        if (AndroidLocalCoverStore.normalizeMimeType(mimeType) == null) {
            runtime.safeReject(call = call, message = "Unsupported local cover MIME type", operation = "saveLocalCoverAsset")
            return
        }
        if (dataBase64.isEmpty()) {
            runtime.safeReject(call = call, message = "Local cover payload is empty", operation = "saveLocalCoverAsset")
            return
        }
        if (estimateBase64DecodedBytes(dataBase64) > AndroidLocalCoverStore.MAX_COVER_BYTES.toLong()) {
            runtime.safeReject(
                call = call,
                message = "Local cover asset exceeds maximum allowed size",
                operation = "saveLocalCoverAsset",
            )
            return
        }
        runtime.submitIoTask(call = call, rejectedMessage = "Plugin is destroyed") {
            try {
                val bytes = base64Decoder(dataBase64)
                val stored = resolveStore().write(assetId, bytes, mimeType)
                runtime.safeResolve(
                    call,
                    JSObject().apply {
                        put("saved", true)
                        put("mimeType", stored.mimeType)
                        put("size", stored.size)
                    },
                    "saveLocalCoverAsset",
                )
            } catch (err: IllegalArgumentException) {
                runtime.safeReject(
                    call = call,
                    message = err.message ?: "Invalid local cover payload",
                    err = err,
                    operation = "saveLocalCoverAsset",
                )
            } catch (err: OutOfMemoryError) {
                runtime.logError("saveLocalCoverAsset", "Out of memory while saving local cover asset", err)
                runtime.safeReject(
                    call = call,
                    message = "Failed to save local cover asset: OutOfMemoryError",
                    operation = "saveLocalCoverAsset",
                )
            } catch (err: Exception) {
                runtime.safeReject(
                    call = call,
                    message = "Failed to save local cover asset: ${err.javaClass.simpleName}",
                    err = err,
                    operation = "saveLocalCoverAsset",
                )
            }
        }
    }

    fun removeLocalCoverAsset(call: PluginCall) {
        val assetId = call.getString("assetId")?.trim().orEmpty()
        if (AndroidLocalCoverStore.parseAssetId(assetId) == null) {
            runtime.safeResolve(
                call,
                JSObject().apply {
                    put("removed", false)
                },
                "removeLocalCoverAsset",
            )
            return
        }
        runtime.submitIoTask(call = call, rejectedMessage = "Plugin is destroyed") {
            try {
                val removed = resolveStore().remove(assetId)
                runtime.safeResolve(
                    call,
                    JSObject().apply {
                        put("removed", removed)
                    },
                    "removeLocalCoverAsset",
                )
            } catch (err: Exception) {
                runtime.safeReject(
                    call = call,
                    message = "Failed to remove local cover asset: ${err.javaClass.simpleName}",
                    err = err,
                    operation = "removeLocalCoverAsset",
                )
            }
        }
    }

    fun removeLocalCoverAssets(call: PluginCall) {
        val rawArray = call.getArray("assetIds")
        val assetIds = ArrayList<String>(rawArray?.length() ?: 0)
        if (rawArray != null) {
            for (index in 0 until rawArray.length()) {
                val value = rawArray.optString(index, "").trim()
                if (value.isNotEmpty()) {
                    assetIds.add(value)
                }
            }
        }
        if (assetIds.isEmpty()) {
            runtime.safeResolve(
                call,
                JSObject().apply {
                    put("removedCount", 0)
                },
                "removeLocalCoverAssets",
            )
            return
        }
        runtime.submitIoTask(call = call, rejectedMessage = "Plugin is destroyed") {
            try {
                val removedCount = resolveStore().removeMany(assetIds)
                runtime.safeResolve(
                    call,
                    JSObject().apply {
                        put("removedCount", removedCount)
                    },
                    "removeLocalCoverAssets",
                )
            } catch (err: Exception) {
                runtime.safeReject(
                    call = call,
                    message = "Failed to remove local cover assets: ${err.javaClass.simpleName}",
                    err = err,
                    operation = "removeLocalCoverAssets",
                )
            }
        }
    }

    fun clearLocalCoverAssets(call: PluginCall) {
        runtime.submitIoTask(call = call, rejectedMessage = "Plugin is destroyed") {
            try {
                val cleared = resolveStore().clear()
                runtime.safeResolve(
                    call,
                    JSObject().apply {
                        put("cleared", cleared)
                    },
                    "clearLocalCoverAssets",
                )
            } catch (err: Exception) {
                runtime.safeReject(
                    call = call,
                    message = "Failed to clear local cover assets: ${err.javaClass.simpleName}",
                    err = err,
                    operation = "clearLocalCoverAssets",
                )
            }
        }
    }
}
