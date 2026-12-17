// @vitest-environment jsdom
// The web findings of the Dialwarden Gate 2 Development check (Test
// Engineer, 9 Dec): N1 (title after sign-out), N2 (no notifications poll on
// Free), N2b (no entitlement fetch after sign-out), N4 (no refetch of a
// deleted server), N6 (a draft stays with its server), N7 (outside-edit
// author), N10 (Gone-in tooltip), N12 (one line per lint), N15 (planned
// revert on the calendar), N17 (option labels in chips and the Matrix) and
// N22 (the Plan page for a reader). N13 is in server-hooks.test.tsx.
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Setting } from "@dialwarden/packs-schema";
import {
  entitlementQuery,
  invalidatePlanDependent,
  keys,
  p4keys,
} from "../api/queries";
import type { Chip, LintEntry, Schedule } from "../api/schema";
import { signOut } from "../api/session";
import { InboxBell } from "../components/inbox-bell";
import { ChangeChip, chipText } from "../components/change-chip";
import { goneWords } from "../components/editor/setting-field";
import {
  calendarItemsOf,
  plannedRevertOf,
} from "../components/schedule-calendar";
import { distinctLint } from "../components/save-dialog";
import { authorCell, authorLine } from "../lib/author";
import { valueWordsOf, ValueWordsProvider } from "../lib/value-words";
import { entitlement, OWNER, paidFromUi } from "../test/fixtures";
import {
  renderWithProviders,
  resetAfterEach,
  stubFetch,
  stubViewport,
  testQueryClient,
  withSession,
  type Handler,
} from "../test/render";
import { startRouter } from "../test/start";
import { cellText } from "./matrix";

afterEach(resetAfterEach);

function serverItem(id: string, name: string, access = "write") {
  return {
    id,
    name,
    packId: "testpack",
    displayName: "Test Pack",
    os: "linux",
    connector: { kind: "local", root: `/srv/${id}` },
    hasPassword: false,
    demo: false,
    editable: true,
    access,
    createdAt: "2026-11-23T00:00:00Z",
    updatedAt: "2026-11-23T00:00:00Z",
    lastEditedAt: null,
  };
}

const SETTINGS: Setting[] = [
  {
    key: "expRate",
    label: "Exp rate",
    file: "settings",
    locator: { kind: "ini", section: null, key: "ExpRate" },
    type: "float",
    min: 0,
    max: 5,
    description: "How fast the experience grows.",
  },
  {
    key: "public",
    label: "List publicly",
    file: "settings",
    locator: { kind: "ini", section: null, key: "Public" },
    type: "enum",
    enum: [
      { value: 1, label: "Listed" },
      { value: 0, label: "By address only" },
    ],
    description: "Whether the server shows in the community list.",
  },
  {
    key: "preset",
    label: "World preset",
    file: "settings",
    locator: { kind: "ini", section: null, key: "Preset" },
    type: "enum",
    enum: [
      { value: "casual", label: "Casual" },
      { value: "hard", label: "Hard" },
    ],
    description: "The difficulty the world starts from.",
  },
  {
    key: "secretWord",
    label: "Secret word",
    file: "settings",
    locator: { kind: "ini", section: null, key: "Secret" },
    type: "enum",
    secret: true,
    enum: [{ value: "a", label: "Alpha" }],
    description: "A secret that never shows.",
  },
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
  settings: SETTINGS.slice(0, 1),
  rules: [],
  presets: [],
  hooksSupported: [],
  sources: [],
};

interface World {
  calls: string[];
}

