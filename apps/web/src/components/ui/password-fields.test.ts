// AppSec P1 on PR 67: Chromium's password manager ignores
// autocomplete="off" on a password input, so a field that is not the
// account's own password must say new-password, or the saved Dialwarden
// login can land in a game secret or a panel password. Every PasswordField
// in the app is read here, so a new one without its autocomplete fails.
/* eslint-disable security/detect-non-literal-fs-filename -- the web app's own source files */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "../..");
const ACCOUNT = new Set(["current-password", "new-password"]);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith(".tsx") && !name.includes(".test.") ? [path] : [];
  });
}

/** "file: autocomplete" for every <PasswordField> in the app. */
function passwordFields(): string[] {
  return sources(SRC).flatMap((path) =>
    [
      ...readFileSync(path, "utf8").matchAll(/<PasswordField\b[\s\S]*?\/>/g),
    ].map((match) => {
      const value = /autoComplete="([^"]+)"/.exec(match[0])?.[1] ?? "(none)";
      return `${path.slice(SRC.length + 1)}: ${value}`;
    }),
  );
}

describe("password fields", () => {
  it("finds the app's password fields", () => {
    expect(passwordFields().length).toBeGreaterThan(15);
  });

  it("says current-password or new-password on every one", () => {
    const wrong = passwordFields().filter(
      (line) => !ACCOUNT.has(line.slice(line.lastIndexOf(": ") + 2)),
    );
    expect(wrong).toEqual([]);
  });
});
