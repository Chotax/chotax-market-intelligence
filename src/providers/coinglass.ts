import { validateMonthlyCandle, type MonthlyCandle } from '../domain/chotaxMetrics'
import {
  MarketDataProviderError,
  type ProviderErrorCode,
} from './errors'
import type {
  CoinGlassAssetSource,
  ProviderCandleSet,
  ProviderFetch,
} from './types'

const BASE_URL = 'https://open-api-v4.coinglass.com'
const DAY_MS = 86_400_000
const MAX_DAILY_ROWS = 1000
const SEGMENT_MS = DAY_MS * MAX_DAILY_ROWS
const EARLIEST_SUPPORTED_TIME = Date.UTC(1970, 0, 1)

type JsonRecord = Record<string, unknown>

interface DailyCandle {
  readonly date: string
  readonly high: number
  readonly low: number
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function providerError(
  message: string,
  code: ProviderErrorCode = 'INVALID_UPSTREAM_RESPONSE',
): MarketDataProviderError {
  return new MarketDataProviderError('coinglass', code, message)
}

function buildUrl(
  source: CoinGlassAssetSource,
  startTime: number,
  endTime: number,
): URL {
  const marketPath =
    source.marketType === 'spot'
      ? '/api/spot/price/history'
      : '/api/futures/price/history'
  const url = new URL(marketPath, BASE_URL)
  url.search = new URLSearchParams({
    exchange: source.exchange,
    symbol: source.symbol,
    interval: '1d',
    limit: String(MAX_DAILY_ROWS),
    start_time: String(startTime),
    end_time: String(endTime),
  }).toString()
  return url
}

async function fetchDailySegment(
  source: CoinGlassAssetSource,
  apiKey: string,
  fetcher: ProviderFetch,
  startTime: number,
  endTime: number,
): Promise<DailyCandle[]> {
  let response: Response
  try {
    response = await fetcher(buildUrl(source, startTime, endTime), {
      headers: {
        Accept: 'application/json',
        'CG-API-KEY': apiKey,
      },
      signal: AbortSignal.timeout(10_000),
    })
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw providerError(
        'CoinGlass request timed out.',
        'UPSTREAM_HTTP_ERROR',
      )
    }
    throw error
  }

  if (!response.ok) {
    throw providerError(
      `CoinGlass returned HTTP ${response.status}.`,
      'UPSTREAM_HTTP_ERROR',
    )
  }

  let payload: unknown
  try {
    payload = await response.json()
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw providerError('CoinGlass returned invalid JSON.')
    }
    throw error
  }

  if (
    isRecord(payload) &&
    (payload.code === '429' || payload.code === 429)
  ) {
    throw providerError(
      'CoinGlass rate limit reached.',
      'UPSTREAM_RATE_LIMITED',
    )
  }
  if (
    !isRecord(payload) ||
    (payload.code !== '0' && payload.code !== 0) ||
    !Array.isArray(payload.data)
  ) {
    throw providerError(
      'CoinGlass rejected the candle request or returned an invalid response.',
      'UPSTREAM_API_ERROR',
    )
  }
  if (payload.data.length > MAX_DAILY_ROWS) {
    throw providerError(
      'CoinGlass returned more rows than the requested history window.',
      'INCOMPLETE_HISTORY',
    )
  }

  return payload.data.map((value) => {
    if (!isRecord(value) || typeof value.time !== 'number') {
      throw providerError('CoinGlass returned an invalid daily candle.')
    }
    const date = new Date(value.time)
    if (
      !Number.isFinite(date.getTime()) ||
      date.getTime() !== value.time ||
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) !==
        value.time
    ) {
      throw providerError('CoinGlass returned a non-UTC daily candle timestamp.')
    }
    if (typeof value.high !== 'string' || typeof value.low !== 'string') {
      throw providerError('CoinGlass returned invalid daily price fields.')
    }

    const candle = {
      month: date.toISOString().slice(0, 7),
      high: Number(value.high),
      low: Number(value.low),
    }
    try {
      validateMonthlyCandle(candle, 'CoinGlass daily')
    } catch (error) {
      if (error instanceof Error) {
        throw providerError(error.message)
      }
      throw error
    }
    return {
      date: date.toISOString().slice(0, 10),
      high: candle.high,
      low: candle.low,
    }
  })
}

