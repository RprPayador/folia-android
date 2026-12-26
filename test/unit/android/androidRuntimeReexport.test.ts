import { describe, expect, it } from 'vitest';
import * as androidRuntime from '../../../src/utils/androidRuntime';
import * as environment from '../../../src/utils/android/environment';
import * as memoryTrim from '../../../src/utils/android/memoryTrim';
import * as nativePlugin from '../../../src/utils/android/nativePlugin';
import * as viewport from '../../../src/utils/android/viewport';

// Ensures src/utils/androidRuntime.ts re-exports every runtime symbol from its 4 focused submodules.

describe('src/utils/androidRuntime barrel re-exports', () => {
    it('re-exports every symbol from environment, nativePlugin, memoryTrim, and viewport with referential equality', () => {
        const submodules: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
            ['environment', environment],
            ['nativePlugin', nativePlugin],
            ['memoryTrim', memoryTrim],
            ['viewport', viewport],
        ];

        const barrel = androidRuntime as Record<string, unknown>;
        const seenKeys = new Set<string>();

        for (const [moduleName, exportsObj] of submodules) {
            const keys = Object.keys(exportsObj);
            expect(keys.length, `${moduleName} should export at least one runtime symbol`).toBeGreaterThan(0);
            for (const key of keys) {
                expect(seenKeys.has(key), `duplicate export key ${key} across android submodules`).toBe(false);
                seenKeys.add(key);
                expect(barrel[key], `androidRuntime should re-export ${key} from ${moduleName}`).toBe(exportsObj[key]);
            }
        }
    });
});
