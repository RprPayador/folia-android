'use strict';

const fs = require('fs');
const { Readable } = require('stream');
const {
    buildByteRangeHeaders,
    buildUnsatisfiableRangeHeaders,
    parseByteRange,
} = require('../../packages/folium-source-kit/src/httpRange.ts');

// Serves only cache entries resolved by opaque keys, including media-element Range requests.

const TRANSCODE_PROTOCOL_SCHEME = 'folia-transcode';
const CACHE_KEY_PATTERN = /^[a-f0-9]{64}$/;

const parseRangeHeader = (value, size) => {
    const parsed = parseByteRange(value, size);
    if (parsed.kind === 'range') return { start: parsed.start, end: parsed.end };
    if (parsed.kind === 'unsatisfiable') return { unsatisfiable: true };
    return null;
};

const parseTranscodeUrl = value => {
    try {
        const url = new URL(value);
        if (url.protocol !== `${TRANSCODE_PROTOCOL_SCHEME}:` || url.hostname !== 'media') return null;
        const parts = url.pathname.split('/').filter(Boolean);
        if (parts.length !== 2 || !CACHE_KEY_PATTERN.test(parts[0])) return null;
        if (parts[1] !== 'audio.flac' && parts[1] !== 'audio.wav') return null;
        return { cacheKey: parts[0], format: parts[1].endsWith('.flac') ? 'flac' : 'wav' };
    } catch {
        return null;
    }
};

const createProtocolResponse = async (request, resolveEntry) => {
    const parsed = parseTranscodeUrl(request.url);
    if (!parsed) return new Response('Not found', { status: 404 });
    const entry = await resolveEntry(parsed.cacheKey, parsed.format);
    if (!entry) return new Response('Not found', { status: 404 });
    // A prune or a cache clear can remove the entry between resolution and this read. That is a
    // 404 for the media element, not a rejected protocol handler.
    let stat;
    try {
        stat = await fs.promises.stat(entry.audioPath);
    } catch {
        return new Response('Not found', { status: 404 });
    }
    const parsedRange = parseByteRange(request.headers.get('range'), stat.size);
    if (parsedRange.kind === 'unsatisfiable') {
        return new Response(null, { status: 416, headers: buildUnsatisfiableRangeHeaders(stat.size) });
    }

    const range = parsedRange.kind === 'range' ? parsedRange : null;
    const headers = buildByteRangeHeaders(range, stat.size, {
        contentType: entry.mimeType,
        extraHeaders: { 'Cache-Control': 'private, max-age=31536000, immutable' },
    });
    if (request.method === 'HEAD') return new Response(null, { status: range ? 206 : 200, headers });

    try {
        const nodeStream = fs.createReadStream(entry.audioPath, range ? { start: range.start, end: range.end } : undefined);
        return new Response(Readable.toWeb(nodeStream), { status: range ? 206 : 200, headers });
    } catch {
        return new Response('Not found', { status: 404 });
    }
};

const registerTranscodeProtocol = ({ protocol, resolveEntry }) => {
    protocol.handle(TRANSCODE_PROTOCOL_SCHEME, request => createProtocolResponse(request, resolveEntry));
};

module.exports = {
    TRANSCODE_PROTOCOL_SCHEME,
    createProtocolResponse,
    parseRangeHeader,
    parseTranscodeUrl,
    registerTranscodeProtocol,
};
