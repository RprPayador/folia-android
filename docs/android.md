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
  - **Upstream Lattice (队列拼贴)**: First-class 1-tap reachable and toggleable from both Library and Player (`Home ↔ Player ↔ Lattice`), preserving the authentic centered expanded playing card with live animated lyrics/translations/controls surrounded by the full queue poster wall, adapted for touch targets, midpoint-anchored two-finger pinch zoom (`0.38×–1.6×`) with smooth default-scale reset on Locate Playing Song, hardware Back, Android safe areas, orientation re-centering, pooled/prewarmed WebGL lyric runtime, and mobile GPU pacing.
  - **True Android Immersive Mode**: `MainActivity` + `FoliaAndroidPlugin` expose `setImmersiveMode({ enabled })`, `getImmersiveMode()`, extended `setSystemBarAppearance({ light, immersive? })`, deduplicated safe-area CSS updates, and live `safeAreaInsetsChanged` / `folia-android-insets-changed` events (`BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE`).
  - **Tab S8 Ultra Landscape**: Slim navigation rail, 4–6 column adaptive cover grid, side-by-side split playlist/album track detail pane, optional Classic 3D Grid toggle, and toggleable **Split Stage (双栏舞台)** player alongside Folia's **Fullscreen Lyrics (全屏歌词)** mode.
  - **Tab S8 Ultra Portrait & Phones (Portrait / Landscape)**: Safe-area aware edge-to-edge layout, bottom bar or compact rail navigation, touch-first HUD with auto-hide, quick lyric style switcher, audio quality picker, and queue drawer.
- **Performance & backend regression evidence**: See [v0.0.1_perf_and_backend_report.md](perf/v0.0.1_perf_and_backend_report.md) and real-device framestats collector `dev/android/collectFramestats.mjs`.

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

- **Real-device verification**: Verified on **Samsung Galaxy Tab S8 Ultra (SM-X900, Android 14, 120Hz OLED)** in both Landscape (`2960×1848` / `1480×924` dp) and Portrait (`1848×2960` / `924×1480` dp), covering hardware Back navigation, Landscape Split Stage, Portrait Fullscreen Lyrics, Landscape & Portrait Lattice, Android 14 `MediaPlaybackService`, Collected Playlists, Collected Albums, and strictly account-generated Personalized Recommendations (`每日推荐` + personal MGC radars).
- **Lattice `dumpsys gfxinfo framestats` performance disclosure** (verbatim raw dump [`s8u_lattice_framestats_raw.txt`](https://github.com/RprPayador/folia-android/releases/download/v0.0.1/s8u_lattice_framestats_raw.txt), `132,639` B byte-preserved, and parser [`parse_framestats.mjs`](https://github.com/RprPayador/folia-android/releases/download/v0.0.1/parse_framestats.mjs), `6,531` B, published as Release `v0.0.1` assets; no concurrent `screenrecord`):
  - **统计窗口**：`45.81s` 为 `gfxinfo` 统计窗口（含滑动间停顿；原始文件头标注 `~12s continuous` 系采集者误写，原始文件保持字节不变），总计 `4,751` 帧。
  - **帧时间（IntendedVsync→FrameCompleted）**：`P50 15 / P90 23 / P95 26 / P99 34 ms`。
  - **FrameTimeline jank（自适应截止时间）**：`664/4751 = 13.98%`；同一次采集 legacy 口径 `3782/4751 = 79.60%`。
  - **GPU 耗时**：`GPU P50 7 / P90 12 / P95 14 / P99 17 ms`（仅取自 `gfxinfo` 聚合块，未逐帧复核）。
  - **PROFILEDATA 采样**：`357` 帧 = `3` 次 ring buffer 采样 × `119` 帧，覆盖约 `3.34s`（占 `45.81s` 窗口 `7.3%`）；帧起始 Vsync 间隔：均值 `9.44ms`、中位 `8.27ms`（`1-vsync 306 / 2-vsync 46 / 3-vsync 2`）。
  - **原始诊断计数与列语义披露**：`Missed Vsync = 33`、`Slow UI thread = 135`、`Slow bitmap uploads = 0`、`Slow issue draw commands = 664`、`High input latency = 8091`（未解释）、`InputEventId` 全 `0`；`GpuCompleted == FrameCompleted` 与 `CommandSubmissionCompleted == SwapBuffers` 为原始列值，尚未独立核对厂商语义。
- **Phone verification**: 手机仅做了 Playwright 布局检查，未做手机真机验收；`390×844` 竖屏有对应布局截图，`844×390` 横屏仅有测试断言声明，证据包中不含该截图。
- **Typography note**: Android library and player body/control typography uses `>= 12px`; upstream Lattice poster index badges and compact wall tool panel hints/kbd labels intentionally retain `11px` / `10px`.
- **Known P2 issues (deferred out of v0.0.1)**:
  1. Upstream NetEase payload field changes on other accounts could potentially let an official editorial playlist pass the MGC semantic filter if NetEase reuses MGC markers.
  2. Depending on list height and scroll position, the floating mini-player bar at the bottom of Home can partially overlap the final visible row until scrolled into the bottom spacer.
  3. Quarantined pre-`75fe6b391` legacy screen recordings have differing capture resolutions and are excluded from current HEAD evidence.

## License & Attribution

Folia Android preserves the original Git history, attribution, and **GNU Affero General Public License v3.0 (AGPL-3.0)** from [chthollyphile/folia-major](https://github.com/chthollyphile/folia-major). See [LICENSE](../LICENSE).
