export type ProviderErrorCode =
  | 'MISSING_CREDENTIAL'
  | 'INVALID_ASSET_SOURCE'
  | 'UPSTREAM_HTTP_ERROR'
  | 'UPSTREAM_RATE_LIMITED'
  | 'UPSTREAM_API_ERROR'
  | 'INVALID_UPSTREAM_RESPONSE'
  | 'INCOMPLETE_HISTORY'

export class MarketDataProviderError extends Error {
  readonly provider: 'coinmarketcap' | 'coinglass'
  readonly code: ProviderErrorCode

  constructor(
    provider: 'coinmarketcap' | 'coinglass',
    code: ProviderErrorCode,
    message: string,
  ) {
    super(message)
    this.provider = provider
    this.code = code
    this.name = 'MarketDataProviderError'
  }
}
