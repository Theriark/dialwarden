// L12 step 1: the snapshot blobs and the backups are owner-only. Every folder
// is 0700 and every file 0600 after a snapshot is stored, a backup is taken
// and a backup is restored, and the start-up pass tightens what an older
// version wrote 0750 and 0640 without following a symbolic link.
/* eslint-disable security/detect-non-literal-fs-filename -- test folders under the system temporary folder */
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  headersOf,
  setupOwner,
  tempDir,
  testApp,
  type TestApp,
} from "../../test/helpers.js";
import { addServer, apiOf, palworldFolder } from "../../test/servers.js";
import { backupsDir, restoreBackup } from "./engine.js";
import { tightenTree } from "./private-modes.js";

let current: TestApp | undefined;
const folders: string[] = [];

afterEach(async () => {
  await current?.close();
  current = undefined;
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true });
  }
});

async function scratch(): Promise<string> {
  const folder = await tempDir("dialwarden-modes-test-");
  folders.push(folder);
  return folder;
}

const modeOf = async (path: string) => (await lstat(path)).mode & 0o7777;

/** Every folder and regular file under root (root included) with its mode. */
async function modes(root: string): Promise<Map<string, number>> {
  const out = new Map<string, number>([[root, await modeOf(root)]]);
  for (const entry of await readdir(root, {
    withFileTypes: true,
    recursive: true,
  })) {
    if (!entry.isDirectory() && !entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    out.set(path, await modeOf(path));
  }
  return out;
}

/** Fails with the path of each folder not 0700 and file not 0600. */
async function expectOwnerOnly(root: string): Promise<number> {
  const found = await modes(root);
  const wrong: string[] = [];
  for (const [path, mode] of found) {
    const isDir = (await lstat(path)).isDirectory();
    if (mode !== (isDir ? 0o700 : 0o600)) {
      wrong.push(`${path} ${mode.toString(8)}`);
    }
  }
  expect(wrong).toEqual([]);
  return found.size;
}

describe("owner-only snapshots and backups (L12)", () => {
  it("stores, backs up and restores with folders 0700 and files 0600", async () => {
    current = await testApp();
    const { app, dataDir } = current;
    const owner = await setupOwner(app);
    // Adding a server stores its files as import snapshots.
    const root = await palworldFolder(await scratch(), "a");
    await addServer(apiOf(app, owner), "demo-a", root);
    expect(
      await expectOwnerOnly(join(dataDir, "snapshots")),
    ).toBeGreaterThanOrEqual(3);

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/system/backups",
      headers: headersOf(owner),
    });
    expect(response.statusCode).toBe(201);
    const id = response.json<{ id: string }>().id;
    // backups/, the backup, the SQLite copy, the manifest, snapshots/AB and
    // the hard-linked (or copied) blob.
    expect(await expectOwnerOnly(backupsDir(dataDir))).toBeGreaterThanOrEqual(
      6,
    );
    // A hard link shares the mode: the live blob stays 0600 too.
    await expectOwnerOnly(join(dataDir, "snapshots"));

    const target = join(await scratch(), "restored");
    await restoreBackup(join(backupsDir(dataDir), id), target);
    const restored = await modes(target);
    for (const [path, mode] of restored) {
      if (path === target) continue;
      const isDir = (await lstat(path)).isDirectory();
      expect(mode, path).toBe(isDir ? 0o700 : 0o600);
    }
  });

  it("tightens what an older version wrote, at start-up", async () => {
    const dataDir = await scratch();
    const blobDir = join(dataDir, "snapshots", "ab");
    const blob = join(blobDir, `${"ab".repeat(32)}.gz`);
    const backup = join(dataDir, "backups", "20261201-0330");
    await mkdir(blobDir, { recursive: true, mode: 0o750 });
    await writeFile(blob, "old blob", { mode: 0o640 });
    await mkdir(backup, { recursive: true, mode: 0o750 });
    await writeFile(join(backup, "dialwarden.db"), "old copy", {
      mode: 0o644,
    });
    await writeFile(join(backup, "manifest.json"), "{}", { mode: 0o640 });
    // A link out of the tree is neither followed nor changed.
    const outside = join(await scratch(), "outside.txt");
    await writeFile(outside, "not ours", { mode: 0o644 });
    await symlink(outside, join(blobDir, "link"));
    // Older versions also set the folders 0750 (the umask may lower them).
    for (const dir of [
      join(dataDir, "snapshots"),
      blobDir,
      join(dataDir, "backups"),
      backup,
    ]) {
      await chmod(dir, 0o750);
    }
    expect(await modeOf(blob)).toBe(0o640);

    current = await testApp({ extraEnv: { DATA_DIR: dataDir } });
    await expectOwnerOnly(join(dataDir, "snapshots"));
    await expectOwnerOnly(join(dataDir, "backups"));
    expect(await modeOf(outside)).toBe(0o644);
    // Nothing left to change on the next start.
    expect((await tightenTree(join(dataDir, "snapshots"))).changed).toBe(0);
  });

  it("accepts a data folder without snapshots or backups", async () => {
    const dataDir = await scratch();
    expect(await tightenTree(join(dataDir, "snapshots"))).toEqual({
      changed: 0,
      skippedLink: false,
      failed: [],
    });
  });

  it("skips and reports a snapshots folder that is a symbolic link", async () => {
    const dataDir = await scratch();
    const elsewhere = await scratch();
    await writeFile(join(elsewhere, "blob.gz"), "x", { mode: 0o644 });
    await symlink(elsewhere, join(dataDir, "snapshots"));
    expect(await tightenTree(join(dataDir, "snapshots"))).toEqual({
      changed: 0,
      skippedLink: true,
      failed: [],
    });
    expect(await modeOf(join(elsewhere, "blob.gz"))).toBe(0o644);
  });

  it("lists a path it cannot change and tightens the rest", async () => {
    const root = join(await scratch(), "snapshots");
    await mkdir(join(root, "ab"), { recursive: true });
    const locked = join(root, "ab", "locked.gz");
    const open = join(root, "ab", "open.gz");
    await writeFile(locked, "x", { mode: 0o644 });
    await writeFile(open, "y", { mode: 0o644 });
    const result = await tightenTree(root, {
      chmod: async (path, mode) => {
        if (path === locked) {
          throw Object.assign(new Error("operation not permitted"), {
            code: "EPERM",
          });
        }
        await chmod(path, mode);
      },
    });
    expect(result.failed).toEqual([{ path: locked, reason: "EPERM" }]);
    expect(await modeOf(open)).toBe(0o600);
    expect(await modeOf(locked)).toBe(0o644);
  });
});
