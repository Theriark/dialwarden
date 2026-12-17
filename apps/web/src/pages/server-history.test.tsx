// @vitest-environment jsdom
// The history timeline: the row, the one-click restore and, since the P8
// live check (F1, F3), who may restore what - a viewer reads, an editor
// restores plain files, a shell-read file needs an admin - and the state of
// a server address that is not in the caller's fleet.
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HistoryEntry, HistorySnapshot, SignedIn } from "../api/schema";
import { entitlement, OWNER } from "../test/fixtures";
import {
  resetAfterEach,
  stubFetch,
  stubViewport,
  type Handler,
} from "../test/render";
import { startRouter } from "../test/start";
import {
  ADMIN_ONLY_REASON,
  restoreAccessOf,
  restoreLabel,
  shellFileIds,
  snapshotsToRestore,
  TimelineRow,
} from "./server-history";

// The restore action names what it puts back (Gate 2 re-walk wording).
const RESTORE_ACTION = /^Restore (this|the version)/;

afterEach(resetAfterEach);

function entry(overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    changeSetId: "cs-1",
    at: "2026-11-23T12:00:00Z",
    author: "owner@example.test",
    cause: "app",
    status: "applied",
    chips: [
      {
        kind: "changed",
        fileId: "settings",
        settingKey: "expRate",
        label: "Exp rate",
        from: 1,
        to: 2,
        restartRequired: true,
      },
    ],
    snapshots: [
      {
        id: "snap-1",
        fileId: "settings",
        kind: "before",
        at: "2026-11-23T12:00:00Z",
      },
    ],
    ...overrides,
  };
}

// Gate 2 re-walk: the restore action says what it puts back, and a
// withdrawn pending change (DIAL-27) says who withdrew it.
describe("restore wording and withdrawn entries", () => {
  const snap = (kind: string): HistorySnapshot => ({
    id: `snap-${kind}`,
    fileId: "settings",
    kind,
    at: "2026-11-23T12:00:00Z",
  });

  it("names the version each kind of entry puts back", () => {
    const before = entry({
      snapshots: [snap("before"), { ...snap("after"), id: "snap-after" }],
    });
    expect(restoreLabel(before)).toBe("Restore the version before this change");
    expect(
      restoreLabel(entry({ cause: "external", snapshots: [snap("external")] })),
    ).toBe("Restore this edited version");
    expect(
      restoreLabel(entry({ cause: "import", snapshots: [snap("import")] })),
    ).toBe("Restore this first imported version");
    expect(
      restoreLabel(entry({ cause: "app", snapshots: [snap("after")] })),
    ).toBe("Restore this version");
  });

  it("shows the wording on the button of an outside edit and of a change", () => {
    const { unmount } = render(
      <ol>
        <TimelineRow
          entry={entry({ cause: "external", snapshots: [snap("external")] })}
          last
          onRestore={() => undefined}
          restoring={false}
        />
      </ol>,
    );
    expect(
      screen.getByRole("button", { name: "Restore this edited version" }),
    ).toBeTruthy();
    unmount();
    render(
      <ol>
        <TimelineRow
          entry={entry()}
          last
          onRestore={() => undefined}
          restoring={false}
        />
      </ol>,
    );
    expect(
      screen.getByRole("button", {
        name: "Restore the version before this change",
      }),
    ).toBeTruthy();
  });

  it("says who withdrew a pending change, and offers no restore", () => {
    render(
      <ol>
        <TimelineRow
          entry={entry({
            status: "withdrawn",
            withdrawnBy: "Editor",
            snapshots: [],
          })}
          last
          onRestore={() => undefined}
          restoring={false}
        />
      </ol>,
    );
    expect(screen.getByText("Pending change withdrawn by Editor")).toBeTruthy();
    expect(screen.getByText("Withdrawn before it was written")).toBeTruthy();
    expect(screen.queryByRole("button", { name: RESTORE_ACTION })).toBeNull();
  });
});

