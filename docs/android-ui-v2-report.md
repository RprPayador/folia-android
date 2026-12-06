# Folia Android v0.0.1 前端返工报告（feat/android-ui-v2）

- 任务 `task_a1265b1d11db` / dispatch `ctx_053a01422111`
- 接手 HEAD `cc61f9b1f`（第二轮成果，未推翻重做）→ 交付 HEAD `b99831b30`
- 验证环境：本机 Chromium（Playwright `chromium-1243`）+ `vite preview` 4180，视口 Tab S8U 横屏 1480x924 @2x、手机横屏 844x390、手机竖屏 390x844。未用 SSH 操作平板，未启动模拟器。

## 1. 提交

`cc61f9b1f..b99831b30` 共 10 个提交，均在 `feat/android-ui-v2`，未 push、未合并、未动 `main` / `feat/android-v0.0.1` / Release / PR #1。

| 提交 | 内容 |
|---|---|
| `bca32609e` | 分屏播放页控件空闲隐去、舞台滑入滑出、进度条与按钮重做（条目 5/8/9/10） |
| `523528db3` | Lattice 展开卡：空闲隐去、进度条贴底、圆形按钮居中成组（条目 1/5/6） |
| `ff8b7b940` | 跟随系统字体、书库导航对齐、去掉选中态圆角方块（条目 11/13/14） |
| `5c9027919` | 播放舞台接上原生沉浸式（条目 3） |
| `b99d85a64` | 书库左栏加宽到 132px，四字标签不再被挤成竖排（条目 13） |
| `82a274aa7` | 证据探针加固（空闲态、隐藏重复项） |
| `a6a9c0ceb` | bravais「倾斜拼贴」总开关（条目 17） |
| `5c80d6cc0` | 触屏上工具钮贴回右下角（条目 15） |
| `68c7c3794` | 倾斜开关改走 storagePrimitives（lint D508/D490） |
| `b99831b30` | 音质面板显示 i18n 键名的修复 + 剩余页面走查段（条目 16） |

## 2. 改动文件（17 个，全部在允许清单内）

```
src/components/android/AndroidHomeSurface.tsx          60 ++--
src/components/android/AndroidPlayerOverlay.tsx       351 +++---
src/components/android/android.css                    267 +++++-
src/components/app/playing-song-locator/GridLocateButton.tsx   3 +-
src/components/wall/WallToolsButton.css                 7 +
src/components/wall/WallToolsButton.tsx                 8 +-
src/hooks/useAndroidNativeBridge.ts                   126 ++++-
src/index.css                                           9 +-
src/library/suites/bravais/BravaisSeamPoster.tsx        5 +-
src/library/suites/bravais/BravaisStage.tsx            10 +
src/library/suites/bravais/BravaisStageChrome.tsx      29 +-
src/library/suites/bravais/bravaisAlbumPoster.css      13 +-
src/library/suites/bravais/bravaisPoster.css            5 +-
src/library/suites/bravais/bravaisTilt.ts               9 +-
src/library/suites/bravais/bravaisTiltStore.ts         30 ++
src/utils/androidRuntime.ts                            26 +-
test/ui/androidEvidence.probe.ts                      338 +++-
```

禁改文件一个未碰：`src/components/app/lattice/lyrics/**`、`src/components/wall/useWallPointerPan.ts`、`src/components/wall/useWallCameraPan.ts`、`android/**`、`src/sources/**`、`sources/**`、`package.json`、`capacitor.config.ts`（`git diff cc61f9b1f..HEAD --stat` 对这些路径为空）。

## 3. 十七条逐条落点

