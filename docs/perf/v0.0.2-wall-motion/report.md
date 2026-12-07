# Folia Android v0.0.2 — Lattice 画布移动与缩放性能优化报告

- **工作分支**：`dev/frontend`
- **基线提交**：`e025b0638f256cbc99bfeffeca5f4c26b41c5602`（PR #1 合并后 `origin/main`）
- **优化提交**：`2afebcaa1`（运动物理、速度滤波与平滑缩放）+ `f8ba5482d`（空闲时钟共享、`PosterWall` 裁剪调度与 CSS 隔离）
- **改动范围**：仅限 `src/components/wall/**`、`src/components/app/lattice/PosterWall.tsx`、相关 wall/Lattice 样式与对应单测/探针；**未触碰** `src/components/app/lattice/lyrics/**`、`src/components/app/lattice/LatticePoster.tsx`、网易云/歌词运行时与 `main`/PR/Release。
- **优化原则**：零功能删减、零画质降低、零静态化；保持全部海报、歌词层与连续动效完整，专注改善画布运动的帧率稳定性、帧率无关性、输入跟手度与打断连续性。

---

## 1. 测量方法与测试条件

- **环境与视口**：本机 Headless Chromium + Playwright，固定视口 `1480×924`、`deviceScaleFactor=2`（对应 Galaxy Tab S8 Ultra 横屏逻辑分辨率），测试目标为 `npm run build:android:web` 产出的生产包（`vite preview` 端口 `4196`，避免与其他工作树冲突）。
- **测试探针**：[`test/ui/latticeWallMotion.probe.ts`](../../../test/ui/latticeWallMotion.probe.ts)，覆盖 6 个画布核心运动场景，**每场景 12 个样本，共 72 个样本**：
  1. `drag_pan`（6 次 120Hz 触控长拖拽 + 6 次鼠标长拖拽，单次行程 ~910px）
  2. `inertia_fling`（6 次干净快甩 + 6 次模拟电容屏抬指前 2ms 侧向/反向微抖快甩）
  3. `pinch_zoom`（6 次双指放大 + 6 次双指缩小，伴随中点平移与单指交接续拖）
  4. `wheel_pan`（6 次鼠标分格滚轮平滑平移 + 6 次触控板小步长直接跟手平移）
  5. `wheel_zoom`（6 次 `Ctrl+wheel` 放大 + 6 次 `Ctrl+wheel` 缩小，光标锚定）
  6. `locate_recenter`（6 次完整跨块定位回中复位 + 6 次飞行途中二次打断转向定位）
- **配对同条件采集**：使用同一版探针（虚拟音频时长设为 180s 以避免测试中途 30s 切歌干扰）在连续 3 分钟窗口内背靠背分别实测基线包（`e025b0638`）与优化最终包（`f8ba5482d`），原始 JSON 落盘为：
  - 基线：[`docs/perf/v0.0.2-wall-motion/baseline.json`](./baseline.json)（`label: baseline-e025b0638`）
  - 优化后：[`docs/perf/v0.0.2-wall-motion/after.json`](./after.json)（`label: after-f8ba5482d`）
- **补充诊断**：在开发态 `dev-probe.html?probe=lattice`（React StrictMode 2×）采集 `PosterWall` / `LatticePoster` 渲染计数；并通过独立 A/B 脚本验证了瞬态 `will-change: transform` 与方向前瞻裁剪的副作用。

---

## 2. 同条件前后数据对比

### 2.1 全场景总览（6 场景 × 12 样本 = 72 样本）

