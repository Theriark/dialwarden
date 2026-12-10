#!/usr/bin/env bash
# Self-test of image_digest.sh with synthetic indexes, no registry. Job 4 of
# ci.yml runs it on every gate run (pull requests included), so the guard that
# protects the Development deployment is proven before a merge can use it.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="${here}/image_digest.sh"
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT

d() { printf 'sha256:%064d' "$1"; }
INDEX="$(d 1)"; AMD64="$(d 2)"; ARM64="$(d 3)"; OTHER="$(d 9)"

# index FILE ENTRY... where ENTRY is digest:os/arch[/variant]
index() {
  local file="$1" entry digest platform os arch variant; shift
  local items=()
  for entry in "$@"; do
    digest="${entry%%@*}"; platform="${entry#*@}"
    IFS=/ read -r os arch variant <<<"${platform}"
    items+=("$(jq -n --arg d "${digest}" --arg os "${os}" --arg arch "${arch}" --arg v "${variant:-}" \
      '{mediaType: "application/vnd.oci.image.manifest.v1+json", digest: $d, size: 1,
        platform: ({os: $os, architecture: $arch} + (if $v == "" then {} else {variant: $v} end))}')")
  done
  printf '%s\n' "${items[@]}" | jq -s '{schemaVersion: 2, mediaType: "application/vnd.oci.image.index.v1+json", manifests: .}' > "${file}"
}

pass=0; fail=0
expect() {
  local want="$1" label="$2"; shift 2
  local got=0
  "$@" >"${work}/out" 2>&1 || got=1
  if [[ "${want}" == ok && "${got}" == 0 ]] || [[ "${want}" == fail && "${got}" == 1 ]]; then
    pass=$((pass + 1)); echo "ok   - ${label}"
  else
    fail=$((fail + 1)); echo "FAIL - ${label} (wanted ${want})"; sed 's/^/       /' "${work}/out"
  fi
}

run_guard() {
  local file="$1"; shift
  env DEPLOY_DIGEST="${INDEX}" INDEX_DIGEST="${INDEX}" TESTED_INDEX="${INDEX}" \
    TESTED_AMD64="${AMD64}" TESTED_ARM64="${ARM64}" SCANNED_DIGEST="${INDEX}" "$@" \
    bash "${script}" guard "${file}"
}

index "${work}/good.json" "${AMD64}@linux/amd64" "${ARM64}@linux/arm64"
index "${work}/v8.json" "${ARM64}@linux/arm64/v8" "${AMD64}@linux/amd64"
index "${work}/swapped.json" "${ARM64}@linux/amd64" "${AMD64}@linux/arm64"
index "${work}/other-amd64.json" "${OTHER}@linux/amd64" "${ARM64}@linux/arm64"
index "${work}/other-arm64.json" "${AMD64}@linux/amd64" "${OTHER}@linux/arm64"
index "${work}/extra.json" "${AMD64}@linux/amd64" "${ARM64}@linux/arm64" "${OTHER}@unknown/unknown"
index "${work}/amd64-only.json" "${AMD64}@linux/amd64"
index "${work}/two-amd64.json" "${AMD64}@linux/amd64" "${OTHER}@linux/amd64"
index "${work}/arm-v7.json" "${AMD64}@linux/amd64" "${ARM64}@linux/arm/v7"
echo '{"schemaVersion": 2, "config": {}, "layers": []}' > "${work}/manifest.json"

expect ok "platforms: amd64 and arm64" bash "${script}" platforms "${work}/good.json"
if [[ "$(bash "${script}" platforms "${work}/good.json")" == "amd64=${AMD64}"$'\n'"arm64=${ARM64}" ]]; then
  pass=$((pass + 1)); echo "ok   - platforms: prints amd64 then arm64"
else
  fail=$((fail + 1)); echo "FAIL - platforms: prints amd64 then arm64"
fi
expect ok "platforms: arm64 variant v8 accepted" bash "${script}" platforms "${work}/v8.json"
expect fail "platforms: a third manifest (attestation) is refused" bash "${script}" platforms "${work}/extra.json"
expect fail "platforms: amd64 only is refused" bash "${script}" platforms "${work}/amd64-only.json"
expect fail "platforms: two amd64 manifests are refused" bash "${script}" platforms "${work}/two-amd64.json"
expect fail "platforms: arm/v7 is not arm64" bash "${script}" platforms "${work}/arm-v7.json"
expect fail "platforms: a single-arch manifest is not an index" bash "${script}" platforms "${work}/manifest.json"
expect fail "platforms: a missing file is refused" bash "${script}" platforms "${work}/missing.json"

expect ok "guard: deploy digest and per-arch manifests are the tested ones" run_guard "${work}/good.json"
expect ok "guard: arm64/v8 in the index" run_guard "${work}/v8.json"
expect fail "guard: deploy digest differs from the tested index" run_guard "${work}/good.json" DEPLOY_DIGEST="${OTHER}" INDEX_DIGEST="${OTHER}"
expect fail "guard: index read by another digest" run_guard "${work}/good.json" INDEX_DIGEST="${OTHER}"
expect fail "guard: SBOM scanned another digest" run_guard "${work}/good.json" SCANNED_DIGEST="${OTHER}"
expect fail "guard: amd64 manifest differs from the tested one" run_guard "${work}/other-amd64.json"
expect fail "guard: arm64 manifest differs from the tested one" run_guard "${work}/other-arm64.json"
expect fail "guard: per-arch manifests swapped" run_guard "${work}/swapped.json"
expect fail "guard: extra manifest in the index" run_guard "${work}/extra.json"
expect fail "guard: empty tested amd64 digest" run_guard "${work}/good.json" TESTED_AMD64=
expect fail "guard: tag instead of digest" run_guard "${work}/good.json" DEPLOY_DIGEST=sha-0123
expect fail "guard: uppercase hex is not a digest" run_guard "${work}/good.json" TESTED_INDEX="sha256:$(printf '%064d' 1 | tr 0 A)"
expect fail "guard: unknown subcommand" bash "${script}" deploy "${work}/good.json"

echo "${pass} passed, ${fail} failed"
(( fail == 0 ))
