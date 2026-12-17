// @vitest-environment jsdom
// The typed editor page (screen 3): Reset discards an edit back to the
// server answer - never the pack default, which on a secret would queue a
// wipe of the stored password - a cleared secret box means keep, and the
// server's lint of the stored values, including the server-evaluated rules,
// shows inline until the user edits that value (the code review findings
// H2 and M3 of THE-2518, M6 and L4 of THE-2526).
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { entitlement, OWNER } from "../test/fixtures";
import {
  resetAfterEach,
  stubFetch,
  stubViewport,
  type Handler,
} from "../test/render";
import { dialogWorld, textDraft } from "../test/change-set";
import { submitAndWatch } from "../test/forms";
import { startRouter } from "../test/start";

afterEach(resetAfterEach);

// The setting fields' text controls are recorded (ids "setting-<key>"; the
// page's own search box is left out), so a test can tell which fields one
// keystroke re-renders on the real page, with the page's own handlers
// (PR 37 test check T1).
const fieldRenders = vi.hoisted(() => ({ ids: new Set<string>() }));
vi.mock("../components/ui/field", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../components/ui/field")>();
  return {
    ...original,
    TextField: (props: Parameters<typeof original.TextField>[0]) => {
      if (props.id.startsWith("setting-") && props.id !== "setting-search") {
        fieldRenders.ids.add(props.id);
      }
      return createElement(original.TextField, props);
    },
  };
});

const SETTING = {
  key: "expRate",
  label: "Exp rate",
  file: "settings",
  locator: { kind: "ini", section: null, key: "ExpRate" },
  type: "float",
  min: 0,
  max: 5,
  description: "How fast the experience grows.",
};

const SECRET = {
  key: "adminSecret",
  label: "Admin secret",
  file: "settings",
  locator: { kind: "ini", section: null, key: "AdminPassword" },
  type: "string",
  secret: true,
  description: "Who may administer the server.",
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
      paths: { linux: ["PalWorldSettings.ini"] },
      adapter: "ini",
      encoding: "utf-8",
      applyPolicy: "anytime",
    },
  ],
  settings: [SETTING, SECRET],
  rules: [],
  presets: [],
  hooksSupported: [],
  sources: [],
};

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

function settingsAnswer(overrides: Record<string, unknown> = {}) {
  return {
    serverId: "home",
    packId: "testpack",
    packVersion: "1.0",
    editable: true,
    access: "write",
    files: [
      {
        fileId: "settings",
        path: "PalWorldSettings.ini",
        exists: true,
        sha256: null,
      },
    ],
    values: { expRate: 1, adminSecret: "••••••" },
    lint: [],
    ...overrides,
  };
}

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
    if (method === "GET" && path === "/api/v1/servers/home") {
      return { status: 200, body: SERVER };
    }
    if (method === "GET" && path === "/api/v1/servers/home/settings") {
      return { status: 200, body: settingsAnswer() };
    }
    if (method === "GET" && path === "/api/v1/games/testpack/settings-meta") {
      return { status: 200, body: META };
    }
    return undefined;
  });
}

