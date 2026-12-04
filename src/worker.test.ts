import { describe, expect, it } from 'vitest'
import worker from './worker'
import type {
  D1Database,
  D1PreparedStatement,
  MarketAssetRow,
} from './storage/marketAssets'

const assets = {
  fetch: async () => new Response('asset'),
}

const history = [
  { month: '2024-01', low: 10, high: 12 },
  { month: '2024-02', low: 8, high: 10 },
  { month: '2024-03', low: 9, high: 11 },
  { month: '2024-04', low: 7, high: 9 },
  { month: '2024-05', low: 6, high: 8 },
]

function fakeDatabase(seed: MarketAssetRow[] = []): D1Database {
  const rows = [...seed]
  return {
    prepare(query) {
      let values: (string | number | null)[] = []
      let statement: D1PreparedStatement
      statement = {
        bind(...bound) {
          values = bound
          return statement
        },
        async first<T>() {
          if (query.includes('FROM market_assets')) {
            const assetId = values[0]
            const row = rows.find((asset) => asset.asset_id === assetId)
            return (row ?? null) as T | null
          }
          return null
        },
        async all<T>() {
          const matching = query.includes('WHERE enabled = 1')
            ? rows.filter((asset) => asset.enabled === 1)
            : rows
          return { results: matching as T[], success: true }
        },
        async run() {
          if (query.includes('INSERT OR IGNORE INTO market_assets')) {
            const [
              assetId,
              symbol,
              displayName,
              provider,
              cmcId,
              marketType,
              exchange,
              providerSymbol,
            ] = values
            const row: MarketAssetRow = {
              asset_id: String(assetId),
              symbol: String(symbol),
              display_name: String(displayName),
              provider: String(provider),
              cmc_id: typeof cmcId === 'number' ? cmcId : null,
              coinglass_market_type:
                typeof marketType === 'string' ? marketType : null,
              coinglass_exchange:
                typeof exchange === 'string' ? exchange : null,
              coinglass_symbol:
                typeof providerSymbol === 'string' ? providerSymbol : null,
              enabled: 1,
            }
            if (rows.some((asset) => asset.asset_id === row.asset_id)) {
              return { success: true, meta: { changes: 0 } }
            }
            rows.push(row)
            return { success: true, meta: { changes: 1 } }
          }
          return { success: true, meta: { changes: 0 } }
        },
      }
      return statement
    },
    async batch() {
      return []
    },
  }
}