describe("TimelineRow", () => {
  it("shows the cause, author, time and the chips of a change", () => {
    render(
      <ol>
        <TimelineRow
          entry={entry()}
          last
          onRestore={() => {
            /* not used here */
          }}
          restoring={false}
        />
      </ol>,
    );
    expect(screen.getByText("Changed in Dialwarden")).toBeTruthy();
    expect(screen.getByText(/owner@example\.test/)).toBeTruthy();
    expect(screen.getByText("Exp rate: 1 → 2")).toBeTruthy();
  });

  it("marks an outside edit and a pending change", () => {
    render(
      <ol>
        <TimelineRow
          entry={entry({ cause: "external", status: "pending" })}
          last
          onRestore={() => {
            /* not used here */
          }}
          restoring={false}
        />
      </ol>,
    );
    expect(screen.getByText("Edited outside Dialwarden")).toBeTruthy();
    expect(screen.getByText("Waiting for the server to stop")).toBeTruthy();
  });

  it("offers one-click restore and names the entry when asked", () => {
    const onRestore = vi.fn();
    render(
      <ol>
        <TimelineRow
          entry={entry()}
          last
          onRestore={onRestore}
          restoring={false}
        />
      </ol>,
    );
    screen.getByRole("button", { name: RESTORE_ACTION }).click();
    expect(onRestore).toHaveBeenCalledWith(entry());
  });

  it("says when an entry holds no stored version", () => {
    render(
      <ol>
        <TimelineRow
          entry={entry({ snapshots: [] })}
          last
          onRestore={() => {
            /* not used here */
          }}
          restoring={false}
        />
      </ol>,
    );
    expect(screen.getByText("Nothing to restore for this entry")).toBeTruthy();
  });

  it("shows no restore control to a reader", () => {
    render(
      <ol>
        <TimelineRow
          entry={entry()}
          last
          onRestore={() => {
            /* not used here */
          }}
          restoring={false}
          access="read-only"
        />
      </ol>,
    );
    expect(screen.queryByRole("button", { name: RESTORE_ACTION })).toBeNull();
    expect(screen.getByText("Changed in Dialwarden")).toBeTruthy();
  });

  it("keeps the control off with the reason when a version needs an admin", () => {
    const onRestore = vi.fn();
    render(
      <ol>
        <TimelineRow
          entry={entry()}
          last
          onRestore={onRestore}
          restoring={false}
          access="admin-only"
        />
      </ol>,
    );
    const button = screen.getByRole("button", {
      name: RESTORE_ACTION,
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-describedby")).toBe("cs-1-restore-reason");
    expect(screen.getByText(ADMIN_ONLY_REASON).id).toBe("cs-1-restore-reason");
    button.click();
    expect(onRestore).not.toHaveBeenCalled();
  });
});

describe("restoreAccessOf", () => {
  const launchEntry = entry({
    snapshots: [
      { id: "l-before", fileId: "launch", kind: "before", at: "2026-11-23" },
      { id: "l-after", fileId: "launch", kind: "after", at: "2026-11-23" },
    ],
  });
  const shell = shellFileIds([
    {
      id: "settings",
      paths: { linux: ["Settings.ini"] },
      adapter: "ini",
      encoding: "utf-8",
      applyPolicy: "anytime",
    },
    {
      id: "launch",
      paths: { linux: ["start.sh"] },
      adapter: "launch",
      encoding: "utf-8",
      applyPolicy: "stopped-only",
    },
  ]);

  it("names the shell-read files of a pack by their adapter", () => {
    expect([...shell]).toEqual(["launch"]);
  });

  it("lets a viewer, an unknown role and nobody read only", () => {
    expect(restoreAccessOf("viewer", entry(), shell)).toBe("read-only");
    expect(restoreAccessOf("guest", entry(), shell)).toBe("read-only");
    expect(restoreAccessOf(null, entry(), shell)).toBe("read-only");
  });

  it("lets an editor restore a plain file but not a shell-read one", () => {
    expect(restoreAccessOf("editor", entry(), shell)).toBe("allowed");
    expect(restoreAccessOf("editor", launchEntry, shell)).toBe("admin-only");
    // Unknown pack files (meta not loaded): the server's check answers.
    expect(restoreAccessOf("editor", launchEntry, new Set())).toBe("allowed");
  });

  it("lets the owner and an admin restore every file", () => {
    expect(restoreAccessOf("owner", launchEntry, shell)).toBe("allowed");
    expect(restoreAccessOf("admin", launchEntry, shell)).toBe("allowed");
  });

  it("reads only when the server says the grant is read, whatever the role (L22)", () => {
    expect(restoreAccessOf("editor", entry(), shell, "read")).toBe("read-only");
    expect(restoreAccessOf("editor", entry(), shell, "write")).toBe("allowed");
    expect(restoreAccessOf("owner", entry(), shell, "write")).toBe("allowed");
  });
});

const SERVER = {
  id: "home",
  name: "Home",
  packId: "testpack",
  displayName: "Test Pack",
  os: "linux",
  connector: { kind: "local", root: "/srv/home" },
  hasPassword: false,
  demo: false,
  editable: true,
  access: "write",
  createdAt: "2026-11-23T00:00:00Z",
  updatedAt: "2026-11-23T00:00:00Z",
  lastEditedAt: null,
};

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
    {
      id: "launch",
      paths: { linux: ["start.sh"] },
      adapter: "launch",
      encoding: "utf-8",
      applyPolicy: "stopped-only",
    },
  ],
  settings: [],
  rules: [],
  presets: [],
  hooksSupported: [],
  sources: [],
};

