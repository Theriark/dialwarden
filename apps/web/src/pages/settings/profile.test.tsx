// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../api/queries";
import type { OwnSession, SignedIn } from "../../api/schema";
import {
  bodyOf,
  cardOf,
  OWNER,
  renderWithProviders,
  resetAfterEach,
  stubFetch,
  testQueryClient,
  withSession,
  type Answer,
} from "../../test/render";
import { entitlement } from "../../test/fixtures";
import { startRouter } from "../../test/start";
import { ProfilePage } from "./profile";

// The QR code is drawn from the otpauth URI; the drawing itself is not under
// test, and jsdom has no canvas.
vi.mock("qrcode", () => ({
  toDataURL: async () => "data:image/png;base64,QUJD",
}));

afterEach(resetAfterEach);

const WITH_TOTP: SignedIn = {
  ...OWNER,
  user: { ...OWNER.user, totpEnabled: true },
};

const CODES = [
  "aaaa-1111",
  "bbbb-2222",
  "cccc-3333",
  "dddd-4444",
  "eeee-5555",
  "ffff-6666",
  "gggg-7777",
  "hhhh-8888",
  "iiii-9999",
  "jjjj-0000",
];

const PASSWORD = "owner pass 1";
const NEW_PASSWORD = "new passphrase 2026";
const TOTP_SECRET = "JBSWY3DPEHPK3PXP";

interface World {
  session: SignedIn;
  sessionReads: number;
  bodies: Map<string, unknown[]>;
  sessions: OwnSession[];
  sso: boolean;
}

const FIREFOX =
  "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

// The server orders by last activity, so this device may come second; the
// card pins it first.
const SESSIONS: OwnSession[] = [
  {
    id: "b".repeat(32),
    createdAt: "2026-12-07T07:00:00Z",
    lastSeenAt: "2026-12-07T09:40:00Z",
    userAgent: IPHONE,
    current: false,
  },
  {
    id: "a".repeat(32),
    createdAt: "2026-12-07T08:00:00Z",
    lastSeenAt: "2026-12-07T09:30:00Z",
    userAgent: FIREFOX,
    current: true,
  },
  {
    id: "c".repeat(32),
    createdAt: "2026-12-07T06:00:00Z",
    lastSeenAt: "2026-12-07T06:05:00Z",
    userAgent: null,
    current: false,
  },
];

type Extra = (method: string, path: string) => Answer | undefined;

function stubProfile(world: World, extra?: Extra) {
  return stubFetch(([method, path], init) => {
    const body = bodyOf(init);
    if (method !== "GET") {
      const list = world.bodies.get(path) ?? [];
      list.push(body);
      world.bodies.set(path, list);
    }
    const special = extra?.(method, path);
    if (special !== undefined) {
      return special;
    }
    if (method === "GET" && path === "/api/v1/auth/session") {
      world.sessionReads += 1;
      return { status: 200, body: world.session };
    }
    if (method === "PATCH" && path === "/api/v1/auth/profile") {
      const name =
        typeof body === "object" && body !== null && "name" in body
          ? String(body.name)
          : "";
      world.session = {
        ...world.session,
        user: { ...world.session.user, name },
      };
      return { status: 200, body: { user: world.session.user } };
    }
    if (method === "POST" && path === "/api/v1/auth/password") {
      return { status: 204 };
    }
    if (method === "POST" && path === "/api/v1/auth/totp/enrol") {
      const otpauthUri = `otpauth://totp/Dialwarden:owner?secret=${TOTP_SECRET}`;
      return { status: 200, body: { secret: TOTP_SECRET, otpauthUri } };
    }
    if (method === "POST" && path === "/api/v1/auth/totp/enable") {
      world.session = WITH_TOTP;
      return { status: 200, body: { recoveryCodes: CODES } };
    }
    if (method === "POST" && path === "/api/v1/auth/totp/disable") {
      world.session = OWNER;
      return { status: 204 };
    }
    if (method === "GET" && path === "/api/v1/auth/sessions") {
      return { status: 200, body: { items: world.sessions } };
    }
    if (method === "GET" && path === "/api/v1/auth/oidc") {
      return { status: 200, body: { enabled: world.sso } };
    }
    if (method === "DELETE" && path.startsWith("/api/v1/auth/sessions/")) {
      const id = path.slice("/api/v1/auth/sessions/".length);
      world.sessions = world.sessions.filter((item) => item.id !== id);
      return { status: 204 };
    }
    if (method === "POST" && path === "/api/v1/auth/sessions/sign-out-others") {
      const ended = world.sessions.filter((item) => !item.current).length;
      world.sessions = world.sessions.filter((item) => item.current);
      return { status: 200, body: { ended } };
    }
    return undefined;
  });
}

