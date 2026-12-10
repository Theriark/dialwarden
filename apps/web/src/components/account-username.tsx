// The account's e-mail address as the username of a password form on a
// signed-in screen (DIAL-22 Dev check: Chrome logs "Password forms should
// have (optionally hidden) username fields"). Password managers read it to
// know whose password is typed or changed. It is visually hidden, read only,
// out of the tab order and hidden from assistive technology: the form's
// own heading already says whose account it is.
import { useSessionUser } from "../api/session";

export function AccountUsername() {
  const user = useSessionUser();
  if (user === null) {
    return null;
  }
  return (
    <input
      type="email"
      name="username"
      autoComplete="username"
      value={user.email}
      readOnly
      tabIndex={-1}
      aria-hidden="true"
      className="sr-only"
      data-account-username=""
    />
  );
}
