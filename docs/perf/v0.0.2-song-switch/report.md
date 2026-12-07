# Folia Android v0.0.2 — 切歌与歌词渲染运行时性能优化报告

- **分支**：`dev/backend`
- **基线提交**：`e025b0638f256cbc99bfeffeca5f4c26b41c5602`（PR #1 合并后的 `origin/main`）
- **责任边界**：切歌状态流转、歌词 WebGL/DOM 渲染运行时、背景着色器与 Monet 过渡运行时、预取与缓存异步管线。严格未触碰 `PosterWall.tsx`、`src/components/wall/**` 或任何画布拖拽/缩放手势文件（归属 `dev/frontend`）。
- **质量红线**：未关闭、降级或删减任何歌词动效、逐字发光、模糊滤镜、着色器过渡或视觉样式；全部优化均来自真实消除冗余渲染、重复 GPU 资源重建、同步阻塞与无效 I/O。
- **原始测量数据**：
  - 基线：`docs/perf/v0.0.2-song-switch/baseline.json`
  - 优化后：`docs/perf/v0.0.2-song-switch/after.json`
  - 复现探针：`test/ui/songSwitchPerf.probe.ts`

---

## 1. 测量方法与复现条件

- **构建产物**：Android Web 生产构建（`npm run build:android:web`，`FOLIA_BUNDLED_SOURCES=netease VITE_ANDROID_APP=true`），由 `test/ui/playwright.android-probe.config.ts` 通过 `vite preview` 在 `127.0.0.1:4192` 提供服务。
- **视口与像素比**：`1480×924`、`deviceScaleFactor = 2`（对齐 Galaxy Tab S8 Ultra 横屏逻辑分辨率与 DPR）。
- **测试负载**：24 首带完整逐字 YRC 歌词（16 行/首）、双语译文、动态封面 SVG（每首独立渐变调色板）、30 秒真实可播放 WAV 音频流（网易云 API 与静态资源本地 mock，无公网抖动）。
- **采样设计**：每个场景采集 **12 次切歌**，其中前 **10 次连续切歌**（单次观察窗 `1500 ms`），后 **2 次停顿后延迟切歌**（每次切换前静置 `2300 ms`，观察稳态与缓存命中表现）：
  1. **Android 横屏分屏舞台（Split Stage）**：左侧封面与控制区 + 右侧 Monet 歌词/频谱舞台 + `LatentBackground`（双 Paper WebGL 着色器 `MeshGradient` + `Dithering`）。
  2. **Lattice 海报墙（Lattice）**：PixiJS WebGL 逐字歌词运行时（`createLatticeLyricRuntime`）+ `LatticeLyrics` + 海报自动聚焦切换。
- **采集指标**：`PerformanceObserver('longtask')` 长任务数量/总耗时/最大值、rAF 帧间隔分布（p50/p90/p95/p99/max/`>50ms` 计数）、CDP `Performance.getMetrics`（脚本/任务/布局/样式重算耗时与次数）、切歌标题生效延迟（`songChangedLatencyMs`）、目标歌词就绪延迟（`lyricReadyLatencyMs`）及 WebGL/Canvas2D 资源钩子计数（`canvas2dCreations`、`createTexture`、`deleteTexture`、`texImage2D` 次数与像素总量、`drawCalls`）。

---

## 2. 优化前后数据对比

### 2.1 Android 分屏舞台（Split Stage，12 次切歌）

