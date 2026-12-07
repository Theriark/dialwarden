// @vitest-environment jsdom
// P10-A L18: a new password on the common-password list is refused with
// 422 password_too_common wherever a password is set. Each form shows the
// reason on the password field itself, once, in plain words; the profile's
// password change is covered in settings/profile.test.tsx.
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { entitlement } from "../test/fixtures";
import { resetAfterEach, stubFetch } from "../test/render";
import { startRouter } from "../test/start";

afterEach(() => {
  resetAfterEach();
  window.history.replaceState(null, "", "/");
});

const COMMON = "password1234";
const WORDS = /on a list of common passwords that attackers try first/;

function refuse(target: string, setupRequired = false) {
  return stubFetch(([method, path]) => {
    if (method === "GET" && path === "/api/v1/setup") {
      return { status: 200, body: { required: setupRequired } };
    }
    if (method === "GET" && path === "/api/v1/auth/session") {
      return { status: 401, body: { error: "unauthenticated" } };
    }
    if (method === "GET" && path === "/api/v1/entitlement") {
      return { status: 200, body: entitlement() };
    }
    if (method === "POST" && path === target) {
      return { status: 422, body: { error: "password_too_common" } };
    }
    return undefined;
  });
}

function expectOnPasswordField(label: string) {
  const field = screen.getByLabelText(label);
  expect(field.getAttribute("aria-invalid")).toBe("true");
  // Said once, on the field: no second copy in a form-wide alert.
  expect(screen.getAllByText(WORDS)).toHaveLength(1);
  expect(field.getAttribute("aria-describedby") ?? "").toContain(
    screen.getByText(WORDS).id,
  );
}

describe("password_too_common", () => {
  it("lands on the owner's password at setup", async () => {
    refuse("/api/v1/setup", true);
    startRouter("/setup");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Your name"), "Owner");
    await user.type(screen.getByLabelText("E-mail address"), "o@example.test");
    await user.type(screen.getByLabelText("Password"), COMMON);
    await user.type(screen.getByLabelText("Password again"), COMMON);
    await user.type(screen.getByLabelText("Setup token"), "tok-123");
    await user.click(
      screen.getByRole("button", { name: "Create the owner account" }),
    );
    await screen.findByText(WORDS);
    expectOnPasswordField("Password");
  });

  it("lands on the password when an invitation is accepted", async () => {
    refuse("/api/v1/invitations/accept");
    window.history.replaceState(null, "", "/invite#invite-proof");
    // The page reads the proof from the address bar, not the router.
    startRouter("/invite");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Your name"), "New Person");
    await user.type(screen.getByLabelText("Password"), COMMON);
    await user.type(screen.getByLabelText("Password again"), COMMON);
    await user.click(
      screen.getByRole("button", { name: "Accept the invitation" }),
    );
    await screen.findByText(WORDS);
    expectOnPasswordField("Password");
  });

  it("lands on the new password of a reset link", async () => {
    refuse("/api/v1/auth/password-reset");
    window.history.replaceState(null, "", "/reset#reset-proof");
    startRouter("/reset");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("New password"), COMMON);
    await user.type(screen.getByLabelText("New password again"), COMMON);
    await user.click(screen.getByRole("button", { name: "Set the password" }));
    await screen.findByText(WORDS);
    expectOnPasswordField("New password");
  });
});
