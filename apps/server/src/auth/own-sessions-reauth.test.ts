// X4-R (AppSec on #41, ASVS 4.0.3 V3.3.4, 5.0 V7.5.2): ending sessions needs
// re-authentication. A user with a password sends currentPassword, checked
// on the rate-limited path of a password change (L15): missing or wrong is
// 401 invalid_credentials, ends nothing and counts. An OIDC account (no
// local password) needs a session signed in within the last 10 minutes,
// else 401 reauth_required. Listing needs nothing more.
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SignedIn } from "../../test/helpers.js";
import {
  call,
  keepSignedIn,
  signIn,
  teamFixture,
  type TeamFixture,
} from "../../test/team.js";
import { users } from "../db/schema.js";
import { UNUSABLE_PASSWORD } from "./hashing.js";
import { MAX_FAILURES_PER_ACCOUNT } from "./limiter.js";
import { REAUTH_WINDOW_MS } from "./service.js";

const START = Date.parse("2026-12-07T10:00:00.000Z");
const MINUTE = 60_000;

let clock = START;
let t: TeamFixture;

beforeEach(async () => {
  clock = START;
  t = await teamFixture({ now: () => new Date(clock) });
});

afterEach(async () => {
  await t.current.close();
});

const OTHERS = "/api/v1/auth/sessions/sign-out-others";

interface Listed {
  id: string;
  current: boolean;
}

async function otherId(user: SignedIn): Promise<string> {
  const response = await call(t.app, user, "GET", "/api/v1/auth/sessions");
  const other = response
    .json<{ items: Listed[] }>()
    .items.find((item) => !item.current);
  if (other === undefined) throw new Error("no other session");
  return other.id;
}

const alive = async (user: SignedIn) =>
  (await call(t.app, user, "GET", "/api/v1/auth/sessions")).statusCode === 200;

/** Both ending routes, with an optional body. */
function endingRequests(id: string) {
  return [
    { method: "POST" as const, url: OTHERS },
    { method: "DELETE" as const, url: `/api/v1/auth/sessions/${id}` },
  ];
}

/** A session of a user made by the session service, as a signed cookie. */
function sessionOf(app: FastifyInstance, userId: string): SignedIn {
  const made = app.ctx.sessions.create(userId, {
    ip: null,
    userAgent: "Browser/1.0",
  });
  return {
    cookie: `dw_session=${app.signCookie(made.value)}`,
    csrf: made.csrfToken,
    userId,
  };
}

/** An account linked to an OIDC provider: no usable local password. */
function oidcUser(app: FastifyInstance): string {
  const id = randomUUID();
  const now = new Date(clock).toISOString();
  app.ctx.store.db
    .insert(users)
    .values({
      id,
      email: `oidc-${id.slice(0, 8)}@dialwarden.test`,
      name: "OIDC user",
      role: "editor",
      passwordHash: UNUSABLE_PASSWORD,
      totpSecretEnc: null,
      totpPendingEnc: null,
      totpLastStep: null,
      createdAt: now,
      updatedAt: now,
      recoveryKeyEnc: null,
      oidcIssuer: "https://id.example.test",
      oidcSubject: `sub-${id}`,
    })
    .run();
  return id;
}

describe("re-authentication to end sessions (X4-R)", () => {
  it("refuses a missing or wrong password on both routes, ending nothing", async () => {
    const other = await signIn(t.app, t.editor.email, t.editor.password);
    const id = await otherId(t.editor);
    // Four refusals, under the limiter's five (the next test fills it).
    for (const request of endingRequests(id)) {
      for (const payload of [
        undefined,
        { currentPassword: "wrong-password-1" },
      ]) {
        const response = await call(
          t.app,
          t.editor,
          request.method,
          request.url,
          payload,
        );
        expect(
          response.statusCode,
          `${request.url} ${JSON.stringify(payload)}`,
        ).toBe(401);
        expect(response.json()).toEqual({ error: "invalid_credentials" });
      }
    }
    expect(await alive(other)).toBe(true);
    expect(await alive(t.editor)).toBe(true);
  });

  it("counts wrong passwords on the sign-in limiter", async () => {
    for (let i = 0; i < MAX_FAILURES_PER_ACCOUNT; i += 1) {
      const wrong = await call(t.app, t.editor, "POST", OTHERS, {
        currentPassword: `wrong-password-${String(i)}`,
      });
      expect(wrong.statusCode).toBe(401);
    }
    const right = await call(t.app, t.editor, "POST", OTHERS, {
      currentPassword: t.editor.password,
    });
    expect(right.statusCode).toBe(429);
    expect(right.json()).toMatchObject({ error: "rate_limited" });
  });

  it("ends sessions with the right password", async () => {
    const other = await signIn(t.app, t.editor.email, t.editor.password);
    const id = await otherId(t.editor);
    const ended = await call(
      t.app,
      t.editor,
      "DELETE",
      `/api/v1/auth/sessions/${id}`,
      {
        currentPassword: t.editor.password,
      },
    );
    expect(ended.statusCode).toBe(204);
    expect(await alive(other)).toBe(false);
  });

  it("lets an OIDC account end sessions only from a fresh sign-in", async () => {
    expect(REAUTH_WINDOW_MS).toBe(10 * MINUTE);
    const userId = oidcUser(t.app);
    const first = sessionOf(t.app, userId);
    const second = sessionOf(t.app, userId);
    // Fresh: no password needed.
    const fresh = await call(t.app, first, "POST", OTHERS);
    expect(fresh.statusCode, fresh.body).toBe(200);
    expect(fresh.json()).toEqual({ ended: 1 });
    expect(await alive(second)).toBe(false);

    // Ten minutes later (still active), a new session elsewhere.
    clock = START + 10 * MINUTE;
    keepSignedIn(t.app, new Date(clock));
    const third = sessionOf(t.app, userId);
    for (const request of endingRequests(await otherId(first))) {
      const old = await call(t.app, first, request.method, request.url, {
        currentPassword: "any-password-12",
      });
      expect(old.statusCode, request.url).toBe(401);
      expect(old.json()).toEqual({ error: "reauth_required" });
    }
    expect(await alive(third)).toBe(true);
    // The new session may.
    const fromThird = await call(t.app, third, "POST", OTHERS);
    expect(fromThird.json()).toEqual({ ended: 1 });
  });

  it("still lists sessions without re-authentication", async () => {
    const response = await call(
      t.app,
      t.editor,
      "GET",
      "/api/v1/auth/sessions",
    );
    expect(response.statusCode).toBe(200);
  });
});
