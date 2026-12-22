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
[[ "$(mails)" -eq 0 ]]; check "success: no mail" $?
grep -q fine "$TMP/job.log"; check "success: output went to the log" $?

# 2. failure sends one mail with the right exit code
reset
"$SUT" demo "$TMP/job.log" -- bash -c 'echo boom; exit 7'; rc=$?
[[ "$(mails)" -eq 1 ]]; check "failure: exactly one mail" $?
grep -q 'ops_notify --subject demo failed (exit 7)' "$TMP/docker.args"; check "failure: subject has name and exit code" $?
grep -q 'exited 7' "$TMP/docker.stdin" && grep -q boom "$TMP/docker.stdin"; check "failure: body has exit code and log tail" $?

# 3. e-mail and IP are masked; only the last 50 lines go out
reset
"$SUT" demo "$TMP/job.log" -- bash -c '
  for i in $(seq 1 60); do echo "line $i"; done
  echo "user alice@example.com from 203.0.113.9 and 2001:db8::1 failed"
  echo "ping https://hc-ping.com/abc-secret failed"
  exit 3'
! grep -qE 'alice@example.com|203\.0\.113\.9|2001:db8|abc-secret' "$TMP/docker.stdin"; check "masking: no e-mail, IP or ping URL in the mail" $?
grep -q '\[email\]' "$TMP/docker.stdin" && grep -q '\[ip\]' "$TMP/docker.stdin"; check "masking: placeholders present" $?
! grep -qx 'line 1' "$TMP/docker.stdin"; check "tail: old lines are cut" $?

# 4. exit code is passed through
for code in 1 2 42 255; do
    reset
    "$SUT" demo "$TMP/job.log" -- bash -c "exit $code"; rc=$?
    [[ "$rc" -eq "$code" ]]; check "exit code $code passed through" $?
done

# 5. healthcheck ping: after success only, optional, never changes the exit code
reset
"$SUT" backup "$TMP/job.log" -- true
[[ ! -f "$TMP/curl.args" ]]; check "ping: URL unset -> no ping" $?
reset
HEALTHCHECK_PING_URL_BACKUP=https://hc-ping.com/test-uuid "$SUT" backup "$TMP/job.log" -- true
grep -q 'hc-ping.com/test-uuid' "$TMP/curl.args" && grep -q -- '-m 10' "$TMP/curl.args"; check "ping: sent after success with a timeout" $?
reset
HEALTHCHECK_PING_URL_BACKUP=https://hc-ping.com/test-uuid "$SUT" backup "$TMP/job.log" -- bash -c 'exit 5'; rc=$?
[[ ! -f "$TMP/curl.args" && "$rc" -eq 5 && "$(mails)" -eq 1 ]]; check "ping: failure -> mail, no ping" $?
reset
HEALTHCHECK_PING_URL_BACKUP=https://hc-ping.com/test-uuid STUB_CURL_RC=22 "$SUT" backup "$TMP/job.log" -- true; rc=$?
[[ "$rc" -eq 0 && "$(mails)" -eq 0 ]]; check "ping: failed ping leaves a successful job successful" $?
! grep -q 'test-uuid' "$TMP/job.log"; check "ping: URL never written to the log" $?

# 6. usage error
"$SUT" demo >/dev/null 2>&1; [[ $? -eq 64 ]]; check "usage: missing args -> 64" $?

[[ "$fails" -eq 0 ]] && echo "all passed" || { echo "$fails failed"; exit 1; }