| 指标 | 基线（`e025b0638`） | 优化后（`f8ba5482d`） | 变化 |
|---|---:|---:|---:|
| 主线程长任务（>50ms）次数 / 总耗时 / 最大值 | 33 / 2,208 ms / 129 ms | **4 / 303 ms / 122 ms** | **-87.9% / -86.3% / -5.4%** |
| 非定位场景（前 5 场景共 60 样本）长任务次数 | 19 (1,227 ms) | **0 (0 ms)** | **-100%（清零）** |
| 有效渲染帧总数 | 2,154 | **2,464** | **+14.4%** |
| 帧间隔 P50 均值 / P95 均值 / P95 峰值 | 26.18 / 58.58 / 133.3 ms | **18.55 / 36.39 / 100.0 ms** | **-29.1% / -37.9% / -25.0%** |
| 帧间隔全局均值 | 30.47 ms | **22.17 ms** | **-27.2%** |
| 掉帧率（>20ms，60fps 基准） | 47.63% (1,026) | **26.18% (645)** | **-21.45 pp (-45.0%)** |
| 严重掉帧率（>33.33ms，30fps 基准） | 27.67% (596) | **10.63% (262)** | **-17.04 pp (-61.6%)** |
| 超长卡顿帧数（>50ms） | 144 | **23** | **-84.0%** |
| 发生在重裁剪帧上的掉帧次数 | 92 | **46** | **-50.0%** |
| 指针事件 → 下一帧延迟 P50 / P95 / Max | 19.58 / 36.17 / 97.9 ms | **15.73 / 25.92 / 62.6 ms** | **-19.7% / -28.3% / -36.1%** |
| 相机更新 → 下一帧延迟 P50 / P95 / Max | 19.86 / 41.60 / 155.0 ms | 21.51 / **36.86 / 68.6 ms** | P95 **-11.4%** / Max **-55.7%** *(见下注)* |
| 触发重裁剪（re-cull）帧数 | 219 | **134** | **-38.8%** |
| 运动期海报 DOM 新增 / 卸载总数 | 1,969 / 2,079 | **1,365 / 1,203** | **-30.7% / -42.1%** |
| 运动窗口内 `setTimeout` 调用总次数 | 4,974 | **429** | **-91.4%** |
| CDP `ScriptDuration` 总计（每样本均值） | 6,620.78 ms (91.96 ms) | **4,513.98 ms (62.69 ms)** | **-31.8%** |
| CDP `RecalcStyleDuration` 总计 | 4,662.39 ms | **3,303.58 ms** | **-29.1%** |
| CDP `LayoutDuration` 总计 | 1,047.58 ms | **659.16 ms** | **-37.1%** |
| CDP `TaskDuration` 总计 | 39,264.75 ms | **31,060.56 ms** | **-20.9%** |

> **关于「相机更新 → 下一帧延迟」P50 的口径说明**：探针在每轮采样开始时注册自己的 rAF 观测回调。基线 `locate_recenter` 复用 Framer Motion 在页面挂载时已启动的全局循环，其回调排在探针 rAF 之前，因此探针在同帧 0.05ms 后读到本次写入；优化后 `useWallCameraPan` 在点击时按需发起 rAF，回调排在探针之后，探针于下一个 vsync 才统计（实际输入驱动场景 `drag_pan` / `pinch_zoom` / `wheel_pan` 的相机延迟 P50/P95 全面下降，全局 Max 亦由 `155.0 ms` 降至 `68.6 ms`）。

### 2.2 分场景关键指标与手感对比（每场景 12 样本）

