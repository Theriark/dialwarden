// The name a reader knows a game file by (Gate 2 N14, H1-b): the last part
// of its path ("PalWorldSettings.ini", "server.cfg"), never the pack's file
// id ("settings", "servercfg"). The server names History's chips the same way.
import type { PackFile } from "@dialwarden/packs-schema";

/** The last part of a path, with / or \\ as separator. */
export function fileNameOfPath(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path;
}

/**
 * The name of a pack file for a server's system: its first path there (or
 * on any system), else the id, so an unknown file still shows something.
 */
export function packFileName(
  files: readonly PackFile[] | undefined,
  os: string | undefined,
  fileId: string,
): string {
  const file = files?.find((item) => item.id === fileId);
  const paths = new Map<string, readonly string[]>(
    Object.entries(file?.paths ?? {}),
  );
  const path =
    (os === undefined ? undefined : paths.get(os)?.[0]) ??
    [...paths.values()][0]?.[0];
  return path === undefined ? fileId : fileNameOfPath(path);
}

/**
 * The name of a file of a server's settings answer ({ fileId, path }):
 * the name of its real path on that server, else the id.
 */
export function settingsFileName(
  files: readonly { fileId: string; path: string }[] | undefined,
  fileId: string,
): string {
  const path = files?.find((file) => file.fileId === fileId)?.path;
  return path === undefined || path === "" ? fileId : fileNameOfPath(path);
}
