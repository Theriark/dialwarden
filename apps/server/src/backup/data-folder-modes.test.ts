// X5 (AppSec on #45): the data folder is 0700 and the live database with
// its -wal and -shm files (and the lock file) 0600 after the start, also
// on a volume an older image left 0750 with 0644 files. main.ts sets the
// umask to 077 for every file made later (src/umask.ts).
/* eslint-disable security/detect-non-literal-fs-filename -- test folders under the system temporary folder */
import { chmod, lstat, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir, testApp, type TestApp } from "../../test/helpers.js";
import { DB_FILE, LOCK_FILE } from "../db/store.js";
import { tightenPaths } from "./private-modes.js";

let current: TestApp | undefined;
const folders: string[] = [];

afterEach(async () => {
  await current?.close();
  current = undefined;
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true });
  }
});

const modeOf = async (path: string) => (await lstat(path)).mode & 0o7777;

const LIVE = [DB_FILE, `${DB_FILE}-wal`, `${DB_FILE}-shm`, LOCK_FILE];

describe("the data folder and the live database (X5)", () => {
  it("are owner-only after a start, also when an older image left them open", async () => {
    const dataDir = join(await tempDir("dialwarden-x5-"), "data");
    folders.push(dataDir);
    current = await testApp({ extraEnv: { DATA_DIR: dataDir } });
    await current.app.close();
    current = undefined;
    // As an older image left them: the folder 0750, the files 0644.
    await chmod(dataDir, 0o750);
    for (const name of [DB_FILE]) await chmod(join(dataDir, name), 0o644);

    current = await testApp({ extraEnv: { DATA_DIR: dataDir } });
    expect(await modeOf(dataDir)).toBe(0o700);
    for (const name of LIVE) {
      const path = join(dataDir, name);
      expect(await modeOf(path), name).toBe(0o600);
    }
    // The lock file is the running app's.
    expect(await readFile(join(dataDir, LOCK_FILE), "utf8")).not.toBe("");
  });

  it("lists a path it cannot change and goes on", async () => {
    const folder = await tempDir("dialwarden-x5-");
    folders.push(folder);
    await chmod(folder, 0o750);
    const result = await tightenPaths(
      [
        { path: folder, mode: 0o700 },
        { path: join(folder, "missing.db"), mode: 0o600 },
      ],
      {
        chmod: () =>
          Promise.reject(
            Object.assign(new Error("not permitted"), { code: "EPERM" }),
          ),
      },
    );
    // The folder is listed with its reason; the missing file is skipped.
    expect(result.failed).toEqual([{ path: folder, reason: "EPERM" }]);
    expect(await modeOf(folder)).toBe(0o750);
  });

  it("sets the process umask to 077 before main.ts or cli.ts loads anything", async () => {
    const before = process.umask();
    try {
      await import("../umask.js");
      expect(process.umask()).toBe(0o077);
    } finally {
      process.umask(before);
    }
    // The app's entry and the CLI's (a restore writes files too).
    for (const entry of ["../main.ts", "../cli.ts"]) {
      const text = await readFile(new URL(entry, import.meta.url), "utf8");
      const imports = text
        .split("\n")
        .filter((line) => line.startsWith("import "));
      expect(imports[0], entry).toBe('import "./umask.js";');
    }
  });
});
