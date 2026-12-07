// Builds apps/server/data/common-passwords.txt (P10-A L18) from a SecLists file, so the
// shipped list can be reproduced. Usage:
//
//   node apps/server/data/build-common-passwords.mjs <list> <source file>
//
// <list> is one of the keys of SOURCES; the source file is that list from
// SecLists at the pinned commit (its SHA-256 is checked first). The output
// keeps entries of 12 or more characters, lower-cased, without duplicates,
// sorted, under a header with the notice (see docs/licences.md). For the
// 1M list Legal's extra conditions apply: an entry with "@" or ":" is
// dropped, and so is one with a run of 9 or more digits unless the run is
// one repeated digit or an ascending or descending sequence; the build fails
// if an e-mail address or user:pass pair is left.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const COMMIT = "c205c36a445bff37f8e58a9ec829105cd4975c58";
export const MIN_LENGTH = 12;

export const SOURCES = new Map(
  Object.entries({
    "100k": {
      path: "Passwords/Common-Credentials/xato-net-10-million-passwords-100000.txt",
      sha256:
        "1472aafa2561df5e3293aee252aee3ca660c12b399a283cf808bb01b39be388b",
      personalDataRules: false,
    },
    "1m": {
      path: "Passwords/Common-Credentials/xato-net-10-million-passwords-1000000.txt",
      sha256:
        "424a3e03a17df0a2bc2b3ca749d81b04e79d59cb7aeec8876a5a3f308d0caf51",
      personalDataRules: true,
    },
  }),
);

/** A run of 9+ digits that is not one digit repeated or a plain sequence. */
export function hasLongNumberRun(entry) {
  for (const match of entry.matchAll(/[0-9]{9,}/g)) {
    const digits = Array.from(match[0], Number);
    let same = true;
    let up = true;
    let down = true;
    for (const [i, digit] of digits.entries()) {
      if (i === 0) continue;
      const step = (digit - (digits.at(i - 1) ?? digit) + 10) % 10;
      if (step !== 0) same = false;
      if (step !== 1) up = false;
      if (step !== 9) down = false;
    }
    if (!same && !up && !down) return true;
  }
  return false;
}

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;

/**
 * Legal's last guard: fails when an entry still looks like an e-mail
 * address or a user:pass pair (the drop rules should have removed them).
 */
export function assertNoPersonalData(entries) {
  const leaked = entries.filter((e) => EMAIL.test(e) || e.includes(":"));
  if (leaked.length > 0) {
    throw new Error(`${leaked.length} entries look like personal data`);
  }
}

/** The filtered entries of a source text, sorted. */
export function filterEntries(text, personalDataRules) {
  const kept = new Set();
  for (const raw of text.split("\n")) {
    const entry = raw.replace(/\r$/, "");
    if ([...entry].length < MIN_LENGTH) continue;
    if (personalDataRules) {
      if (entry.includes("@") || entry.includes(":")) continue;
      if (hasLongNumberRun(entry)) continue;
    }
    kept.add(entry.toLowerCase());
  }
  const entries = [...kept].sort();
  if (personalDataRules) assertNoPersonalData(entries);
  return entries;
}

export function render(list, entries) {
  const source = SOURCES.get(list);
  const rules = source.personalDataRules
    ? ", lower-cased, duplicates removed, and entries that could contain personal data (emails, user:password pairs, long number runs) removed"
    : ", lower-cased, duplicates removed";
  const header = [
    "# Dialwarden common-password list (P10-A L18). Do not edit: rebuild with",
    `#   node apps/server/data/build-common-passwords.mjs ${list} <source file>`,
    "#",
    `# Derived from ${source.path} in SecLists`,
    `# (https://github.com/danielmiessler/SecLists), commit ${COMMIT}.`,
    '# The original data comes from Mark Burnett\'s "Ten Million Passwords"',
    "# dataset (xato.net, 2015). Modified by Theriark: kept only entries of",
    `# ${MIN_LENGTH} or more characters${rules}. Used only to reject weak`,
    "# passwords offline. SecLists: MIT License, Copyright (c) 2018 Daniel",
    "# Miessler; the full licence text is in THIRD_PARTY_NOTICES (in the",
    "# image: /app/THIRD_PARTY_NOTICES).",
    "#",
    `# Entries: ${entries.length}`,
  ];
  return `${[...header, ...entries].join("\n")}\n`;
}

function main(argv) {
  const [list, file] = argv;
  const source = SOURCES.get(list ?? "");
  if (source === undefined || file === undefined) {
    console.error(
      `usage: node apps/server/data/build-common-passwords.mjs <${[...SOURCES.keys()].join("|")}> <source file>`,
    );
    return 2;
  }
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the source file given on the command line
  const bytes = readFileSync(file);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== source.sha256) {
    console.error(`${file}: SHA-256 ${sha256}, expected ${source.sha256}`);
    return 1;
  }
  const entries = filterEntries(
    bytes.toString("utf8"),
    source.personalDataRules,
  );
  const target = join(
    dirname(fileURLToPath(import.meta.url)),
    "common-passwords.txt",
  );
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- common-passwords.txt next to this script
  writeFileSync(target, render(list, entries));
  console.log(
    `common-passwords: ${entries.length} entries from the ${list} list`,
  );
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
