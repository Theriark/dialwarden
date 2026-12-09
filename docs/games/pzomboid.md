# Project Zomboid

Pack `pzomboid`, version 1.0.0, written for Build 42.

| | |
| --- | --- |
| Steam app id (dedicated server) | 380870 |
| Host systems | Linux, Windows |
| Marker files | `steamapps/appmanifest_380870.acf` and `start-server.sh` (Linux), `steamapps/appmanifest_380870.acf` and `StartServer64.bat` (Windows) |
| Settings | 147 |

## Files

| File | Path | Apply | Settings |
| --- | --- | --- | --- |
| Server settings | `Zomboid/Server/servertest.ini` | Anytime | 71 |
| Sandbox settings | `Zomboid/Server/servertest_SandboxVars.lua` | Stopped-only | 76 |
| Launch line | `dialwarden-args.txt` | Stopped-only | 0 |

## Status and hooks

- Status: RCON (port from `RCONPort`, password from `RCONPassword`).
- Live reload: `reloadoptions`, which makes the running server read
  `servertest.ini` again. It is the pack's save action, but it does not save
  the world. When you apply with restart, the server is running and every
  changed setting is marked Live, Dialwarden sends it instead of
  restarting. Stop: `quit`. These are the only commands Dialwarden sends.
  The Hooks page says: "The pack's own protocol can save and stop the game;
  a hook adds the rest."
- Start and restart: an SSH command or Docker proxy hook.

## Panel-managed settings

Read-only in the typed editor ([panels.md](../panels.md)):

`PublicName`, `DefaultPort`, `UDPPort`, `MaxPlayers`, `Password`,
`RCONPort`, `RCONPassword`, `Mods`, `WorkshopItems`, `Map`.

## Secret settings

`Password`, `RCONPassword`, `DiscordToken`.

## Presets

`Apocalypse (42 defaults)`, `Builder`, `Survivor, hard`.

Per-server settings, which a preset never holds ([panels.md](../panels.md)):
`ResetID` (Reset id).

## Notes

- The paths use the default server name `servertest`.
- Some settings exist only in Build 41. They carry a **Gone in** badge in
  the typed editor, which is a label only: they can still be edited, and
  editing one adds the key to the file if it is not there.

## See also

- [Supported games](README.md) for the terms used here.
- [connectors.md](../connectors.md) for status probes and hooks.
- [panels.md](../panels.md) if a game panel runs this server.
