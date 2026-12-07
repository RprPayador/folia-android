# Folia Android 平板动画流畅度优化报告（Item 33）

基线分支：`main`（`ae93725ec`，v0.0.5）  
优化分支：`RprPayador/tablet-animation-perf`  
验证状态：**本地代码验证完成** / **真机未验证**

---

## 1. 实测瓶颈与改动对照

基于真机实测线索（详情+返回、切歌、海报页内滚动卡顿；海报页滚动 janky 61.2%、切歌 janky 32.26%、WebView renderer CPU ~94%、Graphics PSS 264MB、GPU 未饱和 ~64%，判定主因是大量 DOM 重排与大图解码/上传），改动按四条优化方向拆解如下：

### 方向 1：下调封面请求尺寸与限制并发解码（降低 Graphics PSS 264MB 与解码 CPU 尖峰）

| 改动文件 | 具体内容 | 对应瓶颈 |
| --- | --- | --- |
| `src/utils/coverUrl.ts` | 新增 Android 墙面阶梯 `ANDROID_WALL_COVER_SIZE_STEPS = [256, 384, 512]`、`ANDROID_WALL_COVER_MAX_SIZE = 768`、`ANDROID_MOSAIC_COVER_MAX_SIZE = 1024` 及解析函数；桌面默认 `[256, 512, 1024]` / `1200` 不变。 | 海报页内滚动大图解码与纹理 PSS |
| `src/components/wall/useWallPosterArtwork.ts` | Android 端接入紧凑封面阶梯与 768px 封顶（拼贴 `keepOriginal` 封顶 1024px）；新增 Android 解码并发上限（`ANDROID_MAX_CONCURRENT_DECODES = 4`）与缓存上限（`240`）。 | 海报页内滚动并发 `image.decode()` 尖峰与纹理驻留 |
| `src/components/android/AndroidHomeSurface.tsx` | 歌单/专辑卡封面由 `512/400` 降为 `360/288`，底部 mini-player 封面由 `128` 降为 `96`，补充 `decoding="async"`。 | 首页书库与详情+返回封面解码 |
| `src/components/android/AndroidCollectionDetail.tsx` | Hero 封面由 `512` 降为 `256`，曲目行缩略图由 `128` 降为 `96`。 | 详情+返回与曲目列表滚动 |
| `src/components/android/AndroidPlayerOverlay.tsx` | 播放页大封面由 `1000` 降为 `600`，全屏小卡由 `160` 降为 `96`，分屏左栏模糊底图由 `1000px` 改为 `96px` 缩略图，且仅在 `canSplitLandscape` 时挂载。 | 切歌大图解码与分屏左栏大面积模糊 |
| `src/hooks/useThemeController.ts`、`src/components/visualizer/backgrounds/latent/LatentBackground.tsx` | 主题与背景取色前将封面 URL 裁剪至 `128px`（原为未裁剪的 3000px 原图），两者共享同一缓存键。 | 切歌时主线程解码原图取色尖峰 |
| `src/components/visualizer/VisualizerBackdrop.tsx`、`src/components/visualizer/backgrounds/monet/entry.tsx`、`src/components/visualizer/backgrounds/nomand/entry.tsx`、`src/components/visualizer/monet/VisualizerMonet.tsx` | Android 端背景/肖像封面下调至 `600px`，不再拉取 3000px 原图（桌面原图路径保持不变）。 | 切歌背景/肖像大图解码与 PSS |
| `src/components/visualizer/monet/monetBackground.worker.ts`、`src/components/visualizer/monet/monetBackgroundPipeline.ts` | Android 端离屏 Worker 渲染尺寸由 `1920×1080` 下调至 `960×540`（4× 像素削减）并按比例缩放 `blurPx`，桌面保持 `1920×1080`。 | 切歌 Worker 离屏绘制 CPU 与纹理显存 |
| `src/services/playedTrackCache.ts`、`src/hooks/useMediaSessionBridge.ts` | Android 端播完落盘封面改拉 `600px`（避免写入 3000px 原图 Blob 绕过 CDN 尺寸参数），浏览器 MediaSession 封面改拉 `256px`。 | 切歌与复播时的隐藏原图请求 |

### 方向 2：列表/网格虚拟化与墙面同屏渲染裁剪（缓解详情+返回与海报页内滚动重排）

