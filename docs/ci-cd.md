# CI/CD for dialwarden

Dialwarden is a single-image product. One repository (`Theriark/dialwarden`,
public, FCL-1.0-MIT), one image (`ghcr.io/theriark/dialwarden`, linux/amd64 and
linux/arm64), the Free and Paid plans in the same build. Paid is unlocked by an
offline Ed25519-signed licence key verified inside the image. There is no CE/EE
split and no second image.

## Versions

The first release is `27.0.0`. Candidates are annotated tags `v27.0.0-rc.N`, made by
Promote - Stage. No other major or minor number is invented
(`.github/scripts/release_tags.sh`).

## Branches

- `development`: all work enters here through reviewed pull requests from
  `feat/dialwarden-the-<n>` branches. The only direct commit is the initial
  repository setup.
- `stage`: moved only by the Gate 2 script (fast-forward to the candidate tag).
- `main`: moved only by the Gate 3 script (merge of stage).

## The three workflows

| Workflow | Started by | What it does |
| --- | --- | --- |
| `ci.yml` (CI) | push to development, label `ci-go` on a pull request, manual (`mode=ci` or `mode=lock`) | Merge gate; on a merge, builds the image once in job 4, pushes it and tests that digest, scans, signs and deploys the same digest to Development (guarded) |
| `promote-stage.yml` (Promote - Stage) | Gate 2 approval, on development, input `dry_run` | Verifies what Development runs, tests it, tags `v27.x.y-rc.N`, tags the same digest in GHCR, deploys it to Stage |
| `release.yml` (Release) | Gate 3 approval, on development, input `dry_run` | Releases what Stage runs: GHCR `27.x.y` and `latest`, tag `v27.x.y`, GitHub Release with the SBOM |

A pull request runs CI only when its author adds the label `ci-go`; a push
to a feature branch never runs it. Add the label again (remove it first) to
run CI on a later push.

Promote - Stage, Release, and every CI run that is not a pull request (the
push to development and a manual run) share the concurrency group
`dialwarden-delivery`: no two delivery runs overlap and a live deployment is
never cancelled. A pull request run uses its own group per pull request
(`ci-refs/pull/<n>/merge-run`) and cancels the older run of the same pull
request; a label other than `ci-go` gets a group of its own, so it never
cancels a `ci-go` run. Promote - Stage and Release take `dry_run=true`, which checks
everything and writes nothing.

### Release preconditions (P10-C, G1.7)

Both run in the dry run and the real run, before any write, and job 1 of CI runs
them without Dokploy.

- `tools/check-release-keys` (Promote - Stage): the production key slot of the
  commit to promote must hold one Ed25519 SPKI public key with its SHA-256
  fingerprint in a comment. A missing, unparsable or placeholder slot fails.
- `tools/check-target-env` (G1.7, Promote - Stage and Release): reads the
  variable names of the target Dokploy application through `application.one`
  with the existing `stage` environment secrets, never its values (values of 8
  characters or more are masked), and fails closed when it cannot read them. It
  always runs its fixture self-test first (dirty fixtures must fail, clean ones
  pass).
  - Stage scope (Promote - Stage) refuses `DEV_SEED_OWNER_EMAIL`,
    `DEV_SEED_OWNER_PASSWORD` and `DEMO_SEED=true` (9 Dec: Stage is production
    preparation, so no demo servers). `DIALWARDEN_LICENCE` is allowed, because a
    customer licence may be set through the environment. A Stage application
    that still has `DEMO_SEED=true` therefore blocks a promotion until the
    operator changes it. The `development` scope applies the same rules to
    Development; no workflow runs it yet (`--scope development --fixture FILE`
    or `--application-id ID` by hand).
  - Production scope (Release) also refuses `DEMO_SEED=true` and
    `DIALWARDEN_LICENCE`. It is bound to `PRODUCTION_DOKPLOY_APPLICATION_ID` in
    `release.yml`, empty while Dialwarden has no Production application: the
    step then prints a warning and runs the fixture self-test only.
  - Any change that adds a Production Dokploy deploy must set
    PRODUCTION_DOKPLOY_APPLICATION_ID in the same PR.

### Release dry run before the first promotion (stand-in)

