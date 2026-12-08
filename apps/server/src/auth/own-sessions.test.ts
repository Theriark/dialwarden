// X4 (ASVS V3.3.4): a user lists their own active sessions (id, created,
// last seen, user agent, which one is current; no secret), ends one, or
// signs out all other sessions. Nobody sees or ends another user's
// sessions, and no API token reaches these routes.
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { headersOf, sessionCookie, type SignedIn } from "../../test/helpers.js";
import {
  call,
  signIn,
  teamFixture,
  type TeamFixture,
} from "../../test/team.js";

let t: TeamFixture;

beforeEach(async () => {
  t = await teamFixture();
});

afterEach(async () => {
  await t.current.close();
});

interface Listed {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  userAgent: string | null;
  current: boolean;
}

/** A second sign-in of a user, from another browser. */
async function otherBrowser(
  app: FastifyInstance,
  user: { email: string; password: string },
  agent: string,
): Promise<SignedIn> {
  const response: LightMyRequestResponse = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    headers: { "user-agent": agent },
    payload: { email: user.email, password: user.password },
  });
  expect(response.statusCode).toBe(200);
  const body = response.json<{ csrfToken: string; user: { id: string } }>();
  return {
    cookie: sessionCookie(response),
    csrf: body.csrfToken,
    userId: body.user.id,
  };
}

async function list(user: SignedIn): Promise<Listed[]> {
  const response = await call(t.app, user, "GET", "/api/v1/auth/sessions");
  expect(response.statusCode, response.body).toBe(200);
  return response.json<{ items: Listed[] }>().items;
}

const sessionRead = (user: SignedIn) =>
  call(t.app, user, "GET", "/api/v1/auth/sessions");

