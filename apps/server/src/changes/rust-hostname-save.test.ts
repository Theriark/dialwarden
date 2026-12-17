// Gate 2 re-walk F1: on Rust Monthly Vanilla no setting could be saved,
// because the panel-managed server name "Rust Monthly Vanilla | EU" failed
// the shell character rule. The | is literal in the quoted args file, so the
// name is valid now; and a stored value that is still invalid (one the user
// did not change, such as a panel-managed name with a backtick) never blocks
// the save of another setting: only the change's own settings can.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addServer,
  apiOf,
  change,
  fileText,
  rustFolder,
  type Api,
} from "../../test/servers.js";
import { teamFixture, type TeamFixture } from "../../test/team.js";

let t: TeamFixture;
let api: Api;

beforeEach(async () => {
  t = await teamFixture();
  api = apiOf(t.app, t.owner);
});

afterEach(async () => {
  await t.current.close();
});

const CFG = "server/rustserver/cfg/server.cfg";

/** A Rust server whose args file names it as given. */
async function rustNamed(name: string, folder: string): Promise<string> {
  const line = `-batchmode +server.hostname "${name}" +server.port 28015 +server.identity rustserver\n`;
  const root = await rustFolder(t.base, folder, line);
  const slug = await addServer(api, folder, root);
  return slug;
}

interface Lint {
  settingKey: string | null;
  code: string;
  severity: string;
}

async function settingsLint(slug: string): Promise<Lint[]> {
  const res = await api.get(`/api/v1/servers/${slug}/settings`);
  expect(res.statusCode).toBe(200);
  return res.json<{ lint: Lint[] }>().lint;
}

describe("Rust save with a | in the server name (re-walk F1)", () => {
  it("shows no issue on the name and saves another setting", async () => {
    const slug = await rustNamed("Rust Monthly Vanilla | EU", "monthly");
    const lint = await settingsLint(slug);
    expect(lint.filter((e) => e.settingKey === "server.hostname")).toEqual([]);
    const applied = await change(api, slug, { "server.saveinterval": 700 });
    expect(applied.status).toBe("applied");
    const root = `${t.base}/monthly`;
    expect(await fileText(root, CFG)).toContain('server.saveinterval "700"');
    expect(await fileText(root, "dialwarden-args.txt")).toContain(
      '+server.hostname "Rust Monthly Vanilla | EU"',
    );
  });

  it("never blocks a save on an invalid value the change leaves alone", async () => {
    // A backtick stays refused; the panel wrote it, the user cannot change it.
    const slug = await rustNamed("Old `name`", "legacy");
    const lint = await settingsLint(slug);
    const named = lint.filter((e) => e.settingKey === "server.hostname");
    expect(named.map((e) => e.severity)).toContain("error");
    const applied = await change(api, slug, { "server.saveinterval": 700 });
    expect(applied.status).toBe("applied");
    expect(applied.error).toBeNull();
    expect(await fileText(`${t.base}/legacy`, CFG)).toContain(
      'server.saveinterval "700"',
    );
  });
});
