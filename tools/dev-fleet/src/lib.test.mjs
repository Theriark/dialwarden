// tools/dev-fleet (dev-fleet-registration design, section 7). The script runs
// against a real Paid app in process, reached through an injected fetch while
// its base URL stays https://dev-dialwarden.theriark.dev, and the game hosts
// are SSH servers in the test process: each serves a read-only game folder
// over SFTP and accepts only the app's instance key.
// Rules every test checks after it ran (afterEach), in every mode:
// - no request reached GET /api/v1/servers/:slug/status, a hook run, a
//   notification, a change set or a drift route (the script must never cause
//   outside activity);
// - no game host received an exec request (no hook ran);
// - stdout and stderr never held the owner password, the one-time code, the
//   session cookie or the CSRF value.
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { devLicence } from "@dialwarden/entitlement/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  base32Decode,
  hotp,
  totpStep,
} from "../../../apps/server/src/auth/totp.ts";
import { knownHosts } from "../../../apps/server/src/db/schema.ts";
import { fetchFor } from "../../../apps/server/test/fetch-inject.ts";
import {
  randomPassword,
  setupHeaders,
  tempDir,
  testApp,
} from "../../../apps/server/test/helpers.ts";
import { PACKS_DIR } from "../../../apps/server/test/servers.ts";
import { sftpFolder } from "../../../apps/server/test/sftp-folder.ts";
import {
  hostKeyPair,
  startSshServer,
} from "../../../apps/server/test/ssh-server.ts";
import { paidApp } from "../../../apps/server/test/team.ts";
import {
  checkBaseUrl,
  checkRoute,
  DEV_BASE_URL,
  EXIT,
  FleetError,
  main,
  parseFleet,
  parseFleetArgs,
  USER_AGENT,
} from "./lib.mjs";

/* eslint-disable security/detect-non-literal-fs-filename -- test folders under the system temporary folder */

// SFTP is request and answer: Nagle's algorithm on the app's client socket
// holds each small request for a delayed ACK (about 40 ms a round on
// loopback), so the client turns it off here as in
// sftp.check-then-use.test.ts; the test server does the same.
// The path is the app's own copy: tools/dev-fleet does not depend on it.
vi.mock(
  "../../../apps/server/node_modules/ssh2-sftp-client/src/index.js",
  async (importOriginal) => {
    const { default: Base } = await importOriginal();
    return {
      default: class extends Base {
        async connect(config) {
          const session = await super.connect(config);
          this.client?.setNoDelay?.(true);
          return session;
        }
      },
    };
  },
);

// A run against 8 hosts makes about 60 SSH connections.
vi.setConfig({ testTimeout: 180_000 });

const COMMITTED_FLEET = fileURLToPath(
  new URL("../fleet.json", import.meta.url),
);
const COMMAND = "/usr/local/bin/gamectl restart";
const LICENCE_STOP =
  "Development must run on the customer licence: install it in Settings → Licence first";

/** The fleet the tests register: realistic names, one per pack, and a second Valheim. */
const FLEET = [
  ["Lisbon Valheim", "lisbon-valheim", "valheim"],
  ["Porto Valheim Hardcore", "porto-valheim", "valheim"],
  ["Weekend Palworld", "weekend-palworld", "palworld"],
  ["ARK The Island", "ark-the-island", "ark-sa"],
  ["Rust Monthly Vanilla", "rust-vanilla", "rust"],
  ["Knox Country Zomboid", "knox-zomboid", "pzomboid"],
  ["Navezgane Horde Nights", "navezgane-7dtd", "7dtd"],
  ["Embervale Enshrouded", "embervale-enshrouded", "enshrouded"],
].map(([name, slug, packId]) => ({ name, slug, packId }));

/**
 * Routes no run may ever reach (design 3.6). GET .../status above all: it
 * can apply pending changes and run the start hook of a stopped server.
 */
const FORBIDDEN = [
  /^\/api\/v1\/servers\/[^/]+\/status$/,
  /\/hooks\/run$/,
  /^\/api\/v1\/notifications\//,
  /change-sets/,
  /\/drift/,
  /^\/api\/v1\/system\//,
  /\/presets/,
  /\/schedules/,
];

let current = null;
let hosts = [];
/** Every request of the test, from every run. */
let requests = [];
/** The secrets of the test: the owner password, codes, cookies, CSRF values. */
let secrets = new Set();
/** Everything every run printed. */
let printed = [];

beforeEach(() => {
  requests = [];
  secrets = new Set();
  printed = [];
});

afterEach(async () => {
  try {
    const forbidden = requests.filter((request) =>
      FORBIDDEN.some((route) => route.test(request.pathname)),
    );
    expect(
      forbidden.map((request) => `${request.method} ${request.pathname}`),
      "requests to forbidden routes (GET .../status, hook runs, ...)",
    ).toEqual([]);
    for (const host of hosts) {
      expect(host.execs(), `exec requests on ${host.slug}`).toEqual([]);
    }
    const text = printed.join("");
    for (const secret of secrets) {
      expect(text.includes(secret), "a secret was printed").toBe(false);
    }
  } finally {
    for (const host of hosts) await host.close();
    hosts = [];
    await current?.close();
    current = null;
  }
});

// Harness ----------------------------------------------------------------------

/** The first-run owner of the app (the cookie is __Host- behind https). */
async function setupOwner(app) {
  const owner = { email: "owner@theriark.com", password: randomPassword() };
  secrets.add(owner.password);
  const made = await app.inject({
    method: "POST",
    url: "/api/v1/setup",
    headers: setupHeaders(app),
    payload: { ...owner, name: "Ruben" },
  });
  if (made.statusCode !== 201) throw new Error(`setup: ${made.body}`);
  return owner;
}

/** A signed-in API of the test itself (not the script under test). */
async function apiAs(app, email, password) {
  const login = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { email, password },
  });
  if (login.statusCode !== 200) throw new Error(`login: ${login.body}`);
  const cookie = login.cookies.find((c) => c.name.endsWith("dw_session"));
  const headers = {
    cookie: `${cookie.name}=${cookie.value}`,
    "x-csrf-token": login.json().csrfToken,
  };
  secrets.add(cookie.value);
  secrets.add(headers["x-csrf-token"]);
  const send = async (method, url, payload) => {
    const res = await app.inject({
      method,
      url,
      headers,
      ...(payload === undefined ? {} : { payload }),
    });
    return {
      status: res.statusCode,
      body: res.body === "" ? null : res.json(),
    };
  };
  return {
    get: (url) => send("GET", url),
    post: (url, payload = {}) => send("POST", url, payload),
    put: (url, payload) => send("PUT", url, payload),
  };
}

