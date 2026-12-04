import type {
  CoinGlassAssetSource,
  CoinMarketCapAssetSource,
  MarketAssetSource,
} from '../providers/types'

export interface D1RunResult {
  readonly success: boolean
  readonly meta: {
    readonly changes: number
  }
}

export interface D1PreparedStatement {
  bind(...values: (string | number | null)[]): D1PreparedStatement
  first<T = Record<string, unknown>>(): Promise<T | null>
  all<T = Record<string, unknown>>(): Promise<{
    readonly results: T[]
    readonly success: boolean
  }>
  run(): Promise<D1RunResult>
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement
  batch(statements: D1PreparedStatement[]): Promise<D1RunResult[]>
}

export interface MarketAssetInput {
  readonly assetId: string
  readonly symbol: string
  readonly displayName: string
  readonly source: MarketAssetSource
}

export interface MarketAssetRow {
  readonly asset_id: string
  readonly symbol: string
  readonly display_name: string
  readonly provider: string
  readonly cmc_id: number | null
  readonly coinglass_market_type: string | null
  readonly coinglass_exchange: string | null
  readonly coinglass_symbol: string | null
  readonly enabled: number
}

export class InvalidStoredAssetError extends Error {
  constructor() {
    super('Stored market asset has an invalid provider configuration.')
    this.name = 'InvalidStoredAssetError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function boundedText(
  value: unknown,
  maximumLength: number,
  pattern?: RegExp,
): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= maximumLength &&
    (!pattern || pattern.test(value))
  )
}

export function parseMarketAssetInput(
  value: unknown,
): MarketAssetInput | null {
  if (
    !isRecord(value) ||
    !boundedText(value.assetId, 63, /^[a-z0-9][a-z0-9-]*$/) ||
    !boundedText(value.symbol, 20) ||
    !boundedText(value.displayName, 100)
  ) {
    return null
  }

  const symbol = value.symbol.trim()
  const displayName = value.displayName.trim()

  if (
    value.provider === 'coinmarketcap' &&
    typeof value.cmcId === 'number' &&
    Number.isSafeInteger(value.cmcId) &&
    value.cmcId > 0
  ) {
    const source: CoinMarketCapAssetSource = {
      provider: 'coinmarketcap',
      cmcId: value.cmcId,
      symbol,
    }
    return {
      assetId: value.assetId,
      symbol,
      displayName,
      source,
    }
  }

  if (
    value.provider === 'coinglass' &&
    (value.marketType === 'spot' || value.marketType === 'futures') &&
    boundedText(value.exchange, 100) &&
    boundedText(value.providerSymbol, 100)
  ) {
    const exchange = value.exchange.trim()
    const providerSymbol = value.providerSymbol.trim()
    const source: CoinGlassAssetSource = {
      provider: 'coinglass',
      marketType: value.marketType,
      exchange,
      symbol: providerSymbol,
    }
    return {
      assetId: value.assetId,
      symbol,
      displayName,
      source,
    }
  }

  return null
}

export function sourceFromMarketAsset(
  row: MarketAssetRow,
): MarketAssetSource {
  if (
    row.provider === 'coinmarketcap' &&
    row.cmc_id !== null &&
    Number.isSafeInteger(row.cmc_id) &&
    row.cmc_id > 0
  ) {
    return {
      provider: 'coinmarketcap',
      cmcId: row.cmc_id,
      symbol: row.symbol,
    }
  }

  if (
    row.provider === 'coinglass' &&
    (row.coinglass_market_type === 'spot' ||
      row.coinglass_market_type === 'futures') &&
    row.coinglass_exchange &&
    row.coinglass_symbol
  ) {
    return {
      provider: 'coinglass',
      marketType: row.coinglass_market_type,
      exchange: row.coinglass_exchange,
      symbol: row.coinglass_symbol,
    }
  }

  throw new InvalidStoredAssetError()
}

export async function createMarketAsset(
  db: D1Database,
  input: MarketAssetInput,
  now: string,
): Promise<boolean> {
  const { source } = input
  const providerFields =
    source.provider === 'coinmarketcap'
      ? [source.cmcId, null, null, null]
      : [null, source.marketType, source.exchange, source.symbol]

  const result = await db
    .prepare(
      `INSERT OR IGNORE INTO market_assets (
        asset_id, symbol, display_name, provider, cmc_id,
        coinglass_market_type, coinglass_exchange, coinglass_symbol,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      input.assetId,
      input.symbol,
      input.displayName,
      source.provider,
      ...providerFields,
      now,
      now,
    )
    .run()

  return result.meta.changes === 1
}

export async function getMarketAsset(
  db: D1Database,
  assetId: string,
): Promise<MarketAssetRow | null> {
  return db
    .prepare(
      `SELECT asset_id, symbol, display_name, provider, cmc_id,
              coinglass_market_type, coinglass_exchange, coinglass_symbol,
              enabled
       FROM market_assets
       WHERE asset_id = ?`,
    )
    .bind(assetId)
    .first<MarketAssetRow>()
}

export async function listEnabledMarketAssets(
  db: D1Database,
): Promise<MarketAssetRow[]> {
  const result = await db
    .prepare(
      `SELECT asset_id, symbol, display_name, provider, cmc_id,
              coinglass_market_type, coinglass_exchange, coinglass_symbol,
              enabled
       FROM market_assets
       WHERE enabled = 1
       ORDER BY symbol, asset_id`,
    )
    .all<MarketAssetRow>()
  return result.results
}
