#!/usr/bin/env bash
# Run a cron job; mail the operator if it fails; ping Healthchecks if it works.
#
#   notify-on-failure.sh <name> <logfile> -- <command...>
#
# The command's stdout and stderr are appended to <logfile> (what the crontab
# used to do with `>> log 2>&1`). On a non-zero exit this mails <name>, the
# exit code and the last 50 log lines to OPS_ALERT_EMAIL through the API's own
# provider, exactly as weekly-advisories.sh does (`wtg_api.jobs.ops_notify`;
# a no-op when OPS_ALERT_EMAIL is unset). The job's own exit code is returned.
#
# Do NOT wrap weekly-advisories.sh: it mails by itself, and two mails for one
# failure is the double alert this script exists to avoid.
#
# PII: e-mail addresses and IPv4/IPv6 addresses are masked in the log tail
# before sending (IPv6 only when it has 8 groups or a `::`, so 10:29:43 clock
# times survive), on top of the repo rule that logs carry no personal data.
#
# Healthchecks (dead-man's switch): after exit code 0 ONLY, GETs the URL in
# HEALTHCHECK_PING_URL_<NAME> (NAME upper-cased, non-alphanumerics -> "_", e.g.
# HEALTHCHECK_PING_URL_BACKUP for name "backup"). Unset = no ping, no error. A
# failed job sends no ping: the mail covers "failed", Healthchecks covers
# "did not run", so one event never raises both. A failed ping never changes
# the job's exit code. The URL is a secret: it is read from the environment or
# the repo-root .env (parsed, not sourced), and never logged or mailed.
#
# Optional env:
#   COMPOSE   — docker compose invocation (default "docker compose")
set -uo pipefail

log() { printf '%s %s\n' "$(date --utc +%FT%TZ)" "$*" || true; }

if [[ $# -lt 4 || "$3" != "--" ]]; then
    echo "usage: $0 <name> <logfile> -- <command...>" >&2
    exit 64
fi
NAME="$1"
LOGFILE="$2"
shift 3

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
COMPOSE="${COMPOSE:-docker compose}"

log "START $NAME" >>"$LOGFILE"
"$@" >>"$LOGFILE" 2>&1
rc=$?

env_value() {
    local key="$1" line value
    [[ -f "$ROOT/.env" ]] || return 0
    line=$(grep -aE "^[[:space:]]*(export[[:space:]]+)?${key}=" "$ROOT/.env" | tail -1) || true
    [[ -n "${line:-}" ]] || return 0
    value="${line#*=}"
    value="${value%$'\r'}"
    if [[ "$value" == \"*\" || "$value" == \'*\' ]]; then
        value="${value:1:${#value}-2}"
    fi
    printf '%s' "$value"
}

if [[ "$rc" -eq 0 ]]; then
    key="HEALTHCHECK_PING_URL_$(printf '%s' "$NAME" | tr '[:lower:]' '[:upper:]' | tr -c 'A-Z0-9\n' '_')"
    url="${!key:-}"
    [[ -n "$url" ]] || url="$(env_value "$key")"
    if [[ -n "$url" ]]; then
        # Output discarded: curl's error text can contain the URL.
        if ! curl -fsS -m 10 --retry 3 -o /dev/null "$url" >/dev/null 2>&1; then
            log "WARN: $NAME healthcheck ping failed (job itself succeeded)" >>"$LOGFILE"
        fi
    fi
    exit 0
fi

mask() {
    sed -E \
        -e 's#https?://hc-ping\.com/[^[:space:]]*#[healthcheck-url]#g' \
        -e 's#[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}#[email]#g' \
        -e 's#\b([0-9]{1,3}\.){3}[0-9]{1,3}\b#[ip]#g' \
        -e 's#\b([0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}\b#[ip]#g' \
        -e 's#(\b([0-9A-Fa-f]{1,4}:){1,7}|:):([0-9A-Fa-f]{1,4}(:[0-9A-Fa-f]{1,4}){0,6})?#[ip]#g'
}

log "ERROR: $NAME exited $rc" >>"$LOGFILE"
if command -v docker >/dev/null 2>&1; then
    cd "$ROOT" || true
    {
        printf '%s exited %s. Last 50 log lines of %s (e-mail and IP addresses masked):\n\n' "$NAME" "$rc" "$LOGFILE"
        tail -n 50 "$LOGFILE" | mask
    } | $COMPOSE run --rm -T api python -m wtg_api.jobs.ops_notify --subject "$NAME failed (exit $rc)" \
        || log "WARN: OPS_NOTIFY_FAILED — the failure of $NAME was not mailed" >>"$LOGFILE"
else
    log "WARN: OPS_NOTIFY_SKIPPED docker not on PATH" >>"$LOGFILE"
fi
exit "$rc"
