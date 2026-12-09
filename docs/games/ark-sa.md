# ARK: Survival Ascended

Pack `ark-sa`, version 1.0.0.

| | |
| --- | --- |
| Steam app id (dedicated server) | 2430930 |
| Host systems | Linux, Windows |
| Marker files | `ShooterGame/Binaries/Win64/ArkAscendedServer.exe` |
| Settings | 135 |

## Files

| File | Path | Apply | Settings |
| --- | --- | --- | --- |
| Game user settings | `ShooterGame/Saved/Config/WindowsServer/GameUserSettings.ini` | Stopped-only | 71 |
| Game rules | `ShooterGame/Saved/Config/WindowsServer/Game.ini` | Stopped-only | 45 |
| Launch line | `dialwarden-args.txt` | Anytime | 19 |

## Status and hooks

- Status: RCON (port from `RCONPort`, password from `ServerAdminPassword`).
- Save: `SaveWorld`. Stop: `DoExit`. The allowed RCON commands are
  `SaveWorld`, `ServerChat`, `Broadcast` and `DoExit`.
  The Hooks page says: "The pack's own protocol can save and stop the game;
  a hook adds the rest."
- Start and restart: an SSH command or Docker proxy hook.

## Panel-managed settings

Read-only in the typed editor ([panels.md](../panels.md)):

`SessionName`, `ServerPassword`, `RCONPort`, `ServerAdminPassword`,
`serverPVE` in `GameUserSettings.ini`; `cli.SessionName`, `Port`,
`MaxPlayers`, `cli.ServerAdminPassword`, `clusterid`, `mods` in the launch
line.

## Secret settings

`ServerPassword`, `SpectatorPassword`, `ServerAdminPassword`,
`cli.ServerAdminPassword`.

## Presets

`Stock defaults`, `Boosted 2x`, `Boosted 5x breeding`, `Hardcore PvE`.

Per-server settings, which a preset never holds ([panels.md](../panels.md)):
`cli.Port` (Game port (question-mark form)), `cli.RCONPort` (Remote console port (launch line)), `MULTIHOME` (Bind address (MULTIHOME)).

## Notes

- Both ini files are stopped-only: write them while the server is stopped.
- The files sit under `WindowsServer` on Linux hosts too.

## See also

- [Supported games](README.md) for the terms used here.
- [connectors.md](../connectors.md) for status probes and hooks.
- [panels.md](../panels.md) if a game panel runs this server.
