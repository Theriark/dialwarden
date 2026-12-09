// Gate 2 N8: restoring a version the file already holds writes nothing.
// The answer is 422 no_change, and no change set, history entry or audit
// event is recorded (the page said "Version restored" for an empty one).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiOf, history } from "../../test/servers.js";
import { teamFixture, type TeamFixture } from "../../test/team.js";

let t: TeamFixture;

beforeEach(async () => {
  t = await teamFixture();
});

afterEach(async () => {
  await t.current.close();
});

const count = (sql: string) =>
  (t.app.ctx.store.sqlite.prepare(sql).get() as { n: number }).n;

describe("a restore of the version the file holds (N8)", () => {
  it("answers no_change and records nothing", async () => {
    const api = apiOf(t.app, t.owner);
    const imported = (await history(api, t.servers.a)).entries
      .filter((entry) => entry.cause === "import")
      .flatMap((entry) => entry.snapshots)
      .find((item) => item.fileId === "settings");
    if (imported === undefined) throw new Error("no import snapshot");
    const changeSets = count("SELECT count(*) AS n FROM change_sets");
    const restores = () =>
      count(
        "SELECT count(*) AS n FROM audit_events WHERE action = 'POST /api/v1/snapshots/:id/restore'",
      );
    const entries = (await history(api, t.servers.a)).entries.length;

    const restored = await api.post(`/api/v1/snapshots/${imported.id}/restore`);
    expect(restored.statusCode).toBe(422);
    expect(restored.json()).toEqual({ error: "no_change" });
    expect(count("SELECT count(*) AS n FROM change_sets")).toBe(changeSets);
    expect(restores()).toBe(0);
    expect((await history(api, t.servers.a)).entries).toHaveLength(entries);
  });
});
