// A field that needs a form of its own (a secret: Chrome wants every
// password field in a form, one form per password) gets one, unless it
// already sits in a form the page declared with FormScope: forms never nest.
import { createContext, useContext, type ReactNode } from "react";
import { holdSubmit } from "../../lib/form";

const InForm = createContext(false);
const Owner = createContext<string | null>(null);

/**
 * Names whose secrets the fields below hold (a server), so each saved
 * password is its own: "Lisbon Valheim – Admin password", never one
 * "Admin password" entry two servers overwrite (AppSec on PR 69).
 */
export function SecretOwner({
  name,
  children,
}: {
  name: string;
  children: ReactNode;
}) {
  return <Owner.Provider value={name}>{children}</Owner.Provider>;
}

/** Marks the children as inside a form the page renders itself. */
export function FormScope({ children }: { children: ReactNode }) {
  return <InForm.Provider value>{children}</InForm.Provider>;
}

/**
 * The children in a form of their own that only groups them: Enter and a
 * native submit do nothing (saving goes through the page's own controls).
 */
export function OwnForm({
  username,
  children,
}: {
  /** What the password belongs to, as a hidden username: Chrome wants one
   *  in every password form ("Password forms should have (optionally
   *  hidden) username fields"). */
  username: string;
  children: ReactNode;
}) {
  const inside = useContext(InForm);
  const owner = useContext(Owner);
  if (inside) {
    return <>{children}</>;
  }
  return (
    <form noValidate onSubmit={holdSubmit}>
      <input
        type="text"
        name="username"
        autoComplete="username"
        value={owner === null ? username : `${owner} – ${username}`}
        readOnly
        tabIndex={-1}
        aria-hidden="true"
        className="sr-only"
        data-form-username=""
      />
      <FormScope>{children}</FormScope>
    </form>
  );
}
