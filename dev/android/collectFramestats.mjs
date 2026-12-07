#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// dev/android/collectFramestats.mjs
// Collects real-device Android `adb shell dumpsys gfxinfo <pkg> framestats` samples across
// timed intervals (e.g. during >=10 Lattice song switches on Galaxy Tab S8 Ultra) and parses
// them through `android-artifacts/evidence/parse_framestats.mjs` into structured JSON.

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PARSER_PATH = path.join(REPO_ROOT, 'android-artifacts', 'evidence', 'parse_framestats.mjs');
const DEFAULT_PACKAGE = 'top.izuna.foliamajor.android';

const printHelp = () => {
    console.log(`Usage: node dev/android/collectFramestats.mjs [options]

Collects verbatim Android gfxinfo framestats blocks and parses them via
android-artifacts/evidence/parse_framestats.mjs.

Options:
  --package <id>       Android application ID (default: ${DEFAULT_PACKAGE})
  --samples <n>        Number of framestats snapshots to capture (default: 12)
  --interval-ms <ms>   Delay between snapshots in milliseconds (default: 1800)
  --serial <id>        Optional adb device serial (passed via -s)
  --out-raw <path>     Output path for verbatim raw framestats dump
                       (default: docs/perf/device_framestats_raw.txt)
  --out-json <path>    Output path for parsed JSON summary
                       (default: docs/perf/device_framestats_summary.json)
  --no-reset           Do not reset gfxinfo counters before capture
  --parse-only <path>  Skip adb capture and parse an existing raw dump file
  -h, --help           Show this help text
`);
};

const parseArgs = (argv) => {
    const opts = {
        pkg: DEFAULT_PACKAGE,
        samples: 12,
        intervalMs: 1800,
        serial: '',
        outRaw: path.join(REPO_ROOT, 'docs', 'perf', 'device_framestats_raw.txt'),
        outJson: path.join(REPO_ROOT, 'docs', 'perf', 'device_framestats_summary.json'),
        reset: true,
        parseOnly: '',
        help: false,
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        const next = () => {
            if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
            return argv[++i];
        };
        switch (arg) {
            case '-h':
            case '--help':
                opts.help = true;
                break;
            case '--package':
                opts.pkg = next();
                break;
            case '--samples':
                opts.samples = Math.max(1, Number.parseInt(next(), 10) || 1);
                break;
            case '--interval-ms':
                opts.intervalMs = Math.max(200, Number.parseInt(next(), 10) || 1800);
                break;
            case '--serial':
                opts.serial = next();
                break;
            case '--out-raw':
                opts.outRaw = path.resolve(next());
                break;
            case '--out-json':
                opts.outJson = path.resolve(next());
                break;
            case '--no-reset':
                opts.reset = false;
                break;
            case '--parse-only':
                opts.parseOnly = path.resolve(next());
                break;
            default:
                throw new Error(`Unknown argument: ${arg}`);
        }
    }
    return opts;
};

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const runAdb = (serial, args) => {
    const fullArgs = serial ? ['-s', serial, ...args] : args;
    return execFileSync('adb', fullArgs, {
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
    });
};

const parseRawDump = (rawPath, outJsonPath) => {
    if (!fs.existsSync(PARSER_PATH)) {
        throw new Error(`Parser script not found: ${PARSER_PATH}`);
    }
    const parsedStdout = execFileSync(process.execPath, [PARSER_PATH, rawPath], {
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
    });
    const parsed = JSON.parse(parsedStdout);
    fs.mkdirSync(path.dirname(outJsonPath), { recursive: true });
    fs.writeFileSync(outJsonPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
    return parsed;
};

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
        printHelp();
        return;
    }

    if (opts.parseOnly) {
        const summary = parseRawDump(opts.parseOnly, opts.outJson);
        console.log(`[framestats] Parsed ${opts.parseOnly} -> ${opts.outJson}`);
        console.log(JSON.stringify(summary, null, 2));
        return;
    }

    if (opts.reset) {
        console.log(`[framestats] Resetting gfxinfo for ${opts.pkg}...`);
        runAdb(opts.serial, ['shell', 'dumpsys', 'gfxinfo', opts.pkg, 'reset']);
    }

    const chunks = [
        '# Folia Android gfxinfo framestats capture',
        `# Package: ${opts.pkg}`,
        `# CapturedAt: ${new Date().toISOString()}`,
        `# Samples: ${opts.samples}, IntervalMs: ${opts.intervalMs}`,
        '',
    ];

    console.log(`[framestats] Capturing ${opts.samples} samples every ${opts.intervalMs}ms (interact / switch tracks now)...`);
    for (let i = 1; i <= opts.samples; i++) {
        await sleep(opts.intervalMs);
        const raw = runAdb(opts.serial, ['shell', 'dumpsys', 'gfxinfo', opts.pkg, 'framestats']);
        chunks.push(`=== FRAMESTATS_SAMPLE_${i} (${new Date().toISOString()}) ===`);
        chunks.push(raw.trimEnd());
        chunks.push('');
        console.log(`[framestats] Captured sample ${i}/${opts.samples}`);
    }

    fs.mkdirSync(path.dirname(opts.outRaw), { recursive: true });
    fs.writeFileSync(opts.outRaw, `${chunks.join('\n')}\n`, 'utf8');
    console.log(`[framestats] Saved raw dump -> ${opts.outRaw}`);

    const summary = parseRawDump(opts.outRaw, opts.outJson);
    console.log(`[framestats] Saved parsed summary -> ${opts.outJson}`);
    console.log(JSON.stringify(summary, null, 2));
}

main().catch((error) => {
    console.error('[framestats] Failed:', error instanceof Error ? error.message : String(error));
    process.exit(1);
});
