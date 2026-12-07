// Types of build-common-passwords.mjs, for the server's tests.
export declare const COMMIT: string;
export declare const MIN_LENGTH: number;
export declare const SOURCES: ReadonlyMap<
  string,
  { path: string; sha256: string; personalDataRules: boolean }
>;
export declare function hasLongNumberRun(entry: string): boolean;
export declare function filterEntries(
  text: string,
  personalDataRules: boolean,
): string[];
export declare function assertNoPersonalData(entries: string[]): void;
export declare function render(list: string, entries: string[]): string;