| # | 主人提的问题 | 怎么解决的（代码落点） | 证据 |
|---|---|---|---|
| 1 | Lattice 展开卡底部两个按钮排列很丑 | `android.css`：按钮居中成组（`justify-content:center` + `gap`），播放键实心主按钮、↗ 半透明次按钮；时间读数收起时不占位 | `after/t09`（只有改后，无改前对照，见 §4.1） |
| 2 | 按钮点过之后高亮不消退 | `LatticeChrome.css`：触屏 `:hover` 会粘在最后点过的按钮上，把悬停规则收进 `@media (hover: hover)`；触屏反馈改成按下去那一下（`:active`）。**此文件在接手 HEAD 已改好，本轮未再动** | `after/t11` |
| 3 | 全屏沉浸没隐藏系统状态栏 | `useAndroidNativeBridge.ts` + `androidRuntime.ts`：播放页在场且无浮层时调 `setImmersiveMode({enabled:true})`，离开或开浮层时 `{enabled:false}`；先 `getImmersiveMode()` 读一次真实状态再发；双通道事件 + 返回值镜像到 `--android-safe-*` 与 `:root[data-android-immersive]` | `after/i01`、`after/i02` |
| 4 | 切歌时特别卡 | 性能由 Neon 负责，本轮**没有**动 `lyrics/` 运行时 | —（无前端改动，见 §6） |
| 5 | 所有悬浮按钮空闲自动隐去，歌名留着 | 墙面：`.lattice-back.is-idle` / `.lattice-tools.is-idle` / `.lattice-poster-controls.is-idle` 透明度归零 + `pointer-events:none`；播放页：`useWallChromeIdle(isPlaying && !anySheetOpen)` 管整层 HUD。空闲 3.5 秒，任何输入叫醒 | `before/t05`→`after/t06`、`before/t07`→`after/t08`（有改前对照）；`after/t09`→`t10`、`b04`→`b05`、`p05`→`p06`（只有改后） |
| 6 | 进度条为什么没贴满底部 | Lattice：`.lattice-progress` 负 margin 抵消卡片内边距，通栏贴卡片底边；播放页：进度条整条通栏 | `after/t09`（只有改后）；播放页 `before/t05`→`after/t05` |
| 7 | 支持缩放，点「回到正在播放」回默认尺度 | 缩放与相机由 Neon 做完（`useWallPointerPan.ts` / `useWallCameraPan.ts` 未动）。本轮只做定位钮的触屏可见性：无悬停设备上整颗常驻、48dp、去掉毛玻璃 | `after/t12`（放大后）→`after/t13`（点定位后）；只有改后，改前基线已损失（§4.1） |
| 8 | 分屏左侧面板巨丑、和右边不搭、过渡生硬 | 左栏常驻挂载、靠 transform 滑进滑出；右侧歌词层改 `left`/`width` 并用同一条曲线（`cubic-bezier(0.22,1,0.36,1)` 420ms）过渡；只在播放页在场时挂过渡，离开时几何立刻归位 | `after/t05`、`after/t07` |
| 9 | 分屏模式下 UI 也不自动隐去 | 同条目 5，播放页 HUD 的空闲时钟对分屏与全屏一视同仁 | `after/t05`→`t06` |
| 10 | 进度条和按钮非常丑 | 播放页进度条重做：填充与圆钮落在 range 拇指真正映射到的位置（`calc(8px + (100% - 16px) * progress)`）；按钮改圆形、触屏只留 `:active` 反馈 | `after/t05`、`after/t07` |
| 11 | 字体换成跟随系统字体 | `index.css`：`body` 从写死的 `'Inter'`（仓库无 `@font-face`，从不生效）改成 `var(--font-sans, ui-sans-serif, system-ui, sans-serif)`；越南语走同一个变量。装饰用衬线字体不受影响 | `after/t01` |
| 12 | 全屏歌词页 UI 层很丑；加曲目信息和封面，小一点、放角落 | `AndroidPlayerOverlay.tsx:455-470`：左上角 36px 圆形封面 + 歌名 + 歌手的小胶囊，控件隐去后它留着 | `after/t07`、`after/t08` |
| 13 | 书库导航栏文字对不齐 | 左栏从 `w-20` 加宽到 132px；导航项改横排（图标 + 文字），`items-stretch` + 统一 `pl-5`，图标左缘与文字左缘各自对齐；标签 `whitespace-nowrap` | `after/t01` |
| 14 | 选中态不要亮一点的圆角方块，只要左边白条 + 高亮 | 去掉 `bg-white/14` / `bg-zinc-900/10` 底色；改成 `absolute inset-y-1.5 left-0 w-[3px]` 的白条 + `font-semibold`；未选中用 `text-zinc-400` | `after/t01` |
| 15 | 书库右下角按钮跑到别处去了 | 触屏没有悬停，`SlideActionButton` 落到 `translate-x-1/2 opacity-60`，按钮右移 24px 伸出屏幕右缘。`android.css` 用 `translate: 0 0 !important` + `opacity: 1` 钉回右下角（实测 `1440..1488` → `1416..1464`）；顺带修 bravais 隐藏式返回键在触屏上无法空闲隐去 | `after/b04`、`after/b03` |
| 16 | 其余页面深度走查 | 新增 walkthrough 段（设置 / 设置滚动 / 专辑详情 / 歌词样式 / 音质 / 队列 / 命令面板），逐张看过；发现并修掉 1 个真 bug：音质面板四个选项显示的是 i18n 键名（`settings.audioQuality*` 在语言文件里不存在），改用现成的 `account.quality*` 并补上漏掉的「超高」档。核对 Android 组件全部 52 个字面量 i18n 键，zh-CN 与 en 都在，无第二个漏网 | `after/w01`–`w07` |
| 17 | 专辑页海报上的字是歪的（上游设计，不是 bug）；加设置项可整体关闭，默认开 | `bravaisTiltStore.ts`（默认开，持久化 `library_wall_tilt_enabled`）；`BravaisStage` 根节点写 `--bravais-tilt`；`bravaisAlbumPoster.css` / `bravaisPoster.css` 里所有 `rotate` 都乘这个变量——关掉时角度归零、构图数据不动。入口在墙面工具面板底部「倾斜拼贴」开关 | `after/b06`（开）→`after/b07`（面板）→`after/b08`（关） |