| 指标 | Baseline（全 12 次） | After（全 12 次） | 变化 | Baseline（连续 10 次） | After（连续 10 次） | 变化（连续 10 次） |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 切歌成功数 | 12 / 12 | 12 / 12 | — | 10 / 10 | 10 / 10 | — |
| **长任务数量（Long Tasks）** | 177 | 170 | **-4.0%** | 145 | 142 | -2.1% |
| **长任务总耗时（ms）** | 19,981 | 17,490 | **-12.5%** | 16,712 | 14,558 | **-12.9%** |
| **最大单次长任务（ms）** | **252** | **148** | **-41.3%** | **252** | **140** | **-44.4%** |
| 帧间隔 p50（ms） | 100.1 | 116.7 | +16.6%¹ | 116.6 | 116.7 | +0.1% |
| **帧间隔 p90（ms）** | 200.0 | 166.7 | **-16.7%** | 200.0 | 166.7 | **-16.7%** |
| **帧间隔 p95（ms）** | 216.6 | 183.3 | **-15.4%** | 216.7 | 183.4 | **-15.4%** |
| **帧间隔 max（ms）** | 266.6 | 250.0 | **-6.2%** | 266.6 | 233.3 | **-12.5%** |
| 帧间隔 >50ms 帧数 | 161 | 144 | **-10.6%** | 133 | 119 | **-10.5%** |
| **切歌标题生效延迟 p50（ms）** | **1,063** | **531** | **-50.0%** | 722 | 528 | **-26.9%** |
| **切歌标题生效延迟 max（ms）** | 1,857 | 1,391 | **-25.1%** | 1,857 | 1,391 | **-25.1%** |
| **1.5s 窗内歌词就绪率** | **1 / 12 (8.3%)** | **11 / 12 (91.7%)** | **+83.4 pp** | **1 / 10 (10%)** | **9 / 10 (90%)** | **+80.0 pp** |
| **歌词就绪延迟 p50（ms）** | 1,442 | 866 | **-39.9%** | 1,442 | 843 | **-41.5%** |
| **CDP Layout 次数** | **235** | **118** | **-49.8%** | 186 | 98 | **-47.3%** |
| **CDP RecalcStyle 次数** | 341 | 280 | **-17.9%** | 281 | 229 | **-18.5%** |
| CDP ScriptDuration 总计（ms） | 1,502.51 | 2,278.02 | +51.6%¹ | 1,247.08 | 1,856.21 | +48.8%¹ |
| **Canvas2D 创建次数** | **30** | **0** | **-100.0%** | 24 | 0 | **-100.0%** |
| **WebGL DrawCalls 总计** | **448** | **322** | **-28.1%** | 378 | 266 | **-29.6%** |

> ¹ **指标解读说明（Split Stage）**：Baseline 中 **11/12 次切歌在 1.5 秒观察窗内根本未能完成歌词加载与渲染**（仅有第 9 次在 `1442 ms` 就绪），因此 Baseline 的观察窗内几乎没有执行 Monet 逐字歌词排版与动画脚本；优化后 **11/12 次在窗内完成歌词解析、首帧渲染与持续驱动**（延迟 2 次从 `0/2` 提升至 `2/2`），在此工作量大幅增加的前提下，最大单次长任务仍下降 **41.3%**（12 次切歌全部消除 `160–252 ms` 的双 WebGL 同步提交尖峰，单次峰值全部压在 `106–148 ms` 的 SwiftShader 软光栅本底内），Layout 次数腰斩 **-49.8%**，Canvas2D 重建归零（**-100%**），WebGL DrawCalls 减少 **28.1%**。

### 2.2 Lattice 海报墙（Lattice，12 次切歌）

