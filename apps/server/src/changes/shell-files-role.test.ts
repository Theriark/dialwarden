// The raw rule of rnd-decision-p8a Q2 (p8-threat-specs H-01 to H-04, the
// part of P3 X1 left open): raw patches to any file are owner and admin
// only, at create and again at apply (403 raw_requires_admin); a restore
// into a shell-read file is owner and admin only (403
// shell_file_requires_admin); editors keep typed edits, which pass the X1
// value check. The Palworld launch file (adapter launch) is the shell-read
// file here; the settings file (ueini) is a plain one.
/* eslint-disable security/detect-non-literal-fs-filename -- temporary test folders */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConnectorError } from "../connectors/types.js";
import { changeSets } from "../db/schema.js";
import { setupOwner, tempDir, type TestApp } from "../../test/helpers.js";
import {
  addServer,
  apiOf,
  apply,
  draft,
  fileText,
  PALWORLD_SETTINGS,
} from "../../test/servers.js";
import {
  call,
  INT_SETTING,
  inviteAndAccept,
  paidApp,
  teamFixture,
  type TeamFixture,
} from "../../test/team.js";

const LAUNCH = "dialwarden-args.txt";
/** A launch setting that is not panel-managed (#45 review). */
const PLAYERS = "Launch.WorkerThreads";
const PWN = '\nextra="$(touch /tmp/dw-pwn)"\nother=`touch /tmp/dw-pwn`\n';

// SYNTHETIC: a pack written here by Theriark with one LinuxGSM-style cfg
// (adapter shellvar); no game or LinuxGSM file is copied.
const SHELL_CFG = "lgsm/config-lgsm/shellgameserver/common.cfg";
const SHELL_MARKER = "shellgameserver";
const SHELL_PACK = {
  id: "shellgame",
  version: "1.0.0",
  displayName: "Synthetic shellvar game",
  steamAppId: 4000401,
  builds: { from: 0, to: null },
  os: ["linux"],
  detection: { markers: [{ path: SHELL_MARKER }] },
  files: [
    {
      id: "lgsm",
      paths: { linux: [SHELL_CFG] },
      adapter: "shellvar",
      encoding: "utf-8",
      applyPolicy: "anytime",
    },
  ],
  settings: [
    {
      key: "ServerName",
      file: "lgsm",
      locator: { kind: "shellvar", name: "servername" },
      type: "string",
      group: "Server",
      description:
        "The synthetic server name variable of the shellvar test pack.",
    },
  ],
  rules: [],
  presets: [],
  probes: [],
  hooksSupported: [],
  sources: ["https://example.com/dialwarden/shellgame"],
};

let current: TestApp | undefined;

afterEach(async () => {
  await current?.close();
  current = undefined;
});

async function fixture(): Promise<TeamFixture> {
  const made = await teamFixture();
  current = made.current;
  return made;
}

function changeSetCount(t: TeamFixture): number {
  return t.app.ctx.store.db.select().from(changeSets).all().length;
}

const changesUrl = (t: TeamFixture) =>
  `/api/v1/servers/${t.servers.a}/change-sets`;

/** The before snapshot of one file, after the owner applied typed edits. */
async function beforeSnapshot(
  t: TeamFixture,
  fileId: string,
  edits: Record<string, unknown>,
): Promise<string> {
  const api = apiOf(t.app, t.owner);
  const made = await draft(api, t.servers.a, edits);
  await apply(api, made.id);
  const records = t.app.ctx.snapshots.ofChangeSets([made.id]);
  const found = records.find(
    (item) => item.kind === "before" && item.fileId === fileId,
  );
  if (found === undefined) throw new Error(`no before snapshot of ${fileId}`);
  return found.id;
}

