# folium-source-kit

Folium 2.0 音源模组共用的纯 TypeScript 函数（方案 `dev/folium/folium-2-plan.md` §6.1）。仓库里的音源模组
（`sources/<id>/`）不能 import `src/`、`electron/`，它们和宿主都要用的东西放在这里。

```ts
import { createHandedOut, errorFields, krcDecrypt, personalFmModes, withLoginRequestLimit } from '@folia/folium-source-kit';
```

别名 `@folia/folium-source-kit` 指向 `src/index.ts`，主进程专用子路径 `@folia/folium-source-kit/main` 指向
`src/main/index.ts`（`dev/sources/bundle.mjs` 禁止 `client` 入口导入 `/main`）。两处别名在根 `tsconfig.json`、
`sources/tsconfig.json`、`vite.config.ts`、`vitest.config.ts`、`dev/sources/bundle.mjs` 与模块图
（`dev/mcp/ts-code-map/graph/modules.mjs` 的 `ALIAS`）中保持一致。

## 规矩

- 不 import 包外的任何东西（D308，`test/unit/dedicatus/contracts/packageIndependence.test.ts`），运行时零依赖。
- 根入口 `@folia/folium-source-kit` 只放纯函数，类型只用 ES2022 和 DOM（`tsconfig.json` 没有 Node 类型）：渲染进程和主进程都能跑。
- 主进程子路径 `@folia/folium-source-kit/main` 可使用 `node:` 内置模块（由 `tsconfig.main.json` 单独检查），仅供 `main` 入口与 `worker` 使用。
- 每个音源模组把用到的部分打进自己的 bundle，**各有一份**。所以有模块级状态或者靠 `instanceof` 认的东西，
  跨模组就不是同一份了，见下面的注意。

## 清单

| 模块 | 内容 | 原来在 | 谁在用 |
| --- | --- | --- | --- |
| `errorText.ts` | `errorMessage`、`errorFields`、`codeText`：把抛出的错拆成原文的字段 | `src/utils/errorText.ts`（那里留着转出） | 网易云、酷狗、QQ、YouTube Music、Spotify 与宿主 |
| `exploreReads.ts` | 探索页反复从头读时的轮换（`createHandedOut`）与游标里的读次（`stampCursor`、`cursorWords`） | `src/services/onlineMusic/exploreReads.ts` | 网易云、QQ、汽水、YouTube Music、Spotify 的探索页 |
| `fmModes.ts` | 私人 FM 的标准模式（`PERSONAL_FM_MODE_INFO`：id、顺序、英文后备名、拼音关键词）；`personalFmModes(ids, label)` 按标准顺序拼出 `getPersonalFmCatalog` 的 `modes`，名字由音源自己的语言表给（`label` 交 `folium.i18n.key(…)`） | `src/services/onlineMusic/fmModes.ts` 的模式表（宿主在它上面加自己的 i18n key；场景表是网易云的，留在宿主） | 汽水、网易云（迁时）的 FM 模式；宿主的模式选择器 |
| `httpRange.ts` | `parseByteRange`、`buildByteRangeHeaders`、`buildUnsatisfiableRangeHeaders`：RFC 9110 单段 HTTP 字节范围解析与 200/206/416 响应头构造 | `electron/hifi/sourceBridge.cjs`、`electron/transcode/protocol.cjs`、`electron/modSystem/modProtocol.cjs`、`electron/stageApi.cjs`、`sources/{spotify,ytm}/main/audio.cjs` 的六处重复实现 | 宿主 HiFi 来源桥、转码协议、模组媒体协议、Stage API 与 Spotify、YouTube Music 音源 |
| `krcDecrypt.ts` | KRC 歌词解密与解压 | `src/services/onlineMusic/kugou/krcDecrypt.ts` | 酷狗的歌词、宿主的本地 KRC 文件 |
| `loginRequestLimit.ts` | 登录请求的 20 秒时限（`withLoginRequestLimit`、`LoginRequestTimeout`、`isLoginRequestTimeout`、`dropLoginRequestLimits`） | `src/services/onlineMusic/login/loginRequestLimit.ts` | 网易云、酷狗、QQ 的登录，宿主的登录失败归类与取消登录 |
| `networkErrorText.ts` | `isConnectionResetMessage`、`isNetworkFailureMessage`：按 Node 网络错误文字归类连接重置与网络层失败 | `shared/networkErrorText.cjs`、`sources/netease/main/networkErrorText.cjs` | 网易云主进程与工作线程、宿主渲染进程与单测 |
| `sourceErrors.ts` | `FOLIUM_SOURCE_ERROR_CODES`、`SourceErrorCode`、`SourceErrorDetails`、`isFoliumSourceErrorCode`、`normalizeFoliumSourceErrorCode`、`isSourceError`：10 项标准错误码单一事实源与跨模组安全的形状校验 | `src/mods/folium/sources/errors.ts` 与各音源手写副本 | 宿主与 Spotify、YouTube Music、QQ、网易云、波点、汽水等音源 |
| `sourceEnv.ts` | `createSourceTransportEnv`、`createBridgeSourceEnv` 及通用代理请求/鉴权类型：无跨模组共享状态的桌面 Transport 与代理环境闭包工厂 | 六个桌面 `*Transport.ts` 与 `bandcampEnv.ts` / `soundcloudEnv.ts` 的重复样板 | 波点、汽水、Spotify、YouTube Music、飞牛、Apple Music、Bandcamp、SoundCloud |
| `main/osEncryption.ts` | `assertEncryptionAvailable`、`encryptionAvailable`：统一系统加密可用性校验（拒绝 Linux `basic_text`） | `electron/osEncryption.cjs`、酷狗/QQ/飞牛重复拷贝 | 宿主与酷狗、QQ、飞牛及加密会话仓库 |
| `main/sealAsSafeStorage.ts` | `sealAsSafeStorage`：将 `api.seal` 适配为 `safeStorage` 形态 | 七个音源主进程入口的重复定义 | 波点、飞牛、酷狗、汽水、QQ、Spotify、YouTube Music |
| `main/encryptedSessionRepository.ts` | `createEncryptedSessionRepository`：统一 `unread` 保护、写入异常分离与 `SyntaxError` 脱敏的加密会话仓库 | `sources/{bodian,spotify,qishui}/main/session.cjs` | 波点、Spotify、汽水主进程会话仓库 |
| `main/backendLifecycle.ts` | `createBackendStatus`、`createStartupRecorder`、`describeError`、`findFreePort`、`keepServerErrorsLogged`、`waitUntilListening` | `sources/{netease,qq}/main/backendLifecycle.cjs` | 网易云、QQ 内嵌后端主进程与工作线程 |
| `main/networkRecorder.ts` | `createHostClassifier`、`createNetworkRecorder`：基于 `node:diagnostics_channel` 与 `node:async_hooks` 的出站连接记录器 | `electron/networkRecorder.cjs`、`sources/netease/main/networkRecorder.cjs` | 宿主主进程与网易云工作线程 |

## 注意

- `loginRequestLimit.ts` 有模块级的计时器表，宿主取消登录时调 `dropLoginRequestLimits()` 清它：九家还在宿主里时只有一份；
  一家迁成模组以后，它 bundle 里的那一份宿主够不着，取消登录要另想办法（例如经 `auth@1` 告诉音源），迁第一家用到它的平台
  （酷狗）时处理。超时的归类已经按名字认（`isLoginRequestTimeout`，宿主的 `loginFailureCase.ts` 用它），不靠 `instanceof`。
- 同样的道理，以后进 kit 的东西不要靠 `instanceof` 或模块级状态跨模组共享。