| 指标 | Baseline（全 12 次） | After（全 12 次） | 变化（全 12 次） | Baseline（连续 10 次） | After（连续 10 次） | 变化（连续 10 次） | Baseline（延迟 2 次） | After（延迟 2 次） | 变化（延迟 2 次） |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 切歌成功数 | 12 / 12 | 12 / 12 | — | 10 / 10 | 10 / 10 | — | 2 / 2 | 2 / 2 | — |
| **长任务数量** | 177 | 155 | **-12.4%** | 139 | 133 | -4.3% | **38** | **22** | **-42.1%** |
| **长任务总耗时（ms）** | 11,827 | 10,258 | **-13.3%** | 9,425 | 8,946 | -5.1% | **2,402** | **1,312** | **-45.4%** |
| **最大单次长任务（ms）** | 134 | 137 | +2.2% | 134 | 137 | +2.2% | **106** | **82** | **-22.6%** |
| **CDP ScriptDuration（ms）** | 4,088.12 | 3,880.09 | **-5.1%** | 3,486.64 | 3,444.56 | -1.2% | **601.48** | **435.53** | **-27.6%** |
| **CDP Layout 次数** | 425 | 355 | **-16.5%** | 392 | 323 | **-17.6%** | 33 | 32 | -3.0% |
| 帧间隔 p50（ms） | 50.0 | 50.0 | 0.0% | 50.0 | 50.0 | 0.0% | **66.6** | **50.0** | **-24.9%** |
| 帧间隔 p90（ms） | 83.4 | 83.4 | 0.0% | 83.4 | 83.4 | 0.0% | **83.3** | **66.7** | **-19.9%** |
| 帧间隔 >50ms 帧数 | 175 | 155 | **-11.4%** | 143 | 132 | **-7.7%** | **32** | **23** | **-28.1%** |
| **切歌标题生效延迟 p50（ms）** | 823 | 707 | **-14.1%** | 851 | 712 | **-16.3%** | 129 | 178 | +38.0% |
| **切歌标题生效延迟 p95/max（ms）** | **1,719** | **818** | **-52.4%** | **1,719** | **818** | **-52.4%** | 129 | 206 | +59.7% |
| **1.5s 窗内歌词就绪率** | **7 / 12 (58.3%)** | **12 / 12 (100%)** | **+41.7 pp** | **5 / 10 (50%)** | **10 / 10 (100%)** | **+50.0 pp** | 2 / 2 | 2 / 2 | — |
| **歌词就绪延迟 p50（ms）** | 811² | 1,265² | +56.0%² | **1,410** | **1,270** | **-9.9%** | 255 | 317 | +24.3% |
| **歌词就绪延迟 p95/max（ms）** | **1,498** | **1,331** | **-11.1%** | **1,498** | **1,331** | **-11.1%** | 260 | 339 | +30.4% |
| **Canvas2D 创建次数** | **173** | **111** | **-35.8%** | 141 | 108 | **-23.4%** | **32** | **3** | **-90.6%** |
| **WebGL createTexture / texImage2D** | **176** | **115** | **-34.7%** | 144 | 112 | **-22.2%** | **32** | **3** | **-90.6%** |
| **WebGL 上传像素总量（px）** | **18,888,492** | **7,886,440** | **-58.2%** | 15,444,804 | 7,688,952 | **-50.2%** | **3,443,688** | **197,488** | **-94.3%** |
| **WebGL deleteTexture 次数** | **157** | **0** | **-100.0%** | 118 | 0 | **-100.0%** | **39** | **0** | **-100.0%** |

> ² **指标解读说明（Lattice）**：Baseline 全 12 次中，连续切歌有 **5 次超时（>1500ms 记为 `null`）** 被排除出 `p50` 统计，导致 Baseline 全 12 次 `p50 = 811 ms` 被 2 次较快的延迟切歌（`255/260 ms`）拉低；对比同口径的 **连续 10 次**，歌词就绪率从 **5/10 提升至 10/10（100%）** 的同时，`p50` 从 `1410 ms` 降至 `1270 ms`（**-9.9%**），`p95/max` 从 `1498 ms` 降至 `1331 ms`（**-11.1%**），切歌标题延迟 `max` 从 `1719 ms` 降至 `818 ms`（**-52.4%**）。在 **延迟 2 次**（Baseline 与 After 均 2/2 就绪，热字形纹理池命中，真正同负载对比）中，纹理上传像素暴降 **-94.3%**，长任务数减少 **-42.1%**，总耗时下降 **-45.4%**，脚本耗时下降 **-27.6%**。

### 2.3 Chrome Trace 帧级剖析佐证

对比前 3 次切歌的 Chrome Trace（`devtools.timeline` + `v8.execute` + `gpu`）：
- **Split Stage**：`Commit` 总耗时从 `7,115 ms` 降至 `4,924 ms`（Pass 1–3，**-30.8%**），并据此定位出最后 6 个 `148–181 ms` 的双 `GLES2::ReadPixels` `Commit` 尖峰均来自 `LatentBackground` 传入内联对象 `style={{ width: '100%', height: '100%' }}` 击穿 `@paper-design/shaders-react` 的 `React.memo(colorPropsAreEqual)`；Pass 4 静态提升 `FILL_SHADER_STYLE` 后，`after.json` 中 Split Stage `longTaskMaxMs` 进一步从 `227 ms` 骤降至 **`148 ms`**（较 Baseline `-41.3%`），双 `ReadPixels` 提交彻底消失。
- **Lattice**：`Commit` 总耗时从 `4,106 ms` 降至 `3,220 ms`（**-21.6%**），`useLatticeLyricCanvas` 单次同步调用峰值从 `42.0 ms` 降至 `34.2 ms`；同时发现剩余的 `~355` 次 Layout 与 `~716` 次 RecalcStyle 主要来自 `PosterWall` 焦点卡宽高弹簧过渡（归属 `dev/frontend`，本文未改）。

---

## 3. 根因分析

