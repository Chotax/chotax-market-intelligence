import { describe, expect, it } from 'vitest'
import { MarketDataProviderError } from './errors'
import { fetchCoinMarketCapCandles } from './coinmarketcap'
import type { ProviderFetch } from './types'

const NOW = new Date('2024-06-03T12:00:00.000Z')
const SOURCE = {
  provider: 'coinmarketcap',
  cmcId: 1,
  symbol: 'BTC',
} as const

// Synthetic provider payloads for adapter tests; not live market data.
function syntheticRow(
  date: string,
  low: number,
  high: number,
): (string | number)[] {
  return [
    1,
    high,
    low,
    1,
    1,
    1,
    `${date}T00:00:00.000Z`,
    `${date}T12:00:00.000Z`,
    `${date}T12:00:00.000Z`,
    `${date}T23:59:59.999Z`,
  ]
}

function success(data: unknown): Response {
  return new Response(
    JSON.stringify({
      data,
      status: { error_code: 0 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )
}

function fixtureFetcher(
  historicalMonths = ['2024-01', '2024-02', '2024-03', '2024-04', '2024-05'],
  latestDate = '2024-06-03',
): ProviderFetch {
  return async (input, init) => {
    const url = new URL(input.toString())
    const headers = new Headers(init?.headers)
    if (headers.get('X-CMC_PRO_API_KEY') !== 'synthetic-test-key') {
      throw new Error('Expected the key in the provider header')
    }

    if (url.pathname === '/v1/cryptocurrency/map') {
      return success([
        {
          id: 1,
          symbol: 'BTC',
          first_historical_data: '2024-01-02T00:00:00.000Z',
        },
      ])
    }
    if (url.pathname === '/v5/cryptocurrency/ohlcv/historical') {
      if (url.searchParams.get('interval') === '1M') {
        if (
          url.searchParams.get('id') !== String(SOURCE.cmcId) ||
          url.searchParams.get('count') !== '10000' ||
          url.searchParams.get('convert_id') !== '2781'
        ) {
          throw new Error('Expected the documented CMC monthly query')
        }
        return success(
          historicalMonths.map((month, index) =>
            syntheticRow(
              `${month}-01`,
              10 + index,
              20 + index,
            ),
          ),
        )
      }
      if (
        url.searchParams.get('interval') !== '1d' ||
        url.searchParams.get('time_start') !==
          '2024-06-01T00:00:00.000Z' ||
        url.searchParams.get('time_end') !== NOW.toISOString()
      ) {
        throw new Error('Expected the documented CMC current-month query')
      }
      return success([
        syntheticRow('2024-06-01', 20, 25),
        syntheticRow('2024-06-02', 18, 28),
      ])
    }
    if (url.pathname === '/v2/cryptocurrency/ohlcv/latest') {
      if (
        url.searchParams.get('id') !== String(SOURCE.cmcId) ||
        url.searchParams.get('convert_id') !== '2781'
      ) {
        throw new Error('Expected the documented CMC latest query')
      }
      return success({
        '1': {
          time_open: `${latestDate}T00:00:00.000Z`,
          quote: { USD: { low: 15, high: 30 } },
        },
      })
    }
    throw new Error(`Unexpected CoinMarketCap endpoint: ${url.pathname}`)
  }
}

describe('CoinMarketCap adapter', () => {
  it('normalizes complete monthly history and the available current-month range', async () => {
    const result = await fetchCoinMarketCapCandles(
      SOURCE,
      'synthetic-test-key',
      fixtureFetcher(),
      NOW,
    )

    expect(result.source).toEqual(SOURCE)
    expect(result.quoteUnit).toBe('USD')
    expect(result.historicalCandles).toHaveLength(5)
    expect(result.historicalCandles[0]).toEqual({
      month: '2024-01',
      low: 10,
      high: 20,
    })
    expect(result.currentMonth).toEqual({
      month: '2024-06',
      low: 15,
      high: 30,
    })
    expect(result.sourceAsOfDate).toBe('2024-06-03')
  })

  it('uses the latest completed current-month candle if today’s candle is not yet available', async () => {
    const result = await fetchCoinMarketCapCandles(
      SOURCE,
      'synthetic-test-key',
      fixtureFetcher(undefined, '2024-06-02'),
      NOW,
    )

    expect(result.currentMonth).toEqual({
      month: '2024-06',
      low: 18,
      high: 28,
    })
    expect(result.sourceAsOfDate).toBe('2024-06-02')
  })

  it('rejects gaps in claimed all-time monthly history', async () => {
    await expect(
      fetchCoinMarketCapCandles(
        SOURCE,
        'synthetic-test-key',
        fixtureFetcher(['2024-01', '2024-03', '2024-04', '2024-05']),
        NOW,
      ),
    ).rejects.toMatchObject({
      name: 'MarketDataProviderError',
      code: 'INCOMPLETE_HISTORY',
    })
  })

  it('fails explicitly when the provider key is missing', async () => {
    await expect(
      fetchCoinMarketCapCandles(SOURCE, undefined, fixtureFetcher(), NOW),
    ).rejects.toBeInstanceOf(MarketDataProviderError)
  })
})
