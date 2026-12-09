// The display label of an actor id (R&D decision Q4, D7). Since P8-A every
// table that names the acting user stores the internal user id, never the
// e-mail address, so erasing a person never has to rewrite history rows; the
// APIs keep their author and actor fields and carry the label instead.
//
// The label is how a person appears (Gate 2 N19, #53 N19-A): the erased
// label of an erased person, else the user's display name ("User" and the
// start of the id when no name is set or the name is an address), else a
// stored label that is not an e-mail address. The
// audit-actors rows of living users hold their e-mail for the audit log;
// these labels are for History, Activity, the fleet and the reports (the
// Discord text too), so an e-mail address never reaches them from there.
// An id with no row shows as itself, so nothing is invented. "system" and
// the outside-edit author stay as they are.
import { inArray } from "drizzle-orm";
import { auditActors, users } from "../db/schema.js";
import type { Store } from "../db/store.js";

/** Actor ids that are not users and keep their own label. */
const KEPT = new Map<string, string>([
  ["system", "system"],
  ["unknown", "Unknown user"],
]);

/** The label of a gone user whose stored label is an e-mail address. */
export const FORMER_USER = "Former user";

const looksLikeEmail = (text: string): boolean => text.includes("@");

/**
 * A living user's label: the display name. With no name, or a name that is
 * an e-mail address, a neutral label from the user id (#53 N19-A): an
 * address, or its local part, never leaves through a label.
 */
export const neutralLabel = (id: string): string => `User ${id.slice(0, 6)}`;

const userLabel = (row: { id: string; name: string }): string => {
  const name = row.name.trim();
  return name === "" || looksLikeEmail(name) ? neutralLabel(row.id) : name;
};

/**
 * The labels of the given actor ids, in one query per table. Ids without a
 * row are left out; the caller shows them as they are.
 */
export function actorLabels(
  store: Store,
  ids: readonly string[],
): Map<string, string> {
  const out = new Map<string, string>();
  const unique = [...new Set(ids)];
  for (const id of unique) {
    const kept = KEPT.get(id);
    if (kept !== undefined) out.set(id, kept);
  }
  const wanted = unique.filter((id) => !KEPT.has(id));
  if (wanted.length === 0) return out;
  const db = store.db;
  const actors = db
    .select({
      id: auditActors.id,
      label: auditActors.label,
      erased: auditActors.erased,
    })
    .from(auditActors)
    .where(inArray(auditActors.id, wanted))
    .all();
  const stored = new Map(actors.map((row) => [row.id, row]));
  for (const row of actors) {
    if (row.erased === 1) out.set(row.id, row.label);
  }
  const living = wanted.filter((id) => !out.has(id));
  if (living.length > 0) {
    const rows = db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(inArray(users.id, living))
      .all();
    for (const row of rows) out.set(row.id, userLabel(row));
  }
  for (const id of wanted) {
    const row = stored.get(id);
    if (out.has(id) || row === undefined) continue;
    out.set(id, looksLikeEmail(row.label) ? FORMER_USER : row.label);
  }
  return out;
}

/** The one label of one actor id. */
export function actorLabel(store: Store, id: string): string {
  return actorLabels(store, [id]).get(id) ?? id;
}
