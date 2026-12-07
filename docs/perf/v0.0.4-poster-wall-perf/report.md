# Folia Android v0.0.4 — 无界海报墙（Lattice / Bravais）切歌、缩放与快滑性能优化报告

- **工作分支**：`RprPayador/perf-poster-wall-v2`（基于最新 `origin/main` `52bd02d25`，已包含合并后的 Issue #6 PR #8）
- **基线提交**：`52bd02d25`（`Merge pull request #8 from RprPayador/RprPayador/fix-lattice-zoom-flicker`）
- **目标合并分支**：`main`（与当前 `origin/main` 零冲突，完整保留 PR #8 的全部缩放防闪烁修复与单测）
- **核心约束**：**零视觉与动效阉割**。完整保留全部既有动效及其参数与轨迹：`WALL_REFLOW_SPRING = { stiffness: 300, damping: 34 }` 零过冲重排弹簧、首次进场对角波次（`stiffness: 360, damping: 24`，上抬 90px、0.88→1）、悬停/键盘聚焦单缝外扩（300ms ease-out）、反向对角退场波次、Bravais ↔ Lattice 翻牌交接以及 PixiJS WebGL 歌词渲染；同时继承 PR #8 虚拟化补挂卡片直接满透明度落位的防闪烁机制。

---

## 1. 测试方法与基准条件

- **视口与构建**：本机 Chromium + Playwright，固定 Galaxy Tab S8 Ultra 横屏逻辑视口 **`1480×924 @ deviceScaleFactor=2`**（物理像素 `2960×1848`），测试目标为 `npm run build:android:web` 产出的生产包（经 `vite preview` 提供服务）。
- **真实封面负载**：[`bench.mjs`](./bench.mjs) 使用 `zlib.deflateSync` 动态生成 512×512 真实 PNG 位图作为海报封面，避免使用失真偏轻的极简 SVG 掩盖光栅化、解码与显存瓶颈。
- **双渲染后端配对采样**（同一套 `bench.mjs` 在 `origin/main` `52bd02d25` 与本分支优化构建上背靠背连续实测）：
  - **硬件 GPU 模式（`gpu`）**：`ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x0000A7A0) Direct3D11 vs_5_0 ps_5_0, D3D11)` + `--enable-gpu-rasterization`，`dpr = 2`。
  - **软件光栅下限模式（`swiftshader`）**：`ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)`，`dpr = 2`（用于衡量纯 CPU 软件光栅化极端压力下的下限行为）。
- **三项高负载交互场景**：
  1. **`song_switch`（连续切歌 12 次）**：通过展开海报播放控制条连续切换 12 首歌曲，测量主线程长任务、帧间隔、切歌响应/歌词首帧延迟、DOM/WebGL 计数器与 3 次切歌完整 Chrome Trace（Paint / Layerize / RasterTask / GPU Tile MB / Poster Layers）。
  2. **`zoom_roundtrip`（往返缩放 20 次）**：10 次双指捏合放大/缩小 + 10 次 `Ctrl+wheel` 光标锚定放大/缩小，记录锚点最大漂移、重裁剪、DOM/堆内存与 2 次往返缩放完整 Chrome Trace。
  3. **`fast_swipe_fling`（高速快滑/惯性甩动 20 次）**：10 次触控高速甩动 + 10 次鼠标拖拽甩动，记录惯性滑行期间的重裁剪、掉帧率、DOM 抖动与 3 次快滑完整 Chrome Trace。
- **原始数据与证据路径**：
  - 仓库内配对原始 JSON：[`docs/perf/v0.0.4-poster-wall-perf/baseline.json`](./baseline.json)（`52bd02d25`）与 [`docs/perf/v0.0.4-poster-wall-perf/after.json`](./after.json)，基准脚本 [`docs/perf/v0.0.4-poster-wall-perf/bench.mjs`](./bench.mjs)。
  - 本机（gitignored）原始 Chrome Trace 与视觉验证截图：`android-artifacts/perf-bravais-v2/{baseline,after,visual}/`。

