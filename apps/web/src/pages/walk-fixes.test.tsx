// @vitest-environment jsdom
// The P10-E walk findings on Development (Test Engineer, 8 Dec):
//  - F1, F2: a fleet card gives its name the whole width (the status chips
//    sit in the badge row below) and keeps the full name in a title;
//  - F3: /servers/<slug> opens the Settings tab; an unknown slug says so;
//  - F4: the owner deletes a server from its Settings page;
//  - F5: Raw files is the owner's and an admin's, as the server allows;
//  - F10: the server tabs wrap instead of hiding past the edge;
//  - F11: only the owner's Add server page asks for the instance key.
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { OWNER, paidFromUi } from "../test/fixtures";
import {
  resetAfterEach,
  stubFetch,
  stubViewport,
  type Handler,
} from "../test/render";
import { startRouter } from "../test/start";

afterEach(resetAfterEach);

function serverItem(id: string, name: string) {
  return {
    id,
    name,
    packId: "testpack",
    displayName: "Test Pack",
    os: "linux",
    connector: { kind: "local", root: `/srv/${id}` },
    hasPassword: false,
    demo: true,
    editable: true,
    access: "write",
    createdAt: "2026-11-23T00:00:00Z",
    updatedAt: "2026-11-23T00:00:00Z",
    lastEditedAt: null,
  };
}

const SERVERS = [
  serverItem("demo-valheim-2", "Demo Valheim 2"),
  serverItem("demo-valheim-3", "Demo Valheim 3"),
];

const META = {
  id: "testpack",
  version: "1.0",
  displayName: "Test Pack",
  steamAppId: 1,
  os: ["linux"],
  files: [
    {
      id: "settings",
      paths: { linux: ["Settings.ini"] },
      adapter: "ini",
      encoding: "utf-8",
      applyPolicy: "anytime",
    },
  ],
  settings: [
    {
      key: "expRate",
      label: "Exp rate",
      file: "settings",
      locator: { kind: "ini", section: null, key: "ExpRate" },
      type: "float",
      description: "How fast the experience grows.",
    },
  ],
  rules: [],
  presets: [],
  hooksSupported: [],
  sources: [],
};

interface World {
  calls: string[];
}

function stubWorld(role: string, extra?: Handler): World {
  const world: World = { calls: [] };
  stubFetch((route, init) => {
    const [method, path] = route;
    world.calls.push(`${method} ${path}`);
    const special = extra?.(route, init);
    if (special !== undefined) return special;
    if (method === "GET" && path === "/api/v1/setup") {
      return { status: 200, body: { required: false } };
    }
    if (method === "GET" && path === "/api/v1/auth/session") {
      return { status: 200, body: { ...OWNER, user: { ...OWNER.user, role } } };
    }
    if (method === "GET" && path === "/api/v1/entitlement") {
      return { status: 200, body: paidFromUi() };
    }
    if (method === "GET" && path === "/api/v1/servers") {
      return { status: 200, body: { items: SERVERS } };
    }
    const one = /^\/api\/v1\/servers\/([^/]+)$/.exec(path);
    if (method === "GET" && one !== null) {
      const found = SERVERS.find((item) => item.id === one[1]);
      return found === undefined
        ? { status: 404, body: { error: "server_not_found" } }
        : { status: 200, body: found };
    }
    if (method === "GET" && /\/settings$/.test(path)) {
      const slug = path.split("/")[4] ?? "";
      if (!SERVERS.some((item) => item.id === slug)) {
        return { status: 404, body: { error: "server_not_found" } };
      }
      return {
        status: 200,
        body: {
          serverId: slug,
          packId: "testpack",
          packVersion: "1.0",
          editable: true,
          access: "write",
          files: [
            {
              fileId: "settings",
              path: "Settings.ini",
              exists: true,
              sha256: null,
            },
          ],
          values: { expRate: 1 },
          lint: [],
        },
      };
    }
    if (method === "GET" && path === "/api/v1/games/testpack/settings-meta") {
      return { status: 200, body: META };
    }
    if (method === "GET" && /\/history$/.test(path)) {
      return {
        status: 200,
        body: { entries: [], visibleLimit: null, hiddenCount: 0 },
      };
    }
    if (method === "GET" && /\/status$/.test(path)) {
      return {
        status: 200,
        body: {
          state: "unknown",
          players: null,
          source: null,
          at: "2026-12-08T18:00:00Z",
          pending: 0,
        },
      };
    }
    if (method === "GET" && /\/files\/settings$/.test(path)) {
      return {
        status: 200,
        body: {
          fileId: "settings",
          path: "Settings.ini",
          exists: true,
          sha256: null,
          text: "ExpRate=1\n",
          lint: [],
        },
      };
    }
    if (
      method === "GET" &&
      (path === "/api/v1/drift" || path === "/api/v1/schedules")
    ) {
      return { status: 200, body: { items: [] } };
    }
    if (method === "GET" && path === "/api/v1/connectors/ssh-key") {
      return role === "owner"
        ? {
            status: 200,
            body: {
              publicKey: "ssh-ed25519 AAAA dialwarden",
              fingerprint: "SHA256:abc",
            },
          }
        : { status: 403, body: { error: "forbidden" } };
    }
    return undefined;
  });
  return world;
}