1. **Lattice WebGL 歌词字形纹理反复重建与过量像素上传**
   - `latticeLyricRaster.ts` 每次 `renderText` 都 `document.createElement('canvas')` 并 `Texture.from(canvas)`，离开视口或切歌销毁行时 `destroyPiece` 立即 `texture.destroy(true)`，导致 12 次切歌触发 `173` 次 Canvas2D 创建、`176` 次纹理上传和 `157` 次纹理销毁。
   - 字形画布四周无条件加了 `pad = fontPx * 0.5`（每边多出半个字号，实际发光扩展由 Pixi `BlurFilter` 承担），使单张字形纹理面积膨胀 2–3 倍（总上传达 `18.89M px`）。
   - 行切换时 `createLatticeLyricRuntime.ts` 无差别清除离开行与未变化上下文行的 `cacheAsTexture`，导致淡出中的模糊上下文行每帧重跑 4 次 `BlurFilter` pass；且 `useLatticeLyricCanvas.ts` 在挂载时先 `update` 后 `resize`，触发双重 `clear()`。
   - `LatticeLyricsProvider.tsx` 将高频变化的 `currentLineIndex` 与静态歌词对象放在同一 Context 中，每次换行触发 `LatticeLyrics` 与 `useLatticeLyricCanvas` 重渲染；`RadioCard.tsx` 的 `key={tile.id}` 在电台切歌时强制卸载重建 `<LatticeLyrics>`；`LatticePlaybackProvider.tsx` 直接透传内联 `controls={{...}}` 对象，导致无关的 `App` 渲染击穿整个 Lattice Context。

2. **Split Stage 双 WebGL 着色器每切一首歌触发 60fps React 重渲染与双重同步重绘**
   - `LatentBackground.tsx` 与 `SoraBackground.tsx` 使用 `useBlendedColors`（基于 React `useState` 的 60fps `requestAnimationFrame` 插值），每次切歌后 500–700ms 过渡期内每帧触发 React 重渲染，进而反复调用 `@paper-design/shaders` 的 `ShaderMount.setUniforms()`，在着色器自身 rAF 之外额外同步执行全屏 WebGL `render()`。
   - `LatentBackground.tsx` 给 `<MeshGradient>` 和 `<Dithering>` 传入内联 `style={{ width: '100%', height: '100%' }}`，每次父组件因 `theme` 或 `coverColors` 重渲染时，`Object.is(prevProps.style, nextProps.style)` 返回 `false`，击穿 `React.memo(..., colorPropsAreEqual)`，使两个着色器在切歌瞬间与封面取色完成时各多跑一次全屏同步 WebGL 渲染（产生 `160–252 ms` 长任务）。
   - `updatePaperShaderUniforms` 走 `setUniformValues` 快路径时未同步更新 `mount.providedUniforms`，后续 `resize` 或重应用会将命令式插值后的颜色回弹为挂载初值。

3. **Monet 舞台切歌整树卸载重建与 2D Canvas / 4Hz HUD 抖动**
   - `VisualizerMonet.tsx` 将 `key={decor/rail/audio-${introKey}}` 挂在 `MonetFloatingDecor`、`MonetLyricsRail` 和 `AudioOverlay` 上，导致每次切歌整棵子树卸载再挂载，反复销毁/重建 `AudioOverlay` 的 2D Canvas、rAF 循环和 DOM 节点。
   - `AudioOverlay.tsx` 将 `theme` 放进 rAF `useEffect` 依赖数组，切歌调色板变化时拆毁重启 rAF 并强行调用 `getBoundingClientRect()` 触发同步重排，且每帧分配多个临时数组。
   - `AndroidPlayerOverlay.tsx` 直接订阅 `currentTime` 4Hz 节流状态，导致播放中整个控制 HUD 每秒整树重渲染 4 次。
   - `colorExtractor.ts` 每次 `loadImagePixels` 都新建一个 GPU 支持的 50×50 `<canvas>` 并做 `getImageData()` GPU→CPU 回读；切歌时 `useThemeController` 与 `LatentBackground` 并发对同一 `coverUrl` 取色却没有去重或缓存，导致每次分屏切歌多出 2–3 次 Canvas2D 创建与回读停顿。

