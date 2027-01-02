// @vitest-environment jsdom
import { deflateSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalLibrarySnapshot } from '@/types';
import type { AndroidLocalScanResult } from '@/utils/androidRuntime';
import * as bridgeFacade from '@/services/androidLocalMusicBridge';
import {
    buildSnapshotTreeFromScanResult,
    fetchAndroidSidecarLyric,
} from '@/services/androidLocalMusic/snapshotAndAssets';
import { MAX_ANDROID_LYRIC_FILE_BYTES } from '@/services/androidLocalMusic/types';
import { DOC_URI_1, DOC_URI_2, makeResponse, TREE_URI_A } from './androidLocalMusicTestHarness';

// Unit tests for Android snapshot tree FNV-1a parity, sidecar lyric decoding via shared lyricFileDecoding, and facade exports.

const KRC_KEY = new Uint8Array([64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105]);

function encryptKrc(text: string): Uint8Array {
    const compressed = new Uint8Array(deflateSync(Buffer.from(text, 'utf-8')));
    const encrypted = new Uint8Array(4 + compressed.length);
    encrypted.set([0x6b, 0x72, 0x63, 0x31]);
    compressed.forEach((value, index) => {
        encrypted[4 + index] = value ^ KRC_KEY[index % KRC_KEY.length];
    });
    return encrypted;
}

// "[ti:过火]\n[00:27.74]是否对你承诺了太多" saved by an old GBK tool.
const GBK_LRC = new Uint8Array([
    0x5b, 0x74, 0x69, 0x3a, 0xb9, 0xfd, 0xbb, 0xf0, 0x5d, 0x0a,
    0x5b, 0x30, 0x30, 0x3a, 0x32, 0x37, 0x2e, 0x37, 0x34, 0x5d,
    0xca, 0xc7, 0xb7, 0xf1, 0xb6, 0xd4, 0xc4, 0xe3, 0xb3, 0xd0, 0xc5, 0xb5, 0xc1, 0xcb, 0xcc, 0xab, 0xb6, 0xe0,
]);

