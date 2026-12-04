PRAGMA foreign_keys = ON;

CREATE TABLE market_assets (
  asset_id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  display_name TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('coinmarketcap', 'coinglass')),
  cmc_id INTEGER,
  coinglass_market_type TEXT CHECK (
    coinglass_market_type IN ('spot', 'futures')
  ),
  coinglass_exchange TEXT,
  coinglass_symbol TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (asset_id, provider),
  CHECK (length(trim(asset_id)) > 0),
  CHECK (length(trim(symbol)) > 0),
  CHECK (length(trim(display_name)) > 0),
  CHECK (
    (
      provider = 'coinmarketcap'
      AND cmc_id IS NOT NULL
      AND cmc_id > 0
      AND coinglass_market_type IS NULL
      AND coinglass_exchange IS NULL
      AND coinglass_symbol IS NULL
    )
    OR
    (
      provider = 'coinglass'
      AND cmc_id IS NULL
      AND coinglass_market_type IS NOT NULL
      AND coinglass_exchange IS NOT NULL
      AND length(trim(coinglass_exchange)) > 0
      AND coinglass_symbol IS NOT NULL
      AND length(trim(coinglass_symbol)) > 0
    )
  )
);

CREATE UNIQUE INDEX market_assets_cmc_id_unique
  ON market_assets(cmc_id)
  WHERE provider = 'coinmarketcap';

CREATE UNIQUE INDEX market_assets_coinglass_pair_unique
  ON market_assets(
    coinglass_market_type,
    coinglass_exchange,
    coinglass_symbol
  )
  WHERE provider = 'coinglass';

CREATE TABLE monthly_candles (
  asset_id TEXT NOT NULL,
  month TEXT NOT NULL CHECK (
    month GLOB '[0-9][0-9][0-9][0-9]-0[1-9]'
    OR month GLOB '[0-9][0-9][0-9][0-9]-1[0-2]'
  ),
  low REAL NOT NULL CHECK (low > 0),
  high REAL NOT NULL CHECK (high >= low),
  candle_status TEXT NOT NULL CHECK (
    candle_status IN ('historical', 'current')
  ),
  provider TEXT NOT NULL CHECK (provider IN ('coinmarketcap', 'coinglass')),
  provider_reference TEXT NOT NULL,
  quote_unit TEXT,
  source_as_of_date TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (asset_id, month),
  FOREIGN KEY (asset_id, provider)
    REFERENCES market_assets(asset_id, provider)
    ON DELETE CASCADE,
  CHECK (length(trim(provider_reference)) > 0)
);

CREATE TABLE ingestion_runs (
  run_id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('coinmarketcap', 'coinglass')),
  status TEXT NOT NULL CHECK (
    status IN ('queued', 'running', 'succeeded', 'failed')
  ),
  error_code TEXT,
  candles_received INTEGER NOT NULL DEFAULT 0 CHECK (candles_received >= 0),
  candles_written INTEGER NOT NULL DEFAULT 0 CHECK (candles_written >= 0),
  source_as_of_date TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  FOREIGN KEY (asset_id, provider)
    REFERENCES market_assets(asset_id, provider)
    ON DELETE CASCADE
);

CREATE INDEX ingestion_runs_by_asset_started
  ON ingestion_runs(asset_id, started_at DESC);
