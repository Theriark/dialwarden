// P10-A L1, L2 and L3 against an SFTP server in the test process. The server
// keeps a small file system with folders, files and symbolic links and
// follows links the way a real one does, so a test can swap a folder for a
// link to a folder outside the root between the connector's check and its
// use. It also serves files that grow or whose size it lies about, and
// folders that never end. Every request it receives is logged.
import { posix } from "node:path";
import ssh2, { type Attributes, type SFTPWrapper } from "ssh2";
import type SftpClient from "ssh2-sftp-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { randomPassword } from "../../test/helpers.js";
import {
  hostKeyPair,
  startSshServer,
  type SshServer,
} from "../../test/ssh-server.js";
import { SftpConnector } from "./sftp.js";
import { ConnectorError, LIMITS } from "./types.js";

// The read-bound tests send 16 MiB in 32 KiB requests. Nagle's algorithm on
// the client socket holds each small request for a delayed ACK (about 80 ms
// a round on loopback), so the client turns it off here; the test server
// does the same (test/ssh-server.ts).
vi.mock("ssh2-sftp-client", async (importOriginal) => {
  const { default: Base } = await importOriginal<{
    default: typeof SftpClient;
  }>();
  return {
    default: class extends Base {
      override async connect(
        config: SftpClient.ConnectOptions,
      ): Promise<SFTPWrapper> {
        const session = await super.connect(config);
        const inner = (this as unknown as { client?: unknown }).client as
          { setNoDelay?: (on: boolean) => void } | undefined;
        inner?.setNoDelay?.(true);
        return session;
      }
    },
  };
});

const ROOT = "/srv/game";
const OUTSIDE = "/outside";
const PASSWORD = randomPassword();
const { OPEN_MODE, STATUS_CODE } = ssh2.utils.sftp;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;
const CHUNK = 32 * 1024;

interface FileNode {
  readonly type: "file";
  data: Buffer;
  mode: number;
  uid: number;
  gid: number;
  mtime: number;
  /** Answers FSTAT with this size instead of the real one. */
  fstatSize?: number;
  /** Past the end, READ finds this many more bytes each time (a growing log). */
  growBy?: number;
}

type Node =
  | FileNode
  | { readonly type: "directory" }
  | { readonly type: "link"; readonly target: string };

interface Logged {
  readonly kind: string;
  readonly path: string;
}

/** Hooks a test runs inside the server, before it answers a request. */
interface Hooks {
  beforeOpen?: (path: string) => void;
  beforeRead?: () => void;
  afterRename?: (from: string, to: string) => void;
  /** Answers READDIR itself; null is the end of the folder. */
  readdir?: (call: number) => { filename: string }[] | null;
}

function file(content: string, owner = 1000): FileNode {
  return {
    type: "file",
    data: Buffer.from(content),
    mode: S_IFREG | 0o644,
    uid: owner,
    gid: owner,
    mtime: 1_700_000_000,
  };
}

class FakeFs {
  readonly nodes = new Map<string, Node>([["/", { type: "directory" }]]);

  constructor() {
    this.add(ROOT, { type: "directory" });
  }

  add(path: string, node: Node): void {
    const parts = path.split("/").filter(Boolean);
    for (let i = 1; i < parts.length; i += 1) {
      const folder = `/${parts.slice(0, i).join("/")}`;
      if (!this.nodes.has(folder)) {
        this.nodes.set(folder, { type: "directory" });
      }
    }
    this.nodes.set(path, node);
  }

  /** Moves a folder and all below it to another name. */
  move(from: string, to: string): void {
    for (const [path, node] of [...this.nodes]) {
      if (path === from || path.startsWith(`${from}/`)) {
        this.nodes.delete(path);
        this.nodes.set(`${to}${path.slice(from.length)}`, node);
      }
    }
  }

  /** The folder becomes a link to target; its content moves aside. */
  swap(folder: string, target: string): void {
    this.move(folder, `${folder}.real`);
    this.nodes.set(folder, { type: "link", target });
  }