function stubWorld(role = "owner", extra?: Handler): World {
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
      return {
        status: 200,
        body: {
          items: [serverItem("alpha", "Alpha"), serverItem("bravo", "Bravo")],
        },
      };
    }
    const one = /^\/api\/v1\/servers\/(alpha|bravo)$/.exec(path);
    if (method === "GET" && one !== null) {
      return {
        status: 200,
        body: serverItem(one[1] ?? "", one[1] === "alpha" ? "Alpha" : "Bravo"),
      };
    }
    const settings = /^\/api\/v1\/servers\/(alpha|bravo)\/settings$/.exec(path);
    if (method === "GET" && settings !== null) {
      return {
        status: 200,
        body: {
          serverId: settings[1],
          packId: "testpack",
          packVersion: "1.0",
          editable: true,
          access: "write",
          files: [],
          values: { expRate: 1 },
          lint: [],
        },
      };
    }
    if (method === "GET" && path === "/api/v1/games/testpack/settings-meta") {
      return { status: 200, body: META };
    }
    if (method === "GET" && /\/(history|status|hooks|pending)$/.test(path)) {
      return path.endsWith("/history")
        ? {
            status: 200,
            body: { entries: [], visibleLimit: null, hiddenCount: 0 },
          }
        : path.endsWith("/status")
          ? {
              status: 200,
              body: {
                state: "unknown",
                players: null,
                source: null,
                at: "2026-12-09T00:00:00Z",
                pending: 0,
              },
            }
          : { status: 200, body: { items: [] } };
    }
    if (
      method === "GET" &&
      (path === "/api/v1/drift" ||
        path === "/api/v1/schedules" ||
        path.startsWith("/api/v1/notifications"))
    ) {
      return { status: 200, body: { items: [], unread: 0 } };
    }
    if (method === "GET" && path === "/api/v1/plan/editable-servers") {
      return {
        status: 200,
        body: { max: 3, servers: ["alpha", "bravo"], chosen: [] },
      };
    }
    return undefined;
  });
  return world;
}

