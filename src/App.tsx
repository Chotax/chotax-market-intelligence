import { useEffect, useState } from 'react'
import './App.css'
import {
  fetchMarketAnalysis,
  fetchMarketAssets,
  MarketApiError,
  type MarketAnalysis,
  type MarketAsset,
} from './market-data/client'

type LoadState = 'loading' | 'ready' | 'error'

interface AnalysisLoadState {
  readonly key: string
  readonly status: LoadState
  readonly data: MarketAnalysis | null
  readonly error: string
}

function providerLabel(provider: string): string {
  return provider === 'coinmarketcap' ? 'CoinMarketCap' : 'CoinGlass'
}

function formatValue(value: number): string {
  return new Intl.NumberFormat(undefined, {
    maximumSignificantDigits: 10,
  }).format(value)
}

function apiErrorMessage(error: unknown): string {
  if (error instanceof MarketApiError) return error.message
  if (error instanceof Error) return error.message
  return 'The market data request failed.'
}

const metrics = [
  {
    code: 'CRR',
    name: 'Historical range ratio',
    description:
      'Monthly high-to-low range as a percentage of the monthly low. The five highest historical values are retained.',
    formula: '(high - low) / low × 100',
  },
  {
    code: 'CPL',
    name: 'Lowest monthly lows',
    description:
      'The five lowest monthly low prices in the available historical record.',
    formula: 'five lowest monthly lows',
  },
  {
    code: 'CPH',
    name: 'Range-derived levels',
    description:
      'Five projected levels derived from the current-month low and the five highest historical CRR values.',
    formula: 'current low × (1 + CRR / 100)',
  },
  {
    code: 'CPLR',
    name: 'Low-level percentage difference',
    description:
      'Each CPL expressed as a percentage difference from the current-month low.',
    formula: '(CPL - current low) / current low × 100',
  },
  {
    code: 'CPHR',
    name: 'High-level percentage difference',
    description:
      'Each CPH expressed as a percentage difference from the current-month high.',
    formula: '(CPH - current high) / current high × 100',
  },
]