  /** Undoes swap(). */
  unswap(folder: string): void {
    this.nodes.delete(folder);
    this.move(`${folder}.real`, folder);
  }

  /** The path with every link followed (the last one only when asked). */
  resolve(path: string, followLast = true, depth = 0): string {
    if (depth > 8) throw new Error("too many links");
    const parts = posix.normalize(path).split("/").filter(Boolean);
    let at = "/";
    for (const [index, part] of parts.entries()) {
      const next = posix.join(at, part);
      const node = this.nodes.get(next);
      const last = index === parts.length - 1;
      at =
        node?.type === "link" && (!last || followLast)
          ? this.resolve(node.target, true, depth + 1)
          : next;
    }
    return at;
  }
}

function attrsOf(node: Node, forFstat = false): Attributes {
  if (node.type === "file") {
    return {
      mode: node.mode,
      uid: node.uid,
      gid: node.gid,
      size: forFstat ? (node.fstatSize ?? node.data.length) : node.data.length,
      atime: node.mtime,
      mtime: node.mtime,
    };
  }
  const mode = node.type === "directory" ? S_IFDIR | 0o755 : S_IFLNK | 0o777;
  return { mode, uid: 1000, gid: 1000, size: 0, atime: 0, mtime: 0 };
}

interface Served {
  readonly log: Logged[];
  /** Handles opened and not closed yet. */
  readonly open: Set<string>;
  /** File bytes sent in READ answers. */
  sent: number;
}