| 场景 | 指标 | 基线（`e025b0638`） | 优化后（`f8ba5482d`） | 变化与解读 |
|---|---|---:|---:|---|
| **`drag_pan`** | 长任务 / >50ms 帧 | 1 (67ms) / 15 | **0 (0ms) / 6** | 长任务清零，>50ms 帧 -60.0% |
| | 帧间隔 P50 / P95 / Max | 26.38 / 52.79 / 83.4 ms | **18.09 / 38.95 / 66.7 ms** | P50 -31.4%，P95 -26.2% |
| | 60fps 掉帧 / 30fps 严重掉帧 | 52.78% / 25.76% | **36.69% / 14.87%** | -16.09 pp / -10.89 pp |
| | 指针→帧 / 相机→帧 P50/P95 | 27.06/47.38 · 26.60/46.95 ms | **23.96/41.20 · 23.62/40.73 ms** | 响应延迟全面缩短 |
| | 首帧破死区跳变（`firstMovedJumpPx`） | 17.68 px | **10.61 px** | **-40.0%**，消除 7px 死区阶跃 |
| | 定时器 churn（`timerCalls`） | 1,938 | **51** | **-97.4%** |
| **`inertia_fling`** | 长任务 / >50ms 帧 | 2 (187ms) / 13 | **0 (0ms) / 1** | 长任务清零，>50ms 帧 -92.3% |
| | 帧间隔 P50 / P95 / Max | 25.02 / 50.02 / 133.2 ms | **16.70 / 33.38 / 66.6 ms** | 回到 60fps 基准（P50 16.7ms） |
| | 60fps 掉帧 / 30fps 严重掉帧 | 50.68% / 26.03% | **20.22% / 6.92%** | -30.46 pp / -19.11 pp |
| | 抬指抖动方向误差均值 / 最大值 | 59.21° / 118.52° | **0.99° / 4.24°** | **-98.3% / -96.4%**，消除反向甩偏 |
| | 惯性单调性违背次数（P95 / Max） | 23 / 23 | **0 / 0** | 全部 12 样本严格单调无回弹 |
| | 松手速度保留率 P50 | 0.51 | **0.82** | 抖动不再吞噬有效甩手速度 |
| **`pinch_zoom`** | 长任务 / >50ms 帧 | 9 (539ms) / 41 | **0 (0ms) / 3** | 长任务清零，>50ms 帧 -92.7% |
| | 帧间隔 P50 / P95 / Max | 33.36 / 65.30 / 83.4 ms | **16.71 / 36.17 / 50.1 ms** | P50 减半回到 60fps，P95 -44.6% |
| | 60fps 掉帧 / 30fps 严重掉帧 | 70.50% / 50.31% | **32.43% / 12.91%** | -38.07 pp / -37.40 pp |
| | 重裁剪帧 / DOM 新增 | 29 / 336 | **6 / 81** | **-79.3% / -75.9%** |
| | CDP Script / Recalc / Layout | 1,030.6 / 603.6 / 115.3 ms | **285.3 / 167.4 / 21.4 ms** | **-72.3% / -72.3% / -81.4%** |
| | 锚点漂移 P50 / Max · 单指交接跳变 | 0.43 / 16.61 px · 0 px | **0.39 / 0.69 px · 0 px** | 12/12 样本亚像素锁定，0 交接跳变 *(注1)* |
| **`wheel_pan`** | 长任务 / >50ms 帧 | 3 (191ms) / 10 | **0 (0ms) / 0** | 长任务与 >50ms 帧双清零 |
| | 帧间隔 P50 / P95 / Max | 18.09 / 44.49 / 66.7 ms | **16.70 / 25.04 / 50.0 ms** | P95 -43.7% |
| | 60fps 掉帧 / 30fps 严重掉帧 | 37.18% / 18.31% | **7.99% / 3.39%** | -29.19 pp / -14.92 pp |
| | 最终落点误差 P95 / 均值 | 1.50 / 0.29 px | **0.50 / 0.21 px** | 精准落位 |
| **`wheel_zoom`** | 长任务 / >50ms 帧 | 4 (243ms) / 11 | **0 (0ms) / 2** | 长任务清零，>50ms 帧 -81.8% |
| | 帧间隔 P50 / P95 / Max | 16.70 / 45.83 / 133.3 ms | **16.70 / 33.38 / 50.1 ms** | P95 -27.2%，Max -62.4% |
| | 60fps 掉帧 / 30fps 严重掉帧 | 17.04% / 8.63% | 17.29% / **6.87%** | 3.5× 连续动画帧下严重掉帧反降 |
| | 连续尺度变化帧数（`distinctScaleFrames` P50） | 6（离散单帧跳） | **21（对数平滑过渡）** | **+250%** 视觉平滑度 |
| | 重裁剪帧 / DOM 新增 | 69 / 634 | **14 / 248** | **-79.7% / -60.9%** |
| | CDP Script / Recalc / Layout | 1,231.6 / 938.7 / 165.3 ms | **503.6 / 340.5 / 37.0 ms** | **-59.1% / -63.7% / -77.6%** |
| | 光标锚点漂移 P50 / P95 | 0.43 / 1.54 px | **0.38 / 1.54 px** | 亚像素级稳定（受 0.5px DPR 对齐约束） |
| **`locate_recenter`** | 长任务次数 / 总耗时 | 14 / 981 ms | **4 / 303 ms** | **-71.4% / -69.1%** |
| | 有效渲染帧 / >50ms 帧 | 191 / 54 | **301 / 11** | 帧数 **+57.6%**，>50ms 帧 **-79.6%** |
| | 帧间隔 P50 / P95 | 37.54 / 93.06 ms | **26.39 / 51.41 ms** | **-29.7% / -44.8%** |
| | 60fps 掉帧 / 30fps 严重掉帧 | 83.25% / 59.69% | **53.82% / 24.58%** | -29.43 pp / **-35.11 pp (-58.8%)** |
| | 前两帧最大卡顿（`firstTwoFramesMaxMs` P50/Max） | 52.5 / 89.3 ms | **26.1 / 47.1 ms** | **-50.3% / -47.3%** |
| | 单帧最大跳变（`maxFrameJerkPx` P50 / Max） | 630.0 / 1,371.8 px | **217.3 / 495.0 px** | **-65.5% / -63.9%**，消除首帧瞬移与打断折角 |
| | 落点中心误差 P50 / Max · 尺度误差 | 0.19 / 0.40 px · 0 | **0.18 / 0.31 px · 0** | 全部 12 样本精准回中与尺度复位 |

