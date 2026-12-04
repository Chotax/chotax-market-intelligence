import {
  calculateChotaxMetrics,
  InvalidCandleError,
  type MonthlyCandle,
} from './domain/chotaxMetrics'
import {
  getLatestMarketAnalysis,
  StoredAnalysisUnavailableError,
} from './market-data/analysis'
import {
  enqueueAssetIngestion,
  handleIngestionQueue,
  QueueSendError,
  scheduleEnabledAssetIngestion,
  type IngestionMessage,
  type QueueBatch,
  type QueueProducer,
} from './market-data/ingestion'
import type { ProviderCredentials } from './providers/types'
import {
  createMarketAsset,
  getMarketAsset,
  listEnabledMarketAssets,
  parseMarketAssetInput,
  type D1Database,
} from './storage/marketAssets'

interface Env {
  ASSETS: {
    fetch(request: Request): Promise<Response>
  }
  DB?: D1Database
  INGEST_QUEUE?: QueueProducer
  MARKET_ADMIN_TOKEN?: string
  COINMARKETCAP_API_KEY?: string
  COINGLASS_API_KEY?: string
}

interface IngestionStatusRow {
  readonly run_id: string
  readonly asset_id: string
  readonly provider: string
  readonly status: string
  readonly error_code: string | null
  readonly candles_received: number
  readonly candles_written: number
  readonly source_as_of_date: string | null
  readonly started_at: string
  readonly finished_at: string | null
}

interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void
}

interface AnalysisRequest {
  history: MonthlyCandle[]
  currentMonth: MonthlyCandle
}

const MAX_BODY_BYTES = 512 * 1024
const MAX_HISTORICAL_MONTHS = 10_000

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...extraHeaders,
    },
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCandle(value: unknown): value is MonthlyCandle {
  return (
    isRecord(value) &&
    typeof value.month === 'string' &&
    typeof value.low === 'number' &&
    typeof value.high === 'number'
  )
}

function parseAnalysisRequest(value: unknown): AnalysisRequest | null {
  if (
    !isRecord(value) ||
    !Array.isArray(value.history) ||
    !isCandle(value.currentMonth) ||
    value.history.length > MAX_HISTORICAL_MONTHS
  ) {
    return null
  }

  const history: MonthlyCandle[] = []
  for (const candle of value.history) {
    if (!isCandle(candle)) return null
    history.push(candle)
  }

  return { history, currentMonth: value.currentMonth }
}

type JsonBodyResult =
  | { status: 'ok'; value: unknown }
  | { status: 'invalid-json' }
  | { status: 'too-large' }

async function readJsonBody(request: Request): Promise<JsonBodyResult> {
  const contentLength = Number(request.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return { status: 'too-large' }
  }

  if (!request.body) return { status: 'invalid-json' }

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      totalBytes += value.byteLength
      if (totalBytes > MAX_BODY_BYTES) {
        await reader.cancel()
        return { status: 'too-large' }
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const body = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }

  try {
    return { status: 'ok', value: JSON.parse(new TextDecoder().decode(body)) }
  } catch (error) {
    if (error instanceof SyntaxError) return { status: 'invalid-json' }
    throw error
  }
}

