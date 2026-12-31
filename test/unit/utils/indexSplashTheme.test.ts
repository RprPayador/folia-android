// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/utils/indexSplashTheme.test.ts
// 验证 index.html 首屏内联样式令牌与 <head> 首帧前同步主题脚本的全分支行为及受限存储降级。

const REPO_ROOT = path.resolve(__dirname, '../../..');
const INDEX_HTML_PATH = path.join(REPO_ROOT, 'index.html');
const INDEX_HTML = readFileSync(INDEX_HTML_PATH, 'utf8');

const extractHeadThemeScript = (): string => {
    const headMatch = INDEX_HTML.match(/<head>([\s\S]*?)<\/head>/i);
    if (!headMatch) {
        throw new Error('Failed to locate <head> in index.html');
    }
    const styleEndIndex = headMatch[1].lastIndexOf('</style>');
    if (styleEndIndex === -1) {
        throw new Error('Failed to locate </style> in index.html <head>');
    }
    const afterStyle = headMatch[1].slice(styleEndIndex + '</style>'.length);
    const scriptMatch = afterStyle.match(/<script>([\s\S]*?)<\/script>/i);
    if (!scriptMatch) {
        throw new Error('Failed to locate inline theme script after </style> in index.html <head>');
    }
    return scriptMatch[1];
};

type WindowWithSystemTheme = Window & {
    __foliaSystemTheme?: {
        mode?: 'light' | 'dark' | 'system';
        systemIsDaylight?: boolean;
        effectiveIsDaylight?: boolean;
    } | null;
};

