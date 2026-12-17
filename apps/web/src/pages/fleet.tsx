// The fleet wall (screen 1 of dev-work-plan P5): one card per server with our
// neutral game glyph, the status chip from the probe (P6-C, contract C7), the
// plan state, the drift badge from the server's history and from the P9
// background check, the pending badge from the status answer and the last
// change with its author. The strip on top counts the servers, the drift
// alerts and the schedule runs due this week (P9, Paid; zero on Free).
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  CalendarClock,
  History,
  Lock,
  Plus,
  Radar,
  Server,
  TriangleAlert,
} from "lucide-react";
import type { ReactNode } from "react";
import {
  driftQuery,
  entitlementQuery,
  historyQuery,
  schedulesQuery,
  serverStatusQuery,
  serversQuery,
} from "../api/queries";
import type {
  Drift,
  History as ServerHistory,
  Schedule,
  Server as ServerData,
  ServerStatus,
} from "../api/schema";
import { useCanUseRaw, useIsOwner } from "../api/session";
import { dueWithinWeek } from "./schedules";
import { GameGlyph } from "../components/game-glyph";
import { PageHeader } from "../components/layout/page-header";
import { PendingBadge } from "../components/pending-badge";
import { StatusChip } from "../components/status-chip";
import { Badge } from "../components/ui/badge";
import { CardSkeleton, EmptyState, ErrorState } from "../components/ui/states";
import { formatDateTime, osWords } from "../lib/format";

const STAT_ICON = "size-5 shrink-0";

function StatTile({
  icon,
  label,
  value,
  caption,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  caption: string;
}) {
  return (
    <div className="flex flex-col gap-1 rounded-card border border-border bg-surface p-4 shadow-card">
      <span className="flex items-center gap-2 text-xs font-medium tracking-wide text-fg-muted uppercase">
        {icon}
        {label}
      </span>
      <span className="font-heading text-3xl font-semibold text-fg">
        {value}
      </span>
      <span className="text-xs text-fg-muted">{caption}</span>
    </div>
  );
}

/** What the fleet wall needs to know about one server's history. */
export interface ServerPulse {
  readonly drift: boolean;
  readonly pending: boolean;
  readonly lastChange: string;
}

/**
 * Reads drift, pending and the last change out of a history answer. The
 * background check (P9) also raises the drift flag while its last result is
 * drift, so a card warns even when a later app change tops the timeline.
 */
export function pulseOf(
  history: ServerHistory | undefined,
  check?: Drift | undefined,
): ServerPulse {
  const [latest] = history?.entries ?? [];
  if (latest === undefined) {
    return {
      drift: check?.lastResult === "drift",
      pending: false,
      lastChange: "No changes yet",
    };
  }
  const at = formatDateTime(latest.at);
  const drift = latest.cause === "external" || check?.lastResult === "drift";
  const pending = latest.status === "pending";
  let lastChange: string;
  switch (latest.cause) {
    case "external":
      lastChange = `${at} — edited outside Dialwarden`;
      break;
    case "rollback":
      lastChange = `${at} — rolled back by ${latest.author}`;
      break;
    case "import":
      lastChange = `${at} — imported by ${latest.author}`;
      break;
    // Every line names its cause, as History does (re-walk F13: an app
    // change and a scheduled revert both read "09:17 by Owner"). A revert
    // runs as the schedule's author, so it names the schedule, not a person.
    case "schedule":
      lastChange = `${at} — scheduled change by ${latest.author}`;
      break;
    case "schedule_revert":
      lastChange = `${at} — scheduled change reverted`;
      break;
    case "preset":
      lastChange = `${at} — preset applied by ${latest.author}`;
      break;
    default:
      lastChange = `${at} — changed by ${latest.author}`;
  }
  return { drift, pending, lastChange };
}

/** What the card knows about one server's probe answer. */
export interface CardStatus {
  readonly status: ServerStatus | undefined;
  readonly loading: boolean;
  readonly error: unknown;
}