describe("own sessions (X4)", () => {
  it("lists only the user's own active sessions, without secrets", async () => {
    const laptop = await otherBrowser(t.app, t.editor, "Laptop/1.0");
    const items = await list(t.editor);
    expect(items).toHaveLength(2);
    expect(items.filter((item) => item.current)).toHaveLength(1);
    const other = items.find((item) => !item.current);
    expect(other).toMatchObject({ userAgent: "Laptop/1.0" });
    for (const item of items) {
      expect(Object.keys(item).sort()).toEqual([
        "createdAt",
        "current",
        "id",
        "lastSeenAt",
        "userAgent",
      ]);
      expect(item.id).toMatch(/^[0-9a-f]{32}$/);
    }
    // No cookie value, CSRF token or stored session id in the answer.
    const raw = (await call(t.app, t.editor, "GET", "/api/v1/auth/sessions"))
      .body;
    const stored = t.app.ctx.store.sqlite
      .prepare("SELECT id, csrf_token AS csrf FROM sessions")
      .all() as { id: string; csrf: string }[];
    for (const row of stored) {
      expect(raw).not.toContain(row.id);
      expect(raw).not.toContain(row.csrf);
    }
    expect(raw).not.toContain(laptop.csrf);
    // The other users' sessions are not listed.
    const ownerItems = await list(t.owner);
    const editorIds = new Set(items.map((item) => item.id));
    expect(ownerItems.some((item) => editorIds.has(item.id))).toBe(false);
  });

  it("leaves out sessions past the idle or the absolute limit (T1)", async () => {
    await otherBrowser(t.app, t.editor, "Idle/1.0");
    await otherBrowser(t.app, t.editor, "Old/1.0");
    expect(await list(t.editor)).toHaveLength(3);
    const now = Date.now();
    const sqlite = t.app.ctx.store.sqlite;
    // Idle for 31 minutes (the limit is 30).
    sqlite
      .prepare("UPDATE sessions SET last_seen_at = ? WHERE user_agent = ?")
      .run(new Date(now - 31 * 60_000).toISOString(), "Idle/1.0");
    // Signed in 12 hours ago, still active, expiring later.
    sqlite
      .prepare(
        "UPDATE sessions SET created_at = ?, expires_at = ? WHERE user_agent = ?",
      )
      .run(
        new Date(now - 12 * 3_600_000 - 60_000).toISOString(),
        new Date(now + 3_600_000).toISOString(),
        "Old/1.0",
      );
    const items = await list(t.editor);
    expect(items.map((item) => item.userAgent)).not.toContain("Idle/1.0");
    expect(items.map((item) => item.userAgent)).not.toContain("Old/1.0");
    expect(items).toHaveLength(1);
    expect(items[0]?.current).toBe(true);
  });

  it("ends one session; another user's session is not found", async () => {
    const laptop = await otherBrowser(t.app, t.editor, "Laptop/1.0");
    const target = (await list(t.editor)).find((item) => !item.current);
    if (target === undefined) throw new Error("no other session");

    // The owner cannot end the editor's session, and a viewer cannot either.
    for (const someone of [t.owner, t.viewer]) {
      const refused = await call(
        t.app,
        someone,
        "DELETE",
        `/api/v1/auth/sessions/${target.id}`,
        { currentPassword: someone.password },
      );
      expect(refused.statusCode).toBe(404);
      expect(refused.json()).toEqual({ error: "session_not_found" });
    }
    expect((await sessionRead(laptop)).statusCode).toBe(200);

    // Without the CSRF header the request is refused.
    const noCsrf = await t.app.inject({
      method: "DELETE",
      url: `/api/v1/auth/sessions/${target.id}`,
      headers: { cookie: t.editor.cookie },
      payload: { currentPassword: t.editor.password },
    });
    expect(noCsrf.statusCode).toBe(403);

    const ended = await call(
      t.app,
      t.editor,
      "DELETE",
      `/api/v1/auth/sessions/${target.id}`,
      { currentPassword: t.editor.password },
    );
    expect(ended.statusCode).toBe(204);
    expect((await sessionRead(laptop)).statusCode).toBe(401);
    expect((await sessionRead(t.editor)).statusCode).toBe(200);
    const again = await call(
      t.app,
      t.editor,
      "DELETE",
      `/api/v1/auth/sessions/${target.id}`,
      { currentPassword: t.editor.password },
    );
    expect(again.statusCode).toBe(404);
  });

  it("ends the current session and clears its cookie", async () => {
    const current = (await list(t.editor)).find((item) => item.current);
    const response = await t.app.inject({
      method: "DELETE",
      url: `/api/v1/auth/sessions/${current?.id ?? ""}`,
      headers: headersOf(t.editor),
      payload: { currentPassword: t.editor.password },
    });
    expect(response.statusCode).toBe(204);
    const cleared = response.cookies.find((c) => c.name === "dw_session");
    expect(cleared?.value).toBe("");
    expect((await sessionRead(t.editor)).statusCode).toBe(401);
  });

  it("signs out all other sessions and keeps this one", async () => {
    const laptop = await otherBrowser(t.app, t.editor, "Laptop/1.0");
    const phone = await otherBrowser(t.app, t.editor, "Phone/2.0");
    const ownerOther = await signIn(t.app, t.owner.email, t.owner.password);
    const response = await call(
      t.app,
      t.editor,
      "POST",
      "/api/v1/auth/sessions/sign-out-others",
      { currentPassword: t.editor.password },
    );
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ended: 2 });
    expect((await sessionRead(laptop)).statusCode).toBe(401);
    expect((await sessionRead(phone)).statusCode).toBe(401);
    expect((await sessionRead(t.editor)).statusCode).toBe(200);
    // Other users keep theirs.
    expect((await sessionRead(ownerOther)).statusCode).toBe(200);
    expect((await list(t.editor)).map((item) => item.current)).toEqual([true]);
  });

  it("is refused to an API token and to an anonymous request", async () => {
    const anonymous = await t.app.inject({
      method: "GET",
      url: "/api/v1/auth/sessions",
    });
    expect(anonymous.statusCode).toBe(401);
    const made = await call(t.app, t.owner, "POST", "/api/v1/tokens", {
      name: "ci",
      role: "admin",
    });
    const { token } = made.json<{ token: string }>();
    const viaToken = await t.app.inject({
      method: "GET",
      url: "/api/v1/auth/sessions",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(viaToken.statusCode).toBe(403);
  });
});
