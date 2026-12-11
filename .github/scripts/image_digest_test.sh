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

# labels: imagetools inspect --format '{{json .Image}}' shapes.
REV="0123456789abcdef0123456789abcdef01234567"
WRONG="fedcba9876543210fedcba9876543210fedcba98"
# image OS ARCH VARIANT REVISION ("-" leaves the label out)
image() {
  jq -n --arg os "$1" --arg arch "$2" --arg v "$3" --arg rev "$4" '
    {os: $os, architecture: $arch, config: {Labels: ({"org.opencontainers.image.title": "Dialwarden"}
      + (if $rev == "-" then {} else {"org.opencontainers.image.revision": $rev} end))}}
    + (if $v == "" then {} else {variant: $v} end)'
}
# map FILE AMD64_REVISION ARM64_REVISION [ARM64_KEY]
map() {
  jq -n --argjson a "$(image linux amd64 "" "$2")" --argjson r "$(image linux arm64 "" "$3")" --arg k "${4:-linux/arm64}" \
    '{"linux/amd64": $a} + {($k): $r}' > "$1"
}
run_labels() { local file="$1"; shift; env EXPECTED_REVISION="${REV}" "$@" bash "${script}" labels "${file}"; }

map "${work}/labels-good.json" "${REV}" "${REV}"
map "${work}/labels-v8.json" "${REV}" "${REV}" linux/arm64/v8
map "${work}/labels-wrong-amd64.json" "${WRONG}" "${REV}"
map "${work}/labels-wrong-arm64.json" "${REV}" "${WRONG}"
map "${work}/labels-missing-arm64.json" "${REV}" -
map "${work}/labels-missing-amd64.json" - "${REV}"
map "${work}/labels-empty-arm64.json" "${REV}" ""
map "${work}/labels-short.json" "${REV}" "${REV:0:7}"
image linux amd64 "" "${REV}" > "${work}/labels-single.json"
image linux amd64 "" "${WRONG}" > "${work}/labels-single-wrong.json"
image linux arm64 "" "${REV}" > "${work}/labels-single-arm64.json"
jq -n --argjson a "$(image linux amd64 "" "${REV}")" '{"linux/amd64": $a}' > "${work}/labels-amd64-only.json"
jq -n --argjson a "$(image linux amd64 "" "${REV}")" --argjson r "$(image linux arm64 "" "${REV}")" --argjson x "$(image linux arm v7 "${REV}")" \
  '{"linux/amd64": $a, "linux/arm64": $r, "linux/arm/v7": $x}' > "${work}/labels-extra.json"
jq -n --argjson a "$(image linux amd64 "" "${REV}")" --argjson r "$(image linux amd64 "" "${REV}")" \
  '{"linux/amd64": $a, "linux/arm64": $r}' > "${work}/labels-mislabelled-key.json"
echo '{}' > "${work}/labels-none.json"
echo '[]' > "${work}/labels-array.json"

expect ok "labels: correct per-platform map (amd64 and arm64)" run_labels "${work}/labels-good.json"
expect ok "labels: per-platform map with linux/arm64/v8" run_labels "${work}/labels-v8.json"
expect ok "labels: correct single-image shape (PLATFORMS=linux/amd64)" run_labels "${work}/labels-single.json" PLATFORMS=linux/amd64
expect fail "labels: wrong amd64 label" run_labels "${work}/labels-wrong-amd64.json"
expect fail "labels: wrong arm64 label" run_labels "${work}/labels-wrong-arm64.json"
expect fail "labels: missing label on arm64" run_labels "${work}/labels-missing-arm64.json"
expect fail "labels: missing label on amd64" run_labels "${work}/labels-missing-amd64.json"
expect fail "labels: empty label on arm64" run_labels "${work}/labels-empty-arm64.json"
expect fail "labels: short commit as label" run_labels "${work}/labels-short.json"
expect fail "labels: wrong label, single-image shape" run_labels "${work}/labels-single-wrong.json" PLATFORMS=linux/amd64
expect fail "labels: single image is not the two tested platforms" run_labels "${work}/labels-single.json"
expect fail "labels: single image of another platform" run_labels "${work}/labels-single-arm64.json" PLATFORMS=linux/amd64
expect fail "labels: amd64 only is not the two tested platforms" run_labels "${work}/labels-amd64-only.json"
expect fail "labels: an extra platform is refused" run_labels "${work}/labels-extra.json"
expect fail "labels: map key names another platform than its image" run_labels "${work}/labels-mislabelled-key.json"
expect fail "labels: empty platform set" run_labels "${work}/labels-none.json"
expect fail "labels: empty platform set even when no platform is required" run_labels "${work}/labels-none.json" PLATFORMS=" "
map "${work}/labels-short-both.json" "${REV:0:7}" "${REV:0:7}"
expect fail "labels: a short commit is refused even when the labels match it" run_labels "${work}/labels-short-both.json" EXPECTED_REVISION="${REV:0:7}"
expect fail "labels: not an object" run_labels "${work}/labels-array.json"
expect fail "labels: missing file" run_labels "${work}/labels-missing-file.json"
expect fail "labels: EXPECTED_REVISION unset" env -u EXPECTED_REVISION bash "${script}" labels "${work}/labels-good.json"
expect fail "labels: EXPECTED_REVISION not a full commit" run_labels "${work}/labels-good.json" EXPECTED_REVISION="${REV:0:7}"

echo "${pass} passed, ${fail} failed"
(( fail == 0 ))
