import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  handleIngestionQueue,
  type IngestionMessage,
  type QueueBatch,
  type QueueMessage,
} from './ingestion'
import type {
  D1Database,
  D1PreparedStatement,
  MarketAssetRow,
} from '../storage/marketAssets'
import type { ProviderCredentials } from '../providers/types'

const asset: MarketAssetRow = {
  asset_id: 'bitcoin',
  symbol: 'BTC',
  display_name: 'Bitcoin',
  provider: 'coinmarketcap',
  cmc_id: 1,
  coinglass_market_type: null,
  coinglass_exchange: null,
  coinglass_symbol: null,
  enabled: 1,
}

const coinglassAsset: MarketAssetRow = {
  asset_id: 'bitcoin-spot',
  symbol: 'BTC',
  display_name: 'Bitcoin',
  provider: 'coinglass',
  cmc_id: null,
  coinglass_market_type: 'spot',
  coinglass_exchange: 'Binance',
  coinglass_symbol: 'BTCUSDT',
  enabled: 1,
}

function fakeDatabase(marketAsset = asset) {
  const run = {
    run_id: 'run-1',
    asset_id: marketAsset.asset_id,
    provider: marketAsset.provider,
    status: 'queued',
    error_code: null as string | null,
  }
  const db: D1Database = {
    prepare(query) {
      let values: (string | number | null)[] = []
      let statement: D1PreparedStatement
      statement = {
        bind(...bound) {
          values = bound
          return statement
        },
        async first<T>() {
          if (query.includes('FROM ingestion_runs')) return run as T
          if (query.includes('FROM market_assets')) return marketAsset as T
          return null
        },
        async all<T>() {
          return { results: [] as T[], success: true }
        },
        async run() {
          if (query.includes("SET status = 'running'")) {
            run.status = 'running'
          }
          if (query.includes("SET status = 'failed'")) {
            run.status = 'failed'
            run.error_code = String(values[0])
          }
          if (query.includes("SET status = 'queued'")) {
            run.status = 'queued'
            run.error_code = String(values[0])
          }
          return { success: true, meta: { changes: 1 } }
        },
      }
      return statement
    },
    async batch() {
      return []
    },
  }
  return { db, run }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

function queueMessage(
  body: IngestionMessage,
): QueueMessage<IngestionMessage> & { acked: boolean; retried: boolean } {
  return {
    body,
    acked: false,
    retried: false,
    ack() {
      this.acked = true
    },
    retry() {
      this.retried = true
    },
  }
}

describe('market-data ingestion queue', () => {
  it('records missing provider credentials as a visible failed run', async () => {
    const { db, run } = fakeDatabase()
    const message = queueMessage({
      assetId: asset.asset_id,
      runId: 'run-1',
    })
    const batch: QueueBatch<IngestionMessage> = {
      queue: 'chotax-market-intelligence-ingest',
      messages: [message],
    }

    await handleIngestionQueue(
      batch,
      db,
      {} satisfies ProviderCredentials,
    )

    expect(run.status).toBe('failed')
    expect(run.error_code).toBe('MISSING_CREDENTIAL')
    expect(message.acked).toBe(true)
    expect(message.retried).toBe(false)
  })

  it('marks exhausted dead-letter messages as failed', async () => {
    const { db, run } = fakeDatabase()
    run.status = 'queued'
    const message = queueMessage({
      assetId: asset.asset_id,
      runId: 'run-1',
    })
    const batch: QueueBatch<IngestionMessage> = {
      queue: 'chotax-market-intelligence-ingest-dlq',
      messages: [message],
    }

    await handleIngestionQueue(batch, db, {})

    expect(run.status).toBe('failed')
    expect(run.error_code).toBe('MAX_RETRIES_EXCEEDED')
    expect(message.acked).toBe(true)
  })

  it('retries CoinGlass business-code rate limits', async () => {
    const { db, run } = fakeDatabase(coinglassAsset)
    const message = queueMessage({
      assetId: coinglassAsset.asset_id,
      runId: 'run-1',
    })
    const batch: QueueBatch<IngestionMessage> = {
      queue: 'chotax-market-intelligence-ingest',
      messages: [message],
    }
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(JSON.stringify({ code: '429', data: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    )

    await handleIngestionQueue(batch, db, {
      COINGLASS_API_KEY: 'synthetic-test-key',
    })

    expect(run.status).toBe('queued')
    expect(run.error_code).toBe('UPSTREAM_RATE_LIMITED')
    expect(message.retried).toBe(true)
    expect(message.acked).toBe(false)
  })
})
