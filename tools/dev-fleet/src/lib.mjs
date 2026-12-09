// Registers the Development fleet (dev-fleet-registration design, 9 Dec
// 2026): the 8 game servers of fleet.json on https://dev-dialwarden.theriark.dev,
// through the public API, signed in as the owner, the way a customer adds
// servers in the wizard:
// - Pre-flight, read-only: sign in (P1), the owner role (P2), the Paid plan
//   and the server limit (P3), the server list without demo servers (P4),
//   and the instance public key (P5).
// - Per server, in file order: match by name (A); check the SSH host key
//   against the fingerprint supplied out of band and pin it (B), never on
//   first use; detect the game and create the server on the SFTP connector
//   (C); set the SSH command hook (D). Every write is compared first, so a
//   second run writes nothing.
// - The owner session ends in finally.
// The tool calls only the routes in ROUTES. Above all it never reads
// GET /api/v1/servers/:slug/status: for a caller with a write grant that
// read applies pending change sets of a stopped server and runs its start
// hook. It runs no hook, sends no channel test, makes no change set and
// starts no job: after the registration nothing happens on the fleet.
// The base URL is DEV_BASE_URL and nothing else, with no flag or variable
// to change it; the tests answer the same URL through an injected fetch.
// Secrets (the owner password, the one-time code, the session cookie and
// its CSRF value) are never printed, not even in an error.
import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const DEV_BASE_URL = "https://dev-dialwarden.theriark.dev";
const DEV_HOST = "dev-dialwarden.theriark.dev";
export const USER_AGENT = "dialwarden-fleet-register/1";
export const DEFAULT_FLEET = fileURLToPath(
  new URL("../fleet.json", import.meta.url),
);
export const OWNER_VARIABLES = {
  email: "DIALWARDEN_DEV_OWNER_EMAIL",
  password: "DIALWARDEN_DEV_OWNER_PASSWORD",
};

/** Exit codes (design 3.8). */
export const EXIT = {
  ok: 0,
  runtime: 1,
  usage: 2,
  precondition: 3,
  conflict: 4,
  hostKey: 5,
};

export const PACK_IDS = [
  "valheim",
  "palworld",
  "ark-sa",
  "rust",
  "pzomboid",
  "7dtd",
  "enshrouded",
];
export const PROBE_KINDS = [
  "a2s",
  "sourceRcon",
  "telnet7dtd",
  "rustWebRcon",
  "palworldRest",
];

/**
 * Ruben's rule: Development shows what a customer sees. No server name or
 * slug in fleet.json may hold one of these words.
 */
export const FORBIDDEN_WORDS = [
  "demo",
  "simulated",
  "seed",
  "test",
  "sample",
  "development",
  "dev",
  "mock",
  "synthetic",
];

const USAGE = `usage: node tools/dev-fleet/register-fleet.mjs --host-keys PATH [--check | --dry-run] [--only NAME]... [--replace-host-key HOST:PORT]... [--update-hooks] [--owner-email ADDRESS --owner-password-stdin] [--totp-stdin] [--fleet PATH]
       node tools/dev-fleet/register-fleet.mjs --print-instance-key [--owner-email ADDRESS --owner-password-stdin] [--totp-stdin]
The owner pair comes from ${OWNER_VARIABLES.email} and ${OWNER_VARIABLES.password}, or from --owner-email with the password on the first line of standard input. See tools/dev-fleet/README.md.`;

const TIMEOUT_MS = 120_000;
const FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}$/;
const SERVER_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const USER_NAME = /^[A-Za-z0-9._][A-Za-z0-9._@+-]*$/;
// eslint-disable-next-line no-control-regex -- control characters are what is refused
const PRINTABLE = /^[^\x00-\x1f\x7f]*$/;
const HOST_LABEL = /^[A-Za-z0-9-]{1,63}$/;
const NUMERIC_LABEL = /^(?:[0-9]+|0x[0-9a-f]*)$/i;
const TOTP_CODE = /^[0-9]{6}$/;

export class FleetError extends Error {
  constructor(message, code = EXIT.runtime) {
    super(message);
    this.name = "FleetError";
    this.code = code;
  }
}

const usage = (message) => new FleetError(message, EXIT.usage);
const isObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Base URL (design 3.1) ------------------------------------------------------

/** Development only: https, the exact host, no port, user or path. */
export function checkBaseUrl(value) {
  if (typeof value !== "string" || value === "") {
    throw usage(`the base URL must be ${DEV_BASE_URL}`);
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw usage(`the base URL must be ${DEV_BASE_URL}`);
  }
  const ok =
    url.protocol === "https:" &&
    url.hostname === DEV_HOST &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    (url.pathname === "/" || url.pathname === "") &&
    url.search === "" &&
    url.hash === "";
  if (!ok) throw usage(`the base URL must be ${DEV_BASE_URL}`);
  return DEV_BASE_URL;
}

// Input checks (design 2.1, 2.2) ---------------------------------------------

/** The words of a name or slug, lower case. */
function wordsOf(text) {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** A connector host: an IP address or a DNS name (routes/connectors isHost). */
export function isHost(value) {
  if (typeof value !== "string" || value === "") return false;
  if (isIP(value) !== 0) return true;
  if (value.length > 253) return false;
  return value
    .split(".")
    .every(
      (label) =>
        HOST_LABEL.test(label) &&
        !label.startsWith("-") &&
        !label.endsWith("-"),
    );
}

/** The IPv4 address as four numbers. */
function ipv4Parts(value) {
  return value.split(".").map(Number);
}

/** True when an IPv4 address is unspecified, link-local, multicast or broadcast. */
function refusedIpv4(value) {
  const [a = 0, b = 0] = ipv4Parts(value);
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a >= 224 && a <= 239) return true;
  return value === "255.255.255.255";
}