describe('androidLocalMusic snapshotAndAssets', () => {
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        globalThis.fetch = originalFetch;
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
        vi.restoreAllMocks();
    });

    it('re-exports all 12 public bridge functions from androidLocalMusicBridge facade', () => {
        const expectedExports = [
            'buildSnapshotTreeFromScanResult',
            'cleanupAndroidLocalRootIfUnused',
            'cleanupAndroidLocalRootsIfUnused',
            'ensureAndroidLocalSongCoverAsset',
            'fetchAndroidLocalSongBlob',
            'getAndroidLocalRoots',
            'importAndroidLocalFolder',
            'probeAndroidLocalRootAccess',
            'reauthorizeAndroidLocalRoot',
            'releaseAndroidLocalRoot',
            'resolveAndroidLocalAudioUrl',
            'resolveAndroidRootTreeUri',
        ];
        expect(Object.keys(bridgeFacade).sort()).toEqual(expectedExports);
    });

    it('derives snapshot tree and FNV-1a hashes byte-for-byte identically to legacy files array', () => {
        const scanPayload: Pick<AndroidLocalScanResult, 'audioTracks' | 'lyrics' | 'covers'> = {
            audioTracks: [
                {
                    documentUri: DOC_URI_2,
                    fileName: '02.mp3',
                    folderName: 'Music/AlbumB',
                    relativePath: 'Music/AlbumB/02.mp3',
                    size: 2048,
                    lastModified: 1700000000200,
                    mimeType: 'audio/mpeg',
                    reused: false,
                    durationMs: 180000,
                    bitrate: 320000,
                    hasEmbeddedCover: false,
                },
                {
                    documentUri: DOC_URI_1,
                    fileName: '01.flac',
                    folderName: 'Music/AlbumA',
                    relativePath: 'Music/AlbumA/01.flac',
                    size: 4096,
                    lastModified: 1700000000100,
                    mimeType: 'audio/flac',
                    reused: true,
                    durationMs: 0,
                    bitrate: 0,
                    hasEmbeddedCover: true,
                },
            ],
            lyrics: [
                {
                    name: '01.t.lrc',
                    relativePath: 'Music/AlbumA/01.t.lrc',
                    kind: 'translationLyric',
                    size: 64,
                    lastModified: 1700000000102,
                    documentUri: `${TREE_URI_A}/document/01.t.lrc`,
                },
                {
                    name: '01.lrc',
                    relativePath: 'Music/AlbumA/01.lrc',
                    kind: 'lyric',
                    size: 128,
                    lastModified: 1700000000101,
                    documentUri: `${TREE_URI_A}/document/01.lrc`,
                },
            ],
            covers: [
                {
                    name: 'cover.jpg',
                    relativePath: 'Music/AlbumA/cover.jpg',
                    folderName: 'Music/AlbumA',
                    size: 8192,
                    lastModified: 1700000000103,
                    documentUri: `${TREE_URI_A}/document/cover.jpg`,
                    mimeType: 'image/jpeg',
                },
            ],
        };
        const ignoredFolderPaths = ['Music/IgnoredDir'];

        const legacyHashString = (input: string): string => {
            let hash = 2166136261;
            for (let index = 0; index < input.length; index += 1) {
                hash ^= input.charCodeAt(index);
                hash = Math.imul(hash, 16777619);
            }
            return (hash >>> 0).toString(16).padStart(8, '0');
        };
        const legacyFiles = [
            { name: 'cover.jpg', relativePath: 'Music/AlbumA/cover.jpg', kind: 'cover' as const, size: 8192, lastModified: 1700000000103 },
            { name: '01.flac', relativePath: 'Music/AlbumA/01.flac', kind: 'audio' as const, size: 4096, lastModified: 1700000000100 },
            { name: '01.lrc', relativePath: 'Music/AlbumA/01.lrc', kind: 'lyric' as const, size: 128, lastModified: 1700000000101 },
            { name: '01.t.lrc', relativePath: 'Music/AlbumA/01.t.lrc', kind: 'translationLyric' as const, size: 64, lastModified: 1700000000102 },
            { name: '02.mp3', relativePath: 'Music/AlbumB/02.mp3', kind: 'audio' as const, size: 2048, lastModified: 1700000000200 },
        ];
        const nodeMap = new Map<string, LocalLibrarySnapshot['tree']>();
        const legacyRoot: LocalLibrarySnapshot['tree'] = {
            name: 'Music',
            relativePath: 'Music',
            hash: '',
            files: [],
            children: [],
        };
        nodeMap.set('Music', legacyRoot);
        const ensureNode = (folderPath: string) => {
            const hit = nodeMap.get(folderPath);
            if (hit) return hit;
            const segments = folderPath.split('/').filter(Boolean);
            let cur = 'Music';
            let node = legacyRoot;
            for (let i = 1; i < segments.length; i += 1) {
                cur = `${cur}/${segments[i]}`;
                let child = nodeMap.get(cur);
                if (!child) {
                    child = { name: segments[i], relativePath: cur, hash: '', files: [], children: [] };
                    nodeMap.set(cur, child);
                    node.children.push(child);
                }
                node = child;
            }
            return node;
        };
        for (const ignored of ignoredFolderPaths) {
            ensureNode(ignored).ignored = true;
        }
        for (const f of legacyFiles) {
            const parent = f.relativePath.slice(0, f.relativePath.lastIndexOf('/'));
            ensureNode(parent).files.push({
                ...f,
                signature: `${f.relativePath}::${f.size}::${f.lastModified}`,
            });
        }
        const finalizeLegacy = (node: LocalLibrarySnapshot['tree']): LocalLibrarySnapshot['tree'] => {
            node.files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
            node.children.sort((a, b) => a.name.localeCompare(b.name));
            node.children = node.children.map(finalizeLegacy);
            const normalizedFiles = node.files
                .map(file => `${file.kind}:${file.relativePath}:${file.size}:${file.lastModified}`)
                .sort()
                .join('|');
            const normalizedChildren = node.children
                .map(child => `${child.relativePath}:${child.hash}`)
                .sort()
                .join('|');
            node.hash = node.ignored ? '' : legacyHashString(`${node.relativePath}__${normalizedFiles}__${normalizedChildren}`);
            return node;
        };

        const expectedTree = finalizeLegacy(legacyRoot);
        const actualTree = buildSnapshotTreeFromScanResult('Music', scanPayload, ignoredFolderPaths);

        expect(actualTree).toEqual(expectedTree);
        expect(actualTree.hash).toBe(expectedTree.hash);
    });

    describe('fetchAndroidSidecarLyric', () => {
        const lrcDocUri = `${TREE_URI_A}/document/01.lrc`;

        it('decodes UTF-8, UTF-8 BOM, UTF-16LE/BE BOM, GB18030, encrypted KRC, and normalizes CRLF/CR line endings', async () => {
            const utf8Text = '[00:01.00]第一行\r\n[00:02.00]第二行\r[00:03.00]第三行';
            globalThis.fetch = vi.fn(() => Promise.resolve(makeResponse(utf8Text))) as unknown as typeof fetch;
            expect(await fetchAndroidSidecarLyric(TREE_URI_A, lrcDocUri))
                .toBe('[00:01.00]第一行\n[00:02.00]第二行\n[00:03.00]第三行');

            const utf8Bom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('[00:01.00]你好')]);
            globalThis.fetch = vi.fn(() => Promise.resolve(makeResponse(utf8Bom))) as unknown as typeof fetch;
            expect(await fetchAndroidSidecarLyric(TREE_URI_A, lrcDocUri)).toBe('[00:01.00]你好');

            const utf16Text = '[00:01.00]过火';
            const utf16Le = new Uint8Array(2 + utf16Text.length * 2);
            utf16Le.set([0xff, 0xfe]);
            for (let i = 0; i < utf16Text.length; i += 1) {
                utf16Le[2 + i * 2] = utf16Text.charCodeAt(i) & 0xff;
                utf16Le[3 + i * 2] = utf16Text.charCodeAt(i) >> 8;
            }
            globalThis.fetch = vi.fn(() => Promise.resolve(makeResponse(utf16Le))) as unknown as typeof fetch;
            expect(await fetchAndroidSidecarLyric(TREE_URI_A, lrcDocUri)).toBe(utf16Text);

            const utf16Be = new Uint8Array(2 + utf16Text.length * 2);
            utf16Be.set([0xfe, 0xff]);
            for (let i = 0; i < utf16Text.length; i += 1) {
                utf16Be[2 + i * 2] = utf16Text.charCodeAt(i) >> 8;
                utf16Be[3 + i * 2] = utf16Text.charCodeAt(i) & 0xff;
            }
            globalThis.fetch = vi.fn(() => Promise.resolve(makeResponse(utf16Be))) as unknown as typeof fetch;
            expect(await fetchAndroidSidecarLyric(TREE_URI_A, lrcDocUri)).toBe(utf16Text);

            globalThis.fetch = vi.fn(() => Promise.resolve(makeResponse(GBK_LRC))) as unknown as typeof fetch;
            expect(await fetchAndroidSidecarLyric(TREE_URI_A, lrcDocUri))
                .toBe('[ti:过火]\n[00:27.74]是否对你承诺了太多');

            const krcPlain = '[27749,2650]<0,201,0>是<201,250,0>否\r\n[30400,1000]<0,500,0>过火';
            const krcBytes = encryptKrc(krcPlain);
            globalThis.fetch = vi.fn(() => Promise.resolve(makeResponse(krcBytes))) as unknown as typeof fetch;
            expect(await fetchAndroidSidecarLyric(TREE_URI_A, lrcDocUri))
                .toBe('[27749,2650]<0,201,0>是<201,250,0>否\n[30400,1000]<0,500,0>过火');
        });

        it('enforces the 1 MiB byte truncation cap and degrades cleanly on empty/error responses', async () => {
            const oversized = new Uint8Array(MAX_ANDROID_LYRIC_FILE_BYTES + 128);
            oversized.fill(0x61); // 'a'
            globalThis.fetch = vi.fn(() => Promise.resolve(makeResponse(oversized))) as unknown as typeof fetch;
            const decoded = await fetchAndroidSidecarLyric(TREE_URI_A, lrcDocUri);
            expect(decoded).toBeDefined();
            expect(decoded?.length).toBe(MAX_ANDROID_LYRIC_FILE_BYTES);

            globalThis.fetch = vi.fn(() => Promise.resolve(makeResponse(new Uint8Array()))) as unknown as typeof fetch;
            expect(await fetchAndroidSidecarLyric(TREE_URI_A, lrcDocUri)).toBeUndefined();

            globalThis.fetch = vi.fn(() => Promise.resolve(makeResponse('', false, 404))) as unknown as typeof fetch;
            expect(await fetchAndroidSidecarLyric(TREE_URI_A, lrcDocUri)).toBeUndefined();

            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            globalThis.fetch = vi.fn(() => Promise.reject(new Error('proxy offline'))) as unknown as typeof fetch;
            expect(await fetchAndroidSidecarLyric(TREE_URI_A, lrcDocUri)).toBeUndefined();
            expect(warnSpy).toHaveBeenCalledOnce();
        });
    });
});
