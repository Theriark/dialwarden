// @vitest-environment jsdom
// The API tokens page: on Free the form is stopped with the hint and the
// list keeps its revoke; on Paid a new token is shown once and the list
// refreshes; the role choice never reaches above the signed-in user's own.
import type { QueryClient } from "@tanstack/react-query";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import type { TokenView } from "../../api/schema";
import { entitlement, OWNER, paidFromUi } from "../../test/fixtures";
import {
  bodyOf,
  resetAfterEach,
  stubFetch,
  stubViewport,
  type Handler,
} from "../../test/render";
import { startRouter } from "../../test/start";

afterEach(resetAfterEach);

const DAY_MS = 24 * 60 * 60 * 1000;

const EXISTING: TokenView = {
  id: "t1",
  name: "Backup script",
  role: "viewer",
  prefix: "dw_ab12",
  createdAt: "2026-11-24T10:00:00Z",
  lastUsedAt: null,
  expiresAt: "2027-02-22T10:00:00.000Z",
  expired: false,
};

function stubWorld(paid: boolean, session = OWNER, extra?: Handler) {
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
      return { status: 200, body: paid ? paidFromUi() : entitlement() };
    }
    if (method === "GET" && path === "/api/v1/tokens") {
      return { status: 200, body: { items: [EXISTING] } };
    }
    return undefined;
  });
}

