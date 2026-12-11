// Small helpers for forms whose fields hold a password. Chrome wants every
// password field inside a <form> (it logs "Password field is not contained
// in a form" otherwise), and Ruben's rule asks for a clean console.
import type { FormEvent, KeyboardEvent } from "react";

/** onSubmit for a form that only groups fields: Enter does nothing. */
export function holdSubmit(event: FormEvent<HTMLFormElement>): void {
  event.preventDefault();
}

/**
 * onKeyDown for a form whose confirm button sits outside it, in a dialog
 * footer: Enter in a field submits the form. The browser's own implicit
 * submission stops once a form has a second field (such as the hidden
 * username) and no submit button of its own.
 */
export function submitOnEnter(event: KeyboardEvent<HTMLFormElement>): void {
  if (
    event.key === "Enter" &&
    !event.nativeEvent.isComposing &&
    event.target instanceof HTMLInputElement
  ) {
    event.preventDefault();
    event.currentTarget.requestSubmit();
  }
}
