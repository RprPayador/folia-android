'use strict';

const fs = require('fs');
const path = require('path');

// electron/alphaExport/approvedFfmpegPath.cjs
// Main-process-only store for the user-chosen transparent video export ffmpeg binary path.
// Kept outside the shared electron-store so save-settings IPC cannot approve an arbitrary binary.

const APPROVED_PATH_SEGMENTS = Object.freeze(['alpha-export', 'approved-ffmpeg-path.json']);
/**
 * Legacy electron-store key previously used for the manual ffmpeg path.
 * No longer read or migrated because save-settings could write to it; save-settings now rejects it.
 */
const LEGACY_MANUAL_PATH_SETTING_KEY = 'video_export_ffmpeg_path';

/** Returns true when a setting key is reserved for the main-only export ffmpeg store. */
const isReservedExportFfmpegSettingKey = (key) => key === LEGACY_MANUAL_PATH_SETTING_KEY;

/**
 * Main-only path store under userData: get() returns null when absent and throws on corrupt JSON;
 * set(null) removes the file; set(string) atomically writes via a temporary file.
 */
const createApprovedFfmpegPathStore = ({ getUserDataPath, fsModule = fs, pathModule = path } = {}) => {
    if (typeof getUserDataPath !== 'function') {
        throw new TypeError('Export ffmpeg approved path store needs getUserDataPath');
    }
    const filePath = () => pathModule.join(getUserDataPath(), ...APPROVED_PATH_SEGMENTS);

    const get = () => {
        let text;
        try {
            text = fsModule.readFileSync(filePath(), 'utf8');
        } catch (error) {
            if (error && error.code === 'ENOENT') return null;
            throw error;
        }
        const parsed = JSON.parse(text);
        return parsed && typeof parsed.path === 'string' && parsed.path.trim() ? parsed.path.trim() : null;
    };

    const set = (value) => {
        const target = filePath();
        if (value === null) {
            fsModule.rmSync(target, { force: true });
            return;
        }
        if (typeof value !== 'string') {
            throw new TypeError('Export ffmpeg approved path must be a string or null');
        }
        fsModule.mkdirSync(pathModule.dirname(target), { recursive: true });
        const staging = `${target}.tmp`;
        fsModule.writeFileSync(staging, `${JSON.stringify({ path: value })}\n`, 'utf8');
        fsModule.renameSync(staging, target);
    };

    return { get, set, filePath };
};

module.exports = {
    APPROVED_PATH_SEGMENTS,
    LEGACY_MANUAL_PATH_SETTING_KEY,
    isReservedExportFfmpegSettingKey,
    createApprovedFfmpegPathStore,
};
