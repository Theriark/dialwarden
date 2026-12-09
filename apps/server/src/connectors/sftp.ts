// The SFTP connector (contract C4, dev-work-plan P4-A step 2), built on ssh2
// and ssh2-sftp-client.
//
// Authentication: the instance Ed25519 key (keys.ts) for a normal SSH
// server, or a password for panel SFTP (game panels that offer no keys).
// Only the one configured method is tried.
//
// Host key: the key the server presents is compared with the pinned
// fingerprint before any credential is sent. Unpinned, the connection stops
// there and test() returns the fingerprint for the owner to confirm. A key
// that differs from the pinned one refuses the connection with
// HostKeyChanged, so nothing is read or written until the owner confirms the
// new key.
//
// Confinement: the root is resolved with the server's realpath, every path is
// checked as text (paths.ts) and its realpath must stay under the root.
// A server whose realpath does not resolve symbolic links is not trusted
// with them: a link where a file is expected is refused.
//
// SFTP has no descriptor to check, so a folder swapped for a symbolic link
// between the check and the use is caught afterwards (P10-A L1, L2): a read
// is dropped unless the path still resolves to itself and names a file with
// the size, time, owner and mode of the open handle; a write whose target
// resolves elsewhere after the rename is reported as escaped and nothing is
// removed. This narrows the gap; a chrooted SFTP account closes it.
//
// Writes: a temp file next to the target (created exclusively, 0600), the
// bytes, the owner and group, the mode, fsync when the server offers
// fsync@openssh.com, then posix-rename@openssh.com over the target. Without
// posix-rename (plain SFTP rename refuses an existing target), the target is
// renamed aside, the temp file takes its name and the old file is removed;
// if the second rename fails, the old file is put back.
//
// Time and size bounds: the handshake has readyTimeout, every request has an
// operation timeout after which the connection is dropped, files are at most
// LIMITS.maxFileBytes, and a folder list is refused once it passes
// LIMITS.maxListEntries entries or MAX_LIST_BYTES of names (P10-A L3). A
// drop is a request that timed out, or one that failed without an SFTP
// status answer (ssh2 fails the requests in flight with "No response from
// server" when the channel closes, sometimes before the client reports the
// loss). A dropped connection is opened again on the next call;
// reads (stat, read, list, realpath) are retried once after a drop, writes
// never.
import { randomBytes } from "node:crypto";
import { posix } from "node:path";
import type {
  ConnectConfig,
  FileEntryWithStats,
  SFTPWrapper,
  Stats,
} from "ssh2";
import SftpClient from "ssh2-sftp-client";
import { hostKeyId } from "./host-key.js";
import { sha256Hex } from "./local.js";
import { asideName, insideRoot, relativeParts, tempName } from "./paths.js";
import {
  ConnectorError,
  LIMITS,
  SERVER_ROOT,
  SSH_LOGIN_REFUSED,
  SSH_UNREACHABLE,
  pathSubject,
  type Connector,
  type ConnectorTestResult,
  type FileStat,
  type HostKeyInfo,
  type ListEntry,
  type ReadResult,
  type WriteOptions,
} from "./types.js";

export type SftpAuth =
  | { readonly method: "key"; readonly privateKey: string }
  | { readonly method: "password"; readonly password: string };

export interface SftpOptions {
  readonly host: string;
  readonly port: number;
  readonly username: string;
  /** The server root: an absolute path, or "" for the login folder. */
  readonly root: string;
  readonly auth: SftpAuth;
  /** The pinned host key fingerprint, or null before the owner confirmed one. */
  readonly pinnedFingerprint: string | null;
  /** Handshake bound (default 10 s). */
  readonly readyTimeoutMs?: number;
  /** Bound of every request (default 30 s). */
  readonly operationTimeoutMs?: number;
  /** false never uses posix-rename (tests of the plain-rename fallback). */
  readonly posixRename?: boolean;
  /**
   * True for panel SFTP, which is chrooted, so / is the game folder there.
   * Otherwise a root that resolves to / is refused (P10-A L4): every file of
   * the host would be inside it.
   */
  readonly rootMayBeSlash?: boolean;
}