const HISTORY = {
  entries: [
    entry(),
    entry({
      changeSetId: "cs-2",
      at: "2026-11-22T12:00:00Z",
      chips: [
        {
          kind: "changed",
          fileId: "launch",
          settingKey: "Launch.Port",
          label: "Port",
          from: 8211,
          to: 8212,
          restartRequired: true,
        },
      ],
      snapshots: [
        {
          id: "snap-launch",
          fileId: "launch",
          kind: "before",
          at: "2026-11-22T12:00:00Z",
        },
      ],
    }),
  ],
  visibleLimit: null,
  hiddenCount: 0,
};

function session(role: string): SignedIn {
  return { ...OWNER, user: { ...OWNER.user, role } };
}

function stubWorld(who: SignedIn, extra?: Handler) {
  return stubFetch((route, init) => {
    const special = extra?.(route, init);
    if (special !== undefined) {
      return special;
    }
    const [method, path] = route;
    if (method === "GET" && path === "/api/v1/setup") {
      return { status: 200, body: { required: false } };
    }
    if (method === "GET" && path === "/api/v1/auth/session") {
      return { status: 200, body: who };
    }
    if (method === "GET" && path === "/api/v1/entitlement") {
      return { status: 200, body: entitlement({ plan: "paid" }) };
    }
    if (method === "GET" && path === "/api/v1/servers/home") {
      return { status: 200, body: SERVER };
    }
    if (method === "GET" && path === "/api/v1/servers/home/history") {
      return { status: 200, body: HISTORY };
    }
    if (method === "GET" && path === "/api/v1/servers/home/pending") {
      return { status: 200, body: { items: [] } };
    }
    if (method === "GET" && path === "/api/v1/servers/home/hooks") {
      return {
        status: 200,
        body: {
          packId: "testpack",
          hooksSupported: [],
          hook: null,
          probes: [],
          available: { save: null, stop: null, start: null, restart: null },
          updatedAt: null,
          updatedBy: null,
        },
      };
    }
    if (method === "GET" && path === "/api/v1/servers/home/status") {
      return {
        status: 200,
        body: {
          state: "unknown",
          players: null,
          source: null,
          at: "2026-11-24T18:00:00Z",
          pending: 0,
        },
      };
    }
    if (method === "GET" && path === "/api/v1/games/testpack/settings-meta") {
      return { status: 200, body: META };
    }
    return undefined;
  });
}

/** One pending change set, and a stop hook the server can run. */
function pendingWorld(access: "read" | "write"): Handler {
  return ([method, path]) => {
    if (method === "GET" && path === "/api/v1/servers/home") {
      return { status: 200, body: { ...SERVER, access } };
    }
    if (method === "GET" && path === "/api/v1/servers/home/pending") {
      return {
        status: 200,
        body: {
          items: [
            {
              id: "cs-pending",
              serverId: "home",
              status: "pending",
              cause: "app",
              author: "editor@example.test",
              createdAt: "2026-11-24T12:00:00Z",
              updatedAt: "2026-11-24T12:00:00Z",
              appliedAt: null,
              restoreOf: null,
              diff: {
                semantic: [
                  {
                    kind: "changed",
                    fileId: "launch",
                    settingKey: "Launch.Port",
                    label: "Port",
                    from: 8211,
                    to: 8212,
                    restartRequired: true,
                  },
                ],
                text: [],
              },
              lint: [],
              conflict: null,
              error: null,
            },
          ],
        },
      };
    }
    if (method === "GET" && path === "/api/v1/servers/home/hooks") {
      return {
        status: 200,
        body: {
          packId: "testpack",
          hooksSupported: ["stop"],
          hook: null,
          probes: [],
          available: {
            save: null,
            stop: "dockerProxy",
            start: null,
            restart: null,
          },
          updatedAt: null,
          updatedBy: null,
        },
      };
    }
    return undefined;
  };
}

