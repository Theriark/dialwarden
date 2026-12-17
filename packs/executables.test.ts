// Gate 2 re-walk F7: the start command snippets of the args file used the
// placeholder ./server_binary while Game executable was empty, so a customer
// could copy a command that cannot work. Each pack with a launch file names
// its game's real executable per operating system; the snippets use it, and
// an os the pack names none for (ARK: Survival Ascended on Linux, which has
// no native server) gets no default, so no snippet is shown until the user
// enters one.
import {
  checkPack,
  defaultExecutable,
  launchSnippets,
} from "@dialwarden/packs-schema";
import { describe, expect, it } from "vitest";
import { loadPack } from "./kit.js";

const EXPECTED: Record<string, { linux?: string; windows?: string }> = {
  "7dtd": {
    linux: "./7DaysToDieServer.x86_64",
    windows: ".\\7DaysToDieServer.exe",
  },
  "ark-sa": {
    windows: ".\\ShooterGame\\Binaries\\Win64\\ArkAscendedServer.exe",
  },
  palworld: { linux: "./PalServer.sh", windows: ".\\PalServer.exe" },
  pzomboid: { linux: "./start-server.sh", windows: ".\\StartServer64.bat" },
  rust: { linux: "./RustDedicated", windows: ".\\RustDedicated.exe" },
  valheim: {
    linux: "./valheim_server.x86_64",
    windows: ".\\valheim_server.exe",
  },
};

describe("default game executables (re-walk F7)", () => {
  for (const [id, expected] of Object.entries(EXPECTED)) {
    it(`${id}: names its executable per os, and the pack checks`, () => {
      const pack = loadPack(id);
      expect(checkPack(pack).problems).toEqual([]);
      expect(defaultExecutable(pack, "launch", "linux")).toBe(expected.linux);
      expect(defaultExecutable(pack, "launch", "windows")).toBe(
        expected.windows,
      );
    });
  }

  it("names no executable for a file without a launch line", () => {
    const pack = loadPack("enshrouded");
    expect(pack.files.some((file) => file.adapter === "launch")).toBe(false);
    for (const file of pack.files) {
      expect(defaultExecutable(pack, file.id, "windows")).toBeUndefined();
    }
    expect(defaultExecutable(loadPack("rust"), "servercfg", "linux")).toBe(
      undefined,
    );
  });

  it("puts the real executable into every snippet, never a placeholder", () => {
    const rust = loadPack("rust");
    const linux = defaultExecutable(rust, "launch", "linux") ?? "";
    const windows = defaultExecutable(rust, "launch", "windows") ?? "";
    const forLinux = launchSnippets("dialwarden-args.txt", linux);
    expect(forLinux.bash).toBe(
      'set -f; eval "exec ./RustDedicated $(cat dialwarden-args.txt)"',
    );
    expect(forLinux.systemd).toContain("exec ./RustDedicated $$(cat");
    const forWindows = launchSnippets("dialwarden-args.txt", windows);
    expect(forWindows.powershell).toBe(
      "Start-Process -FilePath .\\RustDedicated.exe -ArgumentList (Get-Content dialwarden-args.txt -Raw) -NoNewWindow -Wait",
    );
    for (const id of Object.keys(EXPECTED)) {
      const pack = loadPack(id);
      for (const os of ["linux", "windows"] as const) {
        const executable = defaultExecutable(pack, "launch", os);
        if (executable === undefined) continue;
        const all = Object.values(launchSnippets("x.txt", executable));
        expect(all.join("\n")).not.toContain("server_binary");
        expect(all.join("\n")).not.toContain(".\\server.exe ");
      }
    }
  });
});
