import { fetchCoinGlassCandles } from './coinglass'
import { fetchCoinMarketCapCandles } from './coinmarketcap'
import type {
  MarketAssetSource,
  ProviderCandleSet,
  ProviderCredentials,
  ProviderFetch,
} from './types'

export function fetchProviderCandles(
  source: MarketAssetSource,
  credentials: ProviderCredentials,
  fetcher: ProviderFetch = fetch,
  now = new Date(),
): Promise<ProviderCandleSet> {
  if (source.provider === 'coinmarketcap') {
    return fetchCoinMarketCapCandles(
      source,
      credentials.COINMARKETCAP_API_KEY,
      fetcher,
      now,
    )
  }
  return fetchCoinGlassCandles(
    source,
    credentials.COINGLASS_API_KEY,
    fetcher,
    now,
  )
}
