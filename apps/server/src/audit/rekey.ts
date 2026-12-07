// The audit chain across an import from another key (L13). The chain's HMAC
// key is derived from APP_SECRET_KEY, so rows signed on the old instance fail
// on the new one. At import the chain is first verified with the old key:
// - it verifies: every row, the head and the base are signed again with the
//   new key, and an audit.rekey checkpoint row records the move;
// - it does not: nothing is re-signed; an audit.rekey_unverified checkpoint
//   row records the failed check, the head is anchored at it, and a signed
//   audit.import_broken marker keeps the first broken row, the reason and the
//   checkpoint id. Verify reports the import's break from then on, after it
//   has checked the rows from the checkpoint on with the new key.
// Runs on the imported database file before it replaces the live one.
import type Database from "better-sqlite3";
import {
  auditChainKey,
  BASE_KEY,
  canonical,
  chainMac,
  HEAD_KEY,
  IMPORT_BROKEN_KEY,
  linkMac,
  parseLink,
  verifyChain,
  type AuditRow,
  type Verification,
} from "./service.js";

const TABLE_SQL = "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?";

export interface RekeyInput {
  /** The app key of the exporting instance, and its key id. */
  from: { key: Buffer; kid: string };
  /** This instance's app key, and its key id. */
  to: { key: Buffer; kid: string };
  /** The time of the checkpoint row. */
  at: string;
}

export interface RekeyResult {
  /** The verification of the imported chain with the old key. */
  verified: Verification;
  /** The rows signed again (0 when the chain did not verify). */
  resigned: number;
  /** The id of the audit.rekey checkpoint row. */
  checkpointId: number;
}

function readSetting(db: Database.Database, key: string): unknown {
  const row = db
    .prepare("SELECT value FROM settings WHERE key = ?")
    .get(key) as { value: string } | undefined;
  if (row === undefined) return undefined;
  try {
    return JSON.parse(row.value) as unknown;
  } catch {
    return undefined;
  }
}

function writeSetting(db: Database.Database, key: string, value: object) {
  db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(key, JSON.stringify(value));
}

/** Re-keys the audit chain of an imported database; null without a log. */
export function rekeyAuditChain(
  db: Database.Database,
  input: RekeyInput,
): RekeyResult | null {
  if (db.prepare(TABLE_SQL).get("audit_events") === undefined) return null;
  if (db.prepare(TABLE_SQL).get("settings") === undefined) return null;
  const oldKey = auditChainKey(input.from.key);
  const newKey = auditChainKey(input.to.key);
  return db.transaction((): RekeyResult => {
    const rows = (
      db
        .prepare(
          `SELECT id, at, actor_id AS actorId, action, target_type AS targetType,
             target_id AS targetId, server_id AS serverId, data, ip,
             prev_hash AS prevHash, hash
           FROM audit_events ORDER BY id`,
        )
        .all() as AuditRow[]
    ).map((row) => ({ ...row }));
    const base = readSetting(db, BASE_KEY);
    const verified = verifyChain(
      rows,
      {
        base,
        head: readSetting(db, HEAD_KEY),
        importBroken: readSetting(db, IMPORT_BROKEN_KEY),
      },
      oldKey,
    );
    const update = db.prepare(
      "UPDATE audit_events SET prev_hash = ?, hash = ? WHERE id = ?",
    );
    let resigned = 0;
    let prev: { id: number; hash: string };
    if (verified.valid) {
      // The base keeps the hash of the last removed row: only its MAC changes.
      const kept = parseLink(base);
      if (kept !== null) {
        const link = { id: kept.id, hash: kept.hash };
        writeSetting(db, BASE_KEY, {
          ...link,
          mac: linkMac(newKey, BASE_KEY, link),
        });
      }
      prev = kept ?? { id: 0, hash: "0".repeat(64) };
      for (const row of rows) {
        const prevHash = prev.hash;
        const hash = chainMac(newKey, canonical({ ...row, prevHash }));
        update.run(prevHash, hash, row.id);
        prev = { id: row.id, hash };
        resigned += 1;
      }
    } else {
      const newest = rows.at(-1);
      prev = newest ?? { id: 0, hash: "0".repeat(64) };
    }
    const data = verified.valid
      ? { fromKid: input.from.kid, rows: resigned, toKid: input.to.kid }
      : {
          firstBrokenId: verified.firstBrokenId,
          fromKid: input.from.kid,
          reason: verified.reason,
          rows: rows.length,
          toKid: input.to.kid,
        };
    const checkpoint = {
      id: prev.id + 1,
      at: input.at,
      actorId: "system",
      action: verified.valid ? "audit.rekey" : "audit.rekey_unverified",
      targetType: null,
      targetId: null,
      serverId: null,
      data: JSON.stringify(data),
      prevHash: prev.hash,
    };
    const hash = chainMac(newKey, canonical(checkpoint));
    db.prepare(
      `INSERT INTO audit_events
         (id, at, actor_id, action, target_type, target_id, server_id, data, ip, prev_hash, hash)
       VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, NULL, ?, ?)`,
    ).run(
      checkpoint.id,
      checkpoint.at,
      checkpoint.actorId,
      checkpoint.action,
      checkpoint.data,
      checkpoint.prevHash,
      hash,
    );
    const head = { id: checkpoint.id, hash };
    writeSetting(db, HEAD_KEY, {
      ...head,
      mac: linkMac(newKey, HEAD_KEY, head),
    });
    if (!verified.valid) {
      const marker = {
        firstBrokenId: verified.firstBrokenId,
        reason: verified.reason,
        checkpointId: checkpoint.id,
      };
      writeSetting(db, IMPORT_BROKEN_KEY, {
        ...marker,
        mac: linkMac(newKey, IMPORT_BROKEN_KEY, marker),
      });
    }
    return { verified, resigned, checkpointId: checkpoint.id };
  })();
}
