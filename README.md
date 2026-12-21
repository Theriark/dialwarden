<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/dw-mark-dark.svg">
    <img src="apps/web/public/brand/icon-512x512.png" width="200" alt="Dialwarden logo">
  </picture>
</p>

<h1 align="center">Dialwarden</h1>

<p align="center">
  <strong>Every setting of your game servers, typed, described and one click from a rollback.</strong><br>
  Self-hosted · one Docker image · Free and Paid plans
</p>

<p align="center">
  <img src="https://img.shields.io/badge/first%20release-27.0.0%20in%20preparation-2E8B57" alt="First release 27.0.0 in preparation">
  <img src="https://img.shields.io/badge/node-24-339933?logo=node.js&logoColor=white" alt="Node.js 24">
  <img src="https://img.shields.io/badge/SQLite-embedded-003B57?logo=sqlite&logoColor=white" alt="SQLite">
  <img src="https://img.shields.io/badge/docker-one%20image-2496ED?logo=docker&logoColor=white" alt="One Docker image">
  <img src="https://img.shields.io/badge/license-FCL--1.0--MIT-blue" alt="FCL-1.0-MIT licence">
</p>

**Self-hosted settings editor for dedicated game servers installed with SteamCMD.**

Dialwarden reads a server's config files and launch parameters, shows them as typed,
described settings, and writes back only the values you change, so hand edits, comments
and unknown keys are kept. Every save is snapshotted; rollback is one click.

**Connect → Detect the game → Edit typed settings → Review the diff → Save and apply → History**

**One image · Local folders and SFTP · 7 games · No telemetry, no account, offline licence key**