| 改动文件 | 具体内容 | 对应瓶颈 |
| --- | --- | --- |
| `src/utils/androidRuntime.ts`、`src/components/android/AndroidHomeSurface.tsx` | 用 `react-window` `List` 虚拟化书库网格（按列成行，固定行高 `computeAndroidCollectionRowHeight`），`React.memo` 卡片与稳定回调，配合 `.android-card-item` 布局隔离，避免开合详情分屏（6 列 ↔ 4 列）时整库重排。 | 详情+返回整页 DOM 重排 |
| `src/components/android/AndroidCollectionDetail.tsx` | 用 `react-window` `List` 虚拟化 Hero + 曲目列表 + 底部区，仅渲染可视区附近曲目行，`React.memo` 详情组件与行组件。 | 详情+返回大歌单挂载/卸载卡顿 |
| `src/components/android/AndroidPlayerOverlay.tsx` | 用 `react-window` `List` 虚拟化播放队列抽屉，打开时自动定位至当前曲目；外层使用 `React.memo`。 | 播放器长队列打开与切歌渲染 |
| `src/components/app/lattice/PosterWall.tsx` | Android 端 `OVERSCAN` 由 `500` 收紧至 `340`、`CULL_EDGE_MARGIN` 由 `110` 调整至 `96`，限制同时在屏及缓冲区海报数。 | 海报页内滚动同屏 DOM/大图数量 |
| `src/library/suites/bravais/BravaisStage.tsx`、`BravaisTile.tsx`、`useBravaisFrame.ts`、`useBravaisReflowDriver.ts` | Android 端 Bravais 墙 `OVERSCAN` 收紧至 `280`；磁贴外框由 `translate3d` 改为 2D `translate` 消除 60–100+ 独立合成层爆炸；平铺状态（`tilt.deg === 0`）使用 `formatFlatWorldTransform` 并去重写 DOM；纯平移让位磁贴跳过 `width`/`height` 写入。 | 海报页（Bravais 书库墙）滚动层数与重排 |

### 方向 3：切歌与播放进度去重排（过渡/刷新仅走 `transform`/`opacity`）

| 改动文件 | 具体内容 | 对应瓶颈 |
| --- | --- | --- |
| `src/components/android/AndroidPlayerOverlay.tsx`、`src/components/android/android.css` | `AndroidScrubber` 填充条与圆钮由修改 `width`/`left` 改为纯合成器 `transform: translateX(...)`（保持两端 8px 拇指映射像素一致），消除播放期 4Hz 与切歌时的进度条 Layout+Paint。 | 切歌与播放期频繁布局重排 |
| `src/components/visualizer/monet/VisualizerMonet.tsx` | 将 `artist`、`line`、`title`、`desc` 四个带 `key="*-${introKey}"` 的 `<motion.div>` 统一迁至 `MonetIntroReveal` 原地重放，切歌不再卸载/重建 4 棵 DOM 子树。 | 切歌整页/歌词舞台 DOM 拆建与重排 |
| `src/components/app/lattice/useLatticeReflowDriver.ts` | 让位启动与重渲恢复时按 `sizeChanging` 决定是否写 `width`/`height`，纯平移海报不再触发布局写入。 | 切歌自动聚焦海报让位重排 |
| `src/components/android/android.css` | 为 `.android-detail-pane`、`.android-list-row`、`.android-card-item`、`.android-split-panel` 增加 `contain: layout style`，为 `.android-split-backdrop` 增加 `contain: strict`。 | 详情+返回与分屏切换布局波及范围 |

### 方向 4：移除或降级 Android 端 `backdrop-filter` 与高开销 `blur` / `drop-shadow`

| 改动文件 | 具体内容 | 对应瓶颈 |
| --- | --- | --- |
| `src/components/android/android.css`、`src/components/visualizer/monet/VisualizerMonet.tsx` | 补齐 `html[data-android-app='true']` 下遗漏的实时毛玻璃与滤镜降级：`.lattice-tools-island`、`.lattice-tools > .relative > button`（墙面悬浮工具键）、`.lattice-sections-list`、`.status-toast`、`.lattice-chrome` / `.bravais-focus-actions`（移除每帧 `drop-shadow`）、Bravais 悬浮菜单/按钮/透明缝模糊、`[data-monet-glass]`、`[data-folia-keyboard-window='true']`；同时改用标准 `backdrop-filter: none` 规避 LightningCSS 合并 `-webkit-backdrop-filter` 时吞掉标准属性的问题。 | 海报页内滚动与切歌实时合成/滤镜开销 |
| `src/components/android/AndroidPlayerOverlay.tsx` | 分屏左栏底图模糊由 `blur-2xl saturate-150`（40px）降级为 `blur-md saturate-125`（12px，叠加 96px 缩略图双线性上采样，视觉仍柔和平滑）。 | 切歌与分屏舞台实时模糊开销 |

---

## 2. 动画视觉 / 时长 / 缓动语义保真

- **让位弹簧**：Lattice 与 Bravais 仍完全沿用 `WALL_REFLOW_SPRING = { stiffness: 300, damping: 34 }` 无过冲曲线（已通过 `wallReflowMotion.spec.ts` 验证）。
- **分屏舞台滑入/滑出**：左栏与右侧歌词舞台仍保留 `420ms cubic-bezier(0.22, 1, 0.36, 1)`，全屏 HUD 淡入保留 `320ms ease-out`。
- **Monet 切歌入场**：`artist`（1.2s / delay 0.15s）、`line`（1.5s / delay 0.5s）、`title`（1.3s / delay 0.3s）、`desc`（1.0s / delay 0.95s）保留原起止位姿与 `[0.25, 1, 0.5, 1]` 缓动。
- **自适应列数与布局语义**：Tab S8 Ultra 横屏 6 列 / 分屏 4 列、按钮触控区 `>=48dp`、海报墙空闲隐去时钟均未改动。