> *注1*：基线 `pinch_zoom` 奇次样本（`#3/#5/#7/#9/#11`）出现 `10.8–16.6 px` 锚点漂移，并非基线锚点公式算错，而是因基线捏合期间频繁重裁剪把帧率压至 ~30fps（`33.3ms`），使 3 帧单指续拖总耗时超过 `140ms` 捏合冷却期而误触发惯性滑行，干扰下一次捏合起始快照；优化后 `pinch_zoom` 稳定在 `16.7ms`，彻底消除了该级联抖动。

### 2.3 开发态 React 渲染次数对比（`dev-probe.html?probe=lattice`，StrictMode 2×）

| 交互场景 | 基线 `PosterWall` / `LatticePoster` 渲染次数 | 优化后 `PosterWall` / `LatticePoster` 渲染次数 | 变化 |
|---|---:|---:|---|
| `short_drag_200px_40moves` | 0 / 0 | **0 / 0** | 保持零 React 渲染 |
| `pinch_zoom_in_20frames` | 2 / 0 | **0 / 0** | **-100%** |
| `pinch_zoom_out_20frames` | 8 / 80 | **2 / 0** | `PosterWall` **-75%**，`LatticePoster` **-100%** |
| `ctrl_wheel_zoom_in_6ticks` | 12 / 0 | **2 / 0** | **-83.3%** |
| `ctrl_wheel_zoom_out_6ticks` | 14 / 202 | **6 / 62** | `PosterWall` **-57.1%**，`LatticePoster` **-69.3%** |
| `locate_recenter` | 10 / 34 | **8 / 34** | `PosterWall` **-20%**（剩余 34 次来自 `LatticePoster` 展开/收起状态切换） |

---

## 3. 根因剖析（对应 6 项重点检查）

1. **指针 `move` 引发的定时器与状态抖动**：
   - `useWallChromeIdle.ts` 原实现为每个挂载控件（返回按钮、工具按钮、展开卡播放条等）独立挂载 4 个 `window` 事件监听，每次 `pointermove` 均执行 `setIsIdle(false)` + `clearTimeout` + `setTimeout`。120Hz 触控拖动与捏合期间累计制造 **`4,974` 次**定时器创建/销毁（仅 `drag_pan` + `pinch_zoom` 就占 `3,570` 次）。
   - `Ctrl+wheel` 缩放每次滚轮事件直接传 `applyCamera(..., true)`（强制立即 `setBounds` 重裁剪），6 格缩放触发 12–14 次 `PosterWall` 渲染与 200+ 次 `LatticePoster` 重渲染。
   - 双指捏合抬起一指交接给单指时同样强制 `applyCamera(..., true)`，在交互最敏感的瞬间触发整墙重裁剪。
   - `setActivePoster` 未对同一 `instanceId + tile` 做引用等值守卫，重复定位当前曲目会生成新对象引用并牵连布局与子组件。

2. **每帧相机更新调度与重裁剪边界**：
   - 拖动平移本身已绕过 React 写 `.lattice-world.style.transform`，但 `applyCamera` 每次事件同步调用 `publishCurrentPosterVisibility` 与 `cameraWatchRef`（高频触控每帧执行 2–3 次），且未对重复的 `transform` 字符串去重。
   - `PosterWall` 的 `reserveBounds` 检查目标是否被覆盖时仅比对裸 `current` 而忽略了 `OVERSCAN - CULL_EDGE_MARGIN` 安全余量，导致小幅定位频繁误判为未覆盖；同时 `CULL_EDGE_MARGIN` 固定为 `160`（偏保守），`OVERSCAN = 500` 中仅用到 `340` 就触发重裁剪。

