// L9 (Ruben, 7 Dec: allow the restore, but flag it): a restore that sets a
// secret setting to another value says how many in its answer
// (secretsRestored) and in its audit event. A restore whose secrets are
// identical to the live ones answers 0 and its audit event has no flag.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiOf, change, history, type Api } from "../../test/servers.js";
import { INT_SETTING, teamFixture, type TeamFixture } from "../../test/team.js";

let t: TeamFixture;

beforeEach(async () => {
  t = await teamFixture();
});

afterEach(async () => {
  await t.current.close();
});

/** The before snapshot of the settings file of a change set. */
async function beforeOf(api: Api, slug: string, id: string): Promise<string> {
  const entry = (await history(api, slug)).entries.find(
    (item) => item.changeSetId === id,
  );
  const snapshot = entry?.snapshots.find(
    (item) => item.kind === "before" && item.fileId === "settings",
  );
  if (snapshot === undefined) throw new Error("no before snapshot");
  return snapshot.id;
}

/** The data of the newest restore audit event. */
function restoreEvent(): Record<string, unknown> {
  const row = t.app.ctx.store.sqlite
    .prepare(
      "SELECT data FROM audit_events WHERE action = ? ORDER BY id DESC LIMIT 1",
    )
    .get("POST /api/v1/snapshots/:id/restore") as { data: string } | undefined;
  if (row === undefined) throw new Error("no restore audit event");
  return JSON.parse(row.data) as Record<string, unknown>;
}

describe("restoring secret settings (L9)", () => {
  it("flags an editor's restore of an old secret value", async () => {
    const owner = apiOf(t.app, t.owner);
    const slug = t.servers.a;
    await change(owner, slug, { AdminPassword: "oldvaluemarker" });
    // The owner rotates the password (for example after a leak).
    const rotated = await change(owner, slug, {
      AdminPassword: "rotatedvaluemarker",
    });
    const snapshot = await beforeOf(owner, slug, rotated.id);

    const editor = apiOf(t.app, t.editor);
    const restored = await editor.post(`/api/v1/snapshots/${snapshot}/restore`);
    expect(restored.statusCode, restored.body).toBe(200);
    const body = restored.json<{ status: string; secretsRestored: number }>();
    expect(body).toMatchObject({ status: "applied", secretsRestored: 1 });
    expect(restored.body).not.toContain("oldvaluemarker");
    expect(restoreEvent()).toMatchObject({ status: 200, secretsRestored: 1 });
    expect(t.app.ctx.audit.verify()).toMatchObject({ valid: true });
  });

  it("does not flag a restore whose secrets are identical", async () => {
    const owner = apiOf(t.app, t.owner);
    const slug = t.servers.a;
    await change(owner, slug, { AdminPassword: "samevaluemarker" });
    const other = await change(owner, slug, { [INT_SETTING]: 20 });
    const snapshot = await beforeOf(owner, slug, other.id);

    const editor = apiOf(t.app, t.editor);
    const restored = await editor.post(`/api/v1/snapshots/${snapshot}/restore`);
    expect(restored.statusCode, restored.body).toBe(200);
    expect(restored.json()).toMatchObject({
      status: "applied",
      secretsRestored: 0,
    });
    const data = restoreEvent();
    expect(data).toMatchObject({ status: 200 });
    expect(data).not.toHaveProperty("secretsRestored");
  });
});