4. **播放桥接循环反复拆建与状态无意义广播**
   - `usePlaybackVisualizerBridge.ts` 将 `lyrics`、`incomingLyrics`、`duration`、`playerState` 等切歌期间连续变更的状态直接作为主 rAF `useEffect` 依赖，导致单次切歌拆毁/重建 4–5 次 rAF 循环与 store 订阅，并每帧分配新的 `Uint8Array` 频谱缓冲区。
   - `usePlaybackStore.ts` 多个 setter 缺少 `Object.is` 相等守卫；`replacePlaybackSongInQueue` / `getPlayableOnlineQueue` 频繁无意义克隆队列数组触发下游订阅重算。

5. **预取饥饿与冗余 IndexedDB / OPFS 串行 I/O**
   - `usePlaybackQueueController.ts` 在 `await loadOnlineSongLyrics(...)` 返回之后才调用 `prefetchNearbySongs(...)`。虽然 `loadOnlineSongLyrics` 会在 `autoMatchBestLyric` 之前回调 `onDone()` 释放播放，但其 Promise 本身仍等待跨源 `autoMatchBestLyric` 完成，导致连续切歌时下一首的预取几乎从未启动。
   - `prefetchService.ts` 此前串行预取音频 URL 与歌词、使用 `5000 ms` 宽松的 `requestIdleCallback` 超时，且仅在 `autoMatchBestLyric` 全部结束后才写入 `prefetchCache`——切歌中止预取时会把已经拿到手的 `audioUrl` 和原平台歌词一并丢弃。
   - `onlinePlayback.ts` 的 `loadOnlineSongAudioSource` 即使内存已有合法的 `prefetched.audioUrl`，仍先串行执行 3 次 IndexedDB 读取（`isCopyOfAnotherLevel` + 主键 + 旧键）；`loadOnlineSongLyrics` 重复调用 `loadOnlineLyricsState` 并读取不会被采纳的 `readCachedPlaybackLyrics`；`binaryAssetStore.ts` 在无本地封面缓存时每次切歌重复遍历 OPFS 目录并计算 SHA-256。

---

## 4. 逐文件改动清单与理由

### 提交 1：Lattice 歌词 WebGL 纹理池化与 React 重渲染治理

| 文件 | 改动与理由 |
| --- | --- |
| `src/components/app/lattice/lyrics/latticeLyricRaster.ts` | 新增按运行时隔离的有界 LRU 字形纹理池（上限 256 条 / 12M px）与引用计数（`release`/`invalidateTextures`/`destroy`）；字体重载统一复用单一模块级 `document.fonts` 监听器；收紧字形 canvas 内边距（`Math.max(fontPx * 0.12, overhang + 2, 4)`）以消除无效像素上传，发光留白继续由 Pixi `BlurFilter` 完整承担。 |
| `src/components/app/lattice/lyrics/latticeLyricScene.ts` | 预计算 `pieceTokens` 与 `pieceHasInk`；在 `resolvePalette` 缓存 `accentColorArray`；`glow <= 0` 走快速路径跳过 RGB/强度计算；`destroyPiece` 改为调用 `raster.release?.(view.texture)` 归还纹理池，保留 `near`/`far` Sprite 索引契约不变。 |
| `src/components/app/lattice/lyrics/createLatticeLyricRuntime.ts` | 按 `(typographyKey, width, height)` 缓存字体排版结果（`syncTypography`）；换行时不再清空未变动上下文行或恒定模糊离开行的 `cacheAsTexture`；`track.alpha <= 0.02` 跳过 `BlurFilter`；上下文行在稳定后（`elapsed >= 0.32` 且位移/缩放收敛）即允许缓存为单纹理；无变化 `update` 不唤醒渲染循环；接入字体重载失效与销毁清理。 |
| `src/components/app/lattice/lyrics/useLatticeLyricCanvas.ts` | 挂载时用 `getBoundingClientRect()` 同步初始化 `intersecting` 状态（后续仍交由 `IntersectionObserver` 接管），消除首帧 1–2 帧可见性延迟；调整挂载顺序为先 `resize` 后 `update`，消除重复 `clear()`。 |
| `src/components/app/lattice/lyrics/LatticeLyricsProvider.tsx` | 将 `currentLineIndex` 拆入独立的 `LineIndexContext`（`useLatticeLyricLineIndex`），防止逐行推进触发整个 `LatticeLyrics` 子树重渲染。 |
| `src/components/app/lattice/lyrics/LatticeLyrics.tsx` | 抽离 `React.memo` 的 `<LatticeLyricAnnouncer>` 叶子节点单独消费 `useLatticeLyricLineIndex`，主组件与 `useLatticeLyricCanvas` 彻底与换行状态解耦。 |
| `src/components/app/lattice/radio/RadioCard.tsx` | 移除 `<LatticeLyrics>` 上的 `key={tile.id}`，电台切歌时复用已挂载组件与池化 WebGL 运行时。 |
| `src/components/app/lattice/LatticePlaybackProvider.tsx` | 拆解 `actions` 字段并以 ref 稳定 `fmDislike`/`toggleSongLike` 回调，避免 `App.tsx` 内联对象字面量引发 Context 全量重渲染。 |
| `test/unit/lattice/latticeLyricRaster.test.ts` | 补充字形纹理 LRU 复用、活跃引用下字体重载失效及 `destroy()` 单元测试。 |

