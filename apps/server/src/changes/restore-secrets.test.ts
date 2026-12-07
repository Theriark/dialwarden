// L9 (Ruben, 7 Dec: allow the restore, but flag it): a restore that sets a
// secret setting to another value says how many in its answer
// (secretsRestored) and in its audit event. A restore whose secrets are
// identical to the live ones answers 0 and its audit event has no flag.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  apiOf,
  change,
  fileText,
  history,
  PALWORLD_SETTINGS,
  type Api,
} from "../../test/servers.js";

/* eslint-disable security/detect-non-literal-fs-filename -- temporary test folders */
import { secretsChanged } from "./plan.js";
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

  it("counts two secret settings restored at once (T2)", async () => {
    const owner = apiOf(t.app, t.owner);
    const slug = t.servers.a;
    await change(owner, slug, {
      AdminPassword: "adminoldmarker",
      ServerPassword: "serveroldmarker",
    });
    const rotated = await change(owner, slug, {
      AdminPassword: "adminnewmarker",
      ServerPassword: "servernewmarker",
    });
    const snapshot = await beforeOf(owner, slug, rotated.id);
    const editor = apiOf(t.app, t.editor);
    const restored = await editor.post(`/api/v1/snapshots/${snapshot}/restore`);
    expect(restored.statusCode, restored.body).toBe(200);
    expect(restored.json()).toMatchObject({
      status: "applied",
      secretsRestored: 2,
    });
    expect(restoreEvent()).toMatchObject({ secretsRestored: 2 });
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

  // F2: a version whose secrets cannot be located (the file does not parse)
  // never answers 0 when the bytes differ.
  it("flags a restore between two unparseable versions", async () => {
    const owner = apiOf(t.app, t.owner);
    const slug = t.servers.a;
    const file = join(t.servers.rootA, PALWORLD_SETTINGS);
    const original = await fileText(t.servers.rootA, PALWORLD_SETTINGS);
    expect(original).toContain('AdminPassword=""');
    // The OptionSettings line without its closing ")": it no longer parses.
    const broken = (marker: string) =>
      original
        .split("\n")
        .map((line) =>
          line.startsWith("OptionSettings=")
            ? line
                .replace('AdminPassword=""', `AdminPassword="${marker}"`)
                .replace(/\)$/, "")
            : line,
        )
        .join("\n");
    // Two outside edits, each recorded on read as an external snapshot.
    const read = () => owner.get(`/api/v1/servers/${slug}/settings`);
    await writeFile(file, broken("firstmarker"));
    await read();
    await writeFile(file, broken("secondmarker"));
    await read();
    const external = (await history(owner, slug)).entries
      .filter((entry) => entry.cause === "external")
      .map((entry) =>
        entry.snapshots.find((item) => item.fileId === "settings"),
      );
    expect(external).toHaveLength(2);
    // Newest first: the older one holds "firstmarker".
    const first = external[1];
    if (first === undefined) throw new Error("no external snapshot");

    const editor = apiOf(t.app, t.editor);
    const restored = await editor.post(`/api/v1/snapshots/${first.id}/restore`);
    expect(restored.statusCode, restored.body).toBe(200);
    const body = restored.json<{ secretsRestored: number }>();
    expect(body.secretsRestored).toBeGreaterThan(0);
    expect(restored.body).not.toContain("firstmarker");
    expect(restoreEvent()).toMatchObject({
      secretsRestored: body.secretsRestored,
    });
  });

  it("counts secrets it cannot locate, and none for identical bytes", () => {
    const pack = t.app.ctx.packs.get("palworld");
    if (pack === undefined) throw new Error("no palworld pack");
    const text = (marker: string) =>
      new TextEncoder().encode(
        `[/Script/Pal.PalGameWorldSettings]\nOptionSettings=(AdminPassword="${marker}",ServerPlayerMaxNum=32\n`,
      );
    const one = text("onemarker");
    expect(secretsChanged(pack, "settings", one, text("twomarker"))).toBe(
      pack.settings.filter((s) => s.file === "settings" && s.secret === true)
        .length,
    );
    expect(secretsChanged(pack, "settings", one, text("onemarker"))).toBe(0);
    expect(secretsChanged(pack, "settings", null, null)).toBe(0);
  });
});
