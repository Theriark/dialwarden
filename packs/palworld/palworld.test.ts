// Palworld pack (dev-work-plan P3-B, P4-A): the synthetic fixture validates
// clean, the launch flags go through the X1 shell check, every rule fires and
// clears, the presets apply, and detection warns about WorldOption.sav.
import {
  applyPreset,
  detectGames,
  validate,
  type DetectionProbe,
  type JsonValue,
  type ValidationIssue,
} from "@dialwarden/packs-schema";
import { describe, expect, it } from "vitest";
import { fixtureValues, loadPack, ruleOf } from "../kit.js";

const pack = loadPack("palworld");
const fixture = fixtureValues(pack);
const PRESET_IDS = pack.presets.map((preset) => preset.id);

type Changes = Record<string, JsonValue>;

/** The issues of the fixture values with some values changed. */
function issuesWith(changes: Changes): ValidationIssue[] {
  const values = new Map(fixture);
  for (const [key, value] of Object.entries(changes)) values.set(key, value);
  return validate(pack, values);
}

function fires(id: string, changes: Changes): boolean {
  const { message } = ruleOf(pack, id);
  return issuesWith(changes).some((issue) => issue.message === message);
}

/** Rule id, values that make it fire, extra values that clear it again. */
const RULES: readonly (readonly [string, Changes, Changes])[] = [
  [
    "rest-without-admin-password",
    { RESTAPIEnabled: true },
    { AdminPassword: "admin-secret" },
  ],
  [
    "rcon-without-admin-password",
    { RCONEnabled: true },
    { AdminPassword: "admin-secret" },
  ],
  [
    "rest-port-is-game-port",
    { RESTAPIEnabled: true, AdminPassword: "a-secret", RESTAPIPort: 8211 },
    { RESTAPIPort: 8212 },
  ],
  [
    "rcon-port-is-game-port",
    { RCONEnabled: true, RCONPort: 8211 },
    { RCONPort: 25575 },
  ],
  [
    "rest-port-is-rcon-port",
    { RESTAPIEnabled: true, RCONEnabled: true, RCONPort: 8212 },
    { RCONPort: 25575 },
  ],
  ["players-mismatch", { "Launch.Players": 16 }, { ServerPlayerMaxNum: 16 }],
  [
    "pvp-options-without-pvp",
    { bEnablePlayerToPlayerDamage: true },
    { bIsPvP: true },
  ],
  [
    "pvp-incomplete",
    { bIsPvP: true },
    { bEnablePlayerToPlayerDamage: true, bEnableDefenseOtherGuildPlayer: true },
  ],
  ["rcon-deprecated", { RCONEnabled: true }, { RCONEnabled: false }],
  [
    "recreate-without-hardcore",
    { bCharacterRecreateInHardcore: true },
    { bHardcore: true },
  ],
  [
    "base-travel-without-travel",
    { bEnableFastTravelOnlyBaseCamp: true, bEnableFastTravel: false },
    { bEnableFastTravel: true },
  ],
  [
    "voice-distance-order",
    { bEnableVoiceChat: true, VoiceChatMaxVolumeDistance: 20000 },
    { VoiceChatMaxVolumeDistance: 3000 },
  ],
  [
    "console-players-not-listed",
    { "Launch.PublicLobby": false },
    { CrossplayPlatforms: ["Steam", "Mac"] },
  ],
  [
    "quote-in-text",
    { ServerDescription: 'Say "hello"' },
    { ServerDescription: "Say hello" },
  ],
  [
    "quote-in-text-secret",
    { ServerPassword: 'join"me' },
    { ServerPassword: "join-me" },
  ],
  [
    "admin-is-join-password",
    { AdminPassword: "same-secret", ServerPassword: "same-secret" },
    { ServerPassword: "join-secret" },
  ],
  [
    "seed-without-randomizer",
    { RandomizerSeed: "seed-1" },
    { RandomizerType: "Region" },
  ],
  [
    "guild-reset-time-unused",
    { AutoResetGuildTimeNoOnlinePlayers: 48 },
    { bAutoResetGuildNoOnlinePlayers: true },
  ],
  ["public-port-differs", { PublicPort: 9000 }, { PublicPort: 8211 }],
];

