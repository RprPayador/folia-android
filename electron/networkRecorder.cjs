'use strict';

// electron/networkRecorder.cjs
// 宿主主进程出站连接记录器：复用 packages/folium-source-kit/src/main/networkRecorder.ts，
// 仅保留宿主默认的 providerHosts 配置。

const { createHostClassifier, createNetworkRecorder: createKitNetworkRecorder } = require('../packages/folium-source-kit/src/main/networkRecorder.ts');

// 只记登录与后端初始化会访问的上游域名；别的请求（歌词、封面等）不进记录。
const DEFAULT_PROVIDER_HOSTS = {
    netease: ['163.com', '126.net', '163yun.com', 'netease.com'],
    qq: ['qq.com', 'tencentmusic.com'],
};

const createNetworkRecorder = (options = {}) => createKitNetworkRecorder({
    providerHosts: DEFAULT_PROVIDER_HOSTS,
    ...options,
});

module.exports = {
    DEFAULT_PROVIDER_HOSTS,
    createHostClassifier,
    createNetworkRecorder,
};
