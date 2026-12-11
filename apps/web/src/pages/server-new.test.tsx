// @vitest-environment jsdom
// The add-server wizard's Local folder field: its example path lies outside
// Dialwarden's data folder, which the server refuses as a server root (the
// docs review of PR 45).
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { entitlement, OWNER } from "../test/fixtures";
import { resetAfterEach, stubFetch, stubViewport } from "../test/render";
import { submitAndWatch } from "../test/forms";
import { startRouter } from "../test/start";

afterEach(resetAfterEach);

describe("ServerNewPage", () => {
  it("suggests a Local folder outside the data folder", async () => {
    stubViewport(1280);
    stubFetch(([method, path]) => {
      if (method === "GET" && path === "/api/v1/setup") {
        return { status: 200, body: { required: false } };
      }
      if (method === "GET" && path === "/api/v1/auth/session") {
        return { status: 200, body: OWNER };
      }
      if (method === "GET" && path === "/api/v1/entitlement") {
        return { status: 200, body: entitlement() };
      }
      return undefined;
    });
    startRouter("/servers/new");
    const root = (await screen.findByLabelText(
      "Server folder",
    )) as HTMLInputElement;
    expect(root.placeholder).toBe("/srv/palworld");
    expect(root.placeholder.startsWith("/data")).toBe(false);
    expect(
      screen.getByText(/outside the data folder of Dialwarden\./),
    ).toBeTruthy();
  });

  // AppSec P1 on PR 67: autocomplete="off" does not stop Chromium offering
  // the saved Dialwarden login in a password field, so the panel's SFTP
  // password says new-password; and it sits in a form, as Chrome wants.
  it("keeps the saved login out of the panel SFTP password", async () => {
    stubViewport(1280);
    const fetchMock = stubFetch(([method, path]) => {
      if (method === "GET" && path === "/api/v1/setup") {
        return { status: 200, body: { required: false } };
      }
      if (method === "GET" && path === "/api/v1/auth/session") {
        return { status: 200, body: OWNER };
      }
      if (method === "GET" && path === "/api/v1/entitlement") {
        return { status: 200, body: entitlement() };
      }
      return undefined;
    });
    startRouter("/servers/new");
    fireEvent.click(await screen.findByRole("radio", { name: /SFTP/ }));
    fireEvent.click(
      screen.getByRole("switch", { name: "Panel SFTP with a password" }),
    );
    const password =
      await screen.findByLabelText<HTMLInputElement>("Panel password");
    expect(password.type).toBe("password");
    expect(password.getAttribute("autocomplete")).toBe("new-password");
    expect(password.closest("form")).not.toBeNull();
    // E4 (PR 67 L1): that form only groups the SFTP fields; it never submits
    // (a native submit would be a GET carrying the password).
    fireEvent.change(password, { target: { value: "panel secret" } });
    const result = await submitAndWatch(
      password.closest("form") as HTMLFormElement,
      fetchMock,
    );
    expect(result).toEqual({ prevented: true, sent: [] });
  });
});