[Quick Start](#-quick-start) · [Preview](#-preview) · [Supported games](#-supported-games) · [Free and Paid](#-free-and-paid) · [Privacy](#privacy) · [Documentation](#-documentation)

---

# 🚀 Quick Start

Dialwarden is one Docker image, `ghcr.io/theriark/dialwarden`, for `linux/amd64` and
`linux/arm64`. No environment variable is required: the defaults give a working instance.

> The first release, `27.0.0`, is in preparation. Until it is published, use the release
> candidate tag `27.0.0-rc.1` in the commands below.

## 1. Start it

```bash
docker volume create dialwarden-data

docker run -d --name dialwarden \
  --restart unless-stopped \
  -p 127.0.0.1:8080:8080 \
  --read-only --tmpfs /tmp \
  -v dialwarden-data:/data \
  ghcr.io/theriark/dialwarden:27.0.0
```

The container listens on port 8080, runs as UID and GID 10001, and keeps everything in
`/data`: the database, the app secret key, the snapshots of your game files and the backups.

## 2. Create the owner

A fresh instance has no account. Until the owner exists, the container log prints a
one-time setup link:

```bash
docker logs dialwarden
# Dialwarden first-run setup: open http://localhost:8080/setup#token=<setup token> ...
```

Open the link, and create the owner. The token is deleted once the owner exists.

## 3. Add a server

Add a game server by a **Local folder** (a bind mount of the game folder on the same host)
or by **SFTP** (another host over SSH, including Windows hosts with OpenSSH and the built-in
SFTP of game panels). Dialwarden detects the game and imports its files.

## Docker Compose with Local bind mounts

```yaml
services:
  dialwarden:
    image: ghcr.io/theriark/dialwarden:27.0.0
    restart: unless-stopped
    user: "10001:10001"
    read_only: true
    tmpfs:
      - /tmp
    ports:
      - "127.0.0.1:8080:8080"
    environment:
      BASE_URL: https://dialwarden.example.com
      TRUSTED_PROXIES: <your proxy IP>
      APP_SECRET_KEY: ${DIALWARDEN_APP_SECRET_KEY}
      # DIALWARDEN_LICENCE: ${DIALWARDEN_LICENCE}
    volumes:
      - /srv/dialwarden/data:/data
      - /srv/games/valheim:/games/valheim
      - /srv/games/rust:/games/rust
```

Prepare the data folder (owned by UID 10001, mode 700) before the first start. The full
install, reverse proxy, health checks and upgrades: [docs/install.md](docs/install.md).

---

# 🚀 Project Status

| | |
| --- | --- |
| First release | **27.0.0**, in preparation; release candidate `27.0.0-rc.1` |
| Image | `ghcr.io/theriark/dialwarden`, `linux/amd64` and `linux/arm64` |
| Plans | Free and Paid in the same image; a licence key turns Paid on |
| Licence | source-available, [FCL-1.0-MIT](LICENSE) |
| Runtime | Node.js 24, Fastify, SQLite (better-sqlite3 with Drizzle) |
| Web app | React, TanStack Router and Query, Tailwind CSS, Vite |
| Games | 7 game packs, every one in the Free plan |

---

# 📸 Preview

The pictures below come from the running Development environment of Dialwarden, with its
test fleet of eight game servers on the Paid plan.

## Fleet

Every server with its game, its state and its last change. Drift alerts and the changes
scheduled this week sit on top.

![Dialwarden fleet, dark theme](docs/images/fleet-1440-dark.png)

## Light theme

![Dialwarden fleet, light theme](docs/images/fleet-1440-light.png)

## Typed settings

Each setting with its name, its description, its type and its limits. Settings that need a
restart, settings a game panel manages, and secrets are marked.

![Dialwarden typed settings editor for a Valheim server](docs/images/server-settings-1440.png)

## History and drift

Every change of a server, newest first, with the background drift check that records edits
made outside Dialwarden. Any version can be restored.

![Dialwarden server history with drift detection](docs/images/server-history-1440.png)

## Matrix

The settings of every server of one game side by side, with the differences marked.

![Dialwarden settings matrix comparing two Valheim servers](docs/images/matrix-1440.png)

## Activity

Everything that happened across the fleet: saves, hook runs, pending changes, drift and
backups.

![Dialwarden activity feed](docs/images/activity-1440.png)

## On a phone

| Fleet | Typed settings |
| --- | --- |
| <img src="docs/images/fleet-390.png" width="260" alt="Dialwarden fleet on a phone"> | <img src="docs/images/server-settings-390.png" width="260" alt="Dialwarden settings on a phone"> |

---

# What is Dialwarden?

A dedicated game server is configured in files: ini, json, lua, xml, and a launch line, each
game in its own format. Editing them by hand means looking up every key, keeping the files
of several servers alike, and hoping nothing breaks on the next restart.

Dialwarden reads those files through a local folder or SFTP, and shows each setting as a
typed, described field. It writes back only the values you change, checks them against the
game's limits, shows the diff before it saves, and snapshots every version. It can stop,
start or restart the server around a save.

Dialwarden only reads and writes setting files. It never installs, updates or runs a game
server, and it is not a game panel ([docs/panels.md](docs/panels.md)).

---

# 🎛️ Why the name?

A **dial** is what you turn to set a value, and the logo's gauge shows one. A **warden**
keeps watch: Dialwarden keeps every version of your settings, notices edits made outside it,
and lets you turn any change back.

---

# Why Dialwarden?

| The problem | What Dialwarden does |
| --- | --- |
| Every game has its own file formats and keys | typed, described settings from a game pack, with limits and defaults |
| A save rewrites the whole file and loses comments | only the changed values are written; comments and unknown keys stay |
| A bad change breaks the server | lint before save, a diff to review, and one-click rollback to any version |
| Someone edited the file by hand | outside edits are detected and recorded as history entries |
| Several servers of one game drift apart | presets, and the matrix that marks every difference |
| Some files may only change while the game is stopped | the change waits as pending until the server stops, or the apply step stops it |

---

# ✨ Features

## Editing

- Typed and raw editors, with lint and a diff before every save.
- Writes back only the values you change; hand edits, comments and unknown keys are kept.
- Secrets masked in the editor and in diffs, and never logged.
- Settings that game panels manage are read-only in the typed editor.
- Presets of saved settings, applied to a server with a diff.

## History

- A snapshot of every save; restore any version with one click.
- Edits made outside Dialwarden are detected when a server is opened, and on a timer with
  background drift checks (Paid).
- Scheduled changes with automatic revert (Paid).

## Servers

- Local folder and SFTP connectors, with host key confirmation for SFTP.
- Game detection from the Steam app manifest or the game's marker files.
- Status probes (RCON, telnet, Steam A2S query, WebRCON, Palworld HTTP API) and control hooks
  (SSH command, Docker socket proxy) for stop, start, restart and apply.
- One-line launch snippets for bash, PowerShell, Docker Compose and systemd.

## Team (Paid)

- Users with the owner, admin, editor and viewer roles, and per-server grants.
- Single sign-on (OIDC) and API tokens.
- An audit log with a chain check (all plans) and CSV export (Paid).

## Fleet (Paid)

- Apply presets to many servers at once.
- The settings matrix and change reports you can print, copy as Markdown or post to Discord.
- Notification channels: in-app, webhook, Discord and e-mail.

## Operations

- Daily app backups inside `/data`, export and import to move to another host.
- `/healthz` and `/readyz`, and a Docker health check.
- Two-factor sign-in, your own sessions, privacy controls for retention, export and erasure.
- No telemetry, no update check and no licence check over the network.

---

# 🎮 Supported games

| Game | Pack | Files Dialwarden edits | Settings |
| --- | --- | --- | --- |
| [7 Days to Die](docs/games/7dtd.md) | `7dtd` | `serverconfig.xml`, `serveradmin.xml` (raw only), launch line | 101 |
| [ARK: Survival Ascended](docs/games/ark-sa.md) | `ark-sa` | `GameUserSettings.ini`, `Game.ini`, launch line | 135 |
| [Enshrouded](docs/games/enshrouded.md) | `enshrouded` | `enshrouded_server.json` | 61 |
| [Palworld](docs/games/palworld.md) | `palworld` | `PalWorldSettings.ini`, launch line | 130 |
| [Project Zomboid](docs/games/pzomboid.md) | `pzomboid` | server ini, `SandboxVars.lua`, launch line | 147 |
| [Rust](docs/games/rust.md) | `rust` | `server.cfg`, `users.cfg` (raw only), launch line | 59 |
| [Valheim](docs/games/valheim.md) | `valheim` | launch line | 24 |

Every game is in the Free plan. What each page covers, and the terms used:
[docs/games/README.md](docs/games/README.md).

Dialwarden is not affiliated with or endorsed by Valve or any game publisher. Game names are
used only to say which games it works with; they belong to their owners.

---

# 💳 Free and Paid

One Docker image with two plans:

- **Free**: up to 3 servers, local folder and SFTP connectors, all supported games, typed and
  raw editor, diff, lint, history of the last 5 versions, 3 presets, the apply step (stop,
  start, restart hooks), two-factor sign-in, app backup.
- **Paid**: unlocked by an offline licence key in the same image. More servers, users and
  roles, audit log CSV export, OIDC sign-in, API tokens, full history, unlimited and bulk
  presets, scheduled changes with automatic revert, drift alerts, notification channels,
  comparison matrix and change reports.

The full list is in [docs/licence-and-plans.md](docs/licence-and-plans.md).

The key is checked inside the image, offline, with no account and no phone-home. When a
licence ends nothing is deleted and game servers are never touched.

---

# 🧩 Core Concepts

## Server

One game server Dialwarden manages, reached through a connector.

## Connector

How Dialwarden reaches the files: a **Local folder** inside the container, or **SFTP** to
another host ([docs/connectors.md](docs/connectors.md)).

## Game pack

The files, settings, types, limits, defaults, rules, secret fields and apply policy of one
game, in `packs/`.

## Snapshot

A saved version of a server's files. Every save makes one; restoring one is a new save.

## Apply step

Stop, save and start (or restart) around a change, through the server's control hook. A
change to a stopped-only file waits as pending until the server stops.

## Drift

A change to a server's files made outside Dialwarden, found when the server is opened or by
the background check, and recorded in the history.

## Preset

Saved settings you can apply to any server of the same game, with a diff. Per-server
settings, such as a port or a save folder, are never part of a preset.

---

# 🏗️ Architecture

```text
 Browser ──► ┌────────────────────────────────────────────┐
             │ Dialwarden container (port 8080, UID 10001) │
             │  web app (React)                            │
             │  API (Fastify) · game packs · scheduler     │
             │  /data: SQLite · app key · snapshots ·      │
             │         backups                             │
             └───────┬──────────────────┬─────────────────┘
                     │                  │
        Local folder (bind mount)   SFTP (SSH) to game hosts
                     │                  │
                     ▼                  ▼
              game server files    game server files
                     ▲
   status probes and hooks: RCON · telnet · A2S · WebRCON · SSH · Docker socket proxy
```

Everything the instance needs is in one image and one data folder. With its default settings
it makes no outbound connection ([Privacy](#privacy)).

---

# ⚡ Design Principles

## Change only what you changed

A save rewrites the values you edited and nothing else, so the file stays yours.

## Every version is kept

Every save is a snapshot, an outside edit is a history entry, and a restore is one more save.

## Nothing leaves without you

No telemetry, no update check, no licence check over the network. Every outbound connection
is one you set up yourself.

## A game server is an admin account

Dialwarden holds the passwords of your game servers, so it treats them that way: secrets
encrypted with AES-256-GCM under the app key, masked in the editor and never logged.

---

# ⚙️ Configuration

| Variable | Default | What it does |
| --- | --- | --- |
| `APP_SECRET_KEY` | generated into `/data/app-secret.key` | 64 hexadecimal characters; encrypts every stored secret. A backup restores only with the same key. |
| `SESSION_SECRET` | derived from the app key | 64 hexadecimal characters; signs the session cookie |
| `BASE_URL` | none | the address people use; with `https://` the cookie is `Secure` with the `__Host-` prefix and responses carry HSTS |
| `TRUSTED_PROXIES` | none | your reverse proxy's addresses; only these may set `X-Forwarded-For` |
| `DIALWARDEN_LICENCE` | none | a licence key, read once at start and kept in memory only |
| `LOG_LEVEL` | `info` | log level |
| `BACKUP_SCHEDULE`, `BACKUP_TZ` | `30 3 * * *`, `Europe/Lisbon` | when the daily backup runs |
| `RETENTION_SCHEDULE`, `RETENTION_TZ` | `50 3 * * *`, `Europe/Lisbon` | when the snapshot and audit retention job runs |
| `HOOK_WAIT_MS` | `10000` | how long a stop or start waits for the server status to change |
| `PORT`, `HOST` | `8080`, `0.0.0.0` | listening port and address inside the container |

Every variable and its rules: [docs/install.md](docs/install.md#environment-variables).

---

# 🛡️ Production Deployment

- Put Dialwarden behind a reverse proxy with TLS, set `BASE_URL` to its `https://` address
  and `TRUSTED_PROXIES` to the proxy ([docs/install.md](docs/install.md#behind-a-reverse-proxy)).
- Set `APP_SECRET_KEY` yourself and keep it in a password manager: backups restore only with
  the same key.
- Pin the image version, or better its digest, so an upgrade is always your choice.
- Treat Dialwarden like an admin account on your game servers
  ([docs/security.md](docs/security.md)).
- If a game panel runs the servers, read the warning in [docs/panels.md](docs/panels.md)
  first: some panels rewrite files on start.

---

# 💾 Backup and Restore

A backup runs once a day inside the app, at 03:30 Europe/Lisbon by default, into
`/data/backups/`. Run one now from **Settings → Backup → Run now**, or:

```bash
docker exec dialwarden node dist/cli.js backup
```

Backups are local only: copy them off the host yourself. Restore, export and import, and
restoring an earlier version of a single game file: [docs/backup.md](docs/backup.md).

## Upgrades

Take a backup and copy it off the host, change the image tag, then pull and recreate the
container with the same `/data` and the same `APP_SECRET_KEY`. Migrations run at start and
only go forward; before each one Dialwarden copies the database to
`/data/backups/pre-migration/` ([docs/install.md](docs/install.md#upgrade)).

---

# 🚢 Releases

Feature branches merge into `development` through pull requests with CI. A release candidate
(`v27.x.y-rc.N`) is promoted to Stage as the same tested image. The release never rebuilds:
it tags exactly what Stage runs as `27.x.y` and `latest` in GitHub Container Registry and
publishes the GitHub Release with the SBOM. How CI, the Stage promotion and the release work: [docs/ci-cd.md](docs/ci-cd.md).

---

# Privacy

Dialwarden has no telemetry. With its default settings it makes no outbound connection: no
usage statistics, no update check, no licence check, no crash reports. The licence key is
checked offline inside the image. A test boots the app with default settings and fails on
any network or DNS attempt. The web app loads everything from your own instance.

Every outbound connection it can make is one you set up yourself:

| Connection | Goes to | Triggered by | How to turn it off |
| --- | --- | --- | --- |
| SFTP (SSH) | The game host of an SFTP server you added | Reading or saving that server's files: opening it, saves, restores, presets, schedules, background drift checks | Remove the server, or use a Local folder instead |
| SFTP while adding or editing a server (owner only) | The host the owner entered | The owner pressing **Test connection**, fetching the host key to confirm it, or detecting the game | Nothing goes out until the owner does one of these |
| Status probes and the game's own save and stop (RCON, telnet, Steam A2S query, WebRCON, Palworld HTTP API) | The SFTP host of the server, or the probe host an owner or admin set | Showing the server's status; the stop, start and apply steps; and **Save** or **Stop** run by hand on the Hooks page | Probes go only to your own servers. A Local server has no probe unless a host is set on its Hooks page; remove that host to stop it |
| SSH command hook | The game host, over the server's SSH connection | Running the hook (restart or start), by hand or in an apply step | Remove the hook on the server's Hooks page |
| Docker socket proxy hook | The proxy address you entered | Status, start, stop and restart of that server | Remove the hook on the server's Hooks page |
| Single sign-on (OIDC, Paid) | Your identity provider: discovery, token and key endpoints | Saving the SSO settings, and every SSO sign-in | Turn single sign-on off in Settings, Single sign-on |
| Generic webhook (Paid) | The https address you entered | The activity events the channel subscribes to, and Send test | Disable or delete the channel in Settings, Notifications |
| Discord webhook (Paid) | The Discord webhook address you entered | As above | As above |
| E-mail over SMTP (Paid) | The SMTP server you entered | As above | As above |

Single sign-on and the notification channels reach only public addresses, unless the owner
(SSO) or an admin (a channel) allows a private network for that connection. Link-local and
cloud metadata addresses are never reached. The About page lists the configured notification
hosts. A generic webhook channel can sign every delivery with HMAC-SHA256; see
[Webhook signing](docs/security.md#webhook-signing) for the headers and how a receiver checks
them. Details: [docs/security.md](docs/security.md#outbound-connections) and
[docs/connectors.md](docs/connectors.md#which-hosts-a-probe-or-hook-may-reach).

---

# 📚 Documentation

| Page | What it covers |
| --- | --- |
| [Install and upgrade](docs/install.md) | `docker run`, Docker Compose, first run, health checks, upgrades |
| [Connectors](docs/connectors.md) | local folders, SFTP, status probes and hooks |
| [Game panels](docs/panels.md) | using Dialwarden next to Pterodactyl or Pelican |
| [Supported games](docs/games/README.md) | the 7 games and their files |
| [Licence and plans](docs/licence-and-plans.md) | Free and Paid, licence keys |
| [Backup and restore](docs/backup.md) | backups, restore, export and import |
| [Security model](docs/security.md) | roles, sessions, secrets and outbound connections |
| [Licences](docs/licences.md) | third-party licences |
| [CI/CD](docs/ci-cd.md) | CI, Stage promotion and release |

---

# 🤝 Contributing

`development` is the integration branch. Work happens on feature branches with pull requests
into it, and every commit is signed off (DCO): see [CONTRIBUTING.md](CONTRIBUTING.md).

Report vulnerabilities privately: see [SECURITY.md](SECURITY.md).

---

# 📄 License

Source available under the [Fair Core License, Version 1.0, MIT Future License](LICENSE)
(FCL-1.0-MIT). Each version becomes MIT two years after its release. The licence forbids
moving, changing, disabling or circumventing the licence key functionality;
[LICENSING.md](LICENSING.md) says which code that is. Third-party licences:
[docs/licences.md](docs/licences.md). The image ships their notices in
`/app/THIRD_PARTY_NOTICES`, including the SecLists (MIT) notice of the bundled common-password
list. Plans and licence keys: [docs/licence-and-plans.md](docs/licence-and-plans.md).

<p align="center">Powered by <strong>Theriark</strong></p>