describe("ServerSettingsPage", () => {
  it("lets a viewer read but not edit, even where the plan allows edits", async () => {
    stubViewport(1280);
    // The settings answer says editable (the plan's flag, the same for every
    // role); the session says viewer.
    stubWorld(([method, path]) =>
      method === "GET" && path === "/api/v1/auth/session"
        ? {
            status: 200,
            body: { ...OWNER, user: { ...OWNER.user, role: "viewer" } },
          }
        : undefined,
    );
    startRouter("/servers/home/settings");
    const field = (await screen.findByLabelText(
      "Exp rate",
    )) as HTMLInputElement;
    expect(field.value).toBe("1");
    expect(field.disabled).toBe(true);
    expect(
      screen.getByText(/You are signed in as viewer: you read these settings/),
    ).toBeTruthy();
    fireEvent.change(field, { target: { value: "2" } });
    expect(screen.queryByText("Edited")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Review and save" }),
    ).toBeNull();
  });

  it("shows the not-in-your-fleet state for a 404 server, without Retry (F3)", async () => {
    stubViewport(1280);
    // An editor opens the address of a server not granted to them: the
    // server answers 404 server_not_found for the server and its settings.
    const missing = { status: 404, body: { error: "server_not_found" } };
    stubWorld(([method, path]) => {
      if (method === "GET" && path === "/api/v1/auth/session") {
        return {
          status: 200,
          body: { ...OWNER, user: { ...OWNER.user, role: "editor" } },
        };
      }
      if (method === "GET" && path === "/api/v1/servers/other") {
        return missing;
      }
      if (method === "GET" && path === "/api/v1/servers/other/settings") {
        return missing;
      }
      return undefined;
    });
    startRouter("/servers/other/settings");
    await screen.findByText("This server is not in your fleet");
    expect(
      screen.getByText(/It does not exist, or it is not granted to you/),
    ).toBeTruthy();
    expect(screen.queryByText("Something went wrong")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    const back = screen.getByRole("link", { name: "Go to the fleet" });
    expect(back.getAttribute("href")).toBe("/");
  });

  // P10-A L22: the server's answer carries this caller's grant; an editor
  // with a read grant gets a viewer's fields and a sentence about the grant.
  it("keeps an editor whose grant only reads this server out of the fields (L22)", async () => {
    stubViewport(1280);
    stubWorld(([method, path]) => {
      if (method === "GET" && path === "/api/v1/auth/session") {
        return {
          status: 200,
          body: { ...OWNER, user: { ...OWNER.user, role: "editor" } },
        };
      }
      if (method === "GET" && path === "/api/v1/servers/home/settings") {
        return { status: 200, body: settingsAnswer({ access: "read" }) };
      }
      return undefined;
    });
    startRouter("/servers/home/settings");
    const field = (await screen.findByLabelText(
      "Exp rate",
    )) as HTMLInputElement;
    expect(field.disabled).toBe(true);
    expect(
      screen.getByText(
        /You are signed in as editor with read access to this server: you read these settings\. A write grant from the owner or an admin changes them\./,
      ),
    ).toBeTruthy();
    fireEvent.change(field, { target: { value: "2" } });
    expect(screen.queryByText("Edited")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Review and save" }),
    ).toBeNull();
  });

  // phase-report-07 F-P7-2: a warning-severity lint is not an error.
  it("shows a warning lint in the warning style, not as an error", async () => {
    stubViewport(1280);
    stubWorld(([method, path]) => {
      if (method === "GET" && path === "/api/v1/servers/home/settings") {
        return {
          status: 200,
          body: settingsAnswer({
            lint: [
              {
                fileId: "settings",
                settingKey: "expRate",
                code: "removed",
                severity: "warning",
                message: "Gone in 3.0: the game ignores it.",
                line: null,
                column: null,
                serverEvaluated: false,
              },
            ],
          }),
        };
      }
      return undefined;
    });
    startRouter("/servers/home/settings");
    const note = await screen.findByText("Gone in 3.0: the game ignores it.");
    expect(note.getAttribute("role")).toBe("status");
    expect(note.className).toContain("text-warning");
    expect(screen.queryByRole("alert")).toBeNull();
    const field = screen.getByLabelText("Exp rate") as HTMLInputElement;
    expect(field.getAttribute("aria-invalid")).toBeNull();
    expect(field.getAttribute("aria-describedby")).toContain(
      "setting-expRate-warning",
    );
  });

  // Re-walk F1 (Rust could not save at all): a stored value that is
  // already invalid shows its error but does not block an edit elsewhere;
  // an invalid value the user typed still blocks.
  it("blocks the save only on an error in a setting the user changed", async () => {
    stubViewport(1280);
    stubWorld(([method, path]) =>
      method === "GET" && path === "/api/v1/servers/home/settings"
        ? {
            status: 200,
            body: settingsAnswer({
              values: { expRate: 99, adminSecret: "••••••" },
            }),
          }
        : undefined,
    );
    startRouter("/servers/home/settings");
    const rate = await screen.findByLabelText<HTMLInputElement>("Exp rate");
    // The stored 99 is over the maximum: shown, not blocking.
    expect(rate.getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(screen.getByLabelText("Admin secret"), {
      target: { value: "a new secret" },
    });
    const review = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Review and save",
    });
    expect(review.disabled).toBe(false);
    expect(screen.queryByText(/fix the errors first/)).toBeNull();
    // Typing another invalid rate makes it the user's own error: blocked.
    fireEvent.change(rate, { target: { value: "98" } });
    await waitFor(() => {
      expect(
        screen.getByRole<HTMLButtonElement>("button", {
          name: "Review and save",
        }).disabled,
      ).toBe(true);
    });
    expect(screen.getByText(/fix the errors first/)).toBeTruthy();
  });

  it("lets an editor edit where the plan allows edits", async () => {
    stubViewport(1280);
    stubWorld(([method, path]) =>
      method === "GET" && path === "/api/v1/auth/session"
        ? {
            status: 200,
            body: { ...OWNER, user: { ...OWNER.user, role: "editor" } },
          }
        : undefined,
    );
    startRouter("/servers/home/settings");
    const field = (await screen.findByLabelText(
      "Exp rate",
    )) as HTMLInputElement;
    expect(field.disabled).toBe(false);
    expect(screen.queryByText(/You are signed in as/)).toBeNull();
  });

  // The P10 target on the page itself: SettingField is memoised and the
  // page hands it stable handlers (useCallback), so one keystroke in a
  // 400-setting file re-renders the one field it touches. An unstable
  // onFieldChange or onFieldReset re-renders all 400 and fails this.
  it("re-renders only the edited field of 400 settings on a keystroke", async () => {
    stubViewport(1280);
    const many = Array.from({ length: 400 }, (_, index) => ({
      ...SETTING,
      key: `rate${index}`,
      label: `Rate ${index}`,
      locator: { kind: "ini", section: null, key: `Rate${index}` },
    }));
    const values = Object.fromEntries(many.map((item) => [item.key, 1]));
    stubWorld(([method, path]) => {
      if (method === "GET" && path === "/api/v1/servers/home/settings") {
        return { status: 200, body: settingsAnswer({ values }) };
      }
      if (method === "GET" && path === "/api/v1/games/testpack/settings-meta") {
        return { status: 200, body: { ...META, settings: many } };
      }
      return undefined;
    });
    startRouter("/servers/home/settings");
    // By id: getByLabelText walks all 400 labels on every poll.
    const field = await waitFor(() => {
      const found = document.querySelector("#setting-rate217");
      if (!(found instanceof HTMLInputElement)) {
        throw new Error("the field of rate217 is not there yet");
      }
      return found;
    });
    // The first edit marks the field edited and shows the save bar; the
    // second is a plain keystroke. Each re-renders that one field only.
    for (const value of ["2", "3"]) {
      fieldRenders.ids.clear();
      fireEvent.change(field, { target: { value } });
      expect(field.value).toBe(value);
      expect([...fieldRenders.ids]).toEqual(["setting-rate217"]);
    }
    expect(screen.getByText("1 setting changed")).toBeTruthy();
  }, 120_000);

  // Test Engineer T1 on PR 51: a 422 panel_managed on save names the
  // settings by the pack's labels, not their keys.
  it("names a panel-managed setting by its label when the save is refused", async () => {
    stubViewport(1280);
    stubWorld(([method, path]) =>
      method === "POST" && path === "/api/v1/servers/home/change-sets"
        ? { status: 422, body: { error: "panel_managed", keys: ["expRate"] } }
        : undefined,
    );
    startRouter("/servers/home/settings");
    const field = (await screen.findByLabelText(
      "Exp rate",
    )) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Review and save" }));
    await screen.findByText("The change set was not created");
    expect(
      screen.getByText(
        "The hosting panel manages Exp rate: change it in the panel, or in the raw editor as the owner or an admin.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/manages expRate/)).toBeNull();
  });

  // #59 T2 (H1-b): the save dialog heads the text diff with the file's
  // name from the settings answer, never the pack id.
  it("names the file in the save dialog's diff heading", async () => {
    stubViewport(1280);
    stubWorld(([method, path]) => {
      if (method === "POST" && path === "/api/v1/servers/home/change-sets") {
        return { status: 201, body: textDraft("home", "settings") };
      }
      return dialogWorld("home", method, path);
    });
    startRouter("/servers/home/settings");
    const field = (await screen.findByLabelText(
      "Exp rate",
    )) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Review and save" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Save these changes?",
    });
    expect(within(dialog).getByText("PalWorldSettings.ini")).toBeTruthy();
    expect(within(dialog).queryByText("settings")).toBeNull();
  });

  it("Reset discards the edit and the field falls back to the server answer", async () => {
    stubViewport(1280);
    stubWorld();
    startRouter("/servers/home/settings");

    const field = (await screen.findByLabelText(
      "Exp rate",
    )) as HTMLInputElement;
    expect(field.value).toBe("1");

    fireEvent.change(field, { target: { value: "2" } });
    expect(screen.getByText("Edited")).toBeTruthy();
    expect(screen.getByText("1 setting changed")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    await waitFor(() => {
      expect(screen.queryByText("Edited")).toBeNull();
    });
    expect(
      screen.queryByRole("button", { name: "Review and save" }),
    ).toBeNull();
    expect((screen.getByLabelText("Exp rate") as HTMLInputElement).value).toBe(
      "1",
    );
  });

  // E1, E2 (PR 67 L1): the form around the settings only groups them. A
  // native submit would be a GET carrying every field, secrets included.
  it("never submits the settings form itself", async () => {
    stubViewport(1280);
    const fetchMock = stubWorld();
    startRouter("/servers/home/settings");
    const field =
      await screen.findByLabelText<HTMLInputElement>("Admin secret");
    fireEvent.change(field, { target: { value: "typed secret" } });
    const result = await submitAndWatch(
      field.closest("form") as HTMLFormElement,
      fetchMock,
    );
    expect(result).toEqual({ prevented: true, sent: [] });
  });

  // AppSec on PR 69: the hidden username names the server too, so two
  // servers' secrets are two saved entries in a password manager.
  it("names the server and the setting in a secret's hidden username", async () => {
    stubViewport(1280);
    stubWorld();
    startRouter("/servers/home/settings");
    const field =
      await screen.findByLabelText<HTMLInputElement>("Admin secret");
    const username = field
      .closest("form")
      ?.querySelector<HTMLInputElement>('input[autocomplete="username"]');
    expect(username?.value).toBe("Home – Admin secret");
  });

  it("a secret typed and cleared again keeps the stored value", async () => {
    stubViewport(1280);
    stubWorld();
    startRouter("/servers/home/settings");

    const field = (await screen.findByLabelText(
      "Admin secret",
    )) as HTMLInputElement;
    expect(field.value).toBe("");
    // The secret sits in a form (Chrome wants password fields in one).
    expect(field.closest("form")).not.toBeNull();

    fireEvent.change(field, { target: { value: "n" } });
    expect(screen.getByText("Edited")).toBeTruthy();
    expect(screen.getByText("1 setting changed")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Admin secret"), {
      target: { value: "" },
    });
    await waitFor(() => {
      expect(screen.queryByText("Edited")).toBeNull();
    });
    expect(
      screen.queryByRole("button", { name: "Review and save" }),
    ).toBeNull();
    expect(
      (screen.getByLabelText("Admin secret") as HTMLInputElement).placeholder,
    ).toBe("Unchanged");
  });

  it("shows the server's lint of the stored values inline", async () => {
    stubViewport(1280);
    stubWorld(([method, path]) => {
      if (method === "GET" && path === "/api/v1/servers/home/settings") {
        return {
          status: 200,
          body: settingsAnswer({
            values: { expRate: 2, adminSecret: "••••••" },
            lint: [
              {
                fileId: "settings",
                settingKey: "expRate",
                code: "rule",
                severity: "warning",
                message: "The panel asks for a lower rate.",
                line: null,
                column: null,
                serverEvaluated: true,
              },
            ],
          }),
        };
      }
      return undefined;
    });
    startRouter("/servers/home/settings");

    await screen.findByText("The panel asks for a lower rate.");

    // The server's word about the stored values never blocks the save, and
    // it leaves the field once the user edits that value: it spoke about
    // the stored 2, not the draft.
    const field = (await screen.findByLabelText(
      "Exp rate",
    )) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "4" } });
    const save = screen.getByRole("button", {
      name: "Review and save",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    await waitFor(() => {
      expect(screen.queryByText("The panel asks for a lower rate.")).toBeNull();
    });

    // Back at the stored value, the server's message applies again.
    fireEvent.change(screen.getByLabelText("Exp rate"), {
      target: { value: "2" },
    });
    await screen.findByText("The panel asks for a lower rate.");
  });
});