/** True when an IPv6 address is unspecified, link-local or multicast. */
function refusedIpv6(value) {
  const bare = (value.split("%")[0] ?? "").toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(bare);
  if (mapped !== null) return refusedIpv4(mapped[1] ?? "");
  if (bare === "::") return true;
  if (/^fe[89ab][0-9a-f]?:/.test(bare)) return true;
  return bare.startsWith("ff");
}

/**
 * A probe override host, by the rule of control/types usableHost: no
 * link-local (cloud metadata), unspecified, multicast or broadcast address,
 * and no name a resolver reads as a number. The server checks it again.
 */
export function usableProbeHost(value) {
  if (typeof value !== "string" || value === "" || value.length > 253) {
    return false;
  }
  const family = isIP(value.split("%")[0] ?? "");
  if (family === 4) return !refusedIpv4(value);
  if (family === 6) return !refusedIpv6(value);
  const labels = value.split(".");
  if (NUMERIC_LABEL.test(labels.at(-1) ?? "")) return false;
  return labels.every(
    (label) =>
      HOST_LABEL.test(label) && !label.startsWith("-") && !label.endsWith("-"),
  );
}

function checkKeys(value, allowed, where) {
  for (const key of Object.keys(value)) {
    if (key === "password") {
      throw usage(`${where} holds a password: fleet.json holds no secrets`);
    }
    if (!allowed.includes(key))
      throw usage(`${where} has an unknown key ${key}`);
  }
}

function checkConnector(raw, where) {
  if (!isObject(raw)) throw usage(`${where} is not an object`);
  checkKeys(raw, ["kind", "host", "port", "username", "root", "panel"], where);
  const spec = {
    kind: raw.kind,
    host: raw.host,
    port: raw.port ?? 22,
    username: raw.username,
    root: raw.root ?? "",
    panel: raw.panel ?? false,
  };
  if (spec.kind !== "sftp") throw usage(`${where}.kind must be sftp`);
  if (!isHost(spec.host)) throw usage(`${where}.host is not a host name`);
  if (!Number.isInteger(spec.port) || spec.port < 1 || spec.port > 65535) {
    throw usage(`${where}.port must be 1-65535`);
  }
  if (
    typeof spec.username !== "string" ||
    spec.username.length < 1 ||
    spec.username.length > 64 ||
    !USER_NAME.test(spec.username)
  ) {
    throw usage(`${where}.username is not a user name`);
  }
  if (
    typeof spec.root !== "string" ||
    spec.root.length > 4096 ||
    !PRINTABLE.test(spec.root)
  ) {
    throw usage(`${where}.root is not a printable path`);
  }
  if (spec.panel !== false) {
    throw usage(`${where}.panel must be false: the instance key logs in`);
  }
  return spec;
}

function checkHook(raw, where) {
  if (!isObject(raw)) throw usage(`${where} is not an object`);
  if (raw.kind === "sshCommand") {
    checkKeys(raw, ["kind", "command"], where);
    const { command } = raw;
    if (
      typeof command !== "string" ||
      command.trim() === "" ||
      !PRINTABLE.test(command)
    ) {
      throw usage(`${where}.command must be one non-empty line`);
    }
    return { kind: "sshCommand", command };
  }
  if (raw.kind === "dockerProxy") {
    checkKeys(raw, ["kind", "url", "containerLabel"], where);
    const { url, containerLabel } = raw;
    if (typeof url !== "string" || url === "" || !PRINTABLE.test(url)) {
      throw usage(`${where}.url must be one non-empty line`);
    }
    if (typeof containerLabel !== "string" || containerLabel === "") {
      throw usage(`${where}.containerLabel must be set`);
    }
    return { kind: "dockerProxy", url, containerLabel };
  }
  throw usage(`${where}.kind must be sshCommand or dockerProxy`);
}

function checkProbes(raw, where) {
  if (raw === undefined) return null;
  if (!isObject(raw)) throw usage(`${where} is not an object`);
  const probes = {};
  for (const [kind, value] of Object.entries(raw)) {
    if (!PROBE_KINDS.includes(kind))
      throw usage(`${where} has no kind ${kind}`);
    const at = `${where}.${kind}`;
    if (value === null) {
      // eslint-disable-next-line security/detect-object-injection -- kind is one of PROBE_KINDS
      probes[kind] = null;
      continue;
    }
    if (!isObject(value)) throw usage(`${at} is not an object or null`);
    checkKeys(value, ["host", "port"], at);
    const override = {};
    if (value.host !== undefined) {
      if (!usableProbeHost(value.host)) {
        throw usage(`${at}.host is not a usable probe host`);
      }
      override.host = value.host;
    }
    if (value.port !== undefined) {
      const port = value.port;
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw usage(`${at}.port must be 1-65535`);
      }
      override.port = port;
    }
    // eslint-disable-next-line security/detect-object-injection -- kind is one of PROBE_KINDS
    probes[kind] = override;
  }
  return probes;
}

