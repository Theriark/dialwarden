# Supported games

Dialwarden 27.0.0 supports 7 games. Each one is a game pack in
[`packs/`](../../packs/): the files, settings, types, limits, defaults, rules,
secret fields and apply policy of that game. Every game is in the Free plan.

| Game | Pack | Files Dialwarden edits | Settings |
| --- | --- | --- | --- |
| [7 Days to Die](7dtd.md) | `7dtd` | `serverconfig.xml`, `serveradmin.xml` (raw only), launch line | 101 |
| [ARK: Survival Ascended](ark-sa.md) | `ark-sa` | `GameUserSettings.ini`, `Game.ini`, launch line | 135 |
| [Enshrouded](enshrouded.md) | `enshrouded` | `enshrouded_server.json` | 61 |
| [Palworld](palworld.md) | `palworld` | `PalWorldSettings.ini`, launch line | 130 |
| [Project Zomboid](pzomboid.md) | `pzomboid` | server ini, `SandboxVars.lua`, launch line | 147 |
| [Rust](rust.md) | `rust` | `server.cfg`, `users.cfg` (raw only), launch line | 59 |
| [Valheim](valheim.md) | `valheim` | launch line | 24 |

## Terms used on these pages

- **Detection**: Dialwarden first looks for the game's Steam app manifest,
  `steamapps/appmanifest_<app id>.acf`, in the server folder. Without one, all
  of the game's marker files for one operating system must exist. The marker
  files are listed on each game's page.

- **Paths** are relative to the server folder you give the connector
  ([connectors.md](../connectors.md)).
- **Anytime**: Dialwarden writes the file while the game runs.
  **Stopped-only**: while Dialwarden sees the game running, the change waits
  as pending until the game is stopped
  ([connectors.md](../connectors.md#files-that-need-a-stopped-server)).
- **Launch line**: the game's command-line arguments. By default Dialwarden
  keeps them in `dialwarden-args.txt` in the server folder, and your start
  command reads that file. The Launch page of a server shows one-line
  snippets for bash, PowerShell, Docker Compose and systemd.
- **Panel-managed**: settings that game panels often set themselves. They are
  read-only in the typed editor ([panels.md](../panels.md)).
- **Per-server**: settings that belong to one server, such as an instance
  number, a bind address or a save or log folder (`perServer` in the pack).
  They stay editable, but a preset never holds them
  ([panels.md](../panels.md)).
- **Secret**: masked in the editor and in diffs, and never logged. The
  snapshots of the file still hold the value in plain text
  ([backup.md](../backup.md#what-is-in-a-backup)). The Raw editor, which only
  owners and admins open, shows the file as stored.
- **Raw only**: Dialwarden shows and keeps the file, but has no typed settings
  for it. Only an owner or admin can change it, in the raw editor.

Dialwarden keeps every line it does not change: hand edits, comments and keys
it does not know stay as they are.

Dialwarden is not affiliated with or endorsed by Valve or any game publisher.
Game names are used only to say which games it works with.