function App() {
  const [assets, setAssets] = useState<MarketAsset[]>([])
  const [assetState, setAssetState] = useState<LoadState>('loading')
  const [assetError, setAssetError] = useState('')
  const [selectedAssetId, setSelectedAssetId] = useState('')
  const [analysisLoad, setAnalysisLoad] = useState<AnalysisLoadState>({
    key: '',
    status: 'ready',
    data: null,
    error: '',
  })
  const [refreshVersion, setRefreshVersion] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    fetchMarketAssets(controller.signal)
      .then((result) => {
        setAssets(result)
        setSelectedAssetId((current) =>
          current && result.some((asset) => asset.assetId === current)
            ? current
            : (result[0]?.assetId ?? ''),
        )
        setAssetState('ready')
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setAssetError(apiErrorMessage(error))
        setAssetState('error')
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!selectedAssetId) return

    const controller = new AbortController()
    const key = `${selectedAssetId}:${refreshVersion}`
    fetchMarketAnalysis(selectedAssetId, controller.signal)
      .then((result) => {
        setAnalysisLoad({ key, status: 'ready', data: result, error: '' })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setAnalysisLoad({
          key,
          status: 'error',
          data: null,
          error: apiErrorMessage(error),
        })
      })
    return () => controller.abort()
  }, [selectedAssetId, refreshVersion])

  const analysisKey = `${selectedAssetId}:${refreshVersion}`
  const analysisState = selectedAssetId
    ? analysisLoad.key === analysisKey
      ? analysisLoad.status
      : 'loading'
    : 'ready'
  const analysis =
    analysisLoad.key === analysisKey && analysisLoad.status === 'ready'
      ? analysisLoad.data
      : null
  const analysisError =
    analysisLoad.key === analysisKey ? analysisLoad.error : ''

  const connectionTitle =
    assetState === 'loading'
      ? 'Checking market data setup'
      : assetState === 'error'
        ? 'Market data could not be loaded'
        : assets.length === 0
          ? 'No market assets are configured'
          : analysis
            ? 'Provider snapshot available'
            : 'No successful snapshot is available yet'
  const connectionDescription =
    assetState === 'loading'
      ? 'Checking the configured assets and stored provider snapshots.'
      : assetState === 'error'
        ? assetError
        : assets.length === 0
          ? 'An administrator must configure an asset and provider before analysis can run.'
          : analysis
            ? `Latest stored source data is dated ${analysis.snapshot.sourceAsOfDate}.`
            : 'No synthetic or stale values are presented as live market data.'
  const connectionStatus =
    assetState !== 'ready'
      ? 'SETUP CHECK'
      : assets.length > 0 && analysis
        ? 'SNAPSHOT READY'
        : 'SETUP PENDING'

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#overview" aria-label="CHOTAX Market Intelligence home">
          <span className="brand-mark" aria-hidden="true">
            C
          </span>
          <span className="brand-name">
            CHOTAX <span>INTELLIGENCE</span>
          </span>
        </a>
        <nav className="primary-nav" aria-label="Main navigation">
          <a href="#overview">Overview</a>
          <a href="#workspace">Workspace</a>
          <a href="#metrics">Metrics</a>
          <a href="#methodology">Methodology</a>
        </nav>
        <span className="system-state" aria-label={connectionStatus}>
          <span className="state-dot" aria-hidden="true" />
          {connectionStatus}
        </span>
      </header>

      <main>
        <section className="intro" id="overview" aria-labelledby="page-title">
          <div className="eyebrow">
            <span className="eyebrow-line" />
            MARKET RESEARCH WORKSPACE
          </div>
          <div className="intro-layout">
            <div>
              <h1 id="page-title">
                Clarity in the
                <br />
                <span>market’s movement.</span>
              </h1>
              <p className="intro-copy">
                A disciplined workspace for monthly market analysis. The
                calculation model uses validated candle data, and live analysis
                stays disabled until verified provider integrations are ready.
              </p>
            </div>
            <div className="intro-aside">
              <span className="aside-label">ANALYSIS ENGINE</span>
              <strong>CHOTAX</strong>
              <span className="aside-caption">Monthly candle methodology</span>
            </div>
          </div>
        </section>

        <section
          className={`connection-panel${analysis ? ' connection-panel-ready' : ''}`}
          aria-labelledby="connection-title"
          role="status"
        >
          <span className="connection-icon" aria-hidden="true">
            {analysis ? '✓' : '!'}
          </span>
          <div className="connection-copy">
            <h2 id="connection-title">{connectionTitle}</h2>
            <p>{connectionDescription}</p>
          </div>
          <span className="connection-badge">{connectionStatus}</span>
        </section>

        <section
          className="workspace-section"
          id="workspace"
          aria-labelledby="workspace-title"
        >
          <div className="section-heading">
            <div>
              <span className="section-index">01 / MARKET WORKSPACE</span>
              <h2 id="workspace-title">Explore an asset</h2>
            </div>
            <p>Every result is tied to its provider and source date.</p>
          </div>

          <div className="workspace-toolbar">
            <label htmlFor="asset-select">Configured asset</label>
            <select
              id="asset-select"
              value={selectedAssetId}
              onChange={(event) => setSelectedAssetId(event.target.value)}
              disabled={assetState !== 'ready' || assets.length === 0}
            >
              {assets.length === 0 && <option value="">No assets available</option>}
              {assets.map((asset) => (
                <option key={asset.assetId} value={asset.assetId}>
                  {asset.symbol} — {asset.displayName}
                </option>
              ))}
            </select>
            <button
              className="refresh-button"
              type="button"
              onClick={() => setRefreshVersion((version) => version + 1)}
              disabled={!selectedAssetId || analysisState === 'loading'}
            >
              Reload snapshot
            </button>
          </div>

          {assetState === 'error' && (
            <div className="workspace-message error-message" role="alert">
              {assetError}
            </div>
          )}
          {assetState === 'ready' && assets.length === 0 && (
            <div className="workspace-message">
              No assets are available yet. Configure an asset through the
              authenticated Worker API; setup instructions are in the project
              README.
            </div>
          )}
          {analysisState === 'loading' && (
            <div className="workspace-message" role="status">
              Loading the latest stored analysis…
            </div>
          )}
          {analysisState === 'error' && (
            <div className="workspace-message error-message" role="alert">
              {analysisError}
            </div>
          )}
          {analysisState === 'ready' && selectedAssetId && !analysis && (
            <div className="workspace-message" role="status">
              No successful provider snapshot exists for this asset yet. A
              scheduled ingestion or authenticated admin request is required.
            </div>
          )}
          {analysis?.analysis.status === 'insufficient-history' && (
            <div className="workspace-message" role="status">
              This provider snapshot has {analysis.analysis.available} historical
              months; {analysis.analysis.required} are required for ranked
              results.
            </div>
          )}
          {analysis?.analysis.status === 'ok' && (
            <>
              <div className="snapshot-meta">
                <span>
                  {providerLabel(analysis.snapshot.provider)} · As of{' '}
                  {analysis.snapshot.sourceAsOfDate}
                </span>
                <span>
                  Quote unit: {analysis.snapshot.quoteUnit ?? 'provider pair unit'}
                </span>
              </div>
              <div className="results-grid">
                {[
                  { code: 'CRR', results: analysis.analysis.crr, unit: '%' },
                  {
                    code: 'CPL',
                    results: analysis.analysis.cpl,
                    unit: analysis.snapshot.quoteUnit ?? '',
                  },
                  {
                    code: 'CPH',
                    results: analysis.analysis.cph,
                    unit: analysis.snapshot.quoteUnit ?? '',
                  },
                  { code: 'CPLR', results: analysis.analysis.cplr, unit: '%' },
                  { code: 'CPHR', results: analysis.analysis.cphr, unit: '%' },
                ].map((metric) => (
                  <article className="result-card" key={metric.code}>
                    <h3>{metric.code}</h3>
                    <ol>
                      {metric.results.map((result) => (
                        <li key={`${metric.code}-${result.rank}`}>
                          <span>{result.rank}. {result.month}</span>
                          <strong>
                            {formatValue(result.value)}
                            {metric.unit ? ` ${metric.unit}` : ''}
                          </strong>
                        </li>
                      ))}
                    </ol>
                  </article>
                ))}
              </div>
            </>
          )}
        </section>

        <section className="metrics-section" id="metrics" aria-labelledby="metrics-title">
          <div className="section-heading">
            <div>
              <span className="section-index">02 / FRAMEWORK</span>
              <h2 id="metrics-title">Five connected metrics</h2>
            </div>
            <p>
              Each metric keeps its five ranked results. Values are never
              averaged together.
            </p>
          </div>

          <div className="metric-grid">
            {metrics.map((metric, index) => (
              <article className="metric-card" key={metric.code}>
                <div className="metric-card-top">
                  <span className="metric-index">0{index + 1}</span>
                  <span className="metric-code">{metric.code}</span>
                </div>
                <h3>{metric.name}</h3>
                <p>{metric.description}</p>
                <code>{metric.formula}</code>
              </article>
            ))}
          </div>
        </section>

        <section
          className="methodology-section"
          id="methodology"
          aria-labelledby="methodology-title"
        >
          <div>
            <span className="section-index">03 / DATA INTEGRITY</span>
            <h2 id="methodology-title">Built to be explicit.</h2>
          </div>
          <ul className="integrity-list">
            <li>
              <span aria-hidden="true">01</span>
              Invalid or non-positive prices are rejected.
            </li>
            <li>
              <span aria-hidden="true">02</span>
              Fewer than five historical candles returns an explicit status.
            </li>
            <li>
              <span aria-hidden="true">03</span>
              Partial current-month candles are accepted as currently available.
            </li>
            <li>
              <span aria-hidden="true">04</span>
              Formula output is not explicitly rounded.
            </li>
          </ul>
        </section>
      </main>

      <footer className="footer">
        <span>CHOTAX MARKET INTELLIGENCE</span>
        <span>Research with transparent inputs.</span>
      </footer>
    </div>
  )
}

export default App