describe("ServerHistoryPage", () => {
  it("shows a viewer the timeline with the read-only sentence and no restore control (F1)", async () => {
    stubViewport(1280);
    const sent: string[] = [];
    stubWorld(session("viewer"), ([method, path]) => {
      if (method === "POST") {
        sent.push(path);
      }
      return undefined;
    });
    startRouter("/servers/home/history");
    await screen.findByText("Home history");
    expect(
      screen.getByText(
        /You are signed in as viewer: you read this history\. The owner, an admin or an editor with write access restores a version\./,
      ),
    ).toBeTruthy();
    expect(screen.getAllByText("Changed in Dialwarden").length).toBe(2);
    expect(screen.queryByRole("button", { name: RESTORE_ACTION })).toBeNull();
    expect(sent).toEqual([]);
  });

  it("gives an editor the restore of a plain file and keeps the launch file for an admin (F1)", async () => {
    stubViewport(1280);
    stubWorld(session("editor"));
    startRouter("/servers/home/history");
    await screen.findByText("Home history");
    expect(screen.queryByText(/You are signed in as/)).toBeNull();
    // The launch row is known once the pack meta answered.
    await screen.findByText(ADMIN_ONLY_REASON);
    const buttons = screen.getAllByRole("button", {
      name: RESTORE_ACTION,
    }) as HTMLButtonElement[];
    expect(buttons.map((button) => button.disabled)).toEqual([false, true]);
  });

  it("shows an editor with a read grant no restore control and names the grant (L22)", async () => {
    stubViewport(1280);
    stubWorld(session("editor"), ([method, path]) => {
      if (method === "GET" && path === "/api/v1/servers/home") {
        return { status: 200, body: { ...SERVER, access: "read" } };
      }
      return undefined;
    });
    startRouter("/servers/home/history");
    await screen.findByText("Home history");
    expect(
      screen.getByText(
        /You are signed in as editor with read access to this server: you read this history\. A write grant from the owner or an admin restores a version\./,
      ),
    ).toBeTruthy();
    expect(screen.getAllByText("Changed in Dialwarden").length).toBe(2);
    expect(screen.queryByRole("button", { name: RESTORE_ACTION })).toBeNull();
  });

  // P10-B2 review L1 and test check G2: the stop button of the pending list
  // follows the grant too, with its own reason.
  it("keeps the pending-list stop off for an editor with a read grant (L22)", async () => {
    stubViewport(1280);
    stubWorld(session("editor"), pendingWorld("read"));
    startRouter("/servers/home/history");
    await screen.findByText("Waiting for the server to stop");
    const stop = screen.getByRole("button", {
      name: "Stop the server now",
    }) as HTMLButtonElement;
    expect(stop.disabled).toBe(true);
    expect(stop.getAttribute("title")).toBe(
      "Running a hook needs write access to this server",
    );
  });

  // Gate 2 H1-b: a pending raw edit names the file, not the pack's file id.
  it("names the file of a pending text edit (H1-b)", async () => {
    stubViewport(1280);
    const pendingText = {
      id: "cs-pending-text",
      serverId: "home",
      status: "pending",
      cause: "app",
      author: "Editor",
      createdAt: "2026-11-24T12:00:00Z",
      updatedAt: "2026-11-24T12:00:00Z",
      appliedAt: null,
      restoreOf: null,
      diff: {
        semantic: [],
        text: [{ fileId: "settings", unifiedDiff: "@@ -1 +1 @@" }],
      },
      lint: [],
      conflict: null,
      error: null,
    };
    const textOnly: Handler = (route, init) => {
      const [method, path] = route;
      if (method === "GET" && path === "/api/v1/servers/home/pending") {
        return { status: 200, body: { items: [pendingText] } };
      }
      return pendingWorld("write")(route, init);
    };
    stubWorld(session("editor"), textOnly);
    startRouter("/servers/home/history");
    expect(await screen.findByText("Settings.ini: text edited")).toBeTruthy();
    expect(screen.queryByText("settings: text edited")).toBeNull();
  });

  // DIAL-27: a pending change can be withdrawn by a writer, after a
  // confirm; a read grant sees no Withdraw.
  it("withdraws a pending change after the confirm (DIAL-27)", async () => {
    stubViewport(1280);
    const posted: string[] = [];
    stubWorld(session("editor"), (route, init) => {
      const [method, path] = route;
      if (method === "POST") {
        posted.push(path);
        if (path === "/api/v1/change-sets/cs-pending/withdraw") {
          return {
            status: 200,
            body: { id: "cs-pending", status: "withdrawn" },
          };
        }
      }
      return pendingWorld("write")(route, init);
    });
    startRouter("/servers/home/history");
    await screen.findByText("Waiting for the server to stop");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Withdraw" }));
    // Nothing is sent before the confirm.
    expect(posted).toEqual([]);
    await screen.findByText("Withdraw this pending change?");
    const dialog = screen.getByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Withdraw" }));
    await waitFor(() => {
      expect(posted).toEqual(["/api/v1/change-sets/cs-pending/withdraw"]);
    });
    expect(await screen.findByText("Pending change withdrawn")).toBeTruthy();
  });

  it("offers no Withdraw to an editor with a read grant (DIAL-27)", async () => {
    stubViewport(1280);
    stubWorld(session("editor"), pendingWorld("read"));
    startRouter("/servers/home/history");
    await screen.findByText("Waiting for the server to stop");
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
  });

  it("offers the pending-list stop to an editor with a write grant", async () => {
    stubViewport(1280);
    stubWorld(session("editor"), pendingWorld("write"));
    startRouter("/servers/home/history");
    await screen.findByText("Waiting for the server to stop");
    const stop = screen.getByRole("button", {
      name: "Stop the server now",
    }) as HTMLButtonElement;
    expect(stop.disabled).toBe(false);
    expect(stop.getAttribute("title")).toBeNull();
  });

  // P10-A L9: the server counts the secret settings a restore set back; the
  // page says so in plain words and keeps it until dismissed.
  it("tells plainly when a restore put secrets back to an earlier value (L9)", async () => {
    stubViewport(1280);
    const restored = (secretsRestored: number) => ({
      status: 200,
      body: {
        id: "cs-r",
        serverId: "home",
        status: "applied",
        cause: "rollback",
        author: "Owner Person",
        createdAt: "2026-12-07T10:00:00Z",
        updatedAt: "2026-12-07T10:00:00Z",
        appliedAt: "2026-12-07T10:00:00Z",
        restoreOf: "snap-1",
        diff: { semantic: [], text: [] },
        lint: [],
        conflict: null,
        error: null,
        secretsRestored,
      },
    });
    let secrets = 2;
    stubWorld(OWNER, ([method, path]) =>
      method === "POST" && path === "/api/v1/snapshots/snap-1/restore"
        ? restored(secrets)
        : undefined,
    );
    startRouter("/servers/home/history");
    const user = userEvent.setup();
    const buttons = await screen.findAllByRole("button", {
      name: RESTORE_ACTION,
    });
    await user.click(buttons[0] as HTMLElement);
    await screen.findByText("Version restored");
    // Once in the toast, once on the page where it stays.
    expect(
      screen.getAllByText(
        /This restore put back 2 secret settings to an earlier value\./,
      ),
    ).toHaveLength(2);
    expect(
      screen.getByText(/A password or key now holds an older value/),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => {
      expect(
        screen.queryByText(/A password or key now holds an older value/),
      ).toBeNull();
    });
    // A restore that sets no secret back says nothing about secrets.
    secrets = 0;
    await user.click(
      (
        await screen.findAllByRole("button", {
          name: RESTORE_ACTION,
        })
      )[0] as HTMLElement,
    );
    await waitFor(() => {
      expect(screen.getAllByText("Version restored").length).toBeGreaterThan(0);
    });
    expect(
      screen.queryByText(/A password or key now holds an older value/),
    ).toBeNull();
  });

  // Code review L1 of PR 42: the second file's request throws after the
  // first put a secret back; the partial restore and the secret are told.
  it("keeps the secrets notice when a later file of the restore fails (L9)", async () => {
    stubViewport(1280);
    const both = entry({
      changeSetId: "cs-both",
      snapshots: [
        {
          id: "snap-a",
          fileId: "settings",
          kind: "before",
          at: "2026-11-23T12:00:00Z",
        },
        {
          id: "snap-b",
          fileId: "launch",
          kind: "before",
          at: "2026-11-23T12:00:00Z",
        },
      ],
    });
    stubWorld(OWNER, ([method, path]) => {
      if (method === "GET" && path === "/api/v1/servers/home/history") {
        return {
          status: 200,
          body: { entries: [both], visibleLimit: null, hiddenCount: 0 },
        };
      }
      if (method === "POST" && path === "/api/v1/snapshots/snap-a/restore") {
        return {
          status: 200,
          body: {
            id: "cs-r1",
            serverId: "home",
            status: "applied",
            cause: "rollback",
            author: "Owner Person",
            createdAt: "2026-12-07T10:00:00Z",
            updatedAt: "2026-12-07T10:00:00Z",
            appliedAt: "2026-12-07T10:00:00Z",
            restoreOf: "snap-a",
            diff: { semantic: [], text: [] },
            lint: [],
            conflict: null,
            error: null,
            secretsRestored: 1,
          },
        };
      }
      if (method === "POST" && path === "/api/v1/snapshots/snap-b/restore") {
        return { status: 500, body: { error: "internal" } };
      }
      return undefined;
    });
    startRouter("/servers/home/history");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: RESTORE_ACTION }),
    );
    await screen.findByText("The version was only partly restored");
    expect(
      screen.getByText(
        /^1 file holds the older values; the next one did not\. The server hit an error\. Check its log\. This restore put back 1 secret setting to an earlier value\.$/,
      ),
    ).toBeTruthy();
    expect(screen.queryByText("The version was not restored")).toBeNull();
    expect(
      screen.getByText(/A password or key now holds an older value/),
    ).toBeTruthy();
  });

  // Test Engineer T1: the secrets of every file of one click are summed.
  it("adds up the secrets of every file of one restore (L9)", async () => {
    stubViewport(1280);
    const both = entry({
      changeSetId: "cs-sum",
      snapshots: [
        {
          id: "snap-a",
          fileId: "settings",
          kind: "before",
          at: "2026-11-23T12:00:00Z",
        },
        {
          id: "snap-b",
          fileId: "launch",
          kind: "before",
          at: "2026-11-23T12:00:00Z",
        },
      ],
    });
    const applied = (restoreOf: string, secretsRestored: number) => ({
      status: 200,
      body: {
        id: `cs-${restoreOf}`,
        serverId: "home",
        status: "applied",
        cause: "rollback",
        author: "Owner Person",
        createdAt: "2026-12-07T10:00:00Z",
        updatedAt: "2026-12-07T10:00:00Z",
        appliedAt: "2026-12-07T10:00:00Z",
        restoreOf,
        diff: { semantic: [], text: [] },
        lint: [],
        conflict: null,
        error: null,
        secretsRestored,
      },
    });
    stubWorld(OWNER, ([method, path]) => {
      if (method === "GET" && path === "/api/v1/servers/home/history") {
        return {
          status: 200,
          body: { entries: [both], visibleLimit: null, hiddenCount: 0 },
        };
      }
      if (method === "POST" && path === "/api/v1/snapshots/snap-a/restore") {
        return applied("snap-a", 1);
      }
      if (method === "POST" && path === "/api/v1/snapshots/snap-b/restore") {
        return applied("snap-b", 2);
      }
      return undefined;
    });
    startRouter("/servers/home/history");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: RESTORE_ACTION }),
    );
    await screen.findByText("Version restored");
    // In the toast and as the notice's title.
    expect(
      screen.getAllByText(
        /This restore put back 3 secret settings to an earlier value\./,
      ),
    ).toHaveLength(2);
  });

  // Test Engineer T4: a conflict (HTTP 200) after a file that put a secret
  // back. Only the written file's secret counts: the server counts before
  // it writes, so the conflicting file's count is not a secret restored.
  it.each([
    {
      files: 2,
      title: "The version was only partly restored",
      words:
        /^1 file holds the older values; the next one did not\. The file changed outside Dialwarden\. Restore the newest version again from the timeline\. This restore put back 1 secret setting to an earlier value\.$/,
      notice: true,
    },
    {
      files: 1,
      title: "The version was not restored",
      words:
        /^The file changed outside Dialwarden\. Restore the newest version again from the timeline\.$/,
      notice: false,
    },
  ])(
    "counts only written secrets when file $files of the restore conflicts (L9)",
    async ({ files, title, words, notice }) => {
      stubViewport(1280);
      const snapshots = [
        {
          id: "snap-a",
          fileId: "settings",
          kind: "before" as const,
          at: "2026-11-23T12:00:00Z",
        },
        {
          id: "snap-b",
          fileId: "launch",
          kind: "before" as const,
          at: "2026-11-23T12:00:00Z",
        },
      ];
      const one = entry({
        changeSetId: "cs-conflict",
        snapshots: files === 2 ? snapshots : snapshots.slice(1),
      });
      const answer = (restoreOf: string, status: "applied" | "conflict") => ({
        status: 200,
        body: {
          id: `cs-${restoreOf}`,
          serverId: "home",
          status,
          cause: "rollback",
          author: "Owner Person",
          createdAt: "2026-12-07T10:00:00Z",
          updatedAt: "2026-12-07T10:00:00Z",
          appliedAt: status === "applied" ? "2026-12-07T10:00:00Z" : null,
          restoreOf,
          diff: { semantic: [], text: [] },
          lint: [],
          conflict: null,
          error: null,
          secretsRestored: 1,
        },
      });
      stubWorld(OWNER, ([method, path]) => {
        if (method === "GET" && path === "/api/v1/servers/home/history") {
          return {
            status: 200,
            body: { entries: [one], visibleLimit: null, hiddenCount: 0 },
          };
        }
        if (method === "POST" && path === "/api/v1/snapshots/snap-a/restore") {
          return answer("snap-a", "applied");
        }
        if (method === "POST" && path === "/api/v1/snapshots/snap-b/restore") {
          return answer("snap-b", "conflict");
        }
        return undefined;
      });
      startRouter("/servers/home/history");
      const user = userEvent.setup();
      await user.click(
        await screen.findByRole("button", { name: RESTORE_ACTION }),
      );
      await screen.findByText(title);
      expect(screen.getByText(words)).toBeTruthy();
      expect(
        screen.queryByText(/A password or key now holds an older value/) !==
          null,
      ).toBe(notice);
    },
  );

  it("lets the owner restore every version", async () => {
    stubViewport(1280);
    stubWorld(OWNER);
    startRouter("/servers/home/history");
    await screen.findByText("Home history");
    const buttons = (await screen.findAllByRole("button", {
      name: RESTORE_ACTION,
    })) as HTMLButtonElement[];
    expect(buttons.map((button) => button.disabled)).toEqual([false, false]);
    expect(screen.queryByText(ADMIN_ONLY_REASON)).toBeNull();
  });

  it("shows the not-in-your-fleet state for a 404 server, without Retry (F3)", async () => {
    stubViewport(1280);
    const missing = { status: 404, body: { error: "server_not_found" } };
    stubWorld(session("editor"), ([method, path]) => {
      if (method === "GET" && path === "/api/v1/servers/other") {
        return missing;
      }
      if (method === "GET" && path === "/api/v1/servers/other/history") {
        return missing;
      }
      return undefined;
    });
    startRouter("/servers/other/history");
    await screen.findByText("This server is not in your fleet");
    expect(screen.queryByText("Something went wrong")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Go to the fleet" })
        .getAttribute("href"),
    ).toBe("/");
  });
});

