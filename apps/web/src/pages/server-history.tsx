// The history timeline (screen 6 of dev-work-plan P5): the signature visual
// of Dialwarden — a vertical timeline of change sets, each a row of chips
// with the author, the time and the outside-edit marker, and one click puts
// the files back (POST /api/v1/snapshots/:id/restore, contract C5). On Free
// the five most recent versions are visible; the older ones are kept and
// visible on Paid.
import { packFileName } from "../lib/file-name";
import type { Setting } from "@dialwarden/packs-schema";
import { ValueWordsProvider } from "../lib/value-words";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import {
  Clock,
  Download,
  FileWarning,
  History,
  RotateCcw,
  Square,
  Undo2,
  CalendarClock,
  Layers,
  X,
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from "react";
import { SHELL_ADAPTERS, type PackFile } from "@dialwarden/packs-schema";
import { restoreSnapshot, runHook, withdrawChangeSet } from "../api/changes";
import { ApiError } from "../api/client";
import { errorMessage } from "../api/errors";
import {
  historyQuery,
  hooksQuery,
  p4keys,
  p6keys,
  pendingQuery,
  serverQuery,
  settingsMetaQuery,
} from "../api/queries";
import type {
  Cause,
  ChangeSet,
  ChangeSetStatus,
  HistoryEntry as Entry,
  HistorySnapshot,
  ServerAccess,
} from "../api/schema";
import {
  readGrantOnly,
  RESTORE_ROLES,
  SHELL_RESTORE_ROLES,
  useCanRestore,
  useCanRunHooks,
  useSessionUser,
} from "../api/session";
import { PageHeader } from "../components/layout/page-header";
import { ChangeChip } from "../components/change-chip";
import { DriftCard } from "../components/drift-card";
import { ReadOnlyNotice } from "../components/read-only-notice";
import {
  isServerMissing,
  ServerMissingState,
} from "../components/server-missing";
import { ServerTabs } from "../components/server-tabs";
import { UpgradeHint } from "../components/upgrade-hint";
import { Alert } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { ConfirmDialog } from "../components/ui/dialog";
import { EmptyState, ErrorState, RowsSkeleton } from "../components/ui/states";
import { useToast } from "../components/ui/toast";
import { formatDateTime } from "../lib/format";
import { authorLine } from "../lib/author";
import { causeWords, statusWords } from "../lib/change-words";
import { cn } from "../lib/cn";
import { sourceWord } from "./server-hooks";

const CAUSE_ICONS: Readonly<
  Record<Cause, ComponentType<{ className?: string }>>
> = {
  app: History,
  external: FileWarning,
  rollback: Undo2,
  schedule: CalendarClock,
  schedule_revert: Undo2,
  preset: Layers,
  import: Download,
};

/**
 * The icon of a cause. A cause this build does not know (a newer server)
 * gets the plain history icon instead of crashing the page (Code Reviewer
 * M1 on PR 53: schedule_revert was undefined here before the web knew it).
 */
export function causeIcon(
  cause: string,
): ComponentType<{ className?: string }> {
  return (
    (Object.hasOwn(CAUSE_ICONS, cause)
      ? CAUSE_ICONS[cause as Cause]
      : undefined) ?? History
  );
}

const STATUS_KINDS: Partial<
  Record<ChangeSetStatus, "warning" | "error" | "info" | "neutral" | "pending">
> = {
  pending: "pending",
  conflict: "error",
  failed: "error",
  scheduled: "info",
  reverted: "neutral",
  withdrawn: "neutral",
};

/**
 * The snapshots one click restores: at most one per file, and for an applied
 * change the before snapshot - the write path records before then after per
 * file, so restoring both would write the change right back. Entries with a
 * single snapshot per file (first import, outside edit) keep theirs.
 */
export function snapshotsToRestore(entry: Entry): HistorySnapshot[] {
  const wanted = new Map<string, HistorySnapshot>();
  for (const snapshot of entry.snapshots) {
    const chosen = wanted.get(snapshot.fileId);
    if (chosen === undefined) {
      wanted.set(snapshot.fileId, snapshot);
      continue;
    }
    if (chosen.kind !== "before" && snapshot.kind === "before") {
      wanted.set(snapshot.fileId, snapshot);
    }
  }
  return [...wanted.values()];
}

/**
 * What the restore action of an entry puts back, in words (Gate 2 re-walk):
 * on a change made in Dialwarden the version before the change, on an
 * outside edit or a first import the version the entry recorded.
 */
export function restoreLabel(entry: Entry): string {
  const kinds = new Set(snapshotsToRestore(entry).map((s) => s.kind));
  if (kinds.size === 1 && kinds.has("before")) {
    return "Restore the version before this change";
  }
  if (entry.cause === "external" || kinds.has("external")) {
    return "Restore this edited version";
  }
  if (entry.cause === "import" || kinds.has("import")) {
    return "Restore this first imported version";
  }
  return "Restore this version";
}

/**
 * Whether the signed-in user may restore an entry (P8 live check F1):
 * allowed; read-only for a viewer, who sees no restore control at all (the
 * page says why once); admin-only for an editor on a version that holds a
 * shell-read file, where the control stays visible but off with the reason.
 */
export type RestoreAccess = "allowed" | "read-only" | "admin-only";

export const ADMIN_ONLY_REASON =
  "This version holds a launch or shell file: restoring it needs the owner or an admin.";

/** The ids of the pack files a shell reads (the server's isShellFile rule). */
export function shellFileIds(files: readonly PackFile[]): ReadonlySet<string> {
  return new Set(
    files.filter((file) => SHELL_ADAPTERS.has(file.adapter)).map((f) => f.id),
  );
}

/**
 * The access of one role to one entry, given the shell-read files and the
 * server's own word on this caller's grant (P10-A L22): a read grant reads,
 * whatever the role.
 */
export function restoreAccessOf(
  role: string | null,
  entry: Entry,
  shellFiles: ReadonlySet<string>,
  access?: ServerAccess | undefined,
): RestoreAccess {
  if (role === null || !RESTORE_ROLES.includes(role) || access === "read") {
    return "read-only";
  }
  if (SHELL_RESTORE_ROLES.includes(role)) {
    return "allowed";
  }
  const touchesShell = snapshotsToRestore(entry).some((snapshot) =>
    shellFiles.has(snapshot.fileId),
  );
  return touchesShell ? "admin-only" : "allowed";
}

export function TimelineRow({
  entry,
  last,
  onRestore,
  restoring,
  access = "allowed",
}: {
  entry: Entry;
  last: boolean;
  onRestore: (entry: Entry) => void;
  restoring: boolean;
  access?: RestoreAccess | undefined;
}) {
  const CauseIcon = causeIcon(entry.cause);
  const kind = STATUS_KINDS[entry.status];
  const reasonId = `${entry.changeSetId}-restore-reason`;
  return (
    <li className="relative flex gap-4 pb-8">
      {last ? null : (
        <div
          aria-hidden="true"
          className="absolute top-5 left-[7px] -bottom-2 w-px bg-border"
        />
      )}
      <span
        aria-hidden="true"
        className={cn(
          "relative z-10 mt-1 flex size-[15px] shrink-0 rounded-full border-2",
          entry.cause === "external"
            ? "border-warning bg-warning-soft"
            : "border-primary bg-surface",
        )}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
          <span className="flex items-center gap-1 font-medium text-fg">
            <CauseIcon className="size-3.5 shrink-0" />
            {causeWords(entry.cause)}
          </span>
          <time dateTime={entry.at}>{formatDateTime(entry.at)}</time>
          {authorLine(entry.author) === null ? null : (
            <span>{authorLine(entry.author)}</span>
          )}
          {kind === undefined ? null : (
            <Badge kind={kind}>{statusWords(entry.status)}</Badge>
          )}
        </div>
        <ul className="flex flex-wrap gap-1.5">
          {entry.chips.map((chip, index) => (
            <ChangeChip key={`${entry.changeSetId}-${index}`} chip={chip} />
          ))}
        </ul>
        {entry.status === "withdrawn" ? (
          <p className="text-xs text-fg-muted">
            {entry.withdrawnBy === undefined || entry.withdrawnBy === null
              ? "Pending change withdrawn before it was written"
              : `Pending change withdrawn by ${entry.withdrawnBy}`}
          </p>
        ) : entry.snapshots.length === 0 ? (
          <p className="text-xs text-fg-muted">
            Nothing to restore for this entry
          </p>
        ) : access === "read-only" ? null : (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Button
              loading={restoring}
              disabled={access === "admin-only"}
              aria-describedby={access === "admin-only" ? reasonId : undefined}
              title={access === "admin-only" ? ADMIN_ONLY_REASON : undefined}
              icon={<RotateCcw className="size-4" aria-hidden="true" />}
              onClick={() => {
                onRestore(entry);
              }}
            >
              {restoreLabel(entry)}
            </Button>
            {access === "admin-only" ? (
              <span id={reasonId} className="text-xs text-fg-muted">
                {ADMIN_ONLY_REASON}
              </span>
            ) : null}
          </div>
        )}
      </div>
    </li>
  );
}

/**
 * The plain sentence for a restore that put secrets back (P10-A L9): the
 * server counts the secret settings set to a value other than the live one.
 */
export function secretsRestoredWords(count: number): string {
  return count === 1
    ? "This restore put back 1 secret setting to an earlier value."
    : `This restore put back ${count} secret settings to an earlier value.`;
}

/**
 * The pending list (dev-work-plan P6-C step 3): the change sets of this
 * server waiting for it to stop, oldest first, from GET pending (contract
 * C5), with the stop hook at hand when one can run it.
 */
export function PendingList({
  slug,
  access,
  fileName = (fileId) => fileId,
}: {
  slug: string;
  /** The server's word on this caller's grant; a read grant runs nothing. */
  access?: ServerAccess | undefined;
  /** A file's name ("server.cfg"), not its pack id (Gate 2 H1-b). */
  fileName?: ((fileId: string) => string) | undefined;
}) {
  const pending = useQuery(pendingQuery(slug));
  const hooks = useQuery(hooksQuery(slug));
  const canRun = useCanRunHooks() && access !== "read";
  const client = useQueryClient();
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  // DIAL-27: a pending change can be dropped before it is written, by the
  // owner, an admin or an editor with write access to this server.
  const canWithdraw = useCanRestore() && access !== "read";
  const [withdrawing, setWithdrawing] = useState<string | null>(null);

  const withdraw = useMutation({
    mutationFn: (id: string) => withdrawChangeSet(id),
    onSuccess: () => {
      toast.push({
        kind: "success",
        title: "Pending change withdrawn",
        description:
          "Nothing was written. History keeps the change as withdrawn.",
      });
    },
    onError: (error) => {
      toast.push({
        kind: "error",
        title: "The pending change was not withdrawn",
        description: errorMessage(error),
      });
    },
    onSettled: () => {
      setWithdrawing(null);
      void client.invalidateQueries({ queryKey: p6keys.pending(slug) });
      void client.invalidateQueries({ queryKey: p6keys.status(slug) });
      void client.invalidateQueries({ queryKey: p4keys.history(slug) });
      void client.invalidateQueries({ queryKey: p4keys.settings(slug) });
      void client.invalidateQueries({ queryKey: ["activity"] });
    },
  });

  const stop = useMutation({
    mutationFn: () => runHook(slug, "stop"),
    onSuccess: (answer) => {
      const flushed = answer.flushed ?? 0;
      toast.push({
        kind: "success",
        title: answer.stopped === true ? "Server stopped" : "Stop sent",
        description:
          answer.stopped === true
            ? `${flushed} pending ${flushed === 1 ? "change was" : "changes were"} written.`
            : "The probe did not see the server stopped within the wait; the pending changes are written at the next check that does.",
      });
    },
    onError: (error) => {
      toast.push({
        kind: "error",
        title: "The stop hook did not run",
        description: errorMessage(error),
      });
    },
    onSettled: () => {
      setConfirming(false);
      void client.invalidateQueries({ queryKey: p6keys.pending(slug) });
      void client.invalidateQueries({ queryKey: p6keys.status(slug) });
      void client.invalidateQueries({ queryKey: p4keys.history(slug) });
      void client.invalidateQueries({ queryKey: p4keys.settings(slug) });
      void client.invalidateQueries({ queryKey: ["activity"] });
    },
  });

  if (pending.isPending) {
    return <RowsSkeleton rows={2} />;
  }
  if (pending.isError) {
    return (
      <ErrorState
        message="The pending changes could not be loaded."
        onRetry={() => {
          void pending.refetch();
        }}
      />
    );
  }
  const items = pending.data.items;
  if (items.length === 0) {
    return null;
  }
  const stopSource = hooks.data?.available.stop ?? null;
  return (
    <Card
      title="Waiting for the server to stop"
      description="The game reads these files when it starts, so each change is written once the server is seen stopped, oldest first."
      aside={
        <Badge kind="pending">
          {items.length} pending {items.length === 1 ? "change" : "changes"}
        </Badge>
      }
    >
      <ol className="flex flex-col divide-y divide-border">
        {items.map((item) => (
          <li key={item.id} className="flex flex-col gap-2 py-3 first:pt-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
              <span className="flex items-center gap-1 font-medium text-fg">
                <Clock className="size-3.5 shrink-0" aria-hidden="true" />
                Saved as pending
              </span>
              <time dateTime={item.createdAt}>
                {formatDateTime(item.createdAt)}
              </time>
              {authorLine(item.author) === null ? null : (
                <span>{authorLine(item.author)}</span>
              )}
            </div>
            <ul className="flex flex-wrap gap-1.5">
              {item.diff.semantic.map((chip, index) => (
                <ChangeChip key={`${item.id}-${index}`} chip={chip} />
              ))}
              {item.diff.semantic.length === 0
                ? item.diff.text.map((part) => (
                    <li
                      key={part.fileId}
                      className="inline-flex items-center rounded-full border border-info/40 bg-info-soft px-2 py-0.5 text-xs font-medium text-info"
                    >
                      {fileName(part.fileId)}: text edited
                    </li>
                  ))
                : null}
            </ul>
            {canWithdraw ? (
              <div>
                <Button
                  size="md"
                  variant="ghost"
                  icon={<X className="size-4" aria-hidden="true" />}
                  loading={withdraw.isPending && withdraw.variables === item.id}
                  onClick={() => {
                    setWithdrawing(item.id);
                  }}
                >
                  Withdraw
                </Button>
              </div>
            ) : null}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm text-fg-muted">
          {stopSource === null
            ? "No hook can stop this server from here: stop it the way you always do, and the next status check writes the changes."
            : `The stop hook runs through the ${sourceWord(stopSource)} client and writes the changes once the server is down.`}
        </span>
        {stopSource !== null ? (
          <Button
            variant="primary"
            disabled={!canRun}
            loading={stop.isPending}
            icon={<Square className="size-4" aria-hidden="true" />}
            title={
              canRun
                ? undefined
                : access === "read"
                  ? "Running a hook needs write access to this server"
                  : "Running a hook needs the editor role"
            }
            onClick={() => {
              setConfirming(true);
            }}
          >
            Stop the server now
          </Button>
        ) : null}
      </div>
      <ConfirmDialog
        open={withdrawing !== null}
        onOpenChange={(open) => {
          if (!open) setWithdrawing(null);
        }}
        title="Withdraw this pending change?"
        description="It is not written when the server stops. History keeps it as withdrawn."
        confirmLabel="Withdraw"
        destructive
        loading={withdraw.isPending}
        onConfirm={() => {
          if (withdrawing !== null) withdraw.mutate(withdrawing);
        }}
      />
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Stop the server now?"
        description="Players are disconnected. The pending changes are written once the probe sees the server stopped, and the start hook runs again when one asked for it."
        confirmLabel="Stop the server"
        destructive
        loading={stop.isPending}
        onConfirm={() => {
          stop.mutate();
        }}
      />
    </Card>
  );
}

export function ServerHistoryPage() {
  const params = useParams({ strict: false }) as { slug: string };
  const slug = params.slug;
  const server = useQuery(serverQuery(slug));
  const history = useQuery(historyQuery(slug));
  const client = useQueryClient();
  const toast = useToast();
  const user = useSessionUser();
  // The role, then the server's word on the grant (P10-A L22).
  const access = server.data?.access;
  const canRestore = useCanRestore() && access !== "read";
  const grantOnly = readGrantOnly(user, access);
  // The pack's file list tells which snapshots hold a shell-read file; while
  // it is unknown (loading, or a failed read) the server's own check answers
  // a click, and the toast says why (live check F2).
  const packId = server.data?.packId;
  const meta = useQuery({
    ...settingsMetaQuery(packId ?? ""),
    enabled: packId !== undefined,
  });
  const shellFiles = useMemo(
    () => shellFileIds((meta.data?.files ?? []) as PackFile[]),
    [meta.data],
  );
  const [restoringId, setRestoringId] = useState<string | null>(null);
  // Stays on the page until dismissed or the next restore: a toast alone
  // is gone before anyone acts on it.
  const [secretsBack, setSecretsBack] = useState(0);
  // The click happens far down the timeline; the notice sits above it, so
  // it is brought into view (on a phone it is off screen otherwise).
  const secretsNotice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (secretsBack > 0) {
      secretsNotice.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [secretsBack]);

  const restore = useMutation({
    mutationFn: async (entry: Entry) => {
      // One click puts every file back to this version: one restore per
      // file, of its before snapshot. The first answer that does not end
      // applied stops the loop - conflict and failed also come back with
      // HTTP 200, and a partial restore must not claim success. A request
      // that throws part way (a 4xx, a 5xx, a lost connection) is kept as
      // the failure, so what earlier files wrote - secrets included - is
      // still told (P10-A L9, review L1).
      let last: ChangeSet | null = null;
      let written = 0;
      let secrets = 0;
      let failure: unknown = null;
      // A file that already holds this version answers 422 no_change and
      // records nothing (Gate 2 N8): not a failure, just nothing to write.
      let unchanged = 0;
      for (const snapshot of snapshotsToRestore(entry)) {
        try {
          last = await restoreSnapshot(snapshot.id);
        } catch (error) {
          if (error instanceof ApiError && error.code === "no_change") {
            unchanged += 1;
            continue;
          }
          failure = error;
          break;
        }
        if (last.status !== "applied" && last.status !== "pending") {
          break;
        }
        // Only a file that was written (or waits to be) put a secret back:
        // the server counts before it writes, so a conflict's count is
        // not a secret restored (Test Engineer T4).
        secrets += last.secretsRestored ?? 0;
        written += 1;
      }
      return { last, written, secrets, failure, unchanged };
    },
    onMutate: (entry) => {
      setRestoringId(entry.changeSetId);
      setSecretsBack(0);
    },
    onSettled: () => {
      setRestoringId(null);
      void client.invalidateQueries({ queryKey: p4keys.history(slug) });
      void client.invalidateQueries({ queryKey: p4keys.settings(slug) });
      void client.invalidateQueries({ queryKey: p4keys.servers });
    },
    onSuccess: ({ last, written, secrets, failure, unchanged }) => {
      setSecretsBack(secrets);
      if (failure === null && written === 0 && unchanged > 0) {
        toast.push({
          kind: "info",
          title: "This version is already in the file",
          description:
            unchanged === 1
              ? "The file already holds these values; nothing was written."
              : "The files already hold these values; nothing was written.",
        });
        return;
      }
      const secretNote = secrets > 0 ? ` ${secretsRestoredWords(secrets)}` : "";
      // The toast tells the truth about the files: pending means nothing
      // is written yet (the save dialog says the same), and a failure after
      // an earlier file applied says so instead of claiming nothing moved.
      if (failure !== null) {
        toast.push({
          kind: "error",
          title:
            written === 0
              ? "The version was not restored"
              : "The version was only partly restored",
          description:
            written === 0
              ? errorMessage(failure)
              : `${written} ${written === 1 ? "file holds" : "files hold"} the older values; the next one did not. ${errorMessage(failure)}${secretNote}`,
        });
        return;
      }
      if (last === null || last.status === "applied") {
        toast.push({
          kind: "success",
          title: "Version restored",
          description: `The files hold the older values again.${secretNote}`,
        });
        return;
      }
      if (last.status === "pending") {
        toast.push({
          kind: "success",
          title: "Restore saved as pending",
          description: `The older values are written when the server is stopped next.${secretNote}`,
        });
        return;
      }
      const reason =
        last.status === "conflict"
          ? "The file changed outside Dialwarden. Restore the newest version again from the timeline."
          : (last.error?.message ?? "The server could not write the files.");
      toast.push({
        kind: "error",
        title:
          written === 0
            ? "The version was not restored"
            : "The version was only partly restored",
        description:
          written === 0
            ? reason
            : `${written} ${written === 1 ? "file holds" : "files hold"} the older values; the next one did not. ${reason}${secretNote}`,
      });
    },
    onError: (error) => {
      toast.push({
        kind: "error",
        title: "The version was not restored",
        description: errorMessage(error),
      });
    },
  });

  if (server.isPending || history.isPending) {
    return (
      <>
        <PageHeader title="History" description="Loading the timeline…" />
        <RowsSkeleton rows={4} />
      </>
    );
  }

  if (isServerMissing(server.error) || isServerMissing(history.error)) {
    return <ServerMissingState />;
  }

  if (server.isError) {
    return (
      <ErrorState
        message="This server could not be loaded."
        onRetry={() => {
          void server.refetch();
        }}
      />
    );
  }

  const entries = history.data?.entries ?? [];
  const visibleLimit = history.data?.visibleLimit ?? null;
  const hiddenCount = history.data?.hiddenCount ?? 0;

  return (
    <ValueWordsProvider settings={meta.data?.settings as Setting[] | undefined}>
      <PageHeader
        title={`${server.data.name} history`}
        description="Every change of this server, newest first. A change made in Dialwarden can be undone by restoring the version before it; an outside edit or a first import restores the version it recorded."
      />
      <ServerTabs slug={slug} current="history" />
      {canRestore ? null : (
        <ReadOnlyNotice
          role={user?.role ?? "viewer"}
          reads="this history"
          writes="restores a version"
          grant={grantOnly}
          className="mb-4"
        />
      )}
      {secretsBack > 0 ? (
        <div ref={secretsNotice} className="scroll-mt-20">
          <Alert
            kind="warning"
            title={secretsRestoredWords(secretsBack)}
            className="mb-6"
            action={
              <Button
                size="md"
                variant="ghost"
                onClick={() => {
                  setSecretsBack(0);
                }}
              >
                Dismiss
              </Button>
            }
          >
            A password or key now holds an older value than before. Anyone or
            anything that signs in with the newer one needs the older one again,
            or change it once more.
          </Alert>
        </div>
      ) : null}
      <div className="mb-6 empty:hidden">
        <PendingList
          slug={slug}
          access={access}
          fileName={(fileId) =>
            packFileName(
              (meta.data?.files ?? []) as PackFile[],
              server.data?.os ?? undefined,
              fileId,
            )
          }
        />
      </div>
      <div className="mb-6">
        <DriftCard slug={slug} />
      </div>
      {history.isError ? (
        <ErrorState
          message="The history could not be loaded."
          onRetry={() => {
            void history.refetch();
          }}
        />
      ) : entries.length === 0 ? (
        <EmptyState
          icon={<History className="size-6" aria-hidden="true" />}
          title="No changes yet"
          description="The first edit, the first import or the first outside edit appears here."
        />
      ) : (
        <div className="flex flex-col gap-6">
          <ol className="flex flex-col">
            {entries.map((entry, index) => (
              <TimelineRow
                key={entry.changeSetId}
                entry={entry}
                last={index === entries.length - 1}
                onRestore={(item) => {
                  restore.mutate(item);
                }}
                restoring={restoringId === entry.changeSetId}
                access={restoreAccessOf(
                  user?.role ?? null,
                  entry,
                  shellFiles,
                  access,
                )}
              />
            ))}
          </ol>
          {visibleLimit !== null && hiddenCount > 0 ? (
            <div className="flex flex-col gap-3">
              <Alert kind="info">
                {hiddenCount} older{" "}
                {hiddenCount === 1 ? "version is" : "versions are"} kept and
                visible on the Paid plan.
              </Alert>
              <UpgradeHint
                body={{
                  error: "payment_required",
                  plan: "free",
                  limit: "historyVisible",
                  max: visibleLimit,
                }}
              />
            </div>
          ) : null}
        </div>
      )}
    </ValueWordsProvider>
  );
}
