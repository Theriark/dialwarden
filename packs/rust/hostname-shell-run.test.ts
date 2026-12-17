// Gate 2 re-walk F1: a Rust server name holds a | often ("Rust Monthly
// Vanilla | EU"). The value is valid, the launch writer puts it in double
// quotes, the args file lint accepts the line, and the bash start snippet
// run by a real sh and bash hands the game the name as one literal argument,
// with no pipe and no command run. A backtick or a $( ) is still refused by
// the validator, so it never reaches the file.
import { getAdapter } from "@dialwarden/formats";
import {
  launchSnippets,
  lintFile,
  validate,
  writeFileValues,
} from "@dialwarden/packs-schema";
// eslint-disable-next-line security/detect-child-process -- sh and bash, fixed programs, on test bytes
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { fixtureValues, loadPack } from "../kit.js";

/* eslint-disable security/detect-non-literal-fs-filename -- a temporary test folder */

const pack = loadPack("rust");
const ARGS_FILE = "dialwarden-args.txt";
const NAME = "Rust Monthly Vanilla | EU";
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const bytesOf = (line: string) => new TextEncoder().encode(line);

const dir = mkdtempSync(join(tmpdir(), "dw-rust-hostname-"));
const marker = join(dir, "marker");
writeFileSync(
  join(dir, "game.sh"),
  'for a in "$@"; do printf "%s\\n" "$a"; done\n',
);
const snippet = launchSnippets(ARGS_FILE, "sh ./game.sh").bash;
const shells = ["/bin/sh", "/bin/bash"].filter((shell) => existsSync(shell));
const runnable = process.platform !== "win32" && shells.length > 0;

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** The args file line with the server name set by the launch writer. */
function writtenLine(name: string): Uint8Array {
  const line = bytesOf('-batchmode +server.hostname "Old" +server.port 28015');
  return writeFileValues(pack, "launch", line, [
    { key: "server.hostname", value: name },
  ]);
}

describe("Rust server name with a | (re-walk F1)", () => {
  it("is valid, and a backtick or $( ) is still refused", () => {
    const values = fixtureValues(pack);
    values.set("server.hostname", NAME);
    expect(validate(pack, values)).toEqual([]);
    for (const bad of ["Rust `id`", "Rust $(id)", "Rust\nEU"]) {
      values.set("server.hostname", bad);
      const keys = validate(pack, values).map((issue) => issue.key);
      expect(keys, bad).toContain("server.hostname");
    }
  });

  it("is written in double quotes and passes the args file lint", () => {
    const written = writtenLine(NAME);
    expect(text(written)).toContain(`+server.hostname "${NAME}"`);
    const issues = lintFile(pack, "launch", written);
    expect(issues.filter((issue) => issue.severity === "error")).toEqual([]);
    const launch = getAdapter("launch");
    if (launch === undefined) throw new Error("no launch adapter");
    const reread = launch.get(launch.parse(written), {
      kind: "launch",
      flag: "+server.hostname",
    });
    expect(reread).toBe(NAME);
  });

  it.runIf(runnable)(
    "reaches the game as one argument under sh and bash",
    () => {
      // A name that would run a command if the | were read as a pipe.
      const name = `EU | touch ${marker}`;
      const written = writtenLine(name);
      writeFileSync(join(dir, ARGS_FILE), written);
      for (const shell of shells) {
        // eslint-disable-next-line security/detect-child-process -- a fixed shell and the snippet under test
        const result = spawnSync(shell, ["-c", snippet], {
          cwd: dir,
          timeout: 5_000,
        });
        const args = text(result.stdout).split("\n").slice(0, -1);
        expect(args, shell).toEqual([
          "-batchmode",
          "+server.hostname",
          name,
          "+server.port",
          "28015",
        ]);
        expect(existsSync(marker), shell).toBe(false);
      }
    },
  );
});