/** A game folder of a pack: its fixtures and Linux marker files, at root. */
async function gameFolder(packId, root) {
  const pack = JSON.parse(
    await readFile(join(PACKS_DIR, packId, "pack.json"), "utf8"),
  );
  await mkdir(root, { recursive: true });
  for (const file of pack.files) {
    const path = file.paths.linux?.[0];
    if (path === undefined) continue;
    await mkdir(dirname(join(root, path)), { recursive: true });
    const fixture = join(PACKS_DIR, packId, "fixtures", basename(path));
    await copyFile(fixture, join(root, path));
  }
  for (const marker of pack.detection.markers) {
    if (marker.os !== undefined && !marker.os.includes("linux")) continue;
    await mkdir(dirname(join(root, marker.path)), { recursive: true });
    await writeFile(join(root, marker.path), "");
  }
  // A game host of the fleet has its admin protocol on, with a password
  // (parent design 3.2): the fixtures leave it off, so it is set here, with
  // a password made now.
  const password = randomPassword();
  secrets.add(password);
  const edits = {
    palworld: [
      "Pal/Saved/Config/LinuxServer/PalWorldSettings.ini",
      [
        ['AdminPassword=""', `AdminPassword="${password}"`],
        ["RESTAPIEnabled=False", "RESTAPIEnabled=True"],
      ],
    ],
    "ark-sa": [
      "ShooterGame/Saved/Config/WindowsServer/GameUserSettings.ini",
      [
        [/^ServerAdminPassword=(?=\r?$)/m, `ServerAdminPassword=${password}`],
        ["RCONEnabled=False", "RCONEnabled=True"],
      ],
    ],
    pzomboid: [
      "Zomboid/Server/servertest.ini",
      [[/^RCONPassword=(?=\r?$)/m, `RCONPassword=${password}`]],
    ],
    "7dtd": [
      "serverconfig.xml",
      [
        [
          'name="TelnetPassword"\t\tvalue=""',
          `name="TelnetPassword"\t\tvalue="${password}"`,
        ],
      ],
    ],
  };
  // eslint-disable-next-line security/detect-object-injection -- a pack id of FLEET
  const edit = edits[packId];
  if (edit === undefined) return;
  const [path, pairs] = edit;
  let text = await readFile(join(root, path), "utf8");
  for (const [from, to] of pairs) {
    const found =
      typeof from === "string" ? text.includes(from) : from.test(text);
    if (!found) throw new Error(`${packId}: no ${String(from)} in ${path}`);
    text = text.replace(from, to);
  }
  await writeFile(join(root, path), text);
}

/** A game host: an SSH server that trusts the instance key and serves base. */
async function gameHost(app, entry, base) {
  const authorizedKey = app.ctx.connectors.key.publicKey().publicKey;
  let key = hostKeyPair();
  let port = 0;
  let server = null;
  let execs = [];
  const start = async () => {
    server = await startSshServer({
      hostKey: key,
      ...(port === 0 ? {} : { port }),
      authorizedKey,
      sftp: sftpFolder(base),
      exec: () => 0,
    });
    port = server.port;
  };
  await start();
  return {
    ...entry,
    get port() {
      return port;
    },
    get fingerprint() {
      return key.fingerprint;
    },
    execs: () => [...execs, ...(server?.execs() ?? [])],
    /** Stops the host (unreachable until start). */
    async stop() {
      if (server === null) return;
      execs = [...execs, ...server.execs()];
      await server.close();
      server = null;
    },
    start,
    /** The host is rebuilt with a new host key, on the same port. */
    async rekey() {
      await this.stop();
      key = hostKeyPair();
      await start();
    },
    close() {
      return this.stop();
    },
  };
}

/** A Paid app with the Development base URL, its owner, and game hosts. */
async function fleetApp(entries = FLEET, appOptions = {}) {
  current = await (appOptions.free ? testApp : paidApp)({
    extraEnv: { BASE_URL: DEV_BASE_URL, ...appOptions.extraEnv },
  });
  const { app } = current;
  const owner = await setupOwner(app);
  const dir = await tempDir("dialwarden-fleet-");
  hosts = [];
  for (const entry of entries) {
    const base = join(dir, entry.slug);
    await gameFolder(entry.packId, join(base, "home", "steam", entry.packId));
    hosts.push(await gameHost(app, entry, base));
  }
  return { app, owner, dir };
}

/** fleet.json for the hosts (127.0.0.1 and their ports); change edits it. */
async function writeFleet(dir, change = (raw) => raw) {
  const raw = {
    schema: 1,
    baseUrl: DEV_BASE_URL,
    defaults: {
      connector: { kind: "sftp", port: 22, username: "steam" },
      hook: { kind: "sshCommand", command: COMMAND },
    },
    servers: hosts.map((host) => ({
      name: host.name,
      slug: host.slug,
      packId: host.packId,
      os: "linux",
      connector: {
        host: "127.0.0.1",
        port: host.port,
        root: `/home/steam/${host.packId}`,
      },
    })),
  };
  const path = join(dir, "fleet.json");
  await writeFile(path, JSON.stringify(change(raw)));
  return path;
}

/** The host-key file: each host's fingerprint (change edits it). */
async function writeHostKeys(dir, change = (raw) => raw) {
  const raw = {
    schema: 1,
    hosts: Object.fromEntries(
      hosts.map((host) => [`127.0.0.1:${String(host.port)}`, host.fingerprint]),
    ),
  };
  const path = join(dir, "host-keys.json");
  await writeFile(path, JSON.stringify(change(raw)));
  return path;
}

/**
 * fetch for the script: answered by the app, every request logged, and
 * every session secret the app hands out remembered for the output scan.
 */
function guardedFetch(app, log, wrap) {
  const inject = fetchFor(app, log);
  return async (url, init = {}) => {
    requests.push({
      method: init.method ?? "GET",
      pathname: new URL(url).pathname,
      init,
    });
    if (wrap !== undefined) await wrap(url, init);
    const response = await inject(url, init);
    for (const line of response.headers.getSetCookie()) {
      const value = line.split(";")[0].split("=").slice(1).join("=");
      if (value.length > 0) secrets.add(value);
    }
    const body = await response
      .clone()
      .json()
      .catch(() => null);
    if (typeof body?.csrfToken === "string") secrets.add(body.csrfToken);
    if (typeof body?.challenge === "string") secrets.add(body.challenge);
    return response;
  };
}

/**
 * guardedFetch whose answers edit may change: edit(pathname, method, body)
 * returns a new body, or undefined to keep the app's answer.
 */
function editedFetch(app, edit) {
  const inner = guardedFetch(app, []);
  return async (url, init = {}) => {
    const response = await inner(url, init);
    const body = await response
      .clone()
      .json()
      .catch(() => null);
    const next = edit(new URL(url).pathname, init.method ?? "GET", body);
    if (next === undefined) return response;
    return Response.json(next, { status: response.status });
  };
}

/** Obvious placeholders for the session of fakeApi: none is a real secret. */
const FAKE_SESSION = {
  password: "placeholder-owner-password",
  totp: "135790",
  csrf: "placeholder-csrf-value",
  cookie: "placeholder-cookie-value",
};

/**
 * A fake Development API with no app: the owner signs in with a one-time
 * code and gets FAKE_SESSION's cookie and CSRF value; answers maps
 * "METHOD path" to [status, body] for every other request.
 */
function fakeApi(answers) {
  return async (url, init = {}) => {
    const method = init.method ?? "GET";
    const { pathname } = new URL(url);
    requests.push({ method, pathname, init });
    if (pathname === "/api/v1/auth/login") {
      return Response.json({
        status: "totp_required",
        challenge: "placeholder-challenge",
      });
    }
    if (pathname === "/api/v1/auth/login/totp") {
      return Response.json(
        {
          status: "ok",
          csrfToken: FAKE_SESSION.csrf,
          user: { role: "owner" },
        },
        {
          headers: {
            "set-cookie": `__Host-dw_session=${FAKE_SESSION.cookie}; Path=/; Secure; HttpOnly`,
          },
        },
      );
    }
    if (pathname === "/api/v1/auth/logout") return Response.json({});
    const answer = answers[`${method} ${pathname}`];
    if (answer === undefined) throw new Error(`${method} ${pathname}`);
    return Response.json(answer[1], { status: answer[0] });
  };
}

