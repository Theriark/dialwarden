// Owner-only modes for what the app keeps of the game files (L12 step 1):
// the snapshot blobs and the backups hold every saved version of every
// config file, passwords included, and are not encrypted yet (item 558).
// Folders are 0700 and files 0600, whatever the process umask, and a pass at
// start-up tightens what an older version wrote 0750 and 0640.
import type { Dirent } from "node:fs";
import { chmod, lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

/* eslint-disable security/detect-non-literal-fs-filename -- paths under the data folder only */

export const PRIVATE_DIR_MODE = 0o700;
export const PRIVATE_FILE_MODE = 0o600;

/** Sets a file to 0600 (mode options are reduced by the umask, chmod is not). */
export async function privateFile(path: string): Promise<void> {
  await chmod(path, PRIVATE_FILE_MODE);
}

/** Sets a folder to 0700. */
export async function privateDir(path: string): Promise<void> {
  await chmod(path, PRIVATE_DIR_MODE);
}

export interface TightenResult {
  /** Files and folders whose mode was changed. */
  changed: number;
  /** True when root itself is a symbolic link: nothing under it is changed. */
  skippedLink: boolean;
  /** Paths that could not be read or changed, with the error code. */
  failed: { path: string; reason: string }[];
}

/** The file system calls of the pass (tests replace them). */
export interface TightenOps {
  chmod: (path: string, mode: number) => Promise<void>;
  readdir: (path: string) => Promise<Dirent[]>;
}

const REAL_OPS: TightenOps = {
  chmod,
  readdir: (path) => readdir(path, { withFileTypes: true }),
};

const reasonOf = (error: unknown): string =>
  (error as NodeJS.ErrnoException).code ??
  (error instanceof Error ? error.message : String(error));

/**
 * Walks a folder and gives every folder 0700 and every regular file 0600.
 * Symbolic links are neither followed nor changed. A missing folder is fine.
 * A path that cannot be read or changed (for example a file another user
 * owns) never stops the pass: it is listed in failed and the walk goes on,
 * so a volume quirk cannot keep the app from starting.
 */
export async function tightenTree(
  root: string,
  replaced: Partial<TightenOps> = {},
): Promise<TightenResult> {
  const ops = { ...REAL_OPS, ...replaced };
  const result: TightenResult = { changed: 0, skippedLink: false, failed: [] };
  const fail = (path: string, error: unknown) =>
    result.failed.push({ path, reason: reasonOf(error) });
  let info;
  try {
    info = await lstat(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") fail(root, error);
    return result;
  }
  if (info.isSymbolicLink()) return { ...result, skippedLink: true };
  if (!info.isDirectory()) return result;
  const tighten = async (path: string, want: number) => {
    try {
      if (((await lstat(path)).mode & 0o7777) === want) return;
      await ops.chmod(path, want);
      result.changed += 1;
    } catch (error) {
      fail(path, error);
    }
  };
  const pending = [root];
  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    await tighten(dir, PRIVATE_DIR_MODE);
    let entries;
    try {
      entries = await ops.readdir(dir);
    } catch (error) {
      fail(dir, error);
      continue;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        pending.push(path);
      } else if (entry.isFile()) {
        await tighten(path, PRIVATE_FILE_MODE);
      }
    }
  }
  return result;
}

/**
 * Gives each path that exists its mode (X5: the data folder 0700, the live
 * database and its -wal, -shm and lock files 0600). A missing path is
 * skipped; one that cannot be changed is listed in failed, never thrown.
 */
export async function tightenPaths(
  paths: readonly { path: string; mode: number }[],
  replaced: Partial<TightenOps> = {},
): Promise<TightenResult> {
  const ops = { ...REAL_OPS, ...replaced };
  const result: TightenResult = { changed: 0, skippedLink: false, failed: [] };
  for (const { path, mode } of paths) {
    try {
      const info = await lstat(path);
      if (info.isSymbolicLink()) continue;
      if ((info.mode & 0o7777) === mode) continue;
      await ops.chmod(path, mode);
      result.changed += 1;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      result.failed.push({ path, reason: reasonOf(error) });
    }
  }
  return result;
}
