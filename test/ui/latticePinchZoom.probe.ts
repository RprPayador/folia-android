import { expect, test, type Page } from '@playwright/test';
import { APP_VERSION, GUIDE_VERSION_STORAGE_KEY } from '../helpers/appState';
import { waitForLatticeCameraSettled } from './helpers/probeWait';

// test/ui/latticePinchZoom.probe.ts
// Verifies two-finger pinch zoom, Ctrl+wheel zoom, single-finger pan continuity, and
// "Locate Playing Song" smooth reset back to default scale on port 4190 (1480x924 @ DSF 2).

const parseWorldTransform = (transform: string): { x: number; y: number; scale: number } | null => {
    const match = transform.match(/matrix\(([^,]+),\s*[^,]+,\s*[^,]+,\s*[^,]+,\s*([^,]+),\s*([^)]+)\)/);
    if (match) {
        return { scale: Number(match[1]), x: Number(match[2]), y: Number(match[3]) };
    }
    const t3d = transform.match(/translate(?:3d)?\(([-\d.]+)px,\s*([-\d.]+)px(?:,\s*[^)]+)?\)\s*scale\(([-\d.]+)\)/);
    if (t3d) {
        return { x: Number(t3d[1]), y: Number(t3d[2]), scale: Number(t3d[3]) };
    }
    return null;
};

const readWorldCamera = async (page: Page) => {
    const raw = await page.locator('.lattice-world').evaluate(el => (el as HTMLElement).style.transform || getComputedStyle(el).transform);
    const parsed = parseWorldTransform(raw);
    if (!parsed) throw new Error(`Unparseable .lattice-world transform: ${raw}`);
    return parsed;
};

async function openLatticeWithTracks(page: Page) {
    const port = process.env.FOLIA_PROBE_PORT || 4190;
    const tracks = Array.from({ length: 12 }, (_, idx) => ({
        id: 2001 + idx,
        name: `Zoom Song ${idx + 1}`,
        ar: [{ id: 700 + idx, name: `Zoom Artist ${idx + 1}` }],
        al: { id: 3000 + idx, name: `Zoom Album ${idx + 1}`, picUrl: `http://127.0.0.1:${port}/__zoom_cover__/${idx}.svg` },
        dt: 30_000,
        fee: 0,
        privilege: { id: 2001 + idx, st: 0, pl: 320000, dl: 320000, fee: 0 },
    }));

    await page.addInitScript(([version, guideKey]) => {
        localStorage.clear();
        localStorage.setItem('library_suite_prompt_seen', 'true');
        localStorage.setItem('folia_app_language', 'zh-CN');
        localStorage.setItem('open_player_on_launch', 'false');
        localStorage.setItem('static_mode', 'false');
        localStorage.setItem('lattice_auto_focus_on_song_change', 'true');
        localStorage.setItem('online_provider:netease:cookie', 'MUSIC_U=probe_mock_session_only');
        localStorage.setItem('netease_cookie', 'MUSIC_U=probe_mock_session_only');
        localStorage.setItem(guideKey, version);
    }, [APP_VERSION, GUIDE_VERSION_STORAGE_KEY]);

    await page.route('**/__zoom_cover__/**', route => route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="#6366f1"/></svg>',
    }));
    await page.route('**/__folia_source_api/netease/**', route => {
        const url = new URL(route.request().url());
        const ep = url.pathname.replace(/^\/__folia_source_api\/netease/, '');
        if (ep === '/login/status') {
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, data: { code: 200, account: { id: 99001 }, profile: { userId: 99001, nickname: 'ZoomUser' } } }) });
        }
        if (ep === '/user/account') {
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, account: { id: 99001 }, profile: { userId: 99001, nickname: 'ZoomUser' } }) });
        }
        if (ep === '/user/playlist') {
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, more: false, playlist: [{ id: 88002, name: 'Zoom Test Playlist', coverImgUrl: tracks[0].al.picUrl, trackCount: tracks.length, specialType: 5, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'ZoomUser' } }] }) });
        }
        if (ep === '/playlist/track/all') {
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, songs: tracks, privileges: tracks.map(t => t.privilege) }) });
        }
        if (ep === '/song/url/v1') {
            const id = Number(url.searchParams.get('id') || '2001');
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, data: [{ id, url: `http://127.0.0.1:${port}/__zoom_audio__/${id}.wav`, code: 200, level: 'exhigh' }] }) });
        }
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, data: [] }) });
    });
    await page.route('**/__zoom_audio__/**', route => {
        const dataSize = 30 * 8000 * 2;
        const buf = Buffer.alloc(44 + dataSize);
        buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataSize, 4); buf.write('WAVE', 8);
        buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
        buf.writeUInt16LE(1, 22); buf.writeUInt32LE(8000, 24); buf.writeUInt32LE(16000, 28);
        buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(dataSize, 40);
        return route.fulfill({ status: 200, contentType: 'audio/wav', body: buf });
    });

    await page.goto('/');
    await page.getByTestId('android-collection-card').first().click({ timeout: 20_000 });
    await page.getByTestId('android-collection-play-all').click({ timeout: 15_000 });
    const playerLatticeBtn = page.getByTestId('android-player-lattice-btn');
    const homeLatticeBtn = page.getByTestId('android-open-lattice-btn');
    await Promise.race([
        playerLatticeBtn.waitFor({ state: 'visible', timeout: 15_000 }).then(() => playerLatticeBtn.click()),
        homeLatticeBtn.waitFor({ state: 'visible', timeout: 15_000 }).then(() => homeLatticeBtn.click()),
    ]).catch(async () => {
        if (await playerLatticeBtn.isVisible()) await playerLatticeBtn.click();
        else await homeLatticeBtn.click();
    });
    await expect(page.locator('.lattice-poster.is-expanded.is-current')).toBeVisible({ timeout: 20_000 });
    await page.waitForFunction(() => {
        const el = document.querySelector('.lattice-field');
        return Boolean(el && Math.abs(el.getBoundingClientRect().left) < 1);
    }, { timeout: 5_000 });
    await waitForLatticeCameraSettled(page, { targetScale: 0.76 });
}