describe("P10-E walk fixes", () => {
  it("gives a fleet card's name the whole width and keeps the full name (F1, F2)", async () => {
    stubViewport(768);
    stubWorld("owner");
    startRouter("/");
    const two = await screen.findByRole("heading", { name: "Demo Valheim 2" });
    const three = screen.getByRole("heading", { name: "Demo Valheim 3" });
    expect(two.getAttribute("title")).toBe("Demo Valheim 2");
    expect(three.getAttribute("title")).toBe("Demo Valheim 3");
    expect(two.className).toContain("line-clamp-2");
    const card = two.closest("article");
    if (card === null) throw new Error("no card");
    // The status chip is in the badge row, not in the row of the name.
    const chip = within(card).getAllByText("Simulated")[0];
    const chipRow = chip?.closest("div.flex-wrap");
    expect(chipRow).not.toBeNull();
    expect(chipRow?.querySelector("h2")).toBeNull();
    // The pack line wraps instead of cutting.
    const pack = within(card).getByText(/^Test Pack · linux$/);
    expect(pack.className).not.toContain("truncate");
  });

  it("opens the Settings tab for /servers/<slug> (F3)", async () => {
    stubViewport(1280);
    stubWorld("owner");
    const { router } = startRouter("/servers/demo-valheim-2");
    await screen.findByRole("heading", { name: "Demo Valheim 2 settings" });
    expect(router.state.location.pathname).toBe(
      "/servers/demo-valheim-2/settings",
    );
  });

  it("says an unknown server is not in the fleet instead of a blank page (F3)", async () => {
    stubViewport(1280);
    stubWorld("owner");
    const { router } = startRouter("/servers/gone");
    await screen.findByText("This server is not in your fleet");
    expect(router.state.location.pathname).toBe("/servers/gone/settings");
  });

  it("lets the owner delete a server after a confirm naming it (F4)", async () => {
    stubViewport(1280);
    const world = stubWorld("owner", ([method, path]) =>
      method === "DELETE" && path === "/api/v1/servers/demo-valheim-2"
        ? { status: 204 }
        : undefined,
    );
    const { router } = startRouter("/servers/demo-valheim-2/settings");
    const button = await screen.findByRole("button", { name: "Delete server" });
    // Code Reviewer, PR 51: an outlined button in a Danger zone at the end
    // of the page, never above the tabs or filled.
    const zone = button.closest("section");
    expect(zone?.querySelector("h2")?.textContent).toBe("Danger zone");
    expect(button.className.split(/\s+/)).not.toContain("bg-error");
    const tabs = screen.getByRole("navigation", { name: "Server sections" });
    expect(
      tabs.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen
        .getByRole("heading", { name: "Demo Valheim 2 settings" })
        .closest("header")
        ?.querySelector("button"),
    ).toBeFalsy();
    fireEvent.click(button);
    const dialog = await screen.findByRole("alertdialog", {
      name: "Delete Demo Valheim 2?",
    });
    expect(
      within(dialog).getByText(
        /The game server and its files stay as they are/,
      ),
    ).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Delete server" }),
    );
    await screen.findByText("Server deleted");
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/");
    });
    expect(world.calls).toContain("DELETE /api/v1/servers/demo-valheim-2");
  });

  it("offers Delete server to the owner only (F4)", async () => {
    stubViewport(1280);
    stubWorld("admin");
    startRouter("/servers/demo-valheim-2/settings");
    await screen.findByRole("heading", { name: "Demo Valheim 2 settings" });
    expect(screen.queryByRole("button", { name: "Delete server" })).toBeNull();
    expect(screen.queryByText("Danger zone")).toBeNull();
  });

  it("opens Raw files to an admin, as the server does (F5)", async () => {
    stubViewport(1280);
    const world = stubWorld("admin");
    startRouter("/servers/demo-valheim-2/settings");
    const tabs = await screen.findByRole("navigation", {
      name: "Server sections",
    });
    expect(within(tabs).getByRole("link", { name: "Raw files" })).toBeTruthy();
    fireEvent.click(within(tabs).getByRole("link", { name: "Raw files" }));
    await waitFor(() => {
      expect(world.calls).toContain(
        "GET /api/v1/servers/demo-valheim-2/files/settings",
      );
    });
    expect(screen.queryByText("Owner and admins only")).toBeNull();
  });

  it("shows the fleet card's Raw files link to an admin (F5)", async () => {
    stubViewport(1280);
    stubWorld("admin");
    startRouter("/");
    await screen.findByRole("heading", { name: "Demo Valheim 2" });
    expect(
      screen.getAllByRole("link", { name: "Raw files" }).length,
    ).toBeGreaterThan(0);
  });

  it("keeps Raw files from an editor, with the reason (F5)", async () => {
    stubViewport(1280);
    const world = stubWorld("editor");
    const { router } = startRouter("/servers/demo-valheim-2/settings");
    const tabs = await screen.findByRole("navigation", {
      name: "Server sections",
    });
    expect(within(tabs).queryByRole("link", { name: "Raw files" })).toBeNull();
    await router.navigate({
      to: "/servers/$slug/raw",
      params: { slug: "demo-valheim-2" },
    });
    await screen.findByText("Owner and admins only");
    expect(world.calls.some((call) => call.includes("/files/"))).toBe(false);
  });

  it("wraps the server tabs on a phone instead of hiding them (F10)", async () => {
    stubViewport(390);
    stubWorld("owner");
    startRouter("/servers/demo-valheim-2/settings");
    const tabs = await screen.findByRole("navigation", {
      name: "Server sections",
    });
    const list = within(tabs).getByRole("list");
    expect(list.className).toContain("flex-wrap");
    expect(tabs.className).not.toContain("overflow-x-auto");
    expect(within(tabs).getByRole("link", { name: "Launch" })).toBeTruthy();
  });

  it("asks for the instance key on the owner's Add server page only (F11)", async () => {
    stubViewport(1280);
    for (const role of ["admin", "editor", "viewer"]) {
      const world = stubWorld(role);
      startRouter("/servers/new");
      await screen.findByText("Owner only");
      expect(
        world.calls.filter((call) => call.includes("/connectors/ssh-key")),
      ).toEqual([]);
      resetAfterEach();
    }
    const world = stubWorld("owner");
    startRouter("/servers/new");
    await screen.findByLabelText("Server folder");
    await waitFor(() => {
      expect(world.calls).toContain("GET /api/v1/connectors/ssh-key");
    });
  });
});
