// Session helpers shared by the sign-in, setup and shell code.
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { api, ApiError, setCsrf } from "./client";
import { keys, sessionQuery } from "./queries";
import type { ServerAccess, SignedIn, User } from "./schema";

/**
 * Drops every cached answer and mutation but the session itself, so nothing
 * of one account's data survives into the next sign-in (P&RE on Development
 * 3183f7e: the Owner's cached server list made the Editor's fleet ask for
 * four servers it is not granted, eight 404s in the console). Call it where
 * no signed-in page is mounted any more, or a mounted query refetches.
 */
export function dropAccountData(client: QueryClient): void {
  const other = (query: { queryKey: readonly unknown[] }) =>
    query.queryKey[0] !== keys.session[0];
  void client.cancelQueries({ predicate: other });
  client.removeQueries({ predicate: other });
  client.getMutationCache().clear();
}

/**
 * Remembers a fresh sign-in or setup answer as the current session. Every
 * sign-in starts from an empty cache: a previous account's answers (one that
 * signed out, or whose session expired) are dropped first.
 */
export function rememberSession(client: QueryClient, session: SignedIn): void {
  dropAccountData(client);
  setCsrf(session.csrfToken);
  client.setQueryData(keys.session, session);
  void client.invalidateQueries({ queryKey: keys.entitlement });
}

export async function signOut(client: QueryClient): Promise<void> {
  try {
    await api<undefined>("/api/v1/auth/logout", { method: "POST" });
  } catch {
    // The cookie may already be gone; the local state is cleared anyway.
  } finally {
    setCsrf(null);
    client.setQueryData(keys.session, null);
    client.removeQueries({ queryKey: keys.entitlement });
    client.removeQueries({ queryKey: keys.status });
    client.removeQueries({ queryKey: keys.backups });
  }
}

/** True for the answer that says the server session ended. */
export function isSessionEnded(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 401 &&
    error.code === "unauthenticated"
  );
}

/**
 * Drops the local session once the server says it ended. The query client
 * calls this for every query and mutation (app.tsx); the shell then sends the
 * user to sign in again with the current page as the redirect.
 */
export function forgetSession(client: QueryClient): void {
  setCsrf(null);
  client.setQueryData(keys.session, null);
}

/** The signed-in user, or null outside a session. */
export function useSessionUser(): User | null {
  const { data } = useQuery(sessionQuery());
  return data?.user ?? null;
}

export function useIsOwner(): boolean {
  const user = useSessionUser();
  return user?.role === "owner";
}

/**
 * The roles that may write a server at all (settings, launch flags, hook
 * runs, restores, schedules): a viewer only reads. An editor also needs a
 * write grant on that server, which every server answer carries as access
 * (P10-A L22); the server stays the authority and refuses with 403.
 */
export const SERVER_WRITE_ROLES: readonly string[] = [
  "owner",
  "admin",
  "editor",
];

/**
 * Whether this session writes a server: the role allows writes and the
 * server's own answer says write. An answer without the field (an older
 * server) leaves the role to decide, as before.
 */
export function canWriteServer(
  user: User | null,
  access: ServerAccess | undefined,
): boolean {
  if (user === null || !SERVER_WRITE_ROLES.includes(user.role)) {
    return false;
  }
  return access !== "read";
}

/**
 * True when the role would write but the grant on this server says read:
 * the read-only sentence then names the grant, not the role.
 */
export function readGrantOnly(
  user: User | null,
  access: ServerAccess | undefined,
): boolean {
  return (
    user !== null && SERVER_WRITE_ROLES.includes(user.role) && access === "read"
  );
}

/**
 * The roles that read raw files and save raw patches (routes/servers.ts raw
 * read, routes/changes.ts raw patch): the owner and an admin. Since PR 46
 * the raw editor is the only way to change a panel-managed setting.
 */
export const RAW_ROLES: readonly string[] = ["owner", "admin"];

export function useCanUseRaw(): boolean {
  const user = useSessionUser();
  return user !== null && RAW_ROLES.includes(user.role);
}

/** The roles that may set or change a server's hooks (routes/hooks.ts). */
export const HOOK_CONFIG_ROLES: readonly string[] = ["owner", "admin"];

/** The roles that may run a hook action; a viewer only looks. */
export const HOOK_RUN_ROLES: readonly string[] = ["owner", "admin", "editor"];

export function useCanConfigureHooks(): boolean {
  const user = useSessionUser();
  return user !== null && HOOK_CONFIG_ROLES.includes(user.role);
}

export function useCanRunHooks(): boolean {
  const user = useSessionUser();
  return user !== null && HOOK_RUN_ROLES.includes(user.role);
}

/**
 * The roles that may restore a version (routes/changes.ts, a write on the
 * snapshot's server): a viewer holds read grants only and just looks. An
 * editor restores plain files; a shell-read file (launch line, shell
 * variables) is owner and admin only (rnd-decision-p8a Q2).
 */
export const RESTORE_ROLES: readonly string[] = ["owner", "admin", "editor"];

export const SHELL_RESTORE_ROLES: readonly string[] = ["owner", "admin"];

export function useCanRestore(): boolean {
  const user = useSessionUser();
  return user !== null && RESTORE_ROLES.includes(user.role);
}

/**
 * The roles that manage users, read the audit log and set the privacy
 * controls (routes/users.ts, audit.ts, retention.ts). The session carries
 * the effective role, so on the Free fallback a stored admin acts as a
 * viewer here too, as the server does.
 */
export const USER_MANAGER_ROLES: readonly string[] = ["owner", "admin"];

export function useCanManageUsers(): boolean {
  const user = useSessionUser();
  return user !== null && USER_MANAGER_ROLES.includes(user.role);
}

/**
 * Whether an actor may change the role, grants or account of a user with
 * the target role (team/roles.ts canManage): the owner manages everyone but
 * the owner, an admin only editors and viewers.
 */
export function canManageRole(actor: string, target: string): boolean {
  if (target === "owner") return false;
  if (actor === "owner") return true;
  if (actor === "admin") return target === "editor" || target === "viewer";
  return false;
}

/** The roles a user may give to a token or an invitation: at most their own. */
export function rolesBelow(
  actor: string,
): readonly ("admin" | "editor" | "viewer")[] {
  switch (actor) {
    case "owner":
    case "admin":
      return ["admin", "editor", "viewer"];
    case "editor":
      return ["editor", "viewer"];
    default:
      return ["viewer"];
  }
}

/**
 * The second sign-in step challenge, kept in memory only (never in the URL).
 * Reading never clears it, because the page reads it in a state initialiser
 * that StrictMode calls twice; the page clears it when the step ends, expires
 * or is restarted.
 */
let pendingChallenge: string | null = null;

export function setPendingChallenge(value: string | null): void {
  pendingChallenge = value;
}

export function readPendingChallenge(): string | null {
  return pendingChallenge;
}

/**
 * A redirect target after sign-in: a same-origin path only, so the search
 * parameter can never send the browser somewhere else. The browser's own URL
 * parser decides, so characters it drops (tabs, newlines) or treats as a
 * separator (a backslash) cannot turn a path into another origin.
 */
export function safeRedirect(target: string | undefined): string {
  if (target === undefined || !target.startsWith("/")) {
    return "/";
  }
  const origin = window.location.origin;
  let url: URL;
  try {
    url = new URL(target, origin);
  } catch {
    return "/";
  }
  if (url.origin !== origin) {
    return "/";
  }
  return `${url.pathname}${url.search}${url.hash}`;
}