---

## 3. 验证结果

### 本地代码验证完成

1. **类型与静态规则检查**
   - `npm run typecheck`：通过（0 错误）。
   - `npm run dedicatus`：通过（`新问题 0 条，error 0`，基线不增）。
   - `node dev/dedicatus/cli.mjs --lint --base main`：通过（0 error，0 warning；同步在 `eslint-suppressions.json` 中收窄 `VisualizerMonet.tsx` 1 条已消除的 `@stylistic/indent` 抑制计数 `85 -> 76`）。
2. **Android Web 生产构建**
   - `npm run build:android:web`：通过（6346 modules，产物 `dist/` 构建成功）。
3. **定向单元测试（Vitest）**
   - 覆盖 `androidRuntime`、`coverUrl`、`colorExtractor`、`wall/*`、`lattice/*`、`bravaisReflowDriver`、`bravaisFrameAndMemory`、`fullScreenCoverBackgrounds`、`monetBackgroundPipeline`、`monetBackgroundLayer`、`playedTrackCache`、`playedTrackLoop`、`mediaSessionSync`，全部通过（共 43 个测试文件、403 个用例，含新增的 Android 封面阶梯与虚拟化行高单测）。
4. **组件与 Playwright Tab S8 Ultra 视口（`1480×924 @ DSF 2`）验证**
   - `test/component/wallReflowMotion.spec.ts` + `test/component/latticeArtwork.spec.ts`：4/4 通过（验证 Lattice/Bravais 让位弹簧与桌面封面梯度无回归）。
   - `test/ui/androidEvidence.probe.ts`（`tablet` 14 张 + `bravais` 8 张截图）：全部通过，并人工逐张核对首页书库、详情分屏、分屏/全屏播放器、进度条对齐、Lattice 海报墙、Bravais 倾斜/平铺墙与工具面板，无布局错位或视觉回归。
   - `test/ui/songSwitchPerf.probe.ts`：通过；Split Stage 12 次切歌累计 `layoutDurationTotalMs = 56.22ms`（约 `4.68ms/次`）、`layoutCountTotal = 125`；Lattice 12 次切歌累计 `layoutDurationTotalMs = 286.92ms`。
   - 大数据量（60 歌单 / 150 曲目）Tab S8 Ultra 契约实测：
     - 书库虚拟化：60 个歌单仅挂载 30 张卡片（分屏模式 20 张）；
     - 详情虚拟化：100 首曲目仅挂载 17 行，返回关闭后详情节点为 0；
     - 队列虚拟化：100 首曲目仅挂载 14 行；
     - 封面请求审计：全程 148 次网易云封面请求分布为 `96y96 (19)`、`128y128 (2)`、`256y256 (7)`、`360y360 (36)`、`384y384 (31)`、`512y512 (38)`、`600y600 (2)`、`768y768 (13)`，**0 次 1024+/原图请求**；
     - 样式实测：进度条走 `matrix(...)` 合成器 `transform`，墙面 `.lattice-back`、`.lattice-tools > .relative > button`、`[data-grid-locate]` 的计算 `backdrop-filter` 均为 `none`，`.lattice-chrome` 的 `filter` 为 `none`，全程 0 页面报错。

### 真机未验证

- 本批次未连接或操作实体 Android 平板（Galaxy Tab S8 Ultra / Android WebView），也未安装 APK 进行真机 `dumpsys gfxinfo` / Graphics PSS / renderer CPU 采样。
- 以上帧率、janky% 降幅与 Graphics PSS 降幅（相对 item 33 基线 61.2% / 32.26% / 264MB）仍需在真机打包验证确认。
- 按派发约束本 worker 未拉起独立子代理做最终代码审查，建议由派发方按 `development-workflow` 安排独立审查后再决定是否合并。

---

## 4. 已知限制

1. **桌面无独显宿主限制**：本地 Playwright 在无独显 Windows 宿主的 headless Chromium 下运行，Split Stage 的 WebGL 着色器背景受软件光栅化拖累，`frameStats` 不能直接等同于真机 Adreno GPU 帧率，本地主要以 DOM 节点数、Layout 耗时、封面请求尺寸分布和计算样式契约为准。
2. **自定义/非内置 CDN 域名封面**：对不匹配内置 CDN 缩略图规则（网易云/QQ/酷狗/酷我/Apple/Google/Navidrome/本地）的外部 URL，`getSizedCoverUrl` 会原样透传。
3. **分屏与全屏切换瞬间的右侧宽度过渡**：按现有视觉契约，平板横屏在「双栏舞台 ↔ 全屏歌词」切换的 0.42s 期间右侧歌词层仍保留 `left`/`width` 过渡（仅切换舞台时触发，切歌与常规播放期间不触发）。
