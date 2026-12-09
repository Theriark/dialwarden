// Gate 2 re-check H1: a whole-file chip (outside edit, import, lines) shows
// the file's name ("PalWorldSettings.ini", "server.cfg"), never its pack id
// ("settings", "servercfg"). New change sets store the name; ones stored
// before the fix carry the id and are named when History or a change set
// view reads them, so an existing entry shows the name after the deploy.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  apiOf,
  editOutside,
  history,
  PALWORLD_SETTINGS,
} from "../../test/servers.js";
import { teamFixture, type TeamFixture } from "../../test/team.js";
import { fileLabel, lineChip, namedChips } from "./plan.js";
import type { Chip } from "./types.js";

let t: TeamFixture;

beforeEach(async () => {
  t = await teamFixture();
});

afterEach(async () => {
  await t.current.close();
});

/** The names of the Palworld server's two files. */
const NAMES = ["PalWorldSettings.ini", "dialwarden-args.txt"];

interface FileChip {
  kind: string;
  fileId: string;
  settingKey: string | null;
  label: string;
}

/** The whole-file chips of a history entry list. */
const fileChips = (entries: { chips: FileChip[] }[]) =>
  entries.flatMap((entry) => entry.chips).filter((c) => c.settingKey === null);

describe("whole-file chips in History (H1)", () => {
  it("labels a chip with the name it is given", () => {
    const chip = lineChip("external", "servercfg", "a\n", "b\n", "server.cfg");
    expect(chip).toMatchObject({ fileId: "servercfg", label: "server.cfg" });
  });

  it("names stored chips by file, and leaves setting chips alone", () => {
    const rust = t.app.ctx.packs.get("rust");
    const stored: Chip[] = [
      lineChip("external", "servercfg", "", "x\n", "servercfg"),
      {
        kind: "changed",
        fileId: "servercfg",
        settingKey: "server.maxplayers",
        label: "Max players",
        from: 50,
        to: 60,
        restartRequired: true,
      },
    ];
    const named = namedChips(stored, rust, "linux");
    expect(named.map((chip) => chip.label)).toEqual([
      "server.cfg",
      "Max players",
    ]);
    expect(fileLabel(rust, "servercfg", "windows")).toBe("server.cfg");
  });

  it("stores and shows the file name for an outside edit and the import", async () => {
    const api = apiOf(t.app, t.owner);
    // An edit of a value the pack does not name: a whole-file chip.
    await editOutside(
      t.servers.rootA,
      PALWORLD_SETTINGS,
      "SyntheticFutureOption=7",
      "SyntheticFutureOption=8",
    );
    await api.get(`/api/v1/servers/${t.servers.a}/settings`);
    const entries = (await history(api, t.servers.a)).entries;
    const chips = fileChips(entries);
    expect(chips.length).toBeGreaterThan(0);
    for (const chip of chips) {
      expect(NAMES).toContain(chip.label);
      expect(chip.label).not.toBe(chip.fileId);
    }
    // The outside edit of the settings file names it.
    const outside = chips.find((chip) => chip.kind === "external");
    expect(outside?.label).toBe("PalWorldSettings.ini");
    expect(chips.map((chip) => chip.kind)).toContain("import");
    // Stored with the name, not only named when read.
    const rows = t.app.ctx.store.sqlite
      .prepare("SELECT diff FROM change_sets WHERE server_id = ?")
      .all(t.servers.a) as { diff: string }[];
    const stored = rows.flatMap(
      (row) => (JSON.parse(row.diff) as { semantic: Chip[] }).semantic,
    );
    for (const chip of stored.filter((c) => c.settingKey === null)) {
      expect(NAMES).toContain(chip.label);
    }
  });

  it("names a chip stored before the fix, in History and the change set view", async () => {
    const api = apiOf(t.app, t.owner);
    // The import entry, rewritten as it was stored before: label = file id.
    const row = t.app.ctx.store.sqlite
      .prepare(
        "SELECT id, diff FROM change_sets WHERE server_id = ? AND cause = 'import'",
      )
      .get(t.servers.a) as { id: string; diff: string };
    const diff = JSON.parse(row.diff) as { semantic: Chip[] };
    const old = {
      ...diff,
      semantic: diff.semantic.map((chip) =>
        chip.settingKey === null ? { ...chip, label: chip.fileId } : chip,
      ),
    };
    t.app.ctx.store.sqlite
      .prepare("UPDATE change_sets SET diff = ? WHERE id = ?")
      .run(JSON.stringify(old), row.id);

    const entries = (await history(api, t.servers.a)).entries;
    const entry = entries.find((item) => item.changeSetId === row.id);
    for (const chip of fileChips(entry === undefined ? [] : [entry])) {
      expect(chip.label).not.toBe(chip.fileId);
      expect(NAMES).toContain(chip.label);
    }
    const shown = await api.get(`/api/v1/change-sets/${row.id}`);
    const semantic = shown.json<{ diff: { semantic: Chip[] } }>().diff.semantic;
    const files = semantic.filter((chip) => chip.settingKey === null);
    expect(files.length).toBeGreaterThan(0);
    for (const chip of files) expect(chip.label).not.toBe(chip.fileId);
  });
});
