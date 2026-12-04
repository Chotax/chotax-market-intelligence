import {
  calculateChotaxMetrics,
  type MonthlyCandle,
} from '../domain/chotaxMetrics'
import type { D1Database, MarketAssetRow } from '../storage/marketAssets'

interface SuccessfulRunRow {
  readonly run_id: string
  readonly provider: string
  readonly source_as_of_date: string
  readonly finished_at: string
}

interface StoredCandleRow extends MonthlyCandle {
  readonly candle_status: string
  readonly quote_unit: string | null
  readonly source_as_of_date: string
  readonly fetched_at: string
}

export class StoredAnalysisUnavailableError extends Error {
  constructor() {
    super('A complete stored candle snapshot is not available.')
    this.name = 'StoredAnalysisUnavailableError'
  }
}

export interface MarketAnalysisResponse {
  readonly dataOrigin: 'provider'
  readonly asset: {
    readonly assetId: string
    readonly symbol: string
    readonly displayName: string
    readonly provider: string
  }
  readonly snapshot: {
    readonly ingestionRunId: string
    readonly provider: string
    readonly quoteUnit: string | null
    readonly sourceAsOfDate: string
    readonly fetchedAt: string
  }
  readonly analysis: ReturnType<typeof calculateChotaxMetrics>
}

function isValidCandleRow(row: StoredCandleRow): boolean {
  return (
    typeof row.month === 'string' &&
    typeof row.low === 'number' &&
    typeof row.high === 'number' &&
    (row.candle_status === 'historical' || row.candle_status === 'current')
  )
}

export async function getLatestMarketAnalysis(
  db: D1Database,
  asset: MarketAssetRow,
): Promise<MarketAnalysisResponse | null> {
  const run = await db
    .prepare(
      `SELECT run_id, provider, source_as_of_date, finished_at
       FROM ingestion_runs
       WHERE asset_id = ? AND status = 'succeeded'
       ORDER BY finished_at DESC
       LIMIT 1`,
    )
    .bind(asset.asset_id)
    .first<SuccessfulRunRow>()
  if (!run) return null
  if (
    run.provider !== asset.provider ||
    !/^\d{4}-\d{2}-\d{2}$/.test(run.source_as_of_date) ||
    !Number.isFinite(new Date(run.finished_at).getTime())
  ) {
    throw new StoredAnalysisUnavailableError()
  }

  const result = await db
    .prepare(
      `SELECT month, low, high, candle_status, quote_unit,
              source_as_of_date, fetched_at
       FROM monthly_candles
       WHERE asset_id = ? AND ingestion_run_id = ?
       ORDER BY month`,
    )
    .bind(asset.asset_id, run.run_id)
    .all<StoredCandleRow>()

  const rows = result.results
  if (
    rows.length === 0 ||
    rows.length > 10_001 ||
    rows.some((row) => !isValidCandleRow(row))
  ) {
    throw new StoredAnalysisUnavailableError()
  }

  const currentRows = rows.filter((row) => row.candle_status === 'current')
  const historicalRows = rows.filter(
    (row) => row.candle_status === 'historical',
  )
  if (currentRows.length !== 1) throw new StoredAnalysisUnavailableError()

  const currentMonth = currentRows[0]
  if (
    rows.some(
      (row) =>
        row.source_as_of_date !== run.source_as_of_date ||
        row.fetched_at !== currentMonth.fetched_at ||
        row.quote_unit !== currentMonth.quote_unit,
    )
  ) {
    throw new StoredAnalysisUnavailableError()
  }
  const analysis = calculateChotaxMetrics(
    historicalRows,
    currentMonth,
  )

  return {
    dataOrigin: 'provider',
    asset: {
      assetId: asset.asset_id,
      symbol: asset.symbol,
      displayName: asset.display_name,
      provider: asset.provider,
    },
    snapshot: {
      ingestionRunId: run.run_id,
      provider: run.provider,
      quoteUnit: currentMonth.quote_unit,
      sourceAsOfDate: run.source_as_of_date,
      fetchedAt: currentMonth.fetched_at,
    },
    analysis,
  }
}
