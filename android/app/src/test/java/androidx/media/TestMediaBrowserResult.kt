package androidx.media

import android.support.v4.media.MediaBrowserCompat

class TestMediaBrowserResult(
    debug: Any? = "test-browse-result",
) : MediaBrowserServiceCompat.Result<MutableList<MediaBrowserCompat.MediaItem>>(debug) {
    var detachCount: Int = 0
        private set
    var sendResultCount: Int = 0
        private set
    var deliveredItems: MutableList<MediaBrowserCompat.MediaItem>? = null
        private set

    override fun detach() {
        detachCount++
        super.detach()
    }

    override fun onResultSent(result: MutableList<MediaBrowserCompat.MediaItem>?) {
        sendResultCount++
        deliveredItems = result
    }
}
