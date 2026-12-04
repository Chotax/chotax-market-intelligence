import { validateMonthlyCandle, type MonthlyCandle } from '../domain/chotaxMetrics'
import {
  MarketDataProviderError,
  type ProviderErrorCode,
} from './errors'
import type {
  CoinMarketCapAssetSource,
  ProviderCandleSet,
  ProviderFetch,
} from './types'

const BASE_URL = 'https://pro-api.coinmarketcap.com'
const USD_CURRENCY_ID = '2781'
const MAX_MONTHS = '10000'

type JsonRecord = Record<string, unknown>

interface ProviderCandleRow extends MonthlyCandle {
  readonly date: string
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function providerError(
  message: string,
  code: ProviderErrorCode = 'INVALID_UPSTREAM_RESPONSE',
) {
  return new MarketDataProviderError('coinmarketcap', code, message)
}

async function fetchJson(
  url: URL,
  apiKey: string,
  fetcher: ProviderFetch,
): Promise<unknown> {
  let response: Response
  try {
    response = await fetcher(url, {
      headers: {
        Accept: 'application/json',
        'X-CMC_PRO_API_KEY': apiKey,
      },
      signal: AbortSignal.timeout(10_000),
    })
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new MarketDataProviderError(
        'coinmarketcap',
        'UPSTREAM_HTTP_ERROR',
        'CoinMarketCap request timed out.',
      )
    }
    throw error
  }

  if (!response.ok) {
    throw new MarketDataProviderError(
      'coinmarketcap',
      'UPSTREAM_HTTP_ERROR',
      `CoinMarketCap returned HTTP ${response.status}.`,
    )
  }

  let payload: unknown
  try {
    payload = await response.json()
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw providerError('CoinMarketCap returned invalid JSON.')
    }
    throw error
  }

  if (!isRecord(payload) || !isRecord(payload.status)) {
    throw providerError('CoinMarketCap response is missing its status object.')
  }
  if (payload.status.error_code !== 0 && payload.status.error_code !== '0') {
    throw new MarketDataProviderError(
      'coinmarketcap',
      'UPSTREAM_API_ERROR',
      'CoinMarketCap rejected the data request.',
    )
  }
  return payload
}

function dayFromDate(value: unknown): string {
  if (typeof value !== 'string') {
    throw providerError('CoinMarketCap returned a candle without a timestamp.')
  }
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) {
    throw providerError('CoinMarketCap returned an invalid candle timestamp.')
  }
  return date.toISOString().slice(0, 10)
}

function numericValue(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw providerError(`CoinMarketCap returned an invalid ${field} value.`)
  }
  return value
}

function parseCandleRows(value: unknown, label: string): ProviderCandleRow[] {
  if (!Array.isArray(value)) {
    throw providerError(`CoinMarketCap ${label} data is not an array.`)
  }
  return value.map((row) => {
    if (!Array.isArray(row) || row.length < 10) {
      throw providerError(`CoinMarketCap returned an invalid ${label} candle.`)
    }
    const date = dayFromDate(row[6])
    const candle = {
      date,
      month: date.slice(0, 7),
      high: numericValue(row[1], 'high'),
      low: numericValue(row[2], 'low'),
    }
    try {
      validateMonthlyCandle(candle, `CoinMarketCap ${label}`)
    } catch (error) {
      if (error instanceof Error) {
        throw providerError(error.message)
      }
      throw error
    }
    return candle
  })
}

function monthIndex(month: string): number {
  const [year, value] = month.split('-').map(Number)
  return year * 12 + value - 1
}

function assertContinuousMonths(
  candles: readonly MonthlyCandle[],
  firstMonth: string,
  lastMonth: string,
): void {
  let expected = monthIndex(firstMonth)
  const last = monthIndex(lastMonth)
  for (const candle of candles) {
    if (expected > last || monthIndex(candle.month) !== expected) {
      throw new MarketDataProviderError(
        'coinmarketcap',
        'INCOMPLETE_HISTORY',
        'CoinMarketCap historical monthly coverage is incomplete.',
      )
    }
    expected += 1
  }
  if (expected !== last + 1) {
    throw new MarketDataProviderError(
      'coinmarketcap',
      'INCOMPLETE_HISTORY',
      'CoinMarketCap historical monthly coverage is incomplete.',
    )
  }
}

