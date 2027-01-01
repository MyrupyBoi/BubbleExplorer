import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LaunchTarget } from '../shared/types';

/** Headless switch the uninstaller uses to give folders back to File Explorer. */
export const RESTORE_SWITCH = '--restore-file-manager';

/** How long a disconnected network drive may hold up opening the window. */
const STAT_TIMEOUT_MS = 1500;

/**
 * Turns one raw argument into an absolute path, or `null` if it isn't a path.
 *
 * Windows runs `"app.exe" "%1"`. For a drive, `%1` is `C:\`, so the command line ends in `"C:\"`,
 * where `\"` is an escaped quote. The app then receives `C:"`, which this repairs.
 */
export function cleanLaunchPath(
  raw: string,
  cwd: string,
  platform: NodeJS.Platform = process.platform
): string | null {
  const isWindows = platform === 'win32';
  const api = isWindows ? path.win32 : path.posix;
  let value = raw.trim();

  if (/^file:\/\//i.test(value)) {
    try {
      value = fileURLToPath(value, { windows: isWindows });
    } catch {
      return null;
    }
  }

  if (!isWindows) {
    if (!value || value.startsWith('-')) return null;
    return api.resolve(cwd, value);
  }

  // `"` can't appear in a Windows path, so any that are left are quoting leftovers.
  value = value.replaceAll('"', '').trim();
  if (!value || value.startsWith('-')) return null;
  if (/^\\\\\?\\UNC\\/i.test(value)) value = `\\\\${value.slice(8)}`;
  else if (/^\\\\\?\\[a-z]:/i.test(value)) value = value.slice(4);
  // `C:` alone means "the current folder on C:", never what was clicked.
  if (/^[a-z]:$/i.test(value)) value += '\\';
  // Virtual locations such as `::{GUID}` or `shell:Downloads` are not file system paths.
  if (value.startsWith('::') || /^[a-z][a-z0-9+.-]+:/i.test(value)) return null;
  return api.resolve(cwd, value);
}

/** Extracts every path from a process command line, in order. */
export function parseLaunchPaths(
  argv: readonly string[],
  cwd: string,
  isPackaged: boolean,
  platform: NodeJS.Platform = process.platform
): string[] {
  // Development runs `electron [switches] appDir [paths]`, packaged builds `exe [switches] [paths]`.
  const args = argv.slice(1).filter((arg) => !arg.startsWith('-'));
  const paths: string[] = [];
  for (const arg of isPackaged ? args : args.slice(1)) {
    const cleaned = cleanLaunchPath(arg, cwd, platform);
    if (cleaned && !paths.includes(cleaned)) paths.push(cleaned);
  }
  return paths;
}

/**
 * A folder opens itself. A file opens its parent folder with the file focused. A path that is
 * missing or doesn't answer in time is passed on as it is, so the window can say what went wrong.
 */
export async function resolveLaunchTarget(targetPath: string): Promise<LaunchTarget> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), STAT_TIMEOUT_MS);
  });
  try {
    const stat = await Promise.race([fs.stat(targetPath), timeout]);
    if (stat && !stat.isDirectory()) {
      return { path: path.dirname(targetPath), focusPath: targetPath };
    }
  } catch {
    // Fall through: the listing shows the reason.
  } finally {
    clearTimeout(timer);
  }
  return { path: targetPath };
}

/**
 * Holds targets until the window's page can receive them, then passes them straight through.
 * Opening several folders at once can deliver paths before the page has loaded.
 */
export class LaunchQueue {
  private pending: LaunchTarget[] = [];
  private ready = false;

  constructor(private readonly send: (targets: LaunchTarget[]) => void) {}

  push(targets: LaunchTarget[]): void {
    if (targets.length === 0) return;
    if (this.ready) {
      this.send(targets);
      return;
    }
    for (const target of targets) {
      const opened = target.reveal && this.pending.find((other) => other.path === target.path);
      if (opened) opened.focusPath = target.focusPath;
      else this.pending.push(target);
    }
  }

  /** Called by the page once it is listening. Returns everything that arrived before that. */
  claim(): LaunchTarget[] {
    this.ready = true;
    return this.pending.splice(0);
  }

  /** The page is reloading and can't receive anything until it claims again. */
  reset(): void {
    this.ready = false;
  }
}
