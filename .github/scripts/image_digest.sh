#!/usr/bin/env bash
# Digest checks for "build once, deploy the digest" (docs/ci-cd.md). The
# registry reads stay in ci.yml; this script only compares, so
# image_digest_test.sh can prove it without a registry.
#
#   image_digest.sh platforms INDEX_JSON
#     INDEX_JSON is the raw multi-arch index (docker buildx imagetools inspect
#     --raw). It must hold exactly two image manifests, linux/amd64 and
#     linux/arm64 (variant v8 or none), and nothing else. Prints
#     "amd64=sha256:..." and "arm64=sha256:...".
#
#   image_digest.sh guard INDEX_JSON
#     The guard before Development is deployed. Environment:
#       DEPLOY_DIGEST  the index digest about to be deployed (what the
#                      sha-<commit> tag resolves to in the registry now)
#       INDEX_DIGEST   the digest INDEX_JSON was read by
#       TESTED_INDEX   the index digest job 4 pushed and smoke-tested
#       TESTED_AMD64   the linux/amd64 manifest digest job 4 smoke-tested
#       TESTED_ARM64   the linux/arm64 manifest digest job 4 smoke-tested
#       SCANNED_DIGEST the index digest the SBOM job scanned
#     Fails unless every digest is a sha256 digest, the index digests are all
#     equal, and the index's per-arch manifests are exactly the tested ones.
#
#   image_digest.sh labels IMAGE_JSON
#     IMAGE_JSON is the output of docker buildx imagetools inspect REF
#     --format '{{json .Image}}': one image object for a single manifest, or a
#     map of platform to image object for an index. Environment:
#       EXPECTED_REVISION  the full commit (40 hex)
#       PLATFORMS          the platforms the image must hold, exactly (default
#                          "linux/amd64 linux/arm64", the ones job 4 tested)
#     Fails unless the image holds exactly PLATFORMS and EVERY platform carries
#     org.opencontainers.image.revision equal to EXPECTED_REVISION.
set -euo pipefail

die() { echo "::error::$*" >&2; exit 1; }

is_digest() { [[ "$1" =~ ^sha256:[0-9a-f]{64}$ ]]; }