/** Runs the script; its exit code, output and requests. */
async function run(args, options = {}) {
  const log = [];
  const chunks = [];
  const sink = {
    write: (chunk) => {
      chunks.push(String(chunk));
      printed.push(String(chunk));
      return true;
    },
  };
  const env = options.env ?? {
    DIALWARDEN_DEV_OWNER_EMAIL: options.owner?.email ?? "",
    DIALWARDEN_DEV_OWNER_PASSWORD: options.owner?.password ?? "",
  };
  const deps = {
    fetch:
      options.fetch ??
      (current === null
        ? noFetch(log)
        : guardedFetch(current.app, log, options.wrap)),
    stdout: sink,
    stderr: sink,
    env,
    readStdin: async () => options.stdin ?? "",
  };
  const code = await main(args, deps);
  const text = chunks.join("");
  return { code, text, requests: log, lines: text.split("\n").filter(Boolean) };
}

/** fetch where no app exists: any request is a failure of the test. */
function noFetch(log) {
  return async (url, init = {}) => {
    log.push({
      method: init.method ?? "GET",
      pathname: new URL(url).pathname,
      init,
    });
    requests.push(log.at(-1));
    throw new Error("no request may be sent");
  };
}

/** The usual arguments: the test fleet and its host keys. */
async function fleetArgs(dir, fleetChange, keysChange) {
  return [
    "--fleet",
    await writeFleet(dir, fleetChange),
    "--host-keys",
    await writeHostKeys(dir, keysChange),
  ];
}

const writes = (log) =>
  log.filter(
    (request) =>
      request.method !== "GET" &&
      ![
        "/api/v1/auth/login",
        "/api/v1/auth/logout",
        "/api/v1/connectors/test",
        "/api/v1/connectors/detect",
      ].includes(request.pathname),
  );

const serversOf = (app) => app.ctx.servers.list();

// Tests -------------------------------------------------------------------------

describe("dev-fleet: base URL (7.2.1)", () => {
  it("accepts only https://dev-dialwarden.theriark.dev", () => {
    expect(checkBaseUrl(DEV_BASE_URL)).toBe(DEV_BASE_URL);
    expect(checkBaseUrl(`${DEV_BASE_URL}/`)).toBe(DEV_BASE_URL);
    const refused = [
      "http://dev-dialwarden.theriark.dev",
      "https://stg-dialwarden.theriark.dev",
      "https://dialwarden.theriark.com",
      "https://dev-dialwarden.theriark.dev.evil.example",
      "https://dev-dialwarden.theriark.dev:8443",
      "https://user:pw@dev-dialwarden.theriark.dev",
      "https://dev-dialwarden.theriark.dev/api",
      "https://dev-dialwarden.theriark.dev/?next=x",
      "",
      undefined,
      "not a url",
    ];
    for (const value of refused) {
      expect(() => checkBaseUrl(value), String(value)).toThrow(FleetError);
    }
  });

  it("stops before any request on another base URL, flag or file", async () => {
    const dir = await tempDir("dialwarden-fleet-");
    const fleet = await readFile(COMMITTED_FLEET, "utf8");
    const stagePath = join(dir, "fleet.json");
    await writeFile(stagePath, fleet.replace("https://dev-", "https://stg-"));
    const keys = join(dir, "keys.json");
    await writeFile(keys, JSON.stringify({ schema: 1, hosts: {} }));
    const flag = await run([
      "--host-keys",
      keys,
      "--base-url",
      "https://stg-dialwarden.theriark.dev",
    ]);
    expect(flag.code).toBe(EXIT.usage);
    expect(flag.requests).toEqual([]);
    const file = await run(["--fleet", stagePath, "--host-keys", keys]);
    expect(file.code).toBe(EXIT.usage);
    expect(file.text).toContain("must be https://dev-dialwarden.theriark.dev");
    expect(file.requests).toEqual([]);
    // There is no flag to override the host.
    for (const flagName of [
      "--base-url-override",
      "--insecure",
      "--force",
      "--trust-on-first-use",
    ]) {
      expect(() => parseFleetArgs(["--host-keys", keys, flagName])).toThrow(
        FleetError,
      );
    }
  });

  it("follows no redirect: every request says so, and a 302 exits 1", async () => {
    const { owner, dir } = await fleetApp(FLEET.slice(0, 1));
    const sent = [];
    const fetch = async (url, init) => {
      sent.push(init);
      requests.push({
        method: init.method,
        pathname: new URL(url).pathname,
        init,
      });
      return new Response(null, {
        status: 302,
        headers: { location: "https://elsewhere.example/" },
      });
    };
    const result = await run(await fleetArgs(dir), { owner, fetch });
    expect(result.code).toBe(EXIT.runtime);
    expect(result.text).toContain("redirect");
    expect(sent.length).toBeGreaterThan(0);
    for (const init of sent) expect(init.redirect).toBe("error");
  });
});