function buildUrl(path: string, params: Record<string, string>): URL {
  const url = new URL(path, BASE_URL)
  url.search = new URLSearchParams(params).toString()
  return url
}

function requireCmcId(value: number, symbol: string): void {
  if (!Number.isSafeInteger(value) || value <= 0 || !symbol.trim()) {
    throw new MarketDataProviderError(
      'coinmarketcap',
      'INVALID_ASSET_SOURCE',
      'CoinMarketCap source requires a positive ID and symbol.',
    )
  }
}

function requiredRecord(value: unknown, field: string): JsonRecord {
  if (!isRecord(value)) {
    throw providerError(`CoinMarketCap response is missing ${field}.`)
  }
  return value
}

function firstHistoricalDate(
  payload: unknown,
  source: CoinMarketCapAssetSource,
): string {
  const data = requiredRecord(payload, 'mapping data').data
  if (!Array.isArray(data)) {
    throw providerError('CoinMarketCap mapping data is not an array.')
  }
  const match = data.find(
    (item) => isRecord(item) && item.id === source.cmcId,
  )
  if (!isRecord(match) || typeof match.first_historical_data !== 'string') {
    throw new MarketDataProviderError(
      'coinmarketcap',
      'INCOMPLETE_HISTORY',
      'CoinMarketCap did not return the asset history start date.',
    )
  }
  return dayFromDate(match.first_historical_data)
}

function parseCurrentDay(payload: unknown, source: CoinMarketCapAssetSource) {
  const data = requiredRecord(payload, 'current-day data').data
  const asset = requiredRecord(
    requiredRecord(data, 'current-day asset map')[String(source.cmcId)],
    'current-day asset',
  )
  const quote = requiredRecord(asset.quote, 'current-day quote')
  const usd = requiredRecord(quote.USD, 'USD quote')
  if (typeof asset.time_open !== 'string') {
    throw providerError('CoinMarketCap current-day data is missing its timestamp.')
  }
  return {
    date: dayFromDate(asset.time_open),
    high: numericValue(usd.high, 'current-day high'),
    low: numericValue(usd.low, 'current-day low'),
  }
}

function previousMonth(month: string): string {
  const [year, monthNumber] = month.split('-').map(Number)
  const date = new Date(Date.UTC(year, monthNumber - 2, 1))
  return date.toISOString().slice(0, 7)
}

