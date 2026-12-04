import type {
  ChotaxMetricAnalysis,
  RankedMetric,
} from '../domain/chotaxMetrics'

export interface MarketAsset {
  readonly assetId: string
  readonly symbol: string
  readonly displayName: string
  readonly provider: string
}

export interface MarketAnalysis {
  readonly dataOrigin: 'provider'
  readonly asset: MarketAsset
  readonly snapshot: {
    readonly ingestionRunId: string
    readonly provider: string
    readonly quoteUnit: string | null
    readonly sourceAsOfDate: string
    readonly fetchedAt: string
  }
  readonly analysis: ChotaxMetricAnalysis
}

export class MarketApiError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status: number) {
    super(message)
    this.code = code
    this.status = status
    this.name = 'MarketApiError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseAsset(value: unknown): MarketAsset | null {
  if (
    !isRecord(value) ||
    typeof value.assetId !== 'string' ||
    typeof value.symbol !== 'string' ||
    typeof value.displayName !== 'string' ||
    typeof value.provider !== 'string'
  ) {
    return null
  }
  return {
    assetId: value.assetId,
    symbol: value.symbol,
    displayName: value.displayName,
    provider: value.provider,
  }
}

function parseRankedMetrics(value: unknown): RankedMetric[] | null {
  if (!Array.isArray(value)) return null
  const metrics: RankedMetric[] = []
  for (const item of value) {
    if (
      !isRecord(item) ||
      typeof item.rank !== 'number' ||
      typeof item.month !== 'string' ||
      typeof item.value !== 'number' ||
      !Number.isFinite(item.rank) ||
      !Number.isFinite(item.value)
    ) {
      return null
    }
    metrics.push({
      rank: item.rank,
      month: item.month,
      value: item.value,
    })
  }
  return metrics
}

function parseAnalysis(value: unknown): ChotaxMetricAnalysis | null {
  if (!isRecord(value)) return null
  if (value.status === 'insufficient-history') {
    if (
      value.required !== 5 ||
      typeof value.available !== 'number' ||
      !Number.isFinite(value.available)
    ) {
      return null
    }
    return {
      status: 'insufficient-history',
      required: 5,
      available: value.available,
    }
  }
  if (value.status !== 'ok' || typeof value.currentMonth !== 'string') {
    return null
  }

  const crr = parseRankedMetrics(value.crr)
  const cpl = parseRankedMetrics(value.cpl)
  const cph = parseRankedMetrics(value.cph)
  const cplr = parseRankedMetrics(value.cplr)
  const cphr = parseRankedMetrics(value.cphr)
  if (!crr || !cpl || !cph || !cplr || !cphr) return null
  return {
    status: 'ok',
    currentMonth: value.currentMonth,
    crr,
    cpl,
    cph,
    cplr,
    cphr,
  }
}

async function errorFromResponse(response: Response): Promise<MarketApiError> {
  let code = 'API_ERROR'
  let message = `Market data request failed with status ${response.status}.`
  try {
    const body: unknown = await response.json()
    if (isRecord(body) && isRecord(body.error)) {
      if (typeof body.error.code === 'string') code = body.error.code
      if (typeof body.error.message === 'string') message = body.error.message
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  return new MarketApiError(code, message, response.status)
}

export async function fetchMarketAssets(
  signal?: AbortSignal,
): Promise<MarketAsset[]> {
  const response = await fetch('/api/assets', { signal })
  if (!response.ok) throw await errorFromResponse(response)
  const body: unknown = await response.json()
  if (!isRecord(body) || !Array.isArray(body.assets)) {
    throw new MarketApiError(
      'INVALID_API_RESPONSE',
      'The asset list response is invalid.',
      502,
    )
  }
  const assets = body.assets.map(parseAsset)
  if (assets.some((asset) => asset === null)) {
    throw new MarketApiError(
      'INVALID_API_RESPONSE',
      'The asset list response contains invalid records.',
      502,
    )
  }
  return assets.filter((asset): asset is MarketAsset => asset !== null)
}

export async function fetchMarketAnalysis(
  assetId: string,
  signal?: AbortSignal,
): Promise<MarketAnalysis | null> {
  const response = await fetch(
    `/api/assets/${encodeURIComponent(assetId)}/analysis`,
    { signal },
  )
  if (response.status === 409) {
    const error = await errorFromResponse(response)
    if (error.code === 'ANALYSIS_NOT_READY') return null
    throw error
  }
  if (!response.ok && response.status !== 422) {
    throw await errorFromResponse(response)
  }

  const body: unknown = await response.json()
  if (
    !isRecord(body) ||
    body.dataOrigin !== 'provider' ||
    !isRecord(body.snapshot)
  ) {
    throw new MarketApiError(
      'INVALID_API_RESPONSE',
      'The market analysis response is invalid.',
      502,
    )
  }
  const asset = parseAsset(body.asset)
  const analysis = parseAnalysis(body.analysis)
  const snapshot = body.snapshot
  if (
    !asset ||
    !analysis ||
    typeof snapshot.ingestionRunId !== 'string' ||
    typeof snapshot.provider !== 'string' ||
    (typeof snapshot.quoteUnit !== 'string' && snapshot.quoteUnit !== null) ||
    typeof snapshot.sourceAsOfDate !== 'string' ||
    typeof snapshot.fetchedAt !== 'string'
  ) {
    throw new MarketApiError(
      'INVALID_API_RESPONSE',
      'The market analysis response contains invalid records.',
      502,
    )
  }

  return {
    dataOrigin: 'provider',
    asset,
    snapshot: {
      ingestionRunId: snapshot.ingestionRunId,
      provider: snapshot.provider,
      quoteUnit: snapshot.quoteUnit,
      sourceAsOfDate: snapshot.sourceAsOfDate,
      fetchedAt: snapshot.fetchedAt,
    },
    analysis,
  }
}
