// Settings the hosting panel manages (name, ports, slots) are pack-wide, so
// a preset leaves them out and the server names them as skipped (PR 46). One
// sentence for every place that tells it: the preset create and apply, each
// server of a bulk apply, and a 422 no_change or panel_managed.

/** The keys of a skipped list, as the pack labels them when known. */
export function skippedLabels(
  keys: readonly string[],
  labelOf: (key: string) => string | undefined = () => undefined,
): string {
  return keys.map((key) => labelOf(key) ?? key).join(", ");
}

/** "Left out, managed by the panel: Server name, Port." or "" for none. */
export function skippedSentence(
  keys: readonly string[] | undefined,
  labelOf?: (key: string) => string | undefined,
): string {
  if (keys === undefined || keys.length === 0) return "";
  return `Left out, managed by the panel: ${skippedLabels(keys, labelOf)}.`;
}

/** The skipped keys an answer or an error body carries, or none. */
export function skippedOf(value: unknown): string[] {
  if (typeof value !== "object" || value === null) return [];
  const list = (value as { skipped?: unknown }).skipped;
  return Array.isArray(list)
    ? list.filter((item): item is string => typeof item === "string")
    : [];
}
