# Connectors

A connector is how Dialwarden reaches a game server's files. There are two,
and both are in the Free plan:

- **Local folder**: a folder inside the Dialwarden container, usually a bind
  mount of the game folder on the same host.
- **SFTP**: a folder on another host, over SSH. This also covers Windows
  hosts with OpenSSH and the built-in SFTP of game panels
  ([panels.md](panels.md)).

Dialwarden only reads and writes setting files. It never installs, updates or
runs a game server. Only the owner can add a server.

Separate from the connector, a server can have a **status probe** and a
**control hook** so Dialwarden can tell whether the game runs and stop or
restart it around a save. See [Status and hooks](#status-and-hooks) below.

## Local folder

1. Mount the game folder into the container, for example
   `/srv/games/valheim:/games/valheim` ([install.md](install.md#docker-compose-with-local-bind-mounts)).
2. In Dialwarden, open **Fleet** and choose **Add server**. Choose **Local
   folder** and enter the path inside the container, for example
   `/games/valheim`.

Rules:

- The path must be absolute. It may not be `/`, and it may not be inside,
  contain or equal the data folder (`/data`), which holds the app key and
  the database ("The server root overlaps a folder Dialwarden keeps to
  itself. Choose a folder outside the Dialwarden data folder."). The Server folder field says so ("outside the data folder
  of Dialwarden"). Its example, `/srv/palworld`, is only a placeholder, not
  a folder that exists: enter the path you mounted.
- Every path is checked against the server folder, as text and again after
  resolving symbolic links. A link that leads out of the folder is refused.
- A file is opened without following a final symbolic link, and the opened
  file is checked to be the one inside the folder. A write checks the real
  path of its target again after the rename.
- The container user must be able to keep each file's owner, group and mode.
  If it cannot, the save is refused and the file is left as it was
  ([install.md](install.md#who-owns-the-game-files)).

## SFTP

### Key login (normal SSH servers)

Each Dialwarden instance has one Ed25519 key pair, made the first time it is
needed. The private key is stored encrypted with the app secret key and never
leaves the instance. The add-server page shows the public key.

1. Create an account on the game host that can read and write the game's
   config folder, and nothing more. A chrooted SFTP-only account is best (see
   [Limits](#sftp-limits-and-the-check-then-use-gap)).
2. Add the instance public key to that account's `~/.ssh/authorized_keys`.
3. In Add server, choose SFTP and fill in Host, Port (usually 22), User name
   and Server folder. Server folder is the path of the game folder on the
   remote host; leave it empty to use the login folder.

Host must be a DNS name or an IP address only: no scheme, port, user or path.
This is a text check only: the SFTP host is not resolved and pinned the way
probe and Docker proxy hosts are ([below](#which-hosts-a-probe-or-hook-may-reach)).
The pinned host key protects the connection instead.

Server folder must be an absolute path as the SFTP server shows it (it
starts with `/`), or empty. A folder that is, or resolves to, `/` (the whole
host) is refused, except with panel SFTP, whose login folder is the server's
own root. The web app gives no hint for Windows paths: on a Windows host
with OpenSSH, write the SFTP form of the path, with forward slashes and a
leading `/` (for example `/C:/Games/valheim`), not `C:\Games\valheim`.

### Password login (panel SFTP)

Some game panels give SFTP with a password and no keys. Turn on the switch
**Panel SFTP with a password** and enter the panel password. It is stored
encrypted and never shown again. Only that one method is tried. Read
[panels.md](panels.md) before you use Dialwarden next to a panel.

### Confirm the host key

The first connection to an SFTP host stops before any password or key is
sent, and shows the host key fingerprint. Compare it with the fingerprint on
the host, for example:

```sh
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
```

Confirm it only when they match. Dialwarden then connects again and pins the
key only if the host still presents the same one.

If the host key changes later, every read and write is refused with
`HostKeyChanged` until the owner confirms the new key. Treat a change you did
not expect as an attack until you know why it happened.

### SFTP limits and the check-then-use gap

- A connection has 10 seconds for the handshake and 30 seconds for each
  request. A request that times out drops the connection; the next call opens
  a new one. Reads are retried once after a drop, writes never.
- A file larger than 16 MiB is not read or written. This also holds for a file
  that grows while it is read, or whose size the server reports too small.
- A folder with more than 10,000 entries (not counting `.` and `..`), or more
  than 4 MiB of listing data, is not listed. Each entry counts its file name,
  plus the long listing line the server sends with it, plus 64 bytes.
- A write goes to a temp file next to the target (created exclusively, mode
  0600), keeps the owner, group and mode of the old file, is synced when the
  server supports it, and is renamed over the target in one step when the
  server offers `posix-rename`. Without it, the old file is moved aside first
  and put back if the second rename fails.

SFTP gives Dialwarden no open file to check, the way the Local connector has.
So every path is checked against the server folder before it is used, and
checked again afterwards:

- A read is dropped unless the path still leads to the same place inside the
  server folder and names a file with the same size, time, owner and mode as
  the one read.
- A write whose file ends up outside the server folder after the rename is
  reported as refused (`PathEscape`). It is not undone, because removing it by
  path would follow the same link.

This narrows the gap between the check and the use. It does not close it. A
process on the game host that can write the config folder can still swap a
folder for a link just before a save and back before the check after it. It
could then put the config file anywhere the SFTP account can write, or let a
read of a file outside the folder through when that file has the same size,
time, owner and mode. The real protection is the account: give it access to
the game folder only, ideally chrooted.

## Detect the game and import the files

After the connection works, Dialwarden detects the game from marker files in
the server folder (for example the server executable or the Steam app
manifest). When more than one game matches, you choose one of them. When none
matches, the server cannot be added: check that the folder holds the server
files of a supported game. Dialwarden then reads every file the game pack
knows and stores each one as the first version in the history
(cause "import"), so later changes and outside edits have something to
compare with. See [games/](games/) for each game's files.

## Delete a server

Only the owner can delete a server. Open the server's **Settings** page and
scroll to **Danger zone** at the end, choose **Delete server**, and confirm
in the dialog that names the server. Dialwarden forgets the server: its
change history, stored versions, hooks and grants go with it. The game
server and its files on the game host stay as they are. The Fleet opens
again with the toast "Server deleted".

On the Free plan, deleting a server that was one of the 3 editable servers
the owner chose gives its place to the most recently edited server not
chosen yet ([licence-and-plans.md](licence-and-plans.md#what-happens-on-free)).

## Errors

| Code | Meaning |
| --- | --- |
| `PathEscape` | A path leads outside the server folder. |
| `HostKeyChanged` | The SFTP host presents another key than the pinned one. |
| `HashMismatch` | The file changed since Dialwarden read it. Open the server again and redo the change. |
| `NotFound` | The file or folder does not exist. |
| `Connection` | Any other I/O failure: refused, timed out, permission denied, disk full. |

Every error carries a sentence that the web app shows as it is, and that
says what to check. A path inside the server folder is named "The path
`<path>`", the folder itself "The server root". For example:

| Code | Message |
| --- | --- |
| `Connection` | Could not reach the SSH server. Check the host name and the port, and that no firewall blocks the connection from Dialwarden. |
| `Connection` | The SSH server refused the login. Check the user name, and that the Dialwarden public key (or the panel password) is set up for that user. |
| `Connection` | A panel SFTP connection needs a password. Enter the SFTP password the panel shows for this server. |
| `Connection` | The host key is not confirmed yet. Check its fingerprint and confirm it. |
| `HostKeyChanged` | The server presented a host key other than the confirmed one. Check with the host's admin before you confirm the new key. |
| `NotFound` | The server root does not exist. Check the folder path, and that the folder is mounted into the Dialwarden container. (Local folder) |
| `NotFound` | The server root does not exist. Check the folder path; panel SFTP starts in the game's folder, so its root is often empty. (SFTP) |
| `NotFound` | The server root is not a folder. Check the path: it must name the game's folder, not a file. |
| `PathEscape` | The server root cannot be / (the whole host). Choose the game's own folder. |
| `PathEscape` | The path `<path>` leads out of the server root. |
| `HashMismatch` | The path `<path>` changed since it was read. Reload it and try again. |

Error messages never contain file contents or credentials.

## Status and hooks

Hooks are in the Free plan. Only the owner or an admin can set them up.
Editors with write access can run them. Every run is recorded in Activity
(`hook.run`).

### Status probes

Each game pack declares how its status is read, for example RCON, telnet, the
Steam A2S query or a REST endpoint ([games/](games/)). A probe uses the host of
the server connection, and the port and password from the game's own
settings. An owner or admin can set another host, port or password per probe
on the server's Hooks page.

A server with a Local connector has no host, so its probes run only when a
host is set there.

### Control hooks

- **Save and stop**: through the game's own protocol, when the pack supports
  it. Only commands from the pack's fixed list are ever sent. A pack's own
  protocol never starts or restarts a game. 7 Days to Die, ARK, Palworld,
  Project Zomboid and Rust can save and stop this way; Enshrouded and
  Valheim offer no protocol action, so a hook is the only way to stop or
  start them ([games/](games/)). The Hooks page shows what the pack offers.
- **SSH command**: one fixed command line per server, run over the server's
  SSH connection with the same user, login and pinned host key as SFTP.
  Nothing is added to it at run time. It is the hook's restart action, and
  also its start (for example `sudo systemctl restart <game service>`). It
  has no stop action: a stop comes from the game's protocol or the Docker
  proxy hook. Only the exit status is looked at. It connects to the SFTP
  host as it is, without the resolve-and-pin rules of the next section; it
  runs only after the host key is confirmed, and refuses a changed key.
- **Docker through a socket proxy**: the base URL of your own
  docker-socket-proxy (http or https, no path or credentials) and a container
  label. Dialwarden can only list containers by that label and start, stop or
  restart the one container that carries it. It never mounts the Docker
  socket.

### Files that need a stopped server

Some files may only be written while the game is stopped (the pack marks them
"stopped-only"). When Dialwarden sees the server running, a change to such a
file waits as **pending**. It is written:

- after a stop hook, but only if the status probe then sees the server
  stopped within `HOOK_WAIT_MS` (10 seconds by default). Otherwise the
  change stays pending;
- or when a user who may write to the server opens its status while the
  probe reports it stopped.

After the pending changes are written, the start hook runs once, and only
if one of them was applied with a hook mode other than none (for example
restart or stop-start). A change applied without hooks keeps the server
down. A stop-start apply that stopped the server itself always starts it
again.

When Dialwarden cannot tell whether the server runs (no probe, or the probe
answers "unknown"), it writes the file at once. Stop the server yourself
first.

### Which hosts a probe or hook may reach

Probe hosts and the Docker proxy address must be a DNS name or an IP
address. A name whose last label is all digits, or is `0x` followed only by
hex digits, is refused, because the system resolver could read it as a
numeric IPv4 address: for example `2852039166`, `0x7f.1`, `127.1` or
`game.0x1f`. A last label such as `0xzz` is not numeric and is allowed.

Each of these clients resolves the name once, checks every address it gets,
and then connects only to those checked addresses. So a second DNS answer
cannot move the connection somewhere else. Link-local addresses (where cloud
metadata services answer), unspecified, multicast and broadcast addresses
are refused. Private and loopback addresses are allowed, because game
servers live there.

These rules do not cover SFTP or the SSH command hook. Both connect to the
SFTP host by name, with the system resolver, and rely on the pinned host
key: a connection to a host that shows another key is refused before any
password or key is sent.

## See also

- [panels.md](panels.md): using Dialwarden next to Pterodactyl or Pelican.
- [games/](games/): the files and protocols of each game.
- [security.md](security.md): the security model.
