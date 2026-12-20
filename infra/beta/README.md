# Beta environment (NAS VM)

A second copy of the stack for testing PR branches. Production is never touched.
Skill/runbook: `wtg-beta-env`. Reachable on LAN/Tailscale only, plain HTTP, never port-forwarded.

## Files
- `compose.beta.yml` — override on `docker-compose.yml` (drops GlitchTip/Plausible/ClickHouse, one HTTP port).
- `Caddyfile.beta` — plain-HTTP Caddy config; `/_tiles/*` keeps the HMAC check.

## Manual step (Joep): `/opt/wtg-beta/.env.beta`
VM, `agent` user and key already exist. Create `.env.beta` from `.env.example` with **fresh** values (never copy production's):
- `openssl rand -hex 32` for `POSTGRES_PASSWORD`, `SESSION_SECRET`, `TILE_SIGNING_SECRET`, `REVALIDATE_SECRET`, `PADDLE_WEBHOOK_SECRET`; `POSTGRES_USER` any name.
- Paddle **sandbox** only: `PADDLE_API_KEY`, `PADDLE_PRICE_CONSUMER_PREMIUM`, `PADDLE_PRICE_AGENCY_STARTER`, `PADDLE_PRICE_AGENCY_PRO`, `NEXT_PUBLIC_PADDLE_CLIENT_TOKEN`; `PADDLE_SANDBOX=true`, `NEXT_PUBLIC_PADDLE_ENV=sandbox`.
- `APP_ENV=beta`, `NEXT_PUBLIC_APP_ENV=beta`; `EMAIL_PROVIDER` unset/empty; no `BUNNY_TOKEN_KEY`; GlitchTip/Plausible/PostHog vars empty; `CADDY_BASICAUTH_HASH` any placeholder.
- `PUBLIC_WEB_ORIGIN`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_CDN_URL` all `http://<beta-tailscale-ip>:8080` (tiles come from Caddy on the same origin). Optional `BETA_HTTP_PORT`.
- Google OAuth vars empty (no sign-in with Google on beta).

Network notes: the VM cannot reach the NAS over the LAN and uses DNS 192.168.1.1; Tailscale is the way in.

## Data (read-only from production)
`rsync -a --ro`-style pull of `pipeline/data/final/api/` and `tiles/*.pmtiles` into the same paths
under `/opt/wtg-beta`. Never the production database (customer emails).

## Run / deploy a branch
```bash
cd /opt/wtg-beta && git fetch origin && git checkout --detach origin/<branch>
C="docker compose -p wtg-beta -f docker-compose.yml -f infra/beta/compose.beta.yml --env-file .env.beta"
$C build api web && $C run --rm api alembic upgrade head && $C up -d
```
Reset: `$C down -v` (beta data is disposable; still ask the board first if anything there is not reproducible).
