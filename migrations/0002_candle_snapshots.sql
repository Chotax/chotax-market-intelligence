CREATE UNIQUE INDEX ingestion_runs_run_asset_provider_unique
  ON ingestion_runs(run_id, asset_id, provider);

CREATE TABLE monthly_candles_v2 (
  asset_id TEXT NOT NULL,
  ingestion_run_id TEXT NOT NULL,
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
  provider_reference TEXT NOT NULL CHECK (length(trim(provider_reference)) > 0),
  quote_unit TEXT,
  source_as_of_date TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (asset_id, ingestion_run_id, month),
  FOREIGN KEY (asset_id, provider)
    REFERENCES market_assets(asset_id, provider)
    ON DELETE CASCADE,
  FOREIGN KEY (ingestion_run_id, asset_id, provider)
    REFERENCES ingestion_runs(run_id, asset_id, provider)
    ON DELETE CASCADE
);

INSERT INTO ingestion_runs (
  run_id,
  asset_id,
  provider,
  status,
  candles_received,
  candles_written,
  source_as_of_date,
  started_at,
  finished_at
)
SELECT
  'legacy-snapshot:' || asset_id,
  asset_id,
  provider,
  'succeeded',
  COUNT(*),
  COUNT(*),
  MAX(source_as_of_date),
  MAX(fetched_at),
  MAX(fetched_at)
FROM monthly_candles
GROUP BY asset_id, provider;

INSERT INTO monthly_candles_v2 (
  asset_id,
  ingestion_run_id,
  month,
  low,
  high,
  candle_status,
  provider,
  provider_reference,
  quote_unit,
  source_as_of_date,
  fetched_at
)
SELECT
  candle.asset_id,
  'legacy-snapshot:' || candle.asset_id,
  candle.month,
  candle.low,
  candle.high,
  CASE
    WHEN candle.month = (
      SELECT MAX(latest.month)
      FROM monthly_candles AS latest
      WHERE latest.asset_id = candle.asset_id
    ) THEN 'current'
    ELSE 'historical'
  END,
  candle.provider,
  candle.provider_reference,
  (
    SELECT latest.quote_unit
    FROM monthly_candles AS latest
    WHERE latest.asset_id = candle.asset_id
    ORDER BY latest.fetched_at DESC, latest.month DESC
    LIMIT 1
  ),
  (
    SELECT MAX(latest.source_as_of_date)
    FROM monthly_candles AS latest
    WHERE latest.asset_id = candle.asset_id
  ),
  (
    SELECT MAX(latest.fetched_at)
    FROM monthly_candles AS latest
    WHERE latest.asset_id = candle.asset_id
  )
FROM monthly_candles AS candle;

DROP TABLE monthly_candles;
ALTER TABLE monthly_candles_v2 RENAME TO monthly_candles;
