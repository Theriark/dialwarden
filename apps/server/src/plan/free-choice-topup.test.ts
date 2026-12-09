// P10-E F6: on the Free fallback, a server the owner deletes leaves the
// stored choice of editable servers, and its slot goes to the most recently
// edited server not chosen, so 3 servers stay editable. Deleting a server
// that was not chosen leaves the choice as it was.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addServer, apiOf, palworldFolder } from "../../test/servers.js";
import {
  call,
  INT_SETTING,
  teamFixture,
  toFree,
  type TeamFixture,
} from "../../test/team.js";
import { SETTING_KEYS } from "../db/settings.js";

let t: TeamFixture;
let clock = Date.parse("2026-12-09T10:00:00.000Z");

beforeEach(async () => {
  clock = Date.parse("2026-12-09T10:00:00.000Z");
  t = await teamFixture({ now: () => new Date(clock) });
});

afterEach(async () => {
  await t.current.close();
});

interface Editable {
  servers: string[];
  chosen: string[];
  max: number;
}

const editable = async () =>
  (
    await call(t.app, t.owner, "GET", "/api/v1/plan/editable-servers")
  ).json<Editable>();

const stored = () =>
  t.app.ctx.settings.getStrings(SETTING_KEYS.editableServers);

/** Two more servers: c and d, so a deleted choice has a replacement. */
async function fourServers(): Promise<{ c: string; d: string }> {
  const api = apiOf(t.app, t.owner);
  const c = await addServer(api, "demo-c", await palworldFolder(t.base, "c"));
  const d = await addServer(api, "demo-d", await palworldFolder(t.base, "d"));
  return { c, d };
}

describe("the Free choice after a server is deleted (F6)", () => {
  it("tops the choice up so 3 servers stay editable", async () => {
    const { c, d } = await fourServers();
    const { a, b } = t.servers;
    await toFree(t.app, t.owner);
    const set = await call(
      t.app,
      t.owner,
      "PUT",
      "/api/v1/plan/editable-servers",
      { servers: [a, b, c] },
    );
    expect(set.statusCode).toBe(200);

    const removed = await call(
      t.app,
      t.owner,
      "DELETE",
      `/api/v1/servers/${b}`,
    );
    expect(removed.statusCode).toBe(204);

    expect(stored()).not.toContain(b);
    expect(stored().sort()).toEqual([a, c, d].sort());
    const now = await editable();
    expect(now.chosen).toHaveLength(3);
    expect(now.servers.sort()).toEqual([a, c, d].sort());
    // The server that took the slot can be edited.
    const edit = await call(
      t.app,
      t.owner,
      "POST",
      `/api/v1/servers/${d}/change-sets`,
      { edits: [{ settingKey: INT_SETTING, value: 40 }] },
    );
    expect(edit.statusCode, edit.body).toBe(201);
  });

  it("leaves the choice alone when the deleted server was not in it", async () => {
    const { c, d } = await fourServers();
    const { a, b } = t.servers;
    await toFree(t.app, t.owner);
    await call(t.app, t.owner, "PUT", "/api/v1/plan/editable-servers", {
      servers: [a, b, c],
    });
    const removed = await call(
      t.app,
      t.owner,
      "DELETE",
      `/api/v1/servers/${d}`,
    );
    expect(removed.statusCode).toBe(204);
    expect(stored()).toEqual([a, b, c]);
  });

  it("keeps a choice of fewer than 3 when a server outside it is deleted (T1)", async () => {
    const { d } = await fourServers();
    const { a, b } = t.servers;
    await toFree(t.app, t.owner);
    await call(t.app, t.owner, "PUT", "/api/v1/plan/editable-servers", {
      servers: [a, b],
    });
    const removed = await call(
      t.app,
      t.owner,
      "DELETE",
      `/api/v1/servers/${d}`,
    );
    expect(removed.statusCode).toBe(204);
    expect(stored()).toEqual([a, b]);
  });

  it("takes the most recently edited server, and stops at 3 (T2)", async () => {
    const { c, d } = await fourServers();
    const api = apiOf(t.app, t.owner);
    const e = await addServer(api, "demo-e", await palworldFolder(t.base, "e"));
    const { a, b } = t.servers;
    // On Paid, before the switch: d is edited, then e a minute later.
    const editAt = async (server: string, value: number) => {
      clock += 60_000;
      const made = await call(
        t.app,
        t.owner,
        "POST",
        `/api/v1/servers/${server}/change-sets`,
        { edits: [{ settingKey: INT_SETTING, value }] },
      );
      expect(made.statusCode, made.body).toBe(201);
      const id = made.json<{ id: string }>().id;
      const applied = await call(
        t.app,
        t.owner,
        "POST",
        `/api/v1/change-sets/${id}/apply`,
        { runHooks: "none" },
      );
      expect(applied.json()).toMatchObject({ status: "applied" });
    };
    await editAt(d, 41);
    await editAt(e, 42);
    expect(t.app.ctx.servers.recentlyEdited().slice(0, 2)).toEqual([e, d]);

    await toFree(t.app, t.owner);
    await call(t.app, t.owner, "PUT", "/api/v1/plan/editable-servers", {
      servers: [a, b, c],
    });
    const removed = await call(
      t.app,
      t.owner,
      "DELETE",
      `/api/v1/servers/${b}`,
    );
    expect(removed.statusCode).toBe(204);
    // e, the most recently edited, takes the slot; d does not: 3 at most.
    expect(stored()).toEqual([a, c, e]);
    expect((await editable()).chosen).toHaveLength(3);
  });
});
