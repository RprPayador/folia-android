package top.izuna.foliamajor.android.media

import android.os.Process

/**
 * Pure Kotlin access control and browse tree constants for `MediaBrowserServiceCompat`.
 * Restricts external callers to SystemUI, Android Auto, Bluetooth AVRCP, platform-signed
 * system hosts, and the application itself.
 */
internal object MediaBrowserAccessPolicy {
    const val MEDIA_ROOT_BROWSABLE = "__FOLIA_ROOT__"
    const val MEDIA_ROOT_RECENT = "__FOLIA_RECENT__"
    const val MEDIA_NODE_RECENT = "__FOLIA_NODE_RECENT__"
    const val MEDIA_NODE_QUEUE = "__FOLIA_NODE_QUEUE__"

    internal val TRUSTED_MEDIA_CONTROL_PACKAGES: Set<String> = setOf(
        "com.android.systemui",
        "com.android.bluetooth",
        "com.google.android.bluetooth",
        "com.google.android.projection.gearhead",
        "com.android.car.media",
        "com.google.android.carassistant",
        "com.google.android.wearable.app",
    )

    private val ALLOWED_CLIENT_PACKAGES: Set<String> = TRUSTED_MEDIA_CONTROL_PACKAGES

    fun isCallerAllowed(
        clientPackageName: String?,
        clientUid: Int,
        ownPackageName: String?,
        ownUid: Int,
        hasPlatformSignature: Boolean = false,
    ): Boolean {
        if (clientUid == ownUid && ownUid > 0) return true
        if (clientUid == Process.SYSTEM_UID) return true
        val pkg = clientPackageName?.trim().orEmpty()
        if (pkg.isEmpty()) return false
        if (!ownPackageName.isNullOrBlank() && pkg == ownPackageName) return true
        if (hasPlatformSignature) return true
        return pkg in ALLOWED_CLIENT_PACKAGES
    }
}