### 提交 2：Split Stage 着色器命令式调色过渡与 Monet 运行时复用

| 文件 | 改动与理由 |
| --- | --- |
| `src/utils/paperShaderUniforms.ts` | 在 `setUniformValues` 路径同步回写 `mount.providedUniforms`，防止 resize/重建时命令式插值颜色回弹。 |
| `src/components/visualizer/backgrounds/useBlendedColors.ts` | 新增纯计算 `createColorBlender` 与 `useImperativeBlendedColors`，支持零 React 重渲染的颜色插值过渡，同时保持旧 `useBlendedColors` 向后兼容。 |
| `src/components/visualizer/backgrounds/latent/LatentBackground.tsx` | 用 `createColorBlender` 接入既有音频 rAF 循环命令式驱动 `MeshGradient`/`Dithering` uniforms 与背景 DOM 色值；提升常量 `FILL_SHADER_STYLE` 保持 `React.memo(colorPropsAreEqual)` 命中，彻底消除切歌双全屏同步 WebGL 重绘。 |
| `src/components/visualizer/backgrounds/sora/SoraBackground.tsx` | 改用 `useImperativeBlendedColors` 直接更新粒子颜色 ref 并触发单帧 `invalidate()`，消除主题色过渡期间 60fps React 重渲染。 |
| `src/components/visualizer/monet/VisualizerMonet.tsx` | 用 `<MonetIntroReveal>`（`useLayoutEffect` + Framer Motion `useAnimate`）替代 `key={decor/rail/audio-${introKey}}` 整树卸载重建，完整保留相同入场动效的同时保持 `MonetLyricsRail`、`AudioOverlay` 与 `MonetFloatingDecor` 持续挂载。 |
| `src/components/visualizer/monet/MonetLyricsRail.tsx` | 切歌复用组件实例时在 `lines` 变更时重置 `manualScrollAnchorIndex`，确保新歌滚动锚点状态干净。 |
| `src/components/visualizer/monet/AudioOverlay.tsx` | 通过 `themeRef` 读取主题色并按 `${width}x${height}|${primaryColor}` 缓存渐变，避免切歌时重启 rAF 与强排；复用模块级 `EMPTY_SPECTRUM` 与预分配 `Float32Array` 缓冲区；以 `React.memo` 包裹。 |
| `src/components/android/AndroidPlayerOverlay.tsx` | 将 4Hz 进度条抽离为 `React.memo` 的 `<AndroidScrubber>`，防止播放期间整块 Android 控制栏每秒重渲染 4 次。 |
| `src/utils/colorExtractor.ts` | 复用单个 `{ willReadFrequently: true }` 的 50×50 软件 2D 画布（遇跨域污染自动重置重建、绘制前 `clearRect`），对并发 `loadImagePixels` 按 URL 去重，并为 `extractColors`/`extractRepresentativeColors` 增加 64 条 LRU 缓存（返回拷贝，不缓存失败空数组）。 |
| `test/unit/visualizer/colorBlender.test.ts` | 新增单元测试覆盖 `createColorBlender` 定时/外部进度插值与 `updatePaperShaderUniforms` `providedUniforms` 同步。 |

### 提交 3：切歌异步管线、缓存 I/O 与状态广播瘦身

