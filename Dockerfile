# Dialwarden: one image, Free and Paid plans (docs/ci-cd.md).
#
# Build stage: installs the workspace from the lock file, builds it, writes
# THIRD_PARTY_NOTICES and deploys only the server's production files to /out,
# with the web build in /out/public.
# Runtime stage: node:24-slim with /out, run as UID 10001. Nothing from tools/
# reaches the runtime stage. Both FROM lines carry the same digest; Dependabot
# (docker) updates them together. The digest is the node:24-slim (bookworm)
# index with Node.js 24.24.0 (DIAL-22); CI job 4 checks `node --version` in the
# built image on amd64 and arm64 against NODE_EXPECTED in ci.yml, so a digest
# bump updates NODE_EXPECTED in the same change.
FROM node:24-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS build
ENV CI=true \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH
WORKDIR /src
# pnpm is the exact version pinned in package.json "packageManager".
RUN corepack enable
COPY . .
RUN --mount=type=cache,id=dialwarden-pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile
# pnpm deploy derives /out/pnpm-lock.yaml from pnpm-lock.yaml and installs it
# frozen, so the image ships exactly the versions CI tested and audited. Without
# a shared lock file pnpm falls back to a fresh resolution and writes no lock
# file: the test -f refuses that. The derived file is removed afterwards (it
# lists the whole workspace and would add dev packages to the image scan).
# The web build goes to /out/public, which the server serves from /app/public
# (contract C8); a build without index.html fails here.
RUN --mount=type=cache,id=dialwarden-pnpm-store,target=/pnpm/store \
    pnpm run build \
 && pnpm run notices \
 && pnpm --filter @dialwarden/server deploy --prod /out \
 && test -f /out/pnpm-lock.yaml \
 && rm /out/pnpm-lock.yaml \
 && cp -r apps/web/dist /out/public \
 && test -f /out/public/index.html \
 && cp LICENSE LICENSING.md THIRD_PARTY_NOTICES /out/ \
 && test -f /out/data/common-passwords.txt

FROM node:24-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS runtime
# The commit, its commit time and the feature baseline (feature_baseline.sh).
# They go into /app/build-info.json (below), the only place the server reads
# them in production, so no environment variable can move the dates the
# licence rule compares. They never change on promotion: Stage and Production
# run this same digest. A build without both dates fails here.
ARG REVISION=unknown
ARG SOURCE_DATE_EPOCH
ARG FEATURE_BASELINE_EPOCH
ENV NODE_ENV=production
RUN test -n "${SOURCE_DATE_EPOCH}" && test -n "${FEATURE_BASELINE_EPOCH}" \
 || { echo "SOURCE_DATE_EPOCH and FEATURE_BASELINE_EPOCH are required" >&2; exit 1; }
