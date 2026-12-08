#!/usr/bin/env bash
# Weekly advisory refresh: scrape all six governments, consolidate, republish
# the country-page bundle, and — only if some government actually moved a
# country's level — rebuild the PMTiles so the map's Safety mode reflects it,
# purging the bunny.net cache on the way.
#
# Two outputs, two cadences, and they are not the same question. The country
# pages republish every week a scrape succeeds, because they print each
# government's `checked` date. The tiles rebuild only when a level moves,
# because that is the only thing baked into them.
#
# Why a tile rebuild rather than a JSON overlay: the advisory level is baked
# into the tiles as a month-less `safety` feature property (see
# `pipeline/src/wtg_pipeline/tiles/build_geojson.py`). Serving it separately
# would mean the browser fetching climate-adjacent data at runtime, which
# `web/CLAUDE.md` forbids ("never fetch climate data from the browser; it's
# baked into PMTiles"). Keeping one source of truth costs a rebuild on the
# weeks something changes and nothing on the weeks it doesn't.
#
# The pipeline runs on the host, not in a container — `uv` is the entrypoint,
# same as `rebuild-tiles.sh`. (There is no `pipeline` service in
# docker-compose.yml; an earlier version of this script assumed one and could
# never have run.)
#
# Idempotent: `wtg process advisories` leaves both of its outputs untouched
# when their content is unchanged, so re-running within the week is a no-op
# and the rebuild is skipped. Lock file under /tmp prevents two cron fires
# from colliding.
#
# Loggable: every stage prefixes its output with an RFC3339 timestamp.
#
# Optional env:
#   UV                   — default "uv"
#   FORCE_REBUILD        — set to 1 to rebuild tiles even if no level moved
#   BUNNY_API_KEY        — passed through to rebuild-tiles.sh
#   BUNNY_PULL_ZONE_ID   — passed through to rebuild-tiles.sh
set -euo pipefail

# `|| true` for the reason `rebuild-tiles.sh` gives: under `set -e` a failed
# printf (a full disk) must not be what aborts the run.
log() { printf '%s %s\n' "$(date --utc +%FT%TZ)" "$*" || true; }
fail() { log "ERROR: $*" >&2; exit 1; }

UV="${UV:-uv}"
LOCK="/tmp/wtg-weekly-advisories.lock"

# flock guards against overlap if cron misfires or a previous run hasn't
# finished. `-n` returns immediately if already held; `9` is the fd.
exec 9>"$LOCK"
if ! flock -n 9; then
    fail "another weekly-advisories run is in progress (lock: $LOCK)"
fi

cd "$(dirname "$0")/../.."

command -v "$UV" >/dev/null 2>&1 || fail "uv not on PATH; install with: curl -LsSf https://astral.sh/uv/install.sh | sh"

# ── operator mail ────────────────────────────────────────────────────────
# Everything this script warns about used to reach only its cron log, which
# nobody reads until something has been wrong for weeks: a US source gone
# stale, a partial scrape, a web container that did not come back. On exit —
# however it exits — mail whatever was noted to OPS_ALERT_EMAIL through the
# API's own email provider (`wtg_api.jobs.ops_notify`; a no-op when that
# variable is unset). A quiet, successful week sends nothing.
CONSOLIDATE_LOG="$(mktemp /tmp/wtg-advisories-consolidate.XXXXXX)"
OPS_NOTES=()
OPS_TAGS=()
note() { OPS_TAGS+=("$1"); shift; OPS_NOTES+=("$*"); }
ops_report() {
    local rc=$1 stale
    stale="$(grep -h 'ADVISORY_STALE' "$CONSOLIDATE_LOG" 2>/dev/null | sort -u || true)"
    rm -f "$CONSOLIDATE_LOG"
    [[ -n "$stale" ]] && note ADVISORY_STALE "$stale"
    [[ "$rc" -ne 0 ]] && note "EXIT_$rc" "weekly-advisories exited $rc. Read /var/log/wtg-advisories.log on the box."
    [[ "${#OPS_NOTES[@]}" -gt 0 ]] || return 0
    if ! command -v docker >/dev/null 2>&1; then
        log "WARN: OPS_NOTIFY_SKIPPED docker not on PATH"
        return 0
    fi
    local subject
    subject="weekly-advisories: $(printf '%s ' "${OPS_TAGS[@]}" | tr -s ' ' | sed 's/ $//')"
    printf '%s\n\n' "${OPS_NOTES[@]}" \
        | docker compose run --rm -T api python -m wtg_api.jobs.ops_notify --subject "$subject" \
        || log "WARN: OPS_NOTIFY_FAILED — the warning above was not mailed"
}
trap 'ops_report $?' EXIT

INDEX="pipeline/data/intermediate/advisories/safety_index.json"

