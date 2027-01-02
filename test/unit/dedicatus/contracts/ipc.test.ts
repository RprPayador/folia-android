import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { IPC_CHANNELS, IPC_DYNAMIC_PREFIXES } from '../../../../dev/dedicatus/ipcChannels.mjs';
import {
    GUARD_FACTORIES,
    scanDynamicChannelTables,
    scanElectronTypeKeys,
    scanMainChannels,
    scanMainPushChannels,
    scanPreloadChannels,
    scanPreloadExposedKeys,
} from '../../../../dev/dedicatus/ipc/scanIpc.mjs';

// test/unit/dedicatus/contracts/ipc.test.ts
// D605：主进程每个 IPC 通道都登记了信任级别（dev/dedicatus/ipcChannels.mjs）；只给第一方窗口的通道必须真的校验来源；
// 平台请求通道不能任意窗口都调；交给守卫工厂的判断函数收的东西要对（#874：把收 webContents 的函数当成收 event 的
// isTrusted，判断恒为 false）；守卫工厂本身还在校验。
// D606：preload、主进程与 src/vite-env.d.ts 类型三处一致（invoke ↔ handle、send ↔ on、on/once ↔ webContents.send、
// 动态前缀通道表、以及 contextBridge.exposeInMainWorld('electron', ...) 与 Window.electron 顶层键双向对齐）。

const ROOT = path.resolve(__dirname, '../../../..');
const main = scanMainChannels(ROOT);
const mainPush = scanMainPushChannels(ROOT);
const preload = scanPreloadChannels(ROOT);
const preloadExposedKeys = scanPreloadExposedKeys(ROOT);
const electronTypeKeys = scanElectronTypeKeys(ROOT);
const dynamicTables = scanDynamicChannelTables(ROOT);
const isDynamic = (channel: string) => Object.keys(IPC_DYNAMIC_PREFIXES).some(prefix => channel.startsWith(prefix));

/** 收 webContents（不是 event）的判断函数。 */
const TAKES_WEB_CONTENTS = ['isTrustedMainWindowContents', 'isTrustedRemoteControlContents', 'isTrustedMainWindowRequest'];
/** 名字以 -request 结尾、但不是平台请求的通道。 */
const NOT_PLATFORM_REQUESTS: Record<string, string> = { 'transcode-fallback-request': '本地转码的回退，不连平台' };