/** The fleet description, checked (design 2.1); a FleetError exits 2. */
export function parseFleet(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw usage("fleet.json is not JSON");
  }
  if (!isObject(raw)) throw usage("fleet.json is not an object");
  checkKeys(raw, ["schema", "baseUrl", "defaults", "servers"], "fleet.json");
  if (raw.schema !== 1) throw usage("fleet.json schema must be 1");
  const baseUrl = checkBaseUrl(raw.baseUrl);
  const defaults = raw.defaults ?? {};
  if (!isObject(defaults)) throw usage("defaults is not an object");
  checkKeys(defaults, ["connector", "hook"], "defaults");
  const baseConnector = defaults.connector ?? {};
  if (!isObject(baseConnector))
    throw usage("defaults.connector is not an object");
  if (Object.hasOwn(baseConnector, "password")) {
    throw usage(
      "defaults.connector holds a password: fleet.json holds no secrets",
    );
  }
  if (!Array.isArray(raw.servers) || raw.servers.length === 0) {
    throw usage("fleet.json lists no servers");
  }
  const names = new Set();
  const slugs = new Set();
  const servers = raw.servers.map((entry, index) => {
    const where = `servers[${String(index)}]`;
    if (!isObject(entry)) throw usage(`${where} is not an object`);
    checkKeys(
      entry,
      ["name", "slug", "packId", "os", "connector", "hook", "probes"],
      where,
    );
    const { name, slug } = entry;
    if (
      typeof name !== "string" ||
      name !== name.trim() ||
      name.length < 1 ||
      name.length > 80 ||
      !PRINTABLE.test(name)
    ) {
      throw usage(`${where}.name must be 1-80 printable characters, trimmed`);
    }
    if (typeof slug !== "string" || !SERVER_ID.test(slug)) {
      throw usage(`${where}.slug is not a server id`);
    }
    for (const word of [...wordsOf(name), ...wordsOf(slug)]) {
      if (FORBIDDEN_WORDS.includes(word)) {
        throw usage(
          `${where} (${slug}) holds the word "${word}": Development shows what a customer sees`,
        );
      }
    }
    if (names.has(name.toLowerCase())) throw usage(`duplicate name ${name}`);
    if (slugs.has(slug)) throw usage(`duplicate slug ${slug}`);
    names.add(name.toLowerCase());
    slugs.add(slug);
    if (!PACK_IDS.includes(entry.packId)) {
      throw usage(`${where}.packId is not one of ${PACK_IDS.join(", ")}`);
    }
    if (entry.os !== "linux" && entry.os !== "windows") {
      throw usage(`${where}.os must be linux or windows`);
    }
    if (entry.connector !== undefined && !isObject(entry.connector)) {
      throw usage(`${where}.connector is not an object`);
    }
    if (
      isObject(entry.connector) &&
      Object.hasOwn(entry.connector, "password")
    ) {
      throw usage(
        `${where}.connector holds a password: fleet.json holds no secrets`,
      );
    }
    const connector = checkConnector(
      { ...baseConnector, ...entry.connector },
      `${where}.connector`,
    );
    let hookRaw = defaults.hook;
    if (entry.hook !== undefined) {
      const sameKind =
        isObject(entry.hook) &&
        isObject(defaults.hook) &&
        (entry.hook.kind ?? defaults.hook.kind) === defaults.hook.kind;
      hookRaw = sameKind ? { ...defaults.hook, ...entry.hook } : entry.hook;
    }
    if (hookRaw === undefined) throw usage(`${where} has no hook`);
    const hook = checkHook(hookRaw, `${where}.hook`);
    const probes = checkProbes(entry.probes, `${where}.probes`);
    return {
      name,
      slug,
      packId: entry.packId,
      os: entry.os,
      connector,
      hook,
      probes,
    };
  });
  return { baseUrl, servers };
}

/** host:port of a connector. */
export const endpointOf = (spec) => `${spec.host}:${String(spec.port)}`;

/** The out-of-band host-key file (design 2.2); a FleetError exits 2. */
export function parseHostKeys(text, fleet) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw usage("the host-key file is not JSON");
  }
  if (!isObject(raw) || raw.schema !== 1 || !isObject(raw.hosts)) {
    throw usage('the host-key file must be { "schema": 1, "hosts": { ... } }');
  }
  const keys = new Map();
  for (const [endpoint, fingerprint] of Object.entries(raw.hosts)) {
    const at = endpoint.lastIndexOf(":");
    const host = endpoint.slice(0, at);
    const port = Number(endpoint.slice(at + 1));
    if (at < 1 || !isHost(host) || !Number.isInteger(port) || port < 1) {
      throw usage(`the host-key file names ${endpoint}, not a host:port`);
    }
    if (typeof fingerprint !== "string" || !FINGERPRINT.test(fingerprint)) {
      throw usage(
        `the host key of ${endpoint} is not a SHA256 fingerprint (ssh-keygen -lf)`,
      );
    }
    keys.set(endpoint, fingerprint);
  }
  for (const server of fleet.servers) {
    const endpoint = endpointOf(server.connector);
    if (!keys.has(endpoint)) {
      throw usage(
        `the host-key file has no entry for ${endpoint} (${server.slug}); there is no trust on first use`,
      );
    }
  }
  return keys;
}

// Arguments (design 3.7) -----------------------------------------------------