3. **样式回溯、布局隔离与被实测否决的错误“优化”**：
   - `Lattice.css` 原先使用通用后代否定选择器 `.lattice-queue-root *:not(.lattice-back):not(...)` 强制方角，导致每当海报挂入/裁剪或属性变化时，Blink 对数百个内部 DOM 节点逐层做全祖先链否定匹配（基线总计 `RecalcStyleDuration = 4,662 ms`）。
   - `.lattice-field` 缺少 `contain: strict`，`.lattice-poster` 与 `.lattice-heading` 仅设 `contain: layout style` 而缺少 `paint` 隔离，滚动/缩放时绘制与布局失效波及范围更大。
   - `Ctrl+wheel` 每次滚轮同步调用 `container.getBoundingClientRect()`，放大期间与 DOM 裁剪交错极易诱发强制同步布局。
   - **实测否决的方案（保留反证以免后续踩坑）**：
     - *瞬态 `will-change: transform` 挂在 `.lattice-world`*：第 1 轮曾测试手势期临时添加 `will-change: transform`，独立 A/B 实测发现在 `DPR=2` 缩放画布上 Chromium 会把子树光栅尺度钳制回原生 1×，合成层纹理重分配导致 `pinch_zoom` 掉帧数翻倍（5 → 12 帧）、`locate_recenter` P95 翻倍（33.4 → 66.6 ms）。最终彻底移除，与 `wall.css` 原有注释结论一致。
     - *方向前瞻裁剪偏移 + 无条件延迟 `settleBounds`*：第 1 轮曾将裁剪中心沿速度方向前移 `+210` 世界像素并在停下 `180ms` 后回正，结果回正时把刚滑过的边缘海报批量卸载又重挂，`drag_pan` 新增海报由 `323` 暴涨至 `562`。最终改回无偏对称裁剪 + 面积阈值门限（`prevArea > nextArea * 1.45`）的按需收尾裁剪。

4. **惯性、速度滤波与相机弹簧的帧率无关性与手感缺陷**：
   - 原 `WALL_PAN_INERTIA` 配置 `power: 0.3`、`timeConstant: 280`，导致 Framer Motion 惯性初速为 $v_0 \cdot (0.3 / 0.28) \approx 1.071\,v_0$，松手瞬间多出 `+7.1%` 突冲感。
   - 原速度采样只取最近两帧点对点差分，电容触屏抬指前 1–6ms 只要发生 1–5px 指腹离屏微抖，滑行方向即被甩偏达 `118.5°` 或速度骤降。
   - `useWallCameraPan` 使用墙钟 `animate(0, 1, { duration: 0.42, ease: [0.22, 1, 0.36, 1] })`：点击定位若首帧伴随挂载/展开耗时 50–100ms，墙钟直接跳至 `t = 0.24`，造成首帧高达 `1,371.8px` 的视觉瞬移；且飞行中途打断时新动画从零速度重启，轨迹出现明显折角与停顿。
   - `Ctrl+wheel` 分格鼠标滚轮每格一帧跳变（6 格仅 6 个离散尺度帧），缺乏平滑过渡。

5. **死区起步与缩放锚点稳定性**：
   - 原单指拖拽跨过 `DRAG_THRESHOLD_PX = 7` 时直接以 `pointer.start` 算全量位移，导致破死区首帧出现 `17.68px` 突跳。
   - 双指捏合与 `Ctrl+wheel` 均需在缩放过程中严格保持锚点下的世界坐标不漂移；平滑滚轮缩放时需将 `worldPoint` 锁定在手势开始的光标位置，并在光标移动超过 `1px` 时重新锚定。

---

## 4. 代码与参数改动清单及理由

### 4.1 运动物理与数学核心（提交 `2afebcaa1`）

