// @vitest-environment jsdom
// The add-server wizard's Local folder field: its example path lies outside
// Dialwarden's data folder, which the server refuses as a server root (the
// docs review of PR 45).
import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { entitlement, OWNER } from "../test/fixtures";
import { resetAfterEach, stubFetch, stubViewport } from "../test/render";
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
});