export function parseFleetArgs(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        fleet: { type: "string" },
        "host-keys": { type: "string" },
        "base-url": { type: "string" },
        check: { type: "boolean" },
        "dry-run": { type: "boolean" },
        "print-instance-key": { type: "boolean" },
        only: { type: "string", multiple: true },
        "replace-host-key": { type: "string", multiple: true },
        "update-hooks": { type: "boolean" },
        "owner-email": { type: "string" },
        "owner-password-stdin": { type: "boolean" },
        "totp-stdin": { type: "boolean" },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    // parseArgs names the unknown flag; it never echoes a value.
    throw usage(String(error.message).split("\n")[0] ?? "bad arguments");
  }
  const modes = ["check", "dry-run", "print-instance-key"].filter(
    // eslint-disable-next-line security/detect-object-injection -- a constant mode name
    (mode) => values[mode] === true,
  );
  if (modes.length > 1) {
    throw usage(`--${modes.join(" and --")} cannot be combined`);
  }
  const mode = modes[0] ?? "apply";
  if (mode !== "print-instance-key" && values["host-keys"] === undefined) {
    throw usage("--host-keys PATH is required");
  }
  const ownerEmail = values["owner-email"] ?? null;
  const passwordStdin = values["owner-password-stdin"] === true;
  if (passwordStdin !== (ownerEmail !== null)) {
    throw usage("--owner-email and --owner-password-stdin go together");
  }
  const replace = values["replace-host-key"] ?? [];
  for (const endpoint of replace) {
    if (!/^[^:]+:[0-9]{1,5}$/.test(endpoint)) {
      throw usage(`--replace-host-key ${endpoint} is not host:port`);
    }
  }
  return {
    mode,
    fleetPath: values.fleet ?? DEFAULT_FLEET,
    hostKeysPath: values["host-keys"] ?? null,
    baseUrl: values["base-url"] ?? null,
    only: values.only ?? [],
    replace: new Set(replace),
    updateHooks: values["update-hooks"] === true,
    ownerEmail,
    passwordStdin,
    totpStdin: values["totp-stdin"] === true,
  };
}

/** Standard input, at most 4 KiB (the owner password, the one-time code). */
export async function readStdinText(stream = process.stdin, limit = 4096) {
  let text = "";
  for await (const chunk of stream) {
    text += String(chunk);
    if (text.length > limit) {
      throw usage("standard input holds more than two short lines");
    }
  }
  return text;
}

// The API client -------------------------------------------------------------

const SLUG_PATH = "[a-z0-9][a-z0-9-]{0,62}";

/**
 * Every route the tool calls, and whether it writes. Nothing else is ever
 * sent: not GET /api/v1/servers/:slug/status (it can apply pending changes
 * and start a stopped server), not a hook run, a channel test, a change set,
 * a drift check, a server edit or removal, or the demo routes (design 3.6).
 */
const ROUTES = [
  { method: "POST", path: /^\/api\/v1\/auth\/login$/, write: false },
  { method: "POST", path: /^\/api\/v1\/auth\/login\/totp$/, write: false },
  { method: "POST", path: /^\/api\/v1\/auth\/logout$/, write: false },
  { method: "GET", path: /^\/api\/v1\/entitlement$/, write: false },
  { method: "GET", path: /^\/api\/v1\/servers$/, write: false },
  { method: "GET", path: /^\/api\/v1\/connectors\/ssh-key$/, write: false },
  { method: "POST", path: /^\/api\/v1\/connectors\/test$/, write: false },
  { method: "POST", path: /^\/api\/v1\/connectors\/detect$/, write: false },
  { method: "POST", path: /^\/api\/v1\/connectors\/host-keys$/, write: true },
  { method: "POST", path: /^\/api\/v1\/servers$/, write: true },
  // eslint-disable-next-line security/detect-non-literal-regexp -- a constant
  {
    method: "GET",
    path: new RegExp(`^/api/v1/servers/${SLUG_PATH}/hooks$`),
    write: false,
  },
  // eslint-disable-next-line security/detect-non-literal-regexp -- a constant
  {
    method: "PUT",
    path: new RegExp(`^/api/v1/servers/${SLUG_PATH}/hooks$`),
    write: true,
  },
];

/** Throws unless the tool may send this request (in this mode). */
export function checkRoute(method, path, dryRun) {
  const route = ROUTES.find(
    (entry) => entry.method === method && entry.path.test(path),
  );
  if (route === undefined) {
    throw new FleetError(
      `refused to send ${method} ${path}: not a route this tool uses`,
    );
  }
  if (dryRun && route.write) {
    throw new FleetError(`refused to send ${method} ${path} in a dry run`);
  }
}

/** The session cookie pair (name=value) of a sign-in answer. */
function sessionPair(response) {
  const all =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [response.headers.get("set-cookie") ?? ""];
  for (const line of all) {
    const pair = line.split(";")[0] ?? "";
    const name = pair.split("=")[0] ?? "";
    if (name === "dw_session" || name === "__Host-dw_session") return pair;
  }
  throw new FleetError("the sign-in answer carried no session cookie");
}

/** METHOD path answered STATUS (code): the error code only, never a body. */
export function answered(method, path, result) {
  const code =
    typeof result.body?.error === "string" ? result.body.error : null;
  const detail =
    typeof result.body?.code === "string" ? `, ${result.body.code}` : "";
  return `${method} ${path} answered ${String(result.status)}${code === null ? "" : ` (${code}${detail})`}`;
}

