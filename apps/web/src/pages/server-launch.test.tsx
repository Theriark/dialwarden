// @vitest-environment jsdom
// The launch page (dev-work-plan P6-C): who edits the flags. The server's
// answer carries this caller's grant (P10-A L22): an editor with a read
// grant gets disabled flags, no save bar and a sentence about the grant,
// while the owner edits a flag and gets the save bar (P10-B2 review L1,
// test check G1).
import { fireEvent, screen, within } from "@testing-library/react";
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

const PORT = {
  key: "Port",
  label: "Game port",
  file: "launch",
  locator: { kind: "launch", flag: "-port" },
  type: "int",
  default: 7777,
  min: 1024,
  max: 65535,
  group: "Network",
  description: "The UDP port the server listens on for players.",
  restartRequired: true,
};

const NAME = {
  key: "ServerName",
  label: "Server name",
  file: "launch",
  locator: { kind: "launch", flag: "-name" },
  type: "string",
  default: "Home",
  group: "Server",
  description: "The name shown in the server browser.",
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
      paths: { linux: ["launch.txt"] },
      adapter: "launch",
      encoding: "utf-8",
      applyPolicy: "stopped-only",
    },
  ],
  settings: [PORT, NAME],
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

function settingsAnswer(access: "read" | "write") {
  return {
    serverId: "home",
    packId: "testpack",
    packVersion: "1.0",
    editable: true,
    access,
    files: [
      { fileId: "settings", path: "Settings.ini", exists: true, sha256: null },
      { fileId: "launch", path: "launch.txt", exists: true, sha256: null },
    ],
    values: { Port: 7777, ServerName: "Home" },
    lint: [],
  };
}

