// L12 start-up pass (Delivery, 7 Dec): a snapshot or backup path the app
// cannot list or make owner-only (for example EPERM on a file another user
// owns) never stops the start. The app starts, tightens the rest, and logs
// one warning naming each path and the reason. A snapshots or backups folder
// that is itself a symbolic link is skipped with its own warning.
/* eslint-disable security/detect-non-literal-fs-filename -- test folders under the system temporary folder */
import { chmodSync } from "node:fs";
import { lstat, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tempDir, testApp, type TestApp } from "../../test/helpers.js";

const LOCKED = "locked-by-another-user.gz";
/** A data folder whose mode the app may not change (another owner). */
const LOCKED_DATA = "data-owned-by-another-user";
const UNLISTABLE = "unlistable";

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const refused = (code: string) =>
    Object.assign(new Error(`${code} (test)`), { code });
  return {
    ...real,
    chmod: async (path: Parameters<typeof real.chmod>[0], mode: number) => {
      if (String(path).endsWith(LOCKED)) throw refused("EPERM");
      if (String(path).endsWith(LOCKED_DATA)) throw refused("EPERM");
      return real.chmod(path, mode);
    },
    readdir: (async (path: string, options?: unknown) => {
      if (String(path).endsWith(UNLISTABLE)) throw refused("EACCES");
      return real.readdir(path, options as never);
    }) as typeof real.readdir,
  };
});

const MODES_WARNING =
  "some snapshot or backup files could not be made owner-only";
const LINK_WARNING =
  "snapshot or backup folder is a symbolic link: its modes were not tightened";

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
  const folder = await tempDir("dialwarden-modes-start-");
  folders.push(folder);
  return folder;
}

/** Starts an app on the data folder; its log lines, parsed. */
async function start(dataDir: string): Promise<Record<string, unknown>[]> {
  const lines: string[] = [];
  const logStream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(chunk.toString("utf8"));
      done();
    },
  });
  current = await testApp({
    logStream,
    extraEnv: { DATA_DIR: dataDir, LOG_LEVEL: "warn" },
  });
  const health = await current.app.inject({ method: "GET", url: "/healthz" });
  expect(health.statusCode).toBe(200);
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("the start-up tighten pass (L12)", () => {
  it("logs paths it cannot change or list, and starts anyway", async () => {
    const dataDir = await scratch();
    const blobDir = join(dataDir, "snapshots", "ab");
    const unlistable = join(dataDir, "backups", UNLISTABLE);
    await mkdir(blobDir, { recursive: true });
    await mkdir(unlistable, { recursive: true });
    const locked = join(blobDir, LOCKED);
    const other = join(blobDir, `${"ab".repeat(32)}.gz`);
    await writeFile(locked, "x", { mode: 0o644 });
    await writeFile(other, "y", { mode: 0o644 });

    const entries = await start(dataDir);
    expect((await lstat(other)).mode & 0o7777).toBe(0o600);
    const warnings = entries.filter((entry) => entry.msg === MODES_WARNING);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.paths).toEqual([
      { path: locked, reason: "EPERM" },
      { path: unlistable, reason: "EACCES" },
    ]);
  });

  it("warns about a backups folder that is a symbolic link (T5)", async () => {
    const dataDir = await scratch();
    const elsewhere = await scratch();
    await writeFile(join(elsewhere, "manifest.json"), "{}", { mode: 0o644 });
    await symlink(elsewhere, join(dataDir, "backups"));

    const entries = await start(dataDir);
    const warnings = entries.filter((entry) => entry.msg === LINK_WARNING);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.folder).toBe(join(dataDir, "backups"));
    expect((await lstat(join(elsewhere, "manifest.json"))).mode & 0o7777).toBe(
      0o644,
    );
  });

  it("warns about a data folder it cannot make 0700 and starts anyway (X5 T1)", async () => {
    const dataDir = join(await scratch(), LOCKED_DATA);
    await mkdir(dataDir, { recursive: true });
    // node:fs is not mocked: the test itself may change the mode.
    chmodSync(dataDir, 0o750);
    const entries = await start(dataDir);
    const warnings = entries.filter(
      (entry) =>
        entry.msg === "some data folder files could not be made owner-only",
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.paths).toEqual([{ path: dataDir, reason: "EPERM" }]);
    expect((await lstat(dataDir)).mode & 0o7777).toBe(0o750);
  });
});
