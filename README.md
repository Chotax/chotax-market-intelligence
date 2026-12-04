# CHOTAX Market Intelligence

Independent market-analysis application built with React, TypeScript, and Vite. Its calculation engine is a pure TypeScript module and does not depend on UI, network, or provider code.

## Current implementation status

- The five CHOTAX calculations and input validation are implemented in `src/domain/chotaxMetrics.ts`.
- Focused synthetic fixtures cover ranking, tie-breaking, insufficient history, invalid candles, and non-finite derived results. These fixtures are tests only and are not live market data.
- Provider adapters are implemented for per-asset CoinMarketCap and CoinGlass sources. CMC monthly coverage is checked against its history-start metadata; CoinGlass daily data is paginated and aggregated into UTC months with gaps rejected. Adapter tests use synthetic responses only.
- Migrations define provider-specific asset configuration, versioned monthly snapshots, provenance, and ingestion runs. They are applied to the configured D1 database.
- The UI loads configured assets and stored analyses from the Worker API. It displays the provider and source date and never labels synthetic test data as live.
- The Worker provides `GET /api/health` and `POST /api/analyze`. The analysis endpoint accepts user-supplied monthly candles, limits the request body to 512 KiB and history to 10,000 rows, and returns `dataOrigin: "user-supplied"`.
- `GET /api/assets` lists enabled assets. `GET /api/assets/{assetId}/analysis` calculates from the latest successful D1 snapshot. `GET /api/ingestions/{runId}` reports a sanitized ingestion status.
- `POST /api/admin/assets` and `POST /api/admin/assets/{assetId}/ingest` require a `MARKET_ADMIN_TOKEN` bearer token. Provider ingestion is queued; a scheduled Worker queues enabled assets daily at 02:00 UTC. Failed jobs retry and move to the dead-letter queue.
- The D1 database and ingestion/dead-letter queues are provisioned. The migration is applied remotely; local migrations are also available for development.
- GitHub Actions validates tests, lint, production build, and the Wrangler deployment dry-run on pushes and pull requests.
- CoinMarketCap and CoinGlass credentials are not configured. Live ingestion remains unavailable until those secrets and an admin token are added to the Worker. No provider values have been presented as live.
- Individual user accounts, watchlists, per-user authorization, deployment, GitHub publication, and live provider verification remain outstanding.

## Formula behavior

`calculateChotaxMetrics(historicalCandles, currentMonth)` expects unique `YYYY-MM` historical candles that exclude the current month. Each candle contains a low and high price.

- CRR ranks the five highest `(high - low) / low * 100` results.
- CPL ranks the five lowest historical lows.
- CPH applies each selected CRR to the current-month low.
- CPLR compares each CPL to the current-month low.
- CPHR compares each CPH to the current-month high.

The function rejects non-finite or non-positive prices, invalid ranges, duplicate or overlapping months, and non-finite derived results. Fewer than five historical candles returns an explicit `insufficient-history` result. It accepts the available current-month candle and does not explicitly round calculations. Numeric results use JavaScript `number` precision; presentation formatting must remain separate.

## Development

```sh
npm install
npx wrangler d1 migrations apply chotax-market-intelligence --local
npm run dev
npm test
npm run lint
npm run build
npm run cf:dev
```

`npm run cf:dev` builds the Vite assets and starts the Worker with Wrangler. Configure secrets before requesting live ingestion:

```sh
npx wrangler secret put MARKET_ADMIN_TOKEN
npx wrangler secret put COINMARKETCAP_API_KEY
npx wrangler secret put COINGLASS_API_KEY
```

Enter values only in Wrangler's secure prompt; never put them in source control, command arguments, or chat. Use a randomly generated admin token of at least 32 characters. To add an asset, POST JSON to `/api/admin/assets` with `Authorization: Bearer <token>`; CMC uses `provider: "coinmarketcap"` and `cmcId`, while CoinGlass uses `provider: "coinglass"`, `marketType`, `exchange`, and `providerSymbol`. Then request an ingestion at `/api/admin/assets/{assetId}/ingest`.

Provider documentation used:

- [CoinMarketCap historical OHLCV](https://coinmarketcap.com/api/documentation/pro-api-reference/cryptocurrency#ohlcv-historical)
- [CoinMarketCap latest OHLCV](https://coinmarketcap.com/api/documentation/pro-api-reference/cryptocurrency#ohlcv-latest)
- [CoinGlass spot OHLC history](https://docs.coinglass.com/reference/spot-price-ohlc-history)
- [CoinGlass intervals and history ranges](https://docs.coinglass.com/reference/intervals.md)
