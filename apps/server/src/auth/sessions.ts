// Sessions (dev-work-plan P1-A step 3). The cookie carries a random 256-bit
// session value, signed with SESSION_SECRET (HttpOnly, SameSite=Strict, Secure
// behind https). The database keeps only its SHA-256, so a database copy holds
// no usable session. Each session has its own CSRF token, which every state
// changing request must send back in the X-CSRF-Token header.
//
// Lifetime (L14, ASVS L2 V3.3, Ruben 7 Dec): a session ends after 30 minutes
// without a real request, and 12 hours after sign-in whatever the activity.
// A request with X-Dialwarden-Background: 1 (the web app's background polls)
// is authenticated as usual but does not count as activity.
import { createHash, randomBytes } from "node:crypto";
import { and, eq, lte, ne, or } from "drizzle-orm";
import { sessions, users } from "../db/schema.js";
import type { Store } from "../db/store.js";

export const SESSION_COOKIE = "dw_session";
/** The cookie name behind https: the __Host- prefix pins it to this host. */
export const SECURE_SESSION_COOKIE = "__Host-dw_session";

/** The session cookie name for a BASE_URL (D17). */
export function sessionCookieName(baseUrl: string | null): string {
  const secure = baseUrl?.startsWith("https://") ?? false;
  return secure ? SECURE_SESSION_COOKIE : SESSION_COOKIE;
}
export const CSRF_HEADER = "x-csrf-token";
export const SESSION_IDLE_MS = 30 * 60 * 1000;
export const SESSION_MAX_MS = 12 * 60 * 60 * 1000;
/** A request with this header set to "1" does not extend the idle window. */
export const BACKGROUND_HEADER = "x-dialwarden-background";
const TOUCH_EVERY_MS = 60 * 1000;

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: string;
  totpEnabled: boolean;
}

export interface ActiveSession {
  id: string;
  csrfToken: string;
  /** When the session was signed in (re-authentication window, X4-R). */
  createdAt: string;
  user: SessionUser;
}

export interface NewSession {
  /** The cookie value (before signing). Never stored or logged. */
  value: string;
  csrfToken: string;
  expiresAt: Date;
}

export const sessionId = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex");

/**
 * The id a session is shown and ended by (X4): derived from the stored id,
 * so the list never names the database key.
 */
export const sessionRef = (id: string): string =>
  createHash("sha256")
    .update(`dialwarden-session-ref|${id}`, "utf8")
    .digest("hex")
    .slice(0, 32);

/** One of the signed-in user's own sessions, as listed (X4). */
export interface SessionView {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  userAgent: string | null;
  /** True for the session of the request that lists them. */
  current: boolean;
}

export class SessionService {
  readonly #store: Store;
  readonly #now: () => Date;

  constructor(store: Store, now: () => Date = () => new Date()) {
    this.#store = store;
    this.#now = now;
  }

  create(
    userId: string,
    meta: { ip: string | null; userAgent: string | null },
  ): NewSession {
    const value = randomBytes(32).toString("base64url");
    const csrfToken = randomBytes(32).toString("base64url");
    const now = this.#now();
    const expiresAt = new Date(now.getTime() + SESSION_MAX_MS);
    this.#store.db
      .insert(sessions)
      .values({
        id: sessionId(value),
        userId,
        csrfToken,
        createdAt: now.toISOString(),
        lastSeenAt: now.toISOString(),
        expiresAt: expiresAt.toISOString(),
        ip: meta.ip,
        userAgent: meta.userAgent?.slice(0, 200) ?? null,
      })
      .run();
    this.#purgeExpired(now);
    return { value, csrfToken, expiresAt };
  }