---

## 2. 配对前后实测数据对比（相对 `origin/main` `52bd02d25`）

### 2.1 硬件 GPU 模式（ANGLE Intel Iris Xe D3D11 + GPU Rasterization，`1480×924 @ DSF 2`）

#### A. 连续切歌（`song_switch`，12 次，3× Chrome Trace）

| 指标 | 基线（`52bd02d25`） | 优化后 | 变化 |
|---|---:|---:|---:|
| 成功切换 / 歌词就绪次数 | 11 / 11 *(注1)* | **12 / 12** | **修复首击被吞 Bug** |
| 主线程长任务（>50ms）次数 / 总计 / Max | 17 / 1,214 ms / 111 ms | **3 / 195 ms / 84 ms** *(注2)* | **-82.4% / -83.9% / -24.3%** |
| 帧间隔 P50 / P90 / P95 / P99 / Max | 16.7 / 49.9 / 50.0 / 116.6 / 233.3 ms | **16.7 / 16.8 / 33.3 / 50.0 / 116.7 ms** | P90 **-66.3%** · P95 **-33.4%** · P99 **-57.1%** · Max **-50.0%** |
| 60fps 掉帧率（>20ms） | 20.61% (128/621) | **6.78% (53/782)** | **-67.1%** (-13.83 pp) |
| 30fps 严重掉帧率（>33ms） | 14.17% (88/621) | **3.20% (25/782)** | **-77.4%** (-10.97 pp) |
| 超长卡顿帧数（>50ms） | 31 | **6** | **-80.6%** |
| 切歌响应 P50 / 歌词就绪 P50 | 330 ms / 789 ms | **149 ms / 673 ms** | **-54.8%** / **-14.7%** |
| CDP `ScriptDuration` / `TaskDuration` | 3,273.12 / 10,075.28 ms | **2,143.36 / 6,742.06 ms** | **-34.5%** / **-33.1%** |
| 结束态 DOM 节点数 / JS Heap | 4,041 / 67.44 MB | **1,560 / 37.66 MB** | **-61.4%** / **-44.2%** |
| Trace `Paint` 总计 / Max | 887.05 / 27.00 ms | **562.93 / 12.21 ms** | **-36.5%** / **-54.8%** |
| Trace `Layerize` 总计 / Max | 500.40 / 10.63 ms | **208.82 / 5.06 ms** | **-58.3%** / **-52.4%** |
| Trace `RasterTask` 总计 / Max | 214.56 / 4.86 ms | **185.20 / 1.32 ms** | **-13.7%** / **-72.8%** |
| Trace `FireAnimationFrame` 总计 | 587.58 ms | **431.08 ms** | **-26.6%** |
| 峰值 / 均值 GPU Tile 显存 | 70.42 / 48.35 MB | **39.64 / 21.19 MB** | **-43.7%** / **-56.2%** |
| 峰值独立海报合成层数（`maxPosterLayers`） | 59 | **28** | **-52.5%** |

> *注1*：基线仅成功切歌 11/12 次，系 `src/components/wall/useWallPointerPan.ts` 既有缺陷所致——前一次触控滑动结束后若未触发 `click`，`didDragRef.current` 保持 `true`，下一次点击播放条按钮时在命中 `INTERACTIVE_CONTROL_SELECTOR` 提前返回前未清零，导致首击被 `onClickCapture` 误吞。本次已修复，优化后达到 12/12 全成功（多完成 1 次完整切歌与歌词重建）。  
> *注2*：优化后剩余的 3 次长任务（总计 195ms，max 84ms）主要位于单次切歌提交时的 React 状态与歌词元数据水合（`noLyricLines` 路径），详见第 5 节剩余瓶颈分析。

#### B. 往返缩放（`zoom_roundtrip`，10 次双指捏合 + 10 次 `Ctrl+wheel`，2× Chrome Trace）

