// @vitest-environment jsdom
// The hooks page: the owner sets a docker proxy hook and the actions show
// what it runs; a run goes through the confirm dialog; a viewer sees
// everything disabled with the reason.
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type { HooksView, SignedIn } from "../api/schema";
import { entitlement, OWNER } from "../test/fixtures";
import {
  bodyOf,
  resetAfterEach,
  stubFetch,
  stubViewport,
  type Handler,
} from "../test/render";
import { startRouter } from "../test/start";
import { controlWords, hooksErrorMessage, sourceWord } from "./server-hooks";
import { ApiError } from "../api/client";

afterEach(resetAfterEach);

const SERVER = {
  id: "home",
  name: "Home",
  packId: "palworld",
  displayName: "Palworld",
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

const VIEWER: SignedIn = {
  ...OWNER,
  user: { ...OWNER.user, role: "viewer" },
};

const EDITOR: SignedIn = {
  ...OWNER,
  user: { ...OWNER.user, role: "editor" },
};

function view(overrides: Partial<HooksView> = {}): HooksView {
  return {
    packId: "palworld",
    hooksSupported: ["save", "stop"],
    hook: null,
    probes: [
      { kind: "palworldRest", host: null, port: null, hasPassword: false },
    ],
    available: { save: null, stop: null, start: null, restart: null },
    updatedAt: null,
    updatedBy: null,
    ...overrides,
  };
}

function stubWorld(session: SignedIn, extra?: Handler) {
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
      return { status: 200, body: session };
    }
    if (method === "GET" && path === "/api/v1/entitlement") {
      return { status: 200, body: entitlement() };
    }
    if (method === "GET" && path === "/api/v1/servers/home") {
      return { status: 200, body: SERVER };
    }
    if (method === "GET" && path === "/api/v1/servers/home/hooks") {
      return { status: 200, body: view() };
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
    return undefined;
  });
}