async function handleAnalyze(request: Request): Promise<Response> {
  if (request.method !== 'POST') {
    return jsonResponse(
      { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } },
      405,
      { allow: 'POST' },
    )
  }

  if (
    request.headers.get('content-type')?.split(';', 1)[0].trim() !==
    'application/json'
  ) {
    return jsonResponse(
      { error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Send JSON.' } },
      415,
    )
  }

  const body = await readJsonBody(request)
  if (body.status === 'too-large') {
    return jsonResponse(
      { error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' } },
      413,
    )
  }
  if (body.status === 'invalid-json') {
    return jsonResponse(
      { error: { code: 'INVALID_JSON', message: 'Request body must be valid JSON.' } },
      400,
    )
  }

  const input = parseAnalysisRequest(body.value)
  if (!input) {
    return jsonResponse(
      {
        error: {
          code: 'INVALID_REQUEST',
          message:
            'Provide a currentMonth candle and a history array of at most 10000 candles.',
        },
      },
      400,
    )
  }

  try {
    const analysis = calculateChotaxMetrics(input.history, input.currentMonth)
    if (analysis.status === 'insufficient-history') {
      return jsonResponse(
        {
          error: {
            code: 'INSUFFICIENT_HISTORY',
            message: 'At least five valid historical monthly candles are required.',
          },
          dataOrigin: 'user-supplied',
          analysis,
        },
        422,
      )
    }
    return jsonResponse({ dataOrigin: 'user-supplied', analysis })
  } catch (error) {
    if (error instanceof InvalidCandleError) {
      return jsonResponse(
        {
          error: {
            code: 'INVALID_CANDLE',
            message: error.message,
          },
        },
        422,
      )
    }
    throw error
  }
}

async function requireAdmin(
  request: Request,
  env: Env,
): Promise<Response | null> {
  const expected = env.MARKET_ADMIN_TOKEN
  if (!expected || expected.length < 32) {
    return jsonResponse(
      {
        error: {
          code: 'ADMIN_AUTH_NOT_CONFIGURED',
          message: 'Administrative access is not configured.',
        },
      },
      503,
    )
  }

  const authorization = request.headers.get('authorization') ?? ''
  const token = authorization.startsWith('Bearer ')
    ? authorization.slice('Bearer '.length)
    : ''
  if (!token || token.length > 512) {
    return jsonResponse(
      {
        error: {
          code: 'UNAUTHORIZED',
          message: 'A valid administrative bearer token is required.',
        },
      },
      401,
      { 'www-authenticate': 'Bearer' },
    )
  }

  const encoder = new TextEncoder()
  const [expectedHash, suppliedHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
    crypto.subtle.digest('SHA-256', encoder.encode(token)),
  ])
  const expectedBytes = new Uint8Array(expectedHash)
  const suppliedBytes = new Uint8Array(suppliedHash)
  let difference = 0
  for (let index = 0; index < expectedBytes.length; index += 1) {
    difference |= expectedBytes[index] ^ suppliedBytes[index]
  }
  if (difference !== 0) {
    return jsonResponse(
      {
        error: {
          code: 'UNAUTHORIZED',
          message: 'A valid administrative bearer token is required.',
        },
      },
      401,
      { 'www-authenticate': 'Bearer' },
    )
  }

  return null
}

function assetResponse(row: Awaited<ReturnType<typeof getMarketAsset>>) {
  if (!row) return null
  const source =
    row.provider === 'coinmarketcap'
      ? { provider: row.provider, cmcId: row.cmc_id }
      : {
          provider: row.provider,
          marketType: row.coinglass_market_type,
          exchange: row.coinglass_exchange,
          symbol: row.coinglass_symbol,
        }
  return {
    assetId: row.asset_id,
    symbol: row.symbol,
    displayName: row.display_name,
    provider: row.provider,
    source,
    enabled: row.enabled === 1,
  }
}

async function handleListAssets(env: Env): Promise<Response> {
  if (!env.DB) {
    return jsonResponse(
      { error: { code: 'STORAGE_NOT_CONFIGURED', message: 'Storage is unavailable.' } },
      503,
    )
  }

  const assets = await listEnabledMarketAssets(env.DB)
  return jsonResponse({ assets: assets.map(assetResponse) })
}

