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
- Save: `reloadoptions`. Stop: `quit`. These are the only commands Dialwarden
  sends.
- Start and restart: an SSH command or Docker proxy hook.

## Panel-managed settings

Read-only in the typed editor ([panels.md](../panels.md)):

`PublicName`, `DefaultPort`, `UDPPort`, `MaxPlayers`, `Password`,
`RCONPort`, `RCONPassword`, `Mods`, `WorkshopItems`, `Map`.

## Secret settings

`Password`, `RCONPassword`, `DiscordToken`.

## Presets

Apocalypse (42 defaults), Builder, Survivor, hard.

## Notes

- The paths use the default server name `servertest`.
- Some Build 41 settings are kept when found, but never added. Their
  descriptions say so.

## See also

- [Supported games](README.md) for the terms used here.
- [connectors.md](../connectors.md) for status probes and hooks.
- [panels.md](../panels.md) if a game panel runs this server.