function serve(fs: FakeFs, hooks: Hooks, served: Served) {
  return (sftp: SFTPWrapper) => {
    const handles = new Map<
      string,
      { node: FileNode } | { folder: string; calls: number }
    >();
    let next = 0;
    const handleFor = (
      value: { node: FileNode } | { folder: string; calls: number },
    ) => {
      const handle = Buffer.from(`h${next}`);
      next += 1;
      handles.set(handle.toString(), value);
      served.open.add(handle.toString());
      return handle;
    };
    const fileOf = (handle: Buffer): FileNode | undefined => {
      const open = handles.get(handle.toString());
      return open !== undefined && "node" in open ? open.node : undefined;
    };
    const log = (kind: string, path: string) => served.log.push({ kind, path });

    sftp.on("REALPATH", (reqId, given) => {
      log("REALPATH", given);
      const real = fs.resolve(given === "." ? ROOT : given);
      if (!fs.nodes.has(real)) {
        sftp.status(reqId, STATUS_CODE.NO_SUCH_FILE);
        return;
      }
      const attrs = attrsOf({ type: "directory" });
      sftp.name(reqId, [{ filename: real, longname: real, attrs }]);
    });
    const stat =
      (kind: string, follow: boolean) => (reqId: number, given: string) => {
        log(kind, given);
        const node = fs.nodes.get(fs.resolve(given, follow));
        if (node === undefined) sftp.status(reqId, STATUS_CODE.NO_SUCH_FILE);
        else sftp.attrs(reqId, attrsOf(node));
      };
    sftp.on("LSTAT", stat("LSTAT", false));
    sftp.on("STAT", stat("STAT", true));
    sftp.on("OPEN", (reqId, given, flags, attrs) => {
      hooks.beforeOpen?.(given);
      log("OPEN", given);
      const real = fs.resolve(given);
      const found = fs.nodes.get(real);
      if ((flags & OPEN_MODE.WRITE) === 0) {
        if (found?.type === "file")
          sftp.handle(reqId, handleFor({ node: found }));
        else sftp.status(reqId, STATUS_CODE.NO_SUCH_FILE);
        return;
      }
      const parent = fs.nodes.get(posix.dirname(real));
      if (parent?.type !== "directory") {
        sftp.status(reqId, STATUS_CODE.NO_SUCH_FILE);
        return;
      }
      if (found !== undefined && (flags & OPEN_MODE.EXCL) !== 0) {
        sftp.status(reqId, STATUS_CODE.FAILURE);
        return;
      }
      const made = file("");
      made.mode = S_IFREG | ((attrs.mode ?? 0o600) & 0o7777);
      fs.nodes.set(real, made);
      sftp.handle(reqId, handleFor({ node: made }));
    });
    sftp.on("FSTAT", (reqId, handle) => {
      const node = fileOf(handle);
      if (node === undefined) sftp.status(reqId, STATUS_CODE.FAILURE);
      else sftp.attrs(reqId, attrsOf(node, true));
    });
    sftp.on("FSETSTAT", (reqId, handle, attrs) => {
      const node = fileOf(handle);
      if (node === undefined) {
        sftp.status(reqId, STATUS_CODE.FAILURE);
        return;
      }
      if (attrs.mode !== undefined) {
        node.mode = S_IFREG | (attrs.mode & 0o7777);
      }
      if (attrs.uid !== undefined) node.uid = attrs.uid;
      if (attrs.gid !== undefined) node.gid = attrs.gid;
      sftp.status(reqId, STATUS_CODE.OK);
    });
    sftp.on("READ", (reqId, handle, offset, length) => {
      hooks.beforeRead?.();
      const node = fileOf(handle);
      if (node === undefined) {
        sftp.status(reqId, STATUS_CODE.FAILURE);
        return;
      }
      if (node.growBy !== undefined && offset >= node.data.length) {
        // Written to while it is read: there are always more bytes.
        const part = Buffer.alloc(Math.min(length, node.growBy), 0x61);
        served.sent += part.length;
        sftp.data(reqId, part);
        return;
      }
      if (offset >= node.data.length) {
        sftp.status(reqId, STATUS_CODE.EOF);
        return;
      }
      const part = node.data.subarray(offset, offset + length);
      served.sent += part.length;
      sftp.data(reqId, part);
    });
    sftp.on("WRITE", (reqId, handle, offset, data) => {
      const node = fileOf(handle);
      if (node === undefined) {
        sftp.status(reqId, STATUS_CODE.FAILURE);
        return;
      }
      const end = Math.max(node.data.length, offset + data.length);
      const grown = Buffer.alloc(end);
      node.data.copy(grown);
      data.copy(grown, offset);
      node.data = grown;
      sftp.status(reqId, STATUS_CODE.OK);
    });
    sftp.on("RENAME", (reqId, from, to) => {
      log("RENAME", `${from} -> ${to}`);
      const source = fs.resolve(from, false);
      const target = fs.resolve(to, false);
      const node = fs.nodes.get(source);
      if (node === undefined || fs.nodes.has(target)) {
        sftp.status(reqId, STATUS_CODE.FAILURE);
        return;
      }
      fs.nodes.delete(source);
      fs.nodes.set(target, node);
      sftp.status(reqId, STATUS_CODE.OK);
      hooks.afterRename?.(from, to);
    });
    sftp.on("REMOVE", (reqId, given) => {
      log("REMOVE", given);
      const real = fs.resolve(given, false);
      if (fs.nodes.get(real)?.type !== "file") {
        sftp.status(reqId, STATUS_CODE.NO_SUCH_FILE);
        return;
      }
      fs.nodes.delete(real);
      sftp.status(reqId, STATUS_CODE.OK);
    });
    sftp.on("OPENDIR", (reqId, given) => {
      log("OPENDIR", given);
      const real = fs.resolve(given);
      if (fs.nodes.get(real)?.type === "directory") {
        sftp.handle(reqId, handleFor({ folder: real, calls: 0 }));
      } else {
        sftp.status(reqId, STATUS_CODE.NO_SUCH_FILE);
      }
    });
    sftp.on("READDIR", (reqId, handle) => {
      const open = handles.get(handle.toString());
      if (open === undefined || !("folder" in open)) {
        sftp.status(reqId, STATUS_CODE.FAILURE);
        return;
      }
      open.calls += 1;
      const custom = hooks.readdir?.(open.calls);
      if (custom === null) {
        sftp.status(reqId, STATUS_CODE.EOF);
        return;
      }
      if (custom !== undefined) {
        const attrs = attrsOf(file(""));
        sftp.name(
          reqId,
          custom.map(({ filename }) => ({
            filename,
            longname: filename,
            attrs,
          })),
        );
        return;
      }
      if (open.calls > 1) {
        sftp.status(reqId, STATUS_CODE.EOF);
        return;
      }
      const prefix = `${open.folder}/`;
      const names = [...fs.nodes]
        .filter(([path]) => path.startsWith(prefix))
        .filter(([path]) => !path.slice(prefix.length).includes("/"))
        .map(([path, node]) => ({
          filename: path.slice(prefix.length),
          longname: path.slice(prefix.length),
          attrs: attrsOf(node),
        }));
      sftp.name(reqId, names);
    });
    sftp.on("CLOSE", (reqId, handle) => {
      handles.delete(handle.toString());
      served.open.delete(handle.toString());
      sftp.status(reqId, STATUS_CODE.OK);
    });
  };
}

