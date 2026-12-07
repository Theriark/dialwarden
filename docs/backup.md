# Backup and restore

Backups are in the Free plan. Only the owner can see and run them
(Settings, Backups).

**Backups are local only.** Dialwarden writes them into its own data folder,
`/data/backups/`, on the same disk as the live data. It copies nothing off
the host. A disk failure or a lost host takes the backups with it. Copy them
off the host yourself ([Off-host copies](#off-host-copies)).

## What is in a backup

Each backup is a folder `/data/backups/YYYYMMDD-HHMM/` (the time is UTC) with:

- `dialwarden.db`: a consistent copy of the database, made with the SQLite
  backup API while the app runs, never a plain file copy.
- `snapshots/`: every saved version of your game files that the copy refers
  to, hard-linked from `/data/snapshots/` (copied when a hard link is not
  possible), so pruning snapshots never breaks a backup.
- `manifest.json`: the app version, the migration, the SHA-256 and size of
  the database and of every snapshot file, the row counts and the integrity
  result.

A backup counts only when SQLite's `integrity_check` on the copy answers
`ok`. Otherwise the folder is deleted, the activity event `backup.failed` is
written and an error is logged.

A backup does **not** contain the app secret key (`/data/app-secret.key` or
`APP_SECRET_KEY`). Without that key, the secrets in the database (SFTP, RCON
and panel passwords, the instance SSH key, the licence pasted in the UI,
notification secrets, two-factor secrets) cannot be read. Keep the key
somewhere else ([install.md](install.md#the-app-secret-key)).

### Snapshots are not encrypted yet

The database encrypts secrets with the app key. The snapshot files do not:
they are the game's config files, gzip-compressed, **with the game's
passwords in plain text**. The same goes for the copies in each backup.
Encrypting snapshot and backup files with the app key is planned before
27.0.0.

Until then, Dialwarden makes them owner-only: files `0600`, folders `0700`,
whatever the process umask. Protect the data volume like the key file: no
other user, container or backup tool that you do not trust should be able to
read it.

At every start, Dialwarden sets files and folders under `/data/snapshots/`
and `/data/backups/` that an older version wrote `0640` and `0750` to `0600`
and `0700`. A path it cannot change does not stop the start. Look for these
warnings in the log:

- `some snapshot or backup files could not be made owner-only`, with the
  paths and the reason (for example a file another user owns). Fix the owner
  (`chown 10001:10001`, or the user your container runs as) and restart.
- `snapshot or backup folder is a symbolic link: its modes were not
  tightened`. Dialwarden does not follow links. Set the modes on the target
  yourself (`chmod -R go-rwx <target>`).

## Schedule

A backup runs once a day inside the app, at 03:30 Europe/Lisbon by default.
Change it with `BACKUP_SCHEDULE` (cron syntax) and `BACKUP_TZ`
([install.md](install.md#environment-variables)). An invalid value is logged
and the default is used. Settings, Backups shows the schedule in effect.

Only one backup runs at a time. Each one writes the activity event
`backup.done` or `backup.failed`.

## Retention

After every backup, Dialwarden deletes older ones. It keeps:

- every backup of the last 3 days, and
- never fewer than the last 3 successful backups, however old.

A folder left incomplete by a crash is deleted once it is more than a day
old.

Separately, before each database migration at an upgrade, a copy of the
database goes to `/data/backups/pre-migration/`. The last 3 are kept.

## Run a backup now

- Web app: Settings, Backups, **Run now**.
- Command line, next to the running app:

  ```sh
  docker exec dialwarden node dist/cli.js backup
  ```

## Verify

Settings, Backups lists each backup with its time, size and integrity state.

To check a backup completely:

```sh
docker exec dialwarden node dist/cli.js backup verify /data/backups/<id>
```

It recomputes the SHA-256 of the database and of every snapshot file, runs
`integrity_check` and compares the row counts with the manifest. It prints
each check and exits `0` when all pass, `1` otherwise.

The **restore drill** (Settings, Backups, owner only) goes further. It
restores a backup into a scratch folder under `/tmp`, then checks the
integrity, the row counts, three random snapshot files against their
SHA-256, that one encrypted secret decrypts with the current app key, and
that an owner exists. It returns the report and deletes the scratch folder.
Run a drill now and then.

## Restore

`dialwarden restore` verifies the backup, then copies the database and the
snapshot files into an **empty** data folder. It refuses a folder that is not
empty, and one that a running app holds (its lock file
`dialwarden.lock`). It never touches the backup itself.

Example with the Compose setup of [install.md](install.md), restoring backup
`<id>`:

```sh
docker compose stop dialwarden

# Keep the old data folder; the backup is inside it.
sudo mv /srv/dialwarden/data /srv/dialwarden/data.old
sudo install -d -o 10001 -g 10001 -m 700 /srv/dialwarden/data

docker run --rm --user 10001:10001 \
  -v /srv/dialwarden/data.old:/old:ro \
  -v /srv/dialwarden/data:/data \
  ghcr.io/theriark/dialwarden:27.0.0 \
  node dist/cli.js restore /old/backups/<id> --data /data

# Only if the key was generated into the data folder (no APP_SECRET_KEY):
sudo cp -p /srv/dialwarden/data.old/app-secret.key /srv/dialwarden/data/

docker compose start dialwarden
```

Use the same image version as the backup, or a newer one: migrations run at
start, and an older image cannot open a newer database. Start with the same
app key as the backup. If Dialwarden starts without a key, it generates a new
one, and the restored secrets cannot be decrypted.

Sessions in a restored database are kept as they were in the backup, and end
by their own limits ([security.md](security.md#sessions)).

## Move to another host: export and import

Settings, Backups, **Export** takes a fresh backup and downloads it as one
file, `dialwarden-<id>.dwbx`, encrypted with a passphrase you choose:

- The passphrase needs at least 12 printable ASCII characters.
- The file is encrypted with AES-256-GCM, with a key derived from the
  passphrase by scrypt.
- It contains the database, the snapshot files and the app secret key. So
  whoever has the file and the passphrase has every secret in it.

To import, start a new, empty instance and use the import on its setup page,
with the setup token ([install.md](install.md#first-run-create-the-owner)).
Import works only while no account exists.

- An export from a newer Dialwarden version is refused.
- The largest file accepted is 2 GiB.
- All sessions from the export are dropped.
- When the new instance has another app key, every encrypted value is
  re-encrypted with the new key, and the audit log chain gets one re-key
  checkpoint so it still verifies.

## Off-host copies

Dialwarden does not copy backups off the host. Do it yourself, for example
once a day after the backup:

- The simplest safe copy is an **export**: it is encrypted, and it includes
  the app key, so keep the passphrase somewhere other than the file.
- If you copy the `/data/backups/` folders instead (with rsync, restic or
  similar), remember they hold your game passwords in plain text. Copy them
  only to storage that is encrypted and private to you. Copy the app key
  separately, not next to the backups.
- Test a restore on another machine from time to time.

## Restore an earlier version of a game file

This is different from an app backup. Every save in Dialwarden keeps the
version before it as a snapshot. On a server's History page, one click puts a
file back to an earlier version. Anyone with write access to that server can
do it. A restore of a file the game host reads with a shell needs an owner or
admin.

A restore writes the whole old file, secret settings included. When that
changes the value of any secret setting, for example an RCON or admin
password that was rotated since, the web app says so:

> This restore put back 1 secret setting to an earlier value.

A password or key now holds an older value than before. Anyone or anything
that signs in with the newer one needs the older one again, or change it
once more. The number is also in the restore's audit event
(`secretsRestored`).

How long snapshots are kept is a privacy setting (Settings, Privacy): all of
them within the 1 GB storage meter (the default), the newest N versions of
every file, or the last N days. The snapshot retention job never touches the
app backups.
