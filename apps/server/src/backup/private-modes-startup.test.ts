// L12 start-up pass (Delivery, 7 Dec): a snapshot or backup file the app
// cannot make owner-only (for example EPERM on a file another user owns)
// never stops the start. The app starts, tightens the rest, and logs one
// warning naming each path and the reason.
/* eslint-disable security/detect-non-literal-fs-filename -- test folders under the system temporary folder */
import { lstat, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tempDir, testApp, type TestApp } from "../../test/helpers.js";

const LOCKED = "locked-by-another-user.gz";

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    chmod: async (path: Parameters<typeof real.chmod>[0], mode: number) => {
      if (String(path).endsWith(LOCKED)) {
        throw Object.assign(new Error("operation not permitted"), {
          code: "EPERM",
        });
      }
      return real.chmod(path, mode);
    },
  };
});

let current: TestApp | undefined;
let dataDir: string | undefined;

afterEach(async () => {
  await current?.close();
  current = undefined;
  if (dataDir !== undefined)
    await rm(dataDir, { recursive: true, force: true });
  dataDir = undefined;
});

describe("the start-up tighten pass (L12)", () => {
  it("logs a path it cannot change and starts anyway", async () => {
    dataDir = await tempDir("dialwarden-modes-start-");
    const blobDir = join(dataDir, "snapshots", "ab");
    await mkdir(blobDir, { recursive: true });
    const locked = join(blobDir, LOCKED);
    const other = join(blobDir, `${"ab".repeat(32)}.gz`);
    await writeFile(locked, "x", { mode: 0o644 });
    await writeFile(other, "y", { mode: 0o644 });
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
    expect((await lstat(other)).mode & 0o7777).toBe(0o600);
    const warnings = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter(
        (entry) =>
          entry.msg ===
          "some snapshot or backup files could not be made owner-only",
      );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.paths).toEqual([{ path: locked, reason: "EPERM" }]);
  });
});
