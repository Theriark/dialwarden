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
import { decryptControlPassword } from "../control/control.js";
import { CLIENT_SECRET_CONTEXT, OIDC_SETTING } from "../oidc/service.js";

const PASSPHRASE = "synthetic-passphrase-l13";
const OIDC_SECRET = "synthetic-oidc-client-secret-l13";
const PROBE_SECRET = "synthetic-probe-password-l13";

const open: TestApp[] = [];

afterEach(async () => {
  for (const instance of open.splice(0)) await instance.close();
});

async function instance(): Promise<TestApp> {
  const made = await testApp();
  open.push(made);
  return made;
}

/** Instance A: an owner, Paid, a server with a probe password, OIDC. */
async function exporter(): Promise<{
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
    const { a, owner } = await exporter();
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
    const server = ctx.servers.list()[0];
    if (server === undefined) throw new Error("no server imported");
    const probe = ctx.hooks.overrides(server.id).get("palworldRest");
    expect(probe?.passwordEnc).toBeDefined();
    expect(decryptControlPassword(ctx.aead, probe?.passwordEnc ?? "")).toBe(
      PROBE_SECRET,
    );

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
});
