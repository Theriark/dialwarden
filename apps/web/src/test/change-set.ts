// A draft change set whose only diff is a text diff of one file, for the page
// tests of the save dialog's file heading (Gate 2 H1-b, #59 T2).
import type { ChangeSet } from "../api/schema";

export function textDraft(
  serverId: string,
  fileId: string,
  cause: ChangeSet["cause"] = "app",
): ChangeSet {
  return {
    id: "cs-text",
    serverId,
    status: "draft",
    cause,
    author: "Owner",
    createdAt: "2026-12-09T12:00:00Z",
    updatedAt: "2026-12-09T12:00:00Z",
    appliedAt: null,
    restoreOf: null,
    diff: {
      semantic: [],
      text: [
        {
          fileId,
          unifiedDiff: ["@@ -1 +1 @@", "-a=1", "+a=2"].join("\n"),
        },
      ],
    },
    lint: [],
    conflict: null,
    error: null,
  };
}

/** The status and hooks answers the save dialog reads for a server. */
export function dialogWorld(slug: string, method: string, path: string) {
  if (method === "GET" && path === `/api/v1/servers/${slug}/hooks`) {
    return {
      status: 200,
      body: {
        packId: "testpack",
        hooksSupported: [],
        hook: null,
        probes: [],
        available: { save: null, stop: null, start: null, restart: null },
        updatedAt: null,
        updatedBy: null,
      },
    };
  }
  return undefined;
}
