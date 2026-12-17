// The words of a change set's cause and status, one list for every screen
// that shows them: History and the report's print view (Gate 2
// N18: the report showed the raw "app", "external", "applied" where History
// had words; N23: a schedule's revert has its own cause, schedule_revert).
import type { ChangeSetStatus } from "../api/schema";

export const CAUSE_WORDS: ReadonlyMap<string, string> = new Map([
  ["app", "Changed in Dialwarden"],
  ["external", "Edited outside Dialwarden"],
  ["rollback", "Rollback"],
  ["schedule", "Scheduled change"],
  ["schedule_revert", "Scheduled change reverted"],
  ["preset", "Preset applied"],
  ["import", "First import"],
]);

/**
 * A cause in words. One this build does not know (a newer server) reads
 * "Change" rather than a raw code, so a new cause never shows unworded.
 */
export function causeWords(cause: string): string {
  return CAUSE_WORDS.get(cause) ?? "Change";
}

/** A change set's status in words. */
export function statusWords(status: ChangeSetStatus | string): string {
  switch (status) {
    case "pending":
      return "Waiting for the server to stop";
    case "conflict":
      return "Ended in a conflict";
    case "failed":
      return "Save failed";
    case "scheduled":
      return "Scheduled";
    case "reverted":
      return "Undone by a rollback";
    case "withdrawn":
      return "Withdrawn before it was written";
    case "draft":
      return "Draft";
    default:
      return "Applied";
  }
}
