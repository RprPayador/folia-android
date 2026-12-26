// Type declarations for shared ESM modules imported by Vercel API TypeScript handlers.

declare module '*/shared/themeSanitizer.mjs' {
    export interface SanitizedWordColor {
        word: string;
        color: string;
    }

    export interface SanitizedTheme {
        name: string;
        description?: string;
        backgroundColor: string;
        primaryColor: string;
        accentColor: string;
        secondaryColor: string;
        fontStyle: 'serif' | 'mono' | 'sans';
        animationIntensity: 'calm' | 'chaotic' | 'normal';
        wordColors: SanitizedWordColor[];
        lyricsIcons: string[];
        provider: string;
    }

    export interface SanitizedDualTheme {
        light: SanitizedTheme;
        dark: SanitizedTheme;
    }

    export const FALLBACK_AI_DUAL_THEME: SanitizedDualTheme;
    export function normalizeThemeHexColor(value: unknown, fallback: unknown, hardFallback?: string): string;
    export function sanitizeTheme(value: unknown, fallbackTheme: SanitizedTheme): SanitizedTheme;
    export function sanitizeDualTheme(value: unknown, fallbackTheme?: SanitizedDualTheme): SanitizedDualTheme;
}

declare module '*/shared/openAICompatibleRequest.mjs' {
    export function resetOpenAICompatibleCapabilities(): void;
    export function rejectsOpenAICompatibleParameter(status: number, text: string, parameter: string): boolean;
    export function sendOpenAICompatibleRequest(options: {
        apiUrl: string;
        provider?: string;
        body: Record<string, unknown>;
        init?: RequestInit;
        fetchImpl?: typeof fetch;
        rejectsFormat?: (status: number, text: string, parameter: string) => boolean;
    }): Promise<Response>;
}

declare module '*/shared/ai/aiTasks.mjs' {
    export type AiTask = 'segmentation' | 'theme' | 'test';
    export const AI_TASKS: readonly AiTask[];
    export const REASONING_ALLOWANCE: Readonly<Record<AiTask, number>>;
    export function budgetFor(
        task: AiTask,
        answerTokens: number | undefined,
        attempt: { reasoningOff: boolean },
    ): number | undefined;
}

declare module '*/shared/ai/providerRegistry.mjs' {
    export type AiTask = 'segmentation' | 'theme' | 'test';

    export interface AiAttempt {
        label: string;
        reasoningOff: boolean;
        params: Record<string, unknown>;
        knobs: string[];
        sendTemperature?: boolean;
    }

    export interface AiBodyRequest {
        task: AiTask;
        model: string;
        attempt: AiAttempt;
        systemPrompt?: string;
        sourcePrompt: string;
        schema?: object;
        schemaName?: string;
        geminiSchema?: object;
        budget?: number;
        temperature?: number;
        stream?: boolean;
    }

    export interface AiAdapter {
        id: string;
        label: string;
        protocol: 'openai' | 'anthropic' | 'gemini';
        hosts: string[];
        hostSuffixes?: string[];
        endpoints: { id: string; baseUrl: string }[];
        defaultModel: string | null;
        recommendedModel?: string;
        suggestedModels?: string[];
        temperature: null | { min: number; max: number };
        sendsTemperature?: (model: string, attempt: AiAttempt) => boolean;
        temperatureRange?: (model: string) => { min: number; max: number } | undefined;
        stream: boolean;
        streamExtras?: Record<string, unknown>;
        tokenField: 'max_tokens' | 'max_completion_tokens' | 'maxOutputTokens';
        attempts: (task: AiTask, model: string) => AiAttempt[];
        responseFormat?: (model: string, schema?: object, schemaName?: string) => object | undefined;
        buildBody?: (request: AiBodyRequest) => object;
        rejectedParameter?: (status: number, errorBody: string, knob: string) => boolean;
        errorHints?: Record<number, string>;
        truncationReasons?: string[];
        models: unknown;
        retired?: { pattern: RegExp; replacement: string }[];
        alwaysThinks?: (model: string) => boolean;
    }

    export interface AiConnection {
        presetId: string;
        adapterId: string;
        protocol: 'openai' | 'anthropic' | 'gemini';
        apiUrl: string;
        model: string;
    }

    export const DEFAULT_GEMINI_MODEL: string;
    export const DEFAULT_OPENAI_MODEL: string;
    export const AI_ADAPTERS: readonly AiAdapter[];
    export function getAiAdapter(id: string): AiAdapter | undefined;
    export function resolveAiConnection(
        settings?: {
            AI_PROVIDER?: string;
            AI_PROVIDER_PRESET?: string;
            OPENAI_API_URL?: string;
            OPENAI_API_MODEL?: string;
            GEMINI_API_MODEL?: string;
        },
        options?: {
            protocols?: string[];
            allowCustomDefault?: boolean;
        },
    ): AiConnection;
}