describe("dev-fleet: input checks (7.2.2)", () => {
  /** Runs with a broken fleet or host-key file; nothing may be sent. */
  async function refused(fleetChange, keysChange, expected) {
    const { owner, dir } = await fleetApp(FLEET.slice(0, 2));
    const result = await run(await fleetArgs(dir, fleetChange, keysChange), {
      owner,
    });
    expect(result.code, result.text).toBe(EXIT.usage);
    expect(result.requests).toEqual([]);
    expect(result.text).toContain(expected);
  }

  it("refuses a duplicate name or slug", async () => {
    await refused(
      (raw) => {
        raw.servers[1].name = raw.servers[0].name;
        return raw;
      },
      undefined,
      "duplicate name",
    );
    await current.close();
    current = null;
    await refused(
      (raw) => {
        raw.servers[1].slug = raw.servers[0].slug;
        return raw;
      },
      undefined,
      "duplicate slug",
    );
  });

  it("refuses Ruben's words in a name or slug", async () => {
    for (const name of [
      "Demo Valheim",
      "Valheim test",
      "Sample Rust",
      "Mock-up Palworld",
      "Dev Valheim",
      "Synthetic ARK",
    ]) {
      expect(
        () =>
          parseFleet(
            JSON.stringify({
              schema: 1,
              baseUrl: DEV_BASE_URL,
              defaults: { hook: { kind: "sshCommand", command: COMMAND } },
              servers: [
                {
                  name,
                  slug: "lisbon-valheim",
                  packId: "valheim",
                  os: "linux",
                  connector: {
                    kind: "sftp",
                    host: "lisbon-valheim",
                    username: "steam",
                    root: "/home/steam/valheim",
                  },
                },
              ],
            }),
          ),
        name,
      ).toThrow(/holds the word/);
    }
    await refused(
      (raw) => {
        raw.servers[0].slug = "seed-valheim";
        return raw;
      },
      undefined,
      'holds the word "seed"',
    );
  });

  it("refuses a password, panel SFTP or an unknown pack", async () => {
    await refused(
      (raw) => {
        raw.servers[0].connector.password = "x";
        return raw;
      },
      undefined,
      "holds a password",
    );
    await current.close();
    current = null;
    await refused(
      (raw) => {
        raw.servers[0].probes = { a2s: { port: 2457, password: "x" } };
        return raw;
      },
      undefined,
      "holds a password",
    );
    await current.close();
    current = null;
    await refused(
      (raw) => {
        raw.servers[0].connector.panel = true;
        return raw;
      },
      undefined,
      "panel must be false",
    );
    await current.close();
    current = null;
    await refused(
      (raw) => {
        raw.servers[0].packId = "minecraft";
        return raw;
      },
      undefined,
      "packId is not one of",
    );
  });

  it("refuses a probe host in the link-local range", async () => {
    await refused(
      (raw) => {
        raw.servers[0].probes = {
          a2s: { host: "169.254.169.254", port: 2457 },
        };
        return raw;
      },
      undefined,
      "not a usable probe host",
    );
  });

  it("refuses a missing host-key entry or a fingerprint in the wrong form", async () => {
    await refused(
      undefined,
      (raw) => {
        const gone = `127.0.0.1:${String(hosts[1].port)}`;
        raw.hosts = Object.fromEntries(
          Object.entries(raw.hosts).filter(([endpoint]) => endpoint !== gone),
        );
        return raw;
      },
      "no trust on first use",
    );
    await current.close();
    current = null;
    await refused(
      undefined,
      (raw) => {
        raw.hosts[`127.0.0.1:${String(hosts[0].port)}`] = "MD5:00:11:22";
        return raw;
      },
      "not a SHA256 fingerprint",
    );
  });

  it("checks the committed fleet.json offline: 8 servers, no secrets, no forbidden words", async () => {
    const text = await readFile(COMMITTED_FLEET, "utf8");
    const fleet = parseFleet(text);
    expect(fleet.servers).toHaveLength(8);
    expect(text).not.toMatch(/password|secret|token/i);
    expect(text).not.toMatch(
      /\b(demo|simulated|seed|test|sample|development|mock|synthetic)\b/i,
    );
    expect(
      fleet.servers.every((server) => server.connector.kind === "sftp"),
    ).toBe(true);
    const dir = await tempDir("dialwarden-fleet-");
    const keys = join(dir, "keys.json");
    const fingerprint = hostKeyPair().fingerprint;
    await writeFile(
      keys,
      JSON.stringify({
        schema: 1,
        hosts: Object.fromEntries(
          fleet.servers.map((server) => [
            `${server.connector.host}:22`,
            fingerprint,
          ]),
        ),
      }),
    );
    // --check is offline: no fetch exists here, and it sends nothing.
    const checked = await run(["--check", "--host-keys", keys]);
    expect(checked.code, checked.text).toBe(EXIT.ok);
    expect(checked.requests).toEqual([]);
    expect(
      checked.lines.filter((line) => line.includes("sftp steam@")),
    ).toHaveLength(8);
    expect(checked.text).toContain(
      "embervale-enshrouded (Embervale Enshrouded): enshrouded/linux",
    );
  });
});

describe("dev-fleet: pre-flight (7.2.3)", () => {
  it("stops on Free with no write", async () => {
    const { owner, dir } = await fleetApp(FLEET.slice(0, 4), { free: true });
    const result = await run(await fleetArgs(dir), { owner });
    expect(result.code, result.text).toBe(EXIT.precondition);
    expect(result.text).toContain(LICENCE_STOP);
    expect(writes(result.requests)).toEqual([]);
    expect(result.requests.at(-1).pathname).toBe("/api/v1/auth/logout");
  });

  it("stops while a demo server exists", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 1));
    app.ctx.servers.insert({
      id: "demo-valheim",
      name: "Valheim",
      packId: "valheim",
      os: "linux",
      spec: { kind: "local", root: dir },
      demo: true,
    });
    const result = await run(await fleetArgs(dir), { owner });
    expect(result.code, result.text).toBe(EXIT.precondition);
    expect(result.text).toContain("demo server");
    expect(writes(result.requests)).toEqual([]);
  });

  it("stops for an admin, who is not the owner", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 1));
    const api = await apiAs(app, owner.email, owner.password);
    const invited = await api.post("/api/v1/invitations", {
      email: "ops@theriark.com",
      role: "admin",
      grants: [],
    });
    const password = randomPassword();
    secrets.add(password);
    secrets.add(invited.body.token);
    const accepted = await app.inject({
      method: "POST",
      url: "/api/v1/invitations/accept",
      payload: { token: invited.body.token, name: "Ops", password },
    });
    expect(accepted.statusCode).toBe(201);
    const result = await run(await fleetArgs(dir), {
      owner: { email: "ops@theriark.com", password },
    });
    expect(result.code, result.text).toBe(EXIT.precondition);
    expect(result.text).toContain("signs in as admin");
    expect(writes(result.requests)).toEqual([]);
  });

  it("stops on an internal licence, before any write", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 1), {
      extraEnv: { DIALWARDEN_LICENCE: devLicence() },
    });
    const result = await run(await fleetArgs(dir), { owner });
    expect(result.code, result.text).toBe(EXIT.precondition);
    expect(result.text).toContain(LICENCE_STOP);
    expect(writes(result.requests)).toEqual([]);
    expect(
      result.requests.some((r) => r.pathname === "/api/v1/connectors/test"),
    ).toBe(false);
    expect(serversOf(app)).toEqual([]);
  });

  it("stops without any licence (Free), before any write", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 1), {
      free: true,
    });
    const result = await run(await fleetArgs(dir), { owner });
    expect(result.code, result.text).toBe(EXIT.precondition);
    expect(result.text).toContain(LICENCE_STOP);
    expect(writes(result.requests)).toEqual([]);
    expect(serversOf(app)).toEqual([]);
  });

  it("stops on a customer licence that no longer gives Paid, before any write", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 1));
    // The customer licence is installed, but its term ended: Free.
    const fetch = editedFetch(app, (pathname, method, body) =>
      pathname === "/api/v1/entitlement"
        ? {
            ...body,
            plan: "free",
            licence: { ...body.licence, kind: "customer" },
          }
        : undefined,
    );
    const result = await run(await fleetArgs(dir), { owner, fetch });
    expect(result.code, result.text).toBe(EXIT.precondition);
    expect(result.text).toContain(LICENCE_STOP);
    expect(writes(requests)).toEqual([]);
    expect(serversOf(app)).toEqual([]);
  });

  it("stops when the licence allows fewer servers than the fleet adds", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 2));
    const fetch = editedFetch(app, (pathname, method, body) =>
      pathname === "/api/v1/entitlement"
        ? { ...body, limits: { ...body.limits, servers: 1 } }
        : undefined,
    );
    const result = await run(await fleetArgs(dir), { owner, fetch });
    expect(result.code, result.text).toBe(EXIT.precondition);
    expect(result.text).toContain(
      "the licence allows 1 servers; the fleet needs 2",
    );
    expect(writes(requests)).toEqual([]);
    expect(serversOf(app)).toEqual([]);
  });

  it("refuses a wrong password with exit 1 and never prints it", async () => {
    const { owner, dir } = await fleetApp(FLEET.slice(0, 1));
    const wrong = randomPassword();
    secrets.add(wrong);
    const result = await run(await fleetArgs(dir), {
      owner: { email: owner.email, password: wrong },
    });
    expect(result.code).toBe(EXIT.runtime);
    expect(result.text).toContain("answered 401 (invalid_credentials)");
    expect(result.requests).toHaveLength(1);
  });
});

