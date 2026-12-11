#!/usr/bin/env bash
# Bounded retry for the cosign calls of Deploy Development (docs/ci-cd.md).
# Rekor and Fulcio can answer a transient 5xx; cosign gives up after its own
# short retry. Re-signing the same digest is safe: each run is a new cosign
# invocation with fresh ephemeral keys, a fresh OIDC token and a fresh Fulcio
# certificate, and an extra signature on the digest changes nothing.
#
#   retry.sh LABEL COMMAND [ARG...]
#     Runs COMMAND at most 3 times, sleeping 30 s after the first failure and
#     90 s after the second. Logs each attempt and the last line COMMAND wrote
#     to stderr as the failure reason, and exits with COMMAND's last status
#     after the third failure. COMMAND's own output is passed through.
#
# RETRY_DELAYS overrides the delays (retry_test.sh sets "0 0"); there is one
# attempt more than delays.
set -euo pipefail

die() { echo "::error::$*" >&2; exit 2; }

(( $# >= 2 )) || die "usage: retry.sh LABEL COMMAND [ARG...]"
label="$1"; shift
read -r -a delays <<<"${RETRY_DELAYS:-30 90}"
attempts=$(( ${#delays[@]} + 1 ))
err="$(mktemp)"
trap 'rm -f "${err}"' EXIT

for (( n = 1; n <= attempts; n++ )); do
  echo "${label}: attempt ${n} of ${attempts}"
  status=0
  "$@" 2>"${err}" || status=$?
  cat "${err}" >&2
  if (( status == 0 )); then
    echo "${label}: succeeded on attempt ${n}"
    exit 0
  fi
  reason="$(grep -v '^[[:space:]]*$' "${err}" | tail -n 1 | cut -c 1-300 || true)"
  if (( n == attempts )); then
    echo "::error::${label}: attempt ${n} of ${attempts} failed (exit ${status}): ${reason:-no error output}; giving up"
    exit "${status}"
  fi
  delay="${delays[n - 1]}"
  echo "::warning::${label}: attempt ${n} of ${attempts} failed (exit ${status}): ${reason:-no error output}; retrying in ${delay} s"
  sleep "${delay}"
done
