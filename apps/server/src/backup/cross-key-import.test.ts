// L13: an export imported into an instance with another APP_SECRET_KEY. The
// secrets kept inside JSON (the OIDC client secret in oidc.settings and the
// probe override passwords in server_hooks.overrides) are re-encrypted with
// the new key, no value of the old key is left, and the audit chain is
// verified with the old key, signed again and marked by one audit.rekey
// checkpoint. A row tampered with before the export is still reported.
import { customerLicence } from "@dialwarden/entitlement/testing";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  headersOf,
  setupHeaders,
  setupOwner,
  tempDir,
  testApp,
  type Credentials,
  type SignedIn,
  type TestApp,
} from "../../test/helpers.js";
import { addServer, apiOf, palworldFolder } from "../../test/servers.js";
import { IMPORT_BROKEN_KEY } from "../audit/service.js";
import {
  decryptControlPassword,
  encryptControlPassword,
} from "../control/control.js";
import { CLIENT_SECRET_CONTEXT, OIDC_SETTING } from "../oidc/service.js";

const PASSPHRASE = "synthetic-passphrase-l13";
const OIDC_SECRET = "synthetic-oidc-client-secret-l13";
const PROBE_SECRET = "synthetic-probe-password-l13";
/** A second override on the same server, and the second server's. */
const SECOND_PROBE_SECRET = "secondprobemarker";
const OTHER_SERVER_SECRET = "otherservermarker";

const open: TestApp[] = [];

afterEach(async () => {
  for (const instance of open.splice(0)) await instance.close();
});

async function instance(): Promise<TestApp> {
  const made = await testApp();
  open.push(made);
  return made;
}

/** Instance A: an owner, Paid, a server with a probe password, OIDC; with
 * full, also a second override and a second server (T1). */
async function exporter(full = false): Promise<{
  a: TestApp;
  owner: SignedIn & Credentials;
}> {
  const a = await instance();
  const { app } = a;
  const owner = await setupOwner(app);
  const licence = await app.inject({
    method: "PUT",
    url: "/api/v1/licence",
    headers: headersOf(owner),
    payload: { token: customerLicence() },
  });
  expect(licence.statusCode).toBe(200);
  const root = await palworldFolder(await tempDir("dialwarden-l13-"), "a");
  const slug = await addServer(apiOf(app, owner), "demo-a", root);
  const hooks = await app.inject({
    method: "PUT",
    url: `/api/v1/servers/${slug}/hooks`,
    headers: headersOf(owner),
    payload: {
      probes: { palworldRest: { host: "127.0.0.1", password: PROBE_SECRET } },
    },
  });
  expect(hooks.statusCode, hooks.body).toBe(200);
  // Only the re-encryption test needs these (they cost a server and two
  // more requests under a loaded full-suite run).
  if (full) {
    // T1: a second override with a password on the same server. No pack has
    // two password probes, and the re-encryption does not read the kind, so
    // it is written as the hook service stores one (A's key, its context).
    const row = app.ctx.store.sqlite
      .prepare("SELECT overrides FROM server_hooks WHERE server_id = ?")
      .get(slug) as { overrides: string };
    const overrides = JSON.parse(row.overrides) as Record<string, object>;
    overrides.a2s = {
      host: "127.0.0.1",
      passwordEnc: encryptControlPassword(app.ctx.aead, SECOND_PROBE_SECRET),
    };
    app.ctx.store.sqlite
      .prepare("UPDATE server_hooks SET overrides = ? WHERE server_id = ?")
      .run(JSON.stringify(overrides), slug);
    // And a second server with its own probe password.
    const rootB = await palworldFolder(await tempDir("dialwarden-l13-"), "b");
    const slugB = await addServer(apiOf(app, owner), "demo-b", rootB);
    const hooksB = await app.inject({
      method: "PUT",
      url: `/api/v1/servers/${slugB}/hooks`,
      headers: headersOf(owner),
      payload: {
        probes: {
          palworldRest: { host: "127.0.0.1", password: OTHER_SERVER_SECRET },
        },
      },
    });
    expect(hooksB.statusCode, hooksB.body).toBe(200);
  }
  // The OIDC settings as the service stores them (discovery needs a network).
  app.ctx.settings.set(OIDC_SETTING, {
    enabled: false,
    issuer: "https://id.example.test",
    clientId: "dialwarden",
    clientSecretEnc: app.ctx.aead.encrypt(OIDC_SECRET, CLIENT_SECRET_CONTEXT),
    scope: "openid email profile",
    groupsClaim: "groups",
    roleMapping: {},
    allowPrivateNetwork: false,
    algorithm: "RS256",
    metadata: {},
  });
  expect(app.ctx.audit.verify()).toMatchObject({ valid: true });
  return { a, owner };
}

async function exportOf(app: FastifyInstance, owner: SignedIn) {
  const exported = await app.inject({
    method: "POST",
    url: "/api/v1/system/backup-export",
    headers: headersOf(owner),
    payload: { passphrase: PASSPHRASE },
  });
  expect(exported.statusCode).toBe(200);
  return exported.rawPayload;
}

