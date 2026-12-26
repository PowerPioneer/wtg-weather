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
- `NEXT_PUBLIC_WTG_LANG_SWITCHER=1` is set for you by `compose.beta.yml` as a **build** arg (not runtime), so the footer language switcher is visible on beta. Rebuild the web image to change it.
- `NEXT_PUBLIC_APP_ENV=beta`; `BETA_HTTP_PORT` optional; `BETA_BIND_IP=<beta-tailscale-ip>` (required; Caddy binds only there). The override pins `ENVIRONMENT=dev`, `EMAIL_PROVIDER=console` and Paddle sandbox itself; no `BUNNY_TOKEN_KEY`; GlitchTip/Plausible/PostHog vars empty; `CADDY_BASICAUTH_HASH` any placeholder.
- `PUBLIC_WEB_ORIGIN`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_CDN_URL` all `http://<beta-tailscale-ip>:8080` (tiles come from Caddy on the same origin). 
- Google OAuth vars empty (no sign-in with Google on beta).

The API's weak-secret startup check only runs when `ENVIRONMENT=prod`; beta runs as `dev`, so nothing stops it booting on default secrets. The fresh values above are mandatory.

Magic links are written to the API log in console mode: **use test addresses only**, never real customer emails.

Network notes: the VM cannot reach the NAS over the LAN and uses DNS 192.168.1.1; Tailscale is the way in.

## Data (read-only from production)
Pulled **from the beta VM**, so production is only read. Only `pipeline/data/final/api/` and `tiles/*.pmtiles`; never the production database (customer emails).

Manual step (Joep, once): on production add **two** keys for the beta VM to the pull user's `authorized_keys`, each read-only (`rrsync -ro`) and scoped to exactly one data directory (adjust `/srv/wtg` to the repo root on production):
```
command="rrsync -ro /srv/wtg/pipeline/data/final/api",restrict ssh-ed25519 AAAA... beta-pull-data
command="rrsync -ro /srv/wtg/tiles",restrict ssh-ed25519 AAAA... beta-pull-tiles
```
Never point a key at the repo root: `.env` (session and tile-signing secrets, live Paddle keys) and `keys/` live there.

Then on the beta VM (`PROD` = pull user@production host; with rrsync the remote path is relative to the key's directory, so the source is `:/`):
```bash
rsync -a --delete -e "ssh -i ~/.ssh/beta_pull_data" "$PROD":/ /opt/wtg-beta/pipeline/data/final/api/
rsync -a -e "ssh -i ~/.ssh/beta_pull_tiles" --include='*.pmtiles' --exclude='*' "$PROD":/ /opt/wtg-beta/tiles/
```

## Run / deploy a branch
```bash
cd /opt/wtg-beta && git fetch origin && git checkout --detach origin/<branch>
C="docker compose -p wtg-beta -f docker-compose.yml -f infra/beta/compose.beta.yml --env-file .env.beta"
$C build api web && $C run --rm api alembic upgrade head && $C up -d
```
Reset: `$C down -v` (beta data is disposable; still ask the board first if anything there is not reproducible).

## Notes
- After testing a branch that adds an Alembic migration, reset the beta DB (`down -v`, ask the board first) before testing another branch.
- The plain `build web` here skips the page pre-rendering that `build-web.sh` does: first hits are slower, so Lighthouse numbers from beta do not count.
