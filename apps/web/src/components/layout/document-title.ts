// The document title of every page, signed in or not: the deepest route
// with a title names it (Gate 2 N1: /login kept "Profile · Dialwarden"
// after a sign-out, because only the signed-in shell set the title).
import { useMatches } from "@tanstack/react-router";
import { useEffect } from "react";
import { pageTitle } from "../../title";

/** The title of the deepest matched route, or undefined. */
export function useRouteTitle(): string | undefined {
  const matches = useMatches();
  let title: string | undefined;
  for (const match of matches) {
    if (typeof match.staticData.title === "string") {
      title = match.staticData.title;
    }
  }
  return title;
}

/** Sets document.title from the matched route; mounted at the root. */
export function useDocumentTitle(): void {
  const title = useRouteTitle();
  useEffect(() => {
    document.title = pageTitle(title);
  }, [title]);
}
