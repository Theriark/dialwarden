// The B2 emblem from apps/web/public/brand (Image Designer, 9 Dec; the
// sizes are its USAGE.md). Each variant draws its light and dark SVG, and
// the stylesheet shows the one for html[data-theme], so a live theme switch
// can never leave the wrong file showing. The wordmark is never retyped.
import { cn } from "../../lib/cn";

interface LogoProps {
  /** lockup: the horizontal mark and wordmark, 32 px tall (28 px at 768).
   *  stacked: the sign-in hero, a 72 px mark (56 px at 390).
   *  mark: the 21 to 32 px small mark alone, 28 px. */
  variant: "lockup" | "stacked" | "mark";
  /** The lockup at 28 px (the 768 header) instead of 32 px. */
  compact?: boolean | undefined;
  className?: string | undefined;
}

/** The file's base name and its size classes. */
function drawing(
  variant: LogoProps["variant"],
  compact: boolean,
): [string, string] {
  switch (variant) {
    case "lockup":
      // The viewBox is 148.94 x 32.
      return [
        "dw-lockup-horizontal",
        cn(compact ? "h-7" : "h-8", "w-auto aspect-[148.94/32]"),
      ];
    case "stacked":
      // The viewBox is 168.05 x 111, the mark 72 of its units tall.
      return [
        "dw-lockup-stacked",
        "h-[86px] w-auto aspect-[168.05/111] sm:h-[111px]",
      ];
    case "mark":
      return ["dw-mark-small", "size-7"];
  }
}

export function Logo({ variant, compact = false, className }: LogoProps) {
  const [file, sizes] = drawing(variant, compact);
  const size = cn(sizes, className);
  return (
    <>
      <img
        src={`/brand/${file}.svg`}
        alt="Dialwarden"
        data-theme-logo="light"
        className={cn(size, "dark:hidden")}
      />
      <img
        src={`/brand/${file}-dark.svg`}
        alt="Dialwarden"
        data-theme-logo="dark"
        className={cn(size, "hidden dark:block")}
      />
    </>
  );
}