describe("Palworld pack", () => {
  it("edits the settings file and the launch line, both when stopped", () => {
    const files = pack.files.map((f) => [f.id, f.adapter, f.applyPolicy]);
    expect(files).toEqual([
      ["settings", "ueini", "stopped-only"],
      ["launch", "launch", "stopped-only"],
    ]);
    expect(pack.settings.length).toBeGreaterThanOrEqual(80);
    expect(PRESET_IDS).toEqual(["casual", "default", "hardcore"]);
  });

  it("declares the REST probe on the settings that configure it", () => {
    expect(pack.probes).toEqual([
      expect.objectContaining({
        kind: "palworldRest",
        enabledSetting: "RESTAPIEnabled",
        portSetting: "RESTAPIPort",
        passwordSetting: "AdminPassword",
      }),
    ]);
  });

  it("finds no issue in its synthetic fixture", () => {
    expect(validate(pack, fixture)).toEqual([]);
  });

  // Re-walk F1: the args file holds the value in double quotes and the start
  // snippets eval those words, so ; & | stay literal and pass; a command
  // substitution or a backtick is still refused.
  it("refuses a command substitution in a launch flag value, not a semicolon (X1, F1)", () => {
    expect(issuesWith({ "Launch.ServerName": "Lighthouse; EU | PvE" })).toEqual(
      [],
    );
    for (const value of ["Lighthouse $(id)", "Lighthouse `id`"]) {
      expect(issuesWith({ "Launch.ServerName": value })).toEqual([
        {
          key: "Launch.ServerName",
          severity: "error",
          message: expect.stringContaining(
            "reads this value through the shell",
          ),
        },
      ]);
    }
    // The settings file is read by the game, not a shell: no X1 issue there.
    expect(issuesWith({ ServerName: "Lighthouse $(id)" })).toEqual([]);
  });

  it("refuses a platform the game does not know as an error", () => {
    expect(issuesWith({ CrossplayPlatforms: ["Steam", "Switch"] })).toEqual([
      {
        key: "CrossplayPlatforms",
        severity: "error",
        message: "Every item must be one of the listed choices.",
      },
    ]);
  });

  it("checks a quote in a password on the server only", () => {
    // The browser sees the passwords masked, so only the server can look
    // inside them; the public texts stay checked in the browser too.
    const secret = ruleOf(pack, "quote-in-text-secret");
    expect(secret.serverEvaluated).toBe(true);
    expect(ruleOf(pack, "quote-in-text").serverEvaluated).toBeUndefined();
    const values = new Map(fixture);
    values.set("AdminPassword", 'admin"secret');
    const issues = secret.settings.map((key) => {
      return { key, severity: "error", message: secret.message };
    });
    expect(validate(pack, values)).toEqual(issues);
    const browser = { includeServerEvaluated: false };
    expect(validate(pack, values, browser)).toEqual([]);
    values.set("ServerName", 'The "Lighthouse"');
    expect(validate(pack, values, browser).map((i) => i.key)).toEqual([
      "ServerName",
      "ServerDescription",
      "Region",
      "PublicIP",
      "RandomizerSeed",
    ]);
  });

  it("warns on the server only when the admin and join passwords match", () => {
    // Both passwords look the same in the browser (masked), so only the
    // server can compare them (c3-secret-rules-decision, THE-2361).
    const rule = ruleOf(pack, "admin-is-join-password");
    expect(rule).toMatchObject({ severity: "warning", serverEvaluated: true });
    const values = new Map(fixture);
    values.set("AdminPassword", "same-secret");
    values.set("ServerPassword", "same-secret");
    const issues = rule.settings.map((key) => {
      return { key, severity: "warning", message: rule.message };
    });
    expect(validate(pack, values)).toEqual(issues);
    const browser = { includeServerEvaluated: false };
    expect(validate(pack, values, browser)).toEqual([]);
    // Two empty passwords are not a shared admin password.
    values.set("AdminPassword", "");
    values.set("ServerPassword", "");
    expect(fires("admin-is-join-password", {})).toBe(false);
    expect(
      validate(pack, values).filter((issue) => issue.message === rule.message),
    ).toEqual([]);
  });

  it("has a fire and clear case for every rule", () => {
    const ids = RULES.map(([id]) => id).sort();
    expect(ids).toEqual(pack.rules.map((rule) => rule.id).sort());
  });

  it.each(RULES)("rule %s fires and clears", (id, fire, clear) => {
    expect(fires(id, fire)).toBe(true);
    expect(fires(id, { ...fire, ...clear })).toBe(false);
  });

  it.each(PRESET_IDS)("applies preset %s without an issue", (id) => {
    const { values, changes } = applyPreset(pack, fixture, id);
    expect(validate(pack, values)).toEqual([]);
    if (id !== "default") expect(changes.length).toBeGreaterThan(0);
  });

  it("applies every preset after every other preset without an error or warning", () => {
    // Default returns everything Casual and Hardcore change, so switching
    // between presets leaves no warning behind; an info may remain.
    for (const before of PRESET_IDS) {
      const first = applyPreset(pack, fixture, before).values;
      for (const after of PRESET_IDS) {
        const { values } = applyPreset(pack, first, after);
        const issues = validate(pack, values).filter(
          (issue) => issue.severity !== "info",
        );
        expect(issues, `${before} then ${after}`).toEqual([]);
      }
    }
  });
});

describe("WorldOption.sav detection", () => {
  const SAVES = "Pal/Saved/SaveGames/0";
  const WORLD = "0A1B2C3D4E5F60718293A4B5C6D7E8F9";

  function server(files: readonly string[]): DetectionProbe {
    const present = new Set(files);
    return {
      exists: async (path) => present.has(path),
      read: async () => null,
      list: async (path) => (path === SAVES ? [WORLD] : null),
    };
  }

  it("warns when a world folder holds WorldOption.sav", async () => {
    const sav = `${SAVES}/${WORLD}/WorldOption.sav`;
    const [found] = await detectGames([pack], server(["PalServer.sh", sav]));
    expect(found).toMatchObject({ packId: "palworld", os: "linux" });
    const message = pack.detection.warnings?.at(0)?.message;
    expect(message).toContain("WorldOption.sav");
    expect(found?.warnings).toEqual([message]);
  });

  it("does not warn without the file", async () => {
    const [found] = await detectGames([pack], server(["PalServer.exe"]));
    expect(found).toMatchObject({ packId: "palworld", os: "windows" });
    expect(found?.warnings).toEqual([]);
  });
});
