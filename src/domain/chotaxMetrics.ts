export interface MonthlyCandle {
  readonly month: string
  readonly low: number
  readonly high: number
}

export interface RankedMetric {
  readonly rank: number
  readonly month: string
  readonly value: number
}

interface MetricValue {
  readonly month: string
  readonly value: number
}

export interface SuccessfulMetricAnalysis {
  readonly status: 'ok'
  readonly currentMonth: string
  readonly crr: readonly RankedMetric[]
  readonly cpl: readonly RankedMetric[]
  readonly cph: readonly RankedMetric[]
  readonly cplr: readonly RankedMetric[]
  readonly cphr: readonly RankedMetric[]
}

export interface InsufficientHistory {
  readonly status: 'insufficient-history'
  readonly required: 5
  readonly available: number
}

export type ChotaxMetricAnalysis =
  | SuccessfulMetricAnalysis
  | InsufficientHistory

export class InvalidCandleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidCandleError'
  }
}

const REQUIRED_HISTORY = 5
const MONTH_PATTERN = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/

export function validateMonthlyCandle(
  candle: MonthlyCandle,
  label = 'Candle',
): void {
  if (!MONTH_PATTERN.test(candle.month)) {
    throw new InvalidCandleError(`${label} month must use YYYY-MM format`)
  }
  if (!Number.isFinite(candle.low) || candle.low <= 0) {
    throw new InvalidCandleError(`${label} low must be a finite positive price`)
  }
  if (!Number.isFinite(candle.high) || candle.high <= 0) {
    throw new InvalidCandleError(`${label} high must be a finite positive price`)
  }
  if (candle.low > candle.high) {
    throw new InvalidCandleError(`${label} low cannot exceed its high`)
  }
}

function chronologicalTieBreak(a: MetricValue, b: MetricValue): number {
  if (a.month === b.month) return 0
  return a.month < b.month ? -1 : 1
}

function finiteMetric(value: number, metric: string, month: string): number {
  if (!Number.isFinite(value)) {
    throw new InvalidCandleError(`${metric} result is non-finite for ${month}`)
  }
  return value
}

function ranked(
  candles: readonly MonthlyCandle[],
  valueOf: (candle: MonthlyCandle) => number,
  compare: (a: MetricValue, b: MetricValue) => number,
): RankedMetric[] {
  return candles
    .map((candle) => ({
      month: candle.month,
      value: finiteMetric(valueOf(candle), 'Metric', candle.month),
    }))
    .sort((a, b) => compare(a, b) || chronologicalTieBreak(a, b))
    .slice(0, REQUIRED_HISTORY)
    .map((metric, index) => ({ ...metric, rank: index + 1 }))
}

export function calculateChotaxMetrics(
  historicalCandles: readonly MonthlyCandle[],
  currentMonth: MonthlyCandle,
): ChotaxMetricAnalysis {
  validateMonthlyCandle(currentMonth, 'Current-month')

  const months = new Set<string>()
  for (const candle of historicalCandles) {
    validateMonthlyCandle(candle, `Historical ${candle.month}`)
    if (months.has(candle.month)) {
      throw new InvalidCandleError(`Duplicate historical month: ${candle.month}`)
    }
    if (candle.month === currentMonth.month) {
      throw new InvalidCandleError(
        'Historical candles must exclude the current month',
      )
    }
    months.add(candle.month)
  }

  if (historicalCandles.length < REQUIRED_HISTORY) {
    return {
      status: 'insufficient-history',
      required: REQUIRED_HISTORY,
      available: historicalCandles.length,
    }
  }

  const crr = ranked(
    historicalCandles,
    ({ high, low }) => ((high - low) / low) * 100,
    (a, b) => b.value - a.value,
  )
  const cpl = ranked(
    historicalCandles,
    ({ low }) => low,
    (a, b) => a.value - b.value,
  )
  const cph = crr.map(({ month, rank, value }) => ({
    month,
    rank,
    value: finiteMetric(
      currentMonth.low * (1 + value / 100),
      'CPH',
      month,
    ),
  }))
  const cplr = cpl.map(({ month, rank, value }) => ({
    month,
    rank,
    value: finiteMetric(
      ((value - currentMonth.low) / currentMonth.low) * 100,
      'CPLR',
      month,
    ),
  }))
  const cphr = cph.map(({ month, rank, value }) => ({
    month,
    rank,
    value: finiteMetric(
      ((value - currentMonth.high) / currentMonth.high) * 100,
      'CPHR',
      month,
    ),
  }))

  return {
    status: 'ok',
    currentMonth: currentMonth.month,
    crr,
    cpl,
    cph,
    cplr,
    cphr,
  }
}