describe("dev-fleet: two-step sign-in (R3)", () => {
  /** Turns TOTP on for the owner; the secret of the authenticator app. */
  async function totpOn(app, owner) {
    const api = await apiAs(app, owner.email, owner.password);
    const enrol = await api.post("/api/v1/auth/totp/enrol", {
      password: owner.password,
    });
    const { secret } = enrol.body;
    secrets.add(secret);
    const enable = await api.post("/api/v1/auth/totp/enable", {
      code: hotp(base32Decode(secret), totpStep(new Date())),
    });
    expect(enable.status).toBe(200);
    return secret;
  }

  it("stops with exit 3 when TOTP is on and --totp-stdin is not given", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 1));
    await totpOn(app, owner);
    const result = await run(await fleetArgs(dir), { owner });
    expect(result.code, result.text).toBe(EXIT.precondition);
    expect(result.text).toContain("--totp-stdin");
    expect(result.requests.map((r) => r.pathname)).toEqual([
      "/api/v1/auth/login",
    ]);
  });

  it("signs in with --totp-stdin when TOTP is on, the password on stdin too", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 1));
    const secret = await totpOn(app, owner);
    // The next step's code: the enabling code's step is used already.
    const code = hotp(base32Decode(secret), totpStep(new Date()) + 1);
    secrets.add(code);
    const args = [
      ...(await fleetArgs(dir)),
      "--owner-email",
      owner.email,
      "--owner-password-stdin",
      "--totp-stdin",
    ];
    const result = await run(args, {
      env: {},
      stdin: `${owner.password}\n${code}\n`,
    });
    expect(result.code, result.text).toBe(EXIT.ok);
    expect(result.requests.map((r) => r.pathname).slice(0, 2)).toEqual([
      "/api/v1/auth/login",
      "/api/v1/auth/login/totp",
    ]);
    expect(serversOf(app)).toHaveLength(1);
  });

  it("works with --totp-stdin when TOTP is off: the code is not used", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 1));
    const result = await run([...(await fleetArgs(dir)), "--totp-stdin"], {
      owner,
      stdin: "123456\n",
    });
    expect(result.code, result.text).toBe(EXIT.ok);
    expect(
      result.requests.some((r) => r.pathname === "/api/v1/auth/login/totp"),
    ).toBe(false);
    expect(serversOf(app)).toHaveLength(1);
    const bad = await run([...(await fleetArgs(dir)), "--totp-stdin"], {
      owner,
      stdin: "12ab\n",
    });
    expect(bad.code).toBe(EXIT.usage);
    expect(bad.requests).toEqual([]);
    // Six digits exactly: a seventh is not a code either.
    const long = await run([...(await fleetArgs(dir)), "--totp-stdin"], {
      owner,
      stdin: "1234567\n",
    });
    expect(long.code).toBe(EXIT.usage);
    expect(long.text).toContain("six-digit code");
    expect(long.requests).toEqual([]);
  });
});

describe("dev-fleet: registration (7.2.4, 7.2.5)", () => {
  it("registers 8 servers as the owner, runs nothing, and a second run changes nothing", async () => {
    const { app, owner, dir } = await fleetApp();
    const args = await fleetArgs(dir);
    const first = await run(args, { owner });
    expect(first.code, first.text).toBe(EXIT.ok);
    for (const host of hosts) {
      expect(first.text).toContain(`${host.slug}: pinned, created, hooks set`);
    }
    expect(first.text).toContain("fleet: 8 created, 0 updated, 0 unchanged");
    for (const request of first.requests) {
      expect(request.init.headers["user-agent"]).toBe(USER_AGENT);
      expect(request.init.redirect).toBe("error");
    }
    expect(first.requests.at(-1).pathname).toBe("/api/v1/auth/logout");

    const api = await apiAs(app, owner.email, owner.password);
    const listed = (await api.get("/api/v1/servers")).body.items;
    expect(listed).toHaveLength(8);
    const hookTimes = new Map();
    for (const host of hosts) {
      const server = listed.find((item) => item.id === host.slug);
      expect(server.name).toBe(host.name);
      expect(server.packId).toBe(host.packId);
      expect(server.demo).toBe(false);
      expect(server.connector).toEqual({
        kind: "sftp",
        host: "127.0.0.1",
        port: host.port,
        username: "steam",
        root: `/home/steam/${host.packId}`,
        panel: false,
      });
      expect(
        app.ctx.connectors.knownHosts.get("127.0.0.1", host.port)?.fingerprint,
      ).toBe(host.fingerprint);
      const history = (await api.get(`/api/v1/servers/${host.slug}/history`))
        .body;
      expect(history.entries).toHaveLength(1);
      expect(history.entries[0].cause).toBe("import");
      expect(history.entries[0].author).toBe("Ruben");
      const view = (await api.get(`/api/v1/servers/${host.slug}/hooks`)).body;
      expect(view.hook).toEqual({ kind: "sshCommand", command: COMMAND });
      expect(view.available.start).toBe("sshCommand");
      expect(view.available.restart).toBe("sshCommand");
      hookTimes.set(host.slug, view.updatedAt);
    }

    // Idempotence: the same run again writes nothing.
    const again = await run(args, { owner });
    expect(again.code, again.text).toBe(EXIT.ok);
    for (const host of hosts)
      expect(again.text).toContain(`${host.slug}: unchanged`);
    expect(again.text).toContain("fleet: 0 created, 0 updated, 8 unchanged");
    expect(writes(again.requests)).toEqual([]);
    expect(
      again.requests.some(
        (r) =>
          r.method === "PUT" || r.method === "PATCH" || r.method === "DELETE",
      ),
    ).toBe(false);
    for (const host of hosts) {
      const view = (await api.get(`/api/v1/servers/${host.slug}/hooks`)).body;
      expect(view.updatedAt).toBe(hookTimes.get(host.slug));
      const history = (await api.get(`/api/v1/servers/${host.slug}/history`))
        .body;
      expect(history.entries).toHaveLength(1);
    }
    expect(serversOf(app)).toHaveLength(8);
  });

  it("dry run: only reads, plans what the real run then does", async () => {
    const { app, owner, dir } = await fleetApp();
    const args = await fleetArgs(dir);
    const dry = await run([...args, "--dry-run"], { owner });
    expect(dry.code, dry.text).toBe(EXIT.ok);
    expect(writes(dry.requests)).toEqual([]);
    const posts = new Set(
      dry.requests.filter((r) => r.method === "POST").map((r) => r.pathname),
    );
    expect([...posts].sort()).toEqual([
      "/api/v1/auth/login",
      "/api/v1/auth/logout",
      "/api/v1/connectors/test",
    ]);
    expect(serversOf(app)).toEqual([]);
    for (const host of hosts) {
      expect(dry.text).toContain(
        `${host.slug}: would pin, would create, would set hooks`,
      );
      expect(
        app.ctx.connectors.knownHosts.get("127.0.0.1", host.port),
      ).toBeNull();
    }
    const real = await run(args, { owner });
    expect(real.code, real.text).toBe(EXIT.ok);
    const planned = dry.lines
      .filter((line) => line.includes(": would"))
      .map((line) =>
        line
          .replace("would pin", "pinned")
          .replace("would create", "created")
          .replace("would set hooks", "hooks set"),
      );
    expect(real.lines.filter((line) => line.includes(": pinned"))).toEqual(
      planned,
    );

    // A dry run of a registered fleet detects nothing to do.
    const steady = await run([...args, "--dry-run"], { owner });
    expect(steady.code).toBe(EXIT.ok);
    expect(steady.text).toContain("8 unchanged");
  });

  it("dry run with pinned hosts detects the game too", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 1));
    const args = await fleetArgs(dir);
    const api = await apiAs(app, owner.email, owner.password);
    const pinned = await api.post("/api/v1/connectors/host-keys", {
      host: "127.0.0.1",
      port: hosts[0].port,
      fingerprint: hosts[0].fingerprint,
    });
    expect(pinned.status).toBe(200);
    const dry = await run([...args, "--dry-run"], { owner });
    expect(dry.code, dry.text).toBe(EXIT.ok);
    expect(dry.text).toContain("lisbon-valheim: would create, would set hooks");
    expect(
      dry.requests.some((r) => r.pathname === "/api/v1/connectors/detect"),
    ).toBe(true);
    expect(serversOf(app)).toEqual([]);
  });

  it("dry run of a registered server whose pin is gone plans the pin only", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 1));
    const args = await fleetArgs(dir);
    expect((await run(args, { owner })).code).toBe(EXIT.ok);
    app.ctx.store.db.delete(knownHosts).run();
    const dry = await run([...args, "--dry-run"], { owner });
    expect(dry.code, dry.text).toBe(EXIT.ok);
    expect(dry.text).toContain("lisbon-valheim: would pin, hooks unchanged");
    expect(writes(dry.requests)).toEqual([]);
  });

  it("stops at an unreachable host (exit 1) and a re-run resumes", async () => {
    const { app, owner, dir } = await fleetApp();
    const args = await fleetArgs(dir);
    await hosts[4].stop();
    const first = await run(args, { owner });
    expect(first.code, first.text).toBe(EXIT.runtime);
    expect(first.text).toContain("is not reachable");
    expect(serversOf(app)).toHaveLength(4);
    await hosts[4].start();
    const again = await run(args, { owner });
    expect(again.code, again.text).toBe(EXIT.ok);
    expect(again.text).toContain("fleet: 4 created, 0 updated, 4 unchanged");
    expect(serversOf(app)).toHaveLength(8);
  });

  it("--only restricts the servers; --print-instance-key prints the public key", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 2));
    const args = await fleetArgs(dir);
    const only = await run([...args, "--only", "Porto Valheim Hardcore"], {
      owner,
    });
    expect(only.code, only.text).toBe(EXIT.ok);
    expect(serversOf(app).map((server) => server.id)).toEqual([
      "porto-valheim",
    ]);
    const unknown = await run([...args, "--only", "Bergen Valheim"], { owner });
    expect(unknown.code).toBe(EXIT.usage);
    const key = await run(["--print-instance-key"], { owner });
    expect(key.code, key.text).toBe(EXIT.ok);
    const instance = app.ctx.connectors.key.publicKey();
    expect(key.text).toContain(instance.publicKey);
    expect(key.text).toContain(instance.fingerprint);
    expect(key.requests.map((r) => r.pathname)).toEqual([
      "/api/v1/auth/login",
      "/api/v1/connectors/ssh-key",
      "/api/v1/auth/logout",
    ]);
  });
});

