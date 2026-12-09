// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { keys } from "../../api/queries";
import type { Entitlement } from "../../api/schema";
import { entitlement, paidFromEnvironment } from "../../test/fixtures";
import {
  headerOf,
  OWNER,
  resetAfterEach,
  stubFetch,
  stubViewport,
  type Handler,
} from "../../test/render";
import { startRouter } from "../../test/start";
import { THEME_KEY } from "../../theme/theme";

afterEach(resetAfterEach);

function stubSignedIn(current: Entitlement = entitlement(), extra?: Handler) {
  return stubFetch((route, init) => {
    const special = extra?.(route, init);
    if (special !== undefined) {
      return special;
    }
    const [method, path] = route;
    if (method === "GET" && path === "/api/v1/auth/session") {
      return { status: 200, body: OWNER };
    }
    if (method === "GET" && path === "/api/v1/setup") {
      return { status: 200, body: { required: false } };
    }
    if (method === "GET" && path === "/api/v1/entitlement") {
      return { status: 200, body: current };
    }
    return undefined;
  });
}

const mainNav = () => screen.getByRole("navigation", { name: "Main" });

describe("AppShell", () => {
  it("renders the phone layout: four tabs plus More, the rest in a sheet", async () => {
    // No viewport stub: jsdom has no matchMedia, which the shell treats as the
    // narrowest width.
    stubSignedIn();
    const { router } = startRouter("/schedules");
    await screen.findByRole("heading", { name: "Schedules", level: 1 });
    expect(router.state.location.pathname).toBe("/schedules");
    const nav = mainNav();
    for (const label of ["Fleet", "Activity", "Settings", "More"]) {
      expect(within(nav).getAllByText(label).length).toBeGreaterThan(0);
    }
    expect(within(nav).getAllByRole("link").length).toBe(4);
    await userEvent.setup().click(screen.getByRole("button", { name: "More" }));
    const sheet = await screen.findByRole("dialog", { name: "More" });
    for (const label of ["Schedules", "Matrix", "Reports", "Audit", "Users"]) {
      expect(within(sheet).getByText(label)).toBeDefined();
    }
    await waitFor(() => {
      expect(document.title).toBe("Schedules · Dialwarden");
    });
  });

  it("renders the navigation column at 1440 and remembers the rail", async () => {
    stubViewport(1440);
    stubSignedIn();
    startRouter("/schedules");
    await screen.findByRole("heading", { name: "Schedules", level: 1 });
    const links = within(mainNav()).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      "Fleet",
      "Presets",
      "Schedules",
      "Matrix",
      "Reports",
      "Activity",
      "Audit",
      "Users",
      "Settings",
    ]);
    const active = links.filter((link) => link.getAttribute("aria-current"));
    expect(active.map((link) => link.textContent)).toEqual(["Schedules"]);
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();

    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Collapse navigation" }),
    );
    expect(window.localStorage.getItem("dw.nav")).toBe("rail");
    expect(
      screen.getByRole("button", { name: "Expand navigation" }),
    ).toBeDefined();
    // The rail keeps every entry reachable by name.
    expect(
      within(mainNav()).getByRole("link", { name: "Users" }),
    ).toBeDefined();

    resetAfterEach();
    window.localStorage.setItem("dw.nav", "rail");
    stubViewport(1440);
    stubSignedIn();
    startRouter("/schedules");
    await screen.findByRole("heading", { name: "Schedules", level: 1 });
    expect(
      screen.getByRole("button", { name: "Expand navigation" }),
    ).toBeDefined();
  });

  it("opens the navigation sheet at 768 and closes it on a choice", async () => {
    stubViewport(768);
    stubSignedIn();
    const { router } = startRouter("/schedules");
    await screen.findByRole("heading", { name: "Schedules", level: 1 });
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open navigation" }));
    const sheet = await screen.findByRole("dialog", { name: "Navigation" });
    await user.click(within(sheet).getByRole("link", { name: "Matrix" }));
    await screen.findByRole("heading", { name: "Matrix" });
    expect(router.state.location.pathname).toBe("/matrix");
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Navigation" })).toBeNull();
    });
  });

  it("shows the Development licence banner while an internal-dev licence is effective", async () => {
    stubSignedIn(paidFromEnvironment());
    startRouter("/schedules");
    const banner = await screen.findByText(
      "Development licence, not for production",
    );
    expect(banner.closest("[role=status]")).not.toBeNull();
    expect(screen.getByText("· Theriark Development")).toBeDefined();
  });

  it("signs out from the account menu", async () => {
    const calls: (string | null)[] = [];
    stubSignedIn(entitlement(), ([method, path], init) => {
      if (method === "POST" && path === "/api/v1/auth/logout") {
        calls.push(headerOf(init, "x-csrf-token"));
        return { status: 204 };
      }
      return undefined;
    });
    const { router, client } = startRouter("/schedules");
    await screen.findByRole("heading", { name: "Schedules", level: 1 });
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Account menu for Owner Person" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    await screen.findByRole("heading", { name: "Sign in" });
    expect(router.state.location.pathname).toBe("/login");
    expect(calls).toEqual(["csrf-test"]);
    expect(client.getQueryData(keys.session)).toBeNull();
  });

  // N19-A (Code Reviewer on PR 53): an OIDC account without a usable name
  // claim has name ""; the header, avatar and menu use the person's own
  // e-mail address instead of an empty name and a "?".
  it("names a signed-in user without a name by their own e-mail address", async () => {
    stubViewport(1280);
    const nameless = {
      ...OWNER,
      user: { ...OWNER.user, name: "", email: "sso.person@example.test" },
    };
    stubSignedIn(entitlement(), ([method, path]) =>
      method === "GET" && path === "/api/v1/auth/session"
        ? { status: 200, body: nameless }
        : undefined,
    );
    startRouter("/schedules");
    await screen.findByRole("heading", { name: "Schedules", level: 1 });
    const trigger = screen.getByRole("button", {
      name: "Account menu for sso.person@example.test",
    });
    expect(within(trigger).getByText("S")).toBeTruthy();
    expect(within(trigger).queryByText("?")).toBeNull();
    expect(within(trigger).getByText("sso.person@example.test")).toBeTruthy();
    const user = userEvent.setup();
    await user.click(trigger);
    const menu = await screen.findByRole("menu");
    // The address once, as the name line, not twice.
    expect(within(menu).getAllByText("sso.person@example.test")).toHaveLength(
      1,
    );
    expect(
      screen.queryByRole("button", { name: /^Account menu for\s*$/ }),
    ).toBeNull();
  });

  it("reaches About from the account menu", async () => {
    stubSignedIn(entitlement(), ([method, path]) => {
      if (method === "GET" && path === "/healthz") {
        return { status: 500, body: { error: "internal" } };
      }
      if (method === "GET" && path === "/api/v1/plan/registry") {
        return { status: 500, body: { error: "internal" } };
      }
      return undefined;
    });
    const { router } = startRouter("/schedules");
    await screen.findByRole("heading", { name: "Schedules", level: 1 });
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Account menu for Owner Person" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "About" }));
    await screen.findByRole("heading", { name: "About" });
    expect(router.state.location.pathname).toBe("/about");
  });

  it("switches the theme from the menu and stores the choice", async () => {
    stubSignedIn();
    startRouter("/schedules");
    await screen.findByRole("heading", { name: "Schedules", level: 1 });
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Theme" }));
    await user.click(
      await screen.findByRole("menuitemradio", { name: "Dark" }),
    );
    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    });
    expect(window.localStorage.getItem(THEME_KEY)).toBe("dark");
  });

  it("draws the brand cell as wide as the sidebar at 1440, and the mark over the rail", async () => {
    stubViewport(1440);
    stubSignedIn();
    startRouter("/schedules");
    await screen.findByRole("heading", { name: "Schedules", level: 1 });
    const header = topBar();
    const cell = within(header).getAllByRole("link")[0];
    expect(cell?.className).toContain("w-58");
    expect(brandFiles(cell)).toEqual([
      "/brand/dw-lockup-horizontal.svg",
      "/brand/dw-lockup-horizontal-dark.svg",
    ]);
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Collapse navigation" }));
    const rail = within(header).getAllByRole("link")[0];
    expect(rail?.className).toContain("w-16");
    expect(brandFiles(rail)).toEqual([
      "/brand/dw-mark-small.svg",
      "/brand/dw-mark-small-dark.svg",
    ]);
  });

  it("puts the menu over the rail and a 28 px lockup beside it at 768", async () => {
    stubViewport(768);
    stubSignedIn();
    startRouter("/schedules");
    await screen.findByRole("heading", { name: "Schedules", level: 1 });
    const header = topBar();
    const menu = within(header).getByRole("button", {
      name: "Open navigation",
    });
    expect(menu.parentElement?.className).toContain("w-16");
    const logo = within(header).getAllByRole("img", { name: "Dialwarden" });
    for (const img of logo) {
      expect(img.className.split(" ")).toContain("h-7");
      expect(img.className.split(" ")).not.toContain("h-8");
    }
  });

  it("shows only the mark in a 44 px target at 390, and the title once", async () => {
    stubSignedIn();
    startRouter("/schedules");
    await screen.findByRole("heading", { name: "Schedules", level: 1 });
    const header = topBar();
    const home = within(header).getByRole("link", { name: "Fleet" });
    expect(home.className).toContain("size-11");
    expect(brandFiles(home)).toEqual([
      "/brand/dw-mark-small.svg",
      "/brand/dw-mark-small-dark.svg",
    ]);
    expect(within(header).queryByText("Schedules")).toBeNull();
    expect(screen.getAllByText("Schedules", { selector: "h1" })).toHaveLength(
      1,
    );
  });

  it("swaps the logo by the theme attribute, not by a re-render", async () => {
    stubViewport(1440);
    stubSignedIn();
    startRouter("/schedules");
    await screen.findByRole("heading", { name: "Schedules", level: 1 });
    const before = screen.getAllByRole("img", { name: "Dialwarden" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Theme" }));
    await user.click(
      await screen.findByRole("menuitemradio", { name: "Dark" }),
    );
    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    });
    // The same two images stay; the stylesheet shows the dark one.
    const after = screen.getAllByRole("img", { name: "Dialwarden" });
    expect(after).toEqual(before);
    const [light, dark] = after;
    expect(light?.getAttribute("src")).toBe("/brand/dw-lockup-horizontal.svg");
    expect(light?.className).toContain("dark:hidden");
    expect(dark?.getAttribute("src")).toBe(
      "/brand/dw-lockup-horizontal-dark.svg",
    );
    expect(dark?.className).toMatch(/(^| )hidden( |$)/);
    expect(dark?.className).toContain("dark:block");
  });
});

/** The brand SVGs inside an element, light first. */
function brandFiles(element: HTMLElement | undefined): string[] {
  return [...(element?.querySelectorAll("img") ?? [])].map(
    (img) => img.getAttribute("src") ?? "",
  );
}

/** The shell's top bar (the page headers are header elements too). */
function topBar(): HTMLElement {
  const bar = document.querySelector<HTMLElement>("body header.sticky");
  if (bar === null) throw new Error("no top bar");
  return bar;
}
