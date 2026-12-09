# 7 Days to Die

Pack `7dtd`, version 1.0.0, written for game version V3 and later.

| | |
| --- | --- |
| Steam app id (dedicated server) | 294420 |
| Host systems | Linux, Windows |
| Marker files | `7DaysToDieServer.x86_64` and `steamapps/appmanifest_294420.acf` (Linux), `7DaysToDieServer.exe` and `steamapps/appmanifest_294420.acf` (Windows) |
| Settings | 101 |

## Files

| File | Path | Apply | Settings |
| --- | --- | --- | --- |
| Server config | `serverconfig.xml` | Anytime | 100 |
| Admin file | `UserData/Saves/serveradmin.xml` | Stopped-only | Raw only |
| Launch line | `dialwarden-args.txt` | Anytime | 1 (`configfile`) |

## Status and hooks

- Status: the telnet console (port from `TelnetPort`, password from
  `TelnetPassword`), and the Steam A2S query on `ServerPort`, which also
  reports players.
- Save: `saveworld` over telnet. Stop: `shutdown` over telnet. These are the
  only commands Dialwarden sends.
  The Hooks page says: "The pack's own protocol can save and stop the game;
  a hook adds the rest."
- Start and restart: an SSH command or Docker proxy hook.

## Panel-managed settings

Read-only in the typed editor ([panels.md](../panels.md)):

`ServerName`, `ServerPassword`, `ServerPort`, `ServerVisibility`,
`ServerMaxPlayerCount`, `TelnetPort`, `TelnetPassword`, `GameWorld`,
`WorldGenSeed`, `GameName`, and `configfile` in the launch line.

## Secret settings

`ServerPassword`, `TelnetPassword`.

## Presets

`Stock V3`, `Friends co-op`, `Public PVP`.

Per-server settings, which a preset never holds ([panels.md](../panels.md)):
`UserDataFolder` (User data folder), `WebDashboardPort` (Web dashboard port), `WebDashboardUrl` (Web dashboard address).

## Notes

- Since V3 the game takes most of the world rules from `SandboxCode`. Copy
  the code from the game's new-game Sandbox screen and paste it. Codes are
  tied to a game version. Several older lines are kept for reference and say
  in their description that they have little or no effect.
- `configfile` names the serverconfig file the game reads at start. Keep a
  copy outside the install folder, so a game update cannot replace it.

## See also

- [Supported games](README.md) for the terms used here.
- [connectors.md](../connectors.md) for status probes and hooks.
- [panels.md](../panels.md) if a game panel runs this server.