| 指标 | 基线（`52bd02d25`） | 优化后 | 变化 |
|---|---:|---:|---:|
| 主线程长任务（>50ms）次数 / 总计 / Max | 9 / 574 ms / 83 ms | **0 / 0 ms / 0 ms** | **-100%（清零）** |
| 帧间隔 P50 / P90 / P95 / P99 / Max | 33.3 / 66.7 / 83.4 / 149.9 / 250.0 ms | **16.7 / 16.7 / 16.8 / 50.1 / 133.3 ms** | P50 **-49.8%** · P90 **-75.0%** · P95 **-79.9%** · P99 **-66.6%** |
| 60fps 掉帧率（>20ms） | 53.89% (353/655) | **4.02% (40/995)** | **-92.5%** (-49.87 pp) |
| 30fps 严重掉帧率（>33ms） | 38.32% (251/655) | **2.91% (29/995)** | **-92.4%** (-35.41 pp) |
| 超长卡顿帧数（>50ms） | 116 | **10** | **-91.4%** |
| 缩放锚点最大漂移（`anchorDriftMaxPx`） | 0.79 px | **0.74 px** | **-6.3%**（保持亚像素锁定） |
| CDP `ScriptDuration` / `TaskDuration` | 2,269.03 / 11,197.29 ms | **1,557.60 / 4,983.45 ms** | **-31.4%** / **-55.5%** |
| CDP `LayoutDuration` / 结束态 DOM 节点 | 215.96 ms / 3,735 | **95.60 ms / 2,470** | **-55.7%** / **-33.9%** |
| 重裁剪帧 / DOM 新增 / 重裁剪伴随掉帧 | 20 / 502 / 12 | **5 / 142 / 1** | **-75.0%** / **-71.7%** / **-91.7%** |
| Trace `Paint` 总计 / Max | 1,487.69 / 37.52 ms | **173.27 / 5.83 ms** | **-88.4%** / **-84.5%** |
| Trace `Layerize` 总计 / Max | 375.99 / 15.41 ms | **76.33 / 3.40 ms** | **-79.7%** / **-77.9%** |
| Trace `RasterTask` 次数 / 总计 / Max | 2,109 / 717.58 / 8.89 ms | **435 / 298.37 / 5.94 ms** | **-79.4% / -58.4% / -33.2%** |
| Trace `FireAnimationFrame` / `FunctionCall` | 260.03 / 482.53 ms | **135.43 / 156.46 ms** | **-47.9%** / **-67.6%** |
| 峰值 / 均值 GPU Tile 显存 | 133.06 / 85.10 MB | **14.23 / 12.57 MB** | **-89.3% / -85.2%**（降低 9.4×） |
| 峰值独立海报合成层数（`maxPosterLayers`） | 64 | **0** | **-100%（清零）** |

#### C. 快速滑动与惯性甩动（`fast_swipe_fling`，10 次触控 + 10 次鼠标，3× Chrome Trace）