function ServerCard({
  server,
  pulse,
  probe,
  canRaw,
}: {
  server: ServerData;
  pulse: ServerPulse;
  probe: CardStatus;
  canRaw: boolean;
}) {
  // The status answer counts the pending change sets exactly; until it
  // arrives the latest history entry says whether one waits.
  const pendingCount = probe.status?.pending ?? (pulse.pending ? 1 : 0);
  return (
    <article className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4 shadow-card sm:p-5">
      {/* The status chips sit in the badge row below, not beside the name:
          next to it they squeezed the name to one letter per line at 768
          (P10-E walk F1) and cut it to one line at 1440 and 390 (F2). */}
      <div className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span
            aria-hidden="true"
            className="flex size-11 shrink-0 items-center justify-center rounded-card bg-accent-soft text-primary"
          >
            <GameGlyph packId={server.packId} className="size-6" />
          </span>
          <div className="flex min-w-0 flex-col">
            {/* Two lines before an ellipsis: three columns at 1440 cut
                "Demo Project Zomboid" short (phase-report-07 F-P7-3). */}
            <h2
              title={server.name}
              className="line-clamp-2 font-heading text-lg leading-tight font-semibold break-words text-fg"
            >
              <Link
                to="/servers/$slug/settings"
                params={{ slug: server.id }}
                className="text-fg hover:text-primary"
              >
                {server.name}
              </Link>
            </h2>
            <p className="text-xs break-words text-fg-muted">
              {server.displayName} · {osWords(server.os)}
            </p>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusChip
          status={probe.status}
          loading={probe.loading}
          error={probe.error}
          simulated={server.demo}
        />
        {server.editable ? null : (
          <Badge kind="neutral" icon={<Lock className="size-3.5" />}>
            Read-only on Free
          </Badge>
        )}
        {pulse.drift ? (
          <Link
            to="/servers/$slug/history"
            params={{ slug: server.id }}
            title="Files changed outside Dialwarden; the history holds the entry"
            className="inline-flex rounded-full"
          >
            <Badge kind="warning" icon={<TriangleAlert className="size-3.5" />}>
              Drift
            </Badge>
          </Link>
        ) : null}
        <PendingBadge count={pendingCount} slug={server.id} />
      </div>
      {server.editable ? null : (
        <p className="text-xs text-fg-muted">
          The Free plan edits three servers.{" "}
          <Link
            to="/settings/plan"
            className="font-medium text-primary hover:underline"
          >
            Choose which three
          </Link>
          .
        </p>
      )}
      <p className="text-xs text-fg-muted">Last change: {pulse.lastChange}</p>
      <div className="mt-auto flex flex-wrap gap-2 pt-1">
        <Link
          to="/servers/$slug/settings"
          params={{ slug: server.id }}
          className="inline-flex h-8 items-center gap-2 rounded-control border border-transparent bg-primary px-3 text-sm font-medium text-primary-fg transition-colors duration-150 hover:opacity-90"
        >
          {server.access === "read" ? "View settings" : "Edit settings"}
        </Link>
        <Link
          to="/servers/$slug/history"
          params={{ slug: server.id }}
          className="inline-flex h-8 items-center gap-2 rounded-control border border-border-strong bg-surface px-3 text-sm font-medium text-fg transition-colors duration-150 hover:bg-accent-soft"
        >
          <History className="size-4" aria-hidden="true" />
          History
        </Link>
        {canRaw ? (
          <Link
            to="/servers/$slug/raw"
            params={{ slug: server.id }}
            className="inline-flex h-8 items-center gap-2 rounded-control border border-border-strong bg-surface px-3 text-sm font-medium text-fg transition-colors duration-150 hover:bg-accent-soft"
          >
            Raw files
          </Link>
        ) : null}
      </div>
    </article>
  );
}

/** The schedules with a run or a revert due within a week of now. */
export function dueThisWeek(
  schedules: readonly Schedule[] | undefined,
  now = Date.now(),
): number {
  return (schedules ?? []).filter((schedule) => dueWithinWeek(schedule, now))
    .length;
}

/**
 * The caption of the Servers tile (P9 live check L11): the plan and what it
 * allows, never "50 on Free" on a Paid instance.
 */
export function serversCaption(
  paid: boolean,
  limit: number | null | undefined,
  running: number,
  stopped: number,
): string {
  const plan = paid
    ? limit === null
      ? "Paid plan: no server limit"
      : `Paid plan: up to ${limit ?? 50} servers`
    : `Free plan: ${limit ?? 3} editable servers`;
  return `${plan} · ${running} running, ${stopped} stopped`;
}

