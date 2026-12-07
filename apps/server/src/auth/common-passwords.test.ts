// L18 (Ruben, 7 Dec: SecLists list, Legal's conditions): the bundled list is
// the committed file (SHA-256), well formed, and a listed password is refused
// with 422 password_too_common at setup, password change, invitation accept,
// reset and the DEV_SEED owner bootstrap, whatever its case. The refusal
// leaves the invitation or reset link usable, and an unlisted 12-character
// password passes.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  headersOf,
  randomPassword,
  setupHeaders,
  setupOwner,
  testApp,
  type TestApp,
} from "../../test/helpers.js";
import { accept, invite, paidApp, testEmail } from "../../test/team.js";
import {
  COMMON_PASSWORDS_PATH,
  BLOCKLIST_SHA256,
  isCommonPassword,
  parseCommonPasswords,
} from "./common-passwords.js";

/** On the list (lower-case), sent in another case. */
const COMMON = "QWERTY123456";
const COMMON_MIXED = "1Q2w3E4r5T6y";
/** Twelve characters, not on the list. */
const UNLISTED = "zq7-Vexo-31k";

const REFUSED = { error: "password_too_common" };

let current: TestApp | undefined;

afterEach(async () => {
  await current?.close();
  current = undefined;
});

/* eslint-disable security/detect-non-literal-fs-filename -- the committed list */
const repoList = join(
  import.meta.dirname,
  "..",
  "..",
  "data",
  "common-passwords.txt",
);

describe("the common-password list", () => {
  it("is the committed file, by SHA-256", () => {
    const bytes = readFileSync(repoList);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(
      BLOCKLIST_SHA256,
    );
    expect(COMMON_PASSWORDS_PATH).toBe(repoList);
  });

  it("holds lower-case, unique, sorted entries of 12 or more characters", () => {
    const text = readFileSync(repoList, "utf8");
    const lines = text.split("\n").filter((line) => line !== "");
    // The header ends with "# Entries: N"; an entry may start with "#".
    const end = lines.findIndex((line) => line.startsWith("# Entries: "));
    const entries = lines.slice(end + 1);
    expect(new Set(entries).size).toBe(entries.length);
    expect([...entries].sort()).toEqual(entries);
    for (const entry of entries) {
      expect([...entry].length, entry).toBeGreaterThanOrEqual(12);
      expect(entry.toLowerCase(), entry).toBe(entry);
    }
    expect(text).toContain(`# Entries: ${String(entries.length)}\n`);
    expect(text).toContain("c205c36a445bff37f8e58a9ec829105cd4975c58");
    expect(parseCommonPasswords(text).size).toBe(entries.length);
  });

  it("matches whatever the case", () => {
    expect(isCommonPassword(COMMON)).toBe(true);
    expect(isCommonPassword(COMMON.toLowerCase())).toBe(true);
    expect(isCommonPassword(COMMON_MIXED)).toBe(true);
    expect(isCommonPassword(UNLISTED)).toBe(false);
  });
});

describe("password_too_common at every entry point", () => {
  it("setup", async () => {
    current = await testApp();
    const { app } = current;
    const setup = (password: string) =>
      app.inject({
        method: "POST",
        url: "/api/v1/setup",
        headers: setupHeaders(app),
        payload: { email: "owner@dialwarden.test", password, name: "Owner" },
      });
    const refused = await setup(COMMON_MIXED);
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toEqual(REFUSED);
    expect(app.ctx.auth.setupRequired()).toBe(true);
    expect((await setup(UNLISTED)).statusCode).toBe(201);
  });

  it("password change", async () => {
    current = await testApp();
    const { app } = current;
    const owner = await setupOwner(app);
    const change = (newPassword: string) =>
      app.inject({
        method: "POST",
        url: "/api/v1/auth/password",
        headers: headersOf(owner),
        payload: { currentPassword: owner.password, newPassword },
      });
    const refused = await change(COMMON);
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toEqual(REFUSED);
    expect((await change(UNLISTED)).statusCode).toBe(204);
  });

  it("invitation accept, and the invitation stays open", async () => {
    current = await paidApp();
    const { app } = current;
    const owner = await setupOwner(app);
    const made = await invite(app, owner, {
      email: testEmail("l18"),
      role: "viewer",
    });
    expect(made.statusCode).toBe(201);
    const { token } = made.json<{ token: string }>();
    const refused = await accept(app, { token, name: "V", password: COMMON });
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toEqual(REFUSED);
    const ok = await accept(app, { token, name: "V", password: UNLISTED });
    expect(ok.statusCode).toBe(201);
  });

  it("reset, and the link stays valid", async () => {
    current = await paidApp();
    const { app } = current;
    const owner = await setupOwner(app);
    const made = await invite(app, owner, {
      email: testEmail("l18r"),
      role: "viewer",
    });
    const joined = await accept(app, {
      token: made.json<{ token: string }>().token,
      name: "R",
      password: randomPassword(),
    });
    const userId = joined.json<{ user: { id: string } }>().user.id;
    const link = await app.inject({
      method: "POST",
      url: `/api/v1/users/${userId}/password-reset`,
      headers: headersOf(owner),
    });
    expect(link.statusCode).toBe(201);
    const { token } = link.json<{ token: string }>();
    const reset = (password: string) =>
      app.inject({
        method: "POST",
        url: "/api/v1/auth/password-reset",
        payload: { token, password },
      });
    const refused = await reset(COMMON_MIXED);
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toEqual(REFUSED);
    expect((await reset(UNLISTED)).statusCode).toBe(200);
  });

  it("the DEV_SEED owner bootstrap", async () => {
    current = await testApp({
      extraEnv: {
        DEV_SEED_OWNER_EMAIL: "seed@dialwarden.test",
        DEV_SEED_OWNER_PASSWORD: COMMON,
      },
    });
    expect(current.app.ctx.auth.setupRequired()).toBe(true);
    await current.close();
    current = await testApp({
      extraEnv: {
        DEV_SEED_OWNER_EMAIL: "seed@dialwarden.test",
        DEV_SEED_OWNER_PASSWORD: UNLISTED,
      },
    });
    expect(current.app.ctx.auth.setupRequired()).toBe(false);
  });
});
