import { describe, expect, it } from 'vitest'
import {
  calculateChotaxMetrics,
  InvalidCandleError,
  type MonthlyCandle,
} from './chotaxMetrics'

// Synthetic test data only; it is not live market data.
const SYNTHETIC_HISTORICAL_CANDLES: MonthlyCandle[] = [
  { month: '2024-01', low: 100, high: 120 },
  { month: '2024-02', low: 80, high: 104 },
  { month: '2024-03', low: 90, high: 117 },
  { month: '2024-04', low: 50, high: 70 },
  { month: '2024-05', low: 120, high: 132 },
  { month: '2024-06', low: 60, high: 90 },
]

const SYNTHETIC_CURRENT_MONTH: MonthlyCandle = {
  month: '2024-07',
  low: 75,
  high: 125,
}

describe('calculateChotaxMetrics', () => {
  it('returns five independent values per metric with deterministic month ties', () => {
    const analysis = calculateChotaxMetrics(
      SYNTHETIC_HISTORICAL_CANDLES,
      SYNTHETIC_CURRENT_MONTH,
    )

    if (analysis.status !== 'ok') throw new Error('Expected sufficient history')

    expect(analysis.currentMonth).toBe('2024-07')
    expect(analysis.crr).toEqual([
      { rank: 1, month: '2024-06', value: 50 },
      { rank: 2, month: '2024-04', value: 40 },
      { rank: 3, month: '2024-02', value: 30 },
      { rank: 4, month: '2024-03', value: 30 },
      { rank: 5, month: '2024-01', value: 20 },
    ])
    expect(analysis.cpl).toEqual([
      { rank: 1, month: '2024-04', value: 50 },
      { rank: 2, month: '2024-06', value: 60 },
      { rank: 3, month: '2024-02', value: 80 },
      { rank: 4, month: '2024-03', value: 90 },
      { rank: 5, month: '2024-01', value: 100 },
    ])
    expect(analysis.cph).toEqual([
      { rank: 1, month: '2024-06', value: 112.5 },
      { rank: 2, month: '2024-04', value: 105 },
      { rank: 3, month: '2024-02', value: 97.5 },
      { rank: 4, month: '2024-03', value: 97.5 },
      { rank: 5, month: '2024-01', value: 90 },
    ])
    expect(analysis.cplr).toHaveLength(5)
    expect(analysis.cplr[0].value).toBeCloseTo(-33.33333333333333, 12)
    expect(analysis.cplr[1].value).toBe(-20)
    expect(analysis.cplr[2].value).toBeCloseTo(6.666666666666667, 12)
    expect(analysis.cplr.slice(3).map(({ value }) => value)).toEqual([20, 33.33333333333333])
    expect(analysis.cphr).toHaveLength(5)
    expect(analysis.cphr.slice(0, 4).map(({ value }) => value)).toEqual([
      -10, -16, -22, -22,
    ])
    expect(analysis.cphr[4].value).toBeCloseTo(-28, 12)
  })

  it('reports insufficient history instead of returning partial rankings', () => {
    const result = calculateChotaxMetrics(
      SYNTHETIC_HISTORICAL_CANDLES.slice(0, 4),
      SYNTHETIC_CURRENT_MONTH,
    )

    expect(result).toEqual({
      status: 'insufficient-history',
      required: 5,
      available: 4,
    })
  })

  it.each([
    ['zero low', { month: '2024-01', low: 0, high: 1 }],
    ['negative high', { month: '2024-01', low: 1, high: -2 }],
    ['non-finite low', { month: '2024-01', low: Number.NaN, high: 2 }],
    ['non-finite high', { month: '2024-01', low: 1, high: Number.POSITIVE_INFINITY }],
    ['low above high', { month: '2024-01', low: 3, high: 2 }],
    ['invalid month', { month: '2024-13', low: 1, high: 2 }],
  ])('rejects invalid candle data: %s', (_description, candle) => {
    expect(() =>
      calculateChotaxMetrics(
        [...SYNTHETIC_HISTORICAL_CANDLES.slice(0, 5), candle],
        SYNTHETIC_CURRENT_MONTH,
      ),
    ).toThrow(InvalidCandleError)
  })

  it('rejects duplicate historical months and current-month overlap', () => {
    const duplicateMonth = [
      ...SYNTHETIC_HISTORICAL_CANDLES,
      { month: '2024-06', low: 70, high: 80 },
    ]

    expect(() =>
      calculateChotaxMetrics(duplicateMonth, SYNTHETIC_CURRENT_MONTH),
    ).toThrow('Duplicate historical month')
    expect(() =>
      calculateChotaxMetrics(
        [...SYNTHETIC_HISTORICAL_CANDLES, SYNTHETIC_CURRENT_MONTH],
        SYNTHETIC_CURRENT_MONTH,
      ),
    ).toThrow('Historical candles must exclude the current month')
  })

  it('rejects non-finite derived values caused by extreme but finite prices', () => {
    const extremeHistorical = [
      { month: '2023-01', low: Number.MIN_VALUE, high: 1 },
      ...SYNTHETIC_HISTORICAL_CANDLES.slice(0, 4),
    ]

    expect(() =>
      calculateChotaxMetrics(extremeHistorical, SYNTHETIC_CURRENT_MONTH),
    ).toThrow('Metric result is non-finite')
  })
})
