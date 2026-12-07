# Install and upgrade

Dialwarden is one Docker image. The Free and Paid plans are in the same image;
a licence key turns Paid on ([licence-and-plans.md](licence-and-plans.md)).

- Image: `ghcr.io/theriark/dialwarden`, for `linux/amd64` and `linux/arm64`.
  Releases are tagged with their version (for example `27.0.0`) and `latest`.
  Pin a version, or better its digest, so an upgrade is always your choice.
- The container listens on port `8080` (HTTP).
- It runs as UID and GID `10001`, not as root.
- It keeps everything in `/data`: the database, the app secret key, the
  snapshots of your game files and the backups ([backup.md](backup.md)).

Dialwarden makes no outbound connection with its default settings. See the
Privacy section of the [README](../README.md#privacy).

## What you need

- Docker with Compose, or another runtime that runs OCI images.
- A folder or volume for `/data` that only the container can read.
- For game servers on the same host: the game folders, mounted into the
  container ([connectors.md](connectors.md)).
- For game servers on other hosts: SFTP access to them.
- A reverse proxy with TLS if people reach Dialwarden over a network you do
  not fully trust.

## Environment variables

No variable is required. The defaults give a working instance.

| Variable | Default | What it does |
| --- | --- | --- |
| `APP_SECRET_KEY` | generated into `/data/app-secret.key` | 64 hexadecimal characters. Encrypts every stored secret (SFTP and RCON passwords, the instance SSH key, the licence pasted in the UI, notification secrets). A backup restores only with the same key. |
| `SESSION_SECRET` | derived from the app key | 64 hexadecimal characters. Signs the session cookie. |
| `BASE_URL` | none | The address people use, for example `https://dialwarden.example.com`. With `https://` the session cookie is `Secure` with the `__Host-` prefix and responses carry HSTS. Single sign-on (OIDC) needs it. |
| `TRUSTED_PROXIES` | none | IP addresses or CIDR ranges of your reverse proxy, comma separated. Only these may set `X-Forwarded-For`. Wildcards and very wide ranges (wider than `/8` for IPv4 or `/32` for IPv6) are refused at start. |
| `DIALWARDEN_LICENCE` | none | A licence key. Read once at start and kept in memory only. See [licence-and-plans.md](licence-and-plans.md). |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`. |
| `BACKUP_SCHEDULE` | `30 3 * * *` | When the daily backup runs (cron syntax). |
| `BACKUP_TZ` | `Europe/Lisbon` | Time zone of `BACKUP_SCHEDULE`. |
| `RETENTION_SCHEDULE` | `50 3 * * *` | When the snapshot and audit retention job runs (cron syntax). |
| `RETENTION_TZ` | `Europe/Lisbon` | Time zone of `RETENTION_SCHEDULE`. |
| `HOOK_WAIT_MS` | `10000` | How long a stop or start waits for the server status to change (1 to 120000 ms). Raise it for games that save a large world on shutdown. |
| `PORT` | `8080` | Listening port inside the container. |
| `HOST` | `0.0.0.0` | Listening address inside the container. |
| `DATA_DIR` | `/data` | Data folder inside the container. Keep the default in Docker. |

An invalid `APP_SECRET_KEY`, `SESSION_SECRET`, `BASE_URL`, `TRUSTED_PROXIES`,
`PORT` or `HOOK_WAIT_MS` stops the start with an error. An unknown
`LOG_LEVEL` falls back to `info`. An invalid `BACKUP_SCHEDULE` or
`RETENTION_SCHEDULE` is logged and the default schedule is used.

Leave these unset on a real instance. They exist for development and test
setups only:

- `DEMO_SEED` and `DEMO_SERVERS_DIR`: create demo servers in `/demo-servers`.
- `DEV_SEED_OWNER_EMAIL` and `DEV_SEED_OWNER_PASSWORD`: create the owner at
  first start without the setup page. Remove them after the first start.
- `WEB_DIST` and `PACKS_DIR`: other locations for the web app and the game
  packs.

### The app secret key

If you do not set `APP_SECRET_KEY`, Dialwarden generates one at first start
into `/data/app-secret.key` (mode 0600). It logs a warning, and the web app
shows a banner until the owner confirms the key is saved.

Save the key somewhere other than the Dialwarden host. Without it, the
encrypted values in the database and in every backup cannot be read. To make
your own key:

```sh
openssl rand -hex 32
```

## docker run

```sh
docker volume create dialwarden-data

docker run -d --name dialwarden \
  --restart unless-stopped \
  -p 127.0.0.1:8080:8080 \
  --read-only --tmpfs /tmp \
  -v dialwarden-data:/data \
  -e BASE_URL=https://dialwarden.example.com \
  -e TRUSTED_PROXIES=<your proxy IP> \
  -e APP_SECRET_KEY=<64 hexadecimal characters> \
  ghcr.io/theriark/dialwarden:27.0.0
```

- `-p 127.0.0.1:8080:8080` publishes the port on the host's loopback only, for
  a reverse proxy on the same host. Use `-p 8080:8080` to publish it on every
  interface.
- `--read-only --tmpfs /tmp` is optional. The app writes only to `/data` and
  `/tmp`, so a read-only root file system works.
- A new named volume takes the owner of `/data` in the image (UID 10001), so
  no `chown` is needed.

## Docker Compose with Local bind mounts

Use bind mounts when you want the data in a known folder on the host, or when
the game servers run on the same host and Dialwarden should edit their
folders directly (the Local connector, see [connectors.md](connectors.md)).

```yaml
services:
  dialwarden:
    image: ghcr.io/theriark/dialwarden:27.0.0
    restart: unless-stopped
    # Must own /srv/dialwarden/data and the game files (see below).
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

Put the secrets in an `.env` file next to `compose.yaml` that only you can
read (`chmod 600 .env`):

```sh
DIALWARDEN_APP_SECRET_KEY=<64 hexadecimal characters>
```

Prepare the data folder before the first start:

```sh
sudo mkdir -p /srv/dialwarden/data
sudo chown 10001:10001 /srv/dialwarden/data
sudo chmod 700 /srv/dialwarden/data
docker compose up -d
```

### Who owns the game files

The Local connector keeps the owner, group and mode of every file it writes.
A process that is not root can only give a file its own user and a group it
belongs to. If the container user cannot keep the owner, the save is refused
and the file stays untouched.

So the user in `user:` must own the game files, and the data folder too. Two
ways work:

- Keep `10001:10001` and give that user the game folders
  (`chown -R 10001:10001 /srv/games/valheim`). The game must then run as
  that user too, or be able to read and write the files through its group.
- Set `user:` to the UID and GID that already own the game files and run the
  game, and `chown` the data folder to that user instead.

A Local server folder may not be `/`, and may not be inside, contain or equal
the data folder.

## First run: create the owner

A fresh instance has no account. At every start, until the owner exists, the
container log prints one line:

```text
Dialwarden first-run setup: open https://dialwarden.example.com/setup#token=<setup token> (the token is also in DATA_DIR/setup-token)
```

Without `BASE_URL` the link starts with `http://localhost:8080`.

1. Read the line with `docker logs dialwarden` (or `docker compose logs`),
   or read the file `setup-token` in the data folder.
2. Open `/setup` in a browser.
3. Enter your name, e-mail address and password, and paste the token into
   the Setup token field. The password needs 12 to 256 characters and must
   not be on the common-password list ([security.md](security.md#passwords)).
4. Or import an app backup from another instance instead, with the same
   token ([backup.md](backup.md#move-to-another-host-export-and-import)).

The setup page does not read the token from the `#token=` part of the link
yet, so paste it by hand.

The setup token is deleted once the owner exists. Keep the log private until
then: whoever has the token can create the owner.

After setup:

- Save the app secret key if Dialwarden generated it, then confirm the
  banner.
- Turn on two-factor sign-in for the owner (Settings, Profile).
- Add a server ([connectors.md](connectors.md)).

## Health checks

| Path | Answer |
| --- | --- |
| `/healthz` | `200` with `status`, `version`, `revision`, `buildDate`, `featureBaseline` and `plan` (`free` or `paid`). No licence details. |
| `/readyz` | `200` `{"status":"ready"}` when the database answers, `503` `{"status":"not_ready"}` otherwise (also during a first-run import). |

Both need no sign-in. The image has a Docker `HEALTHCHECK` that calls
`/healthz` every 30 seconds, so `docker ps` shows `healthy` or `unhealthy`.

## Upgrade

1. Read the release notes.
2. Take a backup and copy it off the host
   ([backup.md](backup.md#run-a-backup-now)).
3. Change the image tag, then pull and recreate the container with the same
   `/data` and the same `APP_SECRET_KEY`:

   ```sh
   docker compose pull
   docker compose up -d
   ```

   With `docker run`: `docker pull` the new tag, `docker rm -f dialwarden`,
   then the same `docker run` command with the new tag.

4. Check `/healthz` shows the new version, and sign in.

Database migrations run at start. They only go forward. Before each one,
Dialwarden copies the database to `/data/backups/pre-migration/` (the last 3
copies are kept). An older image cannot open a database that a newer one
migrated. To go back, restore a backup taken before the upgrade
([backup.md](backup.md#restore)).

A licence that covers the first release of a version line (for example
27.0.0) keeps Paid on every patch release of that line (27.0.x). A new line
(27.1) may need a renewed key
([licence-and-plans.md](licence-and-plans.md#when-a-licence-ends)).

## Verify the image

Every image is signed with cosign keyless signing in this repository's CI.
The verify command is in [ci-cd.md](ci-cd.md).

## Next

- [connectors.md](connectors.md): connect game servers.
- [games/](games/): what Dialwarden edits for each game.
- [backup.md](backup.md): backups and restore.
- [security.md](security.md): the security model.
