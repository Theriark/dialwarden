// The signed-in user's own sessions (P10-A X4, GET /api/v1/auth/sessions):
// where the account is signed in, with a sign-out per session and one for
// every other session. Both endings ask for the current password (X4-R); an
// account that signs in through single sign-on sends none and, when its
// sign-in is older than ten minutes, is sent back through the provider.
// Ending this browser's own session drops it here too, and the shell sends
// the tab to the sign-in page.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, LogOut, Monitor, Smartphone } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ApiError } from "../../api/client";
import { errorMessage } from "../../api/errors";
import { oidcStatusQuery, ownSessionsQuery, p8keys } from "../../api/queries";
import type { OwnSession } from "../../api/schema";
import { forgetSession } from "../../api/session";
import {
  endOwnSession,
  oidcStartUrl,
  signOutOtherSessions,
} from "../../api/team";
import { Alert } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { ConfirmDialog } from "../../components/ui/dialog";
import { AccountUsername } from "../../components/account-username";
import { submitOnEnter } from "../../lib/form";
import { PasswordField } from "../../components/ui/field";
import { ErrorState, RowsSkeleton } from "../../components/ui/states";
import { useToast } from "../../components/ui/toast";
import { formatDateTime } from "../../lib/format";

const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/Edg(e|A|iOS)?\//, "Edge"],
  [/OPR\/|Opera/, "Opera"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Safari\//, "Safari"],
  [/curl\//, "curl"],
];

const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/iPhone|iPad|iPod/, "iOS"],
  [/Android/, "Android"],
  [/CrOS/, "ChromeOS"],
  [/Windows/, "Windows"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/Linux/, "Linux"],
];

/**
 * A short name for the browser of a stored user agent ("Firefox on Linux"),
 * or null when it names nothing known. The full text stays on screen too.
 */
export function deviceWords(userAgent: string | null): string | null {
  if (userAgent === null || userAgent.trim() === "") {
    return null;
  }
  const browser = BROWSERS.find(([test]) => test.test(userAgent))?.[1];
  const system = SYSTEMS.find(([test]) => test.test(userAgent))?.[1];
  if (browser !== undefined && system !== undefined) {
    return `${browser} on ${system}`;
  }
  return browser ?? system ?? null;
}

function isPhone(userAgent: string | null): boolean {
  return userAgent !== null && /Mobile|iPhone|Android/.test(userAgent);
}

/** What the dialog ends: one session, or every other one. */
type Ending = { kind: "one"; session: OwnSession } | { kind: "others" };

function SessionRow({
  session,
  onEnd,
}: {
  session: OwnSession;
  onEnd: (session: OwnSession) => void;
}) {
  const name = deviceWords(session.userAgent) ?? "Unknown browser";
  const Icon = isPhone(session.userAgent) ? Smartphone : Monitor;
  return (
    <li className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between">
      <div className="flex min-w-0 gap-3">
        <Icon
          className="mt-0.5 size-5 shrink-0 text-fg-muted"
          aria-hidden="true"
        />
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-fg">{name}</span>
            {session.current ? <Badge kind="success">This device</Badge> : null}
          </div>
          <dl className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-fg-muted">
            <div className="flex gap-1">
              <dt>Signed in</dt>
              <dd className="font-mono text-fg tabular">
                <time dateTime={session.createdAt}>
                  {formatDateTime(session.createdAt)}
                </time>
              </dd>
            </div>
            <div className="flex gap-1">
              <dt>Last active</dt>
              <dd className="font-mono text-fg tabular">
                <time dateTime={session.lastSeenAt}>
                  {formatDateTime(session.lastSeenAt)}
                </time>
              </dd>
            </div>
          </dl>
          <p className="font-mono text-xs break-all text-fg-muted">
            {session.userAgent ?? "The browser sent no user agent."}
          </p>
        </div>
      </div>
      <Button
        className="min-h-11 w-full shrink-0 sm:min-h-0 sm:w-auto"
        icon={<LogOut className="size-4" aria-hidden="true" />}
        aria-label={
          session.current
            ? "Sign out this device"
            : `Sign out ${name}, last active ${formatDateTime(session.lastSeenAt)}`
        }
        onClick={() => {
          onEnd(session);
        }}
      >
        Sign out
      </Button>
    </li>
  );
}

