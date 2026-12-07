// L23 (Ruben, 7 Dec: optional expiry, "never" allowed with a warning): an
// API token may carry an expiry. From that time it answers 401
// token_expired on every route, whatever scope the route needs, and is
// listed as expired; a token without one keeps working; revoke still works;
// an expiry in the past is refused.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  call,
  INT_SETTING,
  keepSignedIn,
  teamFixture,
  type TeamFixture,
} from "../../test/team.js";

const START = Date.parse("2026-12-07T10:00:00.000Z");
const HOUR = 3_600_000;

let clock = START;
let t: TeamFixture;

beforeEach(async () => {
  clock = START;
  t = await teamFixture({ now: () => new Date(clock) });
});

afterEach(async () => {
  await t.current.close();
});

interface MadeToken {
  id: string;
  token: string;
  expiresAt: string | null;
  expired: boolean;
}

async function makeToken(expiresAt?: string | null): Promise<MadeToken> {
  const response = await call(t.app, t.owner, "POST", "/api/v1/tokens", {
    name: "ci",
    role: "admin",
    ...(expiresAt === undefined ? {} : { expiresAt }),
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json<MadeToken>();
}

const SERVERS = { method: "GET" as const, url: "/api/v1/servers" };

/** Requests that need: any user, a server read, a server write, an admin. */
const scopes = () => [
  { method: "GET" as const, url: "/api/v1/servers" },
  { method: "GET" as const, url: `/api/v1/servers/${t.servers.a}/history` },
  {
    method: "POST" as const,
    url: `/api/v1/servers/${t.servers.a}/change-sets`,
    payload: { edits: [{ settingKey: INT_SETTING, value: 20 }] },
  },
  { method: "GET" as const, url: "/api/v1/users" },
];

function bearer(
  token: string,
  request: { method: "GET" | "POST"; url: string; payload?: object },
) {
  return t.app.inject({
    ...request,
    headers: { authorization: `Bearer ${token}` },
  });
}

describe("API token expiry (L23)", () => {
  it("refuses an expired token with 401 token_expired on every scope", async () => {
    const made = await makeToken(new Date(START + HOUR).toISOString());
    expect(made).toMatchObject({
      expiresAt: new Date(START + HOUR).toISOString(),
      expired: false,
    });
    const before = await bearer(made.token, SERVERS);
    expect(before.statusCode).toBe(200);

    clock = START + HOUR;
    for (const request of scopes()) {
      const response = await bearer(made.token, request);
      expect(response.statusCode, request.url).toBe(401);
      expect(response.json(), request.url).toEqual({ error: "token_expired" });
    }
    // Identity routes too (no token may use them at all).
    const tokens = await bearer(made.token, {
      method: "GET",
      url: "/api/v1/tokens",
    });
    expect(tokens.statusCode).toBe(401);
  });

  it("lists an expired token as expired and still revokes it", async () => {
    const made = await makeToken(new Date(START + HOUR).toISOString());
    clock = START + 2 * HOUR;
    // The owner's session stays alive across the jump (30-minute idle, L14).
    keepSignedIn(t.app, new Date(clock));
    const list = await call(t.app, t.owner, "GET", "/api/v1/tokens");
    const items = list.json<{ items: MadeToken[] }>().items;
    expect(items.find((item) => item.id === made.id)).toMatchObject({
      expired: true,
    });
    const revoked = await call(
      t.app,
      t.owner,
      "DELETE",
      `/api/v1/tokens/${made.id}`,
    );
    expect(revoked.statusCode).toBe(204);
    const after = await call(t.app, t.owner, "GET", "/api/v1/tokens");
    expect(after.json<{ items: MadeToken[] }>().items).toEqual([]);
  });

  it("keeps a token without an expiry working", async () => {
    for (const made of [await makeToken(), await makeToken(null)]) {
      expect(made).toMatchObject({ expiresAt: null, expired: false });
      clock = START + 5 * 365 * 24 * HOUR;
      const response = await bearer(made.token, SERVERS);
      expect(response.statusCode).toBe(200);
      clock = START;
    }
  });

  it("stores an expiry with an offset in UTC and refuses one in the past", async () => {
    const made = await makeToken("2026-12-07T12:30:00+01:00");
    expect(made.expiresAt).toBe("2026-12-07T11:30:00.000Z");
    for (const expiresAt of [
      new Date(START).toISOString(),
      "2026-12-06T10:00:00Z",
    ]) {
      const response = await call(t.app, t.owner, "POST", "/api/v1/tokens", {
        name: "old",
        role: "viewer",
        expiresAt,
      });
      expect(response.statusCode).toBe(422);
      expect(response.json()).toEqual({ error: "token_expiry_past" });
    }
    const malformed = await call(t.app, t.owner, "POST", "/api/v1/tokens", {
      name: "bad",
      role: "viewer",
      expiresAt: "tomorrow",
    });
    expect(malformed.statusCode).toBe(400);
  });
});