| 文件 | 改动项 | 具体参数与设计理由 |
|---|---|---|
| [`src/components/wall/wallPanMotion.ts`](../../../src/components/wall/wallPanMotion.ts) | `WALL_PAN_INERTIA` 对齐 + `stepWallInertia` | 将 `timeConstant` 由 `280` 调至 **`300`**，满足 `timeConstant / 1000 === power (0.3)`，解析积分 $\Delta p = v_0 \tau (1 - e^{-\Delta t / \tau})$ 保证松手初速与手速严格 1:1（零突冲）、滑行总距离不变、跨 60/120Hz 与变帧率位移误差 `< 1e-5`；`maxFrameMs: 50` 防止切后台长间隔瞬移。 |
| `src/components/wall/wallPanMotion.ts` | `createWallVelocityTracker`（`WALL_VELOCITY_TRACKER`） | 保留最近 `windowMs: 95` ms（最多 16 点），以 `decayMs: 45` ms 指数衰减权重对位移时间做积分回归；若末端最后一段满足 `dt <= 6ms`（`liftJitterMaxDtMs`）且前序已有稳定滑动（`>= 12ms`、`>= 120px/s`）而末段夹角 `cos < 0.35` 或速率突变（`< 0.25×` / `> 2.5×`），自动剔除该孤立抬指毛刺点。使抖动抬指方向误差从 `118.5°` 压至 `<= 4.24°`。 |
| `src/components/wall/wallPanMotion.ts` | `stepWallWheelZoom`（`WALL_WHEEL_ZOOM_SMOOTHING`） | 在对数尺度空间做帧率无关指数收敛：`timeConstantMs: 25`（首帧推进约半步保证零输入滞后，随后 ~120ms 平滑落定，6 格形成 ~21 个连续尺度帧）、`restLogDelta: 0.0008`、`maxFrameMs: 50`、`gestureGapMs: 160`。 |
| `src/components/wall/wallPanMotion.ts` | `stepWallCameraSpring`（`WALL_CAMERA_SPRING`） | 世界中心 `(cx, cy)` 与 `scale` 空间下的**解析临界阻尼弹簧**（$x(t) = x^* + e^{-\omega t}[d_0 + (v_0 + \omega d_0)t]$）：`omega: 18` rad/s（静止起步单调零过冲，~450ms 平滑落定，与原 420ms 节奏一致）、`maxFrameMs: 50`（解析解无条件稳定，20fps 以上保持真实时间进度避免低帧率慢动作时间膨胀，同时截断 >50ms 卡顿尖峰）、落定阈值 `restPositionPx: 0.35` / `restVelocityPxS: 8` / `restScaleDelta: 0.0004` / `restScaleVelocity: 0.01`。 |
| [`src/components/wall/useWallCameraPan.ts`](../../../src/components/wall/useWallCameraPan.ts) | rAF 解析弹簧驱动 + 实时速度继承 | 替换墙钟 Framer Motion `animate`；首帧固定按标称 `16.67ms` 步进（点击首帧不再因挂载耗时发生瞬移）；通过共享 `velocityRef`（`80ms` 有效窗）在打断惯性/滚轮/上一次定位时以精确导数关系 $v_{cx} = (-v_x - c_x v_s)/s$ 继承当前速度，实现 $C^1$ 连续平滑转向；落地后走可选 `settleBounds` 避免到达帧突增卸载开销。保留 `computeWallPanTarget` 与 `interpolateWallCamera` 导出兼容。 |
| [`src/components/wall/useWallPointerPan.ts`](../../../src/components/wall/useWallPointerPan.ts) | 死区平滑交接 + 滤波惯性 + 捏合/滚轮缩放调度 | ① 跨过 `DRAG_THRESHOLD_PX = 7` 时将 7px 死区沿初始拖动方向吸收进 `pointer.start`，首帧跳变由 `17.68px` 降至 `10.61px`；② 替换 Framer Motion `inertia` 为 `stepWallInertia` rAF 循环（支持 Bravais 有限墙单轴钳制并实时写入 `velocityRef`）；③ 捏合抬指交接改调 `publishCamera` 替代强刷重裁剪，最终离手走 `onSettleBounds`；④ `Ctrl+wheel` 按 `160ms` 手势窗缓存 `getBoundingClientRect()`、移除每格强刷 `forceBounds=true`，触控板细粒度捏合保持同帧直通，鼠标分格滚轮走对数平滑缩放（首格立即推进一帧零滞后）+ 停顿收尾裁剪；⑤ 新增可选 `cullEdgeMargin`（默认 `160` 保持 Bravais 零变化）。 |