  /**
   * The live session of a cookie value, or null. A background request
   * (options.background) never moves lastSeenAt, so polling alone cannot
   * keep a session alive.
   */
  resolve(
    value: string,
    options: { background?: boolean } = {},
  ): ActiveSession | null {
    const id = sessionId(value);
    const row = this.#store.db
      .select({
        id: sessions.id,
        csrfToken: sessions.csrfToken,
        createdAt: sessions.createdAt,
        lastSeenAt: sessions.lastSeenAt,
        expiresAt: sessions.expiresAt,
        userId: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
        totpSecretEnc: users.totpSecretEnc,
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(eq(sessions.id, id))
      .get();
    if (row === undefined) {
      return null;
    }
    const now = this.#now().getTime();
    const lastSeen = Date.parse(row.lastSeenAt);
    // Sessions made under the older, longer maximum end at the current one.
    const expiresAt = Math.min(
      Date.parse(row.expiresAt),
      Date.parse(row.createdAt) + SESSION_MAX_MS,
    );
    if (now >= expiresAt || now - lastSeen >= SESSION_IDLE_MS) {
      this.#store.db.delete(sessions).where(eq(sessions.id, id)).run();
      return null;
    }
    if (options.background !== true && now - lastSeen >= TOUCH_EVERY_MS) {
      const lastSeenAt = new Date(now).toISOString();
      this.#store.db
        .update(sessions)
        .set({ lastSeenAt })
        .where(eq(sessions.id, id))
        .run();
    }
    return {
      id: row.id,
      csrfToken: row.csrfToken,
      createdAt: row.createdAt,
      user: {
        id: row.userId,
        email: row.email,
        name: row.name,
        role: row.role,
        totpEnabled: row.totpSecretEnc !== null,
      },
    };
  }

  /**
   * The active sessions of a user, newest activity first (ASVS V3.3.4). A
   * session past either limit is left out (and goes at the next purge).
   */
  listFor(userId: string, currentId: string): SessionView[] {
    const now = this.#now().getTime();
    return this.#store.db
      .select({
        id: sessions.id,
        createdAt: sessions.createdAt,
        lastSeenAt: sessions.lastSeenAt,
        expiresAt: sessions.expiresAt,
        userAgent: sessions.userAgent,
      })
      .from(sessions)
      .where(eq(sessions.userId, userId))
      .all()
      .filter((row) => {
        const expiresAt = Math.min(
          Date.parse(row.expiresAt),
          Date.parse(row.createdAt) + SESSION_MAX_MS,
        );
        const idle = now - Date.parse(row.lastSeenAt);
        return now < expiresAt && idle < SESSION_IDLE_MS;
      })
      .sort((a, b) => (a.lastSeenAt < b.lastSeenAt ? 1 : -1))
      .map((row) => ({
        id: sessionRef(row.id),
        createdAt: row.createdAt,
        lastSeenAt: row.lastSeenAt,
        userAgent: row.userAgent,
        current: row.id === currentId,
      }));
  }

  /**
   * Ends one session of a user by its listed id; false when the user has no
   * such session (another user's session is never found).
   */
  destroyRef(userId: string, ref: string): { found: boolean; id?: string } {
    const rows = this.#store.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.userId, userId))
      .all();
    const row = rows.find((item) => sessionRef(item.id) === ref);
    if (row === undefined) return { found: false };
    this.#store.db
      .delete(sessions)
      .where(and(eq(sessions.id, row.id), eq(sessions.userId, userId)))
      .run();
    return { found: true, id: row.id };
  }

  destroy(id: string): void {
    this.#store.db.delete(sessions).where(eq(sessions.id, id)).run();
  }

  /**
   * Ends every session of a user, except the one given (password change,
   * sign out all other sessions). Returns how many ended.
   */
  destroyForUser(userId: string, keep: string | null = null): number {
    const mine = eq(sessions.userId, userId);
    const where = keep === null ? mine : and(mine, ne(sessions.id, keep));
    return this.#store.db.delete(sessions).where(where).run().changes;
  }

  #purgeExpired(now: Date): void {
    const idleSince = new Date(now.getTime() - SESSION_IDLE_MS).toISOString();
    const madeBefore = new Date(now.getTime() - SESSION_MAX_MS).toISOString();
    this.#store.db
      .delete(sessions)
      .where(
        or(
          // The same bounds as resolve: a limit reached is a session ended.
          lte(sessions.expiresAt, now.toISOString()),
          lte(sessions.lastSeenAt, idleSince),
          lte(sessions.createdAt, madeBefore),
        ),
      )
      .run();
  }
}
