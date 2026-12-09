# Valheim

Pack `valheim`, version 1.0.0.

| | |
| --- | --- |
| Steam app id (dedicated server) | 896660 |
| Host systems | Linux, Windows |
| Marker files | `valheim_server.x86_64` (Linux), `valheim_server.exe` (Windows) |
| Settings | 24 |

## Files

| File | Path | Apply | Settings |
| --- | --- | --- | --- |
| Launch line | `dialwarden-args.txt`, or another launch source (below) | Anytime | 24 |

## Status and hooks

- Status: the Steam A2S query on the game port plus 1, which also reports
  players.
- The pack has no save or stop command, and its own protocol runs no
  action at all. The Hooks page says: "This pack offers no protocol action
  of its own, so a hook is the only way to stop or start the server from
  here." Every action comes from a hook.
- With the Docker proxy hook, Dialwarden can stop, start and restart the
  container.
- The SSH command hook has a restart action only, which also serves as
  start. It cannot stop the game: a stop needs the Docker proxy hook.

## Panel-managed settings

Read-only in the typed editor ([panels.md](../panels.md)):

`-name`, `-password`, `-port`, `-public`, `-world`.

## Secret settings

`-password`.

## Presets

`Normal`, `Casual`, `Easy`, `Hard`, `Hardcore`, `Immersive`, `Hammer`, `Friends, relaxed`.

Per-server settings, which a preset never holds ([panels.md](../panels.md)):
`instanceid` (Instance number), `savedir` (Save folder), `logFile` (Log file).

## Notes

Valheim has no settings file. Everything is a launch flag, including the
world presets and modifiers. Choose where the line lives on the server's
Launch page:

- **Args file** (default): `dialwarden-args.txt`, read by your start command.
- **LinuxGSM**: `lgsm/config-lgsm/vhserver/vhserver.cfg`. Flags with their own
  LinuxGSM variable (for example `servername`, `port`, `worldname`) are edited
  there; the others inside `startparameters`, and modifiers inside
  `worldmodifiers`.
- **Env file**: `valheim.env` (Linux), with `SERVER_NAME`, `SERVER_PASS`,
  `SERVER_PORT`, `WORLD_NAME`, `SERVER_PUBLIC`, `CROSSPLAY`, and the rest in
  `SERVER_ARGS`.
- **Hosting panel**: `start_server.sh` (Linux) or `start_server.bat`
  (Windows). Read only: Dialwarden shows the line to copy into the panel.

Launch values with shell characters are refused, because LinuxGSM and the
start snippets pass the line to a shell: `;`, `&`, `|`, a backquote, `(`,
`)`, `<`, `>`, `\` and a line break, and any `$` other than a plain `$NAME`
or `${NAME}` reference (as in LinuxGSM's own `-port=${port}`). `$(...)`,
`$1` and braced forms with operators such as `${NAME:-x}` stay refused. The
check covers every launch and shellvar source (the args file and the
LinuxGSM config alike), not only `dialwarden-args.txt`.

The admin, banned and permitted player lists (`adminlist.txt`,
`bannedlist.txt`, `permittedlist.txt`) are not part of this pack.

## See also

- [Supported games](README.md) for the terms used here.
- [connectors.md](../connectors.md) for status probes and hooks.
- [panels.md](../panels.md) if a game panel runs this server.
