// @vitest-environment jsdom
// One tab, two accounts (Platform & Release Engineer on Development 3183f7e):
// after the Owner signed out and the Editor signed in, the fleet asked for
// the status and history of the four servers only the Owner sees, eight
// 404s in the console, because the Owner's cached server list survived the
// sign-out. Every way out of a session now drops the account's cached
// answers, and every sign-in starts from an empty cache.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";
import { keys } from "./queries";
import type { SignedIn } from "./schema";
import { entitlement, OWNER } from "../test/fixtures";
import { resetAfterEach, stubFetch, stubViewport } from "../test/render";
import { startRouter } from "../test/start";
import { forgetSession, rememberSession } from "./session";

afterEach(resetAfterEach);

const EDITOR: SignedIn = {
  status: "ok",
  csrfToken: "csrf-editor",
  user: {
    id: "u2",
    email: "editor@example.test",
    name: "Editor Person",
    role: "editor",
    totpEnabled: false,
  },
};

function server(id: string, name: string) {
  return {
    id,
    name,
    packId: "palworld",
    displayName: "Palworld",
    os: "linux",
    connector: { kind: "local", root: `/srv/${id}` },
    hasPassword: false,
    demo: false,
    editable: true,
    access: "write",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    lastEditedAt: null,
  };
}

const SHARED = server("shared-home", "Shared Home");
const OWNERS_ONLY = server("owners-island", "Owners Island");

interface World {
  session: SignedIn | null;
  /** Every request, as "METHOD path", in order. */
  requests: string[];
}

/** A server that answers as whoever is signed in: the Owner sees both
 *  servers, the Editor only the shared one, and 404 for the other. */
function stubWorld(world: World) {
  return stubFetch(([method, path], init) => {
    world.requests.push(`${method} ${path}`);
    if (method === "GET" && path === "/api/v1/setup") {
      return { status: 200, body: { required: false } };
    }
    if (method === "GET" && path === "/api/v1/auth/session") {
      return world.session === null
        ? { status: 401, body: { error: "unauthenticated" } }
        : { status: 200, body: world.session };
    }
    if (method === "POST" && path === "/api/v1/auth/logout") {
      world.session = null;
      return { status: 204 };
    }
    if (method === "POST" && path === "/api/v1/auth/login") {
      const body = JSON.parse(String(init.body)) as { email: string };
      world.session = body.email === EDITOR.user.email ? EDITOR : { ...OWNER };
      return { status: 200, body: world.session };
    }
    if (world.session === null) {
      return { status: 401, body: { error: "unauthenticated" } };
    }
    const owner = world.session.user.role === "owner";
    if (method === "GET" && path === "/api/v1/entitlement") {
      return { status: 200, body: entitlement() };
    }
    if (method === "GET" && path === "/api/v1/servers") {
      return {
        status: 200,
        body: { items: owner ? [SHARED, OWNERS_ONLY] : [SHARED] },
      };
    }
    if (path.startsWith(`/api/v1/servers/${OWNERS_ONLY.id}`) && !owner) {
      return { status: 404, body: { error: "not_found" } };
    }
    if (method === "GET" && /^\/api\/v1\/servers\/[^/]+\/status$/.test(path)) {
      return {
        status: 200,
        body: {
          state: "running",
          players: 1,
          source: "a2s",
          at: "2026-12-17T10:00:00Z",
          pending: 0,
        },
      };
    }
    if (method === "GET" && /^\/api\/v1\/servers\/[^/]+\/history$/.test(path)) {
      return {
        status: 200,
        body: { entries: [], visibleLimit: null, hiddenCount: 0 },
      };
    }
    if (method === "GET" && path === "/api/v1/drift") {
      return { status: 200, body: { items: [] } };
    }
    if (method === "GET" && path === "/api/v1/schedules") {
      return { status: 200, body: { items: [] } };
    }
    if (method === "GET" && path.startsWith("/api/v1/notifications")) {
      return { status: 200, body: { items: [], unread: 0 } };
    }
    return undefined;
  });
}

/** The query keys left in the cache, but the session's. */
function cachedBesidesSession(client: QueryClient): string[] {
  return client
    .getQueryCache()
    .getAll()
    .map((query) => JSON.stringify(query.queryKey))
    .filter((key) => key !== JSON.stringify(keys.session));
}

async function signInAs(email: string) {
  const user = userEvent.setup();
  await screen.findByRole("heading", { name: "Sign in" });
  await user.type(screen.getByLabelText("E-mail address"), email);
  await user.type(
    screen.getByLabelText("Password", { exact: true }),
    "a long passphrase",
  );
  await user.click(screen.getByRole("button", { name: "Sign in" }));
}

describe("switching accounts in one tab", () => {
  it("asks the next account for nothing of the previous one's", async () => {
    stubViewport(1440);
    const world: World = { session: { ...OWNER }, requests: [] };
    stubWorld(world);
    const { client } = startRouter("/");
    await screen.findByText("Owners Island");

    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Account menu for Owner Person" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    await screen.findByRole("heading", { name: "Sign in" });
    // At sign-out nothing of the Owner's is left to show or refetch.
    await waitFor(() => {
      expect(cachedBesidesSession(client)).toEqual([]);
    });
    expect(client.getQueryData(keys.session)).toBeNull();
    // Dropping the answers refetched nothing signed-in (no 401s).
    await new Promise((resolve) => setTimeout(resolve, 100));
    const afterLogout = world.requests.slice(
      world.requests.indexOf("POST /api/v1/auth/logout") + 1,
    );
    expect(
      afterLogout.filter(
        (line) => !/ \/api\/v1\/(setup|auth\/session|auth\/oidc)$/.test(line),
      ),
    ).toEqual([]);

    const before = world.requests.length;
    await signInAs(EDITOR.user.email);
    await screen.findByText("Shared Home");
    await waitFor(() => {
      expect(
        world.requests.slice(before).some((line) => line.endsWith("/status")),
      ).toBe(true);
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const editorAsked = world.requests.slice(before);
    expect(editorAsked.filter((line) => line.includes(OWNERS_ONLY.id))).toEqual(
      [],
    );
    expect(screen.queryByText("Owners Island")).toBeNull();
  });

  it("drops an expired session's answers once the shell has left", async () => {
    stubViewport(1440);
    const world: World = { session: { ...OWNER }, requests: [] };
    stubWorld(world);
    const { client } = startRouter("/");
    await screen.findByText("Owners Island");
    // The server ends the session (expiry, or "sign out this device"); the
    // next answer says so and the shell sends the tab to sign in.
    world.session = null;
    forgetSession(client);
    await screen.findByRole("heading", { name: "Sign in" });
    await waitFor(() => {
      expect(cachedBesidesSession(client)).toEqual([]);
    });
  });

  it("starts every sign-in from an empty cache", () => {
    const { client } = startRouter("/login");
    client.setQueryData(["servers"], { items: [OWNERS_ONLY] });
    client.setQueryData(["servers", OWNERS_ONLY.id, "status"], {});
    // A mutation of the previous account (its variables may hold its data)
    // goes too (Test Engineer on PR 69).
    void client
      .getMutationCache()
      .build(client, {
        mutationKey: ["presets", "apply"],
        mutationFn: async () => undefined,
      })
      .execute({ server: OWNERS_ONLY.id })
      .catch(() => undefined);
    expect(client.getMutationCache().getAll()).toHaveLength(1);
    rememberSession(client, EDITOR);
    expect(cachedBesidesSession(client)).toEqual([]);
    expect(client.getMutationCache().getAll()).toEqual([]);
    expect(client.getQueryData(keys.session)).toEqual(EDITOR);
  });
});
