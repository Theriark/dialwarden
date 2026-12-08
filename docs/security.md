# Security model

This page explains what Dialwarden protects, from whom, and how. To report a
vulnerability, see [SECURITY.md](../SECURITY.md).

## What Dialwarden holds

- Credentials for your game servers: SFTP and panel passwords, the
  instance's SSH private key, RCON, telnet and admin API passwords.
- The game config files and every saved version of them (snapshots).
- User accounts, password hashes, two-factor secrets and API tokens.
- The single sign-on client secret and notification secrets, when used.
- The audit log.

Anyone who controls Dialwarden can change how your game servers run, and can
read their passwords. Treat it like an admin account on those servers.

## Who can do what

| Role | Can |
| --- | --- |
| Owner | Everything. Exactly one, created at first run. Only the owner adds servers, handles the licence and backups, and manages admins. |
| Admin | Sees every server. Manages editors and viewers, hooks and probes, and the raw editor. |
| Editor | Sees only the servers they have a grant for. A read grant reads; a write grant edits and restores. |
| Viewer | Reads the servers they have a grant for. |

A server without a grant does not exist for that user: the API answers as if
it were missing. More users, roles and grants are Paid
([licence-and-plans.md](licence-and-plans.md)). On Free every user but the
owner acts as a viewer.

Raw edits are owner and admin only, because raw text can put a command into
a file that the game host reads with a shell.

## First run