# Hash before and after. The index is byte-stable by construction (sorted
# keys, no timestamps), so a changed hash means a government changed a level
# — not that we scraped again. Rewording alone changes advisories.json, which
# the API serves fresh without a tile rebuild.
index_hash() { [[ -f "$INDEX" ]] && sha256sum "$INDEX" | cut -d' ' -f1 || printf 'absent'; }
before="$(index_hash)"

log "stage=download source=all"
# Not allowed to abort the run. The CLI exits 1 when *any* government failed,
# but only after every other one has written its dump — so stopping here under
# `set -e` threw away five good scrapes and skipped consolidate and publish,
# the opposite of what `infra/CLAUDE.md` promises for a lone failed source.
# Carry on with what was scraped (consolidation keeps the failed source's
# previous dump and `ADVISORY_STALE` warns once it ages), and fail at the end.
download_failed=0
if ! "$UV" run --directory pipeline wtg download advisories --source all; then
    download_failed=1
    log "WARN: DOWNLOAD_PARTIAL — at least one source failed (named above); continuing with the rest"
    note DOWNLOAD_PARTIAL "At least one government's scrape failed this week; consolidation kept its previous dump."
fi

log "stage=consolidate"
# Teed so `ops_report` can mail any ADVISORY_STALE line; `pipefail` keeps the
# CLI's own exit status.
"$UV" run --directory pipeline wtg process advisories 2>&1 | tee "$CONSOLIDATE_LOG"

after="$(index_hash)"
[[ "$after" != "absent" ]] || fail "consolidation produced no safety index at $INDEX"

# ── country pages ────────────────────────────────────────────────────────
# Republish on EVERY successful consolidation, not only when a level moved.
#
# The rebuild branch below watches the safety *index* — levels only, byte-stable
# by construction. The country pages read `advisories.json`, which also carries
# each government's `checked` date, and that moves every week a scrape succeeds.
# Those dates are exactly what the stale badge reads
# (`web/src/lib/advisory-freshness.ts`: neutral once every source's `checked` is
# more than 14 days old). Publish only when a level changes and a site scraping
# perfectly every Sunday still tells visitors its advisories may be out of date,
# a fortnight after the last time some government moved one.
#
# Cheap by construction: `publish api-data` is byte-stable and pruning, so it
# rewrites only the payloads that actually differ.
log "stage=publish"
publish_out="$("$UV" run --directory pipeline wtg publish api-data)"
printf '%s\n' "$publish_out"
changed_payloads="$(printf '%s' "$publish_out" \
    | grep -oE 'changed=[0-9]+' | head -1 | cut -d= -f2 || echo 0)"

# The API serves this bundle off a read-only mount keyed on file mtime, so it
# picks the new payloads up with no restart. Already-rendered pages do not:
# `/[country]` is ISR with a 30-day window, so the running container keeps
# serving last month's HTML until its render cache is dropped. Dropping it goes
# through the container's revalidate route (no downtime); recreating is the
# fallback when REVALIDATE_SECRET is not set, and costs a few seconds of 502s.

# Set to 1 by the block below if the site is left not serving. Does not abort
# the tile rebuild (see below), but does make the script exit non-zero.
web_down=0

if [[ "${changed_payloads:-0}" -gt 0 ]]; then
    if command -v docker >/dev/null 2>&1; then
        log "stage=refresh-web payloads_changed=${changed_payloads}"
        # Preferred: tell the running container to drop its cached renders
        # (`web/src/app/internal/revalidate/route.ts`). No downtime, and unlike
        # a recreate it does not fall back to the renders baked into the image
        # at build time. The request is made from inside the container, where
        # REVALIDATE_SECRET already lives, so the secret never appears on a
        # command line. Unset secret → 404 → fall through to the recreate.
        #
        # Fallback: recreate.
        # Non-fatal *to the tile rebuild*: the bundle is already published and
        # the API is already serving it, so a failure here must not abort the
        # rebuild below, which is the half that keeps the *map* honest.
        #
        # It is emphatically NOT harmless, though. `--force-recreate` removes
        # the running container before starting its replacement, so if the
        # replacement does not start there is nothing left serving and every
        # page route 502s. That happened on 2026-08-23: the `depends_on`
        # postgres was unhealthy (full disk), compose left web in state
        # `created`, and this script logged "country pages keep serving cached
        # renders" — the opposite of the truth. The site was down 4.7 days
        # because the cron log looked benign.
        #
        # So: retry once, then verify the container is actually running rather
        # than trusting the exit code, and shout in a greppable way if not.
        if docker compose exec -T web node -e '
            fetch("http://127.0.0.1:3000/internal/revalidate", {
              method: "POST",
              headers: { authorization: "Bearer " + (process.env.REVALIDATE_SECRET || "") },
            }).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1));
        ' >/dev/null 2>&1; then
            log "stage=revalidate-web ok payloads_changed=${changed_payloads}"
        elif ! docker compose up -d --force-recreate web; then
            log "WARN: web recreate failed — retrying once in 30s (a dependency may still be coming up)"
            sleep 30
            docker compose up -d web || true
        fi
        web_state="$(docker compose ps --format '{{.State}}' web 2>/dev/null | head -1)"
        if [[ "$web_state" == "running" ]]; then
            log "stage=refresh-web ok state=running"
        else
            web_down=1
            note WEB_NOT_RUNNING "The web container is NOT serving after a recreate (state=${web_state:-absent}); every page route returns 502. Triage: docker compose ps web; df -h; docker compose up -d web"
            log "ERROR WEB_NOT_RUNNING state=${web_state:-absent} — the web container is NOT serving."
            log "ERROR WEB_NOT_RUNNING --force-recreate already removed the previous container, so"
            log "ERROR WEB_NOT_RUNNING every page route is returning 502 right now. This does not"
            log "ERROR WEB_NOT_RUNNING self-heal on the next run: web is only recreated when a country"
            log "ERROR WEB_NOT_RUNNING payload changes, and it may not change for weeks."
            log "ERROR WEB_NOT_RUNNING Triage: docker compose ps web; df -h; docker compose up -d web"
        fi
    else
        # Nothing was touched here, so the running container — if any — is still
        # serving its cached renders. This one really is benign.
        log "WARN: docker not on PATH — country pages keep serving cached renders"
    fi
