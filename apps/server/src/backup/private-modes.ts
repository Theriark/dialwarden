// Owner-only modes for what the app keeps of the game files (L12 step 1):
// the snapshot blobs and the backups hold every saved version of every
// config file, passwords included, and are not encrypted yet (item 558).
// Folders are 0700 and files 0600, whatever the process umask, and a pass at
// start-up tightens what an older version wrote 0750 and 0640.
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
}

/**
 * Walks a folder and gives every folder 0700 and every regular file 0600.
 * Symbolic links are neither followed nor changed. A missing folder is fine.
 */
export async function tightenTree(root: string): Promise<TightenResult> {
  const result: TightenResult = { changed: 0 };
  let info;
  try {
    info = await lstat(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return result;
    throw error;
  }
  if (!info.isDirectory()) return result;
  const pending = [root];
  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    const mode = (await lstat(dir)).mode & 0o7777;
    if (mode !== PRIVATE_DIR_MODE) {
      await privateDir(dir);
      result.changed += 1;
    }
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        pending.push(path);
      } else if (entry.isFile()) {
        if (((await lstat(path)).mode & 0o7777) !== PRIVATE_FILE_MODE) {
          await privateFile(path);
          result.changed += 1;
        }
      }
    }
  }
  return result;
}
