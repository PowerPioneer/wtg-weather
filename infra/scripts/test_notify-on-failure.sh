#!/usr/bin/env bash
# Tests for notify-on-failure.sh. `docker` and `curl` are stubs on PATH, so
# nothing is mailed and nothing leaves the machine. Run: bash infra/scripts/test_notify-on-failure.sh
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SUT="$HERE/notify-on-failure.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir "$TMP/bin"

cat >"$TMP/bin/docker" <<'STUB'
#!/usr/bin/env bash
echo "$*" >>"$STUB_DIR/docker.args"
cat >>"$STUB_DIR/docker.stdin"
STUB
cat >"$TMP/bin/curl" <<'STUB'
#!/usr/bin/env bash
echo "$*" >>"$STUB_DIR/curl.args"
exit "${STUB_CURL_RC:-0}"
STUB
chmod +x "$TMP/bin/docker" "$TMP/bin/curl"
export STUB_DIR="$TMP" PATH="$TMP/bin:$PATH"
# BASH_ENV would let a developer shell rewrite PATH under the stubs.
unset BASH_ENV HEALTHCHECK_PING_URL_BACKUP

fails=0
check() { # description, condition-exit-code
    if [[ "$2" -eq 0 ]]; then echo "ok   - $1"; else echo "FAIL - $1"; fails=$((fails + 1)); fi
}
reset() { rm -f "$TMP"/docker.* "$TMP"/curl.* "$TMP/job.log"; }
mails() { [[ -f "$TMP/docker.args" ]] && wc -l <"$TMP/docker.args" || echo 0; }

# 1. success sends nothing
reset
"$SUT" demo "$TMP/job.log" -- bash -c 'echo fine'; rc=$?
check "success: exit 0" "$rc"
if [[ "$(mails)" -eq 0 ]]; then check "success: no mail" 0; else check "success: no mail" 1; fi
if grep -q fine "$TMP/job.log"; then check "success: output went to the log" 0; else check "success: output went to the log" 1; fi

# 2. failure sends one mail with the right exit code
reset
"$SUT" demo "$TMP/job.log" -- bash -c 'echo boom; exit 7'; rc=$?
if [[ "$(mails)" -eq 1 ]]; then check "failure: exactly one mail" 0; else check "failure: exactly one mail" 1; fi
if grep -q 'ops_notify --subject demo failed (exit 7)' "$TMP/docker.args"; then check "failure: subject has name and exit code" 0; else check "failure: subject has name and exit code" 1; fi
if grep -q 'exited 7' "$TMP/docker.stdin" && grep -q boom "$TMP/docker.stdin"; then check "failure: body has exit code and log tail" 0; else check "failure: body has exit code and log tail" 1; fi

# 3. e-mail and IP are masked; only the last 50 lines go out
reset
# shellcheck disable=SC2016 # the single-quoted script is meant for the inner bash
"$SUT" demo "$TMP/job.log" -- bash -c '
  for i in $(seq 1 60); do echo "line $i"; done
  echo "pg_dump at 10:29:43 done 2026-12-22 10:29:43,123 INFO"
  echo "full 2001:0db8:0000:0000:0000:0000:0000:0001 and loopback ::1"
  echo "user alice@example.com from 203.0.113.9 and 2001:db8::1 failed"
  echo "ping https://hc-ping.com/abc-secret failed"
  exit 3'
if ! grep -qE 'alice@example.com|203\.0\.113\.9|2001:db8|abc-secret' "$TMP/docker.stdin"; then check "masking: no e-mail, IP or ping URL in the mail" 0; else check "masking: no e-mail, IP or ping URL in the mail" 1; fi
if grep -q '\[email\]' "$TMP/docker.stdin" && grep -q '\[ip\]' "$TMP/docker.stdin"; then check "masking: placeholders present" 0; else check "masking: placeholders present" 1; fi
if ! grep -qx 'line 1' "$TMP/docker.stdin"; then check "tail: old lines are cut" 0; else check "tail: old lines are cut" 1; fi

if grep -qF 'pg_dump at 10:29:43 done 2026-12-22 10:29:43,123 INFO' "$TMP/docker.stdin"; then check "masking: clock times survive" 0; else check "masking: clock times survive" 1; fi
if ! grep -qE '2001:0db8|::1' "$TMP/docker.stdin"; then check "masking: full and short IPv6 hidden" 0; else check "masking: full and short IPv6 hidden" 1; fi
if grep -q 'START demo' "$TMP/job.log"; then check "log: START line written" 0; else check "log: START line written" 1; fi

# 4. exit code is passed through
for code in 1 2 42 255; do
    reset
    "$SUT" demo "$TMP/job.log" -- bash -c "exit $code"; rc=$?
    if [[ "$rc" -eq "$code" ]]; then check "exit code $code passed through" 0; else check "exit code $code passed through" 1; fi
done

# 5. healthcheck ping: after success only, optional, never changes the exit code
reset
"$SUT" backup "$TMP/job.log" -- true
if [[ ! -f "$TMP/curl.args" ]]; then check "ping: URL unset -> no ping" 0; else check "ping: URL unset -> no ping" 1; fi
reset
HEALTHCHECK_PING_URL_BACKUP=https://hc-ping.com/test-uuid "$SUT" backup "$TMP/job.log" -- true
if grep -q 'hc-ping.com/test-uuid' "$TMP/curl.args" && grep -q -- '-m 10' "$TMP/curl.args"; then check "ping: sent after success with a timeout" 0; else check "ping: sent after success with a timeout" 1; fi
reset
HEALTHCHECK_PING_URL_BACKUP=https://hc-ping.com/test-uuid "$SUT" backup "$TMP/job.log" -- bash -c 'exit 5'; rc=$?
if [[ ! -f "$TMP/curl.args" && "$rc" -eq 5 && "$(mails)" -eq 1 ]]; then check "ping: failure -> mail, no ping" 0; else check "ping: failure -> mail, no ping" 1; fi
reset
HEALTHCHECK_PING_URL_BACKUP=https://hc-ping.com/test-uuid STUB_CURL_RC=22 "$SUT" backup "$TMP/job.log" -- true; rc=$?
if [[ "$rc" -eq 0 && "$(mails)" -eq 0 ]]; then check "ping: failed ping leaves a successful job successful" 0; else check "ping: failed ping leaves a successful job successful" 1; fi
if ! grep -q 'test-uuid' "$TMP/job.log"; then check "ping: URL never written to the log" 0; else check "ping: URL never written to the log" 1; fi

# 6. usage error
"$SUT" demo >/dev/null 2>&1; rc=$?
if [[ "$rc" -eq 64 ]]; then check "usage: missing args -> 64" 0; else check "usage: missing args -> 64" 1; fi

if [[ "$fails" -eq 0 ]]; then echo "all passed"; else echo "$fails failed"; exit 1; fi