function assertContinuousDailyHistory(
  dailyCandles: readonly DailyCandle[],
  currentDate: string,
  currentMonth: string,
): void {
  if (dailyCandles.length === 0) {
    throw providerError(
      'CoinGlass returned no daily candle history.',
      'INCOMPLETE_HISTORY',
    )
  }

  const sorted = [...dailyCandles].sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : 0,
  )
  for (let index = 1; index < sorted.length; index += 1) {
    const previous = new Date(`${sorted[index - 1].date}T00:00:00Z`).getTime()
    const current = new Date(`${sorted[index].date}T00:00:00Z`).getTime()
    if (current - previous !== DAY_MS) {
      throw providerError(
        'CoinGlass daily history contains a gap or duplicate date.',
        'INCOMPLETE_HISTORY',
      )
    }
  }
  const sourceAsOfDate = sorted[sorted.length - 1].date
  if (
    sourceAsOfDate > currentDate ||
    sourceAsOfDate.slice(0, 7) !== currentMonth
  ) {
    throw providerError(
      'CoinGlass current-month candle is not available.',
      'INCOMPLETE_HISTORY',
    )
  }
}

function aggregateMonths(dailyCandles: readonly DailyCandle[]): MonthlyCandle[] {
  const byMonth = new Map<string, { low: number; high: number }>()
  for (const candle of dailyCandles) {
    const month = candle.date.slice(0, 7)
    const current = byMonth.get(month)
    if (current) {
      current.low = Math.min(current.low, candle.low)
      current.high = Math.max(current.high, candle.high)
    } else {
      byMonth.set(month, { low: candle.low, high: candle.high })
    }
  }
  return [...byMonth.entries()]
    .map(([month, values]) => ({ month, ...values }))
    .sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0))
}

export async function fetchCoinGlassCandles(
  source: CoinGlassAssetSource,
  apiKey: string | undefined,
  fetcher: ProviderFetch = fetch,
  now = new Date(),
): Promise<ProviderCandleSet> {
  if (!apiKey) {
    throw providerError(
      'CoinGlass API key is not configured.',
      'MISSING_CREDENTIAL',
    )
  }
  if (
    !source.exchange.trim() ||
    !source.symbol.trim() ||
    (source.marketType !== 'spot' && source.marketType !== 'futures') ||
    !Number.isFinite(now.getTime()) ||
    now.getTime() <= EARLIEST_SUPPORTED_TIME
  ) {
    throw providerError(
      'CoinGlass source requires an exchange, symbol, and valid timestamp.',
      'INVALID_ASSET_SOURCE',
    )
  }

  const endTime = now.getTime()
  const segmentCount = Math.ceil(
    (endTime - EARLIEST_SUPPORTED_TIME) / SEGMENT_MS,
  )
  const dailyByDate = new Map<string, DailyCandle>()

  for (let index = 0; index < segmentCount; index += 1) {
    const startTime = EARLIEST_SUPPORTED_TIME + index * SEGMENT_MS
    const nextEndTime = Math.min(startTime + SEGMENT_MS, endTime)
    const segment = await fetchDailySegment(
      source,
      apiKey,
      fetcher,
      startTime,
      nextEndTime,
    )
    for (const candle of segment) {
      if (candle.date > now.toISOString().slice(0, 10)) {
        throw providerError(
          'CoinGlass returned a future daily candle.',
          'INVALID_UPSTREAM_RESPONSE',
        )
      }
      if (dailyByDate.has(candle.date)) {
        throw providerError(
          'CoinGlass returned duplicate daily candles.',
          'INCOMPLETE_HISTORY',
        )
      }
      dailyByDate.set(candle.date, candle)
    }
  }

  const dailyCandles = [...dailyByDate.values()].sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : 0,
  )
  const currentDate = now.toISOString().slice(0, 10)
  const currentMonth = now.toISOString().slice(0, 7)
  assertContinuousDailyHistory(dailyCandles, currentDate, currentMonth)
  const monthlyCandles = aggregateMonths(dailyCandles)
  const historicalCandles = monthlyCandles.filter(
    (candle) => candle.month < currentMonth,
  )
  const currentCandle = monthlyCandles.find(
    (candle) => candle.month === currentMonth,
  )
  if (!currentCandle) {
    throw providerError(
      'CoinGlass did not return the current-month candle.',
      'INCOMPLETE_HISTORY',
    )
  }

  return {
    source,
    quoteUnit: null,
    historicalCandles,
    currentMonth: currentCandle,
    sourceAsOfDate: dailyCandles[dailyCandles.length - 1].date,
    fetchedAt: now.toISOString(),
  }
}
