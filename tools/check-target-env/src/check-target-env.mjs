#!/usr/bin/env node
// The target environment check (AppSec finding G1.7): before a deploy or a
// release, Promote - Stage and Release read the environment variable NAMES of
// the target Dokploy application and refuse when Development-only settings of
// deploy/dokploy.json are there. A fixed seeded owner password on Production
// would be a takeover.
//
// Values are never printed, logged, stored or returned. The parser keeps the
// names and one boolean, DEMO_SEED == true (the app's own test, config.ts,
// after removing quotes and ignoring case, so a stricter match). Error
// messages name a variable or a line number, never a value or the Dokploy
// answer. Under GitHub Actions every value of 8 characters or more is masked
// (::add-mask::) as a second guard; shorter ones are not secret-shaped and
// masking them would blank common words such as "true" in the job log.
//
// What fails, by scope:
// - production (release.yml): DEV_SEED_OWNER_EMAIL, DEV_SEED_OWNER_PASSWORD,
//   DEMO_SEED=true and DIALWARDEN_LICENCE. DIALWARDEN_LICENCE is the env name
//   deploy/dokploy.json gave the `dev_licence` kind; Dokploy shows only the
//   name, so the name is what is matched.
// - stage (promote-stage.yml) and development: DEV_SEED_OWNER_EMAIL,
//   DEV_SEED_OWNER_PASSWORD and DEMO_SEED=true. Ruben's rule (9 Dec):
//   Development and Stage are production preparation, so no demo servers and
//   no seeded owner. DIALWARDEN_LICENCE stays allowed there, because a
//   customer licence may be set through the environment.
//
// Fail closed: a Dokploy read error, an answer that is not JSON, an empty or
// missing env, a line that is not NAME=VALUE, or an answer for another
// application id all fail; the check never passes without having read names.
//
// Usage:
//   check-target-env.mjs --scope stage|production|development --application-id ID
//       reads DOKPLOY_URL, DOKPLOY_API_KEY, CF_ACCESS_CLIENT_ID and
//       CF_ACCESS_CLIENT_SECRET from the environment (the existing stage
//       environment secrets) and reads application.one.
//   check-target-env.mjs --scope stage|production|development --fixture FILE
//       checks a NAME=VALUE file instead of a live target.
//   check-target-env.mjs --self-test
//       runs the committed fixtures: dirty ones must fail with the expected
//       names, clean ones must pass. The dry runs use it without a target.
// Exit 0 clean, 1 refused or unreadable, 2 usage.
/* eslint-disable security/detect-non-literal-fs-filename -- the fixture path given on the command line */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SCOPES = {
  production: {
    names: [
      "DEV_SEED_OWNER_EMAIL",
      "DEV_SEED_OWNER_PASSWORD",
      "DIALWARDEN_LICENCE",
    ],
    demoSeed: false,
  },
  // DIALWARDEN_LICENCE is allowed on Stage and Development (above).
  stage: {
    names: ["DEV_SEED_OWNER_EMAIL", "DEV_SEED_OWNER_PASSWORD"],
    demoSeed: false,
  },
  development: {
    names: ["DEV_SEED_OWNER_EMAIL", "DEV_SEED_OWNER_PASSWORD"],
    demoSeed: false,
  },
};

/** The rules of a scope name, or undefined for an unknown one. */
function scopeRules(scope) {
  return new Map(Object.entries(SCOPES)).get(scope);
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MASK_MIN_LENGTH = 8;

/** An error whose message never carries a value. */
export class EnvCheckError extends Error {}

/**
 * Parses NAME=VALUE lines. Returns { names, demoSeedTrue } and hands every
 * value to onValue (masking) without keeping it. Blank lines and # comments
 * are skipped, `export ` is allowed, and a double- or single-quoted value may
 * span lines. Anything else throws, naming the line number only.
 */
export function parseEnvNames(text, onValue = () => {}) {
  if (typeof text !== "string" || text.trim() === "") {
    throw new EnvCheckError("the environment is empty or missing");
  }
  const lines = text.split(/\r?\n/);
  const names = new Set();
  let demoSeedTrue = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines.at(index) ?? "").trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    const at = line.indexOf("=");
    const name = (at < 0 ? line : line.slice(0, at))
      .replace(/^export\s+/, "")
      .trim();
    if (at < 0 || !NAME.test(name)) {
      throw new EnvCheckError(`line ${index + 1} is not NAME=VALUE`);
    }
    let value = line.slice(at + 1).trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && !closes(value, quote)) {
      const start = index + 1;
      const parts = [value];
      while (!closes(parts.join("\n"), quote)) {
        index += 1;
        if (index >= lines.length) {
          throw new EnvCheckError(
            `line ${start} opens a quote that never closes`,
          );
        }
        parts.push(lines.at(index) ?? "");
      }
      value = parts.join("\n").trim();
    }
    if (quote === '"' || quote === "'") {
      value = value.slice(1, value.lastIndexOf(quote));
    }
    if (name === "DEMO_SEED" && value.trim().toLowerCase() === "true") {
      demoSeedTrue = true;
    }
    onValue(value);
    names.add(name);
  }
  if (names.size === 0) {
    throw new EnvCheckError("the environment holds no variable");
  }
  return { names: [...names].sort(), demoSeedTrue };
}