describe("ApiAccessPage", () => {
  it("stops the form on Free with the hint and keeps the list", async () => {
    stubViewport(1280);
    stubWorld(false);
    startRouter("/settings/tokens");
    await screen.findByText("Stopped on Free");
    expect(
      screen.getByText("API tokens is part of the Paid plan."),
    ).toBeDefined();
    expect(screen.getByLabelText("Name")).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Create token" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(await screen.findByText("Backup script")).toBeDefined();
    expect(screen.getByRole("button", { name: "Revoke" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("makes a token on Paid and shows the value once", async () => {
    stubViewport(1280);
    const bodies: unknown[] = [];
    stubWorld(true, OWNER, ([method, path], init) => {
      if (method === "POST" && path === "/api/v1/tokens") {
        bodies.push(bodyOf(init));
        return {
          status: 201,
          body: {
            ...EXISTING,
            id: "t2",
            name: "Deploy job",
            role: "editor",
            prefix: "dw_cd34",
            token: "dw_cd34_value_shown_once",
          },
        };
      }
      return undefined;
    });
    const { client } = startRouter("/settings/tokens");
    await screen.findByText("Ready");
    const user = userEvent.setup();
    const name = screen.getByLabelText("Name");
    await user.type(name, "Deploy job");
    await user.selectOptions(screen.getByLabelText("Acts as"), "editor");
    await user.click(screen.getByRole("button", { name: "Create token" }));
    const reveal = await screen.findByRole("dialog", {
      name: "Your new API token",
    });
    expect(within(reveal).getByLabelText("API token").textContent).toBe(
      "dw_cd34_value_shown_once",
    );
    // The expiry is preselected at 90 days (P10-A L23).
    expect(bodies).toEqual([
      { name: "Deploy job", role: "editor", expiresAt: expect.any(String) },
    ]);
    const sent = Date.parse((bodies[0] as { expiresAt: string }).expiresAt);
    expect(Math.abs(sent - (Date.now() + 90 * DAY_MS))).toBeLessThan(60_000);
    await waitFor(() => {
      expect((name as HTMLInputElement).value).toBe("");
    });
    // Only the dialog holds the value: no mutation in the cache keeps it.
    await waitFor(() => {
      expect(JSON.stringify(mutationData(client))).not.toContain(
        "value_shown_once",
      );
    });
    await user.click(within(reveal).getByLabelText("I have copied it"));
    await user.click(within(reveal).getByRole("button", { name: "Done" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(document.body.textContent).not.toContain("value_shown_once");
  });

  // P10-A L23: the expiry choice, the no-expiry warning, a custom day and
  // the server's answer to a day already past.
  it("sends no expiry only after the warning shows", async () => {
    stubViewport(1280);
    const bodies: unknown[] = [];
    stubWorld(true, OWNER, ([method, path], init) => {
      if (method === "POST" && path === "/api/v1/tokens") {
        bodies.push(bodyOf(init));
        return {
          status: 201,
          body: {
            ...EXISTING,
            id: "t3",
            name: "Forever job",
            expiresAt: null,
            token: "dw_ef56_value",
          },
        };
      }
      return undefined;
    });
    startRouter("/settings/tokens");
    await screen.findByText("Ready");
    const user = userEvent.setup();
    const select = screen.getByLabelText<HTMLSelectElement>("Expires");
    expect(select.value).toBe("90");
    expect(screen.queryByText("This token never expires")).toBeNull();
    await user.type(screen.getByLabelText("Name"), "Forever job");
    await user.selectOptions(select, "never");
    expect(screen.getByText("This token never expires")).toBeDefined();
    expect(screen.getByText(/If it leaks, whoever holds it/)).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Create token" }));
    const reveal = await screen.findByRole("dialog", {
      name: "Your new API token",
    });
    expect(within(reveal).getByText(/It never expires\./)).toBeDefined();
    expect(bodies).toEqual([
      { name: "Forever job", role: "viewer", expiresAt: null },
    ]);
  });

  it("sends the end of a custom day and shows a day already past on the date", async () => {
    // A zone other than UTC, so the end of the day is the person's own:
    // 23:59:59 in New York on 31 January is 04:59:59 UTC on 1 February
    // (Test Engineer T3).
    const zone = process.env["TZ"];
    process.env["TZ"] = "America/New_York";
    onTestFinished(() => {
      if (zone === undefined) delete process.env["TZ"];
      else process.env["TZ"] = zone;
    });
    stubViewport(1280);
    const bodies: unknown[] = [];
    stubWorld(true, OWNER, ([method, path], init) => {
      if (method === "POST" && path === "/api/v1/tokens") {
        bodies.push(bodyOf(init));
        return { status: 422, body: { error: "token_expiry_past" } };
      }
      return undefined;
    });
    startRouter("/settings/tokens");
    await screen.findByText("Ready");
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Name"), "Dated job");
    await user.selectOptions(screen.getByLabelText("Expires"), "custom");
    const date = screen.getByLabelText<HTMLInputElement>("Expiry date");
    const create = screen.getByRole("button", { name: "Create token" });
    // No day yet: nothing to send.
    expect(create).toHaveProperty("disabled", true);
    fireEvent.change(date, { target: { value: "2027-01-31" } });
    expect(create).toHaveProperty("disabled", false);
    await user.click(create);
    await screen.findByText(
      "The expiry date has already passed. Pick a date in the future.",
    );
    expect(bodies).toEqual([
      {
        name: "Dated job",
        role: "viewer",
        expiresAt: "2027-02-01T04:59:59.000Z",
      },
    ]);
    // The message belongs to the date field, not to the whole form.
    expect(date.getAttribute("aria-invalid")).toBe("true");
    expect(
      screen.getAllByText(
        "The expiry date has already passed. Pick a date in the future.",
      ),
    ).toHaveLength(1);
  });

  // Test Engineer T2: the chosen number of days is what is sent.
  it.each([
    ["7", 7],
    ["365", 365],
  ])("sends now plus the days of the %s choice", async (choice, days) => {
    stubViewport(1280);
    const bodies: unknown[] = [];
    stubWorld(true, OWNER, ([method, path], init) => {
      if (method === "POST" && path === "/api/v1/tokens") {
        bodies.push(bodyOf(init));
        return {
          status: 201,
          body: { ...EXISTING, id: "t6", token: "dw_gh78_value" },
        };
      }
      return undefined;
    });
    startRouter("/settings/tokens");
    await screen.findByText("Ready");
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Name"), "Timed job");
    await user.selectOptions(screen.getByLabelText("Expires"), choice);
    await user.click(screen.getByRole("button", { name: "Create token" }));
    await screen.findByRole("dialog", { name: "Your new API token" });
    const sent = Date.parse((bodies[0] as { expiresAt: string }).expiresAt);
    expect(Math.abs(sent - (Date.now() + days * DAY_MS))).toBeLessThan(60_000);
  });

  it("lists the expiry, an expired token and one without an expiry", async () => {
    stubViewport(1280);
    stubWorld(true, OWNER, ([method, path]) => {
      if (method === "GET" && path === "/api/v1/tokens") {
        return {
          status: 200,
          body: {
            items: [
              EXISTING,
              {
                ...EXISTING,
                id: "t4",
                name: "Old job",
                expiresAt: "2026-12-01T10:00:00.000Z",
                expired: true,
              },
              { ...EXISTING, id: "t5", name: "Forever job", expiresAt: null },
            ],
          },
        };
      }
      return undefined;
    });
    startRouter("/settings/tokens");
    const table = await screen.findByRole("table", { name: "API tokens" });
    expect(within(table).getByText("Expires")).toBeDefined();
    const old = within(table).getByText("Old job").closest("tr");
    const forever = within(table).getByText("Forever job").closest("tr");
    const backup = within(table).getByText("Backup script").closest("tr");
    if (old === null || forever === null || backup === null) {
      throw new Error("a token row is missing");
    }
    expect(within(old).getByText("Expired")).toBeDefined();
    // An expired token can still be revoked.
    expect(within(old).getByRole("button", { name: "Revoke" })).toBeDefined();
    expect(within(forever).getByText("No expiry")).toBeDefined();
    expect(within(backup).queryByText("Expired")).toBeNull();
    expect(within(backup).getByText(/22 Feb 2027/)).toBeDefined();
  });

  it("offers each role only the roles up to its own", async () => {
    const offered: [string, (string | null)[]][] = [];
    for (const role of ["owner", "admin", "editor", "viewer"]) {
      stubViewport(1280);
      stubWorld(true, { ...OWNER, user: { ...OWNER.user, role } });
      startRouter("/settings/tokens");
      await screen.findByText("Ready");
      offered.push([
        role,
        within(screen.getByLabelText("Acts as"))
          .getAllByRole("option")
          .map((option) => option.textContent),
      ]);
      resetAfterEach();
    }
    expect(offered).toEqual([
      ["owner", ["Admin", "Editor", "Viewer"]],
      ["admin", ["Admin", "Editor", "Viewer"]],
      ["editor", ["Editor", "Viewer"]],
      ["viewer", ["Viewer"]],
    ]);
  });

  it("keeps Create token off on Free even with a name typed", async () => {
    stubViewport(1280);
    stubWorld(false);
    startRouter("/settings/tokens");
    await screen.findByText("Stopped on Free");
    const name = screen.getByLabelText<HTMLInputElement>("Name");
    // The field is disabled; a value set from outside still makes no token.
    fireEvent.change(name, { target: { value: "Deploy job" } });
    expect(screen.getByRole("button", { name: "Create token" })).toHaveProperty(
      "disabled",
      true,
    );
  });
});

/** The data every mutation in the cache still holds. */
function mutationData(client: QueryClient): unknown[] {
  return client
    .getMutationCache()
    .getAll()
    .map((mutation) => mutation.state.data);
}
