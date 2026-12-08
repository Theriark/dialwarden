// Panel-managed settings (#45 review): the server matches the typed editor,
// which shows them read-only. A typed change set (session, API token or a
// preset) that changes one is refused with 422 panel_managed and the keys;
// one that keeps its value passes. A schedule may not hold one at all. The
// raw editor stays the owner's and admin's way to change them
// (docs/panels.md), and settings that are not panel-managed are unaffected.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  apiOf,
  apply,
  change,
  fileText,
  PALWORLD_SETTINGS,
} from "../../test/servers.js";
import {
  call,
  INT_SETTING,
  teamFixture,
  type TeamFixture,
} from "../../test/team.js";

/** Panel-managed in the Palworld pack (fixture value 32). */
const PANEL_KEY = "ServerPlayerMaxNum";

let t: TeamFixture;

beforeEach(async () => {
  t = await teamFixture();
});

afterEach(async () => {
  await t.current.close();
});

const changesUrl = () => `/api/v1/servers/${t.servers.a}/change-sets`;

function typed(edits: Record<string, unknown>) {
  return {
    edits: Object.entries(edits).map(([settingKey, value]) => ({
      settingKey,
      value,
    })),
  };
}

describe("panel-managed settings", () => {
  it("refuses a typed edit that changes one, from a session or a token", async () => {
    const made = await call(t.app, t.owner, "POST", "/api/v1/tokens", {
      name: "ci",
      role: "admin",
    });
    const { token } = made.json<{ token: string }>();
    const viaSession = await call(
      t.app,
      t.owner,
      "POST",
      changesUrl(),
      typed({ [PANEL_KEY]: 20, [INT_SETTING]: 20 }),
    );
    const viaToken = await t.app.inject({
      method: "POST",
      url: changesUrl(),
      headers: { authorization: `Bearer ${token}` },
      payload: typed({ [PANEL_KEY]: 20 }),
    });
    for (const response of [viaSession, viaToken]) {
      expect(response.statusCode).toBe(422);
      expect(response.json()).toEqual({
        error: "panel_managed",
        keys: [PANEL_KEY],
      });
    }
    const text = await fileText(t.servers.rootA, PALWORLD_SETTINGS);
    expect(text).toContain(`${PANEL_KEY}=32`);
  });

  it("lets a typed edit keep its value, and leaves other settings alone", async () => {
    const api = apiOf(t.app, t.owner);
    const done = await change(api, t.servers.a, {
      [PANEL_KEY]: 32,
      [INT_SETTING]: 20,
    });
    expect(done.status).toBe("applied");
    expect(done.diff.semantic.map((chip) => chip.settingKey)).toEqual([
      INT_SETTING,
    ]);
  });

  it("lets the owner change one in the raw editor", async () => {
    const before = await fileText(t.servers.rootA, PALWORLD_SETTINGS);
    const text = before.replace(`${PANEL_KEY}=32`, `${PANEL_KEY}=20`);
    const made = await call(t.app, t.owner, "POST", changesUrl(), {
      patches: [{ fileId: "settings", text }],
    });
    expect(made.statusCode, made.body).toBe(201);
    const done = await apply(
      apiOf(t.app, t.owner),
      made.json<{ id: string }>().id,
    );
    expect(done.status).toBe("applied");
    const after = await fileText(t.servers.rootA, PALWORLD_SETTINGS);
    expect(after).toContain(`${PANEL_KEY}=20`);
  });

  it("refuses a preset that would change one", async () => {
    const api = apiOf(t.app, t.owner);
    const preset = await api.post("/api/v1/presets", {
      name: "slots",
      description: "",
      packId: "palworld",
      values: { [PANEL_KEY]: 64 },
    });
    expect(preset.statusCode).toBe(201);
    const id = preset.json<{ id: string }>().id;
    const applied = await api.post(`/api/v1/presets/${id}/apply`, {
      server: t.servers.a,
    });
    expect(applied.statusCode).toBe(422);
    expect(applied.json()).toEqual({
      error: "panel_managed",
      keys: [PANEL_KEY],
    });
  });

  it("refuses a schedule that holds one, whatever its value", async () => {
    const at = new Date(Date.now() + 3_600_000).toISOString();
    for (const value of [20, 32]) {
      const response = await call(t.app, t.owner, "POST", "/api/v1/schedules", {
        server: t.servers.a,
        name: "slots",
        edits: [{ settingKey: PANEL_KEY, value }],
        runAt: at,
      });
      expect(response.statusCode).toBe(422);
      expect(response.json()).toEqual({
        error: "panel_managed",
        keys: [PANEL_KEY],
      });
    }
  });
});
