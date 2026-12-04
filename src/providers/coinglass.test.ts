import { describe, expect, it } from 'vitest'
import { MarketDataProviderError } from './errors'
import { fetchCoinGlassCandles } from './coinglass'
import type { CoinGlassAssetSource, ProviderFetch } from './types'

const NOW = new Date('1970-06-03T12:00:00.000Z')
const SPOT_SOURCE: CoinGlassAssetSource = {
  provider: 'coinglass',
  marketType: 'spot',
  exchange: 'Binance',
  symbol: 'BTCUSDT',
}

// Synthetic provider payloads for adapter tests; not live market data.
function syntheticDailyRows(
  skipDate?: string,
): { time: number; low: string; high: string }[] {
  const rows: { time: number; low: string; high: string }[] = []
  for (
    let time = Date.UTC(1970, 0, 1);
    time <= NOW.getTime();
    time += 86_400_000
  ) {
    const date = new Date(time).toISOString().slice(0, 10)
    if (date === skipDate) continue
    const month = new Date(time).getUTCMonth() + 1
    rows.push({
      time,
      low: String(10 + month),
      high: String(20 + month),
    })
  }
  return rows
}

function fixtureFetcher(
  marketType: 'spot' | 'futures',
  skipDate?: string,
): ProviderFetch {
  const rows = syntheticDailyRows(skipDate)
  return async (input, init) => {
    const url = new URL(input.toString())
    const expectedPath =
      marketType === 'spot'
        ? '/api/spot/price/history'
        : '/api/futures/price/history'
    if (url.pathname !== expectedPath) {
      throw new Error(`Unexpected CoinGlass endpoint: ${url.pathname}`)
    }
    if (
      url.searchParams.get('interval') !== '1d' ||
      url.searchParams.get('limit') !== '1000' ||
      url.searchParams.get('exchange') !== SPOT_SOURCE.exchange ||
      url.searchParams.get('symbol') !== SPOT_SOURCE.symbol
    ) {
      throw new Error('Expected the documented CoinGlass daily query')
    }
    if (new Headers(init?.headers).get('CG-API-KEY') !== 'synthetic-test-key') {
      throw new Error('Expected the key in the provider header')
    }
    const startTime = Number(url.searchParams.get('start_time'))
    const endTime = Number(url.searchParams.get('end_time'))
    const data = rows.filter(
      (row) => row.time >= startTime && row.time < endTime,
    )
    return new Response(JSON.stringify({ code: '0', data }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
}

describe('CoinGlass adapter', () => {
  it('aggregates daily spot candles into UTC monthly candles and retains source provenance', async () => {
    const result = await fetchCoinGlassCandles(
      SPOT_SOURCE,
      'synthetic-test-key',
      fixtureFetcher('spot'),
      NOW,
    )

    expect(result.source).toEqual(SPOT_SOURCE)
    expect(result.quoteUnit).toBeNull()
    expect(result.historicalCandles).toHaveLength(5)
    expect(result.historicalCandles[0]).toEqual({
      month: '1970-01',
      low: 11,
      high: 21,
    })
    expect(result.currentMonth).toEqual({
      month: '1970-06',
      low: 16,
      high: 26,
    })
    expect(result.sourceAsOfDate).toBe('1970-06-03')
  })

  it('uses the selected futures endpoint for a per-asset futures source', async () => {
    const result = await fetchCoinGlassCandles(
      { ...SPOT_SOURCE, marketType: 'futures' },
      'synthetic-test-key',
      fixtureFetcher('futures'),
      NOW,
    )

    expect(result.source).toMatchObject({
      provider: 'coinglass',
      marketType: 'futures',
    })
    expect(result.currentMonth.month).toBe('1970-06')
  })

  it('rejects daily history gaps rather than treating partial coverage as complete', async () => {
    await expect(
      fetchCoinGlassCandles(
        SPOT_SOURCE,
        'synthetic-test-key',
        fixtureFetcher('spot', '1970-02-02'),
        NOW,
      ),
    ).rejects.toMatchObject({
      name: 'MarketDataProviderError',
      code: 'INCOMPLETE_HISTORY',
    })
  })

  it('fails explicitly when the provider key is missing', async () => {
    await expect(
      fetchCoinGlassCandles(SPOT_SOURCE, undefined, fixtureFetcher('spot'), NOW),
    ).rejects.toBeInstanceOf(MarketDataProviderError)
  })
})
