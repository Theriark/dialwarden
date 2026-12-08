# Licence and plans

Dialwarden has two plans in the same image: **Free** and **Paid**. Paid is
turned on by a licence key. The key is checked inside the image, offline. No
account and no outbound connection are needed.

The source code is source-available under the Fair Core License, Version 1.0,
MIT Future License (FCL-1.0-MIT). It is not open source software. See
[LICENSE](../LICENSE) and [LICENSING.md](../LICENSING.md).

## Free and Paid

| | Free | Paid |
| --- | --- | --- |
| Servers | 3 | the number in the licence (50 when the licence names none) |
| Users | 1 (the owner) | unlimited |
| Visible versions in a server's history | the last 5 (older ones are kept) | all |
| Saved presets | 3 | unlimited |
| Connectors (local folders and SFTP) | yes | yes |
| Every game pack | yes | yes |
| Typed and raw editors, lint, diffs | yes | yes |
| Apply hooks and server status | yes | yes |
| Outside-edit detection when a server is opened | yes | yes |
| Two-factor sign-in, your own sessions | yes | yes |
| App backup, export and import | yes | yes |
| Privacy controls (retention, export, erasure) | yes | yes |
| Audit log: viewing and chain check | yes | yes |
| Invite users; roles and per-server grants | no | yes |
| Single sign-on (OIDC) | no | yes |
| API tokens | no | yes |
| Audit log CSV export | no | yes |
| Apply presets to many servers at once | no | yes |
| Scheduled changes | no | yes |
| Background drift checks | no | yes |
| Notification channels (in-app, webhook, Discord, e-mail) | no | yes |
| Fleet settings matrix | no | yes |
| Change reports | no | yes |

The About page shows the same list, read from the feature registry in
`packages/entitlement/src/registry.ts`. A Paid action on Free answers HTTP
`402` with the feature's name, and the web app explains it.

The server number is a cap on how many servers can exist:

- On Free, adding a 4th server answers `402` (the servers limit).
- On Paid, every server is editable, and adding one past the licence's
  number answers `409 server_limit_reached`.
- An instance that falls back to Free keeps all its servers, but only 3 stay
  editable ([What happens on Free](#what-happens-on-free)).

## Add a licence

There are two ways. Both follow the same rules.

### In the web app

Settings, Licence (owner only): paste the key and save. The key is stored in
the database, encrypted with the app secret key. Removing it there takes
effect at once.

A key that is not a licence key, or whose signature is not valid, is refused
with `422 invalid_licence` and is not stored. A key with a valid signature is
stored whatever its state, so a revoked or ended licence can be pasted too
(it then decides, see below).

### In the environment

Set `DIALWARDEN_LICENCE` on the container ([install.md](install.md)). This
suits Compose and other managed setups.

- The value is read once at start and kept in memory only. It is never
  written to the database and never logged. Logs show only the licence state
  and the first 8 characters of a hash of its id.
- It cannot be removed in the web app. The Licence page shows **Managed by
  the environment**.
- The owner can turn on **Use the Free plan on this instance** to ignore it
  and run Free. Turning the switch off returns to Paid at once.
- An invalid key never stops the start. The app runs Free and the Licence
  page shows why.

### Which licence counts

1. A licence pasted in the web app decides, whatever its state, even when it
   is revoked or ended. Only keys with a valid signature are ever stored
   there, so a malformed or badly signed key never takes this place.
2. Without one, the environment licence decides, unless the owner switched
   to the Free plan.
3. Otherwise the instance runs Free.

The API and the web app never show the full key: only the customer name,
kind, dates, source, state, a key id and the last 6 characters. The key id is
the first 8 characters of a hash of the licence id (`lidHash8`, the same
value the logs show). The Licence page shows these, plus the image's build
date. Every change writes the activity event `licence.changed`.

## When a licence ends

A licence key has an **updates until** date. It does not stop working on that
date. What it covers depends on the version of the image, not on the clock:

- Every image belongs to a feature line, for example 27.0, and carries a
  feature baseline: the commit time of that line's release tag (`v27.0.0`).
  Until that tag exists (before the line's first release), the baseline is
  the build's own commit time. `/healthz` shows it as `featureBaseline`.
- A licence gives Paid on an image when its updates-until date is on or after
  that baseline.
- So a licence that covers 27.0.0 keeps Paid on 27.0.0 and on every later
  27.0.x release, forever.
- A new feature line, for example 27.1, needs an updates-until date on or
  after the 27.1.0 release. With an older licence, a 27.1 image runs Free and
  the Licence page says "Updates ended for this version". You can keep
  running the last image your licence covers, with Paid.
- 30 days before the updates-until date, the Licence page shows a warning.
  The clock is used only for that warning and for display. Its text today
  says that "releases after that date need a renewed key". Read that as new
  feature lines only: patch releases of a line your licence covers keep Paid
  (below). The page text is being corrected.

### The security-fix rule, in plain words

Security and bug fixes for a feature line come out as patch releases of that
line (27.0.1, 27.0.2 and so on). If your licence covered the first release of
the line, it covers every patch release of it too, at no charge and with no
end date. You never have to choose between a security fix and your Paid
features.

### What happens on Free

When an instance falls back to Free (the licence is removed, ended for this
version, revoked or invalid, or the owner switched to Free), nothing is
deleted and no game server is touched. Paid features stop; their data stays
and comes back when Paid returns:

- 3 servers stay editable: the owner picks them in Settings, Plan, or else
  the 3 most recently edited are used. The other servers are read-only.
  Their pending changes wait until they are editable again.
- Every user but the owner acts as a viewer. Their stored roles and grants
  are kept.
- Single sign-on turns off. Users who signed in that way have no local
  password: the owner can make a password reset link for them.
- API tokens stop working (HTTP `402`) but stay stored. They can still be
  listed and revoked.
- Schedules are paused. Notification channels stop sending.
- History shows the last 5 versions; older ones are kept.
- You cannot save more than 3 presets.

## Licences of the components

The image ships third-party packages under their own licences. Their notices
are in `THIRD_PARTY_NOTICES`, made at build time and included in the image as
`/app/THIRD_PARTY_NOTICES`. The licences allowed in this repository are listed
in [licences.md](licences.md).

`THIRD_PARTY_NOTICES` also carries the notice for the bundled common-password
list, which is derived from SecLists (MIT License, Copyright (c) 2018 Daniel
Miessler). See [licences.md](licences.md#common-password-list-appsserverdatacommon-passwordstxt)
and [security.md](security.md#passwords).
