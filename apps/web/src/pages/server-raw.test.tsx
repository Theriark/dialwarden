// @vitest-environment jsdom
// The raw editor's save (#59 T2, Gate 2 H1-b): the save dialog heads the
// text diff with the file's name from the settings answer
// ("PalWorldSettings.ini"), never the pack's file id ("settings"). Monaco is
// replaced by a plain text area; the page's own wiring is what is checked.
import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dialogWorld, textDraft } from "../test/change-set";
import { entitlement, OWNER } from "../test/fixtures";
import { resetAfterEach, stubFetch, stubViewport } from "../test/render";
import { startRouter } from "../test/start";

vi.mock("../components/code-editor", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../components/code-editor")>();
  return {
    ...real,
    LazyEditor: ({
      text,
      onChange,
    }: {
      text: string;
      onChange?: (value: string) => void;
    }) => (
      <textarea
        aria-label="File text"
        defaultValue={text}
        onChange={(event) => onChange?.(event.target.value)}
      />
    ),
  };
});

afterEach(resetAfterEach);

const META = {
  id: "testpack",
  version: "1.0",
  displayName: "Test Pack",
  steamAppId: 1,
  os: ["linux"],
  files: [
    {
      id: "settings",
      paths: { linux: ["Pal/PalWorldSettings.ini"] },
      adapter: "ini",
      encoding: "utf-8",
      applyPolicy: "anytime",
    },
  ],
  settings: [],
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

// The X1 world: the settings file holds a secret setting, the engine file
// none. The stored secret is in the file's text, as Raw shows it.
const STORED_SECRET = "hunter2-stored";
const SECRET_META = {
  ...META,
  files: [
    ...META.files,
    {
      id: "engine",
      paths: { linux: ["Pal/Engine.ini"] },
      adapter: "ini",
      encoding: "utf-8",
      applyPolicy: "anytime",
    },
  ],
  settings: [
    {
      key: "AdminPassword",
      label: "Admin password",
      file: "settings",
      locator: { kind: "ini", section: "Section", key: "AdminPassword" },
      type: "string",
      secret: true,
    },
    {
      key: "Fps",
      label: "Frame rate",
      file: "engine",
      locator: { kind: "ini", section: "Engine", key: "Fps" },
      type: "int",
    },
  ],
};

function stubWorld(secrets = false) {
  return stubFetch(([method, path]) => {
    if (secrets) {
      const answer = secretAnswer(method, path);
      if (answer !== undefined) {
        return answer;
      }
    }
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
      return {
        status: 200,
        body: {
          serverId: "home",
          packId: "testpack",
          packVersion: "1.0",
          editable: true,
          access: "write",
          files: [
            {
              fileId: "settings",
              path: "Pal/PalWorldSettings.ini",
              exists: true,
              sha256: null,
            },
          ],
          values: {},
          lint: [],
        },
      };
    }
    if (method === "GET" && path === "/api/v1/servers/home/files/settings") {
      return {
        status: 200,
        body: {
          fileId: "settings",
          path: "Pal/PalWorldSettings.ini",
          exists: true,
          sha256: null,
          text: "[Section]\na=1\n",
          lint: [],
        },
      };
    }
    if (method === "GET" && path === "/api/v1/games/testpack/settings-meta") {
      return { status: 200, body: META };
    }
    if (method === "GET" && path === "/api/v1/servers/home/status") {
      return {
        status: 200,
        body: {
          state: "unknown",
          players: null,
          source: null,
          at: "2026-12-09T12:00:00Z",
          pending: 0,
        },
      };
    }
    if (method === "POST" && path === "/api/v1/servers/home/change-sets") {
      return { status: 201, body: textDraft("home", "settings") };
    }
    return dialogWorld("home", method, path);
  });
}

function secretAnswer(method: string, path: string) {
  if (method !== "GET") {
    return undefined;
  }
  const file = (fileId: string, name: string, text: string) => ({
    fileId,
    path: `Pal/${name}`,
    exists: true,
    sha256: null,
    text,
    lint: [],
  });
  switch (path) {
    case "/api/v1/games/testpack/settings-meta":
      return { status: 200, body: SECRET_META };
    case "/api/v1/servers/home/settings":
      return {
        status: 200,
        body: {
          serverId: "home",
          packId: "testpack",
          packVersion: "1.0",
          editable: true,
          access: "write",
          files: [
            {
              ...file("settings", "PalWorldSettings.ini", ""),
              text: undefined,
            },
            { ...file("engine", "Engine.ini", ""), text: undefined },
          ],
          values: {},
          lint: [],
        },
      };
    case "/api/v1/servers/home/files/settings":
      return {
        status: 200,
        body: file(
          "settings",
          "PalWorldSettings.ini",
          `[Section]\nAdminPassword=${STORED_SECRET}\n`,
        ),
      };
    case "/api/v1/servers/home/files/engine":
      return {
        status: 200,
        body: file("engine", "Engine.ini", "[Engine]\nFps=60\n"),
      };
    default:
      return undefined;
  }
}

const SECRET_NOTICE =
  "This file holds secret settings (for example passwords) as stored. Take care when you share your screen or take screenshots.";

describe("ServerRawPage", () => {
  it("says a file with a secret setting holds it as stored, and no other", async () => {
    stubViewport(1280);
    stubWorld(true);
    startRouter("/servers/home/raw");
    await screen.findByLabelText("File text");
    const notice = await screen.findByText(SECRET_NOTICE);
    // The notice names no value: the stored secret is only the file's own.
    expect(notice.textContent).not.toContain(STORED_SECRET);
    expect(
      document.body.textContent?.split(STORED_SECRET).length ?? 0,
    ).toBeLessThanOrEqual(2);

    fireEvent.change(screen.getByLabelText("File"), {
      target: { value: "engine" },
    });
    await vi.waitFor(() => {
      const area = screen.getByLabelText<HTMLTextAreaElement>("File text");
      expect(area.value).toContain("Fps=60");
    });
    expect(screen.queryByText(SECRET_NOTICE)).toBeNull();
  });

  it("names the file in the save dialog's diff heading", async () => {
    stubViewport(1280);
    stubWorld();
    startRouter("/servers/home/raw");
    const area = (await screen.findByLabelText(
      "File text",
    )) as HTMLTextAreaElement;
    fireEvent.change(area, { target: { value: "[Section]\na=2\n" } });
    const review = await screen.findByRole("button", {
      name: "Review and save",
    });
    await vi.waitFor(() => {
      expect((review as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(review);
    const dialog = await screen.findByRole("dialog", {
      name: "Save these changes?",
    });
    expect(within(dialog).getByText("PalWorldSettings.ini")).toBeTruthy();
    expect(within(dialog).queryByText("settings")).toBeNull();
  });
});