### 4.2 渲染调度、空闲时钟与样式隔离（提交 `f8ba5482d`）

| 文件 | 改动项 | 设计理由 |
|---|---|---|
| [`src/components/wall/useWallChromeIdle.ts`](../../../src/components/wall/useWallChromeIdle.ts) | 模块级共享活动跟踪与单定时器调度 | 所有挂载控件共享同一套被动 `window` 监听器（`pointerdown/move/wheel` 均 `passive: true`）；清醒状态下 `pointermove` 仅覆写 `lastActivityAt` 时间戳，零 `setTimeout`/`clearTimeout` 重建、零冗余 `setState`，运动期定时器调用降 `-91.4%`。 |
| [`src/components/app/lattice/PosterWall.tsx`](../../../src/components/app/lattice/PosterWall.tsx) | 帧内合批、transform 去重、面积门限 `settleBounds`、`setActivePoster` 守卫 | ① `lastTransformRef` 跳过重复 `.lattice-world.style.transform` 写入；② 将 `publishCurrentPosterVisibility`、`cameraWatchRef`、`setBounds` 合并进每帧唯一 `rAF`；③ 传入 `CULL_EDGE_MARGIN = 110`（扩大有效滑动缓冲区减少重裁剪）、共享 `cameraVelocityRef` 与延迟 `180ms` 的面积门限 `settleBounds`（仅在 `needsCoverage` 或 `prevArea > nextArea * 1.45` 时提交裁剪，避免平移停手无意义卸载）；④ 修正 `reserveBounds` 按 `OVERSCAN - CULL_EDGE_MARGIN` 判断覆盖；⑤ `setActivePoster` 等值守卫与 `useCallback` 稳定事件处理器。 |
| [`src/components/wall/wall.css`](../../../src/components/wall/wall.css) | `.lattice-field` `contain: strict`；`.lattice-poster` `contain: layout style paint` | 收敛布局与绘制失效边界，不触碰 `.lattice-world`（严格维持无 `will-change: transform`）。 |
| [`src/components/app/lattice/Lattice.css`](../../../src/components/app/lattice/Lattice.css) | 定向方角选择器替代通配 `* + 多层 :not()`；`.lattice-poster-controls` `contain: layout style` | 消除每次 DOM 增删/样式失效时的全子树祖先回溯匹配，使 `RecalcStyleDuration` 下降 `-29.1%`（缩放场景 `-63.7% ~ -72.3%`）。 |
| [`src/components/app/lattice/LatticeSections.css`](../../../src/components/app/lattice/LatticeSections.css) | `.lattice-heading` 升级 `contain: layout style paint` | 与海报卡保持同等绘制隔离边界。 |

---

## 5. 验证结果清单

所有验证均在最终代码提交（`f8ba5482d`）与最终探针下执行：