function closes(value, quote) {
  return value.length > 1 && value.indexOf(quote, 1) > 0;
}

/** The offending entries for a scope, as display strings (names only). */
export function offending(parsed, scope) {
  const rules = scopeRules(scope);
  if (rules === undefined) {
    throw new EnvCheckError(`unknown scope ${scope}`);
  }
  const found = rules.names.filter((name) => parsed.names.includes(name));
  if (!rules.demoSeed && parsed.demoSeedTrue) {
    found.push("DEMO_SEED=true");
  }
  return found;
}

/** Checks env text for a scope: { ok, offending, count }. */
export function checkEnvText(text, scope, onValue) {
  const parsed = parseEnvNames(text, onValue);
  const found = offending(parsed, scope);
  return {
    ok: found.length === 0,
    offending: found,
    count: parsed.names.length,
  };
}

/** A masker for GitHub Actions; a no-op elsewhere. */
export function actionsMasker(io = process, env = process.env) {
  if (env.GITHUB_ACTIONS !== "true") {
    return () => {};
  }
  return (value) => {
    for (const part of value.split(/\r?\n/)) {
      if (part.trim().length >= MASK_MIN_LENGTH) {
        io.stdout.write(`::add-mask::${part.trim()}\n`);
      }
    }
  };
}

/**
 * Reads the env text of a Dokploy application (application.one, read only).
 * Fails closed; no message carries the answer body.
 */