describe("snapshotsToRestore", () => {
  const snap = (id: string, fileId: string, kind: string): HistorySnapshot => ({
    id,
    fileId,
    kind,
    at: "2026-11-23T12:00:00Z",
  });

  it("restores the before snapshot of an applied change, never the after", () => {
    const applied = entry({
      snapshots: [
        snap("s-before", "settings", "before"),
        snap("s-after", "settings", "after"),
      ],
    });
    expect(snapshotsToRestore(applied)).toEqual([
      snap("s-before", "settings", "before"),
    ]);
  });

  it("keeps the one snapshot of a first import", () => {
    const imported = entry({
      cause: "import",
      snapshots: [snap("s-import", "settings", "import")],
    });
    expect(snapshotsToRestore(imported)).toEqual([
      snap("s-import", "settings", "import"),
    ]);
  });

  it("restores one snapshot per file of a multi-file change", () => {
    const change = entry({
      snapshots: [
        snap("a-before", "ini", "before"),
        snap("a-after", "ini", "after"),
        snap("b-before", "json", "before"),
        snap("b-after", "json", "after"),
      ],
    });
    expect(snapshotsToRestore(change)).toEqual([
      snap("a-before", "ini", "before"),
      snap("b-before", "json", "before"),
    ]);
  });
});