## 4. 证据文件清单

目录 `android-artifacts/evidence-v2/`（该目录被 `.gitignore` 忽略，截图不入库）。

### 4.1 交付前的一次事故：改前基线被我自己覆盖，已损失 13 张

收尾复跑证据探针时，我漏了 `FOLIA_EVIDENCE_PHASE=after`（该变量缺省是 `before`），于是「改后」的截图被写进了 `before/`，覆盖了改前基线。发现后做了这些处理：

- `before/` 里的 `t01`–`t08` 从 `before-baseline/`（12-06 21:03 在 `cc61f9b1f` 上拍的）**恢复**，已逐张核对确实是改前状态（例如 `before/t06` 空闲 6 秒后控件完全没有隐去）。
- **永久损失**：`before/` 原有的 `t12`–`t14`（Lattice 缩放 / 定位 / 工具面板）与 `p01`–`p06`（手机横屏与竖屏）共 9 张改前截图，以及本轮之前 `before/` 里没有的 `t09`–`t11`、`p07`。证据目录从未入库（`git log --all -- android-artifacts` 为空），无法从 git 恢复；我没有重新回基线补拍。
- 误写进 `before/` 的 `b*` / `i*` / `w*` 共 17 张（本来就只属于 `after/`）已删除，避免留下冒充「改前」的文件。
- 已用正确的 `FOLIA_EVIDENCE_PHASE=after` 重跑全部 7 条，`after/` 39 张全部是最终 HEAD `50982a98b` 的截图（7 passed）。这一轮是重拍，我**没有**再逐张打开看；此前各轮拍的那批我逐张看过，条目 17 的开 / 关两端还裁剪放大比对过。

因此下面「改前 / 改后」对照只有 `t01`–`t08` 成立；`t09`–`t14` 与 `p01`–`p07` 只有改后截图。

### 4.2 现有文件

- `before/` 8 张：`t01`–`t08`（接手 HEAD 状态，已恢复并核对）
- `before-baseline/` 8 张：`t01`–`t08`（在 `cc61f9b1f` 上拍的原组，未被触碰）
- `after/` 39 张：
  - `t01`–`t14` 平板横屏（书库、页签、分屏、全屏、Lattice 展开 / 空闲 / 点按 / 缩放 / 定位 / 工具面板）
  - `p01`–`p07` 手机横屏与竖屏
  - `i01`–`i02` 沉浸式契约（mock 原生插件）
  - `b01`–`b08` bravais 触屏（书库首页、详情有歌 / 无歌、mini 播放器、工具钮、空闲、倾斜开 / 面板 / 关；`b02` 有两张）
  - `w01`–`w07` 条目 16 走查

## 5. 验证结果

| 项目 | 结果 |
|---|---|
| `npm run typecheck` | exit 0 |
| `node dev/dedicatus/cli.mjs --lint --base cc61f9b1f` | 新问题 0 条（error 0），模式 enforce |
| 证据探针（tablet / phone / immersive / bravais / walkthrough 共 7 条） | 7 passed（最终 HEAD，`FOLIA_EVIDENCE_PHASE=after`） |
| 组件测试（bravais / wall / lattice 共 108 条） | 106 passed，2 failed（先前即有，见 §6） |
| e2e（8 个 spec 共 30 条） | 30 failed（先前即有，见 §6） |

