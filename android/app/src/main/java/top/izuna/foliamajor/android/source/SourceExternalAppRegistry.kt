package top.izuna.foliamajor.android.source

// 音源官方伴生 App 与外部登录入口的静态注册表。
import java.util.Locale

data class SourceExternalAppInfo(
    val sourceId: String,
    val displayName: String,
    val packageName: String,
    val loginUrl: String,
)

/**
 * Registry of official Android companion apps and external login URLs for bundled streaming sources.
 */
object SourceExternalAppRegistry {
    private val entries = linkedMapOf(
        "bandcamp" to SourceExternalAppInfo(
            sourceId = "bandcamp",
            displayName = "Bandcamp",
            packageName = "com.bandcamp.android",
            loginUrl = "https://bandcamp.com/login",
        ),
        "soundcloud" to SourceExternalAppInfo(
            sourceId = "soundcloud",
            displayName = "SoundCloud",
            packageName = "com.soundcloud.android",
            loginUrl = "https://soundcloud.com/signin",
        ),
    )

    fun all(): List<SourceExternalAppInfo> = entries.values.toList()

    fun get(sourceId: String): SourceExternalAppInfo? = entries[sourceId.trim().lowercase(Locale.US)]
}
