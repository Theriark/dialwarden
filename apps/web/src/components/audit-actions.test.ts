// Gate 2 N21: every state-changing route of the server has words of its own
// in the audit log, so no row reads only "Request · POST …". The route list
// is read from the server's route files, so a new route without words fails
// here instead of reaching the audit page.
/* eslint-disable security/detect-non-literal-fs-filename -- the repository's own route files */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeAction, isNamedAction } from "./audit-table";

const ROUTES_DIR = join(__dirname, "../../../server/src/routes");

/** "POST /api/v1/…" for every POST, PUT, PATCH and DELETE route. */
function stateChangingRoutes(): string[] {
  const out = new Set<string>();
  const pattern = /\bapi\.(post|put|patch|delete)\(\s*"(\/api\/v1\/[^"]+)"/g;
  for (const name of readdirSync(ROUTES_DIR)) {
    if (!name.endsWith(".ts") || name.endsWith(".test.ts")) continue;
    const text = readFileSync(join(ROUTES_DIR, name), "utf8");
    for (const match of text.matchAll(pattern)) {
      out.add(`${(match[1] ?? "").toUpperCase()} ${match[2] ?? ""}`);
    }
  }
  return [...out].sort();
}

describe("audit action words", () => {
  it("finds the server's state-changing routes", () => {
    // A guard on the reader itself: far fewer would mean the pattern broke.
    expect(stateChangingRoutes().length).toBeGreaterThan(50);
  });

  it("names every state-changing route of the server", () => {
    const unnamed = stateChangingRoutes().filter(
      (route) => !isNamedAction(route),
    );
    expect(unnamed).toEqual([]);
  });

  it("never falls back to the bare method for a known route", () => {
    for (const route of stateChangingRoutes()) {
      expect(["Request", "Removed"]).not.toContain(describeAction(route).word);
    }
  });
});