describe("raw patches and shell-read files (H-01 to H-04)", () => {
  it("H-01, H-02 refuses a raw patch from an editor, to any file", async () => {
    const t = await fixture();
    const files = [
      { fileId: "launch", path: LAUNCH },
      { fileId: "settings", path: PALWORLD_SETTINGS },
    ];
    for (const { fileId, path } of files) {
      const before = await fileText(t.servers.rootA, path);
      const count = changeSetCount(t);
      const text = `${before}${PWN}`;
      const response = await call(t.app, t.editor, "POST", changesUrl(t), {
        patches: [{ fileId, text }],
      });
      expect(response.statusCode, fileId).toBe(403);
      expect(response.json(), fileId).toEqual({ error: "raw_requires_admin" });
      expect(changeSetCount(t)).toBe(count);
      expect(await fileText(t.servers.rootA, path)).toBe(before);
    }
  });

  it("lets the owner and admins draft raw patches", async () => {
    const t = await fixture();
    const before = await fileText(t.servers.rootA, LAUNCH);
    const text = before.replace(
      "-NumberOfWorkerThreadsServer=4",
      "-NumberOfWorkerThreadsServer=6",
    );
    for (const user of [t.admin, t.owner]) {
      const response = await call(t.app, user, "POST", changesUrl(t), {
        patches: [{ fileId: "launch", text }],
      });
      expect(response.statusCode).toBe(201);
    }
  });

  it("refuses an editor's apply of a raw patch an admin drafted", async () => {
    const t = await fixture();
    const before = await fileText(t.servers.rootA, PALWORLD_SETTINGS);
    const text = `${before}\n`;
    const made = await call(t.app, t.admin, "POST", changesUrl(t), {
      patches: [{ fileId: "settings", text }],
    });
    expect(made.statusCode).toBe(201);
    const id = made.json<{ id: string }>().id;
    const url = `/api/v1/change-sets/${id}/apply`;
    const byEditor = await call(t.app, t.editor, "POST", url, {});
    expect(byEditor.statusCode).toBe(403);
    expect(byEditor.json()).toEqual({ error: "raw_requires_admin" });
    expect(await fileText(t.servers.rootA, PALWORLD_SETTINGS)).toBe(before);
    const byAdmin = await call(t.app, t.admin, "POST", url, {});
    expect(byAdmin.statusCode).toBe(200);
  });

  it("H-03 refuses an editor's restore into a shell-read file", async () => {
    const t = await fixture();
    const snapshot = await beforeSnapshot(t, "launch", { [PLAYERS]: 6 });
    const url = `/api/v1/snapshots/${snapshot}/restore`;
    const after = await fileText(t.servers.rootA, LAUNCH);
    const byEditor = await call(t.app, t.editor, "POST", url);
    expect(byEditor.statusCode).toBe(403);
    expect(byEditor.json()).toEqual({ error: "shell_file_requires_admin" });
    expect(await fileText(t.servers.rootA, LAUNCH)).toBe(after);
    const byAdmin = await call(t.app, t.admin, "POST", url);
    expect(byAdmin.statusCode).toBe(200);
  });

  it("lets an editor restore a plain settings file", async () => {
    const t = await fixture();
    const edits = { [INT_SETTING]: 20 };
    const snapshot = await beforeSnapshot(t, "settings", edits);
    const url = `/api/v1/snapshots/${snapshot}/restore`;
    const byEditor = await call(t.app, t.editor, "POST", url);
    expect(byEditor.statusCode).toBe(200);
  });

  it("H-04 keeps typed edits of shell-read files open to editors", async () => {
    const t = await fixture();
    const response = await call(t.app, t.editor, "POST", changesUrl(t), {
      edits: [{ settingKey: PLAYERS, value: 6 }],
    });
    expect(response.statusCode).toBe(201);
  });

  it("H-05 shows the raw text of a file to admins only (D14)", async () => {
    const t = await fixture();
    const url = `/api/v1/servers/${t.servers.a}/files/settings`;
    for (const user of [t.editor, t.viewer]) {
      const response = await call(t.app, user, "GET", url);
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ error: "forbidden" });
    }
    const asAdmin = await call(t.app, t.admin, "GET", url);
    expect(asAdmin.statusCode).toBe(200);
  });

  it("H-06 hides the hook command and the server settings below admin", async () => {
    const t = await fixture();
    const hooksUrl = `/api/v1/servers/${t.servers.a}/hooks`;
    const serverUrl = `/api/v1/servers/${t.servers.a}`;
    // The owner sets a docker proxy hook (the local demo server has no SSH
    // access, so the command kind is refused for it); an editor may neither
    // change the hook nor the server's own settings (D20).
    const proxy = {
      kind: "dockerProxy",
      url: "http://127.0.0.1:2375",
      containerLabel: "com.example.game=dialwarden",
    };
    const set = await call(t.app, t.owner, "PUT", hooksUrl, { hook: proxy });
    expect(set.statusCode).toBe(200);
    const byEditor = await call(t.app, t.editor, "PUT", hooksUrl, {
      hook: { ...proxy, containerLabel: "com.example.game=pwn" },
    });
    expect(byEditor.statusCode).toBe(403);
    expect(byEditor.json()).toEqual({ error: "forbidden" });
    const patch = await call(t.app, t.editor, "PATCH", serverUrl, {
      name: "renamed",
    });
    expect(patch.statusCode).toBe(403);
    // Editors and viewers see the hook kind, never the proxy URL; an admin
    // sees it in full.
    for (const user of [t.editor, t.viewer]) {
      const view = await call(t.app, user, "GET", hooksUrl);
      expect(view.statusCode).toBe(200);
      const body = view.json<{ hook: { kind: string; url: string } }>();
      expect(body.hook.kind).toBe("dockerProxy");
      expect(body.hook.url).not.toBe(proxy.url);
    }
    const full = await call(t.app, t.admin, "GET", hooksUrl);
    expect(full.statusCode).toBe(200);
    expect(full.json<{ hook: { url: string } }>().hook.url).toBe(proxy.url);
  });

  // P10-A G3.4: a typed edit of a shell-read value holding a command is
  // drafted with its lint error and never written.
  it("G3.4 never writes a command an editor types into a launch value", async () => {
    const t = await fixture();
    const before = await fileText(t.servers.rootA, LAUNCH);
    for (const value of ["Name $(touch /tmp/dw-pwn)", "Name\nrm -rf /"]) {
      const made = await call(t.app, t.editor, "POST", changesUrl(t), {
        edits: [{ settingKey: "Launch.ServerName", value }],
      });
      if (made.statusCode === 422) {
        // Refused before any draft: nothing to apply. Launch.ServerName is
        // panel-managed, so a typed edit is refused for that first (#45).
        expect(made.json<{ error: string }>().error).toMatch(
          /^(invalid_value|panel_managed)$/,
        );
        continue;
      }
      expect(made.statusCode, JSON.stringify(value)).toBe(201);
      const draftBody = made.json<{
        id: string;
        lint: { severity: string }[];
      }>();
      expect(draftBody.lint.some((entry) => entry.severity === "error")).toBe(
        true,
      );
      const url = `/api/v1/change-sets/${draftBody.id}/apply`;
      const applied = await call(t.app, t.editor, "POST", url, {
        runHooks: "none",
      });
      expect(applied.statusCode).toBe(200);
      expect(applied.json()).toMatchObject({
        status: "failed",
        error: { code: "validation" },
      });
    }
    expect(await fileText(t.servers.rootA, LAUNCH)).toBe(before);
  });

  // P10-A G3.7: an admin's restore into the launch file that did not end
  // applied stays the admin's: an editor cannot apply it again.
  it("G3.7 refuses an editor's apply of an admin's failed launch restore", async () => {
    const t = await fixture();
    const snapshot = await beforeSnapshot(t, "launch", { [PLAYERS]: 6 });
    t.app.ctx.changes.beforeWrite = async () => {
      throw new ConnectorError("Connection", "simulated drop");
    };
    const restore = await call(
      t.app,
      t.admin,
      "POST",
      `/api/v1/snapshots/${snapshot}/restore`,
    );
    t.app.ctx.changes.beforeWrite = null;
    const rollback = restore.json<{ id: string; status: string }>();
    expect(rollback.status).toBe("failed");
    const before = await fileText(t.servers.rootA, LAUNCH);
    const url = `/api/v1/change-sets/${rollback.id}/apply`;
    const byEditor = await call(t.app, t.editor, "POST", url, {
      runHooks: "none",
    });
    expect(byEditor.statusCode).toBe(403);
    expect(byEditor.json()).toEqual({ error: "shell_file_requires_admin" });
    expect(await fileText(t.servers.rootA, LAUNCH)).toBe(before);
  });

  // P10-A G4.2: the SSH command of a hook is hidden below admin, like the
  // proxy URL of H-06.
  it("G4.2 hides an SSH hook command from editors and viewers", async () => {
    const t = await fixture();
    t.app.ctx.servers.insert({
      id: "sftp-a",
      name: "SFTP A",
      packId: "palworld",
      os: "linux",
      spec: {
        kind: "sftp",
        host: "127.0.0.1",
        port: 1,
        username: "game",
        root: "/srv/game",
        panel: false,
      },
      demo: false,
    });
    const command = "systemctl restart palworld --secret-flag";
    const hooksUrl = "/api/v1/servers/sftp-a/hooks";
    const set = await call(t.app, t.owner, "PUT", hooksUrl, {
      hook: { kind: "sshCommand", command },
    });
    expect(set.statusCode).toBe(200);
    for (const [user, level] of [
      [t.editor, "write"],
      [t.viewer, "read"],
    ] as const) {
      const grants = `/api/v1/users/${user.userId}/grants`;
      const granted = await call(t.app, t.owner, "PUT", grants, {
        servers: [{ server: "sftp-a", level }],
      });
      expect(granted.statusCode).toBe(200);
      const view = await call(t.app, user, "GET", hooksUrl);
      expect(view.statusCode).toBe(200);
      expect(view.json()).toMatchObject({ hook: { kind: "sshCommand" } });
      expect(view.body).not.toContain(command);
    }
    const full = await call(t.app, t.admin, "GET", hooksUrl);
    expect(full.json()).toMatchObject({ hook: { command } });
  });

  // P10-A L7: a sourced LinuxGSM cfg (adapter shellvar) is read by bash, so
  // an admin's raw patch that puts a command in it is linted like a typed
  // edit and never written: an earlier duplicate, a lone CR, and a form
  // feed, vertical tab or BOM before a # included.
  it("L7 never writes an admin raw patch with a command into a shellvar file", async () => {
    const base = await tempDir("dialwarden-shellvar-");
    try {
      const packDir = join(base, "packs", SHELL_PACK.id);
      await mkdir(packDir, { recursive: true });
      await writeFile(join(packDir, "pack.json"), JSON.stringify(SHELL_PACK));
      const root = join(base, "server");
      for (const path of [SHELL_CFG, SHELL_MARKER]) {
        await mkdir(dirname(join(root, path)), { recursive: true });
      }
      await writeFile(join(root, SHELL_MARKER), "");
      const before = 'servername="Synthetic"\nport="2456"\n';
      await writeFile(join(root, SHELL_CFG), before);

      current = await paidApp({ config: { packsDir: join(base, "packs") } });
      const owner = await setupOwner(current.app);
      const slug = await addServer(apiOf(current.app, owner), "Shell", root);
      const admin = await inviteAndAccept(current.app, owner, "admin");
      const url = `/api/v1/servers/${slug}/change-sets`;
      const patches = [
        `servername="$(touch /tmp/dw-pwn)"\nport="2456"\n`,
        `servername="$(touch /tmp/dw-pwn)"\nservername=x\nport="2456"\n`,
        `servername=a\r touch /tmp/dw-pwn\nport="2456"\n`,
        `servername=a\n\f#;touch /tmp/dw-pwn\nport="2456"\n`,
        `servername=a\n\v#;touch /tmp/dw-pwn\nport="2456"\n`,
        `\u{FEFF}#;touch /tmp/dw-pwn\nservername=a\nport="2456"\n`,
      ];
      for (const text of patches) {
        const made = await call(current.app, admin, "POST", url, {
          patches: [{ fileId: "lgsm", text }],
        });
        expect(made.statusCode, JSON.stringify(text)).toBe(201);
        const id = made.json<{ id: string }>().id;
        const applied = await call(
          current.app,
          admin,
          "POST",
          `/api/v1/change-sets/${id}/apply`,
          { runHooks: "none" },
        );
        expect(applied.statusCode).toBe(200);
        expect(applied.json(), JSON.stringify(text)).toMatchObject({
          status: "failed",
          error: { code: "validation" },
        });
        expect(await fileText(root, SHELL_CFG)).toBe(before);
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
