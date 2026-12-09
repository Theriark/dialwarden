# Enshrouded

Pack `enshrouded`, version 1.1.0.

| | |
| --- | --- |
| Steam app id (dedicated server) | 2278520 |
| Host systems | Windows, Linux |
| Marker files | `enshrouded_server.exe` |
| Settings | 61 |

## Files

| File | Path | Apply | Settings |
| --- | --- | --- | --- |
| Server config | `enshrouded_server.json` | Stopped-only | 61 |

## Status and hooks

- Status: the Steam A2S query on the `queryPort` that
  `enshrouded_server.json` sets (15637 in a new file), not on a port next to
  it. It also reports players. A changed query port in the file is followed.
  If the file sets no `queryPort`, there is no status probe until an owner or
  admin sets the port on the server's Hooks page, which can also set another
  host.
- A query port that answers means running, one the host refuses means
  stopped, and silence means unknown.
- The pack has no save or stop command, and its own protocol runs no
  action at all. The Hooks page says: "This pack offers no protocol action
  of its own, so a hook is the only way to stop or start the server from
  here."
- With the Docker proxy hook, Dialwarden can stop, start and restart the
  container.
- The SSH command hook has a restart action only, which also serves as
  start. It cannot stop the game.
- `enshrouded_server.json` is stopped-only. While the query port answers, a
  change waits as pending until Dialwarden sees the server stopped
  ([connectors.md](../connectors.md#files-that-need-a-stopped-server)).
  When the status is unknown, Dialwarden writes the file at once, so stop
  the server yourself before you save.

## Panel-managed settings

Read-only in the typed editor ([panels.md](../panels.md)):

`name`, `ip`, `queryPort`, `slotCount`.

## Secret settings

`userGroups.slot1.password` to `userGroups.slot4.password`.

## Presets

`Default`, `Relaxed friends`, `Hard survival`.

Per-server settings, which a preset never holds ([panels.md](../panels.md)):
`saveDirectory` (Save folder), `logDirectory` (Log folder).

## Notes

- Dialwarden changes only the values you edit and keeps the rest of the
  JSON file as it was.
- There is no launch line for this game.

## See also

- [Supported games](README.md) for the terms used here.
- [connectors.md](../connectors.md) for status probes and hooks.
- [panels.md](../panels.md) if a game panel runs this server.