| 指标 | 基线（`52bd02d25`） | 优化后 | 变化 |
|---|---:|---:|---:|
| 主线程长任务（>50ms）次数 / 总计 / Max | 11 / 631 ms / 73 ms | **0 / 0 ms / 0 ms** | **-100%（清零）** |
| 帧间隔 P50 / P90 / P95 / P99 / Max | 16.7 / 33.4 / 50.0 / 83.3 / 166.7 ms | **16.7 / 16.7 / 16.8 / 33.3 / 66.7 ms** | P90 **-50.0%** · P95 **-66.4%** · P99 **-60.0%** · Max **-60.0%** |
| 60fps 掉帧率（>20ms） | 29.53% (158/535) | **1.73% (11/636)** | **-94.1%** (-27.80 pp) |
| 30fps 严重掉帧率（>33ms） | 14.21% (76/535) | **0.63% (4/636)** | **-95.6%** (-13.58 pp) |
| 超长卡顿帧数（>50ms） | 16 | **4** | **-75.0%** |
| CDP `ScriptDuration` / `TaskDuration` | 2,698.43 / 9,361.38 ms | **847.98 / 3,604.63 ms** | **-68.6%** / **-61.5%** |
| CDP `LayoutDuration` / `RecalcStyleDuration` | 430.60 / 816.35 ms | **99.48 / 538.03 ms** | **-76.9%** / **-34.1%** |
| 结束态 DOM 节点数 / JS Heap | 9,684 / 50.96 MB | **2,309 / 39.88 MB** | **-76.2%** / **-21.7%** |
| 重裁剪帧 / 重裁剪伴随掉帧 | 114 / 40 | **32 / 0** | **-71.9%** / **-100%** |
| Trace `Paint` 总计 / Max | 814.01 / 48.87 ms | **238.58 / 6.69 ms** | **-70.7%** / **-86.3%** |
| Trace `Layerize` 总计 / Max | 398.78 / 9.05 ms | **81.87 / 2.73 ms** | **-79.5%** / **-69.8%** |
| Trace `RasterTask` 次数 / 总计 | 1,743 / 209.00 ms | **410 / 90.32 ms** | **-76.5%** / **-56.8%** |
| Trace `FireAnimationFrame` / `FunctionCall` | 204.62 / 484.87 ms | **93.53 / 107.55 ms** | **-54.3%** / **-77.8%** |
| 峰值 / 均值 GPU Tile 显存 | 112.92 / 53.77 MB | **12.20 / 6.96 MB** | **-89.2% / -87.1%**（降低 9.3×） |
| 峰值独立海报合成层数（`maxPosterLayers`） | 58 | **0** | **-100%（清零）** |

---

### 2.2 软件光栅下限模式（SwiftShader CPU 光栅化，`1480×924 @ DSF 2`）

| 场景 | 关键指标 | 基线（`52bd02d25`） | 优化后 | 变化 |
|---|---|---:|---:|---:|
| **`song_switch`** | 成功切换 / 歌词就绪 | 11 / 9 | **12 / 10** | 修复吞击 Bug |
| | 主线程长任务次数 / 总计 / Max | 147 / 8,858 / 93 ms | **90 / 5,231 / 92 ms** | **-38.8%** / **-40.9%** / **-1.1%** |
| | 帧间隔 P95 / P99 / Max · >50ms 帧 | 83.4 / 116.7 / 133.3 ms · 128 | **66.8 / 83.4 / 100.0 ms** · **92** | **-19.9% / -28.5% / -25.0%** · >50ms **-28.1%** |
| | CDP Script / DOM / JS Heap | 2,679.8 ms · 3,586 · 62.2 MB | **2,195.4 ms · 1,776 · 40.5 MB** | **-18.1% / -50.5% / -34.9%** |
| | Trace Paint / Layerize / 峰值 GPU MB / 层数 | 870.4 / 553.7 ms · 56.52 MB · 59 | **419.1 / 214.6 ms · 35.38 MB · 18** | **-51.9% / -61.2% / -37.4% / -69.5%** |
| **`zoom_roundtrip`** | 结束态 DOM 节点 / JS Heap | 5,543 · 50.05 MB | **2,451 · 39.16 MB** | **-55.8%** / **-21.8%** |
| | Trace Paint / Layerize / FireAF / FuncCall | 1,676.7 / 437.6 / 272.7 / 460.6 ms | **308.8 / 135.5 / 167.3 / 251.5 ms** | **-81.6% / -69.0% / -38.7% / -45.4%** |
| | Trace 峰值 / 均值 GPU MB / 独立海报层数 | 90.73 / 54.68 MB · 64 | **31.20 / 15.97 MB · 9** | **-65.6% / -70.8% / -85.9%** |
| | Trace `RasterTask` 次数 / 总计 *(注3)* | 4,272 / 11,420.39 ms | **1,748** / 14,208.65 ms | 次数 **-59.1%** · CPU 耗时 +24.4% |
| **`fast_swipe_fling`** | CDP Script / Layout / DOM / Heap | 1,300.1 / 254.8 ms · 14,009 · 65.5 MB | **610.0 / 80.0 ms · 2,105 · 39.4 MB** | **-53.1% / -68.6% / -85.0% / -39.8%** |
| | 重裁剪帧 / 重裁剪伴随掉帧 | 107 / 56 | **43 / 41** | **-59.8%** / **-26.8%** |
| | Trace Paint / Layerize / 峰值 GPU MB / 层数 | 558.8 / 211.9 ms · 54.00 MB · 35 | **222.7 / 64.7 ms · 15.02 MB · 0** | **-60.1% / -69.5% / -72.2% / -100%** |
| | Trace `RasterTask` 次数 / 总计 *(注3)* | 3,144 / 4,541.96 ms | **1,408** / 7,323.13 ms | 次数 **-55.2%** · CPU 耗时 +61.2% |