export function FleetPage() {
  const servers = useQuery(serversQuery());
  const entitlement = useQuery(entitlementQuery());
  const isOwner = useIsOwner();
  const canRaw = useCanUseRaw();
  const items = servers.data?.items ?? [];
  const histories = useQueries({
    queries: items.map((server) => historyQuery(server.id)),
  });
  const statuses = useQueries({
    queries: items.map((server) => serverStatusQuery(server.id)),
  });
  // Paid answers; on Free both are 402 and the wall shows no check and no
  // scheduled run, which is the truth of that plan.
  const paid = entitlement.data?.plan === "paid";
  const checks = useQuery({ ...driftQuery(), enabled: paid });
  const schedules = useQuery({ ...schedulesQuery(), enabled: paid });
  const checkOf = (id: string): Drift | undefined =>
    checks.data?.items.find((item) => item.serverId === id);

  if (servers.isPending) {
    return (
      <>
        <PageHeader title="Fleet" description="Loading your servers…" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <CardSkeleton />
          <CardSkeleton />
          <CardSkeleton />
        </div>
      </>
    );
  }

  if (servers.isError) {
    return (
      <>
        <PageHeader
          title="Fleet"
          description="Your game servers, their settings and their state."
        />
        <ErrorState
          message="The server list could not be loaded."
          onRetry={() => {
            void servers.refetch();
          }}
        />
      </>
    );
  }

  const driftCount = items.filter((server, index) => {
    // eslint-disable-next-line security/detect-object-injection -- a positional index into the parallel history queries
    const history = histories[index]?.data;
    return pulseOf(history, checkOf(server.id)).drift;
  }).length;
  const scheduledThisWeek = dueThisWeek(schedules.data?.items);
  const runningCount = statuses.filter(
    (query) => query.data?.state === "running",
  ).length;
  const stoppedCount = statuses.filter(
    (query) => query.data?.state === "stopped",
  ).length;

  if (items.length === 0) {
    return (
      <>
        <PageHeader
          title="Fleet"
          description="Your game servers, their settings and their state."
        />
        <EmptyState
          icon={<Server className="size-6" aria-hidden="true" />}
          title="No servers yet"
          description={
            isOwner
              ? "Add your first game server to edit its settings safely: Dialwarden reads the files, shows the typed editor and keeps every change reversible."
              : "No game server is set up yet. Ask the owner to add the first one."
          }
          action={
            isOwner ? (
              <Link
                to="/servers/new"
                className="inline-flex h-10 items-center gap-2 rounded-control border border-transparent bg-primary px-4 text-base font-medium text-primary-fg transition-colors duration-150 hover:opacity-90"
              >
                <Plus className="size-4" aria-hidden="true" />
                Add server
              </Link>
            ) : undefined
          }
        />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Fleet"
        description="Your game servers, their settings and their state."
        actions={
          isOwner ? (
            <Link
              to="/servers/new"
              className="inline-flex h-8 items-center gap-2 rounded-control border border-transparent bg-primary px-3 text-sm font-medium text-primary-fg transition-colors duration-150 hover:opacity-90"
            >
              <Plus className="size-4" aria-hidden="true" />
              Add server
            </Link>
          ) : undefined
        }
      />
      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <StatTile
          icon={<Server className={STAT_ICON} aria-hidden="true" />}
          label="Servers"
          value={String(items.length)}
          caption={serversCaption(
            paid,
            entitlement.data?.limits.servers,
            runningCount,
            stoppedCount,
          )}
        />
        <StatTile
          icon={<Radar className={STAT_ICON} aria-hidden="true" />}
          label="Drift alerts"
          value={String(driftCount)}
          caption="Servers whose files changed outside Dialwarden"
        />
        <StatTile
          icon={<CalendarClock className={STAT_ICON} aria-hidden="true" />}
          label="Scheduled this week"
          value={String(scheduledThisWeek)}
          caption={
            paid
              ? "Schedule runs due in the next seven days"
              : "Scheduled changes are part of the Paid plan"
          }
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((server, index) => {
          // eslint-disable-next-line security/detect-object-injection -- a positional index into the parallel history queries
          const pulse = pulseOf(histories[index]?.data, checkOf(server.id));
          // eslint-disable-next-line security/detect-object-injection -- a positional index into the parallel status queries
          const status = statuses[index];
          return (
            <ServerCard
              key={server.id}
              server={server}
              pulse={pulse}
              probe={{
                status: status?.data,
                loading: status?.isPending ?? true,
                error: status?.error ?? undefined,
              }}
              canRaw={canRaw}
            />
          );
        })}
      </div>
    </>
  );
}