let server: SshServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function fakeServer(fs: FakeFs, hooks: Hooks = {}) {
  const hostKey = hostKeyPair();
  const served: Served = { log: [], open: new Set(), sent: 0 };
  server = await startSshServer({
    hostKey,
    password: PASSWORD,
    sftp: serve(fs, hooks, served),
  });
  const sftp = new SftpConnector({
    host: "127.0.0.1",
    port: server.port,
    username: "game",
    root: ROOT,
    auth: { method: "password", password: PASSWORD },
    pinnedFingerprint: hostKey.fingerprint,
    readyTimeoutMs: 5000,
    operationTimeoutMs: 5000,
  });
  return { sftp, served };
}

async function failureOf(
  promise: Promise<unknown>,
): Promise<{ code: string; message: string } | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof ConnectorError) {
      return { code: error.code, message: error.message };
    }
    return { code: String(error), message: String(error) };
  }
}

/** The game folder: cfg/a.ini inside the root, a secret outside it. */
function gameFolder(): FakeFs {
  const fs = new FakeFs();
  fs.add(`${ROOT}/cfg/a.ini`, file("a=1\n"));
  fs.add(`${OUTSIDE}/a.ini`, file("secret=outside-the-root\n", 0));
  return fs;
}

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString();

describe("SFTP read, check then use (P10-A L1)", () => {
  it("reads a file when nothing is swapped", async () => {
    const { sftp, served } = await fakeServer(gameFolder());
    try {
      expect(text((await sftp.read("cfg/a.ini")).bytes)).toBe("a=1\n");
    } finally {
      await sftp.close();
    }
    expect(served.open.size).toBe(0);
  });

  it("drops the bytes when the folder becomes a link before the open", async () => {
    const fs = gameFolder();
    const { sftp, served } = await fakeServer(fs, {
      beforeOpen: (path) => {
        if (path === `${ROOT}/cfg/a.ini`) fs.swap(`${ROOT}/cfg`, OUTSIDE);
      },
    });
    try {
      const failure = await failureOf(sftp.read("cfg/a.ini"));
      expect(failure?.code).toBe("PathEscape");
      expect(failure?.message).not.toContain("secret");
    } finally {
      await sftp.close();
    }
    // The open did follow the link: the check afterwards is what refused.
    expect(served.sent).toBeGreaterThan(0);
  });

  it("drops the bytes when the link is swapped back before the check", async () => {
    const fs = gameFolder();
    let swapped = false;
    const { sftp } = await fakeServer(fs, {
      beforeOpen: (path) => {
        if (path !== `${ROOT}/cfg/a.ini`) return;
        fs.swap(`${ROOT}/cfg`, OUTSIDE);
        swapped = true;
      },
      beforeRead: () => {
        if (!swapped) return;
        fs.unswap(`${ROOT}/cfg`);
        swapped = false;
      },
    });
    try {
      expect((await failureOf(sftp.read("cfg/a.ini")))?.code).toBe(
        "PathEscape",
      );
    } finally {
      await sftp.close();
    }
  });
});