> *注3（软件光栅下限 vs. 硬件 GPU 权衡说明）*：将 `.lattice-world` 从 `translate3d` 切换为二维 `translate(x, y) scale(s)` 后，Blink 不再把 58–64 张海报各自提升为独立合成层（消除了 54–133 MB 的图层爆炸与 70%–88% 的 Paint/Layerize 主线程开销），但每次相机平移或缩放需要重绘单一视口裁剪层（`2960×1848`）。在真实硬件 GPU（如本机 Intel Iris Xe 或目标平板 Qualcomm Adreno 730）上，单层硬件光栅化耗时极低（`RasterTask` 总耗时反而 **-56.8% ~ -58.4%**），从而实现 **GPU 模式下缩放与快滑长任务彻底清零、掉帧率仅 `1.73%–4.02%`、显存降至 `12–14 MB`**；而在纯 CPU 软件光栅器 SwiftShader 下，逐帧用 CPU 软件重绘 `2960×1848` 像素会使 CPU `RasterTask` 总耗时增加（缩放 `+24.4%`、快滑 `+61.2%`），拉高 SwiftShader 下的帧耗时与长任务数，尽管 SwiftShader 下的 Paint/Layerize、DOM 节点数与显存同样大幅下降。

### 2.3 既有 Android 画布运动探针复测（`FOLIA_PROBE_PORT=4198`）

在最新生产 Android Web 包上复跑既有两套 UI 探针全部通过：
- [`test/ui/latticePinchZoom.probe.ts`](../../../test/ui/latticePinchZoom.probe.ts)：**PASS**（双指捏合锚点漂移与交接断言全部满足）。
- [`test/ui/latticeWallMotion.probe.ts`](../../../test/ui/latticeWallMotion.probe.ts)（6 场景 × 12 样本 = 72 样本）：**PASS**；72 样本总长任务 `3 次（160 ms，max 56 ms）`，`locate_recenter` 长任务清零（`0 次`，前两帧最大卡顿 P50 `17.2 ms`），总 CDP `ScriptDuration = 1,978.43 ms`（较 v0.0.2 报告进一步 **-56.2%**）、`RecalcStyleDuration = 1,587.15 ms`（**-52.0%**）、`LayoutDuration = 478.45 ms`（**-27.4%**）、重裁剪帧 `105`（**-21.6%**）。

---

## 3. 根因剖析与优化措施

### 3.1 缩放 / 快滑 / 切歌共因：Blink `Trivial3DTransform` 引发的海报合成层爆炸

