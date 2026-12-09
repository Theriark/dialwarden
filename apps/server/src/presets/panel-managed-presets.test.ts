// #46 review M1: panel-managed settings (the server name, ports, player
// slots) are pack-wide, so a preset leaves them out instead of failing. A
// preset saved "From server" stores only the shared settings and names what
// it left out (skipped); a preset stored before is applied without them,
// alone or in bulk, and the answer names them. The typed settings API and
// schedules still refuse them (changes/panel-managed.test.ts).
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addServer,
  apiOf,
  change,
  changeStrings,
  fileText,
  PALWORLD_SETTINGS,
  sevenDaysFolder,
  type Api,
} from "../../test/servers.js";
import {
  call,
  INT_SETTING,
  teamFixture,
  type TeamFixture,
} from "../../test/team.js";

let t: TeamFixture;

beforeEach(async () => {
  t = await teamFixture();
});

afterEach(async () => {
  await t.current.close();
});

interface Applied {
  id: string;
  status: string;
  diff: { semantic: { settingKey: string | null }[] };
  skipped: string[];
}

/** A preset row as stored before #46, which may hold panel-managed keys. */
function storedPreset(packId: string, values: Record<string, unknown>) {
  const id = randomUUID();
  t.app.ctx.store.sqlite
    .prepare(
      'INSERT INTO presets (id, name, description, pack_id, "values", created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      id,
      "stored",
      "",
      packId,
      JSON.stringify(values),
      new Date().toISOString(),
    );
  return id;
}

async function settingsOf(api: Api, slug: string) {
  const response = await api.get(`/api/v1/servers/${slug}/settings`);
  return response.json<{ values: Record<string, unknown> }>().values;
}

/** The built-in 7DTD preset stock-v3, as the pack ships it. */
function stockV3(): Record<string, unknown> {
  const pack = t.app.ctx.packs.get("7dtd");
  const preset = pack?.presets.find((item) => item.id === "stock-v3");
  if (preset === undefined) throw new Error("no stock-v3 preset");
  return { ...preset.values };
}

const STOCK_V3_PANEL = [
  "ServerMaxPlayerCount",
  "ServerPassword",
  "ServerVisibility",
];