platforms() {
  local index="$1" count amd64 arm64
  [[ -s "${index}" ]] || die "index ${index} is missing or empty"
  jq -e '.manifests | type == "array"' "${index}" >/dev/null 2>&1 ||
    die "${index} is not a multi-arch index (no manifests array)"
  count="$(jq '.manifests | length' "${index}")"
  [[ "${count}" == "2" ]] || die "the index holds ${count} manifests, not exactly linux/amd64 and linux/arm64"
  amd64="$(jq -r '[.manifests[] | select(.platform.os == "linux" and .platform.architecture == "amd64"
    and ((.platform.variant // "") == ""))] | if length == 1 then .[0].digest else empty end' "${index}")"
  arm64="$(jq -r '[.manifests[] | select(.platform.os == "linux" and .platform.architecture == "arm64"
    and ((.platform.variant // "") == "" or .platform.variant == "v8"))] | if length == 1 then .[0].digest else empty end' "${index}")"
  is_digest "${amd64}" || die "the index has no single linux/amd64 manifest"
  is_digest "${arm64}" || die "the index has no single linux/arm64 manifest"
  echo "amd64=${amd64}"
  echo "arm64=${arm64}"
}

guard() {
  local index="$1" name found amd64 arm64 status=0
  for name in DEPLOY_DIGEST INDEX_DIGEST TESTED_INDEX TESTED_AMD64 TESTED_ARM64 SCANNED_DIGEST; do
    is_digest "${!name:-}" || die "${name} is '${!name:-}', not a sha256 digest"
  done
  echo "Tested by job 4: index ${TESTED_INDEX}"
  echo "                 linux/amd64 ${TESTED_AMD64}"
  echo "                 linux/arm64 ${TESTED_ARM64}"
  echo "Scanned by SBOM: index ${SCANNED_DIGEST}"
  echo "To deploy:       index ${DEPLOY_DIGEST}"
  [[ "${DEPLOY_DIGEST}" == "${TESTED_INDEX}" ]] ||
    { echo "::error::the digest to deploy ${DEPLOY_DIGEST} is not the tested index ${TESTED_INDEX}" >&2; status=1; }
  [[ "${SCANNED_DIGEST}" == "${TESTED_INDEX}" ]] ||
    { echo "::error::the SBOM job scanned ${SCANNED_DIGEST}, not the tested index ${TESTED_INDEX}" >&2; status=1; }
  [[ "${INDEX_DIGEST}" == "${DEPLOY_DIGEST}" ]] ||
    { echo "::error::the index was read by ${INDEX_DIGEST}, not by the digest to deploy ${DEPLOY_DIGEST}" >&2; status=1; }
  found="$(platforms "${index}")" || exit 1
  amd64="$(sed -n 's/^amd64=//p' <<<"${found}")"
  arm64="$(sed -n 's/^arm64=//p' <<<"${found}")"
  echo "In that index:   linux/amd64 ${amd64}"
  echo "                 linux/arm64 ${arm64}"
  [[ "${amd64}" == "${TESTED_AMD64}" ]] ||
    { echo "::error::the index's linux/amd64 manifest ${amd64} is not the tested ${TESTED_AMD64}" >&2; status=1; }
  [[ "${arm64}" == "${TESTED_ARM64}" ]] ||
    { echo "::error::the index's linux/arm64 manifest ${arm64} is not the tested ${TESTED_ARM64}" >&2; status=1; }
  if (( status != 0 )); then
    echo "::error::refusing to deploy: the image is not the one job 4 smoke-tested" >&2
    exit 1
  fi
  echo "Guard passed: the digest to deploy is the tested index, and its per-arch manifests are the tested ones."
}

labels() {
  local file="$1" platforms="${PLATFORMS:-linux/amd64 linux/arm64}" found want status=0 platform revision
  [[ "${EXPECTED_REVISION:-}" =~ ^[0-9a-f]{40}$ ]] || die "EXPECTED_REVISION is '${EXPECTED_REVISION:-}', not a full commit"
  [[ -s "${file}" ]] || die "image JSON ${file} is missing or empty"
  jq -e 'type == "object"' "${file}" >/dev/null 2>&1 || die "${file} is not an image object or a platform map"
  # One platform per line: "<os>/<arch>[/<variant>]<TAB><revision label>". A
  # single image is named by its own os, architecture and variant; a map entry
  # must be the platform its key names. linux/arm64/v8 is linux/arm64.
  found="$(jq -r '
    def plat: [.os, .architecture] + (if (.variant // "") == "" then [] else [.variant] end) | join("/");
    def norm: sub("^linux/arm64/v8$"; "linux/arm64");
    (if has("config") then [{key: plat, value: .}] else to_entries end)[]
    | (.key | norm) as $key
    | if (.value | type) != "object" or ((.value | plat | norm) != $key)
      then "\($key)\t<platform mismatch>"
      else "\($key)\t\(.value.config.Labels["org.opencontainers.image.revision"] // "")" end' "${file}" | sort)"
  [[ -n "${found}" ]] || die "the image holds no platform"
  want="$(tr ' ' '\n' <<<"${platforms}" | sed '/^$/d' | sort)"
  if [[ "$(cut -f1 <<<"${found}")" != "${want}" ]]; then
    die "the image holds the platforms [$(cut -f1 <<<"${found}" | paste -sd' ')], not exactly [$(paste -sd' ' <<<"${want}")]"
  fi
  while IFS=$'\t' read -r platform revision; do
    echo "${platform}: org.opencontainers.image.revision ${revision:-<missing>}"
    [[ "${revision}" == "${EXPECTED_REVISION}" ]] ||
      { echo "::error::${platform}: revision label '${revision}' is not ${EXPECTED_REVISION}" >&2; status=1; }
  done <<<"${found}"
  (( status == 0 )) || die "refusing: not every platform carries the revision ${EXPECTED_REVISION}"
  echo "Labels passed: every platform carries the revision ${EXPECTED_REVISION}."
}

case "${1:-}" in
  platforms) [[ $# == 2 ]] || die "usage: $0 platforms INDEX_JSON"; platforms "$2" ;;
  guard) [[ $# == 2 ]] || die "usage: $0 guard INDEX_JSON"; guard "$2" ;;
  labels) [[ $# == 2 ]] || die "usage: $0 labels IMAGE_JSON"; labels "$2" ;;
  *) die "usage: $0 platforms|guard INDEX_JSON, or $0 labels IMAGE_JSON" ;;
esac