test('Lattice pinch-to-zoom, clamp, pan continuity, and locate-playing scale reset', async ({ page }) => {
    await page.setViewportSize({ width: 1480, height: 924 });
    await openLatticeWithTracks(page);

    const initial = await readWorldCamera(page);
    expect(initial.scale).toBeCloseTo(0.76, 2);

    // 1. Two-finger pinch OUT (spread apart) -> zoom in, anchored at midpoint (740, 462).
    const { beforeRaw, afterRaw, rectLeft, rectTop } = await page.locator('.lattice-field').evaluate((el) => {
        const world = el.querySelector('.lattice-world') as HTMLElement;
        const rect = el.getBoundingClientRect();
        const beforeRaw = world.style.transform;
        const send = (type: string, pointerId: number, clientX: number, clientY: number, isPrimary: boolean) => {
            el.dispatchEvent(new PointerEvent(type, {
                bubbles: true, cancelable: true, pointerId, pointerType: 'touch',
                isPrimary, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY,
            }));
        };
        send('pointerdown', 11, 640, 462, true);
        send('pointerdown', 12, 840, 462, false);
        send('pointermove', 11, 560, 462, true);
        send('pointermove', 12, 920, 462, false);
        send('pointerup', 12, 920, 462, false);
        send('pointerup', 11, 560, 462, true);
        return { beforeRaw, afterRaw: world.style.transform, rectLeft: rect.left, rectTop: rect.top };
    });
    const beforePinchIn = parseWorldTransform(beforeRaw)!;
    const afterPinchIn = parseWorldTransform(afterRaw)!;
    const anchor = { x: 740 - rectLeft, y: 462 - rectTop };
    const worldBefore = {
        x: (anchor.x - beforePinchIn.x) / beforePinchIn.scale,
        y: (anchor.y - beforePinchIn.y) / beforePinchIn.scale,
    };

    expect(afterPinchIn.scale).toBeGreaterThan(1.25);
    expect(afterPinchIn.scale).toBeLessThanOrEqual(1.6);
    // Midpoint world anchor must stay pinned within 2px (device-pixel snap tolerance).
    expect(Math.abs((afterPinchIn.x + worldBefore.x * afterPinchIn.scale) - anchor.x)).toBeLessThan(2);
    expect(Math.abs((afterPinchIn.y + worldBefore.y * afterPinchIn.scale) - anchor.y)).toBeLessThan(2);

    // 2. Single-finger drag still pans cleanly after pinch ends.
    const beforePan = await readWorldCamera(page);
    await page.locator('.lattice-field').evaluate((el) => {
        const send = (type: string, clientX: number, clientY: number) => {
            el.dispatchEvent(new PointerEvent(type, {
                bubbles: true, cancelable: true, pointerId: 21, pointerType: 'touch',
                isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY,
            }));
        };
        send('pointerdown', 300, 300);
        send('pointermove', 480, 390);
        send('pointerup', 480, 390);
    });
    const afterPan = await readWorldCamera(page);
    expect(afterPan.x - beforePan.x).toBeGreaterThan(100);
    expect(afterPan.y - beforePan.y).toBeGreaterThan(50);
    expect(afterPan.scale).toBeCloseTo(beforePan.scale, 3);

    // 3. Extreme pinch IN (collapse fingers) clamps cleanly at minScale = 0.38.
    await page.locator('.lattice-field').evaluate((el) => {
        const send = (type: string, pointerId: number, clientX: number, clientY: number, isPrimary: boolean) => {
            el.dispatchEvent(new PointerEvent(type, {
                bubbles: true, cancelable: true, pointerId, pointerType: 'touch',
                isPrimary, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY,
            }));
        };
        send('pointerdown', 31, 400, 462, true);
        send('pointerdown', 32, 1080, 462, false);
        send('pointermove', 31, 730, 462, true);
        send('pointermove', 32, 750, 462, false);
        send('pointerup', 32, 750, 462, false);
        send('pointerup', 31, 730, 462, true);
    });
    const clampedMin = await readWorldCamera(page);
    expect(clampedMin.scale).toBeCloseTo(0.38, 2);

    // 4. Ctrl + wheel zooms back up smoothly.
    await page.locator('.lattice-field').dispatchEvent('wheel', {
        deltaY: -240, deltaMode: 0, ctrlKey: true, clientX: 740, clientY: 462,
    });
    const afterWheel = await readWorldCamera(page);
    expect(afterWheel.scale).toBeGreaterThan(0.5);

    // 5. Click bottom-right "Locate Playing Song" button -> smoothly resets scale back to default (0.76)!
    const locateBtn = page.locator('button[aria-label*="定位"], button[title*="定位"], button[aria-label*="正在播放"], button[title*="正在播放"]').first();
    await expect(locateBtn).toBeVisible({ timeout: 5_000 });
    await locateBtn.click();
    await waitForLatticeCameraSettled(page, { targetScale: 0.76 });

    const afterLocate = await readWorldCamera(page);
    expect(afterLocate.scale).toBeCloseTo(0.76, 2);
});