// Test check T1: each of the five fields the check compares refuses on its
// own. The folder is swapped for a link to a file outside the root that
// differs from the real one in exactly that field, and swapped back before
// the check, so only the field comparison can tell them apart.
describe("SFTP read, the fields the check compares (P10-A L1, T1)", () => {
  const differing: [string, (node: FileNode) => void][] = [
    ["mode", (node) => (node.mode = S_IFREG | 0o600)],
    ["size", (node) => (node.data = Buffer.from("a=22\n"))],
    ["mtime", (node) => (node.mtime += 1)],
    ["uid", (node) => (node.uid = 0)],
    ["gid", (node) => (node.gid = 0)],
  ];

  it.each(differing)(
    "drops the bytes when only %s differs",
    async (_field, change) => {
      const fs = new FakeFs();
      fs.add(`${ROOT}/cfg/a.ini`, file("a=1\n"));
      // Same length as the real file, so only the changed field differs.
      const outside = file("a=2\n");
      change(outside);
      fs.add(`${OUTSIDE}/a.ini`, outside);
      let swapped = false;
      const { sftp } = await fakeServer(fs, {
        beforeOpen: (path) => {
          if (path !== `${ROOT}/cfg/a.ini`) return;
          fs.swap(`${ROOT}/cfg`, OUTSIDE);
          swapped = true;
        },
        beforeRead: () => {
          if (!swapped) return;
          fs.unswap(`${ROOT}/cfg`);
          swapped = false;
        },
      });
      try {
        expect((await failureOf(sftp.read("cfg/a.ini")))?.code).toBe(
          "PathEscape",
        );
      } finally {
        await sftp.close();
      }
    },
  );

  // Test check T2: a link to another folder inside the root. The file it
  // reaches looks the same in every field, so only "the path still
  // resolves to itself" refuses it.
  it("drops the bytes when the folder becomes a link to another folder inside the root", async () => {
    const fs = new FakeFs();
    fs.add(`${ROOT}/cfg/a.ini`, file("a=1\n"));
    fs.add(`${ROOT}/other/a.ini`, file("b=9\n"));
    const { sftp, served } = await fakeServer(fs, {
      beforeOpen: (path) => {
        if (path === `${ROOT}/cfg/a.ini`)
          fs.swap(`${ROOT}/cfg`, `${ROOT}/other`);
      },
    });
    try {
      expect((await failureOf(sftp.read("cfg/a.ini")))?.code).toBe(
        "PathEscape",
      );
    } finally {
      await sftp.close();
    }
    expect(served.sent).toBeGreaterThan(0);
  });
});

describe("SFTP write, check then use (P10-A L1, L2)", () => {
  it("writes a new and an existing file when nothing is swapped", async () => {
    const fs = gameFolder();
    const { sftp } = await fakeServer(fs);
    try {
      await sftp.writeAtomic("cfg/a.ini", Buffer.from("a=2\n"));
      await sftp.writeAtomic("cfg/b.ini", Buffer.from("b=1\n"));
      expect(text((await sftp.read("cfg/a.ini")).bytes)).toBe("a=2\n");
      expect(text((await sftp.read("cfg/b.ini")).bytes)).toBe("b=1\n");
    } finally {
      await sftp.close();
    }
    // The old file set aside by the plain-rename fallback is removed.
    const left = [...fs.nodes.keys()].filter((path) => path.includes(".old"));
    expect(left).toEqual([]);
  });

  it.each(["a.ini", "new.ini"])(
    "refuses and removes nothing when the folder becomes a link after the rename (%s)",
    async (name) => {
      const fs = gameFolder();
      const target = `${ROOT}/cfg/${name}`;
      const { sftp, served } = await fakeServer(fs, {
        afterRename: (_from, to) => {
          if (to === target) fs.swap(`${ROOT}/cfg`, OUTSIDE);
        },
      });
      try {
        const write = sftp.writeAtomic(`cfg/${name}`, Buffer.from("x=1\n"));
        expect((await failureOf(write))?.code).toBe("PathEscape");
      } finally {
        await sftp.close();
      }
      expect(served.log.filter((entry) => entry.kind === "REMOVE")).toEqual([]);
      expect(fs.nodes.get(`${OUTSIDE}/a.ini`)).toMatchObject({
        data: Buffer.from("secret=outside-the-root\n"),
      });
    },
  );
});

