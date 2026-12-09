<div align="center">

# Folia Android

**把 Folia 的全屏歌词与 Lattice 视觉体验带到 Android 和平板。**

面向触屏交互、横竖屏布局与 Samsung Galaxy Tab S8 Ultra 的非官方移植项目。

[![Release](https://img.shields.io/github/v/release/RprPayador/folia-android?label=Android%20release)](https://github.com/RprPayador/folia-android/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Android-3DDC84?logo=android&logoColor=white)](https://github.com/RprPayador/folia-android/releases)
[![License](https://img.shields.io/github/license/RprPayador/folia-android)](https://github.com/RprPayador/folia-android/blob/main/LICENSE)

[下载 APK](https://github.com/RprPayador/folia-android/releases/download/v0.0.10/Folia-Android-v0.0.10-release.apk) · [Releases](https://github.com/RprPayador/folia-android/releases) · [Android 文档](https://github.com/RprPayador/folia-android/blob/feat/android-v0.0.1/docs/android.md) · [上游 Folia](https://github.com/chthollyphile/folia-major)

</div>

## 这是什么？

Folia Android 是基于 [chthollyphile/folia-major](https://github.com/chthollyphile/folia-major) 开发的 **Android 原生封装与移动端适配项目**。它不是简单地给网页套壳，而是在保留 Folia 歌词与视觉特色的同时，针对手机和平板重新处理导航、播放布局、触控交互、系统界面和性能。

当前重点适配设备是 **Samsung Galaxy Tab S8 Ultra（SM-X900）**，同时兼顾常见 Android 手机尺寸。

> [!NOTE]
> 这是社区个人移植项目，不是 Folia 原作者发布的官方 Android 客户端，也不隶属于网易云音乐。原项目的名称、代码与视觉成果归各自作者及贡献者所有。

## 下载与安装

当前公开版本：**v0.0.10（早期体验版）**

- **[下载 Release APK](https://github.com/RprPayador/folia-android/releases/download/v0.0.10/Folia-Android-v0.0.10-release.apk)**：普通 Android 设备安装请选择这个文件。
- [Debug APK](https://github.com/RprPayador/folia-android/releases/download/v0.0.10/Folia-Android-v0.0.10-debug.apk)：用于开发调试和问题复现。
- [AAB](https://github.com/RprPayador/folia-android/releases/download/v0.0.10/Folia-Android-v0.0.10-release.aab)：用于分发平台或高级打包流程，不能直接作为普通 APK 安装。
- [SHA-256 校验文件](https://github.com/RprPayador/folia-android/releases/download/v0.0.10/SHA256SUMS.txt)。

安装前请允许浏览器或文件管理器“安装未知应用”。如果设备已安装使用其他签名构建的 Folia Android，可能需要先备份数据并卸载旧版本。

## 这个版本在做什么？

### 移动端与平板体验

- 针对触控重新组织播放器、书库和工具入口；
- 适配手机竖屏、横屏以及平板分屏播放布局；
- 保留并接入 Folia 的 **Lattice 全屏歌词与海报墙体验**；
- 处理 Android 安全区域、返回导航和原生系统能力；
- 持续优化切歌、歌词渲染和大尺寸平板上的交互性能。

### 网易云音乐范围

Android 版目前聚焦以下账号内容，不追求把上游所有桌面端音源一次性搬过来：

- 收藏歌单；
- 收藏专辑；
- 账号个性化推荐歌单；
- 与这些内容配套的播放和歌词体验。

登录信息只用于请求相应服务。**不要把 Cookie、Token 或其他凭据提交到仓库。**

## 当前开发状态

v0.0.1 已提供可安装的 APK/AAB、Tab S8 Ultra 实测记录和性能诊断材料。项目仍在积极返工，当前改进包括：

- 播放器控件空闲自动隐去与更自然的分屏/全屏过渡；
- Lattice 按钮触控反馈、进度条和书库导航；
- Android 沉浸式系统栏与双指缩放；
- 切歌时的歌词渲染卡顿与资源复用；
- 更多屏幕尺寸和真机回归验证。

早期版本不代表最终交互或视觉效果。构建、测试和性能证据见 [Android 文档](https://github.com/RprPayador/folia-android/blob/feat/android-v0.0.1/docs/android.md) 与各版本 Release 说明。

## 分支说明

这是一个 Fork，因此保留了上游完整的提交历史、分支和标签；本项目的 Release、Android 分支和后续改动由本仓库独立维护。

| 分支 | 用途 |
| --- | --- |
| `main` | 上游基线与项目说明；Android 代码合入前不会出现在这里。 |
| [`feat/android-v0.0.1`](https://github.com/RprPayador/folia-android/tree/feat/android-v0.0.1) | Android 移植与 v0.0.1 发布代码。 |
| [`feat/android-ui-v2`](https://github.com/RprPayador/folia-android/tree/feat/android-ui-v2) | 新一轮移动端交互与视觉返工，开发中。 |

Android 移植的整合 PR：[#1 · Folia Android v0.0.1](https://github.com/RprPayador/folia-android/pull/1)。

## 从源码构建

Android 代码目前在功能分支中：

```bash
git clone --branch feat/android-v0.0.1 --single-branch https://github.com/RprPayador/folia-android.git
cd folia-android
npm ci
npm run build:android:debug
```

完整环境要求、Release 构建、真机部署和验证命令请阅读 [docs/android.md](https://github.com/RprPayador/folia-android/blob/feat/android-v0.0.1/docs/android.md)。

## 致谢与许可证

感谢 [chthollyphile](https://github.com/chthollyphile) 和 Folia 的所有贡献者。没有上游项目，就没有这个 Android 移植版。

- 上游项目：[chthollyphile/folia-major](https://github.com/chthollyphile/folia-major)
- 原项目说明：[上游 README](https://github.com/chthollyphile/folia-major#readme)
- 许可证：[GNU AGPLv3](https://github.com/RprPayador/folia-android/blob/main/LICENSE)

本项目继续按照 AGPLv3 开源。修改、再分发或提供网络服务时，请遵守许可证并保留相应的版权与来源声明。