export async function readDokployEnv(
  applicationId,
  env = process.env,
  fetchImpl = fetch,
) {
  for (const required of [
    "DOKPLOY_URL",
    "DOKPLOY_API_KEY",
    "CF_ACCESS_CLIENT_ID",
    "CF_ACCESS_CLIENT_SECRET",
  ]) {
    // eslint-disable-next-line security/detect-object-injection -- a fixed variable name
    if (!env[required]) {
      throw new EnvCheckError(`${required} is missing`);
    }
  }
  const url = new URL(
    `${env.DOKPLOY_URL.replace(/\/+$/, "")}/api/application.one`,
  );
  url.searchParams.set("applicationId", applicationId);
  const headers = {
    "CF-Access-Client-Id": env.CF_ACCESS_CLIENT_ID,
    "CF-Access-Client-Secret": env.CF_ACCESS_CLIENT_SECRET,
    "x-api-key": env.DOKPLOY_API_KEY,
  };
  let response;
  for (let attempt = 1; ; attempt += 1) {
    try {
      response = await fetchImpl(url, {
        headers,
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      response = undefined;
    }
    if (response !== undefined && response.status < 500) {
      break;
    }
    if (attempt >= 3) {
      throw new EnvCheckError(
        `the Dokploy read failed (${response === undefined ? "no answer" : `HTTP ${response.status}`})`,
      );
    }
    await new Promise((done) => setTimeout(done, 2_000 * attempt));
  }
  if (!response.ok) {
    throw new EnvCheckError(
      `the Dokploy read failed (HTTP ${response.status})`,
    );
  }
  let body;
  try {
    body = await response.json();
  } catch {
    throw new EnvCheckError("the Dokploy answer is not JSON");
  }
  if (
    body === null ||
    typeof body !== "object" ||
    body.applicationId !== applicationId
  ) {
    throw new EnvCheckError("the Dokploy answer is not this application");
  }
  if (typeof body.env !== "string") {
    throw new EnvCheckError("the Dokploy answer has no env");
  }
  return body.env;
}

const FIXTURES = new URL("../fixtures/", import.meta.url);

/** Committed fixtures and what each scope must say about them. */
export const SELF_TEST = [
  { file: "clean-production.env", scope: "production", expect: [] },
  { file: "clean-stage.env", scope: "stage", expect: [] },
  { file: "clean-stage.env", scope: "development", expect: [] },
  {
    file: "clean-stage.env",
    scope: "production",
    expect: ["DIALWARDEN_LICENCE"],
  },
  { file: "dirty-demo-seed.env", scope: "stage", expect: ["DEMO_SEED=true"] },
  {
    file: "dirty-demo-seed.env",
    scope: "development",
    expect: ["DEMO_SEED=true"],
  },
  {
    file: "dirty-demo-seed.env",
    scope: "production",
    expect: ["DIALWARDEN_LICENCE", "DEMO_SEED=true"],
  },
  {
    file: "dirty-seed-owner.env",
    scope: "stage",
    expect: ["DEV_SEED_OWNER_EMAIL", "DEV_SEED_OWNER_PASSWORD"],
  },
  {
    file: "dirty-seed-owner.env",
    scope: "development",
    expect: ["DEV_SEED_OWNER_EMAIL", "DEV_SEED_OWNER_PASSWORD"],
  },
  {
    file: "dirty-seed-owner.env",
    scope: "production",
    expect: ["DEV_SEED_OWNER_EMAIL", "DEV_SEED_OWNER_PASSWORD"],
  },
  {
    file: "dirty-development.env",
    scope: "stage",
    expect: [
      "DEV_SEED_OWNER_EMAIL",
      "DEV_SEED_OWNER_PASSWORD",
      "DEMO_SEED=true",
    ],
  },
  {
    file: "dirty-development.env",
    scope: "development",
    expect: [
      "DEV_SEED_OWNER_EMAIL",
      "DEV_SEED_OWNER_PASSWORD",
      "DEMO_SEED=true",
    ],
  },
  {
    file: "dirty-development.env",
    scope: "production",
    expect: [
      "DEV_SEED_OWNER_EMAIL",
      "DEV_SEED_OWNER_PASSWORD",
      "DIALWARDEN_LICENCE",
      "DEMO_SEED=true",
    ],
  },
];

function report(io, label, scope, result) {
  if (result.ok) {
    io.stdout.write(
      `check-target-env: ${label}: ${result.count} variable names read; no refused setting for ${scope}\n`,
    );
    return 0;
  }
  for (const entry of result.offending) {
    io.stdout.write(
      `::error::G1.7: ${label} carries ${entry}, a setting that must not be on ${scope}. Remove it from the target application before deploying.\n`,
    );
  }
  io.stderr.write(
    `check-target-env: ${label}: refused for ${scope}: ${result.offending.join(", ")}\n`,
  );
  return 1;
}

/**
 * Runs fixtures against their expected results (the committed SELF_TEST by
 * default); exit 1 with a ::error:: line when any result differs.
 */
export function selfTest(io, items = SELF_TEST) {
  let failures = 0;
  for (const item of items) {
    const text = readFileSync(new URL(item.file, FIXTURES), "utf8");
    const got = checkEnvText(text, item.scope).offending;
    const same = JSON.stringify(got) === JSON.stringify(item.expect);
    io.stdout.write(
      `check-target-env self-test: ${item.file} as ${item.scope}: ${got.length === 0 ? "passes" : `fails on ${got.join(", ")}`}${same ? "" : ` (expected ${item.expect.join(", ") || "a pass"})`}\n`,
    );
    if (!same) {
      failures += 1;
    }
  }
  if (failures > 0) {
    io.stdout.write(
      `::error::G1.7 self-test: ${failures} fixture result(s) differ\n`,
    );
    return 1;
  }
  io.stdout.write(
    "check-target-env self-test: dirty fixtures fail, clean fixtures pass\n",
  );
  return 0;
}

export async function main(
  args,
  io = process,
  env = process.env,
  fetchImpl = fetch,
) {
  const option = (name) => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 ? args[at + 1] : undefined;
  };
  if (args.includes("--self-test")) {
    return selfTest(io);
  }
  const scope = option("scope");
  const fixture = option("fixture");
  const applicationId = option("application-id");
  if (
    scopeRules(scope) === undefined ||
    (fixture === undefined) === (applicationId === undefined)
  ) {
    io.stderr.write(
      "usage: check-target-env --scope stage|production|development (--application-id ID | --fixture FILE) | --self-test\n",
    );
    return 2;
  }
  try {
    if (fixture !== undefined) {
      const text = readFileSync(fixture, "utf8");
      return report(io, `fixture ${fixture}`, scope, checkEnvText(text, scope));
    }
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(applicationId)) {
      throw new EnvCheckError("the application id is not a Dokploy id");
    }
    const text = await readDokployEnv(applicationId, env, fetchImpl);
    const result = checkEnvText(text, scope, actionsMasker(io, env));
    return report(io, `Dokploy application ${applicationId}`, scope, result);
  } catch (error) {
    // Only our own messages, which carry no value, are shown.
    const reason =
      error instanceof EnvCheckError
        ? error.message
        : "the environment could not be read";
    io.stdout.write(
      `::error::G1.7: ${reason}; the target environment was not checked, so this run stops\n`,
    );
    io.stderr.write(`check-target-env: ${reason}\n`);
    return 1;
  }
}

const invoked = process.argv[1] === undefined ? "" : resolve(process.argv[1]);
if (invoked === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
