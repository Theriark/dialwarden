// Gate 2 H1-b: the web names a game file by the last part of its path, for
// the server's system, never by the pack's file id.
import type { PackFile } from "@dialwarden/packs-schema";
import { describe, expect, it } from "vitest";
import { fileNameOfPath, packFileName, settingsFileName } from "./file-name";

const FILES = [
  {
    id: "servercfg",
    paths: {
      linux: ["server/rustserver/cfg/server.cfg"],
      windows: ["server\\\\rustserver\\\\cfg\\\\server.cfg"],
    },
  },
] as unknown as PackFile[];

describe("file names (H1-b)", () => {
  it("takes the last part of a path, either separator", () => {
    expect(fileNameOfPath("Pal/Saved/PalWorldSettings.ini")).toBe(
      "PalWorldSettings.ini",
    );
    expect(fileNameOfPath("a\\\\b\\\\c.cfg")).toBe("c.cfg");
  });

  it("names a pack file for the server's system, else keeps the id", () => {
    expect(packFileName(FILES, "linux", "servercfg")).toBe("server.cfg");
    expect(packFileName(FILES, "windows", "servercfg")).toBe("server.cfg");
    expect(packFileName(FILES, undefined, "servercfg")).toBe("server.cfg");
    expect(packFileName(FILES, "linux", "unknown")).toBe("unknown");
    expect(packFileName(undefined, "linux", "servercfg")).toBe("servercfg");
  });

  it("names a file of the settings answer by its real path", () => {
    const files = [{ fileId: "settings", path: "Pal/PalWorldSettings.ini" }];
    expect(settingsFileName(files, "settings")).toBe("PalWorldSettings.ini");
    expect(settingsFileName(files, "launch")).toBe("launch");
  });
});