- **根因**：`.lattice-world` 长期使用 `translate3d(...) scale(...)`（`formatWorldTransform`），叠加每张 `.lattice-poster` 的 `contain: layout style paint`、静态透明 32px 模糊 `box-shadow` 溢出盒（+96px 视觉重叠区域）、以及展开卡上永远 `opacity: 0` 的 `.lattice-poster-tint` / `.lattice-poster-lights-out` 覆层，在缩放和滑动期间触发 Blink 合成器重叠提升，将 **58–64 张**海报各自拆为独立 GPU 图层，峰值显存飙升至 **70–133 MB**，`Paint` + `Layerize` 单帧耗时高达 **37.5–48.9 ms + 15.4 ms**。
- **改动**：
  - [`src/components/wall/wallView.ts`](../../../src/components/wall/wallView.ts)、[`src/components/app/lattice/PosterWall.tsx`](../../../src/components/app/lattice/PosterWall.tsx)：新增二维设备像素对齐的 `formatFlatWorldTransform` 供平面 `PosterWall` 使用，消除 3D 空根导致的批量重叠图层提升；保留 `formatWorldTransform` 供倾斜 `BravaisWall` 原样使用。
  - [`src/components/wall/wall.css`](../../../src/components/wall/wall.css)：将 `.lattice-poster` 的 `contain` 由 `layout style paint` 收敛为 `layout style`（`overflow: hidden` 已完成裁剪，避免每张海报创建独立 `PaintLayer` 与层叠上下文）；静置态透明 `box-shadow` 半径归零为 `0 0 0 0 transparent`（保留 4 层阴影结构与过渡契约）；保留 PR #8 的 `z-index` 规则并对 `.lattice-poster.is-expanded.is-current` 下永久不可见的 `.lattice-poster-tint` / `.lattice-poster-lights-out` 设置 `display: none`。

### 3.2 切歌与重排主因：每张海报独立的 Framer Motion 运行时与冗余 DOM

- **根因**：墙面每挂载 60–150 张海报，即创建等量 Framer `<motion.article>`（每张约 9 个 `MotionValue`、独立的 `PresenceContext` 订阅和 JS `rAF` 调度循环），加之播放条 `<motion.div>` 与每张静置海报上永久挂载但不可见的 `<LatticeQuickActions>`（每张 19 个 DOM 节点，含 2 个按钮与 SVG），导致切歌重排和快滑挂卸载时 JS 与样式重算开销巨大。同时 `sameTile` 直接比较 `section` 字符串，每次切歌都会让所有未播放海报因 `'upcoming' ↔ 'played'` 变化而全量重渲染。
- **改动**：
  - [`src/components/app/lattice/useLatticeReflowDriver.ts`](../../../src/components/app/lattice/useLatticeReflowDriver.ts)（新增）与 [`src/components/app/lattice/LatticePoster.tsx`](../../../src/components/app/lattice/LatticePoster.tsx)、[`PosterWall.tsx`](../../../src/components/app/lattice/PosterWall.tsx)：以单个合批命令式 `rAF` 弹簧驱动器取代逐卡 Framer 重排，对 `WALL_REFLOW_SPRING = { stiffness: 300, damping: 34 }` 求解解析阻尼简谐运动闭式方程（零过冲、打断时保持 $C^1$ 速度连续，对仅位移不改尺寸的海报跳过 `width`/`height` 写入）；入场波次（预采样 `stiffness: 360, damping: 24` 曲线）、单卡悬停/聚焦外扩与 Bravais 翻牌交接全部交由 WAAPI 执行，虚拟化补挂卡片（`landing === null`）按 PR #8 约定直接满透明度落位；反向退场波次由 `PosterWall` 顶层单个 `usePresence()` 统一编排。
  - [`LatticePoster.tsx`](../../../src/components/app/lattice/LatticePoster.tsx) 与 [`src/components/app/lattice/Lattice.css`](../../../src/components/app/lattice/Lattice.css)：仅在 `expanded || chrome.hovered || isFocused` 时按需挂载 `<LatticeQuickActions>`（静置海报 DOM 节点由 19 降至 7）；用 CSS `@keyframes lattice-controls-reveal`（`240ms ease 140ms backwards`，遵守 `data-reduce-motion~='lattice'`）替换播放条 `<motion.div>`；`sameTile` 改为比较 `(a.section === 'now') === (b.section === 'now')`，消除切歌对非当前海报的无效重渲染。

### 3.3 指针与高频交互主因：PixiJS v8 全局 `pointermove` 强制回流、重裁剪抖动与吞击 Bug