async function handleCreateAsset(
  request: Request,
  env: Env,
): Promise<Response> {
  if (!env.DB) {
    return jsonResponse(
      { error: { code: 'STORAGE_NOT_CONFIGURED', message: 'Storage is unavailable.' } },
      503,
    )
  }
  const authorizationFailure = await requireAdmin(request, env)
  if (authorizationFailure) return authorizationFailure
  if (
    request.headers.get('content-type')?.split(';', 1)[0].trim() !==
    'application/json'
  ) {
    return jsonResponse(
      { error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Send JSON.' } },
      415,
    )
  }

  const body = await readJsonBody(request)
  if (body.status === 'too-large') {
    return jsonResponse(
      { error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' } },
      413,
    )
  }
  if (body.status === 'invalid-json') {
    return jsonResponse(
      { error: { code: 'INVALID_JSON', message: 'Request body must be valid JSON.' } },
      400,
    )
  }

  const asset = parseMarketAssetInput(body.value)
  if (!asset) {
    return jsonResponse(
      {
        error: {
          code: 'INVALID_ASSET',
          message: 'Provide a valid asset identity and provider-specific source.',
        },
      },
      400,
    )
  }

  const created = await createMarketAsset(
    env.DB,
    asset,
    new Date().toISOString(),
  )
  if (!created) {
    return jsonResponse(
      {
        error: {
          code: 'ASSET_ALREADY_EXISTS',
          message: 'The asset ID or provider source is already configured.',
        },
      },
      409,
    )
  }

  const storedAsset = await getMarketAsset(env.DB, asset.assetId)
  if (!storedAsset) {
    throw new Error('Created market asset could not be read back.')
  }
  return jsonResponse({ asset: assetResponse(storedAsset) }, 201)
}

async function handleEnqueueIngestion(
  request: Request,
  env: Env,
  assetId: string,
): Promise<Response> {
  if (!env.DB || !env.INGEST_QUEUE) {
    return jsonResponse(
      {
        error: {
          code: 'INGESTION_NOT_CONFIGURED',
          message: 'Market-data ingestion is unavailable.',
        },
      },
      503,
    )
  }
  const authorizationFailure = await requireAdmin(request, env)
  if (authorizationFailure) return authorizationFailure

  const asset = await getMarketAsset(env.DB, assetId)
  if (!asset) {
    return jsonResponse(
      { error: { code: 'ASSET_NOT_FOUND', message: 'The asset was not found.' } },
      404,
    )
  }
  if (asset.enabled !== 1) {
    return jsonResponse(
      { error: { code: 'ASSET_DISABLED', message: 'The asset is disabled.' } },
      409,
    )
  }

  try {
    const runId = await enqueueAssetIngestion(
      env.DB,
      env.INGEST_QUEUE,
      asset,
      new Date().toISOString(),
    )
    const run = await env.DB
      .prepare('SELECT status FROM ingestion_runs WHERE run_id = ?')
      .bind(runId)
      .first<{ status: string }>()
    if (!run) throw new Error('Queued ingestion run could not be read back.')
    return jsonResponse({ runId, status: run.status }, 202)
  } catch (error) {
    if (error instanceof QueueSendError) {
      return jsonResponse(
        {
          error: {
            code: 'INGESTION_QUEUE_UNAVAILABLE',
            message: 'The ingestion request could not be queued.',
          },
        },
        503,
      )
    }
    throw error
  }
}

async function handleGetAnalysis(
  env: Env,
  assetId: string,
): Promise<Response> {
  if (!env.DB) {
    return jsonResponse(
      { error: { code: 'STORAGE_NOT_CONFIGURED', message: 'Storage is unavailable.' } },
      503,
    )
  }
  const asset = await getMarketAsset(env.DB, assetId)
  if (!asset) {
    return jsonResponse(
      { error: { code: 'ASSET_NOT_FOUND', message: 'The asset was not found.' } },
      404,
    )
  }

  try {
    const result = await getLatestMarketAnalysis(env.DB, asset)
    if (!result) {
      return jsonResponse(
        {
          error: {
            code: 'ANALYSIS_NOT_READY',
            message: 'No successful provider snapshot is available yet.',
          },
        },
        409,
      )
    }
    const status = result.analysis.status === 'insufficient-history' ? 422 : 200
    return jsonResponse(result, status)
  } catch (error) {
    if (error instanceof StoredAnalysisUnavailableError) {
      return jsonResponse(
        {
          error: {
            code: 'STORED_CANDLES_INVALID',
            message: 'The stored provider snapshot is incomplete or invalid.',
          },
        },
        502,
      )
    }
    if (error instanceof InvalidCandleError) {
      return jsonResponse(
        {
          error: {
            code: 'STORED_CANDLES_INVALID',
            message: 'The stored provider snapshot contains invalid candles.',
          },
        },
        502,
      )
    }
    throw error
  }
}

async function handleGetIngestionStatus(
  env: Env,
  runId: string,
): Promise<Response> {
  if (!env.DB) {
    return jsonResponse(
      { error: { code: 'STORAGE_NOT_CONFIGURED', message: 'Storage is unavailable.' } },
      503,
    )
  }
  const run = await env.DB
    .prepare(
      `SELECT run_id, asset_id, provider, status, error_code,
              candles_received, candles_written, source_as_of_date,
              started_at, finished_at
       FROM ingestion_runs WHERE run_id = ?`,
    )
    .bind(runId)
    .first<IngestionStatusRow>()
  if (!run) {
    return jsonResponse(
      { error: { code: 'INGESTION_NOT_FOUND', message: 'The run was not found.' } },
      404,
    )
  }
  return jsonResponse({
    runId: run.run_id,
    assetId: run.asset_id,
    provider: run.provider,
    status: run.status,
    errorCode: run.error_code,
    candlesReceived: run.candles_received,
    candlesWritten: run.candles_written,
    sourceAsOfDate: run.source_as_of_date,
    startedAt: run.started_at,
    finishedAt: run.finished_at,
  })
}

function decodePathId(encodedId: string): string | null {
  try {
    const id = decodeURIComponent(encodedId)
    return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id) ? id : null
  } catch (error) {
    if (error instanceof URIError) return null
    throw error
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)

    if (url.pathname === '/api/health') {
      if (request.method !== 'GET') {
        return jsonResponse(
          { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } },
          405,
          { allow: 'GET' },
        )
      }
      return jsonResponse({
        status: 'ok',
        analysis: 'ready',
        storage: env.DB ? 'configured' : 'setup-required',
        ingestionQueue: env.INGEST_QUEUE ? 'configured' : 'setup-required',
        marketData:
          env.DB &&
          env.INGEST_QUEUE &&
          (env.COINMARKETCAP_API_KEY || env.COINGLASS_API_KEY)
            ? 'configured'
            : 'setup-required',
      })
    }

    if (url.pathname === '/api/analyze') {
      return handleAnalyze(request)
    }

    if (url.pathname === '/api/assets') {
      if (request.method !== 'GET') {
        return jsonResponse(
          { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } },
          405,
          { allow: 'GET' },
        )
      }
      return handleListAssets(env)
    }

    if (url.pathname === '/api/admin/assets') {
      if (request.method !== 'POST') {
        return jsonResponse(
          { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } },
          405,
          { allow: 'POST' },
        )
      }
      return handleCreateAsset(request, env)
    }

    const ingestionMatch = url.pathname.match(
      /^\/api\/admin\/assets\/([^/]+)\/ingest$/,
    )
    if (ingestionMatch) {
      if (request.method !== 'POST') {
        return jsonResponse(
          { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } },
          405,
          { allow: 'POST' },
        )
      }
      const assetId = decodePathId(ingestionMatch[1])
      if (!assetId) {
        return jsonResponse(
          { error: { code: 'INVALID_ASSET_ID', message: 'The asset ID is invalid.' } },
          400,
        )
      }
      return handleEnqueueIngestion(request, env, assetId)
    }

    const analysisMatch = url.pathname.match(
      /^\/api\/assets\/([^/]+)\/analysis$/,
    )
    if (analysisMatch) {
      if (request.method !== 'GET') {
        return jsonResponse(
          { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } },
          405,
          { allow: 'GET' },
        )
      }
      const assetId = decodePathId(analysisMatch[1])
      if (!assetId) {
        return jsonResponse(
          { error: { code: 'INVALID_ASSET_ID', message: 'The asset ID is invalid.' } },
          400,
        )
      }
      return handleGetAnalysis(env, assetId)
    }

    const runMatch = url.pathname.match(/^\/api\/ingestions\/([^/]+)$/)
    if (runMatch) {
      if (request.method !== 'GET') {
        return jsonResponse(
          { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } },
          405,
          { allow: 'GET' },
        )
      }
      const runId = decodePathId(runMatch[1])
      if (!runId) {
        return jsonResponse(
          { error: { code: 'INVALID_INGESTION_ID', message: 'The run ID is invalid.' } },
          400,
        )
      }
      return handleGetIngestionStatus(env, runId)
    }

    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      return jsonResponse(
        { error: { code: 'NOT_FOUND', message: 'API route not found.' } },
        404,
      )
    }

    return env.ASSETS.fetch(request)
  },

  async queue(batch: QueueBatch<IngestionMessage>, env: Env): Promise<void> {
    if (!env.DB) {
      throw new Error('D1 storage is not configured for queue processing.')
    }
    const credentials: ProviderCredentials = {
      COINMARKETCAP_API_KEY: env.COINMARKETCAP_API_KEY,
      COINGLASS_API_KEY: env.COINGLASS_API_KEY,
    }
    await handleIngestionQueue(batch, env.DB, credentials)
  },

  scheduled(
    _controller: { cron: string; scheduledTime: number },
    env: Env,
    context: ExecutionContextLike,
  ): void {
    if (!env.DB || !env.INGEST_QUEUE) {
      throw new Error('D1 storage and ingestion queue must be configured.')
    }
    context.waitUntil(scheduleEnabledAssetIngestion(env.DB, env.INGEST_QUEUE))
  },
}
