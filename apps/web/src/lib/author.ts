// Who made a change, in words. The server stores "outside the app" (with
// a note in brackets, such as "demo simulation") as the author of an
// outside edit, which read "by outside the app" in the history (Gate 2 N7).

const OUTSIDE = "outside the app";

/**
 * The note of an outside author: "" for the plain one, the words in the
 * brackets for "outside the app (note)", or null for any other author.
 */
function outsideNote(author: string): string | null {
  if (author === OUTSIDE) return "";
  const head = `${OUTSIDE} (`;
  if (author.startsWith(head) && author.endsWith(")")) {
    return author.slice(head.length, -1);
  }
  return null;
}

/** True for the author the server gives an edit made outside Dialwarden. */
export function isOutsideAuthor(author: string): boolean {
  return outsideNote(author) !== null;
}

/**
 * The "by" line of a history entry: "by Owner Quinn", nothing for an
 * outside edit (its cause already says "Edited outside Dialwarden"), or
 * what noticed it when the server names that.
 */
export function authorLine(author: string): string | null {
  const note = outsideNote(author);
  if (note === null) return `by ${author}`;
  return note === "" ? null : `noticed by the ${note}`;
}

/** An author in a table cell: an outside edit reads "Outside Dialwarden". */
export function authorCell(author: string): string {
  return isOutsideAuthor(author) ? "Outside Dialwarden" : author;
}
