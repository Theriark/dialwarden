// L9 (Ruben, 7 Dec: allow the restore, but flag it): a restore that sets a
// secret setting to another value says how many in its answer
// (secretsRestored) and in its audit event. A restore whose secrets are
// identical to the live ones answers 0 and its audit event has no flag.
import { chmod, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  apiOf,
  change,
  changeStrings,
  fileText,
  history,
  PALWORLD_SETTINGS,
  type Api,
} from "../../test/servers.js";

/* eslint-disable security/detect-non-literal-fs-filename -- temporary test folders */
import { secretsChanged } from "./plan.js";
import { restoredSecrets } from "./service.js";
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
    await changeStrings(owner, slug, t.servers.rootA, {
      AdminPassword: "oldvaluemarker",
    });
    // The owner rotates the password (for example after a leak).
    const rotated = await changeStrings(owner, slug, t.servers.rootA, {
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
    await changeStrings(owner, slug, t.servers.rootA, {
      AdminPassword: "adminoldmarker",
      ServerPassword: "serveroldmarker",
    });
    const rotated = await changeStrings(owner, slug, t.servers.rootA, {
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
    await changeStrings(owner, slug, t.servers.rootA, {
      AdminPassword: "samevaluemarker",
    });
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
  /** The OptionSettings line without its closing ")": it no longer parses. */
  function broken(original: string, marker: string): string {
    return original
      .split("\n")
      .map((line) =>
        line.startsWith("OptionSettings=")
          ? line
              .replace('AdminPassword=""', `AdminPassword="${marker}"`)
              .replace(/\)$/, "")
          : line,
      )
      .join("\n");
  }

  /** The settings snapshots of the history entries of one cause, newest first. */
  async function snapshotsOf(api: Api, slug: string, cause: string) {
    return (await history(api, slug)).entries
      .filter((entry) => entry.cause === cause)
      .map((entry) =>
        entry.snapshots.find((item) => item.fileId === "settings"),
      );
  }

  // F2: a version whose secrets cannot be located (here the live file does
  // not parse) never answers 0 for a restore that writes.
  it("flags a restore of a clean version over an unparseable one", async () => {
    const owner = apiOf(t.app, t.owner);
    const slug = t.servers.a;
    const file = join(t.servers.rootA, PALWORLD_SETTINGS);
    const original = await fileText(t.servers.rootA, PALWORLD_SETTINGS);
    expect(original).toContain('AdminPassword=""');
    await writeFile(file, broken(original, "livemarker"));
    await owner.get(`/api/v1/servers/${slug}/settings`);
    const [imported] = await snapshotsOf(owner, slug, "import");
    if (imported === undefined) throw new Error("no import snapshot");

    const editor = apiOf(t.app, t.editor);
    const restored = await editor.post(
      `/api/v1/snapshots/${imported.id}/restore`,
    );
    expect(restored.statusCode, restored.body).toBe(200);
    const body = restored.json<{ status: string; secretsRestored: number }>();
    expect(body.status).toBe("applied");
    expect(body.secretsRestored).toBeGreaterThan(0);
    expect(restored.body).not.toContain("livemarker");
    expect(restoreEvent()).toMatchObject({
      secretsRestored: body.secretsRestored,
    });
  });

  // L9-A: a restore that wrote nothing reports no restored secret, in the
  // answer or the audit event.
  describe("a restore that writes nothing (L9-A)", () => {
    /** The owner rotates AdminPassword; the before snapshot holds the old. */
    async function rotated(): Promise<string> {
      const owner = apiOf(t.app, t.owner);
      await changeStrings(owner, t.servers.a, t.servers.rootA, {
        AdminPassword: "oldvaluemarker",
      });
      const made = await changeStrings(owner, t.servers.a, t.servers.rootA, {
        AdminPassword: "rotatedvaluemarker",
      });
      return beforeOf(owner, t.servers.a, made.id);
    }

    async function restoreAsEditor(snapshot: string) {
      const editor = apiOf(t.app, t.editor);
      const response = await editor.post(
        `/api/v1/snapshots/${snapshot}/restore`,
      );
      expect(response.statusCode, response.body).toBe(200);
      return response.json<{ status: string; secretsRestored: number }>();
    }

    it("conflict: the file changed on the same line during the write", async () => {
      const snapshot = await rotated();
      const file = join(t.servers.rootA, PALWORLD_SETTINGS);
      const servers = t.app.ctx.servers;
      const use = servers.use.bind(servers);
      let calls = 0;
      // The restore reads under one use, then writes under the next: an
      // outside edit of the same line lands in between.
      const spy = vi
        .spyOn(servers, "use")
        .mockImplementation(async (server, task) => {
          calls += 1;
          if (calls === 2) {
            const text = await fileText(t.servers.rootA, PALWORLD_SETTINGS);
            await writeFile(
              file,
              text.replace(
                /ChatPostLimitPerMinute=\d+/,
                "ChatPostLimitPerMinute=7",
              ),
            );
          }
          return use(server, task);
        });
      try {
        const body = await restoreAsEditor(snapshot);
        expect(body).toMatchObject({ status: "conflict", secretsRestored: 0 });
      } finally {
        spy.mockRestore();
      }
      expect(restoreEvent()).not.toHaveProperty("secretsRestored");
    });

    // A read-only folder does not stop root, so the case needs another user.
    it.skipIf(process.getuid?.() === 0)(
      "failed: the connector refuses the write",
      async () => {
        const snapshot = await rotated();
        const folder = dirname(join(t.servers.rootA, PALWORLD_SETTINGS));
        await chmod(folder, 0o555);
        try {
          const body = await restoreAsEditor(snapshot);
          expect(body).toMatchObject({ status: "failed", secretsRestored: 0 });
        } finally {
          await chmod(folder, 0o755);
        }
        expect(restoreEvent()).not.toHaveProperty("secretsRestored");
        const text = await fileText(t.servers.rootA, PALWORLD_SETTINGS);
        expect(text).toContain("rotatedvaluemarker");
      },
    );

    it("failed: the restored version does not pass validation", async () => {
      const owner = apiOf(t.app, t.owner);
      const slug = t.servers.a;
      const file = join(t.servers.rootA, PALWORLD_SETTINGS);
      const original = await fileText(t.servers.rootA, PALWORLD_SETTINGS);
      const read = () => owner.get(`/api/v1/servers/${slug}/settings`);
      await writeFile(file, broken(original, "firstmarker"));
      await read();
      await writeFile(file, broken(original, "secondmarker"));
      await read();
      const external = await snapshotsOf(owner, slug, "external");
      const first = external[1];
      if (first === undefined) throw new Error("no external snapshot");
      const body = await restoreAsEditor(first.id);
      expect(body).toMatchObject({ status: "failed", secretsRestored: 0 });
      expect(restoreEvent()).not.toHaveProperty("secretsRestored");
    });

    it("counts only for applied and pending change sets", () => {
      expect(restoredSecrets("applied", 2)).toBe(2);
      // A parked change set is written later by the flush.
      expect(restoredSecrets("pending", 2)).toBe(2);
      for (const status of ["conflict", "failed", "draft", "reverted"]) {
        expect(restoredSecrets(status, 2), status).toBe(0);
      }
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