describe("dev-fleet: host keys (7.2.6, R2)", () => {
  it("pins nothing when the host presents another key than the file", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 1));
    const other = hostKeyPair().fingerprint;
    const args = await fleetArgs(dir, undefined, (raw) => {
      raw.hosts[`127.0.0.1:${String(hosts[0].port)}`] = other;
      return raw;
    });
    const result = await run(args, { owner });
    expect(result.code, result.text).toBe(EXIT.hostKey);
    expect(result.text).toContain(hosts[0].fingerprint);
    expect(result.text).toContain(other);
    expect(
      app.ctx.connectors.knownHosts.get("127.0.0.1", hosts[0].port),
    ).toBeNull();
    expect(writes(result.requests)).toEqual([]);
  });

  it("sends a first pin with replace: false, the file's fingerprint", async () => {
    const { owner, dir } = await fleetApp(FLEET.slice(0, 1));
    const result = await run(await fleetArgs(dir), { owner });
    expect(result.code, result.text).toBe(EXIT.ok);
    const pins = result.requests
      .filter((r) => r.pathname === "/api/v1/connectors/host-keys")
      .map((r) => JSON.parse(r.init.body));
    expect(pins).toEqual([
      {
        host: "127.0.0.1",
        port: hosts[0].port,
        fingerprint: hosts[0].fingerprint,
        replace: false,
      },
    ]);
  });

  it("stops (exit 5) when the confirm shows another pinned key than the file", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 1));
    const other = hostKeyPair().fingerprint;
    let pinned = false;
    const fetch = editedFetch(app, (pathname, method, body) => {
      if (pathname === "/api/v1/connectors/host-keys") pinned = true;
      if (pathname !== "/api/v1/connectors/test" || !pinned) return undefined;
      return { ...body, hostKey: { ...body.hostKey, fingerprint: other } };
    });
    const result = await run(await fleetArgs(dir), { owner, fetch });
    expect(result.code, result.text).toBe(EXIT.hostKey);
    expect(result.text).toContain(
      "the host key is not pinned after the confirm",
    );
    expect(serversOf(app)).toEqual([]);
  });

  it("pins nothing when the host's key changes between the test and the pin", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 1));
    const args = await fleetArgs(dir);
    const wrap = async (url, init) => {
      if (
        new URL(url).pathname === "/api/v1/connectors/host-keys" &&
        init.method === "POST"
      ) {
        await hosts[0].rekey();
      }
    };
    const result = await run(args, { owner, wrap });
    expect(result.code, result.text).toBe(EXIT.hostKey);
    expect(result.text).toContain("host_key_mismatch");
    expect(
      app.ctx.connectors.knownHosts.get("127.0.0.1", hosts[0].port),
    ).toBeNull();
    expect(serversOf(app)).toEqual([]);
  });

  it("replaces a changed pinned key only with --replace-host-key for that endpoint", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 2));
    expect((await run(await fleetArgs(dir), { owner })).code).toBe(EXIT.ok);
    const before = hosts[0].fingerprint;
    await hosts[0].rekey();
    const pinnedNow = () =>
      app.ctx.connectors.knownHosts.get("127.0.0.1", hosts[0].port)
        ?.fingerprint;

    // The file still names the old key: the new one matches nothing.
    const stale = await run(
      await fleetArgs(dir, undefined, (raw) => {
        raw.hosts[`127.0.0.1:${String(hosts[0].port)}`] = before;
        return raw;
      }),
      { owner },
    );
    expect(stale.code, stale.text).toBe(EXIT.hostKey);
    expect(pinnedNow()).toBe(before);

    // The file names the new key: without the flag, nothing changes.
    const args = await fleetArgs(dir);
    const plain = await run(args, { owner });
    expect(plain.code, plain.text).toBe(EXIT.hostKey);
    expect(plain.text).toContain("--replace-host-key");
    expect(pinnedNow()).toBe(before);

    // The flag for another endpoint changes nothing either.
    const elsewhere = await run(
      [...args, "--replace-host-key", `127.0.0.1:${String(hosts[1].port)}`],
      { owner },
    );
    expect(elsewhere.code, elsewhere.text).toBe(EXIT.hostKey);
    expect(pinnedNow()).toBe(before);
    expect(writes(elsewhere.requests)).toEqual([]);

    // A host that is not in the fleet is a usage error.
    const stranger = await run([...args, "--replace-host-key", "127.0.0.1:1"], {
      owner,
    });
    expect(stranger.code).toBe(EXIT.usage);

    const replaced = await run(
      [...args, "--replace-host-key", `127.0.0.1:${String(hosts[0].port)}`],
      { owner },
    );
    expect(replaced.code, replaced.text).toBe(EXIT.ok);
    expect(replaced.text).toContain(
      "lisbon-valheim: host key replaced, hooks unchanged",
    );
    expect(pinnedNow()).toBe(hosts[0].fingerprint);
  });
});

