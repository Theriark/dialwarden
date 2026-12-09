// A read-only SFTP handler over a folder of the test machine, for the
// in-process SSH server (ssh-server.ts). The folder stands for the game
// host's file system: the SFTP path /home/steam/valheim is base/home/steam/
// valheim, and "." (where the SSH user starts) is /. It answers REALPATH,
// STAT, LSTAT, FSTAT, OPENDIR, READDIR, OPEN, READ and CLOSE, which is what
// a connection test, game detection and the import of a new server read.
// Every write is refused. Outside src/, so never built into the image.
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import type { Stats } from "node:fs";
import { join, posix } from "node:path";
import ssh2, { type Attributes, type SFTPWrapper } from "ssh2";

/* eslint-disable security/detect-non-literal-fs-filename -- test folders under the system temporary folder */

const { OPEN_MODE, STATUS_CODE } = ssh2.utils.sftp;

function attrsOf(stats: Stats): Attributes {
  return {
    mode: stats.mode,
    uid: stats.uid,
    gid: stats.gid,
    size: stats.size,
    atime: Math.floor(stats.atimeMs / 1000),
    mtime: Math.floor(stats.mtimeMs / 1000),
  };
}

/** Serves base read-only; hand the result to startSshServer({ sftp }). */
export function sftpFolder(base: string): (sftp: SFTPWrapper) => void {
  /** The SFTP path, normalised; "." and relative paths start at /. */
  const virtual = (given: string): string =>
    posix.normalize(posix.join("/", given === "." ? "" : given));
  const local = (path: string): string => join(base, virtual(path));
  return (sftp) => {
    const handles = new Map<
      string,
      { data: Buffer; stats: Stats } | { names: string[]; folder: string }
    >();
    let next = 0;
    const handleFor = (
      value:
        { data: Buffer; stats: Stats } | { names: string[]; folder: string },
    ): Buffer => {
      const handle = Buffer.from(`h${String(next)}`);
      next += 1;
      handles.set(handle.toString(), value);
      return handle;
    };
    const statOr = (reqId: number, read: () => Stats): void => {
      try {
        sftp.attrs(reqId, attrsOf(read()));
      } catch {
        sftp.status(reqId, STATUS_CODE.NO_SUCH_FILE);
      }
    };

    sftp.on("REALPATH", (reqId, given) => {
      const path = virtual(given);
      try {
        lstatSync(local(path));
        sftp.name(reqId, [
          { filename: path, longname: path, attrs: {} as Attributes },
        ]);
      } catch {
        sftp.status(reqId, STATUS_CODE.NO_SUCH_FILE);
      }
    });
    sftp.on("STAT", (reqId, path) =>
      statOr(reqId, () => statSync(local(path))),
    );
    sftp.on("LSTAT", (reqId, path) =>
      statOr(reqId, () => lstatSync(local(path))),
    );
    sftp.on("FSTAT", (reqId, handle) => {
      const open = handles.get(handle.toString());
      if (open === undefined || !("data" in open)) {
        sftp.status(reqId, STATUS_CODE.FAILURE);
        return;
      }
      sftp.attrs(reqId, attrsOf(open.stats));
    });
    sftp.on("OPEN", (reqId, path, flags) => {
      if ((flags & ~OPEN_MODE.READ) !== 0) {
        sftp.status(reqId, STATUS_CODE.PERMISSION_DENIED);
        return;
      }
      try {
        const file = local(path);
        const stats = statSync(file);
        if (!stats.isFile()) throw new Error("not a file");
        sftp.handle(reqId, handleFor({ data: readFileSync(file), stats }));
      } catch {
        sftp.status(reqId, STATUS_CODE.NO_SUCH_FILE);
      }
    });
    sftp.on("READ", (reqId, handle, offset, length) => {
      const open = handles.get(handle.toString());
      if (open === undefined || !("data" in open)) {
        sftp.status(reqId, STATUS_CODE.FAILURE);
        return;
      }
      if (offset >= open.data.length) {
        sftp.status(reqId, STATUS_CODE.EOF);
        return;
      }
      sftp.data(reqId, open.data.subarray(offset, offset + length));
    });
    sftp.on("OPENDIR", (reqId, path) => {
      try {
        const folder = local(path);
        const names = readdirSync(folder);
        sftp.handle(reqId, handleFor({ names, folder }));
      } catch {
        sftp.status(reqId, STATUS_CODE.NO_SUCH_FILE);
      }
    });
    sftp.on("READDIR", (reqId, handle) => {
      const open = handles.get(handle.toString());
      if (open === undefined || !("names" in open)) {
        sftp.status(reqId, STATUS_CODE.FAILURE);
        return;
      }
      if (open.names.length === 0) {
        sftp.status(reqId, STATUS_CODE.EOF);
        return;
      }
      const entries = open.names.splice(0).map((filename) => ({
        filename,
        longname: filename,
        attrs: attrsOf(lstatSync(join(open.folder, filename))),
      }));
      sftp.name(reqId, entries);
    });
    sftp.on("CLOSE", (reqId, handle) => {
      handles.delete(handle.toString());
      sftp.status(reqId, STATUS_CODE.OK);
    });
    for (const event of [
      "WRITE",
      "SETSTAT",
      "FSETSTAT",
      "REMOVE",
      "RMDIR",
      "MKDIR",
      "RENAME",
      "SYMLINK",
      "READLINK",
    ] as const) {
      sftp.on(event, (reqId: number) => {
        sftp.status(reqId, STATUS_CODE.PERMISSION_DENIED);
      });
    }
  };
}