export async function fetchCoinMarketCapCandles(
  source: CoinMarketCapAssetSource,
  apiKey: string | undefined,
  fetcher: ProviderFetch = fetch,
  now = new Date(),
): Promise<ProviderCandleSet> {
  requireCmcId(source.cmcId, source.symbol)
  if (!apiKey) {
    throw new MarketDataProviderError(
      'coinmarketcap',
      'MISSING_CREDENTIAL',
      'CoinMarketCap API key is not configured.',
    )
  }
  if (!Number.isFinite(now.getTime())) {
    throw new TypeError('The provider timestamp must be a valid Date.')
  }

  const currentMonth = now.toISOString().slice(0, 7)
  const currentDate = now.toISOString().slice(0, 10)
  const currentMonthStart = `${currentMonth}-01T00:00:00.000Z`
  const id = String(source.cmcId)

  const [mapPayload, historyPayload] = await Promise.all([
    fetchJson(
      buildUrl('/v1/cryptocurrency/map', {
        symbol: source.symbol,
        aux: 'first_historical_data',
      }),
      apiKey,
      fetcher,
    ),
    fetchJson(
      buildUrl('/v5/cryptocurrency/ohlcv/historical', {
        id,
        interval: '1M',
        count: MAX_MONTHS,
        convert_id: USD_CURRENCY_ID,
      }),
      apiKey,
      fetcher,
    ),
  ])

  const firstDate = firstHistoricalDate(mapPayload, source)
  const historicalData = requiredRecord(historyPayload, 'historical data').data
  const historicalCandles = parseCandleRows(
    historicalData,
    'monthly historical',
  )
    .map(({ month, low, high }) => ({ month, low, high }))
    .filter((candle) => candle.month < currentMonth)
    .sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0))

  const firstMonth = firstDate.slice(0, 7)
  const lastCompletedMonth = previousMonth(currentMonth)
  assertContinuousMonths(
    historicalCandles,
    firstMonth,
    lastCompletedMonth,
  )

  const [currentDailyPayload, latestPayload] = await Promise.all([
    fetchJson(
      buildUrl('/v5/cryptocurrency/ohlcv/historical', {
        id,
        interval: '1d',
        time_start: currentMonthStart,
        time_end: now.toISOString(),
        convert_id: USD_CURRENCY_ID,
      }),
      apiKey,
      fetcher,
    ),
    fetchJson(
      buildUrl('/v2/cryptocurrency/ohlcv/latest', {
        id,
        convert_id: USD_CURRENCY_ID,
      }),
      apiKey,
      fetcher,
    ),
  ])

  const firstDateInCurrentMonth =
    firstDate.slice(0, 7) === currentMonth
      ? firstDate
      : `${currentMonth}-01`
  const todayStart = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  )
  const expectedFirstDay = new Date(`${firstDateInCurrentMonth}T00:00:00Z`)
  const completedDailyCandles = parseCandleRows(
    requiredRecord(currentDailyPayload, 'current-month daily data').data,
    'current-month daily',
  )
  const lowHighByDate = new Map<string, { low: number; high: number }>()
  for (const candle of completedDailyCandles) {
    const dayStart = new Date(`${candle.date}T00:00:00Z`).getTime()
    if (candle.month !== currentMonth) continue
    const date = candle.date
    if (date.slice(0, 7) !== currentMonth || dayStart >= todayStart) continue
    if (lowHighByDate.has(date)) {
      throw new MarketDataProviderError(
        'coinmarketcap',
        'INCOMPLETE_HISTORY',
        'CoinMarketCap returned duplicate current-month daily candles.',
      )
    }
    lowHighByDate.set(date, { low: candle.low, high: candle.high })
  }

  for (
    let expectedDay = expectedFirstDay.getTime();
    expectedDay < todayStart;
    expectedDay += 86_400_000
  ) {
    const expectedDate = new Date(expectedDay).toISOString().slice(0, 10)
    if (!lowHighByDate.has(expectedDate)) {
      throw new MarketDataProviderError(
        'coinmarketcap',
        'INCOMPLETE_HISTORY',
        'CoinMarketCap current-month daily coverage is incomplete.',
      )
    }
  }

  const latest = parseCurrentDay(latestPayload, source)
  if (latest.date > currentDate) {
    throw new MarketDataProviderError(
      'coinmarketcap',
      'INVALID_UPSTREAM_RESPONSE',
      'CoinMarketCap returned a future current-day candle.',
    )
  }

  const currentValues = [...lowHighByDate.values()]
  if (latest.date === currentDate) currentValues.push(latest)
  if (currentValues.length === 0) {
    throw new MarketDataProviderError(
      'coinmarketcap',
      'INCOMPLETE_HISTORY',
      'CoinMarketCap did not return current-month candle data.',
    )
  }
  const currentCandle: MonthlyCandle = {
    month: currentMonth,
    low: Math.min(...currentValues.map(({ low }) => low)),
    high: Math.max(...currentValues.map(({ high }) => high)),
  }
  validateMonthlyCandle(currentCandle, 'CoinMarketCap current-month')
  const completedDailyDates = [...lowHighByDate.keys()].sort()
  const sourceAsOfDate =
    latest.date === currentDate
      ? latest.date
      : completedDailyDates[completedDailyDates.length - 1]
  if (!sourceAsOfDate) {
    throw new MarketDataProviderError(
      'coinmarketcap',
      'INCOMPLETE_HISTORY',
      'CoinMarketCap did not return a current-month source timestamp.',
    )
  }

  return {
    source,
    quoteUnit: 'USD',
    historicalCandles,
    currentMonth: currentCandle,
    sourceAsOfDate,
    fetchedAt: now.toISOString(),
  }
}
