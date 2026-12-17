import { describe, expect, it } from "vitest";
import {
  accountLabel,
  countOf,
  daysUntil,
  describeSchedule,
  formatBytes,
  formatDate,
  formatDateTime,
  initials,
  osWords,
} from "./format";
import { everyWords } from "../components/drift-card";
import { reviewWords } from "../components/bulk-apply-wizard";
import { summaryWords } from "../pages/reports";
import { revertAfterWords } from "../pages/schedules";
import { retentionWords } from "../pages/settings/privacy";

describe("format helpers", () => {
  it("formats sizes with a unit", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KiB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MiB");
    // Gate 2 N24: the same bytes read the same everywhere, in KiB.
    expect(formatBytes(917504)).toBe("896.0 KiB");
    expect(formatBytes(-1)).toBe("—");
    expect(formatBytes(Number.NaN)).toBe("—");
  });

  it("stops at terabytes and keeps the number past that", () => {
    expect(formatBytes(3 * 1024 ** 4)).toBe("3.0 TiB");
    expect(formatBytes(2048 * 1024 ** 4)).toBe("2048.0 TiB");
  });

  it("formats dates in Europe/Lisbon and tolerates bad input", () => {
    expect(formatDateTime("2026-11-21T18:30:00Z")).toBe("21 Nov 2026, 18:30");
    expect(formatDate("2026-12-31")).toBe("31 Dec 2026");
    expect(formatDate(null)).toBe("—");
    expect(formatDateTime("")).toBe("—");
    expect(formatDateTime("not a date")).toBe("not a date");
  });

  it("follows the Lisbon clock across midnight and summer time", () => {
    expect(formatDateTime("2026-11-21T23:59:00Z")).toBe("21 Nov 2026, 23:59");
    expect(formatDateTime("2026-07-01T23:30:00Z")).toBe("2 Jul 2026, 00:30");
    expect(formatDate("2026-07-01T23:30:00Z")).toBe("2 Jul 2026");
    expect(formatDate("2026-01-01")).toBe("1 Jan 2026");
  });

  it("counts the days until the end of a date", () => {
    const now = new Date("2026-11-21T12:00:00Z");
    expect(daysUntil("2026-12-21", now)).toBe(31);
    expect(daysUntil("2026-11-21", now)).toBe(1);
    expect(daysUntil("2026-11-01", now)).toBeLessThan(0);
    expect(daysUntil("not a date", now)).toBe(0);
  });

  it("builds initials and describes the backup schedule", () => {
    expect(initials("Ada Lovelace")).toBe("AL");
    expect(initials("owner")).toBe("O");
    expect(initials("  ")).toBe("?");
    // Letters and digits only (live check F5): a bracket never shows.
    expect(initials("admin (seed)")).toBe("AS");
    expect(initials("(seed)")).toBe("S");
    expect(initials("Player 2")).toBe("P2");
    expect(initials("Éva Ørsted")).toBe("ÉØ");
    expect(initials("***")).toBe("?");
    expect(describeSchedule("30 3 * * *", "Europe/Lisbon")).toBe(
      "Every day at 03:30 (Europe/Lisbon)",
    );
    expect(describeSchedule("*/15 * * * *", "UTC")).toBe(
      "On the schedule */15 * * * * (UTC)",
    );
  });

  it("names the signed-in person by e-mail when the name is empty", () => {
    expect(accountLabel({ name: "", email: "a@example.test" })).toBe(
      "a@example.test",
    );
    expect(accountLabel({ name: "  ", email: "a@example.test" })).toBe(
      "a@example.test",
    );
    expect(accountLabel({ name: "Ann Lee", email: "a@example.test" })).toBe(
      "Ann Lee",
    );
  });
});

// Re-walk F8 and the Test Engineer on PR 69: a count with its noun, and the
// sentences that use it.
describe("countOf", () => {
  it("names a count in the singular only for exactly 1", () => {
    expect(countOf(0, "server")).toBe("0 servers");
    expect(countOf(1, "server")).toBe("1 server");
    expect(countOf(2, "server")).toBe("2 servers");
    expect(countOf(1, "change set")).toBe("1 change set");
    expect(countOf(2, "entry", "entries")).toBe("2 entries");
  });

  it("words an operating system", () => {
    expect(osWords("linux")).toBe("Linux");
    expect(osWords("windows")).toBe("Windows");
  });

  it("counts in each sentence that uses it", () => {
    expect(everyWords(1)).toBe("every 1 minute");
    expect(everyWords(15)).toBe("every 15 minutes");
    expect(revertAfterWords(1)).toBe("1 minute after each run");
    expect(revertAfterWords(90)).toBe("90 minutes after each run");
    expect(retentionWords(1)).toMatch(/^Rows older than 1 day are removed/);
    expect(retentionWords(30)).toMatch(/^Rows older than 30 days are removed/);
    expect(retentionWords(null)).toBe("Every row is kept.");
    const report = (entryCount: number, servers: number) =>
      summaryWords({
        entryCount,
        truncated: false,
        servers: Array.from({ length: servers }, (_, index) => ({
          id: `s${index}`,
          name: `S${index}`,
        })),
        from: null,
        to: null,
      } as unknown as Parameters<typeof summaryWords>[0]);
    expect(report(1, 1)).toBe("1 change set on 1 server");
    expect(report(2, 3)).toBe("2 change sets on 3 servers");
    expect(reviewWords(1, 2)).toBe("1 of 2 servers has a change set ready.");
    expect(reviewWords(2, 3)).toBe("2 of 3 servers have a change set ready.");
    expect(reviewWords(1, 1)).toBe("The server has a change set ready.");
    expect(reviewWords(0, 1)).toBe("The server has no change set ready.");
  });
});
