#!/usr/bin/env node
// The release key check (dev-work-plan P10-C): Promote - Stage runs it on the
// commit it promotes, in the dry run and the real run, before any write. It
// fails while the production key slot (packages/entitlement/keys/production.pub)
// is missing, unparsable or still the placeholder, so no candidate reaches
// Stage without the production public key (people dependency 5).
//
// A slot passes when it holds exactly one Ed25519 public key in SPKI PEM form,
// read with the same rule as parseSlot in packages/entitlement/src/keys.ts
// (lines starting with # are comments), no private key block, and a comment
// that names the SHA-256 of the key's SPKI DER encoding (keyFingerprint).
//
// Usage: node tools/check-release-keys/src/check-release-keys.mjs [SLOT_FILE]
// The default slot file is packages/entitlement/keys/production.pub under the
// working folder. Exit 0 on a real key, 1 when the slot fails, 2 on usage.
/* eslint-disable security/detect-non-literal-fs-filename -- the slot path given on the command line */
import { createHash, createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_SLOT = "packages/entitlement/keys/production.pub";

// The same block parseSlot accepts (keys.ts), every occurrence.
const PEM_BLOCKS =
  /-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\s]+-----END PUBLIC KEY-----/g;
// The private key rule of tools/licence/src/check-bundle.mjs.
const PRIVATE_BLOCK = /-----BEGIN (?:[A-Z0-9]+ PRIVATE|PRIVATE) KEY-----/;
const FINGERPRINT_COMMENT = /^\s*#.*\b([0-9a-f]{64})\b/;

/**
 * Checks the text of a production key slot. Returns { ok: true, fingerprint }
 * for a real key, or { ok: false, reason } naming why the slot fails.
 */
export function checkSlotText(text) {
  if (PRIVATE_BLOCK.test(text)) {
    return { ok: false, reason: "the slot holds a private key block" };
  }
  const lines = text.split(/\r?\n/);
  const body = lines
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
  const blocks = body.match(PEM_BLOCKS) ?? [];
  if (blocks.length === 0) {
    return body.trim() === ""
      ? {
          ok: false,
          reason:
            "the slot is still the placeholder (comments only, no public key)",
        }
      : {
          ok: false,
          reason: "the slot holds text that is not a public key block",
        };
  }
  if (blocks.length > 1) {
    return { ok: false, reason: "the slot holds more than one key block" };
  }
  let key;
  try {
    key = createPublicKey({ key: blocks[0], format: "pem" });
  } catch {
    return { ok: false, reason: "the public key block does not parse" };
  }
  if (key.asymmetricKeyType !== "ed25519") {
    return { ok: false, reason: "the slot holds a key that is not Ed25519" };
  }
  const fingerprint = createHash("sha256")
    .update(key.export({ format: "der", type: "spki" }))
    .digest("hex");
  const named = lines
    .map((line) => FINGERPRINT_COMMENT.exec(line)?.[1])
    .filter((value) => value !== undefined);
  if (!named.includes(fingerprint)) {
    return {
      ok: false,
      reason: `no comment names the key's SPKI SHA-256 fingerprint ${fingerprint}`,
    };
  }
  return { ok: true, fingerprint };
}

/** Reads and checks one slot file; a missing or unreadable file fails. */
export function checkSlotFile(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return {
      ok: false,
      reason: `the slot file cannot be read (${error.code ?? error.message})`,
    };
  }
  return checkSlotText(text);
}

export function main(args, io = process) {
  if (args.length > 1) {
    io.stderr.write("usage: check-release-keys [SLOT_FILE]\n");
    return 2;
  }
  const path = args[0] ?? DEFAULT_SLOT;
  const result = checkSlotFile(path);
  if (!result.ok) {
    io.stderr.write(
      `check-release-keys: ${path}: ${result.reason}. The production public key (people dependency 5) must be committed before a release candidate is promoted.\n`,
    );
    return 1;
  }
  io.stdout.write(
    `check-release-keys: ${path} holds the Ed25519 production public key, SPKI SHA-256 ${result.fingerprint}\n`,
  );
  return 0;
}

const invoked = process.argv[1] === undefined ? "" : resolve(process.argv[1]);
if (invoked === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