| 文件 | 改动与理由 |
| --- | --- |
| `src/stores/usePlaybackStore.ts` | 为标量/引用 setter 与 `isLoadingToPlay` 状态迁移增加 `Object.is` 守卫，抑制等价写入引发的冗余 Zustand 通知。 |
| `src/utils/appPlaybackGuards.ts` | `replacePlaybackSongInQueue` / `replacePlaybackSongWhereQueued` 在槽位对象引用未变时保持原数组引用不变。 |
| `src/components/app/playback/bridges/usePlaybackVisualizerBridge.ts` | 复用持久化 `Uint8Array` 频谱缓冲与模块级 `EMPTY_SPECTRUM`；将高频变动字段收入 `loopStateRef`，避免单次切歌 4–5 次拆毁/重建主 rAF 循环与 store 订阅。 |
| `src/services/binaryAssetStore.ts` | 缓存 OPFS 封面目录句柄状态（`'unknown' | 'missing' | FileSystemDirectoryHandle`，写入/清理时失效），消除封面未命中时的重复目录遍历与 SHA-256 计算。 |
| `src/services/prefetchService.ts` | 订阅 `onAudioCached` 将落盘曲目即时升级为 `'CACHED_IN_DB'`；并行预取音频 URL 与歌词，并在每项拿到结果后立即 `mergeAndCommitPrefetchEntry` 写入缓存（不再等到可选的 `autoMatchBestLyric` 结束才落缓存）；将下一首 `requestIdleCallback` 超时收紧至 `350 ms`（后续曲目 `1200 ms`）且在 `signal` 中止时立即取消待触发句柄。 |
| `src/services/onlinePlayback.ts` | `applyOnlineAudioSourceMetadata` 字段无变化时原样返回 `song`；`loadOnlineSongAudioSource` 优先命中内存合法非 `'CACHED_IN_DB'` 预取 URL（跳过 3 次串行 IndexedDB 读取）；`loadOnlineSongLyrics` 接受调用方已加载的 `initialOnlineLyricsState` 并跳过不会被采纳的 `readCachedPlaybackLyrics` 读取。 |
| `src/components/app/playback/start/usePlaybackQueueController.ts` | 移除 `getPlayableOnlineQueue` 无效数组拷贝；`hasCachedAudioBlob === false` 时透传 `bypassMediaCache: true`；将已读 `onlineLyricsState` 透传给 `loadOnlineSongLyrics`；在 `onDone` 回调中即刻触发 `schedulePrefetch()`（保留主题恢复后兜底调用），解除 `autoMatchBestLyric` 对下一首预取的阻塞；为 `onPureMusicChange`/`onStateChange` 增加无变化短路。 |
| `test/unit/prefetchService.test.ts` | 补充 `notifyAudioCached` 将预取 URL 升级为 `'CACHED_IN_DB'` 的契约单测。 |

### 提交 4：基准探针、原始前后数据与性能报告

| 文件 | 改动与理由 |
| --- | --- |
| `test/ui/songSwitchPerf.probe.ts` | 新增覆盖 Split Stage + Lattice 双场景（各 12 次切歌，1480×924 @ DSF 2）的自动化性能探针，支持原始 JSON 导出与可选 Chrome Trace 采集。 |
| `docs/perf/v0.0.2-song-switch/baseline.json` | 未修改基线（`e025b0638`）同条件原始测量快照。 |
| `docs/perf/v0.0.2-song-switch/after.json` | 全部优化落地后的同条件原始复测快照。 |
| `docs/perf/v0.0.2-song-switch/report.md` | 本报告。 |

---

## 5. 验证结果

