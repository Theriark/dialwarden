// Common passwords (P10-A L18, ASVS V6.2.4): a new password that is on the
// bundled list (apps/server/data/common-passwords.txt, see docs/licences.md) is refused
// with 422 password_too_common at setup, password change, invitation accept
// and reset; the DEV_SEED owner bootstrap refuses it too. The comparison
// ignores case. The list is read once and checked against its SHA-256, so a
// changed or missing file stops the start instead of letting every password
// through.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ApiError } from "../http/errors.js";

/** The SHA-256 of data/common-passwords.txt as committed (CI checks it). */
export const BLOCKLIST_SHA256 =
  "e66c78ea3f9779d8d49aed6818fd595865ea17ef699a46f6f639e2a5b758ed1c";

export const COMMON_PASSWORDS_FILE = "common-passwords.txt";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The server package's data folder: apps/server/data from src/auth or
 * dist/auth, and /app/data in the image (pnpm deploy ships it, package.json
 * "files").
 */
export const COMMON_PASSWORDS_PATH = join(
  here,
  "..",
  "..",
  "data",
  COMMON_PASSWORDS_FILE,
);

export class CommonPasswordListError extends Error {}

/**
 * The entries of a list text: every non-empty line after the header, which
 * ends with its "# Entries: N" line (an entry may itself start with "#").
 * A list without that line, or with another count, is refused.
 */
export function parseCommonPasswords(text: string): Set<string> {
  const lines = text.split("\n");
  const end = lines.findIndex((line) => line.startsWith("# Entries: "));
  if (end === -1) throw new CommonPasswordListError("no # Entries: line");
  const entries = new Set<string>();
  for (const line of lines.slice(end + 1)) {
    if (line !== "") entries.add(line);
  }
  const declared = Number(lines.at(end)?.slice("# Entries: ".length));
  if (declared !== entries.size) {
    throw new CommonPasswordListError(
      `declares ${String(declared)} entries, holds ${String(entries.size)}`,
    );
  }
  return entries;
}

let loaded: Set<string> | null = null;

/**
 * Reads and checks the list; throws CommonPasswordListError when it is
 * missing or changed. The shipped list (the default path) is read once.
 */
export function loadCommonPasswords(
  path: string = COMMON_PASSWORDS_PATH,
): Set<string> {
  const shipped = path === COMMON_PASSWORDS_PATH;
  if (shipped && loaded !== null) return loaded;
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a fixed path next to the code
  if (!existsSync(path)) {
    throw new CommonPasswordListError(`${path} not found`);
  }
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- found above
  const bytes = readFileSync(path);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== BLOCKLIST_SHA256) {
    throw new CommonPasswordListError(
      `${path}: SHA-256 ${sha256}, expected ${BLOCKLIST_SHA256}`,
    );
  }
  const entries = parseCommonPasswords(bytes.toString("utf8"));
  if (shipped) loaded = entries;
  return entries;
}

/** Whether a password is on the list, whatever its case. */
export function isCommonPassword(password: string): boolean {
  return loadCommonPasswords().has(password.toLowerCase());
}

/** Refuses a listed password with 422 password_too_common. */
export function refuseCommonPassword(password: string): void {
  if (isCommonPassword(password)) {
    throw new ApiError(422, "password_too_common");
  }
}
