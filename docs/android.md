# Folia Android (v0.0.1)

Folia Android is a GNU AGPLv3 derivative build of [chthollyphile/folia-major](https://github.com/chthollyphile/folia-major), bringing Folia's animated lyrics engine to Android tablets and phones with special focus on **Samsung Galaxy Tab S8 Ultra (SM-X900, Android 14)** as well as common phone portrait and landscape screens.

## Scope (v0.0.1)

- **Bundled source**: NetEase Cloud Music (`FOLIA_BUNDLED_SOURCES=netease`), scoped strictly to:
  1. **收藏歌单** (Collected & created playlists, including Liked Songs)
  2. **收藏专辑** (Collected/subscribed albums)
  3. **个性化推荐歌单** (Strictly account-generated personalized playlists — **每日推荐 (Daily Mix)** via `/recommend/songs` and official personal **雷达歌单 / 私人雷达** filtered by NetEase MGC data semantics from `/recommend/resource` and `HOMEPAGE_BLOCK_MGC_PLAYLIST`; generic discovery/UGC/hot/chart feeds are excluded)
- **Self-contained Android bridge**: No external NetEase API server is required. Same-origin requests to `/__folia_source_api/netease/*` are intercepted inside `FoliaBridgeWebViewClient` and served directly by the embedded Kotlin `NeteaseBridge` (WEAPI / EAPI / XEAPI with pure RFC 7748 X25519).
- **Authentication**: Supports both QR code sign-in and single-device Cookie sign-in (verified live before saving; credentials are never logged or committed).
- **Background playback & media controls**: Android 14 Foreground Service (`MediaPlaybackService`, `foregroundServiceType="mediaPlayback"`) with `MediaSessionCompat`, lockscreen artwork & seek controls, `AudioFocus` + noisy-audio pause handling, and partial `WakeLock`/`WifiLock` while playing. Heavy lyric animations automatically pause while the app is backgrounded or the screen is off.
- **Adaptive layouts, Lattice Poster Wall & Player styles**:
  - **Upstream Lattice (队列拼贴)**: First-class 1-tap reachable and toggleable from both Library and Player (`Home ↔ Player ↔ Lattice`), preserving the authentic centered expanded playing card with live animated lyrics/translations/controls surrounded by the full queue poster wall, adapted for touch targets, hardware Back, Android safe areas, orientation re-centering, and mobile GPU pacing.
  - **Tab S8 Ultra Landscape**: Slim navigation rail, 4–6 column adaptive cover grid, side-by-side split playlist/album track detail pane, optional Classic 3D Grid toggle, and toggleable **Split Stage (双栏舞台)** player alongside Folia's **Fullscreen Lyrics (全屏歌词)** mode.
  - **Tab S8 Ultra Portrait & Phones (Portrait / Landscape)**: Safe-area aware edge-to-edge layout, bottom bar or compact rail navigation, touch-first HUD with auto-hide, quick lyric style switcher, audio quality picker, and queue drawer.

## Building Reproducible APK & AAB

Prerequisites: Node.js >= 24, JDK 21, Android SDK (API 36).

```bash
npm ci
npm run test:unit
npm run test:android:native
npm run build:android:debug
```

For signed release APK and AAB, provide a keystore via environment variables (never commit keystores or passwords):

```bash
FOLIA_KEYSTORE_PATH=/path/to/release.jks
FOLIA_KEYSTORE_PASSWORD=...
FOLIA_KEY_ALIAS=...
FOLIA_KEY_PASSWORD=...
npm run build:android:release
```

Outputs:
- Debug APK: `android/app/build/outputs/apk/debug/app-debug.apk`
- Release APK: `android/app/build/outputs/apk/release/app-release.apk`
- Release AAB: `android/app/build/outputs/bundle/release/app-release.aab`

## Samsung Galaxy Tab S8 Ultra Display Note

On Samsung One UI tablets (including Galaxy Tab S8 Ultra / SM-X900, Android 14), if system **Settings → Display → Full screen apps** or **Labs → Landscape view for portrait apps** overrides the app's aspect ratio (e.g. 4:3 or 16:9), Android constrains the WebView viewport to a letterboxed area. Set **Folia** to **Full screen (App default)** for full edge-to-edge split-pane and split-stage rendering across the 14.6-inch display.

## Verification Scope & Known Issues (v0.0.1)

- **Real-device verification**: Verified on **Samsung Galaxy Tab S8 Ultra (SM-X900, Android 14, 120Hz OLED)** in both Landscape (`2960×1848` / `1480×924` dp) and Portrait (`1848×2960` / `924×1480` dp), including live Lattice poster-wall dragging (`dumpsys gfxinfo framestats` raw capture over `45.81s`: `4,751` frames, `103.7` avg frames/s / `105.9 Hz` active Vsync cadence, `13.98%` 120Hz FrameTimeline jank, CPU P50 `15ms` / P95 `26ms` / P99 `34ms`, GPU P50 `7ms` / P95 `14ms` / P99 `17ms`), hardware Back navigation, Split Stage, Fullscreen Lyrics, Android 14 `MediaPlaybackService`, Collected Playlists, Collected Albums, and strictly account-generated Personalized Recommendations (`每日推荐` + personal MGC radars).
- **Phone verification**: Phone layouts (`390×844` portrait / `844×390` landscape) were verified via Playwright layout checks only; no physical Android phone verification was performed for v0.0.1.
- **Typography note**: Android library and player body/control typography uses `>= 12px`; upstream Lattice poster index badges and compact wall tool panel hints/kbd labels intentionally retain `11px` / `10px`.
- **Known P2 issues (deferred out of v0.0.1)**:
  1. Upstream NetEase payload field changes on other accounts could potentially let an official editorial playlist pass the MGC semantic filter if NetEase reuses MGC markers.
  2. Depending on list height and scroll position, the floating mini-player bar at the bottom of Home can partially overlap the final visible row until scrolled into the bottom spacer.
  3. Quarantined pre-`75fe6b391` legacy screen recordings have differing capture resolutions and are excluded from current HEAD evidence.

## License & Attribution

Folia Android preserves the original Git history, attribution, and **GNU Affero General Public License v3.0 (AGPL-3.0)** from [chthollyphile/folia-major](https://github.com/chthollyphile/folia-major). See [LICENSE](../LICENSE).