# The base image still ships zlib1g, libpam, glibc (libc6, libc-bin),
# util-linux, libzstd1 and shadow (login, passwd) without the bookworm-security
# fixes for CVE-2026-85091, CVE-2025-6020, CVE-2026-136270,
# CVE-2026-53613/CVE-2026-53615, CVE-2026-124851 (libzstd1, DLA-4946-1) and
# CVE-2026-150246 (login, passwd) (grype gate, ci.yml SBOM job): upgrade only
# those packages, unpinned, so a newer security release is taken as it lands,
# then refuse a build below the fixed versions. The util-linux list is the
# binary packages the base installs, and the base installs login and passwd,
# so --only-upgrade adds nothing; the floor covers util-linux and the shared
# libraries the app can load.
# Remove this step once the node:24-slim digest above carries all six fixes.
RUN apt-get update \
 && apt-get install -y --no-install-recommends --only-upgrade \
      zlib1g libpam0g libpam-modules libpam-modules-bin libpam-runtime \
      libc6 libc-bin \
      util-linux util-linux-extra bsdutils mount \
      libblkid1 libmount1 libsmartcols1 libuuid1 \
      libzstd1 \
      login passwd \
 && zlib="$(dpkg-query -W -f='${Version}' zlib1g)" \
 && pam="$(dpkg-query -W -f='${Version}' libpam0g)" \
 && libc="$(dpkg-query -W -f='${Version}' libc6)" \
 && libcbin="$(dpkg-query -W -f='${Version}' libc-bin)" \
 && zstd="$(dpkg-query -W -f='${Version}' libzstd1)" \
 && echo "zlib1g ${zlib}, libpam0g ${pam}, libc6 ${libc}, libc-bin ${libcbin}, libzstd1 ${zstd}" \
 && { dpkg --compare-versions "${zlib}" ge '1:1.2.13.dfsg-1+deb12u1' \
      || { echo "zlib1g ${zlib} is below 1:1.2.13.dfsg-1+deb12u1" >&2; exit 1; }; } \
 && { dpkg --compare-versions "${pam}" ge '1.5.2-6+deb12u3' \
      || { echo "libpam0g ${pam} is below 1.5.2-6+deb12u3" >&2; exit 1; }; } \
 && { dpkg --compare-versions "${libc}" ge '2.36-9+deb12u15' \
      || { echo "libc6 ${libc} is below 2.36-9+deb12u15" >&2; exit 1; }; } \
 && { dpkg --compare-versions "${libcbin}" ge '2.36-9+deb12u15' \
      || { echo "libc-bin ${libcbin} is below 2.36-9+deb12u15" >&2; exit 1; }; } \
 && { dpkg --compare-versions "${zstd}" ge '1.5.4+dfsg2-5+deb12u1' \
      || { echo "libzstd1 ${zstd} is below 1.5.4+dfsg2-5+deb12u1" >&2; exit 1; }; } \
 && for pkg in login passwd; do \
      ver="$(dpkg-query -W -f='${Version}' "${pkg}")" \
      && echo "${pkg} ${ver}" \
      && { dpkg --compare-versions "${ver}" ge '1:4.13.1+dfsg1-0+deb12u1' \
           || { echo "${pkg} ${ver} is below 1:4.13.1+dfsg1-0+deb12u1" >&2; exit 1; }; } \
      || exit 1; \
    done \
 && for pkg in util-linux libblkid1 libmount1 libuuid1 libsmartcols1; do \
      ver="$(dpkg-query -W -f='${Version}' "${pkg}")" \
      && echo "${pkg} ${ver}" \
      && { dpkg --compare-versions "${ver}" ge '2.38.1-5+deb12u4' \
           || { echo "${pkg} ${ver} is below 2.38.1-5+deb12u4" >&2; exit 1; }; } \
      || exit 1; \
    done \
 && rm -rf /var/lib/apt/lists/*
# The app needs neither npm, corepack nor yarn at run time: remove them, and
# create the two volume folders of deploy/dokploy.json for UID 10001 (a new
# named volume copies their owner and mode). Everything else stays owned by
# root, so the app can write only to /data, /demo-servers and /tmp. /data holds
# the app key, the database and the snapshots with the game passwords, so it
# is owner-only (AppSec X5).
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* \
 && mkdir -p /data /demo-servers \
 && chown 10001:10001 /data /demo-servers \
 && chmod 0700 /data \
 && chmod 0750 /demo-servers
WORKDIR /app
# /app/public (the web build) is owned by root like the rest of /app.
COPY --from=build /out/ /app/
RUN printf '{"revision":"%s","buildEpoch":"%s","featureBaselineEpoch":"%s"}\n' \
      "${REVISION}" "${SOURCE_DATE_EPOCH}" "${FEATURE_BASELINE_EPOCH}" \
      > /app/build-info.json \
 && chmod 0444 /app/build-info.json
USER 10001:10001
VOLUME ["/data", "/demo-servers"]
EXPOSE 8080
# The probe follows PORT and HOST as the app reads them (config.ts): PORT or
# 8080, and HOST unless it is unset or a wildcard (0.0.0.0, ::), which the
# probe reaches on 127.0.0.1. An IPv6 HOST goes in brackets.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "const env = (name) => (process.env[name] ?? '').trim(); const bare = env('HOST').replace(/^\\[(.*)\\]$/, '$1'); const host = ['', '0.0.0.0', '::'].includes(bare) ? '127.0.0.1' : bare.includes(':') ? `[${bare}]` : bare; fetch(`http://${host}:${env('PORT') || '8080'}/healthz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/main.js"]