describe('D605 IPC channels and who may call them', () => {
    it('finds the channels it guards, so the scan still matches something', () => {
        expect(main.length).toBeGreaterThan(100);
        expect(main.some(entry => entry.channel === 'obs-browser-source-get-status' && entry.guarded)).toBe(true);
        for (const name of Object.keys(GUARD_FACTORIES)) {
            expect(main.some(entry => entry.factory === name), `${name} 还在用，扫描认得出它`).toBe(true);
        }
    });

    it('registers every channel the main process handles, and only those', () => {
        const handled = new Set(main.map(entry => entry.channel));
        expect(main.filter(entry => !Object.hasOwn(IPC_CHANNELS, entry.channel)).map(entry => `${entry.file}:${entry.line} ${entry.channel}`), 'D605：新通道先在 dev/dedicatus/ipcChannels.mjs 登记信任级别').toEqual([]);
        expect(Object.keys(IPC_CHANNELS).filter(channel => !handled.has(channel)), 'D605：登记表里有已经不存在的通道').toEqual([]);
    });

    it('checks the sender of every first-party channel', () => {
        const unguarded = main.filter(entry => Object.hasOwn(IPC_CHANNELS, entry.channel) && IPC_CHANNELS[entry.channel].level === 'first-party' && !entry.guarded);
        expect(unguarded.map(entry => `${entry.file}:${entry.line} ${entry.channel}`), 'D605：第一方通道要经登记的守卫工厂（GUARD_FACTORIES），或第一条语句就校验 event.sender').toEqual([]);
    });

    it('keeps the guard factories checking the sender', () => {
        const broken = Object.entries(GUARD_FACTORIES)
            .filter(([, factory]) => !factory.check.test(readFileSync(path.join(ROOT, factory.file), 'utf8')))
            .map(([name, factory]) => `${factory.file} ${name}`);
        expect(broken, 'D605：守卫工厂不再校验来源了；改了写法就同步 scanIpc.mjs 的 GUARD_FACTORIES').toEqual([]);
    });

    // 2026-11-08 复核：any 通道之所以只有第一方窗口调得到，是因为带 preload 的两个窗口开不出别的窗口
    // （window.open、target="_blank"、中键点链接开出来的会继承 preload），也导航不到应用以外的页面
    it('keeps the two windows that load the preload from opening or navigating to other pages', () => {
        const text = readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
        const preloadWindows = text.match(/preload: path\.join\(__dirname, 'preload\.cjs'\)/g) ?? [];
        const isolated = text.match(/\bisolateFirstPartyWindow\(win\);/g) ?? [];
        expect(preloadWindows.length, 'D605：带 preload 的窗口数变了，新窗口也要过 isolateFirstPartyWindow').toBe(2);
        expect(isolated.length, 'D605：每个带 preload 的窗口建好后都要调 isolateFirstPartyWindow(win)').toBe(preloadWindows.length);
        const body = /function isolateFirstPartyWindow\(win\) \{[\s\S]*?\n\}/.exec(text)?.[0] ?? '';
        expect(body).toMatch(/setWindowOpenHandler\([\s\S]*action: 'deny'/);
        expect(body).toMatch(/'will-navigate'[\s\S]*preventDefault\(\)/);
    });

    it('lets no window but a first-party one send platform requests', () => {
        const open = Object.entries(IPC_CHANNELS)
            .filter(([channel, entry]) => /-request$/.test(channel) && !Object.hasOwn(NOT_PLATFORM_REQUESTS, channel) && entry.level === 'any');
        expect(open.map(([channel]) => channel), 'D605：平台请求通道不能是 any').toEqual([]);
    });

    it('passes each guard factory a check that takes what the factory hands it', () => {
        const wrong = main.filter(entry => {
            if (!entry.factory || !entry.isTrusted) return false;
            const takesWebContents = TAKES_WEB_CONTENTS.includes(entry.isTrusted);
            return GUARD_FACTORIES[entry.factory].trustedTakes === 'event' ? takesWebContents : !takesWebContents;
        });
        expect(wrong.map(entry => `${entry.file}:${entry.line} ${entry.factory} ← ${entry.isTrusted}`), 'D605：isTrusted 收的东西和工厂交给它的不一致（#874）').toEqual([]);
    });
});

describe('D605 scanner sees guards behind a local wrapper', () => {
    // #654：一组通道共用一个本地的 guarded(channel, handler)，里面交给 createSenderGuardedHandler。
    // 认不出的话这些通道算没守卫，作者照实登记成 first-party 反而过不了上面的检查。
    const dir = mkdtempSync(path.join(tmpdir(), 'd605-'));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(path.join(dir, 'electron'), { recursive: true });
    writeFileSync(path.join(dir, 'electron/backendIpc.cjs'), [
        "const { createSenderGuardedHandler } = require('./ipcAccessGuard.cjs');",
        'function register({ ipcMain, isTrustedSender }) {',
        '  const guarded = (channel, handler, onUntrusted) => createSenderGuardedHandler({',
        '    channel,',
        "    isTrusted: (event) => typeof isTrustedSender === 'function' && isTrustedSender(event),",
        '    handler,',
        '  });',
        "  ipcMain.handle('get-port', guarded('get-port', () => 1, () => null));",
        "  ipcMain.handle('restart', guarded('restart', (_event, reason) => reason));",
        "  ipcMain.handle('open', () => 2);",
        '}',
        '',
    ].join('\n'));

    it('counts the inline guards in use: a platform check or-ed with the sender check, an assertion, a ternary', () => {
        writeFileSync(path.join(dir, 'electron/inline.cjs'), [
            "ipcMain.handle('gpu', async (event) => {\n  if (process.platform !== 'win32' || !isTrustedMainWindowContents(event.sender)) {\n    return null;\n  }\n});",
            "ipcMain.handle('export', (event, filePath) => {\n  assertTrustedWriter(event);\n  return open(filePath);\n});",
            "ipcMain.handle('throttle', (event) => (\n  isTrustedMainWindowContents(event.sender) ? state() : { active: false }\n));",
            // && 连着的只在条件成立时才校验，不算
            "ipcMain.handle('half', (event) => {\n  if (dev && !isTrustedMainWindowContents(event.sender)) return null;\n});",
            '',
        ].join('\n'));
        const found = Object.fromEntries(scanMainChannels(dir).filter(entry => entry.file === 'electron/inline.cjs').map(entry => [entry.channel, entry.guarded]));
        expect(found).toEqual({ gpu: true, export: true, throttle: true, half: false });
    });

    it('counts a channel handed to the wrapper as guarded by the factory behind it', () => {
        const found = scanMainChannels(dir).filter(entry => entry.file === 'electron/backendIpc.cjs');
        expect(found.map(entry => [entry.channel, entry.guarded, entry.factory, entry.via ?? null])).toEqual([
            ['get-port', true, 'createSenderGuardedHandler', 'guarded'],
            ['restart', true, 'createSenderGuardedHandler', 'guarded'],
            ['open', false, null, null],
        ]);
    });
});

describe('D606 preload and the main process agree on the channels', () => {
    it('reads what preload calls, main pushes, dynamic tables, and bridge keys, so the scans still match something', () => {
        expect(preload.filter(entry => entry.kind === 'invoke').length).toBeGreaterThan(50);
        expect(preload.some(entry => entry.kind === 'send')).toBe(true);
        expect(preload.some(entry => entry.channel === 'perf-check-open')).toBe(true);
        const preloadPushChannels = new Set(preload.filter(entry => entry.kind === 'on' || entry.kind === 'once').map(entry => entry.channel));
        expect(preloadPushChannels.size).toBeGreaterThanOrEqual(50);
        expect(mainPush.length).toBeGreaterThan(30);
        expect(preloadExposedKeys.length).toBeGreaterThanOrEqual(181);
        expect(electronTypeKeys.length).toBeGreaterThanOrEqual(181);
    });

    it('handles every channel preload invokes or sends', () => {
        const handles = new Set(main.filter(entry => entry.kind.startsWith('handle')).map(entry => entry.channel));
        const listens = new Set(main.filter(entry => entry.kind === 'on' || entry.kind === 'once').map(entry => entry.channel));
        const missing = preload
            .filter(entry => !isDynamic(entry.channel))
            .filter(entry => (entry.kind === 'invoke' && !handles.has(entry.channel)) || (entry.kind === 'send' && !listens.has(entry.channel)))
            .map(entry => `electron/preload.cjs:${entry.line} ${entry.kind} ${entry.channel}`);
        expect(missing, 'D606：preload 调的通道主进程没有注册，运行时会报 No handler').toEqual([]);
    });

    it('matches every non-dynamic preload on/once listener with a main-process push channel bidirectionally', () => {
        const preloadListeners = preload.filter(entry => (entry.kind === 'on' || entry.kind === 'once') && !isDynamic(entry.channel));
        const mainPushes = mainPush.filter(entry => !isDynamic(entry.channel));
        const pushedSet = new Set(mainPushes.map(entry => entry.channel));
        const listenedSet = new Set(preloadListeners.map(entry => entry.channel));

        const missingInMain = preloadListeners
            .filter(entry => !pushedSet.has(entry.channel))
            .map(entry => `electron/preload.cjs:${entry.line} ${entry.kind} ${entry.channel}`);
        expect(missingInMain, 'D606：preload 监听了主进程从未推送的通道').toEqual([]);

        const missingInPreload = mainPushes
            .filter(entry => !listenedSet.has(entry.channel))
            .map(entry => `${entry.file}:${entry.line} send ${entry.channel}`);
        expect(missingInPreload, 'D606：主进程推送了 preload 未监听的通道').toEqual([]);
    });

    it('verifies every dynamic-prefix channel in preload against its explicit channel table', () => {
        const prefixes = Object.keys(IPC_DYNAMIC_PREFIXES);
        const missingTables = prefixes.filter(prefix => !Object.hasOwn(dynamicTables, prefix));
        expect(missingTables, 'D606：IPC_DYNAMIC_PREFIXES 中的动态前缀必须在 scanDynamicChannelTables 中解析通道表').toEqual([]);

        for (const prefix of prefixes) {
            const table = dynamicTables[prefix];
            const tableInvoke = new Set(table.invoke);
            const tablePush = new Set(table.push);

            const preloadInvoke = preload.filter(entry => entry.channel.startsWith(prefix) && (entry.kind === 'invoke' || entry.kind === 'send'));
            const preloadPush = preload.filter(entry => entry.channel.startsWith(prefix) && (entry.kind === 'on' || entry.kind === 'once'));
            const preloadInvokeSet = new Set(preloadInvoke.map(entry => entry.channel));
            const preloadPushSet = new Set(preloadPush.map(entry => entry.channel));

            const unknownInvoke = preloadInvoke
                .filter(entry => !tableInvoke.has(entry.channel))
                .map(entry => `electron/preload.cjs:${entry.line} ${entry.kind} ${entry.channel}`);
            expect(unknownInvoke, `D606：${prefix} 存在未在通道表（${table.sources.join(', ')}）登记的调用通道`).toEqual([]);

            const unusedInvoke = table.invoke.filter(channel => !preloadInvokeSet.has(channel));
            expect(unusedInvoke, `D606：${prefix} 通道表中的调用通道在 preload.cjs 中未被调用`).toEqual([]);

            const unknownPush = preloadPush
                .filter(entry => !tablePush.has(entry.channel))
                .map(entry => `electron/preload.cjs:${entry.line} ${entry.kind} ${entry.channel}`);
            expect(unknownPush, `D606：${prefix} 存在未在通道表（${table.sources.join(', ')}）登记的推送监听通道`).toEqual([]);

            const unusedPush = table.push.filter(channel => !preloadPushSet.has(channel));
            expect(unusedPush, `D606：${prefix} 通道表中的推送通道在 preload.cjs 中未被监听`).toEqual([]);
        }
    });

    it('keeps electron/preload.cjs exposed top-level keys and src/vite-env.d.ts Window.electron keys identical', () => {
        const preloadKeySet = new Set(preloadExposedKeys.map(entry => entry.key));
        const typeKeySet = new Set(electronTypeKeys.map(entry => entry.key));

        expect(preloadKeySet.size, 'D606：electron/preload.cjs 存在重复暴露的顶层键').toBe(preloadExposedKeys.length);
        expect(typeKeySet.size, 'D606：src/vite-env.d.ts Window.electron 存在重复声明的顶层键').toBe(electronTypeKeys.length);

        const missingInTypes = preloadExposedKeys
            .filter(entry => !typeKeySet.has(entry.key))
            .map(entry => `electron/preload.cjs:${entry.line} ${entry.key}`);
        expect(missingInTypes, 'D606：electron/preload.cjs 暴露的顶层键缺失于 src/vite-env.d.ts Window.electron').toEqual([]);

        const extraInTypes = electronTypeKeys
            .filter(entry => !preloadKeySet.has(entry.key))
            .map(entry => `src/vite-env.d.ts:${entry.line} ${entry.key}`);
        expect(extraInTypes, 'D606：src/vite-env.d.ts Window.electron 声明了 electron/preload.cjs 未暴露的顶层键').toEqual([]);

        expect([...preloadKeySet].sort()).toEqual([...typeKeySet].sort());
    });
});

describe('D606 scanner fixtures cover syntax boundaries and drift detection', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'd606-'));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    const writeFixture = (relPath: string, content: string) => {
        const fullPath = path.join(dir, relPath);
        mkdirSync(path.dirname(fullPath), { recursive: true });
        writeFileSync(fullPath, content);
    };

    it('handles multiline calls, comments, nested objects, optional properties, and catches drift', () => {
        writeFixture('electron/main.cjs', [
            "const CONST_PUSH = 'const-push-event';",
            'const forwardPush = (channel, payload) => {',
            '    // mainWindow.webContents.send(\'commented-push\', payload);',
            '    mainWindow.webContents.send(channel, payload);',
            '};',
            'function emitAll(mainWindow) {',
            '    /* mainWindow.webContents.send(\'block-commented-push\'); */',
            '    mainWindow.webContents.send(',
            "        'multiline-push-event',",
            '        { ok: true },',
            '    );',
            '    mainWindow.webContents.send(CONST_PUSH, 1);',
            "    forwardPush('helper-push-event', { ok: true });",
            "    mainWindow.webContents.send('orphan-main-push', null);",
            '}',
            '',
        ].join('\n'));

        writeFixture('electron/preload.cjs', [
            "const { contextBridge, ipcRenderer } = require('electron');",
            "contextBridge.exposeInMainWorld('electron', {",
            '    // commentedKey: () => {},',
            '    /* blockCommentedKey: true, */',
            '    nestedApi: {',
            '        innerOnly: () => ipcRenderer.invoke(\'folia-mods:list\'),',
            '        innerUnregistered: () => ipcRenderer.invoke(\'folia-mods:ghost\'),',
            '    },',
            '    onMultiline: (cb) => {',
            '        ipcRenderer.on(',
            "            'multiline-push-event',",
            '            cb,',
            '        );',
            '    },',
            "    onConst: (cb) => ipcRenderer.on('const-push-event', cb),",
            "    onHelper: (cb) => ipcRenderer.once('helper-push-event', cb),",
            "    onOrphan: (cb) => ipcRenderer.on('orphan-preload-on', cb),",
            "    // ipcRenderer.on('commented-preload-on', cb),",
            '    missingInType: () => true,',
            '});',
            '',
        ].join('\n'));

        writeFixture('src/vite-env.d.ts', [
            'declare global {',
            '  interface Window {',
            '    __OTHER__?: { ignored: boolean };',
            '  }',
            '  interface Window {',
            '    electron?: {',
            '      // commentedTypeKey?: string;',
            '      /* blockCommentedTypeKey?: number; */',
            '      readonly nestedApi?: {',
            '        innerOnly: () => Promise<Record<string, unknown>>;',
            '        innerUnregistered(): Promise<void>;',
            '      };',
            '      onMultiline?: (cb: () => void) => void;',
            '      onConst: (cb: () => void) => void;',
            '      onHelper?: (cb: () => void) => void;',
            '      onOrphan?: (cb: () => void) => void;',
            '      extraInType?: boolean;',
            '    };',
            '  }',
            '}',
            '',
        ].join('\n'));

        writeFixture('electron/modSystem/foliumShared.json', JSON.stringify({
            channels: {
                list: 'folia-mods:list',
                fStateChanged: 'folia-mods:state-changed',
            },
        }, null, 4));

        writeFixture('electron/hifi/hifiIpc.cjs', [
            "const INVOKE_CHANNELS = Object.freeze(['hifi:play']);",
            "const READ_RESULT_CHANNEL = 'hifi:read-result';",
            "const PUSH_CHANNELS = Object.freeze({ state: 'hifi:state' });",
            '',
        ].join('\n'));

        const fixtureMainPush = scanMainPushChannels(dir).map(entry => entry.channel).sort();
        expect(fixtureMainPush).toEqual([
            'const-push-event',
            'helper-push-event',
            'multiline-push-event',
            'orphan-main-push',
        ]);

        const fixturePreload = scanPreloadChannels(dir);
        const fixturePreloadOn = fixturePreload.filter(entry => entry.kind === 'on' || entry.kind === 'once').map(entry => entry.channel).sort();
        expect(fixturePreloadOn).toEqual([
            'const-push-event',
            'helper-push-event',
            'multiline-push-event',
            'orphan-preload-on',
        ]);

        // 孤立 on 通道与孤立主进程推送通道都能被准确捕获
        expect(fixturePreloadOn.filter(ch => !fixtureMainPush.includes(ch))).toEqual(['orphan-preload-on']);
        expect(fixtureMainPush.filter(ch => !fixturePreloadOn.includes(ch))).toEqual(['orphan-main-push']);

        // 顶层键扫描不混入嵌套键与注释键，且能准确捕获缺失键与多余键
        const fixturePreloadKeys = scanPreloadExposedKeys(dir).map(entry => entry.key);
        const fixtureTypeKeys = scanElectronTypeKeys(dir).map(entry => entry.key);
        expect(fixturePreloadKeys).toEqual(['nestedApi', 'onMultiline', 'onConst', 'onHelper', 'onOrphan', 'missingInType']);
        expect(fixtureTypeKeys).toEqual(['nestedApi', 'onMultiline', 'onConst', 'onHelper', 'onOrphan', 'extraInType']);
        expect(fixturePreloadKeys.filter(key => !fixtureTypeKeys.includes(key))).toEqual(['missingInType']);
        expect(fixtureTypeKeys.filter(key => !fixturePreloadKeys.includes(key))).toEqual(['extraInType']);

        // 动态通道表解析能准确捕获未登记动态通道
        const fixtureDynamic = scanDynamicChannelTables(dir);
        expect(fixtureDynamic['folia-mods:'].invoke).toEqual(['folia-mods:list']);
        expect(fixtureDynamic['folia-mods:'].push).toEqual(['folia-mods:state-changed']);
        expect(fixtureDynamic['hifi:'].invoke).toEqual(['hifi:play', 'hifi:read-result']);
        expect(fixtureDynamic['hifi:'].push).toEqual(['hifi:state']);

        const modInvokes = fixturePreload.filter(entry => entry.channel.startsWith('folia-mods:') && entry.kind === 'invoke').map(entry => entry.channel);
        expect(modInvokes.filter(ch => !fixtureDynamic['folia-mods:'].invoke.includes(ch))).toEqual(['folia-mods:ghost']);
    });
});