Release ships exactly the immutable digest Stage runs. Before the first Promote -
Stage, Stage runs no image, so `tools/release-source` (step "Read what Stage
runs") decides which digest a run checks:

| Stage runs | Real run | Dry run |
| --- | --- | --- |
| `ghcr.io/theriark/dialwarden@sha256:<64 hex>` | that digest | that digest |
| anything else (a tag such as `:latest`, another image) | fails | fails |
| nothing (`dockerImage` empty or missing) | fails: `Stage runs '', not an immutable ...@sha256 digest` | the immutable digest Development runs, as a stand-in; fails when Development runs none |

A stand-in prints a `::warning::` and puts this line once, as a warning
callout under the heading of the job summary: "Stage is empty; dry run checked the Development digest
`sha256:...` (commit `<sha>`) instead; a real release still requires the Stage
digest". Every later check runs on the stand-in as on a Stage digest; the
steps that use Stage facts do this instead:

- Commit: the revision label of the Development image (as Promote - Stage reads
  it), which must be a commit of development, in place of the stage branch head.
  The check that the label equals the commit is replaced by that ancestry check
  (the commit comes from the label).
- `sha-<commit>` tag equals the digest, cosign verification with the CI
  development identity, SBOM, `/healthz` (of Development, the host that runs the
  digest): unchanged.
- stage branch: reported in the summary and warned about when the gate could not
  fast-forward stage to the commit (what Promote - Stage requires).
- main contains the commit: reported, as for a Stage dry run.
- Candidate: no candidate seals the Development digest yet, so
  `release_tags.sh next` gives the candidate Promote - Stage would tag (with its
  feature-line check) instead of `release_tags.sh current`. Version, stable tag,
  image-exists, tag-exists and release-exists checks and the release notes use it;
  the notes start with a DRY RUN STAND-IN line.
- Writes: skipped as in every dry run; the first write step also refuses a
  stand-in by itself.

The script has unit tests (`pnpm run test`) for each row of the table.

## Merge gate (CI)

`STRICT` in `ci.yml` is `true` since phase P0 added the application: every job
must run and succeed, and a skipped job fails the gate. (`false` was the setup
mode before the application existed: a check without input was skipped, never
passed, and a tripwire failed the run as soon as an application file existed.)

| Job | Checks |
| --- | --- |
| detect | which inputs exist; STRICT value; tripwire |
| 1 - lint, typecheck, unit tests and build | `pnpm install --frozen-lockfile`, then `pnpm run lint` (eslint with security rules, no warnings; prettier), `typecheck`, `test` (vitest; in CI it fails below 90 percent line coverage of `packages/formats` or of `packages/packs-schema`, and fuzzes each format adapter for 30 seconds), `build` (then `check:assets`: no outside host in a CSS `url()` or `@import` of CSS files, HTML and SVG style, or CSS inlined into JavaScript; no outside font host; and ends with `check:bundle`: no private key block, no test-key helper and no public key outside a key slot in the server and entitlement builds); then the release checks without Dokploy ([above](#release-preconditions-p10-c-g17)) and a check that the web bundle carries DOMPurify 3.5 only |
| 5 - Playwright e2e against the server from source | builds the workspace, starts the server from source with a throwaway data folder, a fixture Palworld folder and run-time test keys, and runs every Playwright spec in `apps/web/e2e` (the editor walk on Free, then on Paid, plus the P6, P8, P9, visual and P10 walks and the UI-fix walk), in one worker and in order; before the server starts, `apps/web/e2e/prepare-paid.mjs` writes a run-time test public key into the build's production key slot (of this job's from-source workspace; the image of job 4 uses the committed production key) and signs a test licence, which the editor walk enters on the Licence page (**Use this key**) to switch from Free to Paid between its two parts; the screenshots at 1440, 768 and 390 in light and dark are kept as artefacts for 90 days |
| 2 - dependency audit and licence audit | `pnpm audit --prod --audit-level moderate`, `pnpm run licence:audit` |
| 3 - hygiene | LICENSE is FCL-1.0-MIT; no edition names; no private key block; no OSS claim in README.md, LICENSING.md, docs/ or apps/web/src (the exact phrase "not open source" is the one allowed use); every `packs/*/fixtures` and `packages/formats/fixtures` folder has a SYNTHETIC.md that lists each file as a whole entry; gitleaks on the tree and on every commit of the range |
| 4 - multi-arch image build | the self-test of the digest guard (`.github/scripts/image_digest_test.sh`); the one build of the commit, amd64 and arm64 with SOURCE_DATE_EPOCH, FEATURE_BASELINE_EPOCH and the OCI labels, pushed to GHCR as `sha-<commit>` on a merge to development and loaded locally otherwise ([Image build](#image-build-and-the-licence-build-date)); every check below runs on amd64 and arm64 images that, on a merge, are the pushed per-arch manifests pulled by digest; both carry the commit as `org.opencontainers.image.revision` and the commit time as `created`; image user 10001:10001 and process UID 10001; `node --version` in the built image is exactly `NODE_EXPECTED` (`v24.24.0`, set on the job) on amd64 and on arm64; no tools/ in the image; `/data` owned by 10001, mode 0700, and `/demo-servers` owned by 10001, mode 0750; read-only root file system with /tmp as tmpfs; `/healthz` answers 200 with the commit as `revision`, the commit time as `buildDate`, the feature baseline as `featureBaseline` and the package version; `/readyz` answers 200; `/app/public` owned by root and not writable for UID 10001; `/` answers 200 `text/html` with a Content-Security-Policy that holds `frame-ancestors 'none'` and `script-src 'self'` (recorded in the step summary); `/login` answers 200 `text/html`; the first `/assets/` script of the page answers 200 with an `immutable` cache-control; `/api/v1/does-not-exist` answers 404 JSON; `/healthz` carries `X-Content-Type-Options: nosniff`; the image `HEALTHCHECK` turns `healthy` on the default port and in a second container with `PORT=9090` |
| SBOM | syft SPDX SBOM of the linux/amd64 image and grype scan (fails on a fixable high or critical); on a merge it scans the index job 4 pushed and tested, by digest, and builds nothing |
| DCO | Signed-off-by on every commit (`.github/scripts/dco.sh`) |
| Merge gate summary | the only required result; needs detect, jobs 1 to 5, SBOM and DCO; fails on any failure, and on any skip when STRICT is true |

The root `package.json` provides the scripts `lint`, `format` (prettier
writes), `typecheck`, `test`, `packs:check` (the pack tests only), `build`,
`check:assets`, `check:bundle`, `notices` and `licence:audit`, the
`packageManager` field (pnpm 10, exact version, through corepack) and
`pnpm.onlyBuiltDependencies` (argon2, better-sqlite3).

`pnpm-lock.yaml` is resolved by the lock job (`ci.yml` with `mode=lock`, run on
the feature branch) and committed by it; nobody edits it by hand.

## Workspace

| Path | What it is |
| --- | --- |
| `apps/server` | Fastify server on port 8080: the API, `/healthz`, `/readyz`, and the web app on the same origin |
| `apps/web` | Vite web app, built to `apps/web/dist`; its Playwright walk is in `apps/web/e2e` |
| `packages/entitlement` | Licence key functionality (LICENSING.md): build information, licence rule, feature registry, key slots; `feature-line.json` |
| `packages/formats` | Format engine (contract C2), with synthetic fixtures |
| `packages/packs-schema` | Pack schema (contract C3) |
| `packs/` | Game packs, one folder per game with `pack.json` |
| `tools/licence`, `tools/seed`, `tools/dev-fleet`, `tools/notices`, `tools/check-release-keys`, `tools/check-target-env`, `tools/release-source`, `tools/pack-drift` | Build, release and crew tools (`tools/pack-drift` compares default config files against a pack; `tools/dev-fleet` registers the Development game servers, see its README); never in the image |

Workspace packages resolve to their TypeScript sources for typecheck and tests
(export condition `source`) and to `dist/` at run time; `pnpm -r run build`
builds them in dependency order.

## Image build and the licence build date

The image is built once per commit, in job 4 of CI, and every later step uses
that build by its digest. On a merge to development (with
`DEPLOY_DEVELOPMENT_ENABLED`, the `PUBLISH` value of `ci.yml`):

1. Job 4 builds linux/amd64 and linux/arm64 once (gha build cache) and pushes
   the multi-arch index to GHCR with the single tag `sha-<commit>`. It reads
   the index back (`docker buildx imagetools inspect --raw`), requires exactly
   one linux/amd64 and one linux/arm64 manifest and nothing else
   (`.github/scripts/image_digest.sh platforms`), pulls those two manifests by
   digest and runs every check of job 4 on them: health, CSP and the web UI,
   UID 10001, `NODE_EXPECTED` on both architectures, the `/data` and
   `/demo-servers` modes, the labels. The log and the step summary name the
   tested index and per-arch digests; they are the job's outputs.
2. The SBOM job runs syft on that index digest (linux/amd64) and grype on the
   SBOM. It builds nothing.
3. Deploy Development (after the whole merge gate) builds nothing. Its guard
   reads what GHCR serves under `sha-<commit>` now, reads that index by digest,
   and `.github/scripts/image_digest.sh guard` refuses the deployment unless
   that digest equals the index job 4 tested and the SBOM job scanned, and the
   index's linux/amd64 and linux/arm64 manifests equal the tested ones; it also
   requires `org.opencontainers.image.revision` to be the commit on every
   platform, linux/amd64 and linux/arm64 exactly (`image_digest.sh labels`,
   for a single image or a per-platform map). Only then does it sign that
   digest (cosign keyless), attest the SBOM of the SBOM job and deploy
   `ghcr.io/theriark/dialwarden@<digest>`. The deploy action then confirms that
   Development reports exactly that digest and the commit as its revision.

Pull requests and manual runs build the same way, load the two images into the
runner's Docker and run the same checks on them, but never log in to GHCR or
push. The comparison logic of the guard and of the label check has a self-test with synthetic indexes and image JSON
(`.github/scripts/image_digest_test.sh`) that job 4 runs on every gate run, so a
pull request proves it before a merge uses it.

Promote - Stage and Release never build: they read the digest Development or
Stage runs, check `sha-<commit>` and the cosign signature, and add tags to that
same index with `docker buildx imagetools create` (a carbon copy, same digest).

Build details:

- `SOURCE_DATE_EPOCH` is the commit time of the built commit (`git log -1 --format=%ct`),
  passed as a build argument and with `rewrite-timestamp=true`, so layer and config
  timestamps come from the commit and the build is repeatable.
- The Dockerfile writes the build arguments `REVISION`, `SOURCE_DATE_EPOCH` and
  `FEATURE_BASELINE_EPOCH` into `/app/build-info.json` (owned by root, mode
  0444) and fails when either date is empty. In production the server reads
  the dates only from that file (never from the environment, so `docker run -e`
  cannot move them) and refuses to start without them; `/healthz` reports them
  as `revision`, `buildDate` and `featureBaseline`. Outside production (tests, a
  run from source) the server reads `DIALWARDEN_REVISION`,
  `DIALWARDEN_BUILD_EPOCH` and `DIALWARDEN_FEATURE_BASELINE_EPOCH` instead. Paid is
  active when the licence signature is valid, the licence is not revoked and the
  build is covered by the licence `updatesUntil` (rnd-report-1 3.3, with the
  CRA-safe baseline rule of P1). Stage and Production run the same digest, so
  these values never change on promotion.
- Feature baseline: `packages/entitlement/feature-line.json` names the feature
  line (`27.0`). `.github/scripts/feature_baseline.sh` prints the commit time of
  the tag `v<line>.0` (`v27.0.0`) when it exists, otherwise `SOURCE_DATE_EPOCH`.
  CI passes it to the image build of job 4 (and to the local SBOM build of a run that does not push). Promote -
  Stage (`release_tags.sh next`, also in a dry run) refuses a candidate whose
  major.minor differs from the feature line of the promoted commit, so a new
  feature version starts with a change to `feature-line.json`.
- Labels: `org.opencontainers.image.source`, `revision`, `created` (the commit time)
  and `licenses=LicenseRef-FCL-1.0-MIT`.
- The image: `node:24-slim` (Debian bookworm, Node.js 24.24.0) pinned by its
  index digest `sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8`
  in both stages (Dependabot keeps it current; a bump also updates
  `NODE_EXPECTED` in job 4 of ci.yml); `pnpm deploy --prod` of `@dialwarden/server` only, so nothing from
  `tools/` is in it. The deploy derives its lock file from `pnpm-lock.yaml`
  (`injectWorkspacePackages: true`) and installs it frozen, so the image holds
  exactly the production versions CI tested and audited; the build fails if pnpm
  falls back to a fresh resolution. The runtime stage upgrades only
  `zlib1g`, the libpam packages, `libc6`, `libc-bin`, the installed
  util-linux packages, `libzstd1`, `login` and `passwd` from bookworm-security and fails the build below the
  floors `zlib1g` >= `1:1.2.13.dfsg-1+deb12u1`, `libpam0g` >= `1.5.2-6+deb12u3`,
  `libc6` and `libc-bin` >= `2.36-9+deb12u15` (CVE-2026-136270), and
  `util-linux`, `libblkid1`, `libmount1`, `libuuid1` and `libsmartcols1`
  >= `2.38.1-5+deb12u4` (CVE-2026-53613, CVE-2026-53615), and `libzstd1` >=
  `1.5.4+dfsg2-5+deb12u1` (CVE-2026-124851, DLA-4946-1), and `login` and
  `passwd` >= `1:4.13.1+dfsg1-0+deb12u1` (CVE-2026-150246), until the pinned
  base digest carries the fixes. npm, corepack and yarn removed;
  `USER 10001:10001`; `VOLUME /data /demo-servers` (both owned by 10001;
  `/data` mode 0700, `/demo-servers` mode 0750); `EXPOSE 8080`; `HEALTHCHECK`
  with node `fetch` on `/healthz`, at `PORT` (default 8080) and `HOST` (or
  127.0.0.1 when `HOST` is unset or a wildcard).
  Application files belong to root, so the app writes only to the two volumes
  and `/tmp`. `LICENSE`, `LICENSING.md` and `THIRD_PARTY_NOTICES` are in `/app`.
- Web UI (contract C8, web-serving-decision THE-2195): the build stage copies
  `apps/web/dist` to `/out/public` right after `pnpm deploy` and fails when
  `index.html` is missing, so every image carries the web build at `/app/public`,
  owned by root and read-only for UID 10001. The server reads that folder into
  memory once at start and serves it on the same origin and port as the API,
  with the security headers of `apps/server/src/http/headers.ts`. It finds the
  folder through `WEB_DIST` when that is set, otherwise `public` next to its
  `dist` folder, which is `/app/public` in the image; neither the image nor
  `deploy/dokploy.json` sets `WEB_DIST`. A local production check is
  `pnpm run build`, then `WEB_DIST=apps/web/dist node apps/server/dist/main.js`.
  Without an `index.html` the server logs one warning and serves the API only;
  the image smoke test refuses such an image.
- Only the tag `sha-<commit>` is pushed, by job 4 on a merge. Promote - Stage adds `27.x.y-rc.N` and
  `stage`; Release adds `27.x.y` and `latest`. Every tag is a carbon copy of the
  same multi-arch index digest.
- The digest is signed with cosign keyless (GitHub OIDC). The signing identity is
  `https://github.com/Theriark/dialwarden/.github/workflows/ci.yml@refs/heads/development`;
  Promote - Stage and Release refuse a digest without that signature.
- The SPDX SBOM is attached to the digest as a cosign attestation, kept as a CI
  artefact for 90 days, and attached to the GitHub Release.
- The sign step of Deploy Development retries `cosign sign` and `cosign attest`
  up to 3 times each (30 s, then 90 s backoff, `.github/scripts/retry.sh`),
  because Rekor or Fulcio can return a transient 5xx. Re-signing the same digest
  is safe: every attempt is a new cosign run with a fresh Fulcio certificate,
  and a repeat only adds another signature or an identical SBOM attestation.
  Nothing else is retried: not the verify after signing, not the deployment.

Verify an image yourself:

```
cosign verify ghcr.io/theriark/dialwarden:27.0.0 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity https://github.com/Theriark/dialwarden/.github/workflows/ci.yml@refs/heads/development
```

## Licence keys

- The production licence key pair is created and held by Ruben, outside the crew.
  It is never generated, stored or used by CI or by any crew tool. Its public key
  is committed in `packages/entitlement/keys/production.pub` (P10-C), SPKI
  SHA-256 `efae2f25c17a305681fbc5a66ad31b94e964920b1ce1db8fb7d0bfacd8f4e61a`.
- The development signing key is held by the setup broker. Development no
  longer receives a development licence through `DIALWARDEN_LICENCE` (9 Dec):
  it holds a customer licence entered in Settings, Licence (see the Runtime
  table below).
- CI generates throwaway Ed25519 test keys at run time for the licence unit tests.
  No private key block may be committed (hygiene check).

## Runtime (deploy/dokploy.json)

| Setting | Value |
| --- | --- |
| database | none (SQLite in WAL mode on `/data`) |
| volumes | `/data` (database, snapshots, generated secrets), `/demo-servers` (demo game folders, Development) |
| APP_SECRET_KEY | hex64, generated by the broker; encrypts stored secrets |
| SESSION_SECRET | hex64, generated by the broker |
| BASE_URL | `https://<host>` of the environment |
| DEMO_SEED | literal `false` (9 Dec: Development is production preparation, with no demo servers) |
| TRUSTED_PROXIES | literal `172.31.1.0/24,172.17.0.1` (Dokploy network and the tunnel hop; never a wildcard) |
| LOG_LEVEL | literal `info` |
| BACKUP_SCHEDULE | literal `2000-01-01T00:00:00` on Development and Stage: a date in the past, so the scheduled backups never run (Ruben's rule, 9 Dec: no backups are kept on our VMs). It stops only the scheduled backups: a pending migration still writes a pre-migration copy to `/data/backups/pre-migration/` (newest 3 kept), and existing backups are not removed, because retention runs only after a backup. Removing them is the operator's call ([backup.md](backup.md#schedule)). |

`DIALWARDEN_LICENCE`, `DEV_SEED_OWNER_EMAIL` and `DEV_SEED_OWNER_PASSWORD` are
no longer declared (9 Dec), and `browserAccounts` is empty. Development holds a
customer licence entered in Settings, Licence, the way a customer enters one,
and its owner is made by first-run setup.

How this file reaches Dokploy: it is a declaration. Cloud & Infrastructure
Operations applies it when an application is prepared (the generated values,
volumes and domains). The deploy action (`.github/actions/dokploy-deploy`) only
sets the image (`application.update` with `dockerImage`) and deploys; it never
reads this file or writes the environment. A change here therefore changes no
running application: the operator edits the live environment to match. On
Stage only `BACKUP_SCHEDULE` changes; its other live values stay as they are
until the operator decides otherwise.

First run: while no user exists, `POST /api/v1/setup` and `POST /api/v1/setup/import`
need the one-time setup token from `DATA_DIR/setup-token` (also printed to the
container log at every start until an owner exists) in the header
`X-Dialwarden-Setup-Token`, so an instance is never open without it. Development
is set up through first-run setup like a customer instance; a fresh Stage starts closed and the operator seeds it with
`tools/seed --env stage --setup-token TOKEN --email ADDRESS` after Gate 2
(R&D decision THE-2141). The tool has no built-in address: the operator gives
the owner's address (`--email` or `DIALWARDEN_SEED_OWNER_EMAIL`) and, with
`--team`, the admin, editor and viewer addresses (`--admin-email`,
`--editor-email`, `--viewer-email`, or `DIALWARDEN_SEED_ADMIN_EMAIL`,
`DIALWARDEN_SEED_EDITOR_EMAIL`, `DIALWARDEN_SEED_VIEWER_EMAIL`). Addresses on
reserved domains are refused, in any case: the `.test`, `.example`, `.invalid` and
`.localhost` top-level domains and `example.com`, `example.net` and `example.org`
with their subdomains (RFC 2606, RFC 6761). The accounts are named Owner, Admin, Editor and Viewer.

Dokploy project `Dialwarden`, applications `Dialwarden Development`
(`dev-dialwarden.theriark.dev`) and `Dialwarden Stage`
(`stg-dialwarden.theriark.dev`). Production stays empty until a release is
approved. The Dokploy application ids are filled into `ci.yml`,
`promote-stage.yml` and `release.yml` from the setup broker registration; every
deploying job refuses while they are empty.

## Rollback

Rollback is not a button. Revert on development, let CI deploy the revert to
Development, then promote again. Each deployment records the previous image as the
rollback target, and the deploy action restores it automatically when a deployment
fails. SQLite migrations run forward only at start, after an automatic copy of the
database file; the database is never downgraded. A release that changes the data
format names the last image that can read the old format in its notes.
