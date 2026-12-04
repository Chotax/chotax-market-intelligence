import {
  getMarketAsset,
  InvalidStoredAssetError,
  sourceFromMarketAsset,
  type D1Database,
  type MarketAssetRow,
} from '../storage/marketAssets'
import {
  MarketDataProviderError,
  type ProviderErrorCode,
} from '../providers/errors'
import type { ProviderCredentials, ProviderCandleSet } from '../providers/types'
import { fetchProviderCandles } from '../providers'

export interface IngestionMessage {
  readonly assetId: string
  readonly runId: string
}

export interface QueueProducer {
  send(message: IngestionMessage): Promise<void>
}

export interface QueueMessage<T> {
  readonly body: T
  ack(): void
  retry(options?: { delaySeconds?: number }): void
}

export interface QueueBatch<T> {
  readonly queue: string
  readonly messages: QueueMessage<T>[]
}

export class QueueSendError extends Error {
  constructor() {
    super('Could not enqueue market-data ingestion.')
    this.name = 'QueueSendError'
  }
}

class PermanentIngestionError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
    this.name = 'PermanentIngestionError'
  }
}

interface IngestionRunRow {
  readonly run_id: string
  readonly asset_id: string
  readonly provider: string
  readonly status: string
}

const INGEST_QUEUE = 'chotax-market-intelligence-ingest'
const INGEST_DEAD_LETTER_QUEUE = 'chotax-market-intelligence-ingest-dlq'
const CANDLE_BATCH_SIZE = 50

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function providerReference(source: ProviderCandleSet['source']): string {
  if (source.provider === 'coinmarketcap') {
    return `coinmarketcap:${source.cmcId}`
  }
  return `coinglass:${source.marketType}:${source.exchange}:${source.symbol}`
}

function ingestionErrorCode(error: unknown): ProviderErrorCode | string {
  if (error instanceof MarketDataProviderError) return error.code
  if (
    error instanceof InvalidStoredAssetError ||
    error instanceof PermanentIngestionError
  ) {
    return error instanceof PermanentIngestionError
      ? error.code
      : 'INVALID_STORED_ASSET'
  }
  return 'INGESTION_FAILED'
}

function isRetryable(error: unknown): boolean {
  if (error instanceof MarketDataProviderError) {
    return (
      error.code === 'UPSTREAM_HTTP_ERROR' ||
      error.code === 'UPSTREAM_RATE_LIMITED'
    )
  }
  return (
    !(error instanceof InvalidStoredAssetError) &&
    !(error instanceof PermanentIngestionError)
  )
}

async function setRunFailed(
  db: D1Database,
  runId: string,
  errorCode: string,
  now: string,
): Promise<void> {
  await db
    .prepare(
      `UPDATE ingestion_runs
       SET status = 'failed', error_code = ?, finished_at = ?
       WHERE run_id = ? AND status IN ('queued', 'running')`,
    )
    .bind(errorCode, now, runId)
    .run()
}

async function setRunQueued(
  db: D1Database,
  runId: string,
  errorCode: string,
): Promise<void> {
  await db
    .prepare(
      `UPDATE ingestion_runs
       SET status = 'queued', error_code = ?, finished_at = NULL
       WHERE run_id = ? AND status = 'running'`,
    )
    .bind(errorCode, runId)
    .run()
}

export async function enqueueAssetIngestion(
  db: D1Database,
  queue: QueueProducer,
  asset: MarketAssetRow,
  now: string,
): Promise<string> {
  sourceFromMarketAsset(asset)
  const activeRun = await db
    .prepare(
      `SELECT run_id FROM ingestion_runs
       WHERE asset_id = ? AND status IN ('queued', 'running')
       ORDER BY started_at DESC LIMIT 1`,
    )
    .bind(asset.asset_id)
    .first<{ run_id: string }>()
  if (activeRun) return activeRun.run_id

  const runId = crypto.randomUUID()
  const result = await db
    .prepare(
      `INSERT INTO ingestion_runs (
        run_id, asset_id, provider, status, started_at
      ) VALUES (?, ?, ?, 'queued', ?)`,
    )
    .bind(runId, asset.asset_id, asset.provider, now)
    .run()

  if (result.meta.changes !== 1) {
    throw new Error('Could not create an ingestion run.')
  }

  try {
    await queue.send({ assetId: asset.asset_id, runId })
  } catch {
    await setRunFailed(db, runId, 'QUEUE_SEND_FAILED', new Date().toISOString())
    throw new QueueSendError()
  }

  return runId
}

async function persistCandles(
  db: D1Database,
  runId: string,
  assetId: string,
  candleSet: ProviderCandleSet,
): Promise<number> {
  const reference = providerReference(candleSet.source)
  const candles = [
    ...candleSet.historicalCandles.map((candle) => ({
      ...candle,
      candleStatus: 'historical',
    })),
    { ...candleSet.currentMonth, candleStatus: 'current' },
  ]

  for (let offset = 0; offset < candles.length; offset += CANDLE_BATCH_SIZE) {
    const statements = candles
      .slice(offset, offset + CANDLE_BATCH_SIZE)
      .map((candle) =>
        db
          .prepare(
            `INSERT INTO monthly_candles (
              asset_id, ingestion_run_id, month, low, high, candle_status,
              provider, provider_reference, quote_unit, source_as_of_date,
              fetched_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (asset_id, ingestion_run_id, month) DO UPDATE SET
              low = excluded.low,
              high = excluded.high,
              candle_status = excluded.candle_status,
              provider = excluded.provider,
              provider_reference = excluded.provider_reference,
              quote_unit = excluded.quote_unit,
              source_as_of_date = excluded.source_as_of_date,
              fetched_at = excluded.fetched_at`,
          )
          .bind(
            assetId,
            runId,
            candle.month,
            candle.low,
            candle.high,
            candle.candleStatus,
            candleSet.source.provider,
            reference,
            candleSet.quoteUnit,
            candleSet.sourceAsOfDate,
            candleSet.fetchedAt,
          ),
      )
    await db.batch(statements)
  }

  return candles.length
}

