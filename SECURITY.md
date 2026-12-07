# Security policy

Dialwarden stores SSH keys, SFTP and RCON passwords for game servers, so we treat
security reports with priority.

## Reporting a vulnerability

Please use GitHub private vulnerability reporting on this repository
(Security tab, "Report a vulnerability"). Do not open a public issue.

Include the version (or image digest), what you did, what happened and, if you can,
a minimal way to reproduce it. We confirm receipt and keep you informed until it is
fixed.

## Supported versions

Dialwarden is not released yet. The support period for released versions will be
stated here with the first release (27.0.0).

## First run and the setup token

Until the owner account exists, account creation and backup import on a fresh
instance need the one-time setup token from the container log or the file
`setup-token` in the data folder, so nobody else who reaches the instance can
claim it. Keep the log private until setup is done. `DEV_SEED_OWNER_EMAIL` and
`DEV_SEED_OWNER_PASSWORD` create the owner at first start for unattended test
setups; do not leave them set on a production instance.

## Known limitations

- SFTP servers: SFTP offers no open file to check, so a path is checked
  against the server folder before it is used and checked again afterwards.
  A read is dropped unless the path still leads to the same place inside the
  server folder and names a file with the size, time, owner and mode of the
  one read. A write whose file ends up outside the server folder after the
  rename is reported as refused, but it is not undone: removing it by path
  would follow the same link. This narrows the gap between the check and the
  use but cannot close it. A process on the game host that can write the
  config folder can still swap a folder for a link just before a save and
  back before the check after it, and so put the config file wherever the
  SFTP account can write; a read outside the folder still gets through when
  that file has the same size, time, owner and mode. Give the SFTP account
  access to the game folder only (a chrooted panel account is best).
- SFTP reads stop at 16 MiB, also for a file that grows while it is read or
  whose size the server understates. A folder with more than 10 000
  entries (not counting `.` and `..`), or more than 4 MiB of names, is not
  listed.
- The data folder holds the snapshots (`snapshots/`) and backups
  (`backups/`) of your game files, passwords included, gzip-compressed but
  not encrypted. Dialwarden writes them owner-only (files 0600, folders
  0700), and at start-up it sets files and folders that an older version
  wrote 0640 and 0750 to the same modes. Protect the volume like the key
  file: no other user or container on it.

## Verifying images

Every image is signed with cosign keyless signing from this repository's CI. See
docs/ci-cd.md for the verify command.