describe("dev-fleet: conflicts (7.2.7, R4)", () => {
  it("stops when the same name has another root or pack; nothing is written", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 1));
    expect((await run(await fleetArgs(dir), { owner })).code).toBe(EXIT.ok);
    const moved = await run(
      await fleetArgs(dir, (raw) => {
        raw.servers[0].connector.root = "/home/steam/valheim2";
        return raw;
      }),
      { owner },
    );
    expect(moved.code, moved.text).toBe(EXIT.conflict);
    expect(moved.text).toContain("connector.root");
    expect(writes(moved.requests)).toEqual([]);
    const repacked = await run(
      await fleetArgs(dir, (raw) => {
        raw.servers[0].packId = "palworld";
        return raw;
      }),
      { owner },
    );
    expect(repacked.code).toBe(EXIT.conflict);
    expect(repacked.text).toContain("packId");
    expect(serversOf(app)[0].connector.root).toBe("/home/steam/valheim");
  });

  it("stops on a slug another name holds", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 1));
    expect((await run(await fleetArgs(dir), { owner })).code).toBe(EXIT.ok);
    const renamed = await run(
      await fleetArgs(dir, (raw) => {
        raw.servers[0].name = "Bergen Valheim";
        return raw;
      }),
      { owner },
    );
    expect(renamed.code, renamed.text).toBe(EXIT.conflict);
    expect(renamed.text).toContain("belongs to the server Lisbon Valheim");
    expect(serversOf(app)).toHaveLength(1);
  });

  it("stops on a hook changed in the UI; --update-hooks writes it back", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 1));
    const args = await fleetArgs(dir);
    expect((await run(args, { owner })).code).toBe(EXIT.ok);
    const api = await apiAs(app, owner.email, owner.password);
    const changed = await api.put("/api/v1/servers/lisbon-valheim/hooks", {
      hook: {
        kind: "sshCommand",
        command: "/usr/local/bin/gamectl restart --soft",
      },
    });
    expect(changed.status).toBe(200);
    const stopped = await run(args, { owner });
    expect(stopped.code, stopped.text).toBe(EXIT.conflict);
    expect(stopped.text).toContain("--update-hooks");
    expect(stopped.requests.some((r) => r.method === "PUT")).toBe(false);
    const dry = await run([...args, "--dry-run", "--update-hooks"], { owner });
    expect(dry.code).toBe(EXIT.ok);
    expect(dry.text).toContain("lisbon-valheim: would update hooks");
    const view = async () =>
      (await api.get("/api/v1/servers/lisbon-valheim/hooks")).body;
    expect((await view()).hook.command).toBe(
      "/usr/local/bin/gamectl restart --soft",
    );
    const updated = await run([...args, "--update-hooks"], { owner });
    expect(updated.code, updated.text).toBe(EXIT.ok);
    expect(updated.text).toContain("lisbon-valheim: hooks updated");
    expect((await view()).hook).toEqual({
      kind: "sshCommand",
      command: COMMAND,
    });
  });

  it("stops (exit 1) when the game's control is off, naming both causes", async () => {
    const { app, owner, dir } = await fleetApp([FLEET[2]]);
    const settings = join(
      dir,
      FLEET[2].slug,
      "home/steam/palworld/Pal/Saved/Config/LinuxServer/PalWorldSettings.ini",
    );
    const text = await readFile(settings, "utf8");
    await writeFile(
      settings,
      text.replace("RESTAPIEnabled=True", "RESTAPIEnabled=False"),
    );
    const result = await run(await fleetArgs(dir), { owner });
    expect(result.code, result.text).toBe(EXIT.runtime);
    expect(result.text).toContain(
      "weekend-palworld (Weekend Palworld): Dialwarden cannot save, stop it: its files are unreadable, or the game's RCON/REST control is off or has no password in its files",
    );
    expect(serversOf(app)).toHaveLength(1);
  });

  it("stops (exit 1) when Dialwarden cannot start or restart the server with the hook", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 1));
    // The hook is stored, but Dialwarden would not run it for start/restart.
    const fetch = editedFetch(app, (pathname, method, body) =>
      pathname === "/api/v1/servers/lisbon-valheim/hooks"
        ? {
            ...body,
            available: { ...body.available, start: null, restart: null },
          }
        : undefined,
    );
    const result = await run(await fleetArgs(dir), { owner, fetch });
    expect(result.code, result.text).toBe(EXIT.runtime);
    expect(result.text).toContain(
      "lisbon-valheim (Lisbon Valheim): Dialwarden cannot start, restart it",
    );
  });

  it("stops (exit 4) on a probe with a password override; nothing is written", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 1));
    const args = await fleetArgs(dir, (raw) => {
      raw.servers[0].probes = { a2s: { port: 2457 } };
      return raw;
    });
    expect((await run(args, { owner })).code).toBe(EXIT.ok);
    // A password override was set on the probe in the UI.
    const fetch = editedFetch(app, (pathname, method, body) =>
      pathname === "/api/v1/servers/lisbon-valheim/hooks"
        ? {
            ...body,
            probes: body.probes.map((p) => ({ ...p, hasPassword: true })),
          }
        : undefined,
    );
    const from = requests.length;
    const result = await run(args, { owner, fetch });
    expect(result.code, result.text).toBe(EXIT.conflict);
    expect(result.text).toContain(
      "lisbon-valheim: the a2s probe has a password override; it is changed in the UI only",
    );
    expect(writes(requests.slice(from))).toEqual([]);
  });

  it("dry run reports every conflict, then exits with the first one's code", async () => {
    const { owner, dir } = await fleetApp(FLEET.slice(0, 2));
    expect((await run(await fleetArgs(dir), { owner })).code).toBe(EXIT.ok);
    const other = hostKeyPair().fingerprint;
    const args = await fleetArgs(
      dir,
      (raw) => {
        raw.servers[0].connector.root = "/home/steam/valheim2";
        return raw;
      },
      (raw) => {
        raw.hosts[`127.0.0.1:${String(hosts[1].port)}`] = other;
        return raw;
      },
    );
    const result = await run([...args, "--dry-run"], { owner });
    expect(result.code, result.text).toBe(EXIT.conflict);
    expect(result.text).toContain(
      "lisbon-valheim: conflict: the server named Lisbon Valheim differs from fleet.json in connector.root",
    );
    expect(result.text).toContain(
      `porto-valheim: conflict: 127.0.0.1:${String(hosts[1].port)} presents the host key`,
    );
    expect(result.text).toContain("fleet (dry run, would be)");
  });

  it("sets probe overrides from the file, and refuses a probe the pack lacks", async () => {
    const { app, owner, dir } = await fleetApp([FLEET[0], FLEET[7]]);
    const args = await fleetArgs(dir, (raw) => {
      raw.servers[0].probes = { a2s: { port: 2457 } };
      return raw;
    });
    const result = await run(args, { owner });
    expect(result.code, result.text).toBe(EXIT.ok);
    const api = await apiAs(app, owner.email, owner.password);
    const view = (await api.get("/api/v1/servers/lisbon-valheim/hooks")).body;
    expect(view.probes).toEqual([
      { kind: "a2s", host: null, port: 2457, hasPassword: false },
    ]);
    expect((await run(args, { owner })).text).toContain(
      "lisbon-valheim: unchanged",
    );
    // A kind the pack has no probe for stops at step D (exit 2).
    const packProbes = (
      await api.get("/api/v1/servers/embervale-enshrouded/hooks")
    ).body.probes.map((p) => p.kind);
    const missing = ["a2s", "sourceRcon"].find(
      (kind) => !packProbes.includes(kind),
    );
    const wrong = await run(
      await fleetArgs(dir, (raw) => {
        raw.servers[1].probes = { [missing]: { port: 15637 } };
        return raw;
      }),
      { owner },
    );
    expect(wrong.code, wrong.text).toBe(EXIT.usage);
    expect(wrong.text).toContain(`has no ${missing} probe`);
  });
});