function stubWorld(role: string, access: "read" | "write", extra?: Handler) {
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
      return { status: 200, body: { ...OWNER, user: { ...OWNER.user, role } } };
    }
    if (method === "GET" && path === "/api/v1/entitlement") {
      return { status: 200, body: entitlement() };
    }
    if (method === "GET" && path === "/api/v1/servers/home") {
      return { status: 200, body: { ...SERVER, access } };
    }
    if (method === "GET" && path === "/api/v1/servers/home/settings") {
      return { status: 200, body: settingsAnswer(access) };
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

describe("ServerLaunchPage", () => {
  it("keeps an editor whose grant only reads this server out of the flags (L22)", async () => {
    stubViewport(1280);
    stubWorld("editor", "read");
    startRouter("/servers/home/launch");
    await screen.findByRole("heading", { name: "Home launch" });
    expect(
      screen.getByText(
        /You are signed in as editor with read access to this server: you read these flags\. A write grant from the owner or an admin changes them\./,
      ),
    ).toBeTruthy();
    const port = (await screen.findByLabelText(
      "Game port",
    )) as HTMLInputElement;
    expect(port.value).toBe("7777");
    expect(port.disabled).toBe(true);
    const name = screen.getByLabelText("Server name") as HTMLInputElement;
    expect(name.disabled).toBe(true);
    // A programmatic change reaches no draft either: the launch line keeps
    // the stored port (the draft guard, Test Engineer T2) and no save bar
    // appears.
    const line = screen.getByLabelText("Launch line");
    expect(line.textContent).toContain("7777");
    fireEvent.change(port, { target: { value: "7778" } });
    expect(line.textContent).toContain("7777");
    expect(line.textContent).not.toContain("7778");
    expect(port.value).toBe("7777");
    expect(screen.queryByText(/flag changed/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Review and save" }),
    ).toBeNull();
    // The plan's own notice stays off: the server is editable on this plan.
    expect(screen.queryByText(/read-only on the Free plan/)).toBeNull();
  });

  // Re-walk F5: only a secret gets a form (each its own, in
  // setting-field.tsx). Plain flags sit in none, so Chrome sees no complex
  // form and the switches render no hidden form inputs.
  it("keeps the plain flags out of any form", async () => {
    stubViewport(1280);
    stubWorld("owner", "write");
    startRouter("/servers/home/launch");
    const port = await screen.findByLabelText<HTMLInputElement>("Game port");
    expect(port.closest("form")).toBeNull();
    expect(port.getAttribute("autocomplete")).toBe("off");
  });

  // Re-walk F1: a stored flag that is already invalid shows its error but
  // does not block an edit of another flag; the user's own invalid edit does.
  it("blocks the save only on an error in a flag the user changed", async () => {
    stubViewport(1280);
    stubWorld("owner", "write", ([method, path]) =>
      method === "GET" && path === "/api/v1/servers/home/settings"
        ? {
            status: 200,
            body: {
              ...settingsAnswer("write"),
              values: { Port: 80, ServerName: "Home" },
            },
          }
        : undefined,
    );
    startRouter("/servers/home/launch");
    const port = await screen.findByLabelText<HTMLInputElement>("Game port");
    expect(port.getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(screen.getByLabelText("Server name"), {
      target: { value: "Home 2" },
    });
    await screen.findByText("1 flag changed");
    const review = screen.getByRole<HTMLButtonElement>("button", {
      name: "Review and save",
    });
    expect(review.disabled).toBe(false);
    fireEvent.change(port, { target: { value: "81" } });
    await screen.findByText(/fix the errors first/);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Review and save" })
        .disabled,
    ).toBe(true);
  });

  // Re-walk F7: the snippets ran a made-up binary for every game. They use
  // the pack's executable for the server's os, the one typed in its place,
  // or, with neither, no snippet at all.
  it("runs the pack's executable in the snippets, or none without one", async () => {
    stubViewport(1280);
    const withExecutable = {
      ...META,
      files: META.files.map((file) =>
        file.id === "launch"
          ? { ...file, executables: { linux: "./TestServer.sh" } }
          : file,
      ),
    };
    stubWorld("owner", "write", ([method, path]) =>
      method === "GET" && path === "/api/v1/games/testpack/settings-meta"
        ? { status: 200, body: withExecutable }
        : undefined,
    );
    startRouter("/servers/home/launch");
    const field =
      await screen.findByLabelText<HTMLInputElement>("Game executable");
    expect(field.placeholder).toBe("./TestServer.sh");
    expect(document.body.textContent).toContain("./TestServer.sh");
    expect(document.body.textContent).not.toMatch(/server_binary|server\.exe/);
    expect(
      screen.queryByText("Enter the game executable to see the start command."),
    ).toBeNull();
  });

  // Test Engineer on PR 69 (F7): the executable is the one for the server's
  // own operating system.
  it("runs the Windows executable on a Windows server", async () => {
    stubViewport(1280);
    const bothOs = {
      ...META,
      os: ["linux", "windows"],
      files: META.files.map((file) => ({
        ...file,
        paths: { ...file.paths, windows: file.paths.linux },
        ...(file.id === "launch"
          ? {
              executables: {
                linux: "./TestServer.sh",
                windows: ".\\TestServer.exe",
              },
            }
          : {}),
      })),
    };
    stubWorld("owner", "write", ([method, path]) => {
      if (method === "GET" && path === "/api/v1/games/testpack/settings-meta") {
        return { status: 200, body: bothOs };
      }
      if (method === "GET" && path === "/api/v1/servers/home") {
        return { status: 200, body: { ...SERVER, os: "windows" } };
      }
      return undefined;
    });
    startRouter("/servers/home/launch");
    const field =
      await screen.findByLabelText<HTMLInputElement>("Game executable");
    expect(field.placeholder).toBe(".\\TestServer.exe");
    expect(document.body.textContent).toContain(".\\TestServer.exe");
    expect(document.body.textContent).not.toContain("./TestServer.sh");
  });

  // Test Engineer on PR 69 (AppSec's note): a secret launch flag's hidden
  // username names the server too, as on the Settings page.
  it("names the server and the flag in a secret flag's hidden username", async () => {
    stubViewport(1280);
    const secret = {
      key: "AdminPassword",
      label: "Admin password",
      file: "launch",
      locator: { kind: "launch", flag: "-ServerAdminPassword" },
      type: "string",
      secret: true,
      group: "Server",
      description: "The password of the in-game admin.",
    };
    stubWorld("owner", "write", ([method, path]) => {
      if (method === "GET" && path === "/api/v1/games/testpack/settings-meta") {
        return {
          status: 200,
          body: { ...META, settings: [...META.settings, secret] },
        };
      }
      if (method === "GET" && path === "/api/v1/servers/home/settings") {
        const answer = settingsAnswer("write");
        return {
          status: 200,
          body: {
            ...answer,
            values: { ...answer.values, AdminPassword: "••••••" },
          },
        };
      }
      return undefined;
    });
    startRouter("/servers/home/launch");
    const field =
      await screen.findByLabelText<HTMLInputElement>("Admin password");
    const form = field.closest("form");
    expect(form).not.toBeNull();
    expect(
      form?.querySelector<HTMLInputElement>('input[autocomplete="username"]')
        ?.value,
    ).toBe("Home – Admin password");
  });

  it("shows no snippet without an executable until one is typed", async () => {
    stubViewport(1280);
    stubWorld("owner", "write");
    startRouter("/servers/home/launch");
    const field =
      await screen.findByLabelText<HTMLInputElement>("Game executable");
    expect(field.placeholder).toBe("");
    expect(
      screen.getByText("Enter the game executable to see the start command."),
    ).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/server_binary|server\.exe/);
    fireEvent.change(field, { target: { value: "./MyServer" } });
    expect(
      screen.queryByText("Enter the game executable to see the start command."),
    ).toBeNull();
    expect(document.body.textContent).toContain("./MyServer");
  });

  it("lets the owner edit a flag and offers the save bar", async () => {
    stubViewport(1280);
    stubWorld("owner", "write");
    startRouter("/servers/home/launch");
    await screen.findByRole("heading", { name: "Home launch" });
    expect(screen.queryByText(/You are signed in as/)).toBeNull();
    const port = (await screen.findByLabelText(
      "Game port",
    )) as HTMLInputElement;
    expect(port.disabled).toBe(false);
    fireEvent.change(port, { target: { value: "7778" } });
    await screen.findByText("1 flag changed");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Review and save" }),
    ).toBeTruthy();
  });

  // #59 T2 (H1-b): the save dialog heads the text diff with the file's
  // name ("launch.txt"), never the pack id ("launch").
  it("names the file in the save dialog's diff heading", async () => {
    stubViewport(1280);
    stubWorld("owner", "write", ([method, path]) => {
      if (method === "POST" && path === "/api/v1/servers/home/change-sets") {
        return { status: 201, body: textDraft("home", "launch") };
      }
      return dialogWorld("home", method, path);
    });
    startRouter("/servers/home/launch");
    const port = (await screen.findByLabelText(
      "Game port",
    )) as HTMLInputElement;
    fireEvent.change(port, { target: { value: "7778" } });
    fireEvent.click(
      await screen.findByRole("button", { name: "Review and save" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Save these changes?",
    });
    expect(within(dialog).getByText("launch.txt")).toBeTruthy();
    expect(within(dialog).queryByText("launch")).toBeNull();
  });
});
