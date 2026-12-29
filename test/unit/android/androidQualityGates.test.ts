import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    MAX_LINT_BASELINE_ISSUES,
    evaluateLintBaseline,
    parseLintBaselineXml,
} from '../../../dev/android/checkLintBaseline.mjs';
import {
    parseMappingTxt,
    parseSeedsTxt,
    scanAndroidReflectiveSymbols,
    stripSourceComments,
    verifyR8BridgeSymbols,
} from '../../../dev/android/verifyReleaseApk.mjs';

// Verifies the Android Lint baseline ratchet script and R8 reflective bridge symbol verification logic.

const repoRoot = path.resolve(import.meta.dirname, '../../..');

describe('checkLintBaseline', () => {
    it('counts <issue> elements without miscounting the root <issues> tag', () => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<issues format="6" by="lint 8.13.0">
    <issue
        id="UseKtx"
        message="Use the KTX extension">
        <location file="Example.kt" line="10"/>
    </issue>
    <issue id="GradleDependency" message="Newer version available">
        <location file="build.gradle" line="20"/>
    </issue>
    <issue id="UseKtx" message="Another KTX suggestion"/>
</issues>`;

        const parsed = parseLintBaselineXml(xml);
        expect(parsed.total).toBe(3);
        expect(parsed.byId).toEqual({
            UseKtx: 2,
            GradleDependency: 1,
        });
    });

    it('matches the current android/app/lint-baseline.xml at or below the ratchet ceiling', () => {
        const baselinePath = path.join(repoRoot, 'android/app/lint-baseline.xml');
        const parsed = parseLintBaselineXml(fs.readFileSync(baselinePath, 'utf8'));
        expect(parsed.total).toBe(92);
        expect(parsed.total).toBeLessThanOrEqual(MAX_LINT_BASELINE_ISSUES);

        const evaluation = evaluateLintBaseline({
            current: parsed,
            maxIssues: MAX_LINT_BASELINE_ISSUES,
            base: parsed,
            baseRef: 'origin/main',
        });
        expect(evaluation.ok).toBe(true);
        expect(evaluation.violations).toEqual([]);
    });

    it('rejects exceeding the ceiling or growing relative to the base branch', () => {
        const base = { total: 90, byId: { UseKtx: 56, UnusedResources: 7 } };
        const grownWithinCeiling = { total: 91, byId: { UseKtx: 57, UnusedResources: 7 } };
        const overCeiling = { total: 93, byId: { UseKtx: 57, UnusedResources: 7 } };

        const netGrowthEval = evaluateLintBaseline({
            current: grownWithinCeiling,
            maxIssues: 92,
            base,
            baseRef: 'origin/main',
        });
        expect(netGrowthEval.ok).toBe(false);
        expect(netGrowthEval.violations[0]).toContain('grew by +1');
        expect(netGrowthEval.increasedIds).toEqual([{ id: 'UseKtx', previous: 56, current: 57, delta: 1 }]);

        const ceilingEval = evaluateLintBaseline({
            current: overCeiling,
            maxIssues: 92,
            base: null,
            baseRef: null,
        });
        expect(ceilingEval.ok).toBe(false);
        expect(ceilingEval.violations[0]).toContain('exceeding ceiling 92');
    });

    it('signals ratchet tightening when issue count drops below the ceiling', () => {
        const reduced = { total: 88, byId: { UseKtx: 52 } };
        const evaluation = evaluateLintBaseline({
            current: reduced,
            maxIssues: 92,
            base: { total: 92, byId: { UseKtx: 56 } },
            baseRef: 'origin/main',
        });
        expect(evaluation.ok).toBe(true);
        expect(evaluation.canTightenCeiling).toBe(true);
    });
});

describe('verifyReleaseApk R8 symbol contract', () => {
    it('strips line and block comments while preserving string literals', () => {
        const src = [
            '// @PluginMethod fun commentedOut()',
            '/* @JavascriptInterface fun blockCommented() */',
            'val url = "https://example.com//not-a-comment"',
            '@PluginMethod',
            'fun realMethod(call: PluginCall) {}',
        ].join('\n');

        const cleaned = stripSourceComments(src);
        expect(cleaned).not.toContain('commentedOut');
        expect(cleaned).not.toContain('blockCommented');
        expect(cleaned).toContain('https://example.com//not-a-comment');
        expect(cleaned).toContain('fun realMethod');
    });

    it('scans FoliaAndroidPlugin reflective entry points from real Android sources', () => {
        const scanned = scanAndroidReflectiveSymbols(path.join(repoRoot, 'android/app/src/main'));
        const folia = scanned.capacitorPlugins.find(
            plugin => plugin.className === 'top.izuna.foliamajor.android.FoliaAndroidPlugin',
        );
        expect(folia).toBeDefined();
        expect(folia?.pluginMethods.length).toBeGreaterThanOrEqual(53);
        expect(folia?.activityCallbacks).toEqual(
            expect.arrayContaining(['handleExportFileResult', 'handlePickLocalDirectoryResult']),
        );
    });

    it('passes when all reflective classes, constructors, and methods are retained without renaming', () => {
        const scannedSymbols = {
            capacitorPlugins: [
                {
                    className: 'top.izuna.foliamajor.android.FoliaAndroidPlugin',
                    simpleName: 'FoliaAndroidPlugin',
                    filePath: 'FoliaAndroidPlugin.kt',
                    pluginMethods: ['updateMediaState', 'scanLocalDirectory'],
                    activityCallbacks: ['handleExportFileResult'],
                    permissionCallbacks: ['handleAudioPermission'],
                },
            ],
            jsInterfaces: [
                {
                    className: 'top.izuna.foliamajor.android.CustomJsBridge',
                    simpleName: 'CustomJsBridge',
                    filePath: 'CustomJsBridge.kt',
                    methods: ['pingNative'],
                },
            ],
        };

        const seedsText = [
            'top.izuna.foliamajor.android.FoliaAndroidPlugin',
            'top.izuna.foliamajor.android.FoliaAndroidPlugin: FoliaAndroidPlugin()',
            'top.izuna.foliamajor.android.FoliaAndroidPlugin: void updateMediaState(com.getcapacitor.PluginCall)',
            'top.izuna.foliamajor.android.FoliaAndroidPlugin: void scanLocalDirectory(com.getcapacitor.PluginCall)',
            'top.izuna.foliamajor.android.FoliaAndroidPlugin: void handleExportFileResult(com.getcapacitor.PluginCall,androidx.activity.result.ActivityResult)',
            'top.izuna.foliamajor.android.FoliaAndroidPlugin: void handleAudioPermission(com.getcapacitor.PluginCall)',
            'com.getcapacitor.MessageHandler: void postMessage(java.lang.String)',
            'top.izuna.foliamajor.android.CustomJsBridge: void pingNative(java.lang.String)',
        ].join('\n');

        const mappingText = [
            'top.izuna.foliamajor.android.FoliaAndroidPlugin -> top.izuna.foliamajor.android.FoliaAndroidPlugin:',
            '    1:2:void updateMediaState(com.getcapacitor.PluginCall):692:692 -> updateMediaState',
            '    1:2:void handleExportFileResult(com.getcapacitor.PluginCall,androidx.activity.result.ActivityResult):786:786 -> handleExportFileResult',
            'com.getcapacitor.MessageHandler -> com.getcapacitor.b0:',
            '    1:8:void postMessage(java.lang.String):54:54 -> postMessage',
            'top.izuna.foliamajor.android.CustomJsBridge -> top.izuna.foliamajor.android.a:',
            '    1:4:void pingNative(java.lang.String):10:10 -> pingNative',
        ].join('\n');

        const result = verifyR8BridgeSymbols({ seedsText, mappingText, scannedSymbols });
        expect(result.ok).toBe(true);
        expect(result.errors).toEqual([]);
        expect(result.summary).toEqual({
            pluginClasses: 1,
            pluginMethods: 2,
            activityCallbacks: 1,
            permissionCallbacks: 1,
            jsInterfaceMethods: 2,
        });
    });

    it('detects missing seeds, missing constructors, and renamed classes or methods', () => {
        const scannedSymbols = {
            capacitorPlugins: [
                {
                    className: 'top.izuna.foliamajor.android.FoliaAndroidPlugin',
                    simpleName: 'FoliaAndroidPlugin',
                    filePath: 'FoliaAndroidPlugin.kt',
                    pluginMethods: ['updateMediaState', 'missingMethod'],
                    activityCallbacks: ['handleExportFileResult'],
                    permissionCallbacks: [],
                },
            ],
            jsInterfaces: [],
        };

        const seedsText = [
            'top.izuna.foliamajor.android.FoliaAndroidPlugin',
            'top.izuna.foliamajor.android.FoliaAndroidPlugin: void updateMediaState(com.getcapacitor.PluginCall)',
            'top.izuna.foliamajor.android.FoliaAndroidPlugin: void handleExportFileResult(com.getcapacitor.PluginCall,androidx.activity.result.ActivityResult)',
            'com.getcapacitor.MessageHandler: void postMessage(java.lang.String)',
        ].join('\n');

        const mappingText = [
            'top.izuna.foliamajor.android.FoliaAndroidPlugin -> top.izuna.foliamajor.android.x:',
            '    1:2:void updateMediaState(com.getcapacitor.PluginCall):692:692 -> a',
            'com.getcapacitor.MessageHandler -> com.getcapacitor.b0:',
            '    1:8:void postMessage(java.lang.String):54:54 -> z',
        ].join('\n');

        const result = verifyR8BridgeSymbols({ seedsText, mappingText, scannedSymbols });
        expect(result.ok).toBe(false);
        expect(result.errors).toEqual(
            expect.arrayContaining([
                expect.stringContaining('@CapacitorPlugin class was renamed in mapping.txt'),
                expect.stringContaining('Missing no-arg constructor in seeds.txt'),
                expect.stringContaining('@PluginMethod method renamed in mapping.txt: top.izuna.foliamajor.android.FoliaAndroidPlugin#updateMediaState -> a'),
                expect.stringContaining('Missing @PluginMethod method in seeds.txt: top.izuna.foliamajor.android.FoliaAndroidPlugin#missingMethod'),
                expect.stringContaining('@JavascriptInterface method renamed in mapping.txt: com.getcapacitor.MessageHandler#postMessage -> z'),
            ]),
        );
    });

    it('parses seeds.txt and mapping.txt cleanly for temporary synthetic @JavascriptInterface Kotlin files', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folia-r8-scan-'));
        try {
            fs.writeFileSync(
                path.join(tmpDir, 'BridgeSample.kt'),
                `package top.izuna.example\nclass BridgeSample {\n    @JavascriptInterface\n    fun notifyWeb(payload: String) {}\n}\n`,
                'utf8',
            );
            const scanned = scanAndroidReflectiveSymbols(tmpDir);
            expect(scanned.jsInterfaces).toHaveLength(1);
            expect(scanned.jsInterfaces[0].className).toBe('top.izuna.example.BridgeSample');
            expect(scanned.jsInterfaces[0].methods).toEqual(['notifyWeb']);

            const seeds = parseSeedsTxt('top.izuna.example.BridgeSample: void notifyWeb(java.lang.String)\n');
            expect(seeds.methodNamesByClass.get('top.izuna.example.BridgeSample')?.has('notifyWeb')).toBe(true);

            const mapping = parseMappingTxt(
                'top.izuna.example.BridgeSample -> a.b:\n    1:2:void notifyWeb(java.lang.String):4:4 -> notifyWeb\n',
            );
            expect(mapping.methodMappingsByClass.get('top.izuna.example.BridgeSample')?.get('notifyWeb')?.has('notifyWeb')).toBe(true);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
