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
The log line links to `/setup#token=…`. The setup page fills in the Setup
token field from that link and removes the token from the address bar and the
browser history entry at once; it is never sent to the server in the URL.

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
- **Expiry**: the web app offers 7, 30, 90 (preselected) or 180 days,
  **1 year**, a custom date, or **No expiry**. No expiry shows a warning: the
  token works until someone revokes it, so a leaked one stays usable. Choose an expiry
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
- The app runs with the umask `077`, so every file it makes is `0600` and
  every folder `0700`: the database and its `-wal` and `-shm` files, the lock
  file, the key file, the setup token, the snapshots and the backups. A data
  folder it has to create itself gets `0700`.
- At every start it sets `/data` to `0700`, and the database, its `-wal` and
  `-shm` files and the lock file to `0600`. This also fixes a named volume
  that an older image created with `/data` at `0750`. When it cannot change
  one (for example a file another user owns), it logs a warning naming the
  file and starts anyway; fix that file's owner or mode yourself.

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

Webhook and Discord channels never follow a redirect and read at most
512 KiB of an answer. **Send test** then shows why the message was not
delivered. A redirect reads: "The receiver answered with a redirect, which
Dialwarden does not follow. Use the receiver's final address, one that
takes the message without a sign-in." An answer that is too large reads:
"The receiver's answer was larger than Dialwarden accepts."

### Webhook signing

A generic webhook channel can sign its deliveries with HMAC-SHA256, so your
receiver can check that a request came from this Dialwarden instance and was
not changed or replayed. Discord and e-mail channels are not signed.

Signing is optional. The owner or an admin sets it in Settings,
Notifications, in the channel's **Signing secret** field (16 to 256
characters). A channel without a secret sends its deliveries unsigned, and
its card shows the host followed by "unsigned"; with a secret the card shows
"signed". The field's hint reads: "With a secret every delivery carries
x-dialwarden-signature: t=<seconds>,v1=<HMAC-SHA256 of t.body>."

#### What a delivery carries

Every webhook delivery is a JSON `POST` with these headers:

| Header | Value |
| --- | --- |
| `content-type` | `application/json` |
| `user-agent` | `Dialwarden/<version>` |
| `x-dialwarden-event` | The activity type of the event (for example `change.applied`), or `test` for **Send test** |
| `x-dialwarden-delivery` | A random UUID for the delivery. It stays the same on every retry of that delivery, so use it to drop duplicates |
| `x-dialwarden-signature` | Only when the channel has a secret: `t=<unix seconds>,v1=<signature>` |

The body has a `version` field, currently `1`, and a `kind` field, `event`
or `test`. A failed delivery is tried at most 3 times in all, and each try
is signed again with its own time `t`.

#### The signature

```text
x-dialwarden-signature: t=<unix seconds>,v1=<64 lowercase hex characters>
```

`v1` is the HMAC-SHA256, in lowercase hex, of the text `<t>.<raw body>`: the
value of `t` as sent, a dot, then the request body exactly as received. The
key is the signing secret as UTF-8 text. `t` is the time of the try in whole
seconds since the Unix epoch.

To verify a delivery, your receiver should:

1. Read the raw body before any JSON parsing. A body that is parsed and
   serialized again may not match byte for byte.
2. Refuse a missing or malformed header. The reference check accepts only
   `t=<1 to 12 digits>,v1=<64 lowercase hex characters>`.
3. Refuse the request when `t` is more than 300 seconds (5 minutes) from the
   receiver's clock, in either direction. Dialwarden's own reference check
   uses this window. The receiver enforces it, so it can choose another, but
   a window much wider than 5 minutes makes a captured request easier to
   replay.
4. Recompute the HMAC over `<t>.<raw body>` with the shared secret and
   compare it with `v1` in constant time.

Node.js:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

const TOLERANCE_S = 300;