## 6. 已知问题（都已在接手 HEAD `cc61f9b1f` 上实测同样失败，与本轮改动无关）

1. **e2e 30 条全红**：`test/ui/helpers/appFixtures.ts:259` 的 `window.electron` 桩缺 `setMainWindowClickThroughUnlockHover`，`src/hooks/useElectronWindowChrome.ts:31` 无条件调用它 → `<App>` 挂载即崩。引入该调用的提交 `4f8037410`(11-05) / `754973e81`(11-10) 与桩最后一次改动 `00f5e71fc`(11-10) 全在接手前；两个文件与接手 HEAD 逐字节相同。`appFixtures.ts` 不在可改清单内。
2. **`lattice.spec.ts:73`**（Ctrl+wheel 期望 `defaultPrevented === false`，实测 `true`）：Neon 的捏合缩放提交 `4205d6eb6`（12-06 19:35，早于接手）让 Ctrl+wheel 走缩放并 `preventDefault()`；用例是 11-26 的旧断言。`lattice.spec.ts` 不在可改清单内，需要决定改用例还是改行为。
3. **`lattice.spec.ts:156`**（触摸惯性 `545 > 548`）：3px 的时序抖动（`COAST_MIN_PX = 3`）。
4. 相关文件（`useWallPointerPan.ts`、`useWallCameraPan.ts`、`PosterWall.tsx`、`Lattice.tsx`、`lattice.spec.ts`）在接手 HEAD 与当前 HEAD 逐字节相同；其中前两个是禁改文件。`src/index.css` 本轮只改 `body` 的 `font-family`，不可能影响上述用例。

## 7. 需要 Neon / 跨边界配合的诉求

1. `src/i18n/locales/{en,zh-CN,in,vi}.ts` 补 `libraryBravais.toolsTilt`（「倾斜拼贴」 / "Tilted collage"）。当前用 `defaultValue` 顶上，屏幕上显示的是中文字而不是键名；补键后代码不用改。
2. `dev/dedicatus/storageKeys.mjs` 登记 `library_wall_tilt_enabled`（lint D507），按 `collectionTilt` 的同样理由不进 D511。
3. 设置页 `src/components/modal/settings/pages/BravaisWallGroup.tsx` 加一行「倾斜拼贴」开关（可选；当前入口在墙面工具面板底部）。
4. `SlideActionButton.tsx`（`src/components/shared/`，不在可改清单）可在无悬停设备上直接回正；本次用 `android.css` 覆盖，上游修好后可删掉那条覆盖。
5. `test/ui/helpers/appFixtures.ts` 的 `window.electron` 桩补 `setMainWindowClickThroughUnlockHover`（e2e 全红根因）。
6. `test/component/lattice.spec.ts:73` 的旧断言与 Neon 的 Ctrl+wheel 缩放行为已不一致，需要决定改用例还是改行为。
7. 条目 4（切歌卡顿）与条目 7 的缩放 / 相机本体由 Neon 负责；本轮没有动 `lyrics/` 运行时与两个 wall hook。
8. `dev/dedicatus/lint/node_modules` 是本轮从主仓拷进 worktree 的临时副本（74MB，已被 `.gitignore` 忽略）。README 警告不能用 symlink 共用，所以拷的是实体目录。

## 8. 假设（自己按最合理方案做的决定）

1. 「倾斜拼贴」开关入口放在**墙面工具面板底部**（归在 `.lattice-tools-help-section` 里，不破坏 `bravaisChrome.spec.ts` 精确断言的面板顺序），没有放进设置页——设置页文件不在可改清单内。
2. 音质面板补上「超高」档：偏好是 `ultra` 时原来面板里没有任何一项高亮。
3. lint 环境用实体拷贝而非 symlink。
4. 条目 2 的修复在接手 HEAD 已存在（第二轮成果），本轮未重复改。
5. 条目 1 / 6 / 7 与手机视口没有「改前」对照：Lattice 展开卡（`t09`–`t11`）本轮之前就没拍基线；`t12`–`t14` 与 `p01`–`p06` 的基线在 §4.1 的事故里损失了。要补的话，需要在 `cc61f9b1f` 上用 `FOLIA_EVIDENCE_PHASE=before` 重拍一组。
