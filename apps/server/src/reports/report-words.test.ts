// Gate 2 N14 and N18: the change report and its Discord text use readable
// words: the causes and statuses as History says them, and a whole-file
// change names the file ("server.cfg"), not its pack id ("servercfg").
// The API's own fields keep the raw values.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { editOutside, PALWORLD_SETTINGS, apiOf } from "../../test/servers.js";
import { call, teamFixture, type TeamFixture } from "../../test/team.js";
import { CAUSES, CHANGE_SET_STATUSES } from "../changes/types.js";
import { causeWords, fileLabel, statusWords } from "./service.js";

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
});