- **根因**：
  1. PixiJS v8 `EventSystem` 默认在 `document` 捕获阶段监听全局 `pointermove` 并同步调用 `getBoundingClientRect()`（实测单次强制布局 ~9.3ms），同时每帧空转 60fps `EventsTicker._tick`，即便歌词画布不接受任何指针交互。
  2. 标题测量 hook `useSettledTitle` 每次海报挂载均先走初态渲染再进 `useLayoutEffect` 二次 `setFit`，快滑/缩放期间制造 ~1,300 次无意义双渲染。
  3. 拖动与捏合期间指针持续滑过移动中的海报，触发冗余命中测试与 `:hover` 样式抖动；高速惯性甩动下每越过缓冲边即频繁触发整墙 React 重裁剪。
  4. `useWallPointerPan.ts` 在触控滑动结束后，若下一次 `pointerdown` 落在按钮控件上（命中 `INTERACTIVE_CONTROL_SELECTOR`）提前 `return`，遗漏了将 `didDragRef.current` 重置为 `false`，导致按钮首次点击被 `onClickCapture` 误吞。
- **改动**：
  - [`src/components/app/lattice/lyrics/createLatticeLyricRuntime.ts`](../../../src/components/app/lattice/lyrics/createLatticeLyricRuntime.ts)：创建 Pixi 应用时关闭 `EventSystem`（`eventMode: 'none'`、`eventFeatures` 全关，并调用 `setTargetElement(null)` 解绑全局监听）。
  - [`src/hooks/useSettledTitle.ts`](../../../src/hooks/useSettledTitle.ts)、[`src/components/wall/WallTitle.tsx`](../../../src/components/wall/WallTitle.tsx)：新增纯内存缓存直读 `readCachedMetrics`，命中缓存的标题首帧即稳定落定，消除挂载双渲染。
  - [`src/components/wall/useWallPointerPan.ts`](../../../src/components/wall/useWallPointerPan.ts)、[`wall.css`](../../../src/components/wall/wall.css)、[`PosterWall.tsx`](../../../src/components/app/lattice/PosterWall.tsx)：新增 `onInteractionChange` 通过 DOM ref 切换 `.lattice-field.is-interacting`（交互中设置 `.lattice-world { pointer-events: none; }`）；在 `applyCamera` 中仅针对高速甩动方向增加裁剪前瞻（快滑重裁剪帧 `-71.9%`，缩放时完整保留 PR #8 的 `reserveZoomOut` 前瞻预留）；在 `INTERACTIVE_CONTROL_SELECTOR` 早退前重置 `didDragRef.current = false` 修复吞击 Bug。

### 3.4 Bravais 资料库墙共享优化

- [`src/library/suites/bravais/useBravaisReflowDriver.ts`](../../../src/library/suites/bravais/useBravaisReflowDriver.ts)：新增带 `isConnected` 校验的 `tileNodeCacheRef` / `plateNodeCacheRef` 节点映射缓存，消除 60fps 重排期间每帧 12–24 次 `field.querySelector(...)` DOM 树遍历。
- [`src/library/suites/bravais/BravaisTile.tsx`](../../../src/library/suites/bravais/BravaisTile.tsx)：在 `@media (hover: none)` 纯触屏设备上，未展开且未键盘聚焦的磁贴跳过挂载永久不可见的 `<BravaisTileQuickActions>`，降低资料库墙静置 DOM 规模。

---

## 4. 动效不变性、视觉与回归验证