/** SFTP status codes (draft-ietf-secsh-filexfer-02). */
const NO_SUCH_FILE = 2;
const PERMISSION_DENIED = 3;
const EOF = 1;
const CHUNK = 32 * 1024;
/** The most bytes of names a folder list reads (P10-A L3). */
const MAX_LIST_BYTES = 4 * 1024 * 1024;
/** What one listed entry costs besides its names (attributes, the object). */
const ENTRY_COST = 64;
const S_IFMT = 0o170000;
const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;
const S_IFLNK = 0o120000;

function typeOfMode(mode: number): FileStat["type"] {
  const kind = mode & S_IFMT;
  if (kind === S_IFREG) return "file";
  if (kind === S_IFDIR) return "directory";
  return "other";
}

function statusOf(error: unknown): number | undefined {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === "number" ? code : undefined;
}

/** Maps an SFTP or SSH error to a C4 error; messages name the path only. */
function sftpError(error: unknown, rel: string): ConnectorError {
  if (error instanceof ConnectorError) return error;
  const status = statusOf(error);
  const where = pathSubject(rel);
  if (status === NO_SUCH_FILE) {
    return new ConnectorError(
      "NotFound",
      rel === SERVER_ROOT
        ? "The server root does not exist. Check the folder path; panel SFTP starts in the game's folder, so its root is often empty."
        : `${where} does not exist.`,
    );
  }
  if (status === PERMISSION_DENIED) {
    return new ConnectorError(
      "Connection",
      `${where}: permission denied. Check that the SSH user may read and write it.`,
      error,
    );
  }
  return new ConnectorError(
    "Connection",
    `${where}: the SFTP request failed. Try again, and check the SSH server's log if it keeps failing.`,
    error,
  );
}

/**
 * A folder entry that names one child. A real server never lists . and ..
 * as children or a name with a /; a server that does is not followed.
 */
function plainName(name: string): boolean {
  return name !== "" && name !== "." && name !== ".." && !name.includes("/");
}

/**
 * READDIR on an open folder handle without ssh2's filter of . and ..
 * (ssh2's full option, which @types/ssh2 does not declare).
 */
function readdirFull(
  sftp: SFTPWrapper,
  handle: Buffer,
  callback: (error: Error | undefined, list: FileEntryWithStats[]) => void,
): void {
  const readdir = sftp.readdir.bind(sftp) as unknown as (
    where: Buffer,
    options: { readonly full: boolean },
    done: typeof callback,
  ) => void;
  readdir(handle, { full: true }, callback);
}

/** The errors #request made for a drop; dropped() checks this, not text. */
const DROPS = new WeakSet<ConnectorError>();

function dropError(
  rel: string,
  reason: string,
  cause?: unknown,
): ConnectorError {
  const error = new ConnectorError(
    "Connection",
    `${pathSubject(rel)}: ${reason}. Try again in a moment.`,
    cause,
  );
  DROPS.add(error);
  return error;
}

/** True when the error means the connection itself is gone. */
function dropped(error: unknown): boolean {
  return error instanceof ConnectorError && DROPS.has(error);
}

export class SftpConnector implements Connector {
  readonly kind = "sftp" as const;
  readonly #options: SftpOptions;
  #client: SftpClient | null = null;
  #sftp: SFTPWrapper | null = null;
  #connecting: Promise<SFTPWrapper> | null = null;
  #root: string | null = null;
  #hostKey: HostKeyInfo | null = null;

  constructor(options: SftpOptions) {
    this.#options = options;
  }