describe("Gate 2 web findings", () => {
  it("names the sign-in page in the tab after a sign-out (N1)", async () => {
    stubViewport(1280);
    stubWorld("owner", ([method, path]) =>
      method === "POST" && path === "/api/v1/auth/logout"
        ? { status: 204 }
        : undefined,
    );
    const { router } = startRouter("/settings/profile");
    await waitFor(() => {
      expect(document.title).toBe("Profile · Dialwarden");
    });
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: /^Account menu for/ }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/login");
    });
    await waitFor(() => {
      expect(document.title).toBe("Sign in · Dialwarden");
    });
  });

  it("asks for no entitlement once signed out (N2b)", async () => {
    const world = stubWorld("owner", ([method, path]) =>
      method === "POST" && path === "/api/v1/auth/logout"
        ? { status: 204 }
        : undefined,
    );
    const client = testQueryClient();
    withSession(client);
    function Watcher() {
      useQuery(entitlementQuery());
      return null;
    }
    render(
      <QueryClientProvider client={client}>
        <Watcher />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(world.calls).toContain("GET /api/v1/entitlement");
    });
    await signOut(client);
    const after = world.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      world.calls.slice(after).filter((call) => call.includes("entitlement")),
    ).toEqual([]);
  });

  it("never asks for the notifications once the plan turns Free (N2)", async () => {
    const world = stubWorld();
    const client = testQueryClient();
    withSession(client);
    client.setQueryData(keys.entitlement, paidFromUi());
    const { container } = renderWithProviders(<InboxBell />, client);
    await waitFor(() => {
      expect(world.calls).toContain("GET /api/v1/notifications?limit=50");
    });
    await screen.findByRole("button", { name: "Notifications" });
    const before = world.calls.length;
    // A plan switch writes the Free entitlement and invalidates the
    // plan-dependent queries in the same tick, before the bell renders.
    client.setQueryData(keys.entitlement, entitlement());
    invalidatePlanDependent(client);
    await waitFor(() => {
      expect(container.querySelector("button")).toBeNull();
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      world.calls
        .slice(before)
        .filter((call) => call.includes("/api/v1/notifications")),
    ).toEqual([]);
  });

  // The CI walk of the first N2 fix: with enabled a function on both
  // sides, a bell mounted before the entitlement arrived never polled.
  it("polls once the entitlement says Paid, also after a Free spell (N2)", async () => {
    const world = stubWorld();
    const client = testQueryClient();
    withSession(client);
    // Nothing cached: the bell mounts before the entitlement answers.
    renderWithProviders(<InboxBell />, client);
    await screen.findByRole("button", { name: "Notifications" });
    expect(world.calls).toContain("GET /api/v1/notifications?limit=50");
    // Free, then Paid again: the bell goes, comes back and asks again.
    client.setQueryData(keys.entitlement, entitlement());
    invalidatePlanDependent(client);
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Notifications" }),
      ).toBeNull();
    });
    const before = world.calls.length;
    client.setQueryData(keys.entitlement, paidFromUi());
    invalidatePlanDependent(client);
    await screen.findByRole("button", { name: "Notifications" });
    await waitFor(() => {
      expect(world.calls.slice(before)).toContain(
        "GET /api/v1/notifications?limit=50",
      );
    });
  });

  it.each([
    ["straight to its Settings", false],
    ["through the Fleet first", true],
  ])(
    "asks nothing of a deleted server after the delete, %s (N4)",
    async (_, viaFleet) => {
      stubViewport(1280);
      let deleted = false;
      const world = stubWorld("owner", ([method, path]) => {
        if (method === "DELETE" && path === "/api/v1/servers/alpha") {
          deleted = true;
          return { status: 204 };
        }
        if (deleted && path.startsWith("/api/v1/servers/alpha")) {
          return { status: 404, body: { error: "server_not_found" } };
        }
        if (deleted && method === "GET" && path === "/api/v1/servers") {
          return {
            status: 200,
            body: { items: [serverItem("bravo", "Bravo")] },
          };
        }
        return undefined;
      });
      const { router } = startRouter(
        viaFleet ? "/" : "/servers/alpha/settings",
      );
      if (viaFleet) {
        // The fleet list is cached with the server in it.
        await screen.findByRole("heading", { name: "Alpha" });
        await router.navigate({
          to: "/servers/$slug/settings",
          params: { slug: "alpha" },
        });
      }
      fireEvent.click(
        await screen.findByRole("button", { name: "Delete server" }),
      );
      const dialog = await screen.findByRole("alertdialog", {
        name: "Delete Alpha?",
      });
      const before = world.calls.length;
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Delete server" }),
      );
      await waitFor(() => {
        expect(router.state.location.pathname).toBe("/");
      });
      await screen.findByText("Server deleted");
      await new Promise((resolve) => setTimeout(resolve, 50));
      const after = world.calls
        .slice(before)
        .filter((call) => call.startsWith("GET /api/v1/servers/alpha"));
      expect(after, JSON.stringify(world.calls.slice(before))).toEqual([]);
      expect(world.calls.slice(before)).toContain("GET /api/v1/servers");
    },
  );

  // N4 pinned in unit tests (Test Engineer on PR 54): the delete cancels
  // the server's queries, takes it out of the cached list before leaving,
  // and invalidates the list without anything of the gone server.
  it("cancels, prunes and invalidates exactly the deleted server (N4)", async () => {
    stubViewport(1280);
    let deleted = false;
    stubWorld("owner", ([method, path]) => {
      if (method === "DELETE" && path === "/api/v1/servers/alpha") {
        deleted = true;
        return { status: 204 };
      }
      if (deleted && path.startsWith("/api/v1/servers/alpha")) {
        return { status: 404, body: { error: "server_not_found" } };
      }
      return undefined;
    });
    const { router, client } = startRouter("/");
    await screen.findByRole("heading", { name: "Alpha" });
    await router.navigate({
      to: "/servers/$slug/settings",
      params: { slug: "alpha" },
    });
    const cancel = vi.spyOn(client, "cancelQueries");
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const listAtLeave: string[][] = [];
    const unsubscribe = router.subscribe("onBeforeNavigate", () => {
      const list = client.getQueryData<{ items: { id: string }[] }>(
        p4keys.servers,
      );
      listAtLeave.push((list?.items ?? []).map((item) => item.id));
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete server" }),
    );
    fireEvent.click(
      within(
        await screen.findByRole("alertdialog", { name: "Delete Alpha?" }),
      ).getByRole("button", { name: "Delete server" }),
    );
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/");
    });
    unsubscribe();
    expect(cancel).toHaveBeenCalledWith({ queryKey: ["servers", "alpha"] });
    // When the page left, the cached fleet list no longer held the server.
    expect(listAtLeave[0]).toEqual(["bravo"]);
    // The list is invalidated, never the gone server's own answers.
    const listCall = invalidate.mock.calls.find(
      ([filters]) =>
        JSON.stringify(filters?.queryKey) === JSON.stringify(p4keys.servers) &&
        typeof filters?.predicate === "function",
    );
    expect(listCall).toBeDefined();
    const predicate = listCall?.[0]?.predicate as (query: {
      queryKey: readonly unknown[];
    }) => boolean;
    expect(predicate({ queryKey: ["servers"] })).toBe(true);
    expect(predicate({ queryKey: ["servers", "bravo", "status"] })).toBe(true);
    expect(predicate({ queryKey: ["servers", "alpha", "history"] })).toBe(
      false,
    );
    expect(client.getQueryData(["servers", "alpha"])).toBeUndefined();
  });

  it("keeps a settings draft with its own server (N6)", async () => {
    stubViewport(1280);
    stubWorld();
    const { router } = startRouter("/servers/alpha/settings");
    const field = (await screen.findByLabelText(
      "Exp rate",
    )) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "9" } });
    await screen.findByText(/1 setting changed/);
    await router.navigate({
      to: "/servers/$slug/settings",
      params: { slug: "bravo" },
    });
    await screen.findByRole("heading", { name: "Bravo settings" });
    const fresh = (await screen.findByLabelText(
      "Exp rate",
    )) as HTMLInputElement;
    await waitFor(() => {
      expect(fresh.value).toBe("1");
    });
    expect(screen.queryByText(/setting changed/)).toBeNull();
  });

  // N8: restoring the version already in the file answers 422 no_change;
  // the page says so, not that the restore failed. N23: a schedule's revert
  // has its own words.
  it("says a version is already in the file and names a scheduled revert (N8, N23)", async () => {
    stubViewport(1280);
    const entry = {
      changeSetId: "cs-1",
      at: "2026-12-09T01:00:00Z",
      author: "Owner Quinn",
      cause: "schedule_revert",
      status: "applied",
      chips: [],
      snapshots: [
        {
          id: "snap-1",
          fileId: "settings",
          kind: "before",
          at: "2026-12-09T01:00:00Z",
        },
      ],
    };
    stubWorld("owner", ([method, path]) => {
      if (method === "GET" && path === "/api/v1/servers/alpha/history") {
        return {
          status: 200,
          body: { entries: [entry], visibleLimit: null, hiddenCount: 0 },
        };
      }
      if (method === "POST" && path === "/api/v1/snapshots/snap-1/restore") {
        return { status: 422, body: { error: "no_change" } };
      }
      return undefined;
    });
    startRouter("/servers/alpha/history");
    await screen.findByText("Scheduled change reverted");
    fireEvent.click(
      screen.getByRole("button", { name: /^Restore (this|the version)/ }),
    );
    await screen.findByText("This version is already in the file");
    expect(
      screen.getByText(
        "The file already holds these values; nothing was written.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("The version was not restored")).toBeNull();
  });

  // Code Reviewer M1 on PR 53: a cause this build does not know never
  // crashes History; it reads "Change" with the plain history icon.
  it("shows an unknown cause without crashing the History page", async () => {
    stubViewport(1280);
    stubWorld("owner", ([method, path]) =>
      method === "GET" && path === "/api/v1/servers/alpha/history"
        ? {
            status: 200,
            body: {
              entries: [
                {
                  changeSetId: "cs-new",
                  at: "2026-12-09T01:00:00Z",
                  author: "Owner Quinn",
                  cause: "something_new",
                  status: "applied",
                  chips: [],
                  snapshots: [],
                },
              ],
              visibleLimit: null,
              hiddenCount: 0,
            },
          }
        : undefined,
    );
    startRouter("/servers/alpha/history");
    await screen.findByText("Change");
    expect(screen.queryByText("something_new")).toBeNull();
    expect(screen.getByText("by Owner Quinn")).toBeTruthy();
  });

  // Code Reviewer M2 on PR 53: the first file already holds the version
  // (422 no_change); the second is still restored and the toast says so.
  it("restores the next file when the first already holds the version", async () => {
    stubViewport(1280);
    const posts: string[] = [];
    const entry = {
      changeSetId: "cs-two",
      at: "2026-12-09T01:00:00Z",
      author: "Owner Quinn",
      cause: "app",
      status: "applied",
      chips: [],
      snapshots: [
        {
          id: "snap-a",
          fileId: "settings",
          kind: "before",
          at: "2026-12-09T01:00:00Z",
        },
        {
          id: "snap-b",
          fileId: "launch",
          kind: "before",
          at: "2026-12-09T01:00:00Z",
        },
      ],
    };
    stubWorld("owner", ([method, path]) => {
      if (method === "GET" && path === "/api/v1/servers/alpha/history") {
        return {
          status: 200,
          body: { entries: [entry], visibleLimit: null, hiddenCount: 0 },
        };
      }
      if (method === "POST" && path === "/api/v1/snapshots/snap-a/restore") {
        posts.push("snap-a");
        return { status: 422, body: { error: "no_change" } };
      }
      if (method === "POST" && path === "/api/v1/snapshots/snap-b/restore") {
        posts.push("snap-b");
        return {
          status: 200,
          body: {
            id: "cs-r",
            serverId: "alpha",
            status: "applied",
            cause: "rollback",
            author: "Owner Quinn",
            createdAt: "2026-12-09T02:00:00Z",
            updatedAt: "2026-12-09T02:00:00Z",
            appliedAt: "2026-12-09T02:00:00Z",
            restoreOf: "snap-b",
            diff: { semantic: [], text: [] },
            lint: [],
            conflict: null,
            error: null,
            secretsRestored: 0,
          },
        };
      }
      return undefined;
    });
    startRouter("/servers/alpha/history");
    fireEvent.click(
      await screen.findByRole("button", {
        name: /^Restore (this|the version)/,
      }),
    );
    await screen.findByText("Version restored");
    expect(posts).toEqual(["snap-a", "snap-b"]);
    expect(screen.queryByText("The version was not restored")).toBeNull();
    expect(screen.queryByText(/only partly restored/)).toBeNull();
    expect(
      screen.queryByText("This version is already in the file"),
    ).toBeNull();
  });

  it("tells a reader on the Plan page which servers are read only for them (N22)", async () => {
    stubViewport(1280);
    stubWorld("viewer");
    startRouter("/settings/plan");
    await screen.findByRole("heading", {
      name: "Every server is editable on this plan",
    });
    expect(screen.getAllByText("Read only for you")).toHaveLength(2);
    expect(screen.queryByText("Editable")).toBeNull();
    expect(
      screen.getByText(/your role and grants decide which of them you edit/),
    ).toBeTruthy();
  });

  it("shows the owner the servers as Editable, with no reader note (N22)", async () => {
    stubViewport(1280);
    stubWorld("owner");
    startRouter("/settings/plan");
    await screen.findByRole("heading", {
      name: "Every server is editable on this plan",
    });
    expect(screen.getAllByText("Editable")).toHaveLength(2);
    expect(screen.queryByText("Read only for you")).toBeNull();
    expect(screen.queryByText(/your role and grants decide/)).toBeNull();
  });

  // Test Engineer on PR 69: the plan page names the operating system as a
  // person writes it, on Paid's list and on Free's chooser.
  it("words the operating system on the Plan page", async () => {
    stubViewport(1280);
    stubWorld("owner");
    startRouter("/settings/plan");
    await screen.findByRole("heading", {
      name: "Every server is editable on this plan",
    });
    expect(screen.getAllByText(/ · Linux$/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/ · linux$/)).toBeNull();
    resetAfterEach();
    stubViewport(1280);

    stubWorld("owner", ([method, path]) =>
      method === "GET" && path === "/api/v1/entitlement"
        ? { status: 200, body: entitlement() }
        : undefined,
    );
    startRouter("/settings/plan");
    const choice = await screen.findByRole("checkbox", { name: /Alpha/ });
    expect(choice.closest("div")?.textContent).toMatch(/ · Linux/);
    expect(document.body.textContent).not.toMatch(/ · linux/);
  });
});

