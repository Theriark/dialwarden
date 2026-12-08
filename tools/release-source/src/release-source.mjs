#!/usr/bin/env node
// Which immutable digest Release checks (release.yml, step "Read what Stage
// runs"). Release ships exactly what Stage runs. A dry run before the first
// promotion would always stop there, because Stage runs nothing yet, so a dry
// run (and only a dry run) takes the digest Development runs as a stand-in
// when Stage is genuinely empty, and says so loudly. Every later step of
// release.yml checks the stand-in exactly as it checks a Stage digest; only
// the writes, which a dry run never makes, are left out.
//
// The rules:
// - Stage runs <image>@sha256:<64 hex>: that digest, in both modes.
// - Stage runs anything else that is not empty (a tag, another image): fails,
//   in both modes. The stand-in is never a way around a wrong Stage.
// - Stage runs nothing (dockerImage empty or missing), real run: fails with
//   the same message as before.
// - Stage runs nothing, dry run: the Development application must run an
//   immutable <image>@sha256 digest, read the same way Promote - Stage reads
//   it; that digest is the stand-in. Anything else fails.
//
// A Dokploy read error, an answer that is not JSON or an answer for another
// application id fails closed; an error message never carries the answer body
// or a credential.
//
// Usage:
//   release-source.mjs select --dry-run true|false --image IMAGE
//       --stage-application-id ID --dev-application-id ID --out FILE
//     reads DOKPLOY_URL, DOKPLOY_API_KEY, CF_ACCESS_CLIENT_ID and
//     CF_ACCESS_CLIENT_SECRET from the environment (the stage environment
//     secrets) and writes stand_in=true|false and digest=sha256:... to FILE.
//     The Development application is read only for a dry run on an empty Stage.
//   release-source.mjs notice --digest sha256:... --commit SHA [--callout]
//     prints the stand-in ::warning:: once the workflow has read the commit of
//     the Development digest from its revision label; with --callout, prints
//     the same line as a markdown WARNING callout instead, which the summary
//     step writes to the job summary (once).
// Exit 0 selected, 1 refused or unreadable, 2 usage.
/* eslint-disable security/detect-non-literal-fs-filename -- the output path given by the runner */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DIGEST = /^sha256:[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const APPLICATION_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** An error whose message never carries a credential or a Dokploy answer. */
export class SourceError extends Error {}

/** True when an application runs no image at all (empty or missing). */
export function isEmptyImage(running) {
  return running === undefined || running === null || running.trim() === "";
}

/**
 * The digest of `<image>@sha256:<64 hex>`, or a SourceError naming what runs.
 * `who` is "Stage" or "Development".
 */
export function immutableDigest(running, image, who) {
  const shown = typeof running === "string" ? running : "";
  const prefix = `${image}@`;
  const digest = shown.startsWith(prefix) ? shown.slice(prefix.length) : "";
  if (!DIGEST.test(digest)) {
    throw new SourceError(
      `${who} runs '${shown}', not an immutable ${image}@sha256 digest`,
    );
  }
  return digest;
}

/**
 * Picks the digest Release checks. readDevImage is called only for a dry run
 * on an empty Stage. Returns { standIn, digest }.
 */
export async function selectSource({
  dryRun,
  image,
  stageImage,
  readDevImage,
}) {
  if (dryRun !== true && dryRun !== false) {
    throw new SourceError("dry_run must be true or false");
  }
  if (!isEmptyImage(stageImage) || !dryRun) {
    // A real run, or a Stage that runs something: Stage must be immutable.
    return {
      standIn: false,
      digest: immutableDigest(stageImage, image, "Stage"),
    };
  }
  const devImage = await readDevImage();
  if (isEmptyImage(devImage)) {
    throw new SourceError(
      `Stage runs '', and Development runs '' too: the dry run has no immutable ${image}@sha256 digest to check`,
    );
  }
  let digest;
  try {
    digest = immutableDigest(devImage, image, "Development");
  } catch (error) {
    throw new SourceError(
      `Stage runs '', and the dry run cannot stand in for it: ${error.message}`,
    );
  }
  return { standIn: true, digest };
}

/** The stand-in line for the ::warning:: and the job summary. */
export function standInNotice(digest, commit) {
  if (!DIGEST.test(digest ?? "") || !COMMIT.test(commit ?? "")) {
    throw new SourceError(
      "the stand-in notice needs a sha256 digest and a 40-character commit",
    );
  }
  return `Stage is empty; dry run checked the Development digest ${digest} (commit ${commit}) instead; a real release still requires the Stage digest`;
}

/**
 * Reads the image a Dokploy application runs (application.one, read only):
 * the dockerImage string, "" when it runs none. Fails closed.
 */
export async function readDokployImage(
  applicationId,
  env = process.env,
  fetchImpl = fetch,
  pause = (ms) => new Promise((done) => setTimeout(done, ms)),
) {
  if (!APPLICATION_ID.test(applicationId ?? "")) {
    throw new SourceError("the application id is not a Dokploy id");
  }
  for (const required of [
    "DOKPLOY_URL",
    "DOKPLOY_API_KEY",
    "CF_ACCESS_CLIENT_ID",
    "CF_ACCESS_CLIENT_SECRET",
  ]) {
    // eslint-disable-next-line security/detect-object-injection -- a fixed variable name
    if (!env[required]) {
      throw new SourceError(
        `${required} is missing from the stage environment`,
      );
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
      throw new SourceError(
        `the Dokploy read of ${applicationId} failed (${response === undefined ? "no answer" : `HTTP ${response.status}`})`,
      );
    }
    await pause(2_000 * attempt);
  }
  if (!response.ok) {
    throw new SourceError(
      `the Dokploy read of ${applicationId} failed (HTTP ${response.status})`,
    );
  }
  let body;
  try {
    body = await response.json();
  } catch {
    throw new SourceError(
      `the Dokploy answer for ${applicationId} is not JSON`,
    );
  }
  if (
    body === null ||
    typeof body !== "object" ||
    body.applicationId !== applicationId
  ) {
    throw new SourceError(
      `the Dokploy answer is not application ${applicationId}`,
    );
  }
  if (body.dockerImage === undefined || body.dockerImage === null) {
    return "";
  }
  if (typeof body.dockerImage !== "string") {
    throw new SourceError(
      `the Dokploy answer for ${applicationId} has no readable dockerImage`,
    );
  }
  return body.dockerImage;
}

function usage(io) {
  io.stderr.write(
    "usage: release-source select --dry-run true|false --image IMAGE --stage-application-id ID --dev-application-id ID --out FILE\n" +
      "       release-source notice --digest sha256:... --commit SHA [--callout]\n",
  );
  return 2;
}

export async function main(
  args,
  io = process,
  env = process.env,
  fetchImpl = fetch,
  pause = undefined,
) {
  const option = (name) => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const command = args[0];
  try {
    if (command === "notice") {
      const digest = option("digest");
      const commit = option("commit");
      if (digest === undefined || commit === undefined) {
        return usage(io);
      }
      const notice = standInNotice(digest, commit);
      io.stdout.write(
        args.includes("--callout")
          ? `> [!WARNING]\n> **${notice}.**\n`
          : `::warning::${notice}\n`,
      );
      return 0;
    }
    if (command !== "select") {
      return usage(io);
    }
    const dryRunText = option("dry-run");
    const image = option("image");
    const stageId = option("stage-application-id");
    const devId = option("dev-application-id");
    const out = option("out");
    if (
      (dryRunText !== "true" && dryRunText !== "false") ||
      !image ||
      !stageId ||
      !devId ||
      !out
    ) {
      return usage(io);
    }
    const read = (id) => readDokployImage(id, env, fetchImpl, pause);
    const stageImage = await read(stageId);
    const result = await selectSource({
      dryRun: dryRunText === "true",
      image,
      stageImage,
      readDevImage: () => read(devId),
    });
    writeFileSync(out, `stand_in=${result.standIn}\ndigest=${result.digest}\n`);
    io.stdout.write(
      result.standIn
        ? `::warning::Stage is empty; this dry run checks the Development digest ${result.digest} as a stand-in for it\n`
        : `release-source: Stage runs ${image}@${result.digest}\n`,
    );
    return 0;
  } catch (error) {
    // Only our own messages, which carry no credential or answer body.
    const reason =
      error instanceof SourceError
        ? error.message
        : "the release source could not be read";
    io.stdout.write(`::error::${reason}\n`);
    return 1;
  }
}

const invoked = process.argv[1] === undefined ? "" : resolve(process.argv[1]);
if (invoked === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
