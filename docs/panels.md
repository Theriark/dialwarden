# Using Dialwarden next to a game panel

Dialwarden is not a game panel. It edits setting files and can run a few
fixed hooks. It does not install, update or supervise game servers. It has no
connection to a panel's API: it reaches the files through SFTP or a local
folder, like any other server ([connectors.md](connectors.md)).

You can use it next to a panel. Read the warning below first.

## Warning: Pterodactyl and Pelican rewrite files on start

Pterodactyl (through its Wings daemon) and Pelican can rewrite parts of a
game's config files every time they start the server. The panel's egg for the
game decides which keys, usually from the panel's startup variables: the
server name, ports, passwords, player slots, the world and similar values.

What this means for you:

- A change you save in Dialwarden to such a key works until the next start
  from the panel. Then the panel writes its own value back. The game runs
  with the panel's value, not yours.
- Dialwarden notices the panel's write as an outside edit the next time it
  reads the server, and records it in the history. With the Paid plan,
  background drift checks can notify you
  ([licence-and-plans.md](licence-and-plans.md)).
- The start command belongs to the panel. Dialwarden cannot change the launch
  line there.

What to do:

- Change keys that the panel controls in the panel, not in Dialwarden.
- Settings that panels often control are marked **Panel-managed** and
  shown read-only in the typed editor, on every server. The list is per game
  in [games/](games/). The server enforces it: a typed change (the editor,
  the API or an API token) that would change one is refused with
  `422 panel_managed`, which names the keys, and a schedule may not hold one.
  A preset leaves them out: saving one "From server" stores only the other
  settings, and applying a preset (also in bulk) skips any it holds. The
  answer names the settings it left out (`skipped`).
  An owner or admin can still change them in the raw editor, but on a panel
  server the panel will write its value back.
- Settings that belong to one server, such as the Valheim instance number,
  a bind address or a save or log folder, are marked `perServer` in the
  pack. A preset leaves them out the same way, so a bulk apply never gives
  every server the same value; unlike panel-managed settings they stay
  editable, and `skipped` does not name them. The **From server** list says
  so: "Settings the hosting panel manages (such as the name, ports and
  slots) and settings of this one server (such as an instance number or a
  save folder) are not saved." A preset that would hold only per-server
  settings is refused with `422 per_server`, which names the keys: "These
  settings belong to one server, such as its instance number or save
  folder, so a preset leaves them out." Each game's page lists them.
- A key that is not marked can still be one your panel's egg rewrites. Check
  the egg's configuration in the panel, and look at the history after the
  next start.
- For the launch line, use the panel's startup settings. For Valheim you can
  choose the **Hosting panel** launch source: Dialwarden then shows the line
  to copy into the panel, with the keys panels tend to rewrite, and never
  writes the file itself.

## Connect to a panel server

Use the panel's built-in SFTP:

1. Find the SFTP address, port and user name on the server's page in the
   panel. The password is usually your panel password.
2. In Dialwarden, Fleet, **Add server**: choose SFTP, enter the address, port
   and user name, turn on the switch **Panel SFTP with a password** and enter
   the password.
3. Leave Server folder empty: the panel's SFTP account starts in the server's
   own folder.
4. Confirm the host key fingerprint
   ([connectors.md](connectors.md#confirm-the-host-key)). Get the expected
   fingerprint from the panel's administrator.

Panel SFTP accounts are usually limited to the one server's folder. That is
the kind of account Dialwarden's SFTP check-then-use advice asks for
([connectors.md](connectors.md#sftp-limits-and-the-check-then-use-gap)).

The panel password is stored encrypted. Anyone who has it can sign in to the
panel. If the panel offers a separate SFTP-only password or a sub-user, use
that.

## Stop and start

- Panel SFTP accounts usually cannot run commands, so the SSH command hook
  does not work on them.
- Do not point the Docker socket proxy hook at a container that the panel
  manages. Start and stop the server from the panel instead.
- A save or stop through the game's own protocol (for example RCON) still
  works when the panel lets the game's port through. The panel decides what
  happens after a stop.
- A change to a stopped-only file waits as pending while Dialwarden sees the
  server running. Stop the server in the panel, then open the server in
  Dialwarden as a user who may write to it. When its status shows stopped,
  the pending changes are written. Then start the server from the panel.

## See also

- [connectors.md](connectors.md): the connectors and hooks.
- [games/](games/): the files, protocols and panel-managed keys per game.
