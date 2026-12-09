# Rust

Pack `rust`, version 1.0.0.

| | |
| --- | --- |
| Steam app id (dedicated server) | 258550 |
| Host systems | Linux, Windows |
| Marker files | `RustDedicated` (Linux), `RustDedicated.exe` (Windows) |
| Settings | 59 |

## Files

| File | Path | Apply | Settings |
| --- | --- | --- | --- |
| Server config | `server/rustserver/cfg/server.cfg` | Anytime | 40 |
| Users | `server/rustserver/cfg/users.cfg` | Anytime | Raw only |
| Launch line | `dialwarden-args.txt` | Anytime | 19 |

## Status and hooks

- Status: WebRCON (port from `rcon.port`, password from `rcon.password`),
  and the Steam A2S query on `server.queryport`, which also reports players.
- Save: `server.save`. Stop: `quit`. These are the only commands Dialwarden
  sends.
  The Hooks page says: "The pack's own protocol can save and stop the game;
  a hook adds the rest."
- Start and restart: an SSH command or Docker proxy hook.

## Panel-managed settings

Read-only in the typed editor ([panels.md](../panels.md)):

`server.description` in `server.cfg`; `server.hostname`, `server.port`,
`server.queryport`, `app.port`, `server.maxplayers`, `server.level`,
`server.seed`, `server.worldsize`, `rcon.port`, `rcon.password` in the
launch line.

## Secret settings

`rcon.password`.

## Presets

`Vanilla defaults`, `Casual, low decay`, `Hardcore`.

Per-server settings, which a preset never holds ([panels.md](../panels.md)):
`server.ip` (Listen address), `app.listenip` (Companion app address), `rcon.ip` (Remote console address), `server.salt` (Map salt), `logfile` (Log file).

## Notes

- The paths use the default identity folder `rustserver`.

## See also

- [Supported games](README.md) for the terms used here.
- [connectors.md](../connectors.md) for status probes and hooks.
- [panels.md](../panels.md) if a game panel runs this server.