describe("SFTP read bound (P10-A L2)", () => {
  const tooLarge = (failure: { code: string; message: string } | null) => {
    expect(failure?.code).toBe("Connection");
    expect(failure?.message).toContain("too large");
  };

  it("stops reading a file that grows past the bound while it is read", async () => {
    const fs = new FakeFs();
    fs.add(`${ROOT}/grows.log`, { ...file("start\n"), growBy: CHUNK });
    const { sftp, served } = await fakeServer(fs);
    try {
      tooLarge(await failureOf(sftp.read("grows.log")));
    } finally {
      await sftp.close();
    }
    expect(served.sent).toBeLessThanOrEqual(LIMITS.maxFileBytes + CHUNK);
    expect(served.open.size).toBe(0);
  });

  it("stops reading a file whose size the server understates", async () => {
    const fs = new FakeFs();
    fs.add(`${ROOT}/lies.ini`, {
      ...file(""),
      data: Buffer.alloc(LIMITS.maxFileBytes + 4 * CHUNK, 0x61),
      fstatSize: 10,
    });
    const { sftp, served } = await fakeServer(fs);
    try {
      tooLarge(await failureOf(sftp.read("lies.ini")));
    } finally {
      await sftp.close();
    }
    expect(served.sent).toBeLessThanOrEqual(LIMITS.maxFileBytes + CHUNK);
    expect(served.open.size).toBe(0);
  });
});