Until the owner exists, creating the owner and importing a backup need the
one-time setup token. It is printed to the container log at every start and
kept in `/data/setup-token` (mode 0600), and deleted once the owner exists.
Keep the log private until then ([install.md](install.md#first-run-create-the-owner)).
The log line links to `/setup#token=…`, but the setup page does not read the
token from the link yet: paste it into the Setup token field by hand.

`DEV_SEED_OWNER_EMAIL` and `DEV_SEED_OWNER_PASSWORD` create the owner without
the token. They are for test setups. Never leave them set on a real
instance.

## Sessions

- Signing in sets a session cookie: a random 256-bit value, signed,
  `HttpOnly`, `SameSite=Strict`. With an `https://` `BASE_URL` it is also
  `Secure` and named with the `__Host-` prefix. The database keeps only a
  SHA-256 of the value, so a copy of the database holds no usable session.
- Every request that changes something must send the session's CSRF token in
  the `X-CSRF-Token` header.
- A new sign-in always starts a new session (no session fixation).

### Session limits

- A session ends after **30 minutes without activity**.
- A session ends **12 hours after sign-in**, whatever the activity.
- **Background polls do not count as activity.** The web app marks its
  background requests (for example the notification inbox poll) with the
  header `X-Dialwarden-Background: 1`. They are signed in as usual but do not
  extend the 30 minutes. A tab left open therefore signs out after 30 minutes
  even while it keeps polling.

Sessions made by an older version with a longer limit end at the 12-hour
limit too.

### Your sessions

Settings, Profile lists every session of your own account: when it signed
in, when it was last active and its browser. You can sign out one session, or
every session but the current one.

Ending sessions asks you to sign in again first (re-authentication):

- A local account enters its current password. Wrong passwords count against
  the sign-in limit.
- A single sign-on account has no local password. Its sign-in must be less
  than 10 minutes old. Otherwise the web app shows an alert, "Sign in again
  first", with a **Sign in with single sign-on** link. Follow it to sign in
  through the identity provider again, then end the session. Nothing
  redirects on its own.

Nobody can see or end another user's sessions on this screen. API tokens
cannot reach it.

These also end your other sessions: changing your password, and turning
two-factor sign-in on or off.

## Passwords

- Passwords are hashed with argon2id.
- A new password needs 12 to 256 characters.
- A new password is refused when it is on the bundled list of common
  passwords (`password_too_common`). The list has about 43,000 entries: common
  passwords of 12 or more characters, derived from SecLists. The check ignores
  case and runs offline, with no outbound call. It applies at first-run setup,
  password change, invitation accept, password reset and the
  `DEV_SEED_OWNER_PASSWORD` start.
- The list ships in the image as `/app/data/common-passwords.txt`. The server
  checks its SHA-256 at start and does not start if the file is missing or
  changed. Its source and licence are in [licences.md](licences.md).
- Failed sign-ins are counted in a sliding 15-minute window, three ways:
  - 5 per account from one client address (the hard limit);
  - 20 per client address, across accounts;
  - 100 per account across all addresses, a looser limit so nobody can lock
    the owner out from somewhere else.

  An IPv6 client is counted by its /64. While a count is over its limit,
  every attempt is refused, a correct password included, until the oldest
  failure leaves the window.

## Two-factor sign-in

TOTP with an authenticator app, and 10 one-time recovery codes. It is in the
Free plan. Turn it on in Settings, Profile. Turn it on for the owner at
least.

## API tokens (Paid)

- A token is `dw_` plus 32 random bytes. Only its SHA-256 is stored; the value
  is shown once.
- It carries a role no higher than its creator's, and always acts with the
  lower of that role and the creator's current role.
- It cannot sign in, make tokens, manage users or reach your sessions.
- **Expiry**: the web app offers 7, 30, 90 (preselected), 180 or 365 days, a
  custom date, or **No expiry**. No expiry shows a warning: the token works
  until someone revokes it, so a leaked one stays usable. Choose an expiry
  unless a long-running job really needs it. Through the API, a token made
  without `expiresAt` never expires. An expiry in the past is refused.
- An expired token answers `401 token_expired` on every route, and is listed
  as Expired until revoked.
- Changing your password, or turning two-factor sign-in on or off, revokes
  all your tokens.
- On the Free plan tokens stop working but stay stored.

## Single sign-on (Paid)

- OIDC sign-in needs `BASE_URL` (the callback address is built from it).
- An account is matched by issuer and subject, never by e-mail, so an
  identity provider account cannot take over a local one.
- OIDC users get at most the admin role, from the group mapping, at every
  sign-in.
- While single sign-on is on, only the owner can still sign in with a
  password.
- The server reaches the identity provider over https only, to public
  addresses only unless the owner allows a private network, through the
  checked address (no DNS rebinding), with no redirects and short timeouts.

## Secrets at rest

- `APP_SECRET_KEY` (or `/data/app-secret.key`, mode 0600) encrypts every
  stored secret with AES-256-GCM, each with its own context.
- The licence in `DIALWARDEN_LICENCE` is kept in memory only.
- Logs redact authorization headers, cookies, passwords, tokens, licences and
  every secret field.

### The data folder

`/data` holds the app key file, the database and the snapshots, so it is
meant to be **owner-only: the folder `0700`, the files in it `0600`**.

- The image creates `/data` owned by UID 10001 with mode `0700`. A new
  named volume copies that. For a bind mount, create the folder `0700`
  yourself ([install.md](install.md#docker-compose-with-local-bind-mounts)).
- A named volume that an older image created keeps `/data` at `0750`. After
  upgrading, set it to `0700` once:
  `docker exec -u 10001 dialwarden chmod 700 /data`
  ([install.md](install.md#upgrade)). A later fix makes the app do this at
  start.
- The app writes the key file, the setup token, the snapshots and the
  backups owner-only already.
- At this version, the database file and its `-wal` and `-shm` files are
  created with the process umask (usually group- and world-readable), and a
  data folder the app has to create itself gets `0750`. The app is being
  aligned so that it makes these owner-only too. Until then, the `0700`
  folder is what keeps them private: keep it that way.

### Snapshots and backups

Snapshots and backups hold the game files as they are, so they contain the
game's passwords **in plain text** (gzip-compressed, not encrypted).
Encryption with the app key is planned before 27.0.0.

Until then they are **owner-only**: files 0600 and folders 0700, also when
an older version wrote them group-readable; that is tightened at start-up.
Protect the data volume: no other user or container on it. Details in
[backup.md](backup.md#snapshots-are-not-encrypted-yet).

Restoring an earlier version of a file can put back an old password. The web
app then says how many secret settings it put back, and the audit event
records it ([backup.md](backup.md#restore-an-earlier-version-of-a-game-file)).

## Game servers

- **Paths**: a connector never reads or writes outside the server folder.
  Symbolic links that lead out are refused. See
  [connectors.md](connectors.md).
- **SFTP**: the host key is pinned after the owner confirms it, and a changed
  key blocks every read and write. Reads stop at 16 MiB and folder lists at
  10,000 entries or 4 MiB of names. Paths are checked before and after each
  use; this narrows the gap between check and use, but a chrooted SFTP
  account is what closes it
  ([connectors.md](connectors.md#sftp-limits-and-the-check-then-use-gap)).
- **Commands**: Dialwarden only sends commands from the game pack's fixed
  list, or the one fixed SSH command an owner or admin set. Nothing typed in
  the web app reaches a game console or a shell. Launch values with shell
  characters are refused.
- **Control hosts**: probe and hook hosts are resolved once and pinned. Every
  address is checked, and the client connects only to checked addresses.
  Link-local (cloud metadata), unspecified, multicast and broadcast
  addresses, and names that read as a numeric IPv4 address, are refused
  ([connectors.md](connectors.md#which-hosts-a-probe-or-hook-may-reach)).
- **Docker**: the app never mounts the Docker socket. The proxy hook can only
  start, stop and restart the one container with the configured label.

## Outbound connections

With default settings Dialwarden makes no outbound connection: no telemetry,
no update check, no licence check. A test boots the app with default settings
and fails on any network attempt. The connections you can turn on are listed
in the [README](../README.md#privacy).

## The web app

- Content-Security-Policy on the page: scripts load only from the app's own
  origin, and inline scripts run only when their SHA-256 hash is listed
  (`script-src 'self' 'sha256-…'`, no nonce). Styles come from the app's own
  origin, and inline styles are allowed (`style-src 'self'
  'unsafe-inline'`). Images from the app's own origin and `data:` URLs;
  fonts, connections, workers and the manifest from the app's own origin
  only. No plugins (`object-src 'none'`), no `<base>` (`base-uri 'none'`),
  forms post only to the app (`form-action 'self'`), and no framing
  (`frame-ancestors 'none'`, plus `X-Frame-Options: DENY`). Every other
  answer (API, assets, errors) gets `default-src 'none'` and loads nothing.
- `X-Content-Type-Options: nosniff`, a same-origin resource policy, and
  `noindex` for search engines.
- HSTS (one year) when `BASE_URL` is `https://`.
- Behind a reverse proxy, set `TRUSTED_PROXIES`, so client addresses in the
  sign-in limits and the audit log are right.

## Audit log

- Recorded on every plan. Viewing and checking the chain are Free; the CSV
  export is Paid.
- Each row's hash is an HMAC-SHA256 over its own fields (id, time, actor,
  action, target type, target id, server and data) plus the previous row's
  hash. The HMAC key is derived from the app key (HKDF-SHA256, label
  `dialwarden-audit-chain`), so someone who can only write the database
  cannot rewrite history unseen. The newest row is anchored too (an HMAC of
  its id and hash in the settings), so deleted rows are found. The client
  address and user names are outside the hash, so the address setting and
  erasing a user never break the chain.
- The client address is kept truncated by default (/24 for IPv4, /48 for
  IPv6). The owner or an admin can keep it in full or not at all
  (Settings, Privacy).

## The image

- Runs as UID 10001, not root. Works with a read-only root file system.
- No npm, corepack or yarn at run time.
- Every image is built in CI for amd64 and arm64, scanned, and signed with
  cosign; see [ci-cd.md](ci-cd.md).

## Known limitations

- Snapshots and backups are not encrypted yet (above).
- The SFTP check-then-use gap is narrowed, not closed (above).
- Backups are local only ([backup.md](backup.md)).
- `SECURITY.md` lists the current known limitations.
