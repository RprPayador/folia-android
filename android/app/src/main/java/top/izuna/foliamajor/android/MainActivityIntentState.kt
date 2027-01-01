package top.izuna.foliamajor.android

import android.os.Bundle
import java.nio.charset.StandardCharsets
import java.security.MessageDigest

/**
 * Pure-Kotlin state helper for [MainActivity] instance-state persistence and incoming intent deduplication.
 *
 * Distinguishes one-time security credentials ([KIND_OAUTH_REDIRECT], [KIND_SHARE_VERIFICATION])—which
 * are permanently deduplicated via SHA-256 fingerprints persisted in `savedInstanceState`—from repeatable
 * user intents ([KIND_EXTERNAL_AUDIO], [KIND_DEEP_LINK], [KIND_SHARE_CONTENT]), which are never
 * permanently blocked and instead rely on `clearConsumedIntent()` and restoration guards.
 *
 * Stores only SHA-256 fingerprints of consumed OAuth redirects and shared verification links so raw
 * OAuth codes, states, tokens, or verification URLs are never persisted in `savedInstanceState`.
 */
internal class MainActivityIntentState {
    enum class IntentDedupePolicy {
        /** One-time security credentials: permanently deduplicated via persisted SHA-256 fingerprints. */
        ONE_TIME_PERSISTENT,

        /** Repeatable user actions: never permanently blocked across subsequent triggers. */
        REPEATABLE_CONSUMPTION,
    }

    private val consumedFingerprints = LinkedHashSet<String>()

    var immersiveRequested: Boolean = false
    var lightSystemBarsRequested: Boolean = false
    var savedThemeModeWireValue: String? = null
    var savedSystemIsDaylight: Boolean? = null
    var notificationPermissionRequested: Boolean = false

    /**
     * Marks an incoming intent payload as consumed and returns `true` if it should be processed.
     *
     * - For [IntentDedupePolicy.ONE_TIME_PERSISTENT] kinds ([KIND_OAUTH_REDIRECT],
     *   [KIND_SHARE_VERIFICATION]), records a SHA-256 fingerprint (up to [MAX_TRACKED_FINGERPRINTS])
     *   and returns `false` on any replay, including after Activity recreation.
     * - For [IntentDedupePolicy.REPEATABLE_CONSUMPTION] kinds ([KIND_EXTERNAL_AUDIO],
     *   [KIND_DEEP_LINK], [KIND_SHARE_CONTENT]), returns `true` for non-blank payloads without
     *   recording a permanent fingerprint so legitimate repeat user actions always succeed.
     */
    fun markConsumedIfNew(kind: String, rawPayload: String): Boolean {
        val clean = rawPayload.trim()
        if (clean.isEmpty()) return false
        if (!requiresPermanentDedupe(kind)) {
            return true
        }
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
        savedThemeModeWireValue?.takeIf { it.isNotBlank() }?.let {
            outState.putString(KEY_SAVED_THEME_MODE, it)
        }
        savedSystemIsDaylight?.let {
            outState.putBoolean(KEY_SAVED_SYSTEM_IS_DAYLIGHT, it)
        }
        outState.putBoolean(KEY_NOTIFICATION_PERMISSION_REQUESTED, notificationPermissionRequested)
        outState.putStringArrayList(KEY_CONSUMED_INTENT_FINGERPRINTS, exportFingerprints())
    }

    fun restoreFromBundle(savedInstanceState: Bundle?) {
        if (savedInstanceState == null) return
        immersiveRequested = savedInstanceState.getBoolean(KEY_IMMERSIVE_REQUESTED, immersiveRequested)
        lightSystemBarsRequested = savedInstanceState.getBoolean(KEY_LIGHT_SYSTEM_BARS, lightSystemBarsRequested)
        savedThemeModeWireValue = savedInstanceState.getString(KEY_SAVED_THEME_MODE)?.takeIf { it.isNotBlank() }
        savedSystemIsDaylight = if (savedInstanceState.containsKey(KEY_SAVED_SYSTEM_IS_DAYLIGHT)) {
            savedInstanceState.getBoolean(KEY_SAVED_SYSTEM_IS_DAYLIGHT)
        } else {
            null
        }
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

    fun saveToMap(): Map<String, Any> = linkedMapOf<String, Any>(
        KEY_IMMERSIVE_REQUESTED to immersiveRequested,
        KEY_LIGHT_SYSTEM_BARS to lightSystemBarsRequested,
        KEY_NOTIFICATION_PERMISSION_REQUESTED to notificationPermissionRequested,
        KEY_CONSUMED_INTENT_FINGERPRINTS to exportFingerprints(),
    ).apply {
        savedThemeModeWireValue?.takeIf { it.isNotBlank() }?.let { put(KEY_SAVED_THEME_MODE, it) }
        savedSystemIsDaylight?.let { put(KEY_SAVED_SYSTEM_IS_DAYLIGHT, it) }
    }

    fun restoreFromMap(saved: Map<String, Any?>?) {
        if (saved == null) return
        (saved[KEY_IMMERSIVE_REQUESTED] as? Boolean)?.let { immersiveRequested = it }
        (saved[KEY_LIGHT_SYSTEM_BARS] as? Boolean)?.let { lightSystemBarsRequested = it }
        savedThemeModeWireValue = (saved[KEY_SAVED_THEME_MODE] as? String)?.takeIf { it.isNotBlank() }
        savedSystemIsDaylight = saved[KEY_SAVED_SYSTEM_IS_DAYLIGHT] as? Boolean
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

        private val ONE_TIME_PERSISTENT_KINDS = setOf(
            KIND_OAUTH_REDIRECT,
            KIND_SHARE_VERIFICATION,
        )

        fun dedupePolicyFor(kind: String): IntentDedupePolicy =
            if (kind in ONE_TIME_PERSISTENT_KINDS) {
                IntentDedupePolicy.ONE_TIME_PERSISTENT
            } else {
                IntentDedupePolicy.REPEATABLE_CONSUMPTION
            }

        fun requiresPermanentDedupe(kind: String): Boolean =
            dedupePolicyFor(kind) == IntentDedupePolicy.ONE_TIME_PERSISTENT

        internal const val KEY_IMMERSIVE_REQUESTED = "folia_immersive_requested"
        internal const val KEY_LIGHT_SYSTEM_BARS = "folia_light_system_bars"
        internal const val KEY_SAVED_THEME_MODE = "folia_saved_theme_mode"
        internal const val KEY_SAVED_SYSTEM_IS_DAYLIGHT = "folia_saved_system_is_daylight"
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
