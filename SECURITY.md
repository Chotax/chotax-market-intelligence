# Security

## Reporting a vulnerability

Please report suspected vulnerabilities privately to [techlegend4life@gmail.com](mailto:techlegend4life@gmail.com). Include the affected component, impact, and steps to reproduce. Do not include real API keys or personal data in a report.

## Deployment and secrets

- Store `MARKET_ADMIN_TOKEN`, `COINMARKETCAP_API_KEY`, and `COINGLASS_API_KEY` as Cloudflare Worker secrets. Never commit them, place them in client-side environment variables, or send them in chat.
- Use a unique random admin token of at least 32 characters and rotate it if it may have been exposed.
- The admin token is a shared credential for the asset-management and ingestion endpoints, not an end-user identity system. Restrict its distribution.
- Provider requests are made only to the fixed provider endpoints implemented in the adapters; provider credentials are sent in request headers.
- Configure edge-level rate limiting and operational alerting before exposing administrative endpoints in a production deployment.

## Data and current limitations

- The application has no end-user accounts or per-user data.
- Provider credentials are required for live ingestion. Synthetic test fixtures are not production data.
- D1 stores configured assets, ingestion status, monthly candles, and provenance. Do not place secrets or unrelated personal information in these records.
- Admin routes remain unavailable when `MARKET_ADMIN_TOKEN` is not configured.