declare module '*/shared/ai/attemptRunner.mjs' {
    export interface AiAttemptRef {
        label: string;
        reasoningOff: boolean;
        params: Record<string, unknown>;
        knobs: string[];
        sendTemperature?: boolean;
    }

    export interface AiSendResult {
        ok: boolean;
        status?: number;
        errorText?: string;
        errorBody?: string;
        content?: string | null;
        exhausted?: boolean;
        [extra: string]: unknown;
    }

    export interface WalkAttemptsOptions {
        adapter: {
            id: string;
            rejectedParameter?: (status: number, errorBody: string, knob: string) => boolean;
        };
        task: string;
        url: string;
        model: string;
        attempts: AiAttemptRef[];
        send: (attempt: AiAttemptRef, index: number) => Promise<AiSendResult>;
        cache?: Map<string, number> | null;
        log?: (line: string) => void;
    }

    export interface RunAttemptsOptions extends WalkAttemptsOptions {
        describeEmpty: (result: AiSendResult) => string;
        fail?: (message: string, result: AiSendResult) => Error;
    }

    export function resetLearnedAttempts(): void;
    export function attemptCacheKey(options: {
        adapter: { id: string };
        task: string;
        url: string;
        model: string;
    }): string;
    export function walkAttempts(options: WalkAttemptsOptions): Promise<{
        result: AiSendResult;
        attempt: AiAttemptRef;
        index: number;
    }>;
    export function runAttempts(options: RunAttemptsOptions): Promise<string>;
}

declare module '*/shared/ai/compatibleBody.mjs' {
    export interface CompatibleBodyAttempt {
        label: string;
        reasoningOff: boolean;
        params: Record<string, unknown>;
        knobs: string[];
        sendTemperature?: boolean;
    }

    export interface CompatibleBodyAdapter {
        tokenField: 'max_tokens' | 'max_completion_tokens' | 'maxOutputTokens';
        temperature: null | { min: number; max: number };
        sendsTemperature?: (model: string, attempt: CompatibleBodyAttempt) => boolean;
        temperatureRange?: (model: string) => { min: number; max: number } | undefined;
        streamExtras?: Record<string, unknown>;
        responseFormat?: (model: string, schema?: object, schemaName?: string) => object | undefined;
        truncationReasons?: string[];
        errorHints?: Record<number, string>;
    }

    export interface CompatibleSendResult {
        ok: boolean;
        status?: number;
        errorText?: string;
        errorBody?: string;
        content?: string | null;
        exhausted?: boolean;
        [extra: string]: unknown;
    }

    export const MAX_ERROR_BODY_CHARS: number;
    export const PLAIN_ATTEMPTS: readonly CompatibleBodyAttempt[];
    export const GENERIC_REASONING_LADDER: readonly CompatibleBodyAttempt[];
    export function temperatureFor(
        adapter: Pick<CompatibleBodyAdapter, 'temperature' | 'sendsTemperature' | 'temperatureRange'>,
        model: string,
        attempt: Pick<CompatibleBodyAttempt, 'sendTemperature'>,
        value: number | undefined,
    ): number | undefined;
    export function buildCompatibleBody(
        adapter: CompatibleBodyAdapter,
        request: {
            task: 'segmentation' | 'theme' | 'test';
            model: string;
            attempt: CompatibleBodyAttempt;
            systemPrompt?: string;
            sourcePrompt: string;
            schema?: object;
            schemaName?: string;
            budget?: number;
            temperature?: number;
            stream?: boolean;
        },
    ): Record<string, unknown>;
    export function reasoningTokensOf(usage: unknown): number;
    export function cutOff(
        choice: { finish_reason?: string } | undefined,
        adapter?: Pick<CompatibleBodyAdapter, 'truncationReasons'>,
    ): boolean;
    export function exhaustedByReasoning(
        choice: { finish_reason?: string; message?: { reasoning_content?: unknown } } | undefined,
        usage: unknown,
        adapter?: Pick<CompatibleBodyAdapter, 'truncationReasons'>,
    ): boolean;
    export function rejectsCompatibleParameter(status: number, errorBody: string, knob: string): boolean;
    export function withErrorHint<T extends CompatibleSendResult>(
        adapter: Pick<CompatibleBodyAdapter, 'errorHints'>,
        result: T,
    ): T;
}

declare module '*/shared/lyricSegmentationService.mjs' {
    export class SegmentationRequestError extends Error {
        status: number;
        constructor(message: string, status?: number);
    }

    export function readSegmentationLines(body: unknown): string[];
    export function segmentLyricLines(
        lines: string[],
        env: Record<string, string | undefined>,
        fetchImpl?: typeof fetch,
    ): Promise<number[][]>;
}
