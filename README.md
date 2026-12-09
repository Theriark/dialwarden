# Dialwarden

Self-hosted settings editor for dedicated game servers installed with SteamCMD.
Dialwarden reads a server's config files and launch parameters, shows them as
typed, described settings, and writes back only the values you change, so hand
edits, comments and unknown keys are kept. Every save is snapshotted; rollback is
one click.

One Docker image with two plans:

- **Free**: up to 3 servers, local folder and SFTP connectors, all supported games,
  typed and raw editor, diff, lint, history of the last 5 versions, 3 presets, the
  apply step (stop, start, restart hooks), two-factor sign-in, app backup.
- **Paid**: unlocked by an offline licence key in the same image. More servers,
  users and roles, audit log CSV export, OIDC sign-in, API tokens, full history,
  unlimited and bulk presets, scheduled changes with automatic revert, drift
  alerts, notification channels, comparison matrix and change reports.

The full list is in [docs/licence-and-plans.md](docs/licence-and-plans.md).

The key is checked inside the image, offline, with no account and no phone-home.
When a licence ends nothing is deleted and game servers are never touched.

## Status

In development. The first release will be `27.0.0`.

## Documentation

- [Install and upgrade](docs/install.md): `docker run`, Docker Compose,
  first run, health checks, upgrades
- [Connectors](docs/connectors.md): local folders, SFTP, status probes and hooks
- [Game panels](docs/panels.md): using Dialwarden next to Pterodactyl or Pelican
- [Supported games](docs/games/README.md): the 7 games and their files
- [Licence and plans](docs/licence-and-plans.md): Free and Paid, licence keys
- [Backup and restore](docs/backup.md)
- [Security model](docs/security.md)

## First run

A fresh instance has no account. The first person to open it creates the owner
on the setup page, which asks for the one-time setup token: it is printed to the
container log at every start until the owner exists (with a link to the setup
page) and stored in `setup-token` in the data folder. Opening that link fills
in the Setup token field and removes the token from the address bar; without
the link, paste the token into the field. The token is deleted once the owner
exists. Importing an app backup on the setup page needs the same token.
Step by step: [docs/install.md](docs/install.md#first-run-create-the-owner).

For unattended test and automation setups, `DEV_SEED_OWNER_EMAIL` and
`DEV_SEED_OWNER_PASSWORD` create the owner at first start instead. Remove them
after the first start.

## Privacy

Dialwarden has no telemetry. With its default settings it makes no outbound
connection: no usage statistics, no update check, no licence check, no crash
reports. The licence key is checked offline inside the image. A test boots the
app with default settings and fails on any network or DNS attempt. The web app
loads everything from your own instance.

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

Single sign-on and the notification channels reach only public addresses,
unless the owner (SSO) or an admin (a channel) allows a private network for
that connection. Link-local and cloud metadata addresses are never reached.
The About page lists the configured notification hosts. A generic webhook
channel can sign every delivery with HMAC-SHA256; see
[Webhook signing](docs/security.md#webhook-signing) for the headers and how
a receiver checks them. Details:
[docs/security.md](docs/security.md#outbound-connections) and
[docs/connectors.md](docs/connectors.md#which-hosts-a-probe-or-hook-may-reach).

## Licence

Source available under the [Fair Core License, Version 1.0, MIT Future License](LICENSE)
(FCL-1.0-MIT). Each version becomes MIT two years after its release. The licence
forbids moving, changing, disabling or circumventing the licence key functionality;
[LICENSING.md](LICENSING.md) says which code that is. Third-party licences:
[docs/licences.md](docs/licences.md). The image ships their notices in
`/app/THIRD_PARTY_NOTICES`, including the SecLists (MIT) notice of the bundled
common-password list. Plans and licence keys:
[docs/licence-and-plans.md](docs/licence-and-plans.md).

## Development

- CI/CD and the release process: [docs/ci-cd.md](docs/ci-cd.md)
- Contributing (DCO sign-off): [CONTRIBUTING.md](CONTRIBUTING.md)
- Security reports: [SECURITY.md](SECURITY.md)

Dialwarden is not affiliated with or endorsed by Valve or any game publisher. Game
names are used only to say which games it works with; they belong to their owners.