describe("ServerHooksPage", () => {
  it("lets the owner set a docker proxy hook and shows what it runs", async () => {
    stubViewport(1280);
    const configured = view({
      hook: {
        kind: "dockerProxy",
        url: "http://127.0.0.1:2375",
        containerLabel: "dialwarden=e2e",
      },
      available: {
        save: "palworldRest",
        stop: "palworldRest",
        start: "dockerProxy",
        restart: "dockerProxy",
      },
      updatedAt: "2026-11-24T18:05:00Z",
      updatedBy: "owner@example.test",
    });
    const fetchMock = stubWorld(OWNER, ([method, path]) => {
      if (method === "PUT" && path === "/api/v1/servers/home/hooks") {
        return { status: 200, body: configured };
      }
      return undefined;
    });
    startRouter("/servers/home/hooks");

    await screen.findByRole("heading", { name: "Home hooks" });
    expect(screen.getAllByText("Not available").length).toBe(4);
    expect(
      screen.getAllByText(
        "No probe is configured for this server. Set one up on the Hooks tab.",
      ).length,
    ).toBe(2);

    fireEvent.click(screen.getByLabelText(/Docker socket proxy/));
    fireEvent.change(screen.getByLabelText("Proxy address"), {
      target: { value: "http://127.0.0.1:2375" },
    });
    fireEvent.change(screen.getByLabelText("Container label"), {
      target: { value: "dialwarden=e2e" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save hook" }));

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        (item) => item[1]?.method === "PUT",
      );
      expect(call?.[0]).toBe("/api/v1/servers/home/hooks");
      expect(bodyOf(call?.[1] ?? {})).toEqual({
        hook: {
          kind: "dockerProxy",
          url: "http://127.0.0.1:2375",
          containerLabel: "dialwarden=e2e",
        },
      });
    });
    await screen.findByText("Hook saved");
    expect(screen.getAllByText("docker proxy").length).toBe(2);
    expect(screen.getAllByText("Palworld REST API").length).toBe(2);
    expect(screen.queryByText("Not available")).toBeNull();
    expect(
      screen.getByText(/Last changed .* by owner@example.test/),
    ).toBeTruthy();
  });

  it("runs an action after the confirm dialog", async () => {
    stubViewport(1280);
    const fetchMock = stubWorld(OWNER, ([method, path]) => {
      if (method === "GET" && path === "/api/v1/servers/home/hooks") {
        return {
          status: 200,
          body: view({
            hook: {
              kind: "dockerProxy",
              url: "http://127.0.0.1:2375",
              containerLabel: "dialwarden=e2e",
            },
            available: {
              save: null,
              stop: "dockerProxy",
              start: "dockerProxy",
              restart: "dockerProxy",
            },
          }),
        };
      }
      if (method === "POST" && path === "/api/v1/servers/home/hooks/run") {
        return {
          status: 200,
          body: {
            action: "restart",
            source: "dockerProxy",
            at: "2026-11-24T18:10:00Z",
            stopped: null,
            flushed: null,
          },
        };
      }
      return undefined;
    });
    startRouter("/servers/home/hooks");

    await screen.findByRole("heading", { name: "Home hooks" });
    fireEvent.click(await screen.findByRole("button", { name: "Run restart" }));
    const dialog = await screen.findByRole("alertdialog", {
      name: "Run the restart hook?",
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Run restart" }),
    );
    await waitFor(() => {
      const call = fetchMock.mock.calls.find((item) =>
        String(item[0]).endsWith("/hooks/run"),
      );
      expect(bodyOf(call?.[1] ?? {})).toEqual({ action: "restart" });
    });
    await screen.findByText("Restart ran");
  });

  it("keeps a viewer out of the controls with the reason", async () => {
    stubViewport(1280);
    stubWorld(VIEWER);
    startRouter("/servers/home/hooks");
    await screen.findByRole("heading", { name: "Home hooks" });
    expect(
      screen.getByText(/Only the owner or an admin changes the hook/),
    ).toBeTruthy();
    expect(
      (screen.getByLabelText(/SSH command/) as HTMLInputElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Save hook" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Run stop" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("keeps an editor with a read grant out of the actions with the reason (L22)", async () => {
    stubViewport(1280);
    stubWorld(EDITOR, ([method, path]) => {
      if (method === "GET" && path === "/api/v1/servers/home") {
        return { status: 200, body: { ...SERVER, access: "read" } };
      }
      if (method === "GET" && path === "/api/v1/servers/home/hooks") {
        return {
          status: 200,
          body: view({
            available: {
              save: "palworldRest",
              stop: "palworldRest",
              start: null,
              restart: null,
            },
          }),
        };
      }
      return undefined;
    });
    startRouter("/servers/home/hooks");
    await screen.findByRole("heading", { name: "Home hooks" });
    expect(
      screen.getByText(/Your grant on this server is read-only/),
    ).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Run stop" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Run save" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  // P10-B: every control error answers 4xx with its code in the body, so
  // the toast can say what the game server did.
  // Gate 2 N13: "did not answer" sat next to "Answered by"; the row is the
  // probe, and an unknown state says it gave no answer.
  it("names the probe and says when it gave no answer (N13)", async () => {
    stubViewport(1280);
    stubWorld(OWNER, ([method, path]) =>
      method === "GET" && path === "/api/v1/servers/home/status"
        ? {
            status: 200,
            body: {
              state: "unknown",
              players: null,
              source: "palworldRest",
              at: "2026-11-24T18:00:00Z",
              pending: 0,
            },
          }
        : undefined,
    );
    startRouter("/servers/home/hooks");
    await screen.findByText("Palworld REST API (no answer)");
    expect(screen.getByText("Probe")).toBeTruthy();
    expect(screen.queryByText(/Answered by/i)).toBeNull();
  });

  // DIAL-22: the probe password sits in a form (Chrome wants password
  // fields in one), takes no saved login, and Enter saves the probe.
  it("keeps the probe fields in a form that Enter saves", async () => {
    stubViewport(1280);
    let put: unknown = null;
    stubWorld(OWNER, ([method, path], init) => {
      if (method === "PUT" && path === "/api/v1/servers/home/hooks") {
        put = JSON.parse(String(init.body));
        return { status: 200, body: view() };
      }
      return undefined;
    });
    startRouter("/servers/home/hooks");
    const password = await screen.findByLabelText<HTMLInputElement>("Password");
    expect(password.getAttribute("autocomplete")).toBe("new-password");
    const form = password.closest("form");
    expect(form).not.toBeNull();
    const host = within(
      form as HTMLFormElement,
    ).getByLabelText<HTMLInputElement>("Host");
    await userEvent.setup().type(host, "game.example.net{Enter}");
    await waitFor(() => {
      expect(put).toEqual({
        probes: {
          palworldRest: expect.objectContaining({ host: "game.example.net" }),
        },
      });
    });
  });

  // E6 (PR 67 L1): a probe with a port out of range is never sent, even
  // when the form is submitted without the (disabled) Save probe button.
  it("sends nothing for a probe port out of range", async () => {
    stubViewport(1280);
    let puts = 0;
    stubWorld(OWNER, ([method, path]) => {
      if (method === "PUT" && path === "/api/v1/servers/home/hooks") {
        puts += 1;
        return { status: 200, body: view() };
      }
      return undefined;
    });
    startRouter("/servers/home/hooks");
    const port = await screen.findByLabelText<HTMLInputElement>("Port");
    fireEvent.change(port, { target: { value: "70000" } });
    const form = port.closest("form") as HTMLFormElement;
    expect(fireEvent.submit(form)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(puts).toBe(0);
  });

  it("words a control error by its code", () => {
    expect(
      hooksErrorMessage(
        new ApiError(424, {
          error: "control_error",
          code: "Timeout",
          message: "no answer in 5 s",
        } as never),
      ),
    ).toBe("The game server did not answer in time: no answer in 5 s.");
    expect(
      hooksErrorMessage(
        new ApiError(422, { error: "control_error", code: "Refused" } as never),
      ),
    ).toBe("The game server refused the command.");
    expect(controlWords("HostKey")).toContain("host key");
    expect(controlWords("whatever")).toBe(
      "The game server could not be reached",
    );
  });

  it("puts the hook refusals into sentences", () => {
    expect(
      hooksErrorMessage(new ApiError(422, { error: "hook_needs_sftp" })),
    ).toContain("SFTP");
    expect(
      hooksErrorMessage(
        new ApiError(422, { error: "unknown_probe", kind: "a2s" } as never),
      ),
    ).toBe("This pack has no a2s probe.");
    expect(
      hooksErrorMessage(new ApiError(409, { error: "hook_not_configured" })),
    ).toContain("No hook can run this action");
    expect(sourceWord("sshCommand")).toBe("SSH command");
    // Re-walk F3: "Telnet", in the case of the other probe names.
    expect(sourceWord("telnet7dtd")).toBe("Telnet");
    expect(sourceWord("other")).toBe("other");
  });
});