  get #operationMs(): number {
    return this.#options.operationTimeoutMs ?? 30_000;
  }

  /** The host key seen at the last handshake (null before one). */
  get hostKey(): HostKeyInfo | null {
    return this.#hostKey;
  }

  async #session(): Promise<SFTPWrapper> {
    if (this.#sftp !== null) return this.#sftp;
    this.#connecting ??= this.#connect().finally(() => {
      this.#connecting = null;
    });
    return this.#connecting;
  }

  #drop(): void {
    const client = this.#client;
    this.#client = null;
    this.#sftp = null;
    if (client !== null) void client.end().catch(() => undefined);
  }

  async #connect(): Promise<SFTPWrapper> {
    const options = this.#options;
    // A late event of an older connection must not drop the current one.
    const lost = () => {
      if (this.#client === client) this.#drop();
    };
    const client: SftpClient = new SftpClient("dialwarden", {
      error: lost,
      end: lost,
      close: lost,
    });
    this.#hostKey = null;
    const config: ConnectConfig = {
      host: options.host,
      port: options.port,
      username: options.username,
      readyTimeout: options.readyTimeoutMs ?? 10_000,
      keepaliveInterval: 15_000,
      keepaliveCountMax: 3,
      tryKeyboard: false,
      // Runs before any credential is sent; false ends the handshake.
      hostVerifier: (key: Buffer): boolean => {
        const id = hostKeyId(key);
        const pinned = options.pinnedFingerprint;
        const status =
          pinned === null
            ? "unpinned"
            : pinned === id.fingerprint
              ? "pinned"
              : "changed";
        this.#hostKey = { ...id, status };
        return status === "pinned";
      },
      ...(options.auth.method === "key"
        ? { privateKey: options.auth.privateKey, authHandler: ["publickey"] }
        : { password: options.auth.password, authHandler: ["password"] }),
    };
    try {
      const sftp = await client.connect(config);
      this.#client = client;
      this.#sftp = sftp;
      return sftp;
    } catch (error) {
      void client.end().catch(() => undefined);
      // Set by hostVerifier during the handshake above.
      const seen = this.#hostKey as HostKeyInfo | null;
      if (seen?.status === "changed") {
        throw new ConnectorError(
          "HostKeyChanged",
          "The server presented a host key other than the confirmed one. Check with the host's admin before you confirm the new key.",
        );
      }
      if (seen?.status === "unpinned") {
        throw new ConnectorError(
          "Connection",
          "The host key is not confirmed yet. Check its fingerprint and confirm it.",
        );
      }
      const reason = seen === null ? SSH_UNREACHABLE : SSH_LOGIN_REFUSED;
      throw new ConnectorError("Connection", reason, error);
    }
  }

  /** One SFTP request with the operation timeout; a timeout drops the link. */
  #request<T>(
    rel: string,
    start: (
      sftp: SFTPWrapper,
      done: (error: unknown, value?: T) => void,
    ) => void,
  ): (sftp: SFTPWrapper) => Promise<T> {
    return (sftp) =>
      new Promise<T>((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          this.#drop();
          reject(dropError(rel, "the request timed out"));
        }, this.#operationMs);
        const done = (error: unknown, value?: T) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (error !== undefined && error !== null) {
            // A status answer means the server is still there. Anything else
            // is a drop, whichever of ssh2's close events came first.
            if (this.#sftp === sftp && statusOf(error) !== undefined) {
              reject(sftpError(error, rel));
            } else {
              if (this.#sftp === sftp) this.#drop();
              reject(dropError(rel, "the connection was lost", error));
            }
          } else {
            resolve(value as T);
          }
        };
        try {
          start(sftp, done);
        } catch (error) {
          done(error);
        }
      });
  }

  /** Runs fn on a session; a read is tried again once after a drop. */
  async #run<T>(
    fn: (sftp: SFTPWrapper) => Promise<T>,
    idempotent: boolean,
  ): Promise<T> {
    try {
      return await fn(await this.#session());
    } catch (error) {
      if (!idempotent || !dropped(error)) throw error;
      this.#drop();
      return fn(await this.#session());
    }
  }

  #realpathOf(sftp: SFTPWrapper, path: string, rel: string): Promise<string> {
    return this.#request<string>(rel, (s, done) => {
      s.realpath(path, (error, absolute) => done(error, absolute));
    })(sftp);
  }

  #lstatOf(sftp: SFTPWrapper, path: string, rel: string): Promise<Stats> {
    return this.#request<Stats>(rel, (s, done) => {
      s.lstat(path, (error, stats) => done(error, stats));
    })(sftp);
  }

  async #rootOf(sftp: SFTPWrapper): Promise<string> {
    if (this.#root !== null) return this.#root;
    const given = this.#options.root;
    if (given !== "" && !given.startsWith("/")) {
      throw new ConnectorError(
        "PathEscape",
        "The server root must be an absolute path, or empty for the folder the SSH user starts in.",
      );
    }
    const root = await this.#realpathOf(
      sftp,
      given === "" ? "." : given,
      SERVER_ROOT,
    );
    if (root === "/" && this.#options.rootMayBeSlash !== true) {
      throw new ConnectorError(
        "PathEscape",
        "The server root cannot be / (the whole host). Choose the game's own folder.",
      );
    }
    const stats = await this.#lstatOf(sftp, root, SERVER_ROOT);
    if ((stats.mode & S_IFMT) !== S_IFDIR) {
      throw new ConnectorError(
        "NotFound",
        "The server root is not a folder. Check the path: it must name the game's folder, not a file.",
      );
    }
    this.#root = root;
    return root;
  }

  /** The real path of an existing rel, inside the root. */
  async #existing(sftp: SFTPWrapper, rel: string): Promise<string> {
    const root = await this.#rootOf(sftp);
    const parts = relativeParts(rel);
    const path = parts.length === 0 ? root : posix.join(root, ...parts);
    const real = await this.#realpathOf(sftp, path, rel);
    if (!insideRoot(root, real)) {
      throw new ConnectorError(
        "PathEscape",
        `${pathSubject(rel)} leads out of the server root.`,
      );
    }
    // Some servers answer realpath without looking at the file system.
    const stats = await this.#lstatOf(sftp, real, rel);
    if ((stats.mode & S_IFMT) === S_IFLNK) {
      throw new ConnectorError(
        "PathEscape",
        `${pathSubject(rel)} is a symbolic link the server did not resolve.`,
      );
    }
    return real;
  }

  async #target(sftp: SFTPWrapper, rel: string): Promise<string> {
    const parts = relativeParts(rel);
    const name = parts.at(-1);
    if (name === undefined) {
      throw new ConnectorError("PathEscape", "The server root is not a file.");
    }
    try {
      return await this.#existing(sftp, rel);
    } catch (error) {
      if (!(error instanceof ConnectorError) || error.code !== "NotFound") {
        throw error;
      }
    }
    const folder = await this.#existing(sftp, parts.slice(0, -1).join("/"));
    return posix.join(folder, name);
  }

  async test(): Promise<ConnectorTestResult> {
    try {
      const root = await this.#run(async (sftp) => {
        const found = await this.#rootOf(sftp);
        await this.#listOf(sftp, found, SERVER_ROOT);
        return found;
      }, true);
      const result: ConnectorTestResult = { ok: true, root };
      return this.#hostKey === null
        ? result
        : { ...result, hostKey: this.#hostKey };
    } catch (error) {
      const failure = sftpError(error, SERVER_ROOT);
      const result: ConnectorTestResult = {
        ok: false,
        root: null,
        error: failure.code,
        message: failure.message,
      };
      return this.#hostKey === null
        ? result
        : { ...result, hostKey: this.#hostKey };
    }
  }

  async realpath(rel: string): Promise<string> {
    return this.#run((sftp) => this.#existing(sftp, rel), true);
  }

  async stat(rel: string): Promise<FileStat> {
    return this.#run(async (sftp) => {
      const real = await this.#existing(sftp, rel);
      const stats = await this.#lstatOf(sftp, real, rel);
      return {
        size: stats.size,
        mode: stats.mode & 0o7777,
        uid: stats.uid,
        gid: stats.gid,
        mtime: new Date(stats.mtime * 1000),
        type: typeOfMode(stats.mode),
      };
    }, true);
  }

  async read(rel: string): Promise<ReadResult> {
    return this.#run(async (sftp) => {
      const real = await this.#existing(sftp, rel);
      return this.#readFile(sftp, real, rel);
    }, true);
  }

  #fstatOf(sftp: SFTPWrapper, handle: Buffer, rel: string): Promise<Stats> {
    return this.#request<Stats>(rel, (s, done) => {
      s.fstat(handle, (error, stats) => done(error, stats));
    })(sftp);
  }

  /**
   * Reads the file at path, a real path #existing checked. A folder swapped
   * for a link between that check and the open makes the open follow it,
   * so afterwards the path must still resolve to itself, inside the root,
   * and name a file that looks like the open one (P10-A L1); otherwise the
   * bytes are dropped.
   */
  async #readFile(
    sftp: SFTPWrapper,
    path: string,
    rel: string,
  ): Promise<ReadResult> {
    const handle = await this.#request<Buffer>(rel, (s, done) => {
      s.open(path, "r", (error, h) => done(error, h));
    })(sftp);
    try {
      const stats = await this.#fstatOf(sftp, handle, rel);
      if ((stats.mode & S_IFMT) !== S_IFREG) {
        throw new ConnectorError(
          "NotFound",
          `${pathSubject(rel)} is not a file.`,
        );
      }
      if (stats.size > LIMITS.maxFileBytes) {
        throw new ConnectorError(
          "Connection",
          `${pathSubject(rel)} is too large to read.`,
        );
      }
      const chunks: Buffer[] = [];
      let total = 0;
      for (;;) {
        const buffer = Buffer.alloc(CHUNK);
        const count = await this.#request<number>(rel, (s, done) => {
          s.read(handle, buffer, 0, CHUNK, total, (error, bytesRead) => {
            // ssh2 reports the end of the file as an EOF status error.
            if (
              error !== undefined &&
              error !== null &&
              statusOf(error) === EOF
            ) {
              done(undefined, 0);
            } else {
              done(error, bytesRead);
            }
          });
        })(sftp);
        if (count === 0) break;
        chunks.push(buffer.subarray(0, count));
        total += count;
        if (total > LIMITS.maxFileBytes) {
          throw new ConnectorError(
            "Connection",
            `${pathSubject(rel)} is too large to read.`,
          );
        }
      }
      const opened = await this.#fstatOf(sftp, handle, rel);
      await this.#assertStillAt(sftp, path, opened, rel);
      const bytes = new Uint8Array(Buffer.concat(chunks, total));
      return { bytes, sha256: sha256Hex(bytes) };
    } finally {
      await this.#close(sftp, handle, rel).catch(() => undefined);
    }
  }

  /** PathEscape unless path still resolves to itself and names opened. */
  async #assertStillAt(
    sftp: SFTPWrapper,
    path: string,
    opened: Stats,
    rel: string,
  ): Promise<void> {
    const root = await this.#rootOf(sftp);
    const again = await this.#realpathOf(sftp, path, rel);
    const named =
      again === path && insideRoot(root, again)
        ? await this.#lstatOf(sftp, again, rel)
        : null;
    if (
      named === null ||
      (named.mode & S_IFMT) !== S_IFREG ||
      named.mode !== opened.mode ||
      named.size !== opened.size ||
      named.mtime !== opened.mtime ||
      named.uid !== opened.uid ||
      named.gid !== opened.gid
    ) {
      throw new ConnectorError(
        "PathEscape",
        `${pathSubject(rel)} leads out of the server root or changed while it was read.`,
      );
    }
  }

  #close(sftp: SFTPWrapper, handle: Buffer, rel: string): Promise<void> {
    return this.#request<undefined>(rel, (s, done) => {
      s.close(handle, (error) => done(error));
    })(sftp);
  }

  /**
   * The entries of a folder, read one READDIR answer at a time (ssh2's
   * readdir(path) would hold every entry of an endless folder in memory
   * first, P10-A L3). The folder's own . and .. are skipped before anything
   * is counted; more than LIMITS.maxListEntries other entries or
   * MAX_LIST_BYTES of their names is refused. The handle is always closed.
   */
  async #listOf(
    sftp: SFTPWrapper,
    path: string,
    rel: string,
  ): Promise<{ filename: string; attrs: { mode: number } }[]> {
    const handle = await this.#request<Buffer>(rel, (s, done) => {
      s.opendir(path, (error, h) => done(error, h));
    })(sftp);
    try {
      const entries: { filename: string; attrs: { mode: number } }[] = [];
      // One . and one .. per folder; a server that sends more gets them
      // counted, so it cannot keep the loop going with them.
      const dots = new Set<string>();
      let count = 0;
      let bytes = 0;
      for (;;) {
        const batch = await this.#request<FileEntryWithStats[] | null>(
          rel,
          (s, done) => {
            // full: ssh2 would drop . and .. itself, and an answer of only
            // those would then look like an empty one, the end below.
            readdirFull(s, handle, (error, list) => {
              // ssh2 reports the end of the folder as an EOF status error.
              if (
                error !== undefined &&
                error !== null &&
                statusOf(error) === EOF
              ) {
                done(undefined, null);
              } else {
                done(error, list);
              }
            });
          },
        )(sftp);
        // A real server ends a folder with EOF; one that answers an empty
        // list instead is taken at its word, so it cannot keep the loop
        // going either.
        if (batch === null || batch.length === 0) return entries;
        for (const entry of batch) {
          const name = entry.filename;
          if ((name === "." || name === "..") && !dots.has(name)) {
            dots.add(name);
            continue;
          }
          count += 1;
          bytes += name.length + entry.longname.length + ENTRY_COST;
          if (count > LIMITS.maxListEntries || bytes > MAX_LIST_BYTES) {
            throw new ConnectorError(
              "Connection",
              `${pathSubject(rel)} is too large to list (more than ${LIMITS.maxListEntries} entries or ${MAX_LIST_BYTES / 1024 / 1024} MiB of names).`,
            );
          }
          entries.push({ filename: name, attrs: entry.attrs });
        }
      }
    } finally {
      await this.#close(sftp, handle, rel).catch(() => undefined);
    }
  }

  #rename(
    sftp: SFTPWrapper,
    from: string,
    to: string,
    rel: string,
  ): Promise<void> {
    return this.#request<undefined>(rel, (s, done) => {
      s.rename(from, to, (error) => done(error));
    })(sftp);
  }

  #unlink(sftp: SFTPWrapper, path: string, rel: string): Promise<void> {
    return this.#request<undefined>(rel, (s, done) => {
      s.unlink(path, (error) => done(error));
    })(sftp);
  }

  /** posix-rename when the server offers it; false when it does not. */
  #posixRename(
    sftp: SFTPWrapper,
    from: string,
    to: string,
    rel: string,
  ): Promise<boolean> {
    if (this.#options.posixRename === false) return Promise.resolve(false);
    return this.#request<boolean>(rel, (s, done) => {
      try {
        s.ext_openssh_rename(from, to, (error) => done(error, true));
      } catch {
        // ssh2 throws at once when the server did not announce the extension.
        done(undefined, false);
      }
    })(sftp);
  }

  async writeAtomic(
    rel: string,
    bytes: Uint8Array,
    options: WriteOptions = {},
  ): Promise<string> {
    if (bytes.length > LIMITS.maxFileBytes) {
      throw new ConnectorError(
        "Connection",
        `The new content of ${rel} is too large.`,
      );
    }
    return this.#run(async (sftp) => {
      const target = await this.#target(sftp, rel);
      let current: Stats | null = null;
      try {
        current = await this.#lstatOf(sftp, target, rel);
      } catch (error) {
        if (!(error instanceof ConnectorError) || error.code !== "NotFound")
          throw error;
      }
      if (current !== null && (current.mode & S_IFMT) === S_IFDIR) {
        throw new ConnectorError(
          "NotFound",
          `${pathSubject(rel)} is a folder, not a file.`,
        );
      }
      const existing =
        current !== null && (current.mode & S_IFMT) === S_IFREG
          ? current
          : null;
      if (options.expectedSha256 !== undefined) {
        const found =
          existing === null
            ? null
            : (await this.#readFile(sftp, target, rel)).sha256;
        if (found !== options.expectedSha256) {
          throw new ConnectorError(
            "HashMismatch",
            `${pathSubject(rel)} changed since it was read. Reload it and try again.`,
          );
        }
      }
      const mode = (options.mode ?? existing?.mode ?? 0o644) & 0o777;
      const uid = options.uid ?? existing?.uid;
      const gid = options.gid ?? existing?.gid;
      const token = randomBytes(6).toString("hex");
      const temp = tempName(target, token);
      await this.#writeTemp(sftp, temp, bytes, { mode, uid, gid }, rel);
      let aside: string | null;
      try {
        aside = await this.#replace(
          sftp,
          temp,
          target,
          existing !== null,
          token,
          rel,
        );
      } catch (error) {
        await this.#unlink(sftp, temp, rel).catch(() => undefined);
        throw error;
      }
      // The rename went by path: a folder swapped for a link before it put
      // the file where the link points. The target's real path then differs;
      // the write is reported as escaped and nothing is removed, not even
      // the old file set aside, because an unlink by path would follow the
      // same link (P10-A L1, as local.ts).
      const landed = await this.#realpathOf(sftp, target, rel).catch(
        (error: unknown) => {
          if (error instanceof ConnectorError && error.code === "NotFound") {
            return null;
          }
          throw error;
        },
      );
      if (landed !== target || !insideRoot(await this.#rootOf(sftp), landed)) {
        throw new ConnectorError(
          "PathEscape",
          `${pathSubject(rel)} leads out of the server root.`,
        );
      }
      if (aside !== null) {
        await this.#unlink(sftp, aside, rel).catch(() => undefined);
      }
      return sha256Hex(bytes);
    }, false);
  }

  async #writeTemp(
    sftp: SFTPWrapper,
    temp: string,
    bytes: Uint8Array,
    owner: { mode: number; uid: number | undefined; gid: number | undefined },
    rel: string,
  ): Promise<void> {
    const handle = await this.#request<Buffer>(rel, (s, done) => {
      s.open(temp, "wx", { mode: 0o600 }, (error, h) => done(error, h));
    })(sftp);
    let closed = false;
    try {
      const data = Buffer.from(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength,
      );
      for (let at = 0; at < data.length; at += CHUNK) {
        const length = Math.min(CHUNK, data.length - at);
        await this.#request<undefined>(rel, (s, done) => {
          s.write(handle, data, at, length, at, (error) => done(error));
        })(sftp);
      }
      const made = await this.#request<Stats>(rel, (s, done) => {
        s.fstat(handle, (error, st) => done(error, st));
      })(sftp);
      const uid = owner.uid ?? made.uid;
      const gid = owner.gid ?? made.gid;
      if (uid !== made.uid || gid !== made.gid) {
        await this.#request<undefined>(rel, (s, done) => {
          s.fchown(handle, uid, gid, (error) => done(error));
        })(sftp);
      }
      await this.#request<undefined>(rel, (s, done) => {
        s.fchmod(handle, owner.mode, (error) => done(error));
      })(sftp);
      await this.#request<undefined>(rel, (s, done) => {
        try {
          s.ext_openssh_fsync(handle, (error) => done(error));
        } catch {
          // No fsync@openssh.com: the server writes on close.
          done(undefined);
        }
      })(sftp);
      closed = true;
      await this.#close(sftp, handle, rel);
    } catch (error) {
      if (!closed) await this.#close(sftp, handle, rel).catch(() => undefined);
      await this.#unlink(sftp, temp, rel).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Puts temp in target's place. Returns the old file's aside name when the
   * plain-rename fallback set it aside; the caller removes it once the
   * target is checked.
   */
  async #replace(
    sftp: SFTPWrapper,
    temp: string,
    target: string,
    targetExists: boolean,
    token: string,
    rel: string,
  ): Promise<string | null> {
    if (await this.#posixRename(sftp, temp, target, rel)) return null;
    if (!targetExists) {
      await this.#rename(sftp, temp, target, rel);
      return null;
    }
    const aside = asideName(target, token);
    await this.#rename(sftp, target, aside, rel);
    try {
      await this.#rename(sftp, temp, target, rel);
    } catch (error) {
      await this.#rename(sftp, aside, target, rel).catch(() => undefined);
      throw error;
    }
    return aside;
  }

  async list(rel: string): Promise<ListEntry[]> {
    return this.#run(async (sftp) => {
      const real = await this.#existing(sftp, rel);
      const entries = await this.#listOf(sftp, real, rel);
      return entries
        .filter((entry) => plainName(entry.filename))
        .map((entry) => ({
          name: entry.filename,
          type: typeOfMode(entry.attrs.mode),
        }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    }, true);
  }

  async close(): Promise<void> {
    const client = this.#client;
    this.#client = null;
    this.#sftp = null;
    if (client !== null) await client.end().catch(() => undefined);
  }
}
