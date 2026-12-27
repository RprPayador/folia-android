// packages/folium-source-kit/src/main/index.ts
// 音源模组主进程与工作线程共用的基础设施入口（`@folia/folium-source-kit/main`）。
// 仅限 main 入口与 worker 使用，client 入口严禁导入（dev/sources/bundle.mjs 会阻断）。

export {
    assertEncryptionAvailable,
    encryptionAvailable,
    type SafeStorageLike,
} from './osEncryption.ts';
export { sealAsSafeStorage, type SealLike } from './sealAsSafeStorage.ts';
export {
    createEncryptedSessionRepository,
    type EncryptedSessionDeviceIdConfig,
    type EncryptedSessionMessages,
    type EncryptedSessionRepository,
    type EncryptedSessionRepositoryOptions,
    type SessionStoreLike,
} from './encryptedSessionRepository.ts';
export {
    createBackendStatus,
    createStartupRecorder,
    describeError,
    findFreePort,
    keepServerErrorsLogged,
    waitUntilListening,
    type BackendStatusOptions,
    type BackendStatusSnapshot,
    type StartupLoggerLike,
    type StartupRecorderOptions,
    type StartupRunEntry,
    type StartupStepEntry,
} from './backendLifecycle.ts';
export {
    createHostClassifier,
    createNetworkRecorder,
    type NetworkAttemptRecord,
    type NetworkDnsRecord,
    type NetworkErrorRecord,
    type NetworkRecorder,
    type NetworkRecorderEntry,
    type NetworkRecorderOptions,
    type SocketErrorSummary,
} from './networkRecorder.ts';
export { isConnectionResetMessage, isNetworkFailureMessage } from '../networkErrorText.ts';