describe("SFTP folder list bound (P10-A L3)", () => {
  const names = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => ({
      filename: `f${String(from + i).padStart(6, "0")}`,
    }));
  const refusedList = (failure: { code: string; message: string } | null) => {
    expect(failure?.code).toBe("Connection");
    expect(failure?.message).toContain("too large to list");
  };

  it("lists a normal folder sorted and closes the handle", async () => {
    const fs = new FakeFs();
    fs.add(`${ROOT}/b.ini`, file("b"));
    fs.add(`${ROOT}/a.ini`, file("a"));
    fs.add(`${ROOT}/Saved/x`, file("x"));
    const { sftp, served } = await fakeServer(fs);
    try {
      expect(await sftp.list("")).toEqual([
        { name: "Saved", type: "directory" },
        { name: "a.ini", type: "file" },
        { name: "b.ini", type: "file" },
      ]);
    } finally {
      await sftp.close();
    }
    expect(served.open.size).toBe(0);
  });

  it("lists a folder that comes in several answers", async () => {
    const { sftp, served } = await fakeServer(new FakeFs(), {
      readdir: (call) => (call <= 3 ? names((call - 1) * 100, 100) : null),
    });
    try {
      const listed = await sftp.list("");
      expect(listed).toHaveLength(300);
      expect(listed[0]).toEqual({ name: "f000000", type: "file" });
    } finally {
      await sftp.close();
    }
    expect(served.open.size).toBe(0);
  });

  // Test check T3: a real server lists . and .. too; they are not entries.
  // Exactly LIMITS.maxListEntries listable entries pass, one more is refused.
  const withDots = (count: number) => (call: number) => {
    if (call > Math.ceil(count / 1000)) return null;
    const batch = names(
      (call - 1) * 1000,
      Math.min(1000, count - (call - 1) * 1000),
    );
    return call === 1
      ? [{ filename: "." }, { filename: ".." }, ...batch]
      : batch;
  };

  it("lists exactly the most entries, with . and .. in the answer", async () => {
    const { sftp, served } = await fakeServer(new FakeFs(), {
      readdir: withDots(LIMITS.maxListEntries),
    });
    try {
      const listed = await sftp.list("");
      expect(listed).toHaveLength(LIMITS.maxListEntries);
      expect(listed.some((entry) => entry.name.startsWith("."))).toBe(false);
    } finally {
      await sftp.close();
    }
    expect(served.open.size).toBe(0);
  });

  it("refuses one entry more than the most, with . and .. in the answer", async () => {
    const { sftp, served } = await fakeServer(new FakeFs(), {
      readdir: withDots(LIMITS.maxListEntries + 1),
    });
    try {
      refusedList(await failureOf(sftp.list("")));
    } finally {
      await sftp.close();
    }
    expect(served.open.size).toBe(0);
  });

  // Test check T4: only the folder's first . and first .. are free. A server
  // that answers every READDIR with more of them gets them counted, so the
  // list is refused instead of looping. The fake stops after a bounded number
  // of answers (EOF), so a connector that skipped every dot ends with an
  // empty list and the test fails fast instead of hanging.
  it.each([".", ".."])(
    "refuses a server that answers %s without end, and closes the handle",
    async (dot) => {
      const perAnswer = 100;
      const most = LIMITS.maxListEntries / perAnswer + 50;
      let calls = 0;
      const { sftp, served } = await fakeServer(new FakeFs(), {
        readdir: (call) => {
          calls = call;
          if (call > most) return null;
          return Array.from({ length: perAnswer }, () => ({ filename: dot }));
        },
      });
      try {
        refusedList(await failureOf(sftp.list("")));
      } finally {
        await sftp.close();
      }
      expect(calls).toBeLessThanOrEqual(LIMITS.maxListEntries / perAnswer + 1);
      expect(served.open.size).toBe(0);
    },
    10_000,
  );

  it("keeps reading after an answer of only . and ..", async () => {
    const { sftp } = await fakeServer(new FakeFs(), {
      readdir: (call) =>
        call === 1
          ? [{ filename: "." }, { filename: ".." }]
          : call === 2
            ? names(0, 3)
            : null,
    });
    try {
      expect(await sftp.list("")).toHaveLength(3);
    } finally {
      await sftp.close();
    }
  });

  it("refuses a folder that never ends, and closes the handle", async () => {
    let calls = 0;
    const { sftp, served } = await fakeServer(new FakeFs(), {
      readdir: (call) => {
        calls = call;
        return names(call * 100, 100);
      },
    });
    try {
      refusedList(await failureOf(sftp.list("")));
    } finally {
      await sftp.close();
    }
    expect(calls).toBeLessThanOrEqual(LIMITS.maxListEntries / 100 + 1);
    expect(served.open.size).toBe(0);
  });

  it("refuses a folder of 50 000 entries, and closes the handle", async () => {
    const { sftp, served } = await fakeServer(new FakeFs(), {
      readdir: (call) => (call <= 50 ? names((call - 1) * 1000, 1000) : null),
    });
    try {
      refusedList(await failureOf(sftp.list("")));
    } finally {
      await sftp.close();
    }
    expect(served.open.size).toBe(0);
  });

  it("ends the list at an empty answer, so empty answers cannot loop", async () => {
    let calls = 0;
    const { sftp, served } = await fakeServer(new FakeFs(), {
      readdir: (call) => {
        calls = call;
        return call === 1 ? names(0, 2) : [];
      },
    });
    try {
      expect(await sftp.list("")).toHaveLength(2);
    } finally {
      await sftp.close();
    }
    expect(calls).toBe(2);
    expect(served.open.size).toBe(0);
  });

  it("refuses long names past the byte budget before the entry count", async () => {
    const long = "n".repeat(250);
    let calls = 0;
    const { sftp, served } = await fakeServer(new FakeFs(), {
      readdir: (call) => {
        calls = call;
        return Array.from({ length: 100 }, (_, i) => ({
          filename: `${long}${call}-${i}`,
        }));
      },
    });
    try {
      refusedList(await failureOf(sftp.list("")));
    } finally {
      await sftp.close();
    }
    // About 580 bytes an entry: 4 MiB is reached near 7 300 entries.
    expect(calls * 100).toBeLessThan(LIMITS.maxListEntries);
    expect(served.open.size).toBe(0);
  });
});
