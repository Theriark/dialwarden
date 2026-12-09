# Enshrouded

Pack `enshrouded`, version 1.0.0.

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

- The pack has no status probe and no save or stop command. The Hooks page
  says: "This pack offers no protocol action of its own, so a hook is the
  only way to stop or start the server from here."
- With the Docker proxy hook, the status comes from the container's state,
  and Dialwarden can stop, start and restart it.
- With an SSH command hook, or no hook, Dialwarden cannot tell whether the
  game runs, so it writes the file at once. Stop the server yourself before
  you save.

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