async function importInto(app: FastifyInstance, archive: Buffer) {
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/setup/import",
    headers: {
      ...setupHeaders(app),
      "content-type": "application/octet-stream",
      "x-dialwarden-passphrase": PASSPHRASE,
    },
    payload: archive,
  });
  expect(response.statusCode, response.body).toBe(200);
}

/** Every text cell of every table, for the search of old ciphertext. */
function allText(app: FastifyInstance): string[] {
  const sqlite = app.ctx.store.sqlite;
  const tables = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as { name: string }[];
  const out: string[] = [];
  for (const { name } of tables) {
    const quoted = `"${name.replace(/"/g, '""')}"`;
    for (const row of sqlite.prepare(`SELECT * FROM ${quoted}`).all()) {
      for (const value of Object.values(row as Record<string, unknown>)) {
        if (typeof value === "string") out.push(value);
      }
    }
  }
  return out;
}

const actionsOf = (app: FastifyInstance) =>
  (
    app.ctx.store.sqlite
      .prepare("SELECT action FROM audit_events ORDER BY id")
      .all() as { action: string }[]
  ).map((row) => row.action);

describe("cross-key import (L13)", () => {
  it("re-encrypts the JSON secrets and re-keys the audit chain", async () => {
    const { a, owner } = await exporter(true);
    const oldKid = a.app.ctx.aead.kid;
    const rowsBefore = actionsOf(a.app).length;
    const archive = await exportOf(a.app, owner);

    const b = await instance();
    expect(b.app.ctx.aead.kid).not.toBe(oldKid);
    await importInto(b.app, archive);
    const ctx = b.app.ctx;

    const oidc = ctx.settings.get(OIDC_SETTING) as { clientSecretEnc: string };
    expect(
      ctx.aead.decryptText(oidc.clientSecretEnc, CLIENT_SECRET_CONTEXT),
    ).toBe(OIDC_SECRET);
    // T1: every override of every server, not only the first one.
    const passwordOf = (serverId: string, kind: string) => {
      const enc = ctx.hooks.overrides(serverId).get(kind)?.passwordEnc;
      expect(enc, `${serverId} ${kind}`).toBeDefined();
      return decryptControlPassword(ctx.aead, enc ?? "");
    };
    const ids = new Map(ctx.servers.list().map((item) => [item.name, item.id]));
    const demoA = ids.get("demo-a") ?? "";
    const demoB = ids.get("demo-b") ?? "";
    expect(passwordOf(demoA, "palworldRest")).toBe(PROBE_SECRET);
    expect(passwordOf(demoA, "a2s")).toBe(SECOND_PROBE_SECRET);
    expect(passwordOf(demoB, "palworldRest")).toBe(OTHER_SERVER_SECRET);

    // No value encrypted with key A is left anywhere.
    const oldValues = allText(b.app).filter((text) =>
      text.includes(`dwenc1.${oldKid}.`),
    );
    expect(oldValues).toEqual([]);

    // The chain verifies with key B: the imported rows and one checkpoint.
    const actions = actionsOf(b.app);
    expect(actions.filter((action) => action === "audit.rekey")).toHaveLength(
      1,
    );
    // Right after the imported rows; the import request is recorded next.
    expect(actions.indexOf("audit.rekey")).toBe(rowsBefore);
    expect(actions.slice(rowsBefore + 1)).toEqual([
      "POST /api/v1/setup/import",
    ]);
    expect(ctx.audit.verify()).toMatchObject({
      valid: true,
      count: rowsBefore + 2,
    });
    expect(ctx.settings.get(IMPORT_BROKEN_KEY)).toBeUndefined();
    const checkpoint = ctx.store.sqlite
      .prepare("SELECT data FROM audit_events WHERE action = 'audit.rekey'")
      .get() as { data: string };
    expect(JSON.parse(checkpoint.data)).toEqual({
      fromKid: oldKid,
      rows: rowsBefore,
      toKid: ctx.aead.kid,
    });

    // New events keep the chain valid on B.
    const login = await b.app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email: owner.email, password: owner.password },
    });
    expect(login.statusCode).toBe(200);
    expect(ctx.audit.verify()).toMatchObject({ valid: true });
    expect(actionsOf(b.app).length).toBeGreaterThan(rowsBefore + 2);
  });

  it("still reports a row tampered with before the export", async () => {
    const { a, owner } = await exporter();
    a.app.ctx.store.sqlite
      .prepare("UPDATE audit_events SET data = ? WHERE id = 2")
      .run('{"tampered":true}');
    expect(a.app.ctx.audit.verify()).toMatchObject({
      valid: false,
      firstBrokenId: 2,
      reason: "hash_mismatch",
    });
    const archive = await exportOf(a.app, owner);

    const c = await instance();
    await importInto(c.app, archive);
    const ctx = c.app.ctx;
    expect(ctx.audit.verify()).toMatchObject({
      valid: false,
      firstBrokenId: 2,
      reason: "hash_mismatch",
    });
    const checkpoint = ctx.store.sqlite
      .prepare("SELECT id, data FROM audit_events WHERE action = ?")
      .all("audit.rekey_unverified") as { id: number; data: string }[];
    expect(checkpoint).toHaveLength(1);
    expect(JSON.parse(checkpoint[0]?.data ?? "{}")).toMatchObject({
      firstBrokenId: 2,
      reason: "hash_mismatch",
    });
    // Still reported after more events, and the secrets were re-encrypted.
    await c.app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email: owner.email, password: owner.password },
    });
    expect(ctx.audit.verify()).toMatchObject({
      valid: false,
      firstBrokenId: 2,
    });
    const oidc = ctx.settings.get(OIDC_SETTING) as { clientSecretEnc: string };
    expect(
      ctx.aead.decryptText(oidc.clientSecretEnc, CLIENT_SECRET_CONTEXT),
    ).toBe(OIDC_SECRET);
  });

  /** C after importing an export whose row 2 was tampered with on A. */
  async function brokenImport() {
    const { a, owner } = await exporter();
    a.app.ctx.store.sqlite
      .prepare("UPDATE audit_events SET data = ? WHERE id = 2")
      .run('{"tampered":true}');
    const archive = await exportOf(a.app, owner);
    const c = await instance();
    await importInto(c.app, archive);
    // Events after the import, signed with C's key.
    // One event after the import's own (checkpoint, import, sign-in).
    for (let i = 0; i < 1; i += 1) {
      const login = await c.app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: owner.email, password: owner.password },
      });
      expect(login.statusCode).toBe(200);
    }
    const sqlite = c.app.ctx.store.sqlite;
    const checkpointId = (
      sqlite
        .prepare("SELECT id FROM audit_events WHERE action = ?")
        .get("audit.rekey_unverified") as { id: number }
    ).id;
    const newest = (
      sqlite.prepare("SELECT max(id) AS id FROM audit_events").get() as {
        id: number;
      }
    ).id;
    expect(newest).toBeGreaterThan(checkpointId + 1);
    return { c, checkpointId, newest };
  }

  it("reports a row changed after a broken import at its id (F1)", async () => {
    const { c, checkpointId } = await brokenImport();
    const changed = checkpointId + 1;
    c.app.ctx.store.sqlite
      .prepare("UPDATE audit_events SET action = 'nothing' WHERE id = ?")
      .run(changed);
    expect(c.app.ctx.audit.verify()).toMatchObject({
      valid: false,
      firstBrokenId: changed,
      reason: "hash_mismatch",
    });
  });

  it("reports the newest row deleted after a broken import (F1)", async () => {
    const { c, newest } = await brokenImport();
    c.app.ctx.store.sqlite
      .prepare("DELETE FROM audit_events WHERE id = ?")
      .run(newest);
    expect(c.app.ctx.audit.verify()).toMatchObject({
      valid: false,
      reason: "head_mismatch",
    });
  });

  it("refuses a forged or unsigned import marker (F1)", async () => {
    const plain = await instance();
    await setupOwner(plain.app);
    const ctx = plain.app.ctx;
    expect(ctx.audit.verify()).toMatchObject({ valid: true });
    const forged = {
      firstBrokenId: 1,
      reason: "hash_mismatch",
      checkpointId: 1,
      mac: "00".repeat(32),
    };
    for (const marker of [forged, { ...forged, mac: undefined }, {}]) {
      ctx.settings.set(IMPORT_BROKEN_KEY, marker);
      expect(ctx.audit.verify()).toEqual({
        valid: false,
        firstBrokenId: null,
        reason: "import_marker_invalid",
      });
    }
  });

  it("does not re-sign the rows of an import that did not verify (T1)", async () => {
    const { c, checkpointId } = await brokenImport();
    const ctx = c.app.ctx;
    // Without the marker the chain is walked from its start with C's key:
    // the imported rows still carry A's hashes, so it stays invalid.
    ctx.store.sqlite
      .prepare("DELETE FROM settings WHERE key = ?")
      .run(IMPORT_BROKEN_KEY);
    const result = ctx.audit.verify();
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.firstBrokenId).not.toBeNull();
    expect(result.firstBrokenId ?? checkpointId).toBeLessThan(checkpointId);
  });

  it("refuses a marker whose checkpoint id was moved (T2)", async () => {
    const { c, checkpointId } = await brokenImport();
    const ctx = c.app.ctx;
    const marker = ctx.settings.get(IMPORT_BROKEN_KEY) as Record<
      string,
      unknown
    >;
    expect(marker.checkpointId).toBe(checkpointId);
    for (const moved of [checkpointId + 1, checkpointId - 1]) {
      ctx.settings.set(IMPORT_BROKEN_KEY, { ...marker, checkpointId: moved });
      expect(ctx.audit.verify()).toEqual({
        valid: false,
        firstBrokenId: null,
        reason: "import_marker_invalid",
      });
    }
  });

  it("reports a deleted import checkpoint at its id (T3)", async () => {
    const { c, checkpointId } = await brokenImport();
    c.app.ctx.store.sqlite
      .prepare("DELETE FROM audit_events WHERE id = ?")
      .run(checkpointId);
    expect(c.app.ctx.audit.verify()).toEqual({
      valid: false,
      firstBrokenId: checkpointId,
      reason: "gap",
    });
  });
});
