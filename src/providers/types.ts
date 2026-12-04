import type { MonthlyCandle } from '../domain/chotaxMetrics'

export interface CoinMarketCapAssetSource {
  readonly provider: 'coinmarketcap'
  readonly cmcId: number
  readonly symbol: string
}

export interface CoinGlassAssetSource {
  readonly provider: 'coinglass'
  readonly marketType: 'spot' | 'futures'
  readonly exchange: string
  readonly symbol: string
}

export type MarketAssetSource =
  | CoinMarketCapAssetSource
  | CoinGlassAssetSource

export interface ProviderCredentials {
  readonly COINMARKETCAP_API_KEY?: string
  readonly COINGLASS_API_KEY?: string
}

export interface ProviderCandleSet {
  readonly source: MarketAssetSource
  readonly quoteUnit: string | null
  readonly historicalCandles: readonly MonthlyCandle[]
  readonly currentMonth: MonthlyCandle
  readonly sourceAsOfDate: string
  readonly fetchedAt: string
}

export type ProviderFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>
