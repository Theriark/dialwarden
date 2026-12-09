# Palworld

Pack `palworld`, version 1.1.0.

| | |
| --- | --- |
| Steam app id (dedicated server) | 2394010 |
| Host systems | Linux, Windows |
| Marker files | `PalServer.sh` (Linux), `PalServer.exe` (Windows) |
| Settings | 130 |

## Files

| File | Path | Apply | Settings |
| --- | --- | --- | --- |
| World settings | `Pal/Saved/Config/LinuxServer/PalWorldSettings.ini` (Linux), `Pal/Saved/Config/WindowsServer/PalWorldSettings.ini` (Windows) | Stopped-only | 118 |
| Launch line | `dialwarden-args.txt` | Stopped-only | 12 |

## Status and hooks

- Status: the game's HTTP admin API, when `RESTAPIEnabled` is on (port from
  `RESTAPIPort`, user `admin`, password from `AdminPassword`). It reads
  `/v1/api/info`.
- Save and stop through this API.
  The Hooks page says: "The pack's own protocol can save and stop the game;
  a hook adds the rest."
- Start and restart: an SSH command or Docker proxy hook.

## Panel-managed settings

Read-only in the typed editor ([panels.md](../panels.md)):

`ServerName`, `ServerDescription`, `ServerPlayerMaxNum`, `PublicPort`,
`PublicIP`, `AdminPassword`, `ServerPassword`, `RESTAPIPort`, `RCONPort` in
`PalWorldSettings.ini`; `-port`, `-players`, `-publicip`, `-publicport`,
`-queryport`, `-servername` in the launch line.

## Secret settings

`AdminPassword`, `ServerPassword`.

## Presets

`Casual`, `Default`, `Hardcore`.

No setting is marked per-server: the settings that identify one server are
panel-managed, so a preset leaves them out already.

## Notes

- All settings live in one `OptionSettings=(...)` line. Dialwarden changes
  only the values you edit inside it.
- If a `WorldOption.sav` file sits in the world save folder
  (`Pal/Saved/SaveGames/0/<world id>/WorldOption.sav`), the game reads it
  instead of most `PalWorldSettings.ini` values. Dialwarden warns when it
  finds one. Your edits to those values may have no effect until it is
  removed.

## See also

- [Supported games](README.md) for the terms used here.
- [connectors.md](../connectors.md) for status probes and hooks.
- [panels.md](../panels.md) if a game panel runs this server.
