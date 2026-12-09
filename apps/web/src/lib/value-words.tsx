// A setting's value as the editor words it (Gate 2 N17): the pack's enum
// labels ("Listed", not 1; "Casual", not casual) for the change chips of
// the save dialog, history, presets, bulk apply and schedules, and for the
// Matrix cells. A page that knows the pack provides its settings; without
// a provider the chips keep the stored value.
import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { EnumOption, Setting } from "@dialwarden/packs-schema";

/** The words of one value of one setting, or undefined to keep the value. */
export type ValueWords = (
  settingKey: string | null | undefined,
  value: unknown,
) => string | undefined;

const noWords: ValueWords = () => undefined;

function same(option: EnumOption, value: unknown): boolean {
  if (option.value === value) return true;
  // A stored "1" and an option 1 are the same choice in the file.
  return (
    (typeof value === "string" || typeof value === "number") &&
    (typeof option.value === "string" || typeof option.value === "number") &&
    String(option.value) === String(value)
  );
}

function labelOf(
  options: readonly EnumOption[] | undefined,
  value: unknown,
): string | undefined {
  return options?.find((option) => same(option, value))?.label;
}

/** The value words of a pack's settings. */
export function valueWordsOf(settings: readonly Setting[]): ValueWords {
  const byKey = new Map(settings.map((setting) => [setting.key, setting]));
  return (settingKey, value) => {
    if (settingKey === null || settingKey === undefined) return undefined;
    const setting = byKey.get(settingKey);
    if (setting === undefined || setting.secret === true) return undefined;
    if (setting.type === "list" && Array.isArray(value)) {
      if (setting.itemEnum === undefined) return undefined;
      return value
        .map((item) => labelOf(setting.itemEnum, item) ?? String(item))
        .join(", ");
    }
    return labelOf(setting.enum, value);
  };
}

const ValueWordsContext = createContext<ValueWords>(noWords);

export function ValueWordsProvider({
  settings,
  children,
}: {
  settings: readonly Setting[] | undefined;
  children: ReactNode;
}) {
  const words = useMemo(
    () => (settings === undefined ? noWords : valueWordsOf(settings)),
    [settings],
  );
  return (
    <ValueWordsContext.Provider value={words}>
      {children}
    </ValueWordsContext.Provider>
  );
}

export function useValueWords(): ValueWords {
  return useContext(ValueWordsContext);
}
