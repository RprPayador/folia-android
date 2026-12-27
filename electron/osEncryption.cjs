'use strict';

// electron/osEncryption.cjs
// 宿主侧转发层：复用 packages/folium-source-kit/src/main/osEncryption.ts 的统一系统加密校验。

const { assertEncryptionAvailable, encryptionAvailable } = require('../packages/folium-source-kit/src/main/osEncryption.ts');

module.exports = { assertEncryptionAvailable, encryptionAvailable };
