// @vitest-environment jsdom
// The presets page (screen 7): the two server selects start on a placeholder
// with the empty value, so Create and Apply with diff stay off until a real
// choice (live check F12), and a preset the server already holds answers in
// plain words instead of the raw 422 (live check F11).
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { entitlement, OWNER } from "../test/fixtures";
import {
  resetAfterEach,
  stubFetch,
  stubViewport,
  type Handler,
} from "../test/render";
import { dialogWorld, textDraft } from "../test/change-set";
import { startRouter } from "../test/start";

afterEach(resetAfterEach);

function server(id: string, name: string, access = "write") {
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

const PRESET = {
  id: "p1",
  name: "Weekend rates",
  description: "Double experience for the weekend.",
  packId: "testpack",
  createdAt: "2026-11-23T12:00:00Z",
  values: { expRate: 2 },
};

function stubWorld(extra?: Handler) {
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
      return { status: 200, body: OWNER };
    }
    if (method === "GET" && path === "/api/v1/entitlement") {
      return { status: 200, body: entitlement() };
    }
    if (method === "GET" && path === "/api/v1/servers") {
      return {
        status: 200,
        body: { items: [server("home", "Home"), server("away", "Away")] },
      };
    }
    if (method === "GET" && path === "/api/v1/presets") {
      return { status: 200, body: { items: [PRESET] } };
    }
    return undefined;
  });
}