describe("presets and panel-managed settings (#46 M1)", () => {
  it("applies a full preset from one server to another without its name or port", async () => {
    const api = apiOf(t.app, t.owner);
    // Server A differs from B in a shared setting and in its name.
    await change(api, t.servers.a, { [INT_SETTING]: 20 });
    await changeStrings(api, t.servers.a, t.servers.rootA, {
      ServerName: "Server A only",
    });
    const values = await settingsOf(api, t.servers.a);
    const created = await api.post("/api/v1/presets", {
      name: "From A",
      description: "",
      packId: "palworld",
      values,
    });
    expect(created.statusCode).toBe(201);
    const preset = created.json<{
      id: string;
      values: Record<string, unknown>;
      skipped: string[];
    }>();
    expect(preset.skipped).toEqual(
      expect.arrayContaining([
        "ServerName",
        "PublicPort",
        "ServerPlayerMaxNum",
      ]),
    );
    expect(preset.values).not.toHaveProperty("ServerName");

    const applied = await api.post(`/api/v1/presets/${preset.id}/apply`, {
      server: t.servers.b,
    });
    expect(applied.statusCode, applied.body).toBe(200);
    const body = applied.json<Applied>();
    // Stored without them, so nothing left to skip at apply.
    expect(body.skipped).toEqual([]);
    expect(body.diff.semantic.map((chip) => chip.settingKey)).toEqual([
      INT_SETTING,
    ]);
    const done = await api.post(`/api/v1/change-sets/${body.id}/apply`, {
      runHooks: "none",
    });
    expect(done.json()).toMatchObject({ status: "applied" });
    const b = await settingsOf(api, t.servers.b);
    expect(b).toMatchObject({
      [INT_SETTING]: 20,
      ServerName: "Lighthouse Keepers, (EU) synthetic",
      PublicPort: 8211,
    });
    const text = await fileText(t.servers.rootB, PALWORLD_SETTINGS);
    expect(text).not.toContain("Server A only");
  });

  it("saves and applies the built-in 7DTD preset without its panel-managed settings", async () => {
    const api = apiOf(t.app, t.owner);
    const root = await sevenDaysFolder(t.base, "seven");
    const slug = await addServer(api, "seven", root);
    // Something stock-v3 changes back: a shared setting.
    await change(api, slug, { PlayerKillingMode: 1 });

    const created = await api.post("/api/v1/presets", {
      name: "Stock v3",
      description: "",
      packId: "7dtd",
      values: stockV3(),
    });
    expect(created.statusCode, created.body).toBe(201);
    const saved = created.json<{
      id: string;
      values: Record<string, unknown>;
      skipped: string[];
    }>();
    expect(saved.skipped.sort()).toEqual(STOCK_V3_PANEL);
    for (const key of STOCK_V3_PANEL) {
      expect(saved.values).not.toHaveProperty(key);
    }
    const applied = await api.post(`/api/v1/presets/${saved.id}/apply`, {
      server: slug,
    });
    expect(applied.statusCode, applied.body).toBe(200);
    const keys = applied
      .json<Applied>()
      .diff.semantic.map((chip) => chip.settingKey);
    expect(keys).toContain("PlayerKillingMode");
    for (const key of STOCK_V3_PANEL) expect(keys).not.toContain(key);

    // The same preset stored before #46, with its panel keys: applied
    // alone and in bulk, it skips them and says so.
    const stored = storedPreset("7dtd", stockV3());
    const single = await api.post(`/api/v1/presets/${stored}/apply`, {
      server: slug,
    });
    expect(single.statusCode, single.body).toBe(200);
    expect(single.json<Applied>().skipped.sort()).toEqual(STOCK_V3_PANEL);
    const bulk = await call(
      t.app,
      t.owner,
      "POST",
      `/api/v1/presets/${stored}/bulk-drafts`,
      { servers: [slug] },
    );
    expect(bulk.statusCode).toBe(200);
    const item = bulk.json<{
      items: { changeSet: Applied | null; skipped: string[] }[];
    }>().items[0];
    expect(item?.changeSet?.status).toBe("draft");
    expect(item?.skipped.sort()).toEqual(STOCK_V3_PANEL);
  });

  it("refuses a preset of panel-managed settings only", async () => {
    const api = apiOf(t.app, t.owner);
    const created = await api.post("/api/v1/presets", {
      name: "Names",
      description: "",
      packId: "palworld",
      values: { ServerName: "x", PublicPort: 8211 },
    });
    expect(created.statusCode).toBe(422);
    expect(created.json()).toEqual({
      error: "panel_managed",
      keys: ["ServerName", "PublicPort"],
    });
    // A stored one of only those keys has nothing to apply.
    const stored = storedPreset("palworld", { ServerName: "x" });
    const applied = await api.post(`/api/v1/presets/${stored}/apply`, {
      server: t.servers.a,
    });
    expect(applied.statusCode).toBe(422);
    expect(applied.json()).toEqual({
      error: "no_change",
      skipped: ["ServerName"],
    });
  });

  // Gate 2 N20: a preset copied Valheim's instance number to every server
  // of a bulk apply. Per-server settings are left out like panel-managed
  // ones, but stay editable, so skipped does not name them.
  describe("per-server settings (Gate 2 N20)", () => {
    const OWN = ["UserDataFolder", "WebDashboardPort", "WebDashboardUrl"];

    it("marks the per-server settings in the packs", () => {
      const own = (id: string) =>
        (t.app.ctx.packs.get(id)?.settings ?? [])
          .filter((setting) => setting.perServer === true)
          .map((setting) => setting.key);
      expect(own("valheim")).toEqual(["instanceid", "savedir", "logFile"]);
      expect(own("7dtd")).toEqual(OWN);
    });

    it("leaves them out of a preset From server, alone and in bulk", async () => {
      const api = apiOf(t.app, t.owner);
      const root = await sevenDaysFolder(t.base, "seven");
      const slug = await addServer(api, "seven", root);
      const values = await settingsOf(api, slug);
      expect(values).toHaveProperty("WebDashboardPort", 8080);
      const created = await api.post("/api/v1/presets", {
        name: "From seven",
        description: "",
        packId: "7dtd",
        values,
      });
      expect(created.statusCode, created.body).toBe(201);
      const saved = created.json<{
        values: Record<string, unknown>;
        skipped: string[];
      }>();
      for (const key of OWN) {
        expect(saved.values).not.toHaveProperty(key);
        expect(saved.skipped).not.toContain(key);
      }

      // A preset stored before the flag, holding one: applied alone and in
      // bulk, the server keeps its own value.
      const stored = storedPreset("7dtd", {
        WebDashboardPort: 9090,
        PlayerKillingMode: 1,
      });
      const single = await api.post(`/api/v1/presets/${stored}/apply`, {
        server: slug,
      });
      expect(single.statusCode, single.body).toBe(200);
      const body = single.json<Applied>();
      expect(body.diff.semantic.map((chip) => chip.settingKey)).toEqual([
        "PlayerKillingMode",
      ]);
      expect(body.skipped).toEqual([]);
      const bulk = await call(
        t.app,
        t.owner,
        "POST",
        `/api/v1/presets/${stored}/bulk-drafts`,
        { servers: [slug] },
      );
      expect(bulk.statusCode).toBe(200);
      const item = bulk.json<{
        items: { changeSet: Applied | null; skipped: string[] }[];
      }>().items[0];
      const keys = item?.changeSet?.diff.semantic.map((c) => c.settingKey);
      expect(keys).not.toContain("WebDashboardPort");
      expect(item?.skipped).toEqual([]);
    });

    it("refuses a preset of per-server settings only", async () => {
      const api = apiOf(t.app, t.owner);
      const created = await api.post("/api/v1/presets", {
        name: "Ports",
        description: "",
        packId: "7dtd",
        values: { WebDashboardPort: 8081 },
      });
      expect(created.statusCode).toBe(422);
      expect(created.json()).toEqual({
        error: "per_server",
        keys: ["WebDashboardPort"],
      });
    });
  });
});