else
    log "stage=recreate-web skipped — no country payload changed"
fi

if [[ "$before" == "$after" && "${FORCE_REBUILD:-0}" != "1" ]]; then
    log "stage=rebuild skipped — no advisory level changed this week"
    if [[ "$web_down" == 1 ]]; then
        log "weekly-advisories FAILED — pages published, tiles unchanged, but web is NOT serving"
        exit 1
    fi
    if [[ "$download_failed" == 1 ]]; then
        log "weekly-advisories FAILED — pages published, tiles unchanged, but a scrape failed (DOWNLOAD_PARTIAL)"
        exit 1
    fi
    log "weekly-advisories OK (pages published, tiles unchanged)"
    exit 0
fi

# The premium tier is built from ~3.5 GB of geoBoundaries ADM2 sources. If
# they are ever absent, `wtg build geojson --tier premium` fails loudly rather
# than shipping an empty admin-2 layer — but `rebuild-tiles.sh` purges the CDN
# only after *every* tier succeeds, and builds free first. An unconditional
# both-tier run would therefore rebuild free, fail on premium, and exit before
# the purge, leaving the new free tiles on disk and the old ones still served.
# So pick the tiers we can actually build.
#
# The directory is resolved from the pipeline's own config rather than spelled
# out here: the layout is `<boundaries_raw_dir>/geoboundaries/adm2`, i.e. the
# segment repeats, and hardcoding a plausible-looking path silently degrades
# every run to free-only.
ADM2_DIR="$("$UV" run --directory pipeline python -c \
    "from wtg_pipeline.config import boundaries_raw_dir
print(boundaries_raw_dir() / 'geoboundaries' / 'adm2')")"
adm2_count=$(find "$ADM2_DIR" -maxdepth 1 -name '*_ADM2.geojson' 2>/dev/null | wc -l)
if [[ "$adm2_count" -gt 0 ]]; then
    TIERS="free premium"
    log "adm2 sources: ${adm2_count} file(s) under ${ADM2_DIR}"
else
    TIERS="free"
    log "WARN: no *_ADM2.geojson under ${ADM2_DIR} — rebuilding the FREE tier only."
    log "WARN: premium keeps its current advisory levels until someone runs"
    log "WARN: \`wtg download boundaries --source geoboundaries\` and rebuilds it."
fi

# `rebuild-tiles.sh` re-runs `wtg build geojson --force` per tier, which is
# what picks the new levels up, then rebuilds the archives and purges the pull
# zone. It reads BUNNY_* from the repo-root .env if not in the environment,
# and holds its own lock.
log "stage=rebuild tiers=${TIERS} reason=$( [[ "${FORCE_REBUILD:-0}" == "1" ]] && echo forced || echo levels-changed )"
TIERS="$TIERS" ./infra/scripts/rebuild-tiles.sh

if [[ "$web_down" == 1 ]]; then
    log "weekly-advisories FAILED — tiles rebuilt (${TIERS}) but web is NOT serving"
    exit 1
fi
if [[ "$download_failed" == 1 ]]; then
    log "weekly-advisories FAILED — tiles rebuilt (${TIERS}), but a scrape failed (DOWNLOAD_PARTIAL)"
    exit 1
fi
log "weekly-advisories OK (tiles rebuilt: ${TIERS})"