describe("dev-fleet: never GET /status, never a secret (7.2.10)", () => {
  it("allows only the routes of the design, and no write in a dry run", () => {
    expect(() =>
      checkRoute("GET", "/api/v1/servers/lisbon-valheim/status", false),
    ).toThrow(/not a route this tool uses/);
    expect(() =>
      checkRoute("GET", "/api/v1/servers/lisbon-valheim/status", true),
    ).toThrow(FleetError);
    for (const [method, path] of [
      ["POST", "/api/v1/servers/lisbon-valheim/hooks/run"],
      ["POST", "/api/v1/notifications/channels/1/test"],
      ["POST", "/api/v1/servers/lisbon-valheim/drift/check"],
      ["POST", "/api/v1/servers/lisbon-valheim/change-sets"],
      ["PATCH", "/api/v1/servers/lisbon-valheim"],
      ["DELETE", "/api/v1/servers/lisbon-valheim"],
      ["POST", "/api/v1/system/demo-drift/run"],
    ]) {
      expect(
        () => checkRoute(method, path, false),
        `${method} ${path}`,
      ).toThrow(FleetError);
    }
    expect(() =>
      checkRoute("PUT", "/api/v1/servers/lisbon-valheim/hooks", false),
    ).not.toThrow();
    expect(() =>
      checkRoute("PUT", "/api/v1/servers/lisbon-valheim/hooks", true),
    ).toThrow(/dry run/);
    expect(() => checkRoute("POST", "/api/v1/servers", true)).toThrow(
      /dry run/,
    );
    expect(() =>
      checkRoute("POST", "/api/v1/connectors/host-keys", true),
    ).toThrow(/dry run/);
  });

  it("takes no password as an argument", () => {
    for (const flag of ["--password", "--owner-password", "--totp"]) {
      expect(
        () => parseFleetArgs(["--host-keys", "k", flag, "x"]),
        flag,
      ).toThrow(FleetError);
    }
    expect(() =>
      parseFleetArgs(["--host-keys", "k", "--owner-email", "a@b.c"]),
    ).toThrow(/go together/);
  });

  /** Arguments for fakeApi runs: the committed fleet and a host-key file. */
  async function fakeArgs() {
    const fleet = parseFleet(await readFile(COMMITTED_FLEET, "utf8"));
    const dir = await tempDir("dialwarden-fleet-");
    const keys = join(dir, "keys.json");
    const fingerprint = hostKeyPair().fingerprint;
    await writeFile(
      keys,
      JSON.stringify({
        schema: 1,
        hosts: Object.fromEntries(
          fleet.servers.map((server) => [
            `${server.connector.host}:22`,
            fingerprint,
          ]),
        ),
      }),
    );
    return ["--host-keys", keys, "--totp-stdin"];
  }

  it("hides the password, code, CSRF value and cookie the API echoes back", async () => {
    const { password, totp, csrf, cookie } = FAKE_SESSION;
    for (const secret of [password, totp, csrf, cookie]) secrets.add(secret);
    // The server-controlled error and code fields echo every secret.
    const fetch = fakeApi({
      "GET /api/v1/servers": [
        500,
        { error: `${password} ${totp}`, code: `${csrf} ${cookie}` },
      ],
    });
    const result = await run(await fakeArgs(), {
      owner: { email: "owner@theriark.com", password },
      stdin: `${totp}\n`,
      fetch,
    });
    expect(result.code, result.text).toBe(EXIT.runtime);
    expect(result.text).toContain(
      "GET /api/v1/servers answered 500 ([hidden] [hidden], [hidden] [hidden])",
    );
  });

  it("hides a secret from four characters up", async () => {
    // The shortest secret the mask covers, as the owner password.
    const password = "pw4x";
    secrets.add(password);
    const fetch = fakeApi({
      "GET /api/v1/servers": [500, { error: `bad_${password}` }],
    });
    const result = await run(await fakeArgs(), {
      owner: { email: "owner@theriark.com", password },
      stdin: `${FAKE_SESSION.totp}\n`,
      fetch,
    });
    expect(result.code, result.text).toBe(EXIT.runtime);
    expect(result.text).toContain("answered 500 (bad_[hidden])");
  });

  it("prints no details of a failure that is not the tool's own", async () => {
    // A null entitlement makes the run throw a TypeError, not a FleetError.
    const fetch = fakeApi({
      "GET /api/v1/servers": [200, { items: [] }],
      "GET /api/v1/entitlement": [200, null],
    });
    const result = await run(await fakeArgs(), {
      owner: { email: "owner@theriark.com", password: FAKE_SESSION.password },
      stdin: `${FAKE_SESSION.totp}\n`,
      fetch,
    });
    expect(result.code).toBe(EXIT.runtime);
    expect(result.lines).toEqual([
      "fleet: unexpected failure (no details are printed: they could hold a secret)",
    ]);
  });

  it("prints no secret when the sign-in or the run fails", async () => {
    const { app, owner, dir } = await fleetApp(FLEET.slice(0, 1));
    // A failure after sign-in: the session cookie and CSRF value exist.
    await hosts[0].stop();
    const failed = await run(await fleetArgs(dir), { owner });
    expect(failed.code).toBe(EXIT.runtime);
    // A dry run and the password on stdin.
    await hosts[0].start();
    const args = [
      ...(await fleetArgs(dir)),
      "--dry-run",
      "--owner-email",
      owner.email,
      "--owner-password-stdin",
    ];
    const dry = await run(args, { env: {}, stdin: `${owner.password}\n` });
    expect(dry.code, dry.text).toBe(EXIT.ok);
    expect(serversOf(app)).toEqual([]);
    // afterEach scans everything printed for the password, cookies and CSRF.
    expect(secrets.size).toBeGreaterThan(2);
  });
});
