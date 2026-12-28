import type { FoliumSourceError } from '@folia/folium';
import { createSourceTransportEnv, type SourceTransportEnv } from '@folia/folium-source-kit';
import type { BodianOperation, BodianParams, BodianResult } from 'bodian-music-api';

// sources/bodian/client/bodianTransport.ts
// 波点的请求：经 folium.rpc 交给 main 入口（main/index.ts 登记的 `request`），那边调 bodian-music-api。
// 包的错误码和原话原样交给宿主读（folium.sources.error），bodianFailure.ts 说它们的意思。

export type { BodianOperation, BodianParams } from 'bodian-music-api';
export type BodianBridgeResult = BodianResult;

// What a request fails with where the bridge itself failed (the main entry threw, or is not there):
// bodianFailure.ts tells it apart by it.
export const BODIAN_BRIDGE_FAILED = 'Bodian desktop request failed';

/** What the transport needs of the host: the main entry, and the host's errors. activate (index.ts) hands it in. */
export type BodianTransportEnv = SourceTransportEnv<FoliumSourceError>;

const transportEnv = createSourceTransportEnv<BodianTransportEnv>('Bodian');

/** Connects the transport to the host; the last one given is used. */
export const connectBodianTransport = transportEnv.connect;

const host = transportEnv.host;

/** An error of the host's, with Bodian's code (or `invalid-response` for one the host does not know) and sentence. */
export const bodianError = (code: string, message: string, cause?: unknown): FoliumSourceError => (
    host().error(transportEnv.normalizeErrorCode(code), message, cause === undefined ? undefined : { cause })
);

export async function requestBodian<T = unknown>(operation: BodianOperation, params: BodianParams = {}): Promise<T> {
    const transport = host();
    let result: BodianBridgeResult;
    // Omni consumers request 150/1000-row batches; Bodian serves at most 100 and returns its own cursor.
    const boundedParams = Number.isSafeInteger(params.limit) && Number(params.limit) > 100
        ? { ...params, limit: 100 } : params;
    try { result = await transport.call<BodianBridgeResult>('request', operation, boundedParams); }
    catch (error) { throw bodianError('network', BODIAN_BRIDGE_FAILED, error); }
    // The package's code and sentence go on as they are: bodianFailure.ts says what they mean.
    if (!result.ok) throw bodianError(result.error.code, result.error.message);
    return result.data as T;
}