describe('market-intelligence Worker', () => {
  it('reports calculation readiness without claiming live market data', async () => {
    const response = await worker.fetch(
      new Request('https://example.test/api/health'),
      { ASSETS: assets },
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      status: 'ok',
      analysis: 'ready',
      storage: 'setup-required',
      ingestionQueue: 'setup-required',
      marketData: 'setup-required',
    })
  })

  it('reports explicit setup errors when D1-backed assets are requested without storage', async () => {
    const response = await worker.fetch(
      new Request('https://example.test/api/assets'),
      { ASSETS: assets },
    )

    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      error: { code: 'STORAGE_NOT_CONFIGURED' },
    })
  })

  it('lists enabled assets from D1 without returning secret data', async () => {
    const response = await worker.fetch(
      new Request('https://example.test/api/assets'),
      {
        ASSETS: assets,
        DB: fakeDatabase([
          {
            asset_id: 'bitcoin',
            symbol: 'BTC',
            display_name: 'Bitcoin',
            provider: 'coinmarketcap',
            cmc_id: 1,
            coinglass_market_type: null,
            coinglass_exchange: null,
            coinglass_symbol: null,
            enabled: 1,
          },
        ]),
      },
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      assets: [
        {
          assetId: 'bitcoin',
          symbol: 'BTC',
          provider: 'coinmarketcap',
          source: { cmcId: 1 },
        },
      ],
    })
  })

  it('requires an admin bearer token before creating provider configuration', async () => {
    const request = new Request('https://example.test/api/admin/assets', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        assetId: 'bitcoin',
        symbol: 'BTC',
        displayName: 'Bitcoin',
        provider: 'coinmarketcap',
        cmcId: 1,
      }),
    })
    const missing = await worker.fetch(request, {
      ASSETS: assets,
      DB: fakeDatabase(),
    })
    const unauthorized = await worker.fetch(
      new Request(request.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer incorrect-token',
        },
        body: JSON.stringify({
          assetId: 'bitcoin',
          symbol: 'BTC',
          displayName: 'Bitcoin',
          provider: 'coinmarketcap',
          cmcId: 1,
        }),
      }),
      {
        ASSETS: assets,
        DB: fakeDatabase(),
        MARKET_ADMIN_TOKEN: 'a-secure-test-token-that-is-long-enough-123456',
      },
    )

    expect(missing.status).toBe(503)
    expect(await missing.json()).toMatchObject({
      error: { code: 'ADMIN_AUTH_NOT_CONFIGURED' },
    })
    expect(unauthorized.status).toBe(401)
    expect(await unauthorized.json()).toMatchObject({
      error: { code: 'UNAUTHORIZED' },
    })
  })

  it('creates a valid asset only when the configured admin token matches', async () => {
    const response = await worker.fetch(
      new Request('https://example.test/api/admin/assets', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer a-secure-test-token-that-is-long-enough-123456',
        },
        body: JSON.stringify({
          assetId: 'bitcoin',
          symbol: ' BTC ',
          displayName: ' Bitcoin ',
          provider: 'coinmarketcap',
          cmcId: 1,
        }),
      }),
      {
        ASSETS: assets,
        DB: fakeDatabase(),
        MARKET_ADMIN_TOKEN: 'a-secure-test-token-that-is-long-enough-123456',
      },
    )

    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({
      asset: {
        assetId: 'bitcoin',
        symbol: 'BTC',
        displayName: 'Bitcoin',
        source: { cmcId: 1 },
      },
    })
  })

  it('returns a calculated analysis for valid supplied candles', async () => {
    const response = await worker.fetch(
      new Request('https://example.test/api/analyze', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          history,
          currentMonth: { month: '2024-06', low: 5, high: 9 },
        }),
      }),
      { ASSETS: assets },
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({
      analysis: {
        status: 'ok',
        currentMonth: '2024-06',
      },
      dataOrigin: 'user-supplied',
    })
    expect(body.analysis.crr).toHaveLength(5)
    expect(body.analysis.crr[0]).toEqual({
      rank: 1,
      month: '2024-05',
      value: 33.33333333333333,
    })
  })

  it('returns explicit errors for insufficient history and invalid candle data', async () => {
    const insufficient = await worker.fetch(
      new Request('https://example.test/api/analyze', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          history: history.slice(0, 4),
          currentMonth: { month: '2024-06', low: 5, high: 9 },
        }),
      }),
      { ASSETS: assets },
    )
    const invalid = await worker.fetch(
      new Request('https://example.test/api/analyze', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          history: [{ ...history[0], low: 0 }, ...history.slice(1)],
          currentMonth: { month: '2024-06', low: 5, high: 9 },
        }),
      }),
      { ASSETS: assets },
    )

    expect(insufficient.status).toBe(422)
    expect(await insufficient.json()).toMatchObject({
      error: { code: 'INSUFFICIENT_HISTORY' },
      analysis: { status: 'insufficient-history', required: 5, available: 4 },
      dataOrigin: 'user-supplied',
    })
    expect(invalid.status).toBe(422)
    expect(await invalid.json()).toMatchObject({
      error: { code: 'INVALID_CANDLE' },
    })
  })

  it('rejects malformed or oversized request bodies', async () => {
    const malformed = await worker.fetch(
      new Request('https://example.test/api/analyze', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{',
      }),
      { ASSETS: assets },
    )
    const oversized = await worker.fetch(
      new Request('https://example.test/api/analyze', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: ' '.repeat(512 * 1024 + 1),
      }),
      { ASSETS: assets },
    )

    expect(malformed.status).toBe(400)
    expect(await malformed.json()).toMatchObject({
      error: { code: 'INVALID_JSON' },
    })
    expect(oversized.status).toBe(413)
  })

  it('keeps API misses separate from the static asset fallback', async () => {
    const apiMiss = await worker.fetch(
      new Request('https://example.test/api/missing'),
      { ASSETS: assets },
    )
    const page = await worker.fetch(
      new Request('https://example.test/projects'),
      { ASSETS: assets },
    )

    expect(apiMiss.status).toBe(404)
    expect(page.status).toBe(200)
    expect(await page.text()).toBe('asset')
  })

  it('returns explicit method and media-type errors', async () => {
    const wrongMethod = await worker.fetch(
      new Request('https://example.test/api/analyze'),
      { ASSETS: assets },
    )
    const wrongMediaType = await worker.fetch(
      new Request('https://example.test/api/analyze', {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: '{}',
      }),
      { ASSETS: assets },
    )

    expect(wrongMethod.status).toBe(405)
    expect(wrongMethod.headers.get('allow')).toBe('POST')
    expect(wrongMediaType.status).toBe(415)
  })
})