function EndDialog({
  ending,
  sso,
  onClose,
}: {
  ending: Ending | null;
  sso: boolean;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const [password, setPassword] = useState("");
  const end = useMutation({
    mutationFn: async (target: Ending) => {
      if (target.kind === "others") {
        const answer = await signOutOtherSessions(password);
        return { target, ended: answer.ended };
      }
      await endOwnSession(target.session.id, password);
      return { target, ended: 1 };
    },
    onSuccess: ({ target, ended }) => {
      setPassword("");
      if (target.kind === "one" && target.session.current) {
        // The server cleared the cookie: this tab is signed out, and the
        // shell sends it to the sign-in page as for any ended session.
        forgetSession(client);
        return;
      }
      void client.invalidateQueries({ queryKey: p8keys.sessions });
      onClose();
      toast.push({
        kind: "success",
        title:
          target.kind === "others"
            ? ended === 1
              ? "1 other session signed out"
              : `${ended} other sessions signed out`
            : "Session signed out",
      });
    },
    onError: (error) => {
      // Another tab or the idle limit ended it first: the list catches up.
      if (error instanceof ApiError && error.code === "session_not_found") {
        void client.invalidateQueries({ queryKey: p8keys.sessions });
        setPassword("");
        onClose();
        toast.push({ kind: "info", title: "That session had already ended" });
      }
    },
  });
  const code = end.error instanceof ApiError ? end.error.code : null;
  const wrong = code === "invalid_credentials";
  const reauth = code === "reauth_required";
  const close = () => {
    setPassword("");
    end.reset();
    onClose();
  };

  let title = "Sign out every other session?";
  let description =
    "Every browser signed in to this account, except this one, is signed out at once.";
  let confirm = "Sign out others";
  if (ending?.kind === "one" && ending.session.current) {
    title = "Sign out this device?";
    description =
      "This browser is signed out at once and goes to the sign-in page.";
    confirm = "Sign out";
  } else if (ending?.kind === "one") {
    const name = deviceWords(ending.session.userAgent) ?? "This browser";
    title = "Sign out this session?";
    description = `${name}, last active ${formatDateTime(ending.session.lastSeenAt)}, is signed out at once.`;
    confirm = "Sign out";
  }

  let failure: ReactNode = null;
  if (reauth) {
    failure = (
      <Alert kind="warning" title="Sign in again first">
        <p>
          Your single sign-on sign-in is more than ten minutes old. Sign in
          again through your organisation, then sign the session out.
        </p>
        <a
          href={oidcStartUrl("/settings/profile")}
          className="mt-2 inline-flex items-center gap-1.5 font-medium text-primary underline underline-offset-2"
        >
          <KeyRound className="size-4" aria-hidden="true" />
          Sign in with single sign-on
        </a>
      </Alert>
    );
  } else if (end.isError && !wrong && code !== "session_not_found") {
    failure = <Alert kind="error">{errorMessage(end.error)}</Alert>;
  }

  return (
    <ConfirmDialog
      open={ending !== null}
      onOpenChange={(next) => {
        if (!next && !end.isPending) close();
      }}
      title={title}
      description={description}
      confirmLabel={confirm}
      destructive
      loading={end.isPending}
      confirmDisabled={!sso && password === ""}
      onConfirm={() => {
        if (ending !== null) end.mutate(ending);
      }}
    >
      <form
        className="flex flex-col gap-4"
        noValidate
        onKeyDown={submitOnEnter}
        onSubmit={(event) => {
          event.preventDefault();
          if (ending !== null && (sso || password !== "")) end.mutate(ending);
        }}
      >
        {failure}
        <AccountUsername />
        <PasswordField
          id="session-end-password"
          label="Current password"
          autoComplete="current-password"
          help={
            sso
              ? "Your password confirms it is you. Signed in through single sign-on? Leave it empty."
              : "Your password confirms it is you."
          }
          value={password}
          error={wrong ? "The current password is wrong." : undefined}
          disabled={end.isPending}
          onChange={(event) => {
            setPassword(event.target.value);
          }}
        />
      </form>
    </ConfirmDialog>
  );
}

export function SessionsCard() {
  const sessions = useQuery(ownSessionsQuery());
  const oidc = useQuery(oidcStatusQuery());
  const [ending, setEnding] = useState<Ending | null>(null);
  const items = sessions.data?.items ?? [];
  const others = items.filter((item) => !item.current);
  // This device first, then the others as the server orders them (last
  // activity first): in a long list the current one is never hunted for.
  const ordered = [...items.filter((item) => item.current), ...others];

  let body: ReactNode;
  if (sessions.isPending) {
    body = <RowsSkeleton rows={2} />;
  } else if (sessions.isError) {
    body = (
      <ErrorState
        message={errorMessage(sessions.error)}
        onRetry={() => {
          void sessions.refetch();
        }}
        retrying={sessions.isFetching}
      />
    );
  } else {
    body = (
      <ul
        aria-label="Your sessions"
        className="flex flex-col divide-y divide-border"
      >
        {ordered.map((session) => (
          <SessionRow
            key={session.id}
            session={session}
            onEnd={(item) => {
              setEnding({ kind: "one", session: item });
            }}
          />
        ))}
      </ul>
    );
  }

  return (
    <Card
      title="Sessions"
      description="Where this account is signed in. A session ends after 30 minutes without activity, and 12 hours after sign-in at the latest."
      aside={
        <Button
          variant="destructive"
          disabled={others.length === 0}
          icon={<LogOut className="size-4" aria-hidden="true" />}
          onClick={() => {
            setEnding({ kind: "others" });
          }}
        >
          Sign out all other sessions
        </Button>
      }
    >
      {body}
      {sessions.isSuccess && others.length === 0 ? (
        <p className="text-sm text-fg-muted">
          No other session: this browser is the only one signed in.
        </p>
      ) : null}
      <EndDialog
        ending={ending}
        sso={oidc.data?.enabled === true}
        onClose={() => {
          setEnding(null);
        }}
      />
    </Card>
  );
}
