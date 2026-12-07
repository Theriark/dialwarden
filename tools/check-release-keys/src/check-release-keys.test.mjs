// The release key check (dev-work-plan P10-C).
/* eslint-disable security/detect-non-literal-fs-filename -- temporary test folders */
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  keyFingerprint,
  parseSlot,
} from "../../../packages/entitlement/src/keys.ts";
import { checkSlotFile, checkSlotText, main } from "./check-release-keys.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const COMMITTED = join(root, "packages/entitlement/keys/production.pub");
const PRODUCTION_FINGERPRINT =
  "efae2f25c17a305681fbc5a66ad31b94e964920b1ce1db8fb7d0bfacd8f4e61a";
// The placeholder text the slot held until P10-C.
const PLACEHOLDER = `# Production licence key slot (packages/entitlement/src/keys.ts).
# Placeholder: it holds no key, so it verifies nothing. Ruben creates the
# production key pair offline and posts the public key and its fingerprint
# (dev-work-plan people dependency 5); P10-C commits the public key here as one
# SPKI PEM block with the SHA-256 fingerprint of its DER encoding in a comment.
# Never put a private key in this repository.
`;
const folders = [];

afterEach(async () => {
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true });
  }
});

/** A throwaway slot text in the committed layout. */
function slot(type = "ed25519", options = {}) {
  const { publicKey, privateKey } =
    type === "ec"
      ? generateKeyPairSync("ec", { namedCurve: "P-256" })
      : generateKeyPairSync("ed25519");
  const pem = publicKey.export({ format: "pem", type: "spki" }).toString();
  const fingerprint = keyFingerprint(publicKey);
  const comment = options.fingerprint ?? fingerprint;
  return {
    text: `# Production licence key slot.\n# SHA-256 of the SPKI DER encoding:\n#   ${comment}\n${pem}`,
    privatePem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    pem,
    fingerprint,
  };
}

async function file(text) {
  const dir = await mkdtemp(join(tmpdir(), "dialwarden-release-keys-"));
  folders.push(dir);
  const path = join(dir, "production.pub");
  await writeFile(path, text);
  return path;
}

function io() {
  const out = { stdout: "", stderr: "" };
  return {
    out,
    stdout: { write: (text) => (out.stdout += text) },
    stderr: { write: (text) => (out.stderr += text) },
  };
}

describe("check-release-keys", () => {
  it("passes the committed production slot with its fingerprint", async () => {
    const result = checkSlotFile(COMMITTED);
    expect(result).toEqual({ ok: true, fingerprint: PRODUCTION_FINGERPRINT });
    // The same key parseSlot loads into the image.
    const parsed = parseSlot(await readFile(COMMITTED, "utf8"));
    expect(parsed && keyFingerprint(parsed)).toBe(PRODUCTION_FINGERPRINT);
  });

  it("passes a real Ed25519 key with its fingerprint comment", async () => {
    const real = slot();
    const sink = io();
    expect(main([await file(real.text)], sink)).toBe(0);
    expect(sink.out.stdout).toContain(real.fingerprint);
  });

  it("fails the placeholder", async () => {
    const sink = io();
    expect(main([await file(PLACEHOLDER)], sink)).toBe(1);
    expect(sink.out.stderr).toMatch(/still the placeholder/);
    expect(parseSlot(PLACEHOLDER)).toBeNull();
  });

  it("fails an empty file", () => {
    expect(checkSlotText("")).toMatchObject({ ok: false });
  });

  it("fails a missing slot file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dialwarden-release-keys-"));
    folders.push(dir);
    const sink = io();
    expect(main([join(dir, "production.pub")], sink)).toBe(1);
    expect(sink.out.stderr).toMatch(/cannot be read \(ENOENT\)/);
  });

  it("fails text that is not a key", () => {
    expect(checkSlotText("# slot\nnot a key\n")).toEqual({
      ok: false,
      reason: "the slot holds text that is not a public key block",
    });
  });

  it("fails a public key block that does not parse", () => {
    const text = "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n";
    expect(checkSlotText(text)).toEqual({
      ok: false,
      reason: "the public key block does not parse",
    });
  });

  it("fails a key that is not Ed25519", () => {
    expect(checkSlotText(slot("ec").text)).toEqual({
      ok: false,
      reason: "the slot holds a key that is not Ed25519",
    });
  });

  it("fails two key blocks", () => {
    const text = `${slot().text}${slot().pem}`;
    expect(checkSlotText(text).reason).toMatch(/more than one key block/);
  });

  it("fails a private key block, even next to a real public key", () => {
    const real = slot();
    expect(checkSlotText(`${real.text}${real.privatePem}`).reason).toMatch(
      /private key block/,
    );
  });

  it("fails without a comment that names the right fingerprint", () => {
    const wrong = slot("ed25519", { fingerprint: "0".repeat(64) });
    expect(checkSlotText(wrong.text).reason).toMatch(/no comment names/);
    const bare = slot().pem;
    expect(checkSlotText(bare).reason).toMatch(/no comment names/);
  });

  it("refuses more than one argument", () => {
    const sink = io();
    expect(main(["a", "b"], sink)).toBe(2);
  });
});
