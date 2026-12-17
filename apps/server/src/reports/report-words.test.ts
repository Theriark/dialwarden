// Gate 2 N14 and N18: the change report and its Discord text use readable
// words: the causes and statuses as History says them, and a whole-file
// change names the file ("server.cfg"), not its pack id ("servercfg").
// The API's own fields keep the raw values.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  apiOf,
  change,
  editOutside,
  PALWORLD_SETTINGS,
} from "../../test/servers.js";
import { call, teamFixture, type TeamFixture } from "../../test/team.js";
import { CAUSES, CHANGE_SET_STATUSES } from "../changes/types.js";
import {
  causeWords,
  chipText,
  fileLabel,
  statusWords,
  valueText,
} from "./service.js";

let t: TeamFixture;

beforeEach(async () => {
  t = await teamFixture();
});

afterEach(async () => {
  await t.current.close();
});

describe("readable words in reports (N14, N18)", () => {
  it("has words for every cause and status", () => {
    for (const cause of CAUSES) {
      expect(causeWords(cause), cause).not.toBe(cause);
    }
    for (const status of CHANGE_SET_STATUSES) {
      expect(statusWords(status), status).not.toBe(status);
    }
    expect(causeWords("schedule_revert")).toBe("Scheduled change reverted");
  });

  it("names a pack file by its file name", () => {
    const rust = t.app.ctx.packs.get("rust");
    expect(fileLabel(rust, "servercfg", "linux")).toBe("server.cfg");
    const palworld = t.app.ctx.packs.get("palworld");
    expect(fileLabel(palworld, "settings", "linux")).toBe(
      "PalWorldSettings.ini",
    );
    expect(fileLabel(palworld, "no-such-file", "linux")).toBe("no-such-file");
  });

  it("writes an outside edit in words, with its file name", async () => {
    await editOutside(
      t.servers.rootA,
      PALWORLD_SETTINGS,
      "ExpRate=1.000000",
      "ExpRate=2.000000",
    );
    // A settings read records the outside edit.
    await apiOf(t.app, t.owner).get(`/api/v1/servers/${t.servers.a}/settings`);
    const report = await call(t.app, t.owner, "GET", "/api/v1/reports/changes");
    expect(report.statusCode).toBe(200);
    const body = report.json<{
      markdown: string;
      discord: { content: string };
      servers: { entries: { cause: string; status: string }[] }[];
    }>();
    expect(body.markdown).toContain("Edited outside Dialwarden, Applied");
    expect(body.discord.content).toContain("Edited outside Dialwarden");
    expect(body.markdown).toContain("First import, Applied");
    expect(body.markdown).toContain("PalWorldSettings.ini:");
    for (const text of [body.markdown, body.discord.content]) {
      expect(text).not.toMatch(/, (external|import|applied)\b/);
      expect(text).not.toMatch(/\bsettings: \d+ lines?/);
    }
    // The API's fields stay raw.
    const causes = body.servers.flatMap((s) => s.entries.map((e) => e.cause));
    expect(causes).toContain("external");
  });

  // Re-walk F12: History, the preview and the Markdown say the same.
  it("words statuses exactly as History does", () => {
    expect(statusWords("reverted")).toBe("Undone by a rollback");
    expect(statusWords("pending")).toBe("Waiting for the server to stop");
    expect(statusWords("conflict")).toBe("Ended in a conflict");
    expect(statusWords("failed")).toBe("Save failed");
    expect(statusWords("applied")).toBe("Applied");
  });

  // Re-walk F11: a choice reads by its pack label, as History shows it.
  it("words a choice by its label, in the preview, Markdown and Discord", async () => {
    const palworld = t.app.ctx.packs.get("palworld");
    const difficulty = palworld?.settings.find((s) => s.key === "Difficulty");
    expect(valueText("Hard", difficulty)).toBe("Hard");
    expect(valueText("None", difficulty)).toBe("None (rates decide)");
    expect(valueText(true)).toBe("on");
    expect(valueText(null)).toBe("not set");
    const words = chipText(
      {
        kind: "changed",
        fileId: "settings",
        settingKey: "Difficulty",
        label: "Difficulty label",
        from: "Normal",
        to: "Hard",
        restartRequired: false,
      },
      false,
      difficulty,
    );
    expect(words).toBe("Difficulty label: Normal → Hard");

    const api = apiOf(t.app, t.owner);
    await change(api, t.servers.a, { Difficulty: "Hard" });
    const report = await call(t.app, t.owner, "GET", "/api/v1/reports/changes");
    expect(report.statusCode).toBe(200);
    const body = report.json<{
      markdown: string;
      discord: { content: string };
      servers: { entries: { chips: string[] }[] }[];
    }>();
    const chips = body.servers.flatMap((s) =>
      s.entries.flatMap((e) => e.chips),
    );
    expect(chips).toContain(
      "Difficulty label: None (rates decide) → Hard (restart required)",
    );
    for (const text of [body.markdown, body.discord.content]) {
      expect(text).toContain("None (rates decide) → Hard");
      expect(text).not.toMatch(/Difficulty label: None to Hard/);
    }
  });

  // Re-walk F11, Test Engineer gaps: the History wording of change-chip.tsx
  // for a changed chip from or to "not set", list item labels, and a stored
  // value matched to its option across string and number.
  it("words a change from or to nothing as History does", () => {
    const palworld = t.app.ctx.packs.get("palworld");
    const difficulty = palworld?.settings.find((s) => s.key === "Difficulty");
    const changed = (from: unknown, to: unknown) =>
      chipText(
        {
          kind: "changed",
          fileId: "settings",
          settingKey: "Difficulty",
          label: "Difficulty label",
          from: from as null,
          to: to as null,
          restartRequired: false,
        },
        false,
        difficulty,
      );
    expect(changed(null, "Hard")).toBe("Difficulty label: set to Hard");
    expect(changed("Hard", null)).toBe("Difficulty label: removed (was Hard)");
    expect(changed("Normal", "Hard")).toBe("Difficulty label: Normal → Hard");
  });

  it("words each list item by its choice label, joined with commas", () => {
    const palworld = t.app.ctx.packs.get("palworld");
    const platforms = palworld?.settings.find(
      (s) => s.key === "CrossplayPlatforms",
    );
    expect(valueText(["Steam", "PS5", "Xbox"], platforms)).toBe(
      "Steam, PlayStation 5, Xbox",
    );
    // An item that is no choice keeps its value.
    expect(valueText(["PS5", "Mac9"], platforms)).toBe("PlayStation 5, Mac9");
  });

  it("matches a stored value to its option across string and number", () => {
    const seven = t.app.ctx.packs.get("7dtd");
    const visibility = seven?.settings.find(
      (s) => s.key === "ServerVisibility",
    );
    // Numeric options, a value stored as text in the file.
    expect(valueText("1", visibility)).toBe("Friends only");
    expect(valueText(1, visibility)).toBe("Friends only");
    if (visibility === undefined) throw new Error("no ServerVisibility");
    // Text options, a value stored as a number.
    const textual = {
      ...visibility,
      enum: [
        { value: "0", label: "Hidden" },
        { value: "2", label: "Everyone" },
      ],
    };
    expect(valueText(2, textual)).toBe("Everyone");
    expect(valueText(3, textual)).toBe("3");
  });
});
