#!/usr/bin/env bash
# Self-test of retry.sh with fake commands and a fake sleep, no network and no
# waiting. Job 4 of ci.yml runs it on every gate run (pull requests included),
# because a pull request run never reaches the sign step of Deploy Development.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="${here}/retry.sh"
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT

# A fake sleep that records its argument instead of waiting, so the real
# 30 s / 90 s schedule is checked without RETRY_DELAYS.
mkdir "${work}/bin"
cat > "${work}/bin/sleep" <<'EOF'
#!/usr/bin/env bash
echo "$1" >> "${FAKE_DIR}/sleeps"
EOF
# fake FAILURES ARG...: fails (exit 7) on its first FAILURES calls, then
# succeeds; records every call's arguments. Like cosign, it writes a detail
# line to stderr before the last one (the reason), on failure and on success,
# so the test can see that retry.sh passes ALL of stderr through.
cat > "${work}/bin/fake" <<'EOF'
#!/usr/bin/env bash
failures="$1"; shift
echo "$*" >> "${FAKE_DIR}/calls"
count="$(wc -l < "${FAKE_DIR}/calls")"
if (( count <= failures )); then
  echo "detail: rekor said 500 (call ${count})" >&2
  echo "Error: signing: status 500: unexpected result from transparency log (call ${count})" >&2
  exit 7
fi
echo "detail: tlog entry created (call ${count})" >&2
echo "signed $*"
EOF
chmod +x "${work}/bin/sleep" "${work}/bin/fake"

pass=0; fail=0
check() {
  local label="$1"; shift
  if "$@"; then pass=$((pass + 1)); echo "ok   - ${label}"
  else fail=$((fail + 1)); echo "FAIL - ${label}"; sed 's/^/       /' "${work}/out"; fi
}

# run FAILURES: runs retry.sh around the fake command with the default delays;
# sets status, calls, sleeps (one line each) and the output in ${work}/out.
REF="ghcr.io/theriark/dialwarden@sha256:$(printf '%064d' 1)"
run() {
  rm -f "${work}/calls" "${work}/sleeps"
  status=0
  env -u RETRY_DELAYS FAKE_DIR="${work}" PATH="${work}/bin:${PATH}" \
    bash "${script}" "cosign sign" fake "$1" --yes "${REF}" >"${work}/out" 2>&1 || status=$?
  calls="$(cat "${work}/calls" 2>/dev/null || true)"
  sleeps=""
  [[ ! -f "${work}/sleeps" ]] || sleeps="$(tr '\n' ' ' < "${work}/sleeps")"
}
same_ref() { [[ "$(sort -u <<<"${calls}")" == "--yes ${REF}" ]]; }

run 0
check "success at once: exit 0" test "${status}" -eq 0
check "success at once: one attempt" test "$(wc -l <<<"${calls}")" -eq 1
check "success at once: no sleep" test -z "${sleeps}"
check "success at once: stderr passed through" grep -qx 'detail: tlog entry created (call 1)' "${work}/out"

run 2
check "fails twice then succeeds: exit 0" test "${status}" -eq 0
check "fails twice then succeeds: three attempts" test "$(wc -l <<<"${calls}")" -eq 3
check "fails twice then succeeds: every attempt signs the same ref" same_ref
check "fails twice then succeeds: sleeps 30 s then 90 s" test "${sleeps}" == "30 90 "
check "fails twice then succeeds: logs the failure reason" grep -q '::warning::cosign sign: attempt 1 of 3 failed (exit 7): Error: signing: status 500' "${work}/out"
check "fails twice then succeeds: logs the success" grep -q 'cosign sign: succeeded on attempt 3' "${work}/out"
check "fails twice then succeeds: command output passed through" grep -q "signed --yes ${REF}" "${work}/out"
check "fails twice then succeeds: full stderr of a failing attempt passed through" grep -qx 'detail: rekor said 500 (call 1)' "${work}/out"
check "fails twice then succeeds: full stderr of the succeeding attempt passed through" grep -qx 'detail: tlog entry created (call 3)' "${work}/out"

run 3
check "fails three times: step fails" test "${status}" -ne 0
check "fails three times: keeps the command's exit status" test "${status}" -eq 7
check "fails three times: exactly three attempts" test "$(wc -l <<<"${calls}")" -eq 3
check "fails three times: every attempt signs the same ref" same_ref
check "fails three times: sleeps 30 s then 90 s, none after the last" test "${sleeps}" == "30 90 "
check "fails three times: full stderr of the last attempt passed through" grep -qx 'detail: rekor said 500 (call 3)' "${work}/out"
check "fails three times: gives up with an error" grep -q '::error::cosign sign: attempt 3 of 3 failed (exit 7): .*(call 3); giving up' "${work}/out"

status=0
bash "${script}" "no command" >"${work}/out" 2>&1 || status=$?
check "usage: a missing command is refused" test "${status}" -eq 2

echo "${pass} passed, ${fail} failed"
(( fail == 0 ))
