import { describe, expect, it } from 'vitest';
import { LEGACY_BEAT_LIST_EFFECT_IDS } from '@/services/beatFx/beatEffects';
import { buildThemeBucketSummaries, getThemeBucketId } from '@/services/sync/syncMerkle';
import {
    parseSyncRemoteState,
    parseSyncLibraryExportBundle,
    parseSyncThemeManifest,
    parseSyncedSettingsRecord,
    parseSyncedThemeRecord,
    parseSyncedThemeRecords,
} from '@/services/sync/syncSchema';
import { DEFAULT_SMART_BEAT_SETTINGS } from '@/types';

// test/unit/sync/syncSchema.test.ts
// Guards sync schema parsing against malformed sync server responses.

describe('sync schema parsing', () => {
    it('keeps only valid synced visual settings fields', () => {
        const record = parseSyncedSettingsRecord({
            schemaVersion: 1,
            updatedAt: '2026-07-08T00:00:00.000Z',
            data: {
                followSystemTheme: true,
                visualizerMode: 'classic',
                visualizerBackgroundMode: 'bad',
                backgroundOpacity: Number.NaN,
                visualizerOpacity: 0.7,
                hidePlayerTranslationSubtitle: 'false',
                showSubtitleTranslation: true,
                subtitleContentMode: 'romanization',
                subtitleOverlayLayout: 'current+romanization',
                subtitleOverlayBackground: true,
                subtitleUpcomingLyricsBlur: false,
                lyricsFontStyle: 'fantasy',
                lyricsFontWeight: 650,
                subtitleFontStyle: 'serif',
                subtitleFontWeight: null,
                lyricsFontFallbackFamilies: ['Inter', 'Arial'],
                subtitleFontFallbackFamilies: ['Noto Sans'],
                visualizerTunings: {
                    diorama: { cameraSpeed: 1.2 },
                },
                homeLayoutStyle: 'desktop',
                grid3dCardStyle: 'image',
            },
        });

        expect(record?.data).toEqual({
            followSystemTheme: true,
            visualizerMode: 'classic',
            visualizerOpacity: 0.7,
            showSubtitleTranslation: true,
            subtitleContentMode: 'romanization',
            subtitleOverlayLayout: 'current+romanization',
            subtitleOverlayBackground: true,
            subtitleUpcomingLyricsBlur: false,
            subtitleFontStyle: 'serif',
            lyricsFontWeight: 650,
            subtitleFontWeight: null,
            lyricsFontFallbackFamilies: ['Inter', 'Arial'],
            subtitleFontFallbackFamilies: ['Noto Sans'],
            visualizerTunings: {
                diorama: { cameraSpeed: 1.2 },
            },
            grid3dCardStyle: 'image',
        });
    });

    it('accepts the dual-row subtitle content mode and rejects unknown ones', () => {
        const parse = (subtitleContentMode: string) => parseSyncedSettingsRecord({
            schemaVersion: 1,
            updatedAt: '2026-07-08T00:00:00.000Z',
            data: { subtitleContentMode },
        })?.data.subtitleContentMode;

        expect(parse('both')).toBe('both');
        expect(parse('triple')).toBeUndefined();
    });

    it('accepts bottom subtitle row layouts and drops anything else', () => {
        const parse = (subtitleOverlayLayout: unknown) => parseSyncedSettingsRecord({
            schemaVersion: 1,
            updatedAt: '2026-10-28T00:00:00.000Z',
            data: { subtitleOverlayLayout },
        })?.data.subtitleOverlayLayout;

        expect(parse('current+romanization+translation')).toBe('current+romanization+translation');
        expect(parse('translation')).toBe('translation');
        expect(parse('next')).toBeUndefined();
        expect(parse('current+next+next+next')).toBeUndefined();
        expect(parse(3)).toBeUndefined();
    });

    it('migrates the deprecated carousel home layout to grid', () => {
        const record = parseSyncedSettingsRecord({
            schemaVersion: 1,
            updatedAt: '2026-07-08T00:00:00.000Z',
            data: {
                homeLayoutStyle: 'carousel',
            },
        });

        expect(record?.data.homeLayoutStyle).toBe('grid');
    });

    it('accepts the Nomand background mode and tuning', () => {
        const record = parseSyncedSettingsRecord({
            schemaVersion: 1,
            updatedAt: '2026-07-08T00:00:00.000Z',
            data: {
                visualizerBackgroundMode: 'nomand',
                nomandBackgroundTuning: {
                    imageSource: 'cover-derived',
                    ditheringType: '8x8',
                    size: 2,
                    colorSteps: 2,
                    overlayEnabled: true,
                    overlayOpacity: 0.35,
                },
            },
        });

        expect(record?.data.visualizerBackgroundMode).toBe('nomand');
        expect(record?.data.nomandBackgroundTuning).toEqual({
            imageSource: 'cover-derived',
            ditheringType: '8x8',
            size: 2,
            colorSteps: 2,
            overlayEnabled: true,
            overlayOpacity: 0.35,
        });
    });

    it('accepts the Latent background mode and tuning', () => {
        const latentBackgroundTuning = {
            displayMode: 'both',
            dynamicOnlyInPlayer: true,
            ditheringSpeed: 0.35,
            ditheringAudioSpeed: 2,
            ditheringSize: 2.5,
            ditheringOpacity: 0.55,
            meshSpeed: 0.3,
            meshAudioSpeed: 2,
            meshDistortion: 0.8,
            meshSwirl: 0.1,
            overlayEnabled: true,
            overlayOpacity: 0.35,
        };
        const record = parseSyncedSettingsRecord({
            schemaVersion: 1,
            updatedAt: '2026-07-08T00:00:00.000Z',
            data: {
                visualizerBackgroundMode: 'latent',
                latentBackgroundTuning,
            },
        });

        expect(record?.data.visualizerBackgroundMode).toBe('latent');
        expect(record?.data.latentBackgroundTuning).toEqual(latentBackgroundTuning);
    });

    it('preserves valid smartBeat settings and sanitizes malformed or legacy payloads', () => {
        const validRecord = parseSyncedSettingsRecord({
            schemaVersion: 1,
            updatedAt: '2026-07-08T00:00:00.000Z',
            data: {
                smartBeat: {
                    mode: 'cached',
                    enabled: false,
                    effects: {
                        'classic.pulse': { on: true, strength: 1.4, parts: { bg: 0.75 } },
                    },
                },
            },
        });
        expect(validRecord?.data.smartBeat).toEqual({
            mode: 'cached',
            enabled: false,
            effects: {
                'classic.pulse': { on: true, strength: 1.4, parts: { bg: 0.75 } },
            },
        });

        const sanitizedRecord = parseSyncedSettingsRecord({
            schemaVersion: 1,
            updatedAt: '2026-07-08T00:00:00.000Z',
            data: {
                smartBeat: {
                    mode: 'invalid-mode',
                    extraInjectedField: 'drop-me',
                    effects: {
                        'classic.pulse': { on: false, strength: 99, parts: { bg: -5, 'bad.part': 1 } },
                        'bad_id_without_dot': { on: true, strength: 1 },
                        'a.b.c': { on: true, strength: 1 },
                    },
                },
            },
        });
        expect(sanitizedRecord?.data.smartBeat).toEqual({
            mode: DEFAULT_SMART_BEAT_SETTINGS.mode,
            enabled: DEFAULT_SMART_BEAT_SETTINGS.mode === 'on',
            effects: {
                'classic.pulse': { on: false, strength: 2, parts: { bg: 0 } },
            },
        });

        const legacyRecord = parseSyncedSettingsRecord({
            schemaVersion: 1,
            updatedAt: '2026-07-08T00:00:00.000Z',
            data: {
                smartBeat: {
                    enabled: true,
                    beatIntensity: 1.2,
                    downbeatIntensity: 1.6,
                },
            },
        });
        const expectedLegacyEffects = Object.fromEntries(
            LEGACY_BEAT_LIST_EFFECT_IDS.map(id => [id, { on: true, strength: 1.4 }]),
        );
        expect(legacyRecord?.data.smartBeat).toEqual({
            mode: 'on',
            enabled: true,
            effects: expectedLegacyEffects,
        });

        for (const nonRecord of [null, true, 'on', 42, []]) {
            const ignored = parseSyncedSettingsRecord({
                schemaVersion: 1,
                updatedAt: '2026-07-08T00:00:00.000Z',
                data: { smartBeat: nonRecord },
            });
            expect(ignored?.data.smartBeat).toBeUndefined();
        }
    });

    it('preserves sanitized smartBeat settings inside sync library export bundles', () => {
        const exportedAt = '2026-07-08T00:00:00.000Z';
        const bundle = parseSyncLibraryExportBundle({
            kind: 'folia-sync-export',
            schemaVersion: 1,
            exportedAt,
            settings: {
                schemaVersion: 1,
                updatedAt: exportedAt,
                data: {
                    smartBeat: {
                        mode: 'on',
                        effects: {
                            'sonnet.lensTear': { on: true, strength: 1.8 },
                            'invalid': { on: true, strength: 1 },
                        },
                    },
                },
            },
            themes: [],
        });

        expect(bundle?.settings?.data.smartBeat).toEqual({
            mode: 'on',
            enabled: true,
            effects: {
                'sonnet.lensTear': { on: true, strength: 1.8 },
            },
        });
    });

    it('parses theme records and normalizes invalid sources', () => {
        const record = parseSyncedThemeRecord({
            fingerprint: 'netease:id:123',
            updatedAt: '2026-07-08T00:00:00.000Z',
            source: 'unknown',
            theme: {
                light: { name: 'Light', backgroundColor: '#fff', primaryColor: '#111', secondaryColor: '#333', accentColor: '#555', fontStyle: 'sans', animationIntensity: 'normal' },
                dark: { name: 'Dark', backgroundColor: '#111', primaryColor: '#fff', secondaryColor: '#ddd', accentColor: '#aaa', fontStyle: 'sans', animationIntensity: 'normal' },
            },
        });

        expect(record?.fingerprint).toBe('netease:id:123');
        expect(record?.source).toBe('manual');
    });

    it('skips invalid theme records in arrays', () => {
        expect(parseSyncedThemeRecords([
            { fingerprint: '', updatedAt: '2026-07-08T00:00:00.000Z' },
            { fingerprint: 'netease:id:123', updatedAt: 'bad' },
        ])).toEqual([]);
    });

    it('validates every nested record in sync library exports', () => {
        const exportedAt = '2026-07-08T00:00:00.000Z';
        const bundle = parseSyncLibraryExportBundle({
            kind: 'folia-sync-export',
            schemaVersion: 1,
            exportedAt,
            settings: null,
            themes: [{
                fingerprint: 'netease:id:123',
                updatedAt: exportedAt,
                source: 'manual',
                theme: {
                    light: { name: 'Light', backgroundColor: '#fff', primaryColor: '#111', secondaryColor: '#333', accentColor: '#555', fontStyle: 'sans', animationIntensity: 'normal' },
                    dark: { name: 'Dark', backgroundColor: '#111', primaryColor: '#fff', secondaryColor: '#ddd', accentColor: '#aaa', fontStyle: 'sans', animationIntensity: 'normal' },
                },
            }],
        });

        expect(bundle?.themes).toHaveLength(1);
        expect(bundle?.themes[0].fingerprint).toBe('netease:id:123');
    });

    it('deduplicates duplicate theme fingerprints in sync library exports by newer updatedAt', () => {
        const exportedAt = '2026-07-08T00:00:00.000Z';
        const makeTheme = (primaryColor: string) => ({
            light: { name: 'Light', backgroundColor: '#fff', primaryColor, secondaryColor: '#333', accentColor: '#555', fontStyle: 'sans', animationIntensity: 'normal' },
            dark: { name: 'Dark', backgroundColor: '#111', primaryColor: '#fff', secondaryColor: '#ddd', accentColor: '#aaa', fontStyle: 'sans', animationIntensity: 'normal' },
        });
        const bundle = parseSyncLibraryExportBundle({
            kind: 'folia-sync-export',
            schemaVersion: 1,
            exportedAt,
            settings: null,
            themes: [
                {
                    fingerprint: 'netease:id:1',
                    updatedAt: '2026-07-08T02:00:00.000Z',
                    source: 'edited',
                    theme: makeTheme('#222222'),
                },
                {
                    fingerprint: 'netease:id:1',
                    updatedAt: '2026-07-08T01:00:00.000Z',
                    source: 'auto',
                    theme: makeTheme('#111111'),
                },
                {
                    fingerprint: 'netease:id:2',
                    updatedAt: '2026-07-08T01:00:00.000Z',
                    source: 'auto',
                    theme: makeTheme('#333333'),
                },
                {
                    fingerprint: 'netease:id:2',
                    updatedAt: '2026-07-08T03:00:00.000Z',
                    source: 'manual',
                    theme: makeTheme('#444444'),
                },
                {
                    fingerprint: 'netease:id:3',
                    updatedAt: '2026-07-08T04:00:00.000Z',
                    source: 'auto',
                    theme: makeTheme('#555555'),
                },
                {
                    fingerprint: 'netease:id:3',
                    updatedAt: '2026-07-08T04:00:00.000Z',
                    source: 'edited',
                    theme: makeTheme('#666666'),
                },
            ],
        });

        expect(bundle?.themes).toHaveLength(3);
        expect(bundle?.themes.map(theme => ({
            fingerprint: theme.fingerprint,
            updatedAt: theme.updatedAt,
            source: theme.source,
            primaryColor: theme.theme.light.primaryColor,
        }))).toEqual([
            {
                fingerprint: 'netease:id:1',
                updatedAt: '2026-07-08T02:00:00.000Z',
                source: 'edited',
                primaryColor: '#222222',
            },
            {
                fingerprint: 'netease:id:2',
                updatedAt: '2026-07-08T03:00:00.000Z',
                source: 'manual',
                primaryColor: '#444444',
            },
            {
                fingerprint: 'netease:id:3',
                updatedAt: '2026-07-08T04:00:00.000Z',
                source: 'edited',
                primaryColor: '#666666',
            },
        ]);
    });

    it('rejects sync library exports with malformed nested records', () => {
        const baseBundle = {
            kind: 'folia-sync-export',
            schemaVersion: 1,
            exportedAt: '2026-07-08T00:00:00.000Z',
            settings: null,
        };

        expect(parseSyncLibraryExportBundle({
            ...baseBundle,
            themes: [{ fingerprint: 'netease:id:123', updatedAt: '2026-07-08T00:00:00.000Z' }],
        })).toBeNull();
        expect(parseSyncLibraryExportBundle({
            ...baseBundle,
            settings: {},
            themes: [],
        })).toBeNull();
    });

    it('parses remote state watermarks', () => {
        expect(parseSyncRemoteState({
            schemaVersion: 1,
            settingsUpdatedAt: '2026-07-08T00:00:00.000Z',
            themesUpdatedAt: '2026-07-08T01:00:00.000Z',
            themeCount: 12.8,
        })).toEqual({
            schemaVersion: 1,
            settingsUpdatedAt: '2026-07-08T00:00:00.000Z',
            themesUpdatedAt: '2026-07-08T01:00:00.000Z',
            themeCount: 12,
        });
    });

    it('rejects malformed remote state watermarks', () => {
        expect(parseSyncRemoteState({
            schemaVersion: 1,
            settingsUpdatedAt: 'bad',
            themesUpdatedAt: null,
            themeCount: 1,
        })).toBeNull();
    });

    it('parses theme bucket manifests', () => {
        expect(parseSyncThemeManifest({
            schemaVersion: 1,
            bucketCount: 256,
            buckets: [{
                bucketId: 7,
                count: 2,
                hash: '12345',
                updatedAt: '2026-07-08T00:00:00.000Z',
            }],
        })?.buckets[0]).toEqual({
            bucketId: 7,
            count: 2,
            hash: '12345',
            updatedAt: '2026-07-08T00:00:00.000Z',
        });
    });

    it('builds deterministic theme bucket summaries', () => {
        const records = [
            { fingerprint: 'netease:id:123', updatedAt: '2026-07-08T00:00:00.000Z' },
            { fingerprint: 'netease:id:456', updatedAt: '2026-07-08T01:00:00.000Z' },
        ];
        const buckets = buildThemeBucketSummaries([...records].reverse());
        const firstBucketId = getThemeBucketId(records[0].fingerprint);

        expect(buckets[firstBucketId].count).toBeGreaterThanOrEqual(1);
        expect(buildThemeBucketSummaries(records)).toEqual(buckets);
    });
});
