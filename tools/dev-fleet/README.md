# Development fleet registration

`register-fleet.mjs` registers the 8 game servers of `fleet.json` on
Development (`https://dev-dialwarden.theriark.dev`) the way a customer adds
servers: through the public API, signed in as the owner. It pins each SSH host
key against a fingerprint you supply, creates the server on the SFTP connector,
and sets the SSH command hook. It is idempotent: a second run changes nothing.

It is a one-shot operator tool. It is never part of the image (`tools/` stays
out of the runtime, see `Dockerfile` and `.dockerignore`).

## Where it runs

Platform & Release run it **from a Dialwarden checkout of the deployed commit
on the Platform & Release workstation**. It needs:

- Node 24 (the repository's `engines`), nothing else: no `pnpm install`, no
  build, no dependencies;
- https access to `dev-dialwarden.theriark.dev`.

The game hosts are reached by Dialwarden, not by the script, so the
workstation needs no SSH access to them.

## What it never does

- It talks to `https://dev-dialwarden.theriark.dev` only. No flag or
  environment variable changes the host, and it follows no redirect.
- It **never calls `GET /api/v1/servers/:slug/status`**. For a caller who
  may write, that read applies pending change sets of a stopped server and
  runs its start hook. The script only calls the routes it needs, and its
  tests fail if any run, in any mode, reaches the status route.
- It runs no hook, sends no channel test, makes no change set and starts no
  job: after the registration nothing happens on the fleet.
- It never trusts a host key on first use. A host whose key differs from the
  host-key file stops the run with exit 5, and nothing is pinned.
- It never overwrites a change someone made in the UI: a differing hook stops
  the run with exit 4 unless you pass `--update-hooks`, and a server whose
  connector or game differs is changed in the UI only.
- It never prints a secret: not the owner password, the one-time code, the
  session cookie or its CSRF value, not even in an error.
- It registers no server groups: Dialwarden has none.

## Inputs

### `fleet.json` (committed, no secrets)

The servers, in registration order: name, slug, game pack, operating system,
the SFTP connector (host, port, user `steam`, game folder) and the hook. The
defaults apply to every server; a server's own values replace them.

The script refuses the file (exit 2, before any request) when a name or slug
repeats, when a name or slug holds one of the words Development must never
show (demo, simulated, seed, test, sample, development, dev, mock, synthetic),
when it holds a password anywhere, or when a value is not one the API
accepts. Development looks exactly like production.

Optional per server: `probes`, keyed by probe kind (`a2s`, `sourceRcon`,
`telnet7dtd`, `rustWebRcon`, `palworldRest`), each `{ "host"?, "port"? }` or
`null` to remove the override. Without `probes` the script leaves probe
settings alone, and the host and port come from the game files, which is the
Development default. An override port replaces the pack's port offset: a
Valheim A2S override names 2457, not 2456. A probe password is a secret and
is never in this file.

### The host-key file (`--host-keys PATH`, never in the repository)

Platform & Release generate the 8 Ed25519 host keys before the deploy and
mount them into the game hosts. The host-key file holds their fingerprints,
as `ssh-keygen -lf KEY.pub` prints them:

```json
{
  "schema": 1,
  "hosts": {
    "lisbon-valheim:22": "SHA256:<43 base64 characters>",
    "porto-valheim:22": "SHA256:..."
  }
}
```

Every `host:port` of `fleet.json` needs an entry, or the run stops with exit 2
before any request. Fingerprints are public; the file is kept next to the
deploy notes, outside the repository, so a stale copy is never mistaken for
the current one.

### The owner sign-in

Either the variables `DIALWARDEN_DEV_OWNER_EMAIL` and
`DIALWARDEN_DEV_OWNER_PASSWORD`, or `--owner-email ADDRESS` with
`--owner-password-stdin` and the password on the first line of standard input.
The password is never an argument, so it stays out of the process list.

`--totp-stdin` reads a six-digit one-time code from the next line of standard
input (the first line when the password comes from the variables). It works
whether or not the owner has two-step sign-in on: when the owner has it off,
the code is not used. Without the flag, an owner with two-step sign-in on
stops the run with exit 3. Pipe the code in right before the run: it is valid
for about a minute.

The script signs in with a session, not an API token: no API token may set a
hook. It signs out at the end of every run.

## Modes and flags

| Flag | Effect |
|---|---|
| `--check` | Offline: checks `fleet.json` and the host-key file and prints what a run would talk to. Sends nothing. |
| `--dry-run` | Signs in and reads: the server list, the connection tests and, for pinned hosts, game detection. Prints `would pin`, `would create`, `would set hooks` or `conflict: ...` per server. Writes nothing; exits with the code the real run would give for conflicts and host-key failures. |
| `--print-instance-key` | Signs in and prints the instance public key and its fingerprint, for the game hosts' `authorized_keys`. |
| `--only NAME` | Restricts the run to the named servers (repeatable). The checks before the run still cover the whole fleet. |
| `--replace-host-key HOST:PORT` | Lets the run replace a pinned host key of exactly that endpoint, and only when the host presents the key the host-key file names (after a host was rebuilt). Repeatable. |
| `--update-hooks` | Lets the run overwrite a hook or probe setting that differs from `fleet.json`. |
| `--fleet PATH` | Another fleet file (default: `fleet.json` next to the script). Its base URL must still be the Development one. |

There is deliberately no `--force`, `--insecure`, base-URL override or
trust-on-first-use flag.

## Run order

1. Development runs on the customer licence, and the demo servers are gone
   (`DEMO_SEED` off). The script checks both and stops with exit 3 otherwise.
2. `node tools/dev-fleet/register-fleet.mjs --print-instance-key`. Put the
   printed public key into the game hosts' `authorized_keys` (user `steam`).
3. Deploy the fleet with the pre-generated host keys, and write the host-key
   file from their fingerprints.
4. `node tools/dev-fleet/register-fleet.mjs --check --host-keys PATH`, then
   the same with `--dry-run` instead of `--check`. Read the plan.
5. `node tools/dev-fleet/register-fleet.mjs --host-keys PATH`. Expect exit 0
   and one line per server: `pinned, created, hooks set`.
6. Run it again: every line says `unchanged`, exit 0.
7. Hand over to the Test Engineer. Running and stopped states are read in the
   UI, never by the script.

A run stops at the first server that fails and keeps what it did before; run
it again after fixing the cause and it resumes.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Done: every server matches `fleet.json`. |
| 1 | Runtime failure: unreachable host, login refused by the host, unexpected answer, wrong owner password. Also when Dialwarden cannot save, stop, start or restart a server: its files are unreadable, or the game's RCON/REST control is off or has no password in its files. Safe to run again after fixing. |
| 2 | Usage or input error: bad flags, invalid `fleet.json`, missing host-key entry, a forbidden word, the wrong base URL, a probe the pack lacks. |
| 3 | Precondition: not the owner, not on the customer licence (Free, no licence or an internal licence: "Development must run on the customer licence: install it in Settings → Licence first"), too few servers allowed, demo servers present, two-step sign-in without `--totp-stdin`, sign-in rate-limited (do not retry at once: 5 failures lock the account for 15 minutes). |
| 4 | Conflict with the existing state: a name or slug clash, a different game or connector, a differing hook without `--update-hooks`, the game not detected. Nothing was written for that server, with one harmless exception: when the game is not detected, the expected host key may already have been pinned for that host (it is the fingerprint of the host-key file). |
| 5 | Host-key security failure: the host presents another key than the host-key file, a changed pinned key without `--replace-host-key`, or a pin the server refused. Nothing was pinned for that host. |

## What a run leaves behind

Every state-changing request is in the audit log under the owner's name, like
a person using the wizard: the sign-in and sign-out and each connection test,
plus the pins, the creates and the hook settings on the first run. Each new
server has one history entry, the import of its files, by the owner.

## Tests

`src/lib.test.mjs` runs the script against a Paid app in the test process,
with in-process SSH servers as the game hosts: `pnpm exec vitest run
tools/dev-fleet`. They run in CI with the rest of the workspace.