// rawBody: the request body as received (a Buffer), before JSON parsing.
// header: the value of the x-dialwarden-signature header.
export function verifyDialwarden(secret, rawBody, header) {
  const match = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(header ?? "");
  if (match === null) return false;
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(match[1])) > TOLERANCE_S) return false;
  const expected = createHmac("sha256", secret)
    .update(`${match[1]}.`)
    .update(rawBody)
    .digest();
  const given = Buffer.from(match[2], "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// verifyDialwarden("<your signing secret>", rawBody, req.headers["x-dialwarden-signature"])
```

Python:

```python
import hashlib
import hmac
import re
import time

TOLERANCE_S = 300

def verify_dialwarden(secret: str, raw_body: bytes, header: str | None) -> bool:
    match = re.fullmatch(r"t=(\d{1,12}),v1=([0-9a-f]{64})", header or "")
    if match is None:
        return False
    if abs(time.time() - int(match.group(1))) > TOLERANCE_S:
        return False
    signed = match.group(1).encode() + b"." + raw_body
    expected = hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, match.group(2))

# verify_dialwarden("<your signing secret>", raw_body, headers.get("x-dialwarden-signature"))
```

A valid signature proves who sent the request and that it is recent. To also
refuse a request replayed within the window, remember the
`x-dialwarden-delivery` values you have handled. A receiver that expects
signed deliveries should refuse unsigned ones, too.

#### Where the secret is kept

The signing secret is stored with the channel's other secrets (the webhook
address) as one value encrypted with AES-256-GCM under `APP_SECRET_KEY`
(see [Secrets at rest](#secrets-at-rest)). It is never shown again after
saving. No API answer carries it, only whether one is set. When you edit the
channel, the field is empty with the placeholder "Stored; leave empty to keep
it".

#### Changing or removing the secret

- **Change it**: type a new secret and save. Leaving the field empty keeps
  the stored one.
- **Remove it**: tick "Remove the stored signing secret" and save. Deliveries
  are then sent unsigned, and the card shows "unsigned".

There is no overlap period. Each delivery reads the channel again when its
turn comes, so a new or removed secret applies at once, also to events
still waiting in the channel's queue. A delivery that is already being
retried keeps the secret it started with. To rotate without losing
deliveries, let the receiver accept both the old and the new secret for a
few minutes, then change the secret in Dialwarden, then remove the old one
from the receiver.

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

## How people are named

History, Activity, the fleet, schedules, the Hooks page, notifications and
the change reports (print, Markdown and Discord) name a person by the
display name set in Profile, never by the e-mail address. A rename shows at
once. A user without a name, or whose name is an e-mail address, shows as
**User** and the start of the user id. A user who is gone shows as their
stored label, or as **Former user** when that label is an address; an
erased person shows as their erased label. Outside the Users page and the
Audit log, which the owner and admins use, an e-mail address appears only to
the person it belongs to: in their account menu and on their Profile page,
and in the header instead of a name when they have none.

The Audit log is the exception: it is the security record, so it keeps the
account's e-mail address.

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
- The base image is `node:24-slim` (Debian bookworm, Node.js 24.24.0),
  pinned by digest; CI checks `node --version` in the built image on amd64
  and arm64.
- The image build upgrades the base image's zlib, libpam, glibc,
  util-linux, zstd (`libzstd1`) and shadow (`login`, `passwd`) packages to
  their bookworm-security fixes and fails below these
  floors: `zlib1g` >= `1:1.2.13.dfsg-1+deb12u1` (CVE-2026-85091), `libpam0g`
  >= `1.5.2-6+deb12u3` (CVE-2025-6020), `libc6` and `libc-bin`
  >= `2.36-9+deb12u15` (CVE-2026-136270), and `util-linux`, `libblkid1`,
  `libmount1`, `libuuid1` and `libsmartcols1` >= `2.38.1-5+deb12u4`
  (CVE-2026-53613, CVE-2026-53615), `libzstd1` >= `1.5.4+dfsg2-5+deb12u1`
  (CVE-2026-124851, DLA-4946-1), and `login` and `passwd`
  >= `1:4.13.1+dfsg1-0+deb12u1` (CVE-2026-150246).
- Every image is built in CI for amd64 and arm64, scanned, and signed with
  cosign; see [ci-cd.md](ci-cd.md).

## Known limitations

- Snapshots and backups are not encrypted yet (above).
- The SFTP check-then-use gap is narrowed, not closed (above).
- Backups are local only ([backup.md](backup.md)).
- `SECURITY.md` lists the current known limitations.