| 验证项 | 命令 | 结果 |
| --- | --- | --- |
| TypeScript 类型检查 | `npm run typecheck` | **通过**（0 errors） |
| Dedicatus 架构边界与规则 | `npm run dedicatus` | **通过**（新问题 0 条 / error 0，基线内 37 条，模式 enforce） |
| 单元单测批次 1（Lattice / Visualizer & Monet / Prefetch / ColorExtractor / Cache） | `npx vitest run test/unit/lattice/ test/unit/visualizer/{colorBlender,lyricGlow,soraBackground,backgroundSongChange,monet*}.test.ts test/unit/{prefetch*,externalPrefetchTiming}.test.ts test/unit/utils/colorExtractor.test.ts test/unit/services/{binaryAssetStore,coverCache}.test.ts test/unit/cache/persistPlaybackCache.test.ts test/unit/onlineMusic/resourceCacheMigration.test.ts` | **通过**（35/35 文件，337/337 用例） |
| 单元单测批次 2（OnlinePlayback & CurrentSong 路由/架构） | `npx vitest run test/unit/onlinePlayback.test.ts test/unit/playback/currentSong*.test.ts test/unit/playback/onlinePlaybackStop.test.ts` | **通过**（8/8 文件，328/328 用例） |
| 单元单测批次 3（缓存写回 + Store/Omni 契约） | `npx vitest run test/unit/playback/playedTrackCache.test.ts test/unit/stores/storeContract.test.ts test/unit/onlineMusic/omniArchitecture.test.ts` | **通过**（3/3 文件，46/46 用例） |
| 扩展回归（全量 `playback/` 与 `stores/` 目录） | `npx vitest run ...`（Pass 4 验证全量 95 文件 + 单独复跑 2 个 `@builtin-sources` 文件） | **通过**（95/95 文件，1,254/1,254 用例；注见下） |
| Android Web 生产构建 | `npm run build:android:web` | **通过**（29.59s，无报错） |
| 新建 v0.0.2 双场景切歌探针 | `FOLIA_PROBE_PORT=4192 npx playwright test -c test/ui/playwright.android-probe.config.ts test/ui/songSwitchPerf.probe.ts` | **通过**（Split Stage 12/12，Lattice 12/12） |
| 既有 Lattice 切歌回归探针 | `FOLIA_PROBE_PORT=4192 npx playwright test -c test/ui/playwright.android-probe.config.ts test/ui/latticeSwitch.probe.ts` | **通过**（12/12，`webglCreationsDuringSwitches = 0`，`lyricRuntimeCreationsDuringSwitches = 0`） |

> **诚实说明（非全量声明与上游基线现象）**：
> 1. 本轮仅针对切歌、歌词、可视化、预取、缓存与存储相关子系统执行上述定向 Vitest 与 Playwright 探针，**不宣称仓库其余无关全量测试全部运行**。
> 2. 仓库既有的 `@builtin-sources` 单测（`test/unit/onlinePlayback.test.ts`、`test/unit/playback/playedTrackCache.test.ts`）在 Windows 上与其他数十个单测文件高并发执行时，`test/unit/helpers/builtinSources.ts:227` 的 `beforeAll(() => registerBuiltinSources())` 容易触及 Vitest 默认 `10000 ms` hook 超时；在低并发小批次中复跑全部 100% 通过（`42/42` 与 `37/37`），属既有测试基线并发行为，非本次改动引入。

---

## 6. 剩余风险与后续协同

1. **SwiftShader 软光栅地板与真机实测缺失**：本机无头 Chromium 使用 SwiftShader 软件渲染 WebGL，单帧全屏 `GLES2::ReadPixels` 固定消耗 `~80–115 ms`（Split Stage）与 `~35–50 ms`（Lattice），这是优化后 `frame.p50` 与 `longTaskMaxMs (~137–148 ms)` 仍高于 16.7ms 的主要底噪。本任务严格禁止真机/平板操作，待合并后需在 **Galaxy Tab S8 Ultra（Adreno GPU / Android WebView）** 上用真实 `dumpsys gfxinfo framestats` 验收 60/120Hz 真实帧率。
2. **与 `dev/frontend` 的协同边界**：Lattice 连续切歌中仍残留 `~355` 次 Layout / `~716` 次 RecalcStyle，Chrome Trace 显示其主体来自 `PosterWall` 焦点海报的宽高布局动画与画布平移过渡；该部分属于 `dev/frontend` 负责范围，需待前端分支改为纯 `transform` 合成后再联合评估端到端掉帧。
3. **非邻近随机点歌冷路径**：预取窗口为当前曲目 `[前 1, 后 2]`；用户在海报墙随机跳转至窗口外且本地无缓存的冷门歌曲时，仍需等待平台音频地址与歌词网络往返，开启 `autoMatchBestLyric` 时后台跨源匹配也会在首帧歌词展示后继续产生异步请求。
4. **常驻内存池上界**：`latticeLyricRaster` 字形池上限为 `256` 条 / `12,000,000` 像素（极端打满约 `48 MB` RGBA 纹理显存，按 LRU 淘汰并在字体切换或运行时销毁时释放），`colorExtractor` 调色板 LRU 上限为 `64` 条，在极低内存设备上需关注 WebView 纹理预算（必要时可通过后续配置收紧 `TEXTURE_CACHE_MAX_PIXELS`）。
