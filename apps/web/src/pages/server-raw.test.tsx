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

function stubWorld() {
  return stubFetch(([method, path]) => {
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

describe("ServerRawPage", () => {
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
