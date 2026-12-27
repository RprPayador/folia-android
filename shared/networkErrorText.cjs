'use strict';

// shared/networkErrorText.cjs
// 宿主侧 CommonJS 转发层：复用 packages/folium-source-kit/src/networkErrorText.ts。

const { isConnectionResetMessage, isNetworkFailureMessage } = require('../packages/folium-source-kit/src/networkErrorText.ts');

module.exports = {
    isConnectionResetMessage,
    isNetworkFailureMessage,
};