| 验证项 | 命令 / 证据路径 | 结果 |
|---|---|---|
| TypeScript 类型检查 | `npm run typecheck` | **PASS**（0 错误） |
| 架构与边界校验 | `npm run dedicatus` | **PASS**（新问题 0 条） |
| ESLint（含抑制项清理） | `npm run lint`（仅精确移除 `LatticePoster.tsx` 已消除的抑制项） | **PASS**（新问题 0 条） |
| Android Web 生产构建 | `npm run build:android:web` | **PASS** |
| 单元测试（wall / lattice / bravais + PR #8 + 新 ODE 弹簧单测） | `npx vitest run test/unit/wall test/unit/lattice test/unit/library/bravais`（含 [`test/unit/lattice/latticeReflowDriver.test.ts`](../../../test/unit/lattice/latticeReflowDriver.test.ts) 6 条与 `wallPinchZoom.test.ts` 6 条） | **PASS**（73 文件，649 通过，8 跳过，0 失败） |
| Playwright 组件测试（动效与重排契约） | `bravaisWall.spec.ts`、`lattice.spec.ts`、`latticeExit.spec.ts`、`latticePerformance.spec.ts`、`latticeTitle.spec.ts`、`wallReflowMotion.spec.ts`、`wallWheelSmoothing.spec.ts` | **PASS**（59/59 全部通过） |
| Android 运动/捏合探针 | `test/ui/latticePinchZoom.probe.ts`、`test/ui/latticeWallMotion.probe.ts`（`FOLIA_PROBE_PORT=4198`） | **PASS**（2/2 通过） |
| 翻牌交接与退场核对 | `test/ui/wallHandoff.spec.ts`（预热 dev chunk 后核对） | 翻牌交接核心链路（`closing` 期间 `posters > 0`、`flipping`、降低动态交叉淡入、透光 visualizer 衔接、队列浮岛与返回 `#home`）全部通过；5 条既有失败均为 `origin/main` 与 Android fork 固有差异（如 `LatticeFocusButton` 固定 `has-above` 定位按钮导致 `.lattice-tools` 高 52px、`Playlists` 已改为 `role="tab"` 等），与本分支无关 |
| 缩放闪烁截帧检测（GPU `1480×924 @ DSF 2`） | `android-artifacts/perf-bravais-v2/visual/`（捏合放大→缩小 42 帧 CDP 录屏） | **`darkSpikes: 0`**，`maxDarkFrac = 0.051`，`maxAdjLumaJump = 3.8`（零闪黑/闪白） |
| 切歌轨迹与 5 张视觉关键帧人工核对 | `after.json` `animationTrajectorySample` + `android-artifacts/perf-bravais-v2/visual/01-resting.png` ~ `05-after-song-switch.png` | 轨迹记录到 14 个连续平滑中间宽度（`614.1px → 404.5px → 611.7px`）；缩放与切歌中间态视觉截图均清晰完整无异常 |

---

## 5. 未验证项与剩余瓶颈

### 5.1 明确未验证项（不得宣称真机已验证）
- **未在三星 Galaxy Tab S8 Ultra 真机 Android WebView（Qualcomm Adreno 730）上执行实机测帧或录屏验证**（按本地测试规范，未连接平板 SSH/ADB，也未启动 Android 模拟器）。
- 本报告所有数据均基于本机 Windows Headless Chromium（Intel Iris Xe D3D11 GPU 与 SwiftShader 双后端，`1480×924 @ DSF 2`）测得，真机 WebView 下的合成器分层、纹理上传与触控采样表现仍需后续真机实测确认。

### 5.2 剩余已知瓶颈
1. **切歌瞬时元数据/歌词水合毛刺（~84 ms）**：硬件 GPU 模式下 12 次切歌剩余 3 次主线程长任务（总计 195ms，max 84ms），对应单次切歌提交时 React 状态更新与 `noLyricLines` 歌词管线初始化，属于上层播放状态与歌词解析链路而非墙面重排本身。
2. **展开/收起双卡尺寸过渡布局开销**：切歌时仅 2 张卡片（旧展开卡收起、新当前卡展开）需在 ~450ms 内同步过渡 `width`/`height`；其余位移海报已完全跳过尺寸写入。
3. **切歌首帧歌词字形光栅化**：12 次切歌期间 Pixi 歌词首次渲染仍产生约 54 次 Canvas2D 纹理上传（约 3.49M 像素），可在后续歌词纹理缓存专项继续优化。
