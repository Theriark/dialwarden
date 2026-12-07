// The filter script of the common-password list (L18, Legal's conditions,
// #41 review note): long number runs, and the personal-data guard.
import { describe, expect, it } from "vitest";
import {
  assertNoPersonalData,
  filterEntries,
  hasLongNumberRun,
} from "../../data/build-common-passwords.mjs";

describe("hasLongNumberRun", () => {
  it("keeps a repeated digit and plain sequences, wrapping at 9-0", () => {
    for (const entry of [
      "111111111111",
      "000000000000",
      "999999999abc",
      "123456789012",
      "234567890123",
      "987654321098",
      "210987654321",
      "abc12345678",
    ]) {
      expect(hasLongNumberRun(entry), entry).toBe(false);
    }
  });

  it("flags a phone-like run of 9 or more digits", () => {
    for (const entry of ["call0612345678", "917384650213", "a123456780b"]) {
      expect(hasLongNumberRun(entry), entry).toBe(true);
    }
  });

  it("looks at every run in an entry", () => {
    expect(hasLongNumberRun("111111111x917384650")).toBe(true);
  });
});

describe("filterEntries", () => {
  const source = [
    "Short1",
    "elevenchars",
    "111111111111",
    "QwertyQwerty",
    "qwertyqwerty",
    "someone@example.com",
    "admin:password123",
    "phone0612345678",
    "000000000000",
    "#starts-with-hash",
    "",
  ].join("\r\n");

  it("keeps 12+ characters, lower-cased, unique and sorted", () => {
    expect(filterEntries(source, false)).toEqual([
      "#starts-with-hash",
      "000000000000",
      "111111111111",
      "admin:password123",
      "phone0612345678",
      "qwertyqwerty",
      "someone@example.com",
    ]);
  });

  it("drops personal data under Legal's rules", () => {
    expect(filterEntries(source, true)).toEqual([
      "#starts-with-hash",
      "000000000000",
      "111111111111",
      "qwertyqwerty",
    ]);
  });

  it("fails when an e-mail address or user:pass pair is left", () => {
    for (const leaked of ["someone@example.com", "admin:password123"]) {
      expect(() => assertNoPersonalData(["qwertyqwerty", leaked])).toThrow(
        "1 entries look like personal data",
      );
    }
    expect(() => assertNoPersonalData(["qwertyqwerty"])).not.toThrow();
  });
});
