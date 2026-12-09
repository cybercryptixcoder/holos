# Deploying Cardlet

Cloudflare Pages with Pages Functions and one D1 database, all on the free plan.

## 1. Pages project

Workers & Pages → Create → Pages → Connect to Git → `cybercryptixcoder/cardlet`.

| Setting | Value |
|---|---|
| Project name | `cardlet` |
| Production branch | `main` |
| Framework preset | None |
| Build command | `npm run build` |
| Build output directory | `dist` |
| Environment variable (build) | `NODE_VERSION` = `22` |

## 2. D1 database

Workers & Pages → D1 → Create database → name `cardlet-db`.
Then in the Pages project → Settings → Bindings → Add → D1 database: variable name `DB`, database `cardlet-db` (production and preview).
The tables create themselves on first use. `migrations/0001_init.sql` holds the same schema if you prefer to run it by hand.

## 3. Variables and secrets

Pages project → Settings → Variables and Secrets (production):

| Name | Type | Value |
|---|---|---|
| `LUMINAL_API_KEY` | Secret | the Luminal key |
| `RATE_SALT` | Secret | a long random string (hashes visitor IPs for rate limits) |
| `AI_DAILY_BUDGET_USD` | Variable | `1` — hard cap on AI spend per UTC day, for the whole site |
| `AI_CLIENT_DAILY_CALLS` | Variable | `300` — AI calls per visitor per day |
| `AI_CLIENT_MINUTE_CALLS` | Variable | `30` — AI calls per visitor per minute |
| `SYNC_ENABLED` | Variable | `0` until sync is approved, then `1` |

Optional: `LUMINAL_BASE_URL` (default `https://flash.luminal.cloud/v1`), `LUMINAL_MODEL` (default `deepseek-ai/DeepSeek-V4.1-Flash`).
Without `LUMINAL_API_KEY` the site still works; cards are written by hand.
With `SYNC_ENABLED` off, nothing about a visitor is stored on the server (only hashed, day-scoped rate-limit counters).

Set the compatibility date to `2026-11-01` or later (Settings → Runtime).

## 4. Domain and analytics

Custom domains → `cardlet.apparentlyworks.com`. When it shows Active, Metrics → enable Web Analytics.

## 5. Check

- `https://cardlet.apparentlyworks.com/api/config` answers `{"ai":true,"sync":…}`.
- Run the end-to-end tests against the live site: `python3 tests/e2e/test_app.py https://cardlet.apparentlyworks.com` (and `test_sync.py`, `test_device.py` if sync is on).
