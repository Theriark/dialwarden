// Import of an app backup export (it-input-1 3.1). Only on an empty instance,
// during first run: no user exists yet. One import runs at a time. The upload
// goes to a staging folder in the data folder, is decrypted, unpacked and
// verified, then replaces the empty database while the API answers 503. When
// the export came from an instance with another APP_SECRET_KEY, its encrypted
// columns are re-encrypted with this instance's key first; this instance's key
// never changes. Sessions in the export are dropped: nobody is signed in after
// an import.
import { createWriteStream } from "node:fs";
import { copyFile, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import Database from "better-sqlite3";
import {
  createAead,
  ENCRYPTED_COLUMNS,
  KeyMismatchError,
  type Aead,
} from "../crypto/aead.js";
import { rekeyAuditChain } from "../audit/rekey.js";
import { CONTROL_PASSWORD_CONTEXT } from "../control/control.js";
import { MIGRATIONS } from "../db/migrations.js";
import { DB_FILE } from "../db/store.js";
import type { AppContext } from "../http/context.js";
import { ApiError } from "../http/errors.js";
import {
  ArchiveError,
  byteLimit,
  importArchive,
  MAX_ARCHIVE_BYTES,
} from "./archive.js";
import { CLIENT_SECRET_CONTEXT, OIDC_SETTING } from "../oidc/service.js";
import { readManifest, verifyBackup } from "./engine.js";
import { PRIVATE_DIR_MODE, privateFile } from "./private-modes.js";

/* eslint-disable security/detect-non-literal-fs-filename -- staging folder inside the data folder and names from a verified manifest */

const HEX64 = /^[0-9a-f]{64}$/;
const TABLE_SQL = "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?";
const DB_SUFFIXES = ["", "-wal", "-shm"];
const ASIDE = ".before-import";

/**
 * Re-encrypts the secrets kept inside JSON (L13): the OIDC client secret in
 * the oidc.settings setting and each probe override's passwordEnc in
 * server_hooks.overrides. Returns how many values changed.
 */
function reencryptJson(db: Database.Database, from: Aead, to: Aead): number {
  let changed = 0;
  if (db.prepare(TABLE_SQL).get("settings") !== undefined) {
    const row = db
      .prepare("SELECT value FROM settings WHERE key = ?")
      .get(OIDC_SETTING) as { value: string } | undefined;
    if (row !== undefined) {
      const oidc = JSON.parse(row.value) as { clientSecretEnc?: unknown };
      if (typeof oidc.clientSecretEnc === "string") {
        const plain = from.decrypt(oidc.clientSecretEnc, CLIENT_SECRET_CONTEXT);
        oidc.clientSecretEnc = to.encrypt(plain, CLIENT_SECRET_CONTEXT);
        db.prepare("UPDATE settings SET value = ? WHERE key = ?").run(
          JSON.stringify(oidc),
          OIDC_SETTING,
        );
        changed += 1;
      }
    }
  }
  if (db.prepare(TABLE_SQL).get("server_hooks") !== undefined) {
    const rows = db
      .prepare("SELECT rowid AS id, overrides FROM server_hooks")
      .all() as { id: number; overrides: string }[];
    const update = db.prepare(
      "UPDATE server_hooks SET overrides = ? WHERE rowid = ?",
    );
    for (const row of rows) {
      const overrides = JSON.parse(row.overrides) as Record<
        string,
        { passwordEnc?: unknown }
      >;
      let touched = false;
      for (const override of Object.values(overrides)) {
        if (typeof override.passwordEnc !== "string") continue;
        const plain = from.decrypt(
          override.passwordEnc,
          CONTROL_PASSWORD_CONTEXT,
        );
        override.passwordEnc = to.encrypt(plain, CONTROL_PASSWORD_CONTEXT);
        changed += 1;
        touched = true;
      }
      if (touched) update.run(JSON.stringify(overrides), row.id);
    }
  }
  return changed;
}

/**
 * Re-encrypts every registered column, and the secrets kept inside JSON,
 * from one key to another.
 */
export function reencrypt(path: string, from: Aead, to: Aead): number {
  const db = new Database(path);
  let changed = 0;
  try {
    db.transaction(() => {
      changed += reencryptJson(db, from, to);
      for (const entry of ENCRYPTED_COLUMNS) {
        if (db.prepare(TABLE_SQL).get(entry.table) === undefined) {
          continue;
        }
        // Table and column names come from ENCRYPTED_COLUMNS, never input.
        const column = `"${entry.column}"`;
        const table = `"${entry.table}"`;
        const select = db.prepare(
          `SELECT rowid AS id, ${column} AS v FROM ${table} WHERE ${column} IS NOT NULL`,
        );
        const update = db.prepare(
          `UPDATE ${table} SET ${column} = ? WHERE rowid = ?`,
        );
        for (const row of select.all() as { id: number; v: string }[]) {
          const plain = from.decrypt(row.v, entry.context);
          update.run(to.encrypt(plain, entry.context), row.id);
          changed += 1;
        }
      }
    })();
  } finally {
    db.close();
  }
  return changed;
}

/** Deletes the sessions of an imported database (nobody stays signed in). */
export function dropSessions(path: string): void {
  const db = new Database(path);
  try {
    if (db.prepare(TABLE_SQL).get("sessions") !== undefined) {
      db.prepare("DELETE FROM sessions").run();
    }
  } finally {
    db.close();
  }
}

export interface ImportResult {
  /** createdAt of the imported backup. */
  createdAt: string;
  /** Encrypted values moved to this instance's key. */
  reencrypted: number;
}

const importFailed = (reason: string) =>
  new ApiError(422, "import_failed", { reason });

export async function importFirstRun(
  ctx: AppContext,
  body: Readable,
  passphrase: string,
): Promise<ImportResult> {
  if (!ctx.auth.setupRequired()) {
    throw new ApiError(409, "setup_done");
  }
  if (ctx.importing || ctx.maintenance) {
    throw new ApiError(409, "import_running");
  }
  ctx.importing = true;
  try {
    return await runImport(ctx, body, passphrase);
  } finally {
    ctx.importing = false;
  }
}

async function runImport(
  ctx: AppContext,
  body: Readable,
  passphrase: string,
): Promise<ImportResult> {
  const dataDir = ctx.store.dataDir;
  const staging = await mkdtemp(join(dataDir, ".import-"));
  try {
    const upload = join(staging, "upload.dwbx");
    let appKeyHex: string | null;
    try {
      await pipeline(
        body,
        byteLimit(MAX_ARCHIVE_BYTES),
        createWriteStream(upload, { mode: 0o600 }),
      );
      ({ appKeyHex } = await importArchive(upload, passphrase, staging, {
        removeSource: true,
      }));
    } catch (error) {
      if (error instanceof ArchiveError) {
        throw importFailed(error.message);
      }
      throw error;
    }
    const folder = join(staging, "backup");
    const report = await verifyBackup(folder);
    if (!report.ok) {
      const failed = report.checks.filter((check) => !check.ok);
      const checks = failed.map((check) => check.name);
      throw new ApiError(422, "import_failed", { reason: "verify", checks });
    }
    const manifest = await readManifest(folder);
    // An export from a newer build has a migration this build cannot run.
    const known = MIGRATIONS.some((m) => m.id === manifest.migrationId);
    if (!known) {
      throw importFailed("the export comes from a newer Dialwarden version");
    }
    const imported = join(folder, DB_FILE);
    dropSessions(imported);
    let reencrypted = 0;
    if (appKeyHex !== null && HEX64.test(appKeyHex)) {
      const old = createAead(Buffer.from(appKeyHex, "hex"));
      if (old.kid !== ctx.aead.kid) {
        try {
          reencrypted = reencrypt(imported, old, ctx.aead);
          rekeyImportedAudit(imported, {
            from: { key: Buffer.from(appKeyHex, "hex"), kid: old.kid },
            to: { key: ctx.appKey.key, kid: ctx.aead.kid },
            at: new Date().toISOString(),
          });
        } catch (error) {
          if (error instanceof KeyMismatchError) {
            throw importFailed("a value is encrypted with an unknown key");
          }
          throw error;
        }
      }
    }
    await swapDatabase(ctx, folder, manifest.blobs);
    return { createdAt: manifest.createdAt, reencrypted };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** Re-keys the audit chain of the imported database file (L13). */
function rekeyImportedAudit(
  path: string,
  input: Parameters<typeof rekeyAuditChain>[1],
): void {
  const db = new Database(path);
  try {
    rekeyAuditChain(db, input);
  } finally {
    db.close();
  }
}

/** Moves the database files to NAME.before-import (or back with back). */
async function moveAside(dataDir: string, back = false): Promise<void> {
  for (const suffix of DB_SUFFIXES) {
    const live = join(dataDir, `${DB_FILE}${suffix}`);
    const aside = `${live}${ASIDE}`;
    try {
      await (back ? rename(aside, live) : rename(live, aside));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  }
}

async function removeDatabase(dataDir: string, suffix = ""): Promise<void> {
  for (const name of DB_SUFFIXES) {
    await rm(join(dataDir, `${DB_FILE}${name}${suffix}`), { force: true });
  }
}

/**
 * Puts the imported database in place. The empty database is moved aside, not
 * deleted, and comes back when the imported one does not open, so a failed
 * import never leaves the instance without a working database.
 */
async function swapDatabase(
  ctx: AppContext,
  folder: string,
  blobs: { path: string }[],
): Promise<void> {
  const dataDir = ctx.store.dataDir;
  ctx.maintenance = true;
  try {
    if (!ctx.auth.setupRequired()) {
      throw new ApiError(409, "setup_done");
    }
    ctx.store.close();
    await removeDatabase(dataDir, ASIDE);
    await moveAside(dataDir);
    try {
      await copyFile(join(folder, DB_FILE), join(dataDir, DB_FILE));
      for (const blob of blobs) {
        const parts = blob.path.split("/");
        await mkdir(join(dataDir, ...parts.slice(0, -1)), {
          recursive: true,
          mode: PRIVATE_DIR_MODE,
        });
        await copyFile(join(folder, ...parts), join(dataDir, ...parts));
        await privateFile(join(dataDir, ...parts));
      }
      await ctx.store.open();
    } catch (error) {
      ctx.store.close();
      await removeDatabase(dataDir);
      await moveAside(dataDir, true);
      await ctx.store.open();
      if (error instanceof ApiError) {
        throw error;
      }
      throw importFailed("the imported database does not open");
    }
    await removeDatabase(dataDir, ASIDE);
  } finally {
    try {
      if (!ctx.store.isOpen) {
        await ctx.store.open();
      }
      ctx.licences.reload();
      // The channels of the imported database reach the dispatcher now, not
      // at the next restart (P9-B).
      ctx.channels.reload();
    } finally {
      ctx.maintenance = false;
    }
  }
}