describe('index.html splash styles and pre-render theme script', () => {
    const headThemeScript = extractHeadThemeScript();
    const originalMatchMedia = window.matchMedia;
    const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');

    const resetDom = () => {
        delete document.documentElement.dataset.appSplashTheme;
        document.head.innerHTML = '<meta name="theme-color" content="#09090b" />';
    };

    const mockMatchMedia = (isLight: boolean | null) => {
        if (isLight === null) {
            Object.defineProperty(window, 'matchMedia', {
                configurable: true,
                writable: true,
                value: undefined,
            });
            return;
        }
        Object.defineProperty(window, 'matchMedia', {
            configurable: true,
            writable: true,
            value: vi.fn().mockImplementation((query: string) => ({
                matches: query === '(prefers-color-scheme: light)' ? isLight : false,
                media: query,
            })),
        });
    };

    const runHeadScript = () => {
        const runner = new Function(headThemeScript);
        runner();
    };

    beforeEach(() => {
        resetDom();
        localStorage.clear();
        delete (window as WindowWithSystemTheme).__foliaSystemTheme;
        mockMatchMedia(false);
    });

    afterEach(() => {
        if (originalLocalStorageDescriptor) {
            Object.defineProperty(window, 'localStorage', originalLocalStorageDescriptor);
        }
        Object.defineProperty(window, 'matchMedia', {
            configurable: true,
            writable: true,
            value: originalMatchMedia,
        });
        delete (window as WindowWithSystemTheme).__foliaSystemTheme;
        resetDom();
        vi.restoreAllMocks();
    });

    it('defines light/dark CSS custom properties, explicit attribute overrides, brand colors, and OBS/Electron removal guard', () => {
        expect(INDEX_HTML).toContain('--app-splash-bg: #09090b;');
        expect(INDEX_HTML).toContain('--app-splash-neutral-block: #ffffff;');
        expect(INDEX_HTML).toContain('@media (prefers-color-scheme: light)');
        expect(INDEX_HTML).toContain('--app-splash-bg: #fafaf9;');
        expect(INDEX_HTML).toContain('--app-splash-neutral-block: #18181b;');
        expect(INDEX_HTML).toContain('html[data-app-splash-theme="light"]');
        expect(INDEX_HTML).toContain('html[data-app-splash-theme="dark"]');
        expect(INDEX_HTML).toContain('background-color: var(--app-splash-bg);');
        expect(INDEX_HTML).toContain('background-color: var(--app-splash-neutral-block);');
        // Brand primary colors must stay unchanged
        expect(INDEX_HTML).toContain('#f7c918');
        expect(INDEX_HTML).toContain('#e3342a');
        expect(INDEX_HTML).toContain('#1f5bc6');
        // OBS / Electron transparent window splash removal guard must stay intact
        expect(INDEX_HTML).toContain("params.get('obs') === '1' || window.location.pathname === '/obs' || params.get('splash') === '0'");
    });

    it('resolves light splash theme on first install when native __foliaSystemTheme is light', () => {
        mockMatchMedia(false);
        (window as WindowWithSystemTheme).__foliaSystemTheme = {
            mode: 'system',
            systemIsDaylight: true,
            effectiveIsDaylight: true,
        };

        runHeadScript();

        expect(document.documentElement.dataset.appSplashTheme).toBe('light');
        expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#fafaf9');
    });

    it('resolves dark splash theme on first install when native __foliaSystemTheme is dark', () => {
        mockMatchMedia(true);
        (window as WindowWithSystemTheme).__foliaSystemTheme = {
            mode: 'system',
            systemIsDaylight: false,
            effectiveIsDaylight: false,
        };

        runHeadScript();

        expect(document.documentElement.dataset.appSplashTheme).toBe('dark');
        expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#09090b');
    });

    it('resolves light splash theme on first install from prefers-color-scheme: light when __foliaSystemTheme is absent', () => {
        mockMatchMedia(true);

        runHeadScript();

        expect(document.documentElement.dataset.appSplashTheme).toBe('light');
        expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#fafaf9');
    });

    it('respects explicit persisted manual dark preference even under light OS and light native theme', () => {
        mockMatchMedia(true);
        localStorage.setItem('follow_system_theme', 'false');
        localStorage.setItem('default_theme_daylight', 'false');
        (window as WindowWithSystemTheme).__foliaSystemTheme = {
            mode: 'system',
            systemIsDaylight: true,
            effectiveIsDaylight: true,
        };

        runHeadScript();

        expect(document.documentElement.dataset.appSplashTheme).toBe('dark');
        expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#09090b');
    });

    it('respects legacy persisted default_theme_daylight=false without follow_system_theme key', () => {
        mockMatchMedia(true);
        localStorage.setItem('default_theme_daylight', 'false');

        runHeadScript();

        expect(document.documentElement.dataset.appSplashTheme).toBe('dark');
        expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#09090b');
    });

    it('respects persisted manual light preference under dark OS', () => {
        mockMatchMedia(false);
        localStorage.setItem('follow_system_theme', 'false');
        localStorage.setItem('default_theme_daylight', 'true');

        runHeadScript();

        expect(document.documentElement.dataset.appSplashTheme).toBe('light');
        expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#fafaf9');
    });

    it('follows system theme when follow_system_theme=true', () => {
        mockMatchMedia(false);
        localStorage.setItem('follow_system_theme', 'true');
        localStorage.setItem('default_theme_daylight', 'true');

        runHeadScript();

        expect(document.documentElement.dataset.appSplashTheme).toBe('dark');
        expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#09090b');
    });

    it('does not throw when localStorage throws SecurityError and falls back to media query or dark default', () => {
        Object.defineProperty(window, 'localStorage', {
            configurable: true,
            get() {
                throw new DOMException('storage denied', 'SecurityError');
            },
        });
        mockMatchMedia(true);

        expect(() => runHeadScript()).not.toThrow();
        expect(document.documentElement.dataset.appSplashTheme).toBe('light');
        expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#fafaf9');

        mockMatchMedia(null);
        expect(() => runHeadScript()).not.toThrow();
        expect(document.documentElement.dataset.appSplashTheme).toBe('dark');
        expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#09090b');
    });
});