describe("PresetsPage", () => {
  it("Apply to starts on a placeholder and Apply with diff waits for a choice", async () => {
    stubViewport(1280);
    stubWorld();
    startRouter("/presets");

    const select = (await screen.findByLabelText(
      "Apply to",
    )) as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(select.options[0]?.textContent).toBe("Choose a server");
    // Test Engineer on PR 69: one value reads "1 value".
    expect(screen.getByText("1 value")).toBeTruthy();
    const apply = screen.getByRole("button", {
      name: "Apply with diff",
    }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);

    fireEvent.change(select, { target: { value: "away" } });
    expect(select.value).toBe("away");
    expect(apply.disabled).toBe(false);
  });

  // PR 21 review note: deleting is the owner's; P10-A L22: a server this
  // caller's grant only reads is not offered for Apply with diff.
  it("shows no Delete to an editor and offers only the writable servers", async () => {
    stubViewport(1280);
    stubWorld(([method, path]) => {
      if (method === "GET" && path === "/api/v1/auth/session") {
        return {
          status: 200,
          body: { ...OWNER, user: { ...OWNER.user, role: "editor" } },
        };
      }
      if (method === "GET" && path === "/api/v1/servers") {
        return {
          status: 200,
          body: {
            items: [server("home", "Home"), server("away", "Away", "read")],
          },
        };
      }
      return undefined;
    });
    startRouter("/presets");
    const select = (await screen.findByLabelText(
      "Apply to",
    )) as HTMLSelectElement;
    expect(
      Array.from(select.options).map((option) => option.textContent),
    ).toEqual(["Choose a server", "Home"]);
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Create preset" })).toBeNull();
  });

  it("From server starts on a placeholder and Create waits for a choice", async () => {
    stubViewport(1280);
    stubWorld();
    startRouter("/presets");

    fireEvent.click(
      await screen.findByRole("button", { name: "Create preset" }),
    );
    const select = (await screen.findByLabelText(
      "From server",
    )) as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(select.options[0]?.textContent).toBe("Choose a server");
    const create = screen.getByRole("button", {
      name: "Create",
    }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
  });

  it("says in plain words when the server already holds the preset", async () => {
    stubViewport(1280);
    stubWorld(([method, path]) => {
      if (method === "POST" && path === "/api/v1/presets/p1/apply") {
        return { status: 422, body: { error: "no_change" } };
      }
      return undefined;
    });
    startRouter("/presets");

    const select = (await screen.findByLabelText(
      "Apply to",
    )) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "home" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply with diff" }));

    await screen.findByText("This server already holds these values.");
    await waitFor(() => {
      expect(screen.queryByText(/answered 422/)).toBeNull();
    });
  });

  // #59 T2 (H1-b): the save dialog of a preset apply heads the text diff
  // with the file's name from the pack, for the server's system.
  it("names the file in the save dialog of a preset apply", async () => {
    stubViewport(1280);
    stubWorld(([method, path]) => {
      if (method === "POST" && path === "/api/v1/presets/p1/apply") {
        return {
          status: 200,
          body: { ...textDraft("home", "settings", "preset"), skipped: [] },
        };
      }
      if (method === "GET" && path === "/api/v1/games/testpack/settings-meta") {
        return {
          status: 200,
          body: {
            displayName: "Test Pack",
            version: "1.0.0",
            settings: [],
            files: [
              {
                id: "settings",
                paths: { linux: ["Pal/PalWorldSettings.ini"] },
                adapter: "ini",
                applyPolicy: "anytime",
              },
            ],
          },
        };
      }
      return dialogWorld("home", method, path);
    });
    startRouter("/presets");
    const select = (await screen.findByLabelText(
      "Apply to",
    )) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "home" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply with diff" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Save these changes?",
    });
    expect(
      await within(dialog).findByText("PalWorldSettings.ini"),
    ).toBeTruthy();
    expect(within(dialog).queryByText("settings")).toBeNull();
  });

  it("labels a stopped-only file in the save dialog of a preset apply", async () => {
    stubViewport(1280);
    stubWorld(([method, path]) => {
      if (method === "POST" && path === "/api/v1/presets/p1/apply") {
        return {
          status: 200,
          body: {
            id: "cs-9",
            serverId: "home",
            status: "draft",
            cause: "preset",
            author: "owner@example.test",
            createdAt: "2026-11-23T12:00:00Z",
            updatedAt: "2026-11-23T12:00:00Z",
            appliedAt: null,
            restoreOf: null,
            diff: {
              semantic: [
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
              text: [{ fileId: "settings", unifiedDiff: "" }],
            },
            lint: [],
            conflict: null,
            error: null,
          },
        };
      }
      if (method === "GET" && path === "/api/v1/games/testpack/settings-meta") {
        return {
          status: 200,
          body: {
            displayName: "Test Pack",
            version: "1.0.0",
            settings: [],
            files: [
              {
                id: "settings",
                path: "settings.ini",
                adapter: "ini",
                applyPolicy: "stopped-only",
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
            state: "running",
            players: 0,
            source: "a2s",
            at: "2026-11-23T12:00:00Z",
            pending: 0,
          },
        };
      }
      return undefined;
    });
    startRouter("/presets");

    const select = (await screen.findByLabelText(
      "Apply to",
    )) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "home" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply with diff" }));

    await screen.findByRole("dialog", { name: "Save these changes?" });
    await screen.findByText("Read at start only");
    expect(screen.getByText(/waits as pending/)).toBeTruthy();
  });

  // PR 46: settings the hosting panel manages are left out of a preset and
  // named (skipped) at create, apply and in each bulk item.
  const PANEL_META = {
    id: "testpack",
    displayName: "Test Pack",
    version: "1.0.0",
    files: [
      {
        id: "settings",
        path: "settings.ini",
        adapter: "ini",
        applyPolicy: "anytime",
      },
    ],
    settings: [
      {
        key: "expRate",
        label: "Exp rate",
        file: "settings",
        type: "float",
        description: "",
      },
      {
        key: "ServerName",
        label: "Server name",
        file: "settings",
        type: "string",
        description: "",
        panelManaged: true,
      },
      {
        key: "PublicPort",
        label: "Public port",
        file: "settings",
        type: "int",
        description: "",
        panelManaged: true,
      },
      {
        key: "instanceid",
        label: "Instance number",
        file: "settings",
        type: "int",
        description: "",
        perServer: true,
      },
    ],
  };

  const DRAFT = {
    id: "cs-10",
    serverId: "home",
    status: "draft",
    cause: "preset",
    author: "owner@example.test",
    createdAt: "2026-11-23T12:00:00Z",
    updatedAt: "2026-11-23T12:00:00Z",
    appliedAt: null,
    restoreOf: null,
    diff: {
      semantic: [
        {
          kind: "changed",
          fileId: "settings",
          settingKey: "expRate",
          label: "Exp rate",
          from: 1,
          to: 2,
          restartRequired: false,
        },
      ],
      text: [{ fileId: "settings", unifiedDiff: "" }],
    },
    lint: [],
    conflict: null,
    error: null,
  };

  function panelWorld(extra?: Handler): Handler {
    return (route, init) => {
      const special = extra?.(route, init);
      if (special !== undefined) return special;
      const [method, path] = route;
      if (method === "GET" && path === "/api/v1/games/testpack/settings-meta") {
        return { status: 200, body: PANEL_META };
      }
      if (method === "GET" && path === "/api/v1/servers/home/settings") {
        return {
          status: 200,
          body: {
            serverId: "home",
            packId: "testpack",
            packVersion: "1.0.0",
            editable: true,
            access: "write",
            files: [],
            values: {
              expRate: 2,
              ServerName: "Home",
              PublicPort: 8211,
              instanceid: 3,
            },
            lint: [],
          },
        };
      }
      return undefined;
    };
  }

  it("names the panel-managed settings a new preset left out", async () => {
    stubViewport(1280);
    const bodies: unknown[] = [];
    stubWorld(
      panelWorld(([method, path], init) => {
        if (method === "POST" && path === "/api/v1/presets") {
          bodies.push(JSON.parse(String(init.body)));
          return {
            status: 201,
            body: {
              ...PRESET,
              id: "p2",
              skipped: ["ServerName", "PublicPort"],
            },
          };
        }
        return undefined;
      }),
    );
    startRouter("/presets");
    fireEvent.click(
      await screen.findByRole("button", { name: "Create preset" }),
    );
    expect(
      screen.getByText(
        /Settings the hosting panel manages \(such as the name, ports and slots\) and settings of this one server \(such as an instance number or a save folder\) are not saved\./,
      ),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText("From server"), {
      target: { value: "home" },
    });
    // The selection offers only what a preset can hold.
    await screen.findByText("Exp rate");
    expect(screen.queryByRole("checkbox", { name: "Server name" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Public port" })).toBeNull();
    // Gate 2 N20: a per-server setting is never offered either.
    expect(
      screen.queryByRole("checkbox", { name: "Instance number" }),
    ).toBeNull();
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "All of Home" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await screen.findByText("Preset created");
    expect(
      screen.getByText(
        "Left out, managed by the panel: Server name, Public port.",
      ),
    ).toBeTruthy();
    expect(bodies).toHaveLength(1);
  });

  it("names the skipped settings in the save dialog of an apply", async () => {
    stubViewport(1280);
    stubWorld(
      panelWorld(([method, path]) => {
        if (method === "POST" && path === "/api/v1/presets/p1/apply") {
          return { status: 200, body: { ...DRAFT, skipped: ["ServerName"] } };
        }
        return undefined;
      }),
    );
    startRouter("/presets");
    fireEvent.change(await screen.findByLabelText("Apply to"), {
      target: { value: "home" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply with diff" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Save these changes?",
    });
    await waitFor(() => {
      expect(dialog.textContent ?? "").toContain(
        "Left out, managed by the panel: Server name.",
      );
    });
  });

  it("says why nothing is left to apply when only panel settings differ", async () => {
    stubViewport(1280);
    stubWorld(([method, path]) => {
      if (method === "POST" && path === "/api/v1/presets/p1/apply") {
        return {
          status: 422,
          body: { error: "no_change", skipped: ["ServerName", "PublicPort"] },
        };
      }
      return undefined;
    });
    startRouter("/presets");
    fireEvent.change(await screen.findByLabelText("Apply to"), {
      target: { value: "home" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply with diff" }));
    await screen.findByText(
      "Nothing left to apply: the other values already match, and the panel manages ServerName, PublicPort.",
    );
    expect(
      screen.queryByText("This server already holds these values."),
    ).toBeNull();
  });

  // Code Reviewer note on PR 49: the same 422 comes from a change set, a
  // preset and a schedule, so the sentence names none of them, and it uses
  // the pack's labels.
  it("says plainly that the panel manages the settings, with their labels", async () => {
    stubViewport(1280);
    stubWorld(
      panelWorld(([method, path]) => {
        if (method === "POST" && path === "/api/v1/presets") {
          return {
            status: 422,
            body: { error: "panel_managed", keys: ["ServerName"] },
          };
        }
        return undefined;
      }),
    );
    startRouter("/presets");
    fireEvent.click(
      await screen.findByRole("button", { name: "Create preset" }),
    );
    fireEvent.change(screen.getByLabelText("From server"), {
      target: { value: "home" },
    });
    await screen.findByText("Exp rate");
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Only the name" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await screen.findByText(
      "The hosting panel manages Server name: change it in the panel, or in the raw editor as the owner or an admin.",
    );
  });
});