async function finishRun(
  db: D1Database,
  runId: string,
  assetId: string,
  candleCount: number,
  sourceAsOfDate: string,
  now: string,
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `UPDATE ingestion_runs
         SET status = 'succeeded', error_code = NULL,
             candles_received = ?, candles_written = ?,
             source_as_of_date = ?, finished_at = ?
         WHERE run_id = ? AND status = 'running'`,
      )
      .bind(candleCount, candleCount, sourceAsOfDate, now, runId),
    db
      .prepare(
        `DELETE FROM monthly_candles
         WHERE asset_id = ? AND ingestion_run_id != ?`,
      )
      .bind(assetId, runId),
  ])
}

export async function processIngestion(
  db: D1Database,
  credentials: ProviderCredentials,
  message: IngestionMessage,
  now = new Date(),
): Promise<void> {
  const run = await db
    .prepare(
      `SELECT run_id, asset_id, provider, status
       FROM ingestion_runs WHERE run_id = ?`,
    )
    .bind(message.runId)
    .first<IngestionRunRow>()

  if (!run || run.asset_id !== message.assetId) {
    throw new PermanentIngestionError(
      'INVALID_INGESTION_RUN',
      'Ingestion message does not match a stored run.',
    )
  }
  if (run.status === 'succeeded' || run.status === 'failed') return

  const asset = await getMarketAsset(db, message.assetId)
  if (!asset || asset.enabled !== 1) {
    throw new PermanentIngestionError(
      'ASSET_MISSING_OR_DISABLED',
      'Ingestion asset is missing or disabled.',
    )
  }
  if (asset.provider !== run.provider) {
    throw new PermanentIngestionError(
      'PROVIDER_MISMATCH',
      'Ingestion provider does not match its stored asset.',
    )
  }

  const update = await db
    .prepare(
      `UPDATE ingestion_runs
       SET status = 'running', error_code = NULL, finished_at = NULL
       WHERE run_id = ? AND status IN ('queued', 'running')`,
    )
    .bind(message.runId)
    .run()
  if (update.meta.changes !== 1) return

  const source = sourceFromMarketAsset(asset)
  const candleSet = await fetchProviderCandles(source, credentials, fetch, now)
  const candleCount = await persistCandles(
    db,
    message.runId,
    message.assetId,
    candleSet,
  )
  await finishRun(
    db,
    message.runId,
    message.assetId,
    candleCount,
    candleSet.sourceAsOfDate,
    now.toISOString(),
  )
}

export async function handleIngestionQueue(
  batch: QueueBatch<IngestionMessage>,
  db: D1Database,
  credentials: ProviderCredentials,
): Promise<void> {
  for (const message of batch.messages) {
    const body: unknown = message.body
    if (
      !isRecord(body) ||
      typeof body.assetId !== 'string' ||
      typeof body.runId !== 'string' ||
      !body.assetId ||
      !body.runId
    ) {
      console.error('Discarding malformed market-data queue message.')
      message.ack()
      continue
    }
    const { assetId, runId } = body

    if (batch.queue === INGEST_DEAD_LETTER_QUEUE) {
      await setRunFailed(
        db,
        runId,
        'MAX_RETRIES_EXCEEDED',
        new Date().toISOString(),
      )
      message.ack()
      continue
    }

    if (batch.queue !== INGEST_QUEUE) {
      console.error('Discarding message from an unexpected queue.')
      message.ack()
      continue
    }

    try {
      await processIngestion(
        db,
        credentials,
        { assetId, runId },
      )
      message.ack()
    } catch (error) {
      const code = ingestionErrorCode(error)
      console.error('Market-data ingestion failed.', {
        assetId,
        runId,
        code,
      })
      if (isRetryable(error)) {
        await setRunQueued(db, runId, code)
        message.retry({ delaySeconds: 60 })
      } else {
        await setRunFailed(db, runId, code, new Date().toISOString())
        message.ack()
      }
    }
  }
}

export async function scheduleEnabledAssetIngestion(
  db: D1Database,
  queue: QueueProducer,
): Promise<void> {
  const result = await db
    .prepare(
      `SELECT asset_id, symbol, display_name, provider, cmc_id,
              coinglass_market_type, coinglass_exchange, coinglass_symbol,
              enabled
       FROM market_assets
       WHERE enabled = 1
       ORDER BY asset_id`,
    )
    .all<MarketAssetRow>()

  const now = new Date().toISOString()
  for (const asset of result.results) {
    await enqueueAssetIngestion(db, queue, asset, now)
  }
}