| 检查项 | 命令 | 结果 | 说明 |
|---|---|---|---|
| TypeScript 类型检查 | `npm run typecheck` | **PASS** | 0 errors（含 `dev/sources/typecheck.mjs`） |
| Dedicatus 架构边界检查 | `npm run dedicatus` | **PASS** | 新问题 0 条（error 0），基线内 37 条（未新增） |
| ESLint + 抑制清理 | `node dev/dedicatus/eslint/eslint.mjs <8 modified/new files>` + `npm run lint:prune -- --base origin/main` | **PASS** | 0 errors / 0 warnings；同步清理了 `useWallCameraPan.ts`（2 条 `no-deprecated`）与 `PosterWall.tsx`（2 条 `indent`）旧抑制 |
| Android Web 生产构建 | `npm run build:android:web` | **PASS** | 正常产出 `dist/`（15.2s） |
| Wall 核心单元测试 | `npx vitest run -c vitest.config.ts test/unit/wall` | **PASS** | **18/18 文件，133/133 用例通过**（含新增 [`wallPanMotion.test.ts`](../../../test/unit/wall/wallPanMotion.test.ts) 15 用例与 [`wallChromeIdle.test.ts`](../../../test/unit/wall/wallChromeIdle.test.ts) 共享时钟零抖动用例） |
| Wall + Lattice + Bravais 全量单测 | `npx vitest run -c vitest.config.ts test/unit/wall test/unit/lattice test/unit/library/bravais --maxWorkers=2` + 单跑 `bravaisAlbumWall.test.ts` | **72/72 通过（含 1 项上游并行超时说明）** | 并行 2 worker 下 `test/unit/library/bravais/bravaisAlbumWall.test.ts` 的上游 `beforeAll` (`registerBuiltinSources()`, 默认 10s 超时) 偶发超时（与 v0.0.1 报告记录的上游竞争现象一致）；单独运行该文件 8/8 通过（7.35s），72 文件 / 639 用例逻辑全部通过 |
| Playwright 组件回归测试 | `npx playwright test --project=components test/component/lattice.spec.ts test/component/wallWheelSmoothing.spec.ts test/component/latticePerformance.spec.ts test/component/bravaisWall.spec.ts test/component/wallReflowMotion.spec.ts --workers=1` | **PASS (51/51)** | 覆盖 Lattice 拖拽/惯性/滚轮/缩放/键盘导航、Bravais 有限墙兼容、展开回流弹簧与性能面板 |
| Playwright Android 缩放回归探针 | `FOLIA_PROBE_PORT=4196 npx playwright test -c test/ui/playwright.android-probe.config.ts test/ui/latticePinchZoom.probe.ts` | **PASS (1/1)** | 捏合缩放、钳制、单指续拖与定位尺度复位全部通过 |
| Playwright Android 运动基准探针 | `FOLIA_PROBE_PORT=4196 npx playwright test -c test/ui/playwright.android-probe.config.ts test/ui/latticeWallMotion.probe.ts` | **PASS（配对 A/B）** | 背靠背落盘 `baseline.json` 与 `after.json` |
| 真机平板 / 模拟器验收 | 未执行 | **按约束跳过** | 本轮严格禁止 SSH 平板、模拟器或真机操作 |

---

## 6. 剩余风险与推荐下一步

1. **`locate_recenter` 剩余重排瓶颈位于本轮禁改文件 `LatticePoster.tsx`**：
   - 优化后 `locate_recenter` 长任务已由 `14 (981ms)` 降至 `4 (303ms)`、30fps 严重掉帧由 `59.69%` 降至 `24.58%`，但因有效渲染帧数从 `191` 升至 `301`（+57.6%），仍产生 `layoutCount = 435`、`LayoutDuration = 359.08 ms`（基线 `319` 次 / `456.68 ms`）。
   - 根因：跨块定位展开当前播放卡片时，`LatticePoster.tsx` 通过 Framer Motion 弹簧直接逐帧动画化布局属性 `width` / `height`，带动周围最多 ~24 张海报同步布局回流；同时 `.lattice-chrome` 内 `ProgressBar` 随音频播放持续触发样式与合成更新，叠加父层 `filter: drop-shadow`。
   - **建议下一步**：在后端分支完成或合并集成后，评估将 `LatticePoster.tsx` 的展开/回流几何动画迁移为纯合成变换（FLIP / `transform`）或拆分 `ProgressBar` 合成层，可望将 `locate_recenter` 进一步压入 60fps 且消除剩余 4 次长任务。
2. **手势进行中的自动聚焦抢占**：
   - 探针排查过程中观察到：若用户正在双指捏合或长拖拽时恰逢曲目播放结束，`useLatticePlaybackFocus.ts` 的自动聚焦会直接调用 `panTo` 复位缩放并中断用户手势。
   - **建议下一步**：在集成阶段给 `useLatticePlaybackFocus` 增加手势活跃标记，拖动/捏合期间挂起自动聚焦、待松手后再决策是否回中。
3. **Galaxy Tab S8 Ultra 120Hz 真机手感验收**：
   - 本机无独显且 Headless Chromium 无法完全复现 120Hz 触控采样率、Adreno 730 硬件合成与真实手指电容离屏特征。
   - **建议下一步**：合入主线并打包测试版 APK 后，在 Tab S8 Ultra 上结合 `dev/android/collectFramestats.mjs` 采集真实滑动/捏合/回中 `framestats`，并按真机主观手感微调 `WALL_VELOCITY_TRACKER.liftJitterMaxDtMs`（当前 `6ms`）、`WALL_CAMERA_SPRING.omega`（当前 `18`）与 `WALL_PAN_INERTIA.timeConstant`（当前 `300ms`）。