function apiClient({ fetchImpl, dryRun, secrets }) {
  let session = null;
  const call = async (method, path, payload) => {
    checkRoute(method, path, dryRun);
    const headers = { "user-agent": USER_AGENT, accept: "application/json" };
    if (payload !== undefined) headers["content-type"] = "application/json";
    if (session !== null) {
      headers.cookie = session.cookie;
      if (method !== "GET") headers["x-csrf-token"] = session.csrf;
    }
    let response;
    try {
      response = await fetchImpl(`${DEV_BASE_URL}${path}`, {
        method,
        headers,
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      const reason = error?.name === "TimeoutError" ? "timed out" : "failed";
      throw new FleetError(
        `${method} ${path} ${reason} (no answer, or a redirect)`,
      );
    }
    if (response.status >= 300 && response.status < 400) {
      throw new FleetError(
        `${method} ${path} answered a redirect ${String(response.status)}; none is followed`,
      );
    }
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { status: response.status, body, response };
  };
  return {
    call,
    get session() {
      return session;
    },
    /** P1: password, then the one-time code when the owner has TOTP on. */
    async login({ email, password, totp }) {
      const path = "/api/v1/auth/login";
      let result = await call("POST", path, { email, password });
      if (result.status === 429) {
        const after = Number(result.body?.retryAfter);
        const wait = Number.isFinite(after)
          ? `; retry after ${String(after)} s`
          : "";
        throw new FleetError(
          `the owner sign-in is rate-limited${wait}`,
          EXIT.precondition,
        );
      }
      if (result.status === 200 && result.body?.status === "totp_required") {
        if (totp === null) {
          throw new FleetError(
            "the owner has two-step sign-in on: run again with --totp-stdin",
            EXIT.precondition,
          );
        }
        const challenge = String(result.body.challenge ?? "");
        result = await call("POST", "/api/v1/auth/login/totp", {
          challenge,
          code: totp,
        });
        if (result.status === 429) {
          throw new FleetError(
            "the owner sign-in is rate-limited",
            EXIT.precondition,
          );
        }
      }
      if (result.status !== 200 || result.body?.status !== "ok") {
        throw new FleetError(
          `the owner sign-in failed: ${answered("POST", path, result)}`,
        );
      }
      const csrf = String(result.body.csrfToken ?? "");
      const cookie = sessionPair(result.response);
      secrets.add(cookie);
      secrets.add(cookie.slice(cookie.indexOf("=") + 1));
      secrets.add(csrf);
      session = { cookie, csrf };
      return result.body.user;
    },
    async logout() {
      if (session === null) return;
      try {
        await call("POST", "/api/v1/auth/logout");
      } finally {
        session = null;
      }
    },
  };
}

// The run --------------------------------------------------------------------

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The connector fields that differ between the stored spec and the file. */
function connectorDiff(stored, wanted) {
  const fields = ["kind", "host", "port", "username", "root", "panel"];
  return (
    fields
      // eslint-disable-next-line security/detect-object-injection -- a constant field name
      .filter((field) => stored?.[field] !== wanted[field])
      .map((field) => `connector.${field}`)
  );
}

/** Step A: the existing server of this name, or a conflict (exit 4). */
function matchServer(server, items) {
  const found = items.find((item) => item.name === server.name);
  if (found !== undefined) {
    const diffs = [];
    if (found.id !== server.slug) diffs.push("slug");
    if (found.packId !== server.packId) diffs.push("packId");
    if (found.os !== server.os) diffs.push("os");
    diffs.push(...connectorDiff(found.connector, server.connector));
    if (diffs.length > 0) {
      throw new FleetError(
        `the server named ${server.name} differs from fleet.json in ${diffs.join(", ")}; change it in the UI or in fleet.json`,
        EXIT.conflict,
      );
    }
    return found;
  }
  const taken = items.find((item) => item.id === server.slug);
  if (taken !== undefined) {
    throw new FleetError(
      `the slug ${server.slug} belongs to the server ${taken.name}`,
      EXIT.conflict,
    );
  }
  return null;
}

/** Step B: the host key against the out-of-band fingerprint (design 3.3). */
async function hostKeyStep(server, context) {
  const { api, hostKeys, options, dryRun } = context;
  const spec = server.connector;
  const endpoint = endpointOf(spec);
  const expected = hostKeys.get(endpoint);
  const testPath = "/api/v1/connectors/test";
  const test = async () => {
    const result = await api.call("POST", testPath, spec);
    if (result.status !== 200) {
      throw new FleetError(answered("POST", testPath, result));
    }
    return result.body;
  };
  const mismatch = (presented) =>
    new FleetError(
      `${endpoint} presents the host key ${presented}, but the host-key file says ${expected}; nothing was pinned`,
      EXIT.hostKey,
    );
  const requireOk = (result) => {
    const status = result.hostKey?.status;
    if (status === "changed") throw mismatch(result.hostKey.fingerprint);
    if (status !== "pinned" || result.hostKey.fingerprint !== expected) {
      throw new FleetError(
        `${endpoint}: the host key is not pinned after the confirm`,
        EXIT.hostKey,
      );
    }
    if (result.ok !== true) {
      throw new FleetError(
        `${endpoint}: ${String(result.error ?? "Connection")}: ${String(result.message ?? "")}`,
      );
    }
  };
  const pin = async (replace) => {
    const path = "/api/v1/connectors/host-keys";
    const body = {
      host: spec.host,
      port: spec.port,
      fingerprint: expected,
      replace,
    };
    const result = await api.call("POST", path, body);
    if (
      result.status === 409 &&
      String(result.body?.error).startsWith("host_key_")
    ) {
      const presented = result.body?.presented?.fingerprint ?? "another key";
      throw new FleetError(
        `${endpoint}: the pin was refused (${String(result.body.error)}); the host now presents ${String(presented)}; nothing was pinned`,
        EXIT.hostKey,
      );
    }
    if (result.status === 409 && result.body?.code === "HostKeyChanged") {
      throw new FleetError(
        `${endpoint}: ${answered("POST", path, result)}`,
        EXIT.hostKey,
      );
    }
    if (result.status !== 200)
      throw new FleetError(answered("POST", path, result));
    requireOk(await test());
  };

  const first = await test();
  const key = first.hostKey;
  if (key === undefined) {
    throw new FleetError(
      `${endpoint} is not reachable: ${String(first.message ?? first.error ?? "no answer")}`,
    );
  }
  if (key.fingerprint !== expected) throw mismatch(key.fingerprint);
  if (key.status === "pinned") {
    requireOk(first);
    return { action: null, connected: true };
  }
  if (key.status === "unpinned") {
    if (dryRun) return { action: "would pin", connected: false };
    await pin(false);
    return { action: "pinned", connected: true };
  }
  // changed: the host presents the expected key, but Dialwarden pinned
  // another one. Only an explicit --replace-host-key for exactly this
  // endpoint replaces it.
  if (!options.replace.has(endpoint)) {
    throw new FleetError(
      `${endpoint} presents a new host key ${key.fingerprint}, the one the host-key file names; Dialwarden pinned another. Run again with --replace-host-key ${endpoint} to replace it`,
      EXIT.hostKey,
    );
  }
  if (dryRun) return { action: "would replace the host key", connected: false };
  await pin(true);
  return { action: "host key replaced", connected: true };
}

/** Step C: detect, then create (new servers only). */
async function createStep(server, context, connected) {
  const { api, dryRun, say } = context;
  if (!connected) {
    // Dry run before the pin: the game is checked after it.
    return { action: "would create", created: null };
  }
  const detectPath = "/api/v1/connectors/detect";
  const detected = await api.call("POST", detectPath, server.connector);
  if (detected.status !== 200) {
    const code =
      detected.body?.code === "HostKeyChanged" ? EXIT.hostKey : EXIT.runtime;
    throw new FleetError(answered("POST", detectPath, detected), code);
  }
  const items = Array.isArray(detected.body?.items) ? detected.body.items : [];
  const item = items.find((entry) => entry.packId === server.packId);
  if (item === undefined) {
    const seen = items.map((entry) => entry.packId).join(", ") || "no game";
    throw new FleetError(
      `${server.slug}: ${server.packId} was not detected at ${server.connector.root} (found ${seen})`,
      EXIT.conflict,
    );
  }
  for (const warning of item.warnings ?? []) {
    say(`warning: ${server.slug}: ${String(warning)}`);
  }
  if (dryRun) return { action: "would create", created: null };
  const path = "/api/v1/servers";
  const result = await api.call("POST", path, {
    id: server.slug,
    name: server.name,
    packId: server.packId,
    os: server.os,
    connector: server.connector,
  });
  if (result.status === 201) return { action: "created", created: result.body };
  const error = result.body?.error;
  let code = EXIT.runtime;
  if (error === "server_exists") code = EXIT.conflict;
  if (error === "payment_required" || error === "server_limit_reached") {
    code = EXIT.precondition;
  }
  if (error === "connector_error" && result.body?.code === "HostKeyChanged") {
    code = EXIT.hostKey;
  }
  throw new FleetError(
    `${server.slug}: ${answered("POST", path, result)}`,
    code,
  );
}

/** The hook view as the file says it should be: hook, and managed probes. */
function hookDiff(server, view) {
  const diffs = [];
  if (!same(view.hook, server.hook)) diffs.push("hook");
  for (const [kind, wanted] of Object.entries(server.probes ?? {})) {
    const probe = view.probes.find((entry) => entry.kind === kind);
    const host = wanted?.host ?? null;
    const port = wanted?.port ?? null;
    if (probe.host !== host || probe.port !== port)
      diffs.push(`probes.${kind}`);
  }
  return diffs;
}

/** Step D: the hook configuration (design 3.3 D). */
async function hookStep(server, context, connected) {
  const { api, dryRun, options } = context;
  const path = `/api/v1/servers/${server.slug}/hooks`;
  const read = await api.call("GET", path);
  if (read.status !== 200) throw new FleetError(answered("GET", path, read));
  const view = read.body;
  const kinds = view.probes.map((probe) => probe.kind);
  for (const [kind, wanted] of Object.entries(server.probes ?? {})) {
    if (!kinds.includes(kind)) {
      throw new FleetError(
        `${server.slug}: the ${server.packId} pack has no ${kind} probe; remove it from fleet.json`,
        EXIT.usage,
      );
    }
    const probe = view.probes.find((entry) => entry.kind === kind);
    if (probe.hasPassword && wanted !== null) {
      throw new FleetError(
        `${server.slug}: the ${kind} probe has a password override; it is changed in the UI only`,
        EXIT.conflict,
      );
    }
  }
  const diffs = hookDiff(server, view);
  let final = view;
  let action = "hooks unchanged";
  if (diffs.length > 0) {
    const managed = Object.keys(server.probes ?? {});
    const fresh =
      view.hook === null &&
      managed.every((kind) => {
        const probe = view.probes.find((entry) => entry.kind === kind);
        return probe.host === null && probe.port === null && !probe.hasPassword;
      });
    if (!fresh && !options.updateHooks) {
      throw new FleetError(
        `${server.slug}: ${diffs.join(", ")} differ from fleet.json (changed in the UI?); run again with --update-hooks to overwrite`,
        EXIT.conflict,
      );
    }
    if (dryRun) return fresh ? "would set hooks" : "would update hooks";
    const body = { hook: server.hook };
    if (server.probes !== null) body.probes = server.probes;
    const put = await api.call("PUT", path, body);
    if (put.status !== 200) {
      throw new FleetError(`${server.slug}: ${answered("PUT", path, put)}`);
    }
    final = put.body;
    action = fresh ? "hooks set" : "hooks updated";
  }
  // A dry run before the pin cannot read the files yet: verified after it.
  if (!connected) return action;
  // Verify what Dialwarden would run (design 3.3 D4): the configured hook
  // starts and restarts; a pack client saves and stops where the pack has
  // one. All null means the files or the clients could not be read.
  const available = final.available ?? {};
  const missing = [];
  for (const action of ["start", "restart"]) {
    // eslint-disable-next-line security/detect-object-injection -- a constant action name
    if (available[action] !== server.hook.kind) missing.push(action);
  }
  for (const action of ["save", "stop"]) {
    if (
      (final.hooksSupported ?? []).includes(action) &&
      // eslint-disable-next-line security/detect-object-injection -- a constant action name
      available[action] === null
    ) {
      missing.push(action);
    }
  }
  if (missing.length > 0) {
    throw new FleetError(
      `${server.slug} (${server.name}): Dialwarden cannot ${missing.join(", ")} it: its files are unreadable, or the game's RCON/REST control is off or has no password in its files`,
    );
  }
  return action;
}

/** One server through steps A-D; its actions, in order. */
async function reconcile(server, context) {
  const existing = matchServer(server, context.items);
  const actions = [];
  const key = await hostKeyStep(server, context);
  if (key.action !== null) actions.push(key.action);
  if (existing === null) {
    const made = await createStep(server, context, key.connected);
    actions.push(made.action);
    if (made.created !== null) context.items.push(made.created);
  }
  if (existing === null && context.dryRun) {
    actions.push("would set hooks");
  } else {
    actions.push(await hookStep(server, context, key.connected));
  }
  const changed = actions.some((action) => action !== "hooks unchanged");
  return {
    actions: changed ? actions : ["unchanged"],
    created: existing === null,
  };
}

/** P3: the customer licence (Paid) and room for the new servers. */
async function checkPlan(context, toAdd) {
  const path = "/api/v1/entitlement";
  const result = await context.api.call("GET", path);
  if (result.status !== 200)
    throw new FleetError(answered("GET", path, result));
  const entitlement = result.body;
  // Ruben's rule: Development shows what a customer sees, so it runs on the
  // customer licence (an internal licence still shows its banner). Checked
  // before any write, like the demo servers.
  if (entitlement.plan !== "paid" || entitlement.licence?.kind !== "customer") {
    throw new FleetError(
      "Development must run on the customer licence: install it in Settings → Licence first",
      EXIT.precondition,
    );
  }
  const limit = entitlement.limits?.servers ?? null;
  if (toAdd > 0 && limit !== null && limit < context.items.length + toAdd) {
    throw new FleetError(
      `the licence allows ${String(limit)} servers; the fleet needs ${String(context.items.length + toAdd)}`,
      EXIT.precondition,
    );
  }
}

/** P4: the servers, without demo servers or two of one fleet name. */
async function listServers(context) {
  const path = "/api/v1/servers";
  const result = await context.api.call("GET", path);
  if (result.status !== 200)
    throw new FleetError(answered("GET", path, result));
  const items = Array.isArray(result.body?.items) ? result.body.items : [];
  const demo = items.filter((item) => item.demo === true);
  if (demo.length > 0) {
    throw new FleetError(
      `${String(demo.length)} demo server(s) exist; remove them (DEMO_SEED off) before the fleet is registered`,
      EXIT.precondition,
    );
  }
  for (const server of context.fleet.servers) {
    const count = items.filter((item) => item.name === server.name).length;
    if (count > 1) {
      throw new FleetError(
        `${String(count)} servers are named ${server.name}`,
        EXIT.conflict,
      );
    }
  }
  return items;
}

/** P5: the instance public key, which the game hosts must trust. */
async function instanceKey(context) {
  const path = "/api/v1/connectors/ssh-key";
  const result = await context.api.call("GET", path);
  if (result.status !== 200)
    throw new FleetError(answered("GET", path, result));
  return result.body;
}

/** --check: what a run would talk to, from the files only. */
function printPlan(fleet, hostKeys, options, say) {
  say(`base URL: ${fleet.baseUrl}`);
  for (const server of fleet.servers) {
    if (options.only.length > 0 && !options.only.includes(server.name))
      continue;
    const spec = server.connector;
    const endpoint = endpointOf(spec);
    const probes =
      server.probes === null
        ? "unmanaged"
        : Object.keys(server.probes).join(", ") || "none";
    say(
      `${server.slug} (${server.name}): ${server.packId}/${server.os} at sftp ${spec.username}@${endpoint}${spec.root}, host key ${hostKeys.get(endpoint)}, hook ${server.hook.kind}, probes ${probes}`,
    );
  }
  say(
    `fleet: ${String(fleet.servers.length)} servers checked; no request was sent`,
  );
}

/** The owner pair and the one-time code (design 2.3); a FleetError exits 2. */
async function credentials(options, deps) {
  const env = deps.env ?? process.env;
  let email = env[OWNER_VARIABLES.email] ?? "";
  let password = env[OWNER_VARIABLES.password] ?? "";
  let lines = [];
  if (options.passwordStdin || options.totpStdin) {
    const text = await (deps.readStdin ?? readStdinText)();
    lines = text.split(/\r?\n/);
  }
  if (options.passwordStdin) {
    email = options.ownerEmail;
    password = lines.shift() ?? "";
  }
  let totp = null;
  if (options.totpStdin) {
    totp = (lines.shift() ?? "").trim();
    if (!TOTP_CODE.test(totp)) {
      throw usage(
        "--totp-stdin needs a six-digit code on its line of standard input",
      );
    }
  }
  if (email === "" || password === "") {
    throw usage(
      `the owner pair is required: ${OWNER_VARIABLES.email} and ${OWNER_VARIABLES.password}, or --owner-email with --owner-password-stdin`,
    );
  }
  return { email, password, totp };
}

/** An output stream that never shows a secret, even by mistake. */
function writer(stream, secrets) {
  return (line) => {
    let text = String(line).slice(0, 600);
    for (const secret of secrets) {
      if (secret.length >= 4) text = text.split(secret).join("[hidden]");
    }
    stream.write(`${text}\n`);
  };
}

/**
 * The tool. deps (tests only; the command line passes none): fetch, stdout,
 * stderr, env (where the owner pair is read; default process.env) and
 * readStdin. The base URL is DEV_BASE_URL whatever deps holds.
 */
export async function main(argv, deps = {}) {
  const secrets = new Set();
  const say = writer(deps.stdout ?? process.stdout, secrets);
  const complain = writer(deps.stderr ?? process.stderr, secrets);
  const fail = (error) => {
    if (!(error instanceof FleetError)) {
      complain(
        "fleet: unexpected failure (no details are printed: they could hold a secret)",
      );
      return EXIT.runtime;
    }
    complain(`fleet: ${String(error.message).slice(0, 300)}`);
    if (error.code === EXIT.usage) complain(USAGE);
    return error.code;
  };

  let options;
  let fleet;
  let hostKeys = new Map();
  let login;
  try {
    options = parseFleetArgs(argv);
    if (options.baseUrl !== null) checkBaseUrl(options.baseUrl);
    let text;
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the operator's own file
      text = await readFile(options.fleetPath, "utf8");
    } catch {
      throw usage(`cannot read the fleet file ${options.fleetPath}`);
    }
    fleet = parseFleet(text);
    for (const name of options.only) {
      if (!fleet.servers.some((server) => server.name === name)) {
        throw usage(`--only ${name} names no server of fleet.json`);
      }
    }
    if (options.hostKeysPath !== null) {
      let keysText;
      try {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- the operator's own file
        keysText = await readFile(options.hostKeysPath, "utf8");
      } catch {
        throw usage(`cannot read the host-key file ${options.hostKeysPath}`);
      }
      hostKeys = parseHostKeys(keysText, fleet);
    }
    const endpoints = new Set(
      fleet.servers.map((server) => endpointOf(server.connector)),
    );
    for (const endpoint of options.replace) {
      if (!endpoints.has(endpoint)) {
        throw usage(
          `--replace-host-key ${endpoint} is not a host of fleet.json`,
        );
      }
    }
    if (options.mode === "check") {
      printPlan(fleet, hostKeys, options, say);
      return EXIT.ok;
    }
    login = await credentials(options, deps);
    secrets.add(login.password);
    if (login.totp !== null) secrets.add(login.totp);
  } catch (error) {
    return fail(error);
  }

  const dryRun = options.mode === "dry-run";
  const api = apiClient({ fetchImpl: deps.fetch ?? fetch, dryRun, secrets });
  const context = { api, fleet, hostKeys, options, dryRun, say, items: [] };
  let code = EXIT.ok;
  try {
    const user = await api.login(login);
    if (user?.role !== "owner") {
      throw new FleetError(
        `the account signs in as ${String(user?.role)}; the fleet needs the owner`,
        EXIT.precondition,
      );
    }
    if (options.mode === "print-instance-key") {
      const key = await instanceKey(context);
      say(`instance key (${String(key.algorithm)}): ${String(key.publicKey)}`);
      say(`fingerprint: ${String(key.fingerprint)}`);
      return EXIT.ok;
    }
    context.items = await listServers(context);
    const toAdd = fleet.servers.filter(
      (server) => !context.items.some((item) => item.name === server.name),
    ).length;
    await checkPlan(context, toAdd);
    const key = await instanceKey(context);
    say(
      `instance key ${String(key.algorithm)} ${String(key.fingerprint)} (the game hosts' authorized_keys must hold it)`,
    );
    const counts = { created: 0, updated: 0, unchanged: 0 };
    for (const server of fleet.servers) {
      if (options.only.length > 0 && !options.only.includes(server.name))
        continue;
      try {
        const done = await reconcile(server, context);
        say(`${server.slug}: ${done.actions.join(", ")}`);
        if (done.actions[0] === "unchanged") counts.unchanged += 1;
        else if (done.created) counts.created += 1;
        else counts.updated += 1;
      } catch (error) {
        if (!(error instanceof FleetError) || !dryRun) throw error;
        // A dry run reports every conflict, then exits with the first code.
        say(`${server.slug}: conflict: ${String(error.message).slice(0, 300)}`);
        if (code === EXIT.ok) code = error.code;
      }
    }
    const prefix = dryRun ? "fleet (dry run, would be)" : "fleet";
    say(
      `${prefix}: ${String(counts.created)} created, ${String(counts.updated)} updated, ${String(counts.unchanged)} unchanged`,
    );
    return code;
  } catch (error) {
    return fail(error);
  } finally {
    // The owner session the tool opened ends with the run.
    await api.logout().catch(() => undefined);
  }
}