function world(session: SignedIn = OWNER): World {
  return {
    session,
    sessionReads: 0,
    bodies: new Map(),
    sessions: [...SESSIONS],
    sso: false,
  };
}

function renderProfile(session: SignedIn = OWNER) {
  const client = testQueryClient();
  withSession(client, session);
  const { container } = renderWithProviders(<ProfilePage />, client);
  return { client, container };
}

function fieldIn(scope: HTMLElement, label: string): HTMLInputElement {
  return within(scope).getByLabelText<HTMLInputElement>(label);
}

function buttonIn(scope: HTMLElement, name: string): HTMLButtonElement {
  return within(scope).getByRole<HTMLButtonElement>("button", { name });
}

const CODES_TITLE = "Save your recovery codes";

const dialogNamed = (name: string) => screen.findByRole("dialog", { name });
const alertDialogNamed = (name: string) =>
  screen.findByRole("alertdialog", { name });
const codesDialog = () => screen.queryByRole("dialog", { name: CODES_TITLE });

describe("ProfilePage", () => {
  it("saves the name and keeps Save off while nothing changed", async () => {
    const state = world();
    stubProfile(state);
    const { container } = renderProfile();
    const user = userEvent.setup();
    const card = cardOf(container, "Profile");
    const save = buttonIn(card, "Save");
    expect(save.disabled).toBe(true);
    expect(fieldIn(card, "E-mail address").readOnly).toBe(true);
    await user.type(fieldIn(card, "Name"), " Jr");
    expect(save.disabled).toBe(false);
    await user.click(save);
    await screen.findByText("Profile saved");
    expect(state.bodies.get("/api/v1/auth/profile")).toEqual([
      { name: "Owner Person Jr" },
    ]);
    await waitFor(() => {
      expect(save.disabled).toBe(true);
    });
  });

  it("changes the password and clears the form", async () => {
    const state = world();
    stubProfile(state);
    const { container } = renderProfile();
    const user = userEvent.setup();
    const card = cardOf(container, "Password");
    const button = buttonIn(card, "Change password");
    await user.type(fieldIn(card, "Current password"), PASSWORD);
    await user.type(fieldIn(card, "New password"), NEW_PASSWORD);
    expect(button.disabled).toBe(true);
    await user.type(fieldIn(card, "New password again"), NEW_PASSWORD);
    expect(button.disabled).toBe(false);
    await user.click(button);
    await screen.findByText("Password changed");
    expect(state.bodies.get("/api/v1/auth/password")).toEqual([
      { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
    ]);
    expect(fieldIn(card, "Current password").value).toBe("");
    expect(fieldIn(card, "New password").value).toBe("");
    expect(fieldIn(card, "New password again").value).toBe("");
  });

  it("lands a wrong current password on its field", async () => {
    stubProfile(world(), (method, path) => {
      if (method === "POST" && path === "/api/v1/auth/password") {
        return { status: 401, body: { error: "invalid_credentials" } };
      }
      return undefined;
    });
    const { container } = renderProfile();
    const user = userEvent.setup();
    const card = cardOf(container, "Password");
    await user.type(fieldIn(card, "Current password"), "wrong");
    await user.type(fieldIn(card, "New password"), NEW_PASSWORD);
    await user.type(fieldIn(card, "New password again"), NEW_PASSWORD);
    await user.click(buttonIn(card, "Change password"));
    const alert = await within(card).findByRole("alert");
    expect(alert.textContent).toContain("The current password is wrong.");
    const current = fieldIn(card, "Current password");
    expect(current.getAttribute("aria-invalid")).toBe("true");
  });

  it("turns two-factor on and keeps the recovery codes until they are saved", async () => {
    const state = world();
    stubProfile(state);
    const { client, container } = renderProfile();
    const user = userEvent.setup();
    const card = cardOf(container, "Two-factor sign-in");
    expect(within(card).getByText("Off")).toBeDefined();
    await user.click(buttonIn(card, "Turn on"));
    const enrol = await dialogNamed("Turn on two-factor sign-in");
    await user.type(fieldIn(enrol, "Password"), PASSWORD);
    await user.click(buttonIn(enrol, "Continue"));
    const scan = await dialogNamed("Scan the code");
    expect(state.bodies.get("/api/v1/auth/totp/enrol")).toEqual([
      { password: PASSWORD },
    ]);
    const qrName = "QR code for the authenticator app";
    await within(scan).findByRole("img", { name: qrName });
    const setupKey = within(scan).getByLabelText("Setup key");
    expect(setupKey.textContent).toBe(TOTP_SECRET);
    const turnOn = buttonIn(scan, "Turn on");
    await user.type(fieldIn(scan, "Code from the app"), "12 34");
    expect(turnOn.disabled).toBe(true);
    await user.type(fieldIn(scan, "Code from the app"), " 56");
    expect(turnOn.disabled).toBe(false);
    await user.click(turnOn);
    const codes = await dialogNamed(CODES_TITLE);
    expect(state.bodies.get("/api/v1/auth/totp/enable")).toEqual([
      { code: "123456" },
    ]);
    const shown = () => within(codes).getByLabelText("Recovery codes");
    expect(shown().textContent).toBe(CODES.join("\n"));
    // The session is not refetched while the codes are on screen, and a
    // refetch from elsewhere (the badge flips to On) must not take them away.
    expect(state.sessionReads).toBe(0);
    await client.invalidateQueries({ queryKey: keys.session });
    await within(card).findByText("On");
    expect(codesDialog()).not.toBeNull();
    expect(shown().textContent).toBe(CODES.join("\n"));
    // Neither Escape nor Done closes the dialog before the codes are saved.
    const done = buttonIn(codes, "Done");
    expect(done.disabled).toBe(true);
    await user.keyboard("{Escape}");
    expect(codesDialog()).not.toBeNull();
    await user.click(within(codes).getByLabelText("I have saved these codes"));
    expect(done.disabled).toBe(false);
    await user.click(done);
    await waitFor(() => {
      expect(codesDialog()).toBeNull();
    });
    await screen.findByText("Two-factor sign-in is on");
    expect(within(card).getByText("On")).toBeDefined();
  });

  it("turns two-factor off with the password and a code", async () => {
    const state = world(WITH_TOTP);
    stubProfile(state);
    const { container } = renderProfile(WITH_TOTP);
    const user = userEvent.setup();
    const card = cardOf(container, "Two-factor sign-in");
    expect(within(card).getByText("On")).toBeDefined();
    await user.click(buttonIn(card, "Turn off"));
    const dialog = await alertDialogNamed("Turn off two-factor sign-in");
    const confirm = buttonIn(dialog, "Turn off");
    expect(confirm.disabled).toBe(true);
    await user.type(fieldIn(dialog, "Password"), PASSWORD);
    await user.type(fieldIn(dialog, "Code from the app"), "65 43 21");
    expect(confirm.disabled).toBe(false);
    await user.click(confirm);
    await screen.findByText("Two-factor sign-in is off");
    expect(state.bodies.get("/api/v1/auth/totp/disable")).toEqual([
      { password: PASSWORD, code: "654321" },
    ]);
    await within(card).findByText("Off");
  });

  it("turns two-factor off with a recovery code when the app is lost", async () => {
    const state = world(WITH_TOTP);
    stubProfile(state);
    const { container } = renderProfile(WITH_TOTP);
    const user = userEvent.setup();
    const card = cardOf(container, "Two-factor sign-in");
    await user.click(buttonIn(card, "Turn off"));
    const dialog = await alertDialogNamed("Turn off two-factor sign-in");
    await user.click(buttonIn(dialog, "Use a recovery code"));
    expect(within(dialog).queryByLabelText("Code from the app")).toBeNull();
    await user.type(fieldIn(dialog, "Password"), PASSWORD);
    await user.type(fieldIn(dialog, "Recovery code"), " bbbb-2222 ");
    await user.click(buttonIn(dialog, "Turn off"));
    await screen.findByText("Two-factor sign-in is off");
    expect(state.bodies.get("/api/v1/auth/totp/disable")).toEqual([
      { password: PASSWORD, recoveryCode: "bbbb-2222" },
    ]);
  });

  it("shows the server's refusal inside the disable dialog", async () => {
    stubProfile(world(WITH_TOTP), (method, path) => {
      if (method === "POST" && path === "/api/v1/auth/totp/disable") {
        return { status: 401, body: { error: "invalid_code" } };
      }
      return undefined;
    });
    const { container } = renderProfile(WITH_TOTP);
    const user = userEvent.setup();
    const card = cardOf(container, "Two-factor sign-in");
    await user.click(buttonIn(card, "Turn off"));
    const dialog = await alertDialogNamed("Turn off two-factor sign-in");
    await user.type(fieldIn(dialog, "Password"), PASSWORD);
    await user.type(fieldIn(dialog, "Code from the app"), "000000");
    await user.click(buttonIn(dialog, "Turn off"));
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toContain(
      "The code is wrong or was already used.",
    );
    expect(within(card).getByText("On")).toBeDefined();
  });
  // P10-A L18: a password on the common list is the new password's fault.
  it("lands a common new password on its field", async () => {
    stubProfile(world(), (method, path) => {
      if (method === "POST" && path === "/api/v1/auth/password") {
        return { status: 422, body: { error: "password_too_common" } };
      }
      return undefined;
    });
    const { container } = renderProfile();
    const user = userEvent.setup();
    const card = cardOf(container, "Password");
    await user.type(fieldIn(card, "Current password"), PASSWORD);
    await user.type(fieldIn(card, "New password"), "password1234");
    await user.type(fieldIn(card, "New password again"), "password1234");
    await user.click(buttonIn(card, "Change password"));
    await within(card).findByText(/on a list of common passwords/);
    expect(fieldIn(card, "New password").getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(
      fieldIn(card, "Current password").getAttribute("aria-invalid"),
    ).toBeNull();
    expect(within(card).getAllByText(/common passwords/)).toHaveLength(1);
  });
});

// P10-A X4: the account's own sessions, with the current password asked
// before any of them ends (X4-R).
// DIAL-22: every password form on a signed-in screen names the account for
// password managers with a hidden username field (Chrome: "Password forms
// should have (optionally hidden) username fields"), and its password
// fields say whether they take the current or a new password.
function expectAccountUsername(form: Element, email: string) {
  const usernames = form.querySelectorAll<HTMLInputElement>(
    'input[autocomplete="username"]',
  );
  expect(usernames).toHaveLength(1);
  const [username] = usernames;
  // A visible-to-managers e-mail input, never type=hidden (which password
  // managers skip).
  expect(username?.type).toBe("email");
  expect(username?.value).toBe(email);
  expect(username?.readOnly).toBe(true);
  expect(username?.tabIndex).toBe(-1);
  expect(username?.getAttribute("aria-hidden")).toBe("true");
  expect(username?.className).toContain("sr-only");
  // It comes before the password fields, as a username does.
  const password = form.querySelector('input[type="password"]');
  // Both sit in one real <form> (Chrome: "Password field is not contained
  // in a form").
  expect(password?.closest("form")).not.toBeNull();
  expect(username?.closest("form")).toBe(password?.closest("form"));
  expect(
    password !== null &&
      username !== undefined &&
      (username.compareDocumentPosition(password) &
        Node.DOCUMENT_POSITION_FOLLOWING) !==
        0,
  ).toBe(true);
}

function autocompleteOf(scope: HTMLElement, label: string): string | null {
  return fieldIn(scope, label).getAttribute("autocomplete");
}

describe("password forms name the account", () => {
  it("gives the password change a hidden username and the right autocomplete", async () => {
    stubProfile(world());
    const { container } = renderProfile();
    const card = cardOf(container, "Password");
    const form = card.querySelector("form");
    expect(form).not.toBeNull();
    expectAccountUsername(form as HTMLFormElement, OWNER.user.email);
    expect(autocompleteOf(card, "Current password")).toBe("current-password");
    expect(autocompleteOf(card, "New password")).toBe("new-password");
    expect(autocompleteOf(card, "New password again")).toBe("new-password");
    // Hidden from assistive technology and the tab order: the first stop
    // in the form is the current password.
    expect(within(card).queryByRole("textbox", { name: /e-mail/i })).toBeNull();
    const user = userEvent.setup();
    fieldIn(cardOf(container, "Profile"), "Name").focus();
    await user.click(fieldIn(card, "Current password"));
    await user.tab({ shift: true });
    expect(document.activeElement?.getAttribute("autocomplete")).not.toBe(
      "username",
    );
  });

  it("names the account in the two-factor and the sessions dialogs", async () => {
    stubProfile(world());
    const { container } = renderProfile();
    const user = userEvent.setup();
    await user.click(
      buttonIn(cardOf(container, "Two-factor sign-in"), "Turn on"),
    );
    const enrol = await dialogNamed("Turn on two-factor sign-in");
    expectAccountUsername(enrol, OWNER.user.email);
    expect(autocompleteOf(enrol, "Password")).toBe("current-password");
    await user.keyboard("{Escape}");

    const sessions = cardOf(container, "Sessions");
    await within(sessions).findByText("Safari on iOS");
    await user.click(buttonIn(sessions, "Sign out all other sessions"));
    const end = await alertDialogNamed("Sign out every other session?");
    expectAccountUsername(end, OWNER.user.email);
    expect(autocompleteOf(end, "Current password")).toBe("current-password");
  });

  it("names the account when two-factor is turned off", async () => {
    stubProfile(world(WITH_TOTP));
    const { container } = renderProfile(WITH_TOTP);
    const user = userEvent.setup();
    await user.click(
      buttonIn(cardOf(container, "Two-factor sign-in"), "Turn off"),
    );
    const dialog = await alertDialogNamed("Turn off two-factor sign-in");
    expectAccountUsername(dialog, WITH_TOTP.user.email);
    expect(autocompleteOf(dialog, "Password")).toBe("current-password");
  });

  it("turns two-factor off on Enter, as the Turn off button does", async () => {
    const state = world(WITH_TOTP);
    stubProfile(state);
    const { container } = renderProfile(WITH_TOTP);
    const user = userEvent.setup();
    await user.click(
      buttonIn(cardOf(container, "Two-factor sign-in"), "Turn off"),
    );
    const dialog = await alertDialogNamed("Turn off two-factor sign-in");
    // Enter with a field still empty sends nothing.
    await user.type(fieldIn(dialog, "Password"), `${PASSWORD}{Enter}`);
    expect(state.bodies.get("/api/v1/auth/totp/disable")).toBeUndefined();
    await user.type(fieldIn(dialog, "Code from the app"), "654321{Enter}");
    await screen.findByText("Two-factor sign-in is off");
    expect(state.bodies.get("/api/v1/auth/totp/disable")).toEqual([
      { password: PASSWORD, code: "654321" },
    ]);
  });

  // E12 (PR 67 L1): Enter on the recovery-code toggle is the button's own
  // Enter: it toggles and submits nothing, even with both fields filled.
  it("toggles to a recovery code on Enter without turning two-factor off", async () => {
    const state = world(WITH_TOTP);
    stubProfile(state);
    const { container } = renderProfile(WITH_TOTP);
    const user = userEvent.setup();
    await user.click(
      buttonIn(cardOf(container, "Two-factor sign-in"), "Turn off"),
    );
    const dialog = await alertDialogNamed("Turn off two-factor sign-in");
    await user.type(fieldIn(dialog, "Password"), PASSWORD);
    await user.type(fieldIn(dialog, "Code from the app"), "654321");
    buttonIn(dialog, "Use a recovery code").focus();
    await user.keyboard("{Enter}");
    expect(fieldIn(dialog, "Recovery code")).toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(state.bodies.get("/api/v1/auth/totp/disable")).toBeUndefined();
  });

  // E10 (PR 67 L1): Enter that ends an input-method composition is not a
  // submit.
  it("submits nothing on Enter during an input-method composition", async () => {
    const state = world(WITH_TOTP);
    stubProfile(state);
    const { container } = renderProfile(WITH_TOTP);
    const user = userEvent.setup();
    await user.click(
      buttonIn(cardOf(container, "Two-factor sign-in"), "Turn off"),
    );
    const dialog = await alertDialogNamed("Turn off two-factor sign-in");
    await user.type(fieldIn(dialog, "Password"), PASSWORD);
    await user.type(fieldIn(dialog, "Code from the app"), "654321");
    fireEvent.keyDown(fieldIn(dialog, "Code from the app"), {
      key: "Enter",
      isComposing: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(state.bodies.get("/api/v1/auth/totp/disable")).toBeUndefined();
  });

  it("signs out the other sessions on Enter in the password", async () => {
    const state = world();
    stubProfile(state);
    const { container } = renderProfile();
    const user = userEvent.setup();
    const card = cardOf(container, "Sessions");
    await within(card).findByText("Safari on iOS");
    await user.click(buttonIn(card, "Sign out all other sessions"));
    const dialog = await alertDialogNamed("Sign out every other session?");
    await user.type(fieldIn(dialog, "Current password"), `${PASSWORD}{Enter}`);
    await screen.findByText("2 other sessions signed out");
    expect(state.bodies.get("/api/v1/auth/sessions/sign-out-others")).toEqual([
      { currentPassword: PASSWORD },
    ]);
  });
});

describe("SessionsCard", () => {
  it("lists the sessions with this device marked and names the browsers", async () => {
    stubProfile(world());
    const { container } = renderProfile();
    const card = cardOf(container, "Sessions");
    const list = await within(card).findByRole("list", {
      name: "Your sessions",
    });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    const [mine, phone, bare] = rows as [HTMLElement, HTMLElement, HTMLElement];
    expect(within(mine).getByText("Firefox on Linux")).toBeDefined();
    expect(within(mine).getByText("This device")).toBeDefined();
    // The full user agent stays readable next to the short name.
    expect(within(mine).getByText(FIREFOX)).toBeDefined();
    expect(within(phone).getByText("Safari on iOS")).toBeDefined();
    expect(within(phone).queryByText("This device")).toBeNull();
    expect(within(bare).getByText("Unknown browser")).toBeDefined();
    expect(
      within(bare).getByText("The browser sent no user agent."),
    ).toBeDefined();
    expect(
      within(card).getByRole("button", { name: "Sign out this device" }),
    ).toBeDefined();
  });

  it("signs out every other session with the current password", async () => {
    const state = world();
    stubProfile(state);
    const { container } = renderProfile();
    const user = userEvent.setup();
    const card = cardOf(container, "Sessions");
    await within(card).findByText("Safari on iOS");
    await user.click(buttonIn(card, "Sign out all other sessions"));
    const dialog = await alertDialogNamed("Sign out every other session?");
    const confirm = buttonIn(dialog, "Sign out others");
    // Without the password nothing can be sent.
    expect(confirm.disabled).toBe(true);
    await user.type(fieldIn(dialog, "Current password"), PASSWORD);
    await user.click(confirm);
    await screen.findByText("2 other sessions signed out");
    expect(state.bodies.get("/api/v1/auth/sessions/sign-out-others")).toEqual([
      { currentPassword: PASSWORD },
    ]);
    await waitFor(() => {
      expect(within(card).queryByText("Safari on iOS")).toBeNull();
    });
    expect(buttonIn(card, "Sign out all other sessions").disabled).toBe(true);
    expect(
      within(card).getByText(/this browser is the only one/),
    ).toBeDefined();
  });

  it("keeps the dialog on a wrong password and on the limit, then signs out", async () => {
    const state = world();
    const phone = `/api/v1/auth/sessions/${"b".repeat(32)}`;
    let attempts = 0;
    stubProfile(state, (method, path) => {
      if (method === "DELETE" && path === phone) {
        attempts += 1;
        if (attempts === 1) {
          return { status: 401, body: { error: "invalid_credentials" } };
        }
        if (attempts === 2) {
          return {
            status: 429,
            body: { error: "rate_limited", retryAfter: 60 },
          };
        }
      }
      return undefined;
    });
    const { container } = renderProfile();
    const user = userEvent.setup();
    const card = cardOf(container, "Sessions");
    await within(card).findByText("Safari on iOS");
    await user.click(
      within(card).getByRole("button", { name: /^Sign out Safari on iOS/ }),
    );
    const dialog = await alertDialogNamed("Sign out this session?");
    expect(
      within(dialog).getByText(/Safari on iOS, last active/),
    ).toBeDefined();
    await user.type(fieldIn(dialog, "Current password"), "wrong");
    await user.click(buttonIn(dialog, "Sign out"));
    await within(dialog).findByText("The current password is wrong.");
    expect(
      fieldIn(dialog, "Current password").getAttribute("aria-invalid"),
    ).toBe("true");
    await user.click(buttonIn(dialog, "Sign out"));
    await within(dialog).findByText(
      "Too many attempts. Try again in 60 seconds.",
    );
    await user.click(buttonIn(dialog, "Sign out"));
    await screen.findByText("Session signed out");
    expect(state.bodies.get(phone)).toEqual([
      { currentPassword: "wrong" },
      { currentPassword: "wrong" },
      { currentPassword: "wrong" },
    ]);
    await waitFor(() => {
      expect(within(card).queryByText("Safari on iOS")).toBeNull();
    });
  });

  it("sends a single sign-on account back through the provider when asked", async () => {
    const state = world();
    state.sso = true;
    stubProfile(state, (method, path) => {
      if (
        method === "POST" &&
        path === "/api/v1/auth/sessions/sign-out-others"
      ) {
        return { status: 401, body: { error: "reauth_required" } };
      }
      return undefined;
    });
    const { container } = renderProfile();
    const user = userEvent.setup();
    const card = cardOf(container, "Sessions");
    await within(card).findByText("Safari on iOS");
    await user.click(buttonIn(card, "Sign out all other sessions"));
    const dialog = await alertDialogNamed("Sign out every other session?");
    // With single sign-on on, an empty password may be sent.
    await within(dialog).findByText(/Leave it empty/);
    const confirm = buttonIn(dialog, "Sign out others");
    expect(confirm.disabled).toBe(false);
    await user.click(confirm);
    await within(dialog).findByText("Sign in again first");
    const link = within(dialog).getByRole("link", {
      name: "Sign in with single sign-on",
    });
    expect(link.getAttribute("href")).toBe(
      "/api/v1/auth/oidc/start?returnTo=%2Fsettings%2Fprofile",
    );
    // No password typed: the body carries none.
    expect(state.bodies.get("/api/v1/auth/sessions/sign-out-others")).toEqual([
      {},
    ]);
  });

  it("treats a session another tab already ended as done", async () => {
    stubProfile(world(), (method, path) => {
      if (method === "DELETE" && path.startsWith("/api/v1/auth/sessions/")) {
        return { status: 404, body: { error: "session_not_found" } };
      }
      return undefined;
    });
    const { container } = renderProfile();
    const user = userEvent.setup();
    const card = cardOf(container, "Sessions");
    await within(card).findByText("Safari on iOS");
    await user.click(
      within(card).getByRole("button", { name: /^Sign out Safari on iOS/ }),
    );
    const dialog = await alertDialogNamed("Sign out this session?");
    await user.type(fieldIn(dialog, "Current password"), PASSWORD);
    await user.click(buttonIn(dialog, "Sign out"));
    await screen.findByText("That session had already ended");
    await waitFor(() => {
      expect(
        screen.queryByRole("alertdialog", { name: "Sign out this session?" }),
      ).toBeNull();
    });
  });

  it("goes to sign-in after ending this device's own session", async () => {
    const state = world();
    stubProfile(state, (method, path) => {
      if (method === "GET" && path === "/api/v1/setup") {
        return { status: 200, body: { required: false } };
      }
      if (method === "GET" && path === "/api/v1/entitlement") {
        return { status: 200, body: entitlement() };
      }
      return undefined;
    });
    const { router, client } = startRouter("/settings/profile");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Sign out this device" }),
    );
    const dialog = await alertDialogNamed("Sign out this device?");
    await user.type(fieldIn(dialog, "Current password"), PASSWORD);
    await user.click(buttonIn(dialog, "Sign out"));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/login");
    });
    expect(client.getQueryData(keys.session)).toBeNull();
    expect(state.bodies.get(`/api/v1/auth/sessions/${"a".repeat(32)}`)).toEqual(
      [{ currentPassword: PASSWORD }],
    );
    await screen.findByRole("button", { name: "Sign in" });
  });
});
