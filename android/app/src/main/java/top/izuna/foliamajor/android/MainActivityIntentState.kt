package top.izuna.foliamajor.android

import android.os.Bundle
import java.nio.charset.StandardCharsets
import java.security.MessageDigest

/**
 * Pure-Kotlin state helper for [MainActivity] instance-state persistence and incoming intent deduplication.
 *
 * Stores only SHA-256 fingerprints of consumed OAuth redirects and shared verification links so raw
 * OAuth codes, states, tokens, or verification URLs are never persisted in `savedInstanceState`.
 */
internal class MainActivityIntentState {
    private val consumedFingerprints = LinkedHashSet<String>()

    var immersiveRequested: Boolean = false
    var lightSystemBarsRequested: Boolean = false
    var notificationPermissionRequested: Boolean = false

    /**
     * Marks an incoming intent payload as consumed and returns `true` if it has not been processed
     * before, or `false` if this exact intent payload was already consumed (e.g. before Activity recreation).
     */
    fun markConsumedIfNew(kind: String, rawPayload: String): Boolean {
        val clean = rawPayload.trim()
        if (clean.isEmpty()) return false
        val fp = fingerprint(kind, clean)
        if (consumedFingerprints.contains(fp)) {
            return false
        }
        consumedFingerprints.add(fp)
        while (consumedFingerprints.size > MAX_TRACKED_FINGERPRINTS) {
            val oldest = consumedFingerprints.iterator().next()
            consumedFingerprints.remove(oldest)
        }
        return true
    }

    fun exportFingerprints(): ArrayList<String> = ArrayList(consumedFingerprints)

    fun saveToBundle(outState: Bundle) {
        outState.putBoolean(KEY_IMMERSIVE_REQUESTED, immersiveRequested)
        outState.putBoolean(KEY_LIGHT_SYSTEM_BARS, lightSystemBarsRequested)
        outState.putBoolean(KEY_NOTIFICATION_PERMISSION_REQUESTED, notificationPermissionRequested)
        outState.putStringArrayList(KEY_CONSUMED_INTENT_FINGERPRINTS, exportFingerprints())
    }

    fun restoreFromBundle(savedInstanceState: Bundle?) {
        if (savedInstanceState == null) return
        immersiveRequested = savedInstanceState.getBoolean(KEY_IMMERSIVE_REQUESTED, immersiveRequested)
        lightSystemBarsRequested = savedInstanceState.getBoolean(KEY_LIGHT_SYSTEM_BARS, lightSystemBarsRequested)
        notificationPermissionRequested = savedInstanceState.getBoolean(
            KEY_NOTIFICATION_PERMISSION_REQUESTED,
            notificationPermissionRequested,
        )
        val savedFingerprints = savedInstanceState.getStringArrayList(KEY_CONSUMED_INTENT_FINGERPRINTS)
        if (savedFingerprints != null) {
            consumedFingerprints.clear()
            for (fp in savedFingerprints) {
                if (!fp.isNullOrBlank()) {
                    consumedFingerprints.add(fp)
                }
            }
        }
    }

    fun saveToMap(): Map<String, Any> = linkedMapOf(
        KEY_IMMERSIVE_REQUESTED to immersiveRequested,
        KEY_LIGHT_SYSTEM_BARS to lightSystemBarsRequested,
        KEY_NOTIFICATION_PERMISSION_REQUESTED to notificationPermissionRequested,
        KEY_CONSUMED_INTENT_FINGERPRINTS to exportFingerprints(),
    )

    fun restoreFromMap(saved: Map<String, Any?>?) {
        if (saved == null) return
        (saved[KEY_IMMERSIVE_REQUESTED] as? Boolean)?.let { immersiveRequested = it }
        (saved[KEY_LIGHT_SYSTEM_BARS] as? Boolean)?.let { lightSystemBarsRequested = it }
        (saved[KEY_NOTIFICATION_PERMISSION_REQUESTED] as? Boolean)?.let { notificationPermissionRequested = it }
        @Suppress("UNCHECKED_CAST")
        val savedFingerprints = saved[KEY_CONSUMED_INTENT_FINGERPRINTS] as? List<String>
        if (savedFingerprints != null) {
            consumedFingerprints.clear()
            for (fp in savedFingerprints) {
                if (fp.isNotBlank()) {
                    consumedFingerprints.add(fp)
                }
            }
        }
    }

    companion object {
        const val KIND_OAUTH_REDIRECT = "oauth_redirect"
        const val KIND_SHARE_VERIFICATION = "share_verification"
        const val KIND_SHARE_CONTENT = "share_content"
        const val KIND_DEEP_LINK = "deep_link"
        const val KIND_EXTERNAL_AUDIO = "external_audio"

        internal const val KEY_IMMERSIVE_REQUESTED = "folia_immersive_requested"
        internal const val KEY_LIGHT_SYSTEM_BARS = "folia_light_system_bars"
        internal const val KEY_NOTIFICATION_PERMISSION_REQUESTED = "folia_notification_permission_requested"
        internal const val KEY_CONSUMED_INTENT_FINGERPRINTS = "folia_consumed_intent_fingerprints"

        private const val MAX_TRACKED_FINGERPRINTS = 16

        internal fun fingerprint(kind: String, rawPayload: String): String {
            val digest = MessageDigest.getInstance("SHA-256")
                .digest("$kind:$rawPayload".toByteArray(StandardCharsets.UTF_8))
            val hex = StringBuilder(digest.size * 2)
            for (b in digest) {
                val v = b.toInt() and 0xff
                hex.append(HEX_CHARS[v ushr 4])
                hex.append(HEX_CHARS[v and 0x0f])
            }
            return hex.toString()
        }

        private val HEX_CHARS = charArrayOf(
            '0', '1', '2', '3', '4', '5', '6', '7',
            '8', '9', 'a', 'b', 'c', 'd', 'e', 'f',
        )
    }
}