describe("Gate 2 web wording", () => {
  it("never writes 'by outside the app' (N7)", () => {
    expect(authorLine("Owner Quinn")).toBe("by Owner Quinn");
    expect(authorLine("outside the app")).toBeNull();
    expect(authorLine("outside the app (demo simulation)")).toBe(
      "noticed by the demo simulation",
    );
    expect(authorCell("outside the app")).toBe("Outside Dialwarden");
    expect(authorCell("owner@example.test")).toBe("owner@example.test");
  });

  it("words the Gone-in badge as the note does (N10)", () => {
    const words = goneWords("3.0");
    expect(words).toBe(
      "Version 3.0 of the game no longer uses this setting. It stays in the file, and an edit changes only this line.",
    );
    expect(words).not.toMatch(/no longer writes/);
  });

  it("keeps one line per lint warning (N12)", () => {
    const entry = (settingKey: string): LintEntry => ({
      fileId: "settings",
      settingKey,
      code: "rule",
      severity: "warning",
      message:
        "The -players launch value and ServerPlayerMaxNum differ: the game uses the launch value.",
      line: null,
      column: null,
      serverEvaluated: false,
    });
    const twice = [entry("Launch.Players"), entry("ServerPlayerMaxNum")];
    expect(distinctLint(twice)).toHaveLength(1);
    expect(
      distinctLint([twice[0] as LintEntry, { ...entry("x"), line: 4 }]),
    ).toHaveLength(2);
  });

  it("puts a planned revert on the calendar before the run (N15)", () => {
    const base = {
      id: "s1",
      serverId: "alpha",
      name: "Weekend",
      author: "Owner",
      kind: "once",
      runAt: "2026-12-12T18:00:00.000Z",
      cron: null,
      timezone: "Europe/Lisbon",
      revertAt: "2026-12-14T08:00:00.000Z",
      revertAfterMinutes: null,
      runHooks: "none",
      edits: [],
      state: "active",
      pausedReason: null,
      nextRunAt: "2026-12-12T18:00:00.000Z",
      revertDueAt: null,
      lastRunAt: null,
      lastResult: null,
      lastChangeSetId: null,
      lastRevertAt: null,
      lastRevertResult: null,
      createdAt: "2026-12-09T00:00:00Z",
      updatedAt: "2026-12-09T00:00:00Z",
    } as unknown as Schedule;
    expect(plannedRevertOf(base)).toBe("2026-12-14T08:00:00.000Z");
    const items = calendarItemsOf([base], { year: 2026, month: 12 });
    const revert = items.find((item) => item.kind === "revert");
    expect(revert?.label).toBe("Revert planned");
    expect(revert?.day).toBe("2026-12-14");
    // A delay after the run, before it is due.
    const delayed = {
      ...base,
      revertAt: null,
      revertAfterMinutes: 90,
    } as Schedule;
    expect(plannedRevertOf(delayed)).toBe("2026-12-12T19:30:00.000Z");
    // A paused schedule plans nothing (Test Engineer G3 on PR 54).
    const paused = { ...base, state: "paused" } as Schedule;
    expect(plannedRevertOf(paused)).toBeNull();
    expect(
      calendarItemsOf([paused], { year: 2026, month: 12 }).filter(
        (item) => item.kind === "revert",
      ),
    ).toEqual([]);
    // Once due, the server's revertDueAt decides, not the plan.
    const due = {
      ...base,
      nextRunAt: null,
      revertDueAt: "2026-12-14T08:00:00.000Z",
    } as Schedule;
    expect(plannedRevertOf(due)).toBeNull();
    expect(
      calendarItemsOf([due], { year: 2026, month: 12 }).filter(
        (item) => item.kind === "revert",
      ),
    ).toHaveLength(1);
  });

  it("words values with the pack's option labels (N17)", () => {
    const words = valueWordsOf(SETTINGS);
    expect(words("public", 1)).toBe("Listed");
    expect(words("public", "0")).toBe("By address only");
    expect(words("preset", "hard")).toBe("Hard");
    expect(words("expRate", 2)).toBeUndefined();
    expect(words("secretWord", "a")).toBeUndefined();
    expect(words(null, 1)).toBeUndefined();
    const chip: Chip = {
      kind: "changed",
      fileId: "settings",
      settingKey: "preset",
      label: "World preset",
      from: "hard",
      to: "casual",
      restartRequired: false,
    };
    expect(chipText(chip)).toBe("World preset: hard → casual");
    expect(chipText(chip, words)).toBe("World preset: Hard → Casual");
    const row = {
      key: "public",
      label: "List publicly",
      group: "Server",
      secret: false,
      values: { a: 1, b: 0 },
      differs: true,
    };
    expect(cellText(row, "a", words)).toBe("Listed");
    expect(cellText(row, "b", words)).toBe("By address only");
    expect(cellText(row, "b")).toBe("0");
  });

  it("renders a chip with the labels of the page's pack (N17)", () => {
    const chip: Chip = {
      kind: "changed",
      fileId: "settings",
      settingKey: "public",
      label: "List publicly",
      from: 1,
      to: 0,
      restartRequired: false,
    };
    render(
      <ValueWordsProvider settings={SETTINGS}>
        <ul>
          <ChangeChip chip={chip} />
        </ul>
      </ValueWordsProvider>,
    );
    expect(
      screen.getByText("List publicly: Listed → By address only"),
    ).toBeTruthy();
  });
});
