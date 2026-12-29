package top.izuna.foliamajor.android

import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import top.izuna.foliamajor.android.ai.AiCredentialStatus
import top.izuna.foliamajor.android.ai.AiProxyRequest
import top.izuna.foliamajor.android.ai.AndroidAiHttpProxy
import top.izuna.foliamajor.android.ai.AndroidKeystoreSecretStore

// AI 桥接域协作者：负责 Android Keystore 凭据状态管理与原生 AI HTTP 代理调用。
internal class PluginAiBridgeHandler(
    private val runtime: PluginBridgeRuntime,
    var aiSecretStoreOverride: AndroidKeystoreSecretStore? = null,
    var aiHttpProxyOverride: AndroidAiHttpProxy? = null,
) {
    private val aiSecretStore: AndroidKeystoreSecretStore by lazy {
        AndroidKeystoreSecretStore.create(runtime.requireContext())
    }
    private val aiHttpProxy: AndroidAiHttpProxy by lazy {
        AndroidAiHttpProxy(
            secretStore = resolveAiSecretStore(),
            baseClient = FoliaHttpClients.aiProxyClient(),
            requestTag = runtime.httpScopeTag,
        )
    }

    private fun resolveAiSecretStore(): AndroidKeystoreSecretStore = aiSecretStoreOverride ?: aiSecretStore
    private fun resolveAiHttpProxy(): AndroidAiHttpProxy = aiHttpProxyOverride ?: aiHttpProxy

    private fun buildAiStatusPayload(status: AiCredentialStatus): JSObject = JSObject().apply {
        put("GEMINI_API_KEY", status.geminiConfigured)
        put("OPENAI_API_KEY", status.openaiConfigured)
        put("OPENAI_API_KEY_ENDPOINT", status.openaiEndpoint ?: JSObject.NULL)
    }

    fun getAiCredentialStatus(call: PluginCall) {
        runtime.submitIoTask(call, "Failed to read Android AI credential status") {
            try {
                runtime.safeResolve(call, buildAiStatusPayload(resolveAiSecretStore().getStatus()), "getAiCredentialStatus")
            } catch (err: Exception) {
                runtime.safeReject(call, "Failed to read Android AI credential status", err, "getAiCredentialStatus")
            }
        }
    }

    fun saveAiApiKey(call: PluginCall) {
        val keyName = call.getString("keyName")?.trim().orEmpty()
        val apiKey = call.getString("apiKey") ?: ""
        val endpointUrl = call.getString("endpointUrl")
        if (!AndroidKeystoreSecretStore.isValidKeyName(keyName)) {
            call.reject("Unsupported AI key name")
            return
        }
        runtime.submitIoTask(call, "Failed to encrypt and save AI API key") {
            try {
                val status = resolveAiSecretStore().saveApiKey(keyName, apiKey, endpointUrl)
                runtime.safeResolve(call, buildAiStatusPayload(status), "saveAiApiKey")
            } catch (err: IllegalArgumentException) {
                val safeMessage = AndroidAiHttpProxy.redactSecret(
                    AndroidAiHttpProxy.redactSecret(err.message ?: "Invalid AI API key", apiKey),
                    apiKey.trim(),
                )
                runtime.safeReject(
                    call = call,
                    message = safeMessage,
                    err = err,
                    operation = "saveAiApiKey",
                    includeExceptionInReject = false,
                )
            } catch (err: Exception) {
                runtime.safeReject(call, "Failed to encrypt and save AI API key", err, "saveAiApiKey")
            }
        }
    }

    fun clearAiApiKey(call: PluginCall) {
        val keyName = call.getString("keyName")?.trim().orEmpty()
        if (!AndroidKeystoreSecretStore.isValidKeyName(keyName)) {
            call.reject("Unsupported AI key name")
            return
        }
        runtime.submitIoTask(call, "Failed to clear AI API key") {
            try {
                val status = resolveAiSecretStore().clearApiKey(keyName)
                runtime.safeResolve(call, buildAiStatusPayload(status), "clearAiApiKey")
            } catch (err: Exception) {
                runtime.safeReject(call, "Failed to clear AI API key", err, "clearAiApiKey")
            }
        }
    }

    fun aiHttpRequest(call: PluginCall) {
        val method = call.getString("method") ?: "POST"
        val url = call.getString("url")?.trim().orEmpty()
        val body = call.getString("body")
        val authSlot = call.getString("authSlot")?.trim().orEmpty()
        val authScheme = call.getString("authScheme")?.trim().orEmpty()
        val endpointUrl = call.getString("endpointUrl")
        val draftApiKey = call.getString("draftApiKey")
        val timeoutMs = (call.getInt("timeoutMs") ?: 60_000).toLong()

        val headers = LinkedHashMap<String, String>()
        val rawHeaders = call.getObject("headers")
        if (rawHeaders != null) {
            val keys = rawHeaders.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                val value = rawHeaders.optString(key, "")
                if (value.isNotEmpty()) {
                    headers[key] = value
                }
            }
        }

        val request = AiProxyRequest(
            method = method,
            url = url,
            headers = headers,
            body = body,
            authSlot = authSlot,
            authScheme = authScheme,
            endpointUrl = endpointUrl,
            draftApiKey = draftApiKey,
            timeoutMs = timeoutMs,
        )

        runtime.submitNetworkTask(call, "AI request cancelled") {
            try {
                val res = resolveAiHttpProxy().execute(request)
                if (runtime.isDestroyed.get() || res.errorCode == "cancelled") {
                    return@submitNetworkTask
                }
                val payload = JSObject().apply {
                    put("ok", res.ok)
                    put("status", res.status)
                    put("statusText", res.statusText)
                    put("bodyText", res.bodyText)
                    put("durationMs", res.durationMs)
                    if (res.errorCode != null) put("errorCode", res.errorCode)
                    if (res.errorMessage != null) put("errorMessage", res.errorMessage)
                }
                runtime.safeResolve(call, payload, "aiHttpRequest")
            } catch (err: Exception) {
                if (runtime.isDestroyed.get()) {
                    return@submitNetworkTask
                }
                val rawMessage = err.message?.takeIf { it.isNotBlank() } ?: "AI request failed"
                val safeMessage = AndroidAiHttpProxy.redactSecret(
                    AndroidAiHttpProxy.redactSecret(rawMessage, draftApiKey),
                    draftApiKey?.trim(),
                )
                runtime.safeReject(
                    call = call,
                    message = safeMessage,
                    err = err,
                    operation = "aiHttpRequest",
                    includeExceptionInReject = false,
                )
            }
        }
    }
}
