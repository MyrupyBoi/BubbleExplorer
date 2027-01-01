import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  THIS_PC_PATH,
  type FsItem,
  type SearchQueryOptions,
  type SearchResult,
} from '../shared/types';

const DEFAULT_MAX_RESULTS = 400;
const MAX_VISITED_ENTRIES = 50_000;

function isHiddenEntry(name: string): boolean {
  return name.startsWith('.') || name.startsWith('$');
}

function escapeRegexChar(ch: string): string {
  return ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}

function compileSearchMatcher(rawQuery: string): (name: string) => boolean {
  const trimmed = rawQuery.trim();
  if (trimmed.includes('*') || trimmed.includes('?')) {
    let pattern = '^';
    for (const ch of trimmed) {
      if (ch === '*') {
        pattern += '.*';
      } else if (ch === '?') {
        pattern += '.';
      } else {
        pattern += escapeRegexChar(ch);
      }
    }
    pattern += '$';
    const regex = new RegExp(pattern, 'i');
    return (name: string) => regex.test(name);
  }

  const needle = trimmed.toLowerCase();
  return (name: string) => name.toLowerCase().includes(needle);
}

async function getDirectoryKey(dirPath: string): Promise<string | null> {
  try {
    return await fsp.realpath(dirPath);
  } catch {
    try {
      const stat = await fsp.stat(dirPath);
      if (stat.dev || stat.ino) {
        return `${stat.dev}:${stat.ino}`;
      }
      return dirPath;
    } catch {
      return null;
    }
  }
}

function toFsItem(
  name: string,
  fullPath: string,
  isDir: boolean,
  isSymlink: boolean,
  stat: fs.Stats | null
): FsItem {
  const item: FsItem = {
    name,
    path: fullPath,
    kind: isDir ? 'folder' : 'file',
    isHidden: isHiddenEntry(name),
    isSymlink,
  };

  if (!isDir) {
    const ext = path.extname(name);
    if (ext) {
      item.extension = ext.slice(1).toLowerCase();
    }
  }

  if (stat) {
    if (!isDir) {
      item.sizeBytes = stat.size;
    }
    item.modifiedMs = stat.mtimeMs;
    item.createdMs = stat.birthtimeMs;
    item.isReadOnly = (stat.mode & 0o222) === 0;
  }

  return item;
}

function isIgnorableFsError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return (
    code === 'EACCES' ||
    code === 'EPERM' ||
    code === 'ENOENT' ||
    code === 'ELOOP' ||
    code === 'ENOTDIR' ||
    code === 'EBUSY'
  );
}

/**
 * Recursively searches a directory tree using case-insensitive substring or `*`/`?` glob matching.
 * Guards against symlink cycles, skips unreadable folders silently, and caps results/visits.
 */
export async function searchDirectory(options: SearchQueryOptions): Promise<SearchResult> {
  if (!options.rootPath || options.rootPath === THIS_PC_PATH) {
    return {
      ok: false,
      matches: [],
      truncated: false,
      error: 'Navigate into a drive or folder before running deep search.',
    };
  }

  const resolvedRoot = path.resolve(options.rootPath);
  try {
    const rootStat = await fsp.stat(resolvedRoot);
    if (!rootStat.isDirectory()) {
      return {
        ok: false,
        matches: [],
        truncated: false,
        error: 'Search root path is not a directory.',
      };
    }
  } catch (err) {
    return {
      ok: false,
      matches: [],
      truncated: false,
      error: `Cannot access search directory: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const trimmedQuery = options.query.trim();
  if (!trimmedQuery) {
    return {
      ok: true,
      matches: [],
      truncated: false,
    };
  }

  const maxResults =
    typeof options.maxResults === 'number' &&
    Number.isFinite(options.maxResults) &&
    options.maxResults > 0
      ? Math.floor(options.maxResults)
      : DEFAULT_MAX_RESULTS;

  const matcher = compileSearchMatcher(trimmedQuery);
  const visitedDirs = new Set<string>();
  const rootKey = await getDirectoryKey(resolvedRoot);
  if (rootKey) {
    visitedDirs.add(rootKey);
  }

  const queue: string[] = [resolvedRoot];
  const matches: FsItem[] = [];
  let truncated = false;
  let visitedEntries = 0;

  while (queue.length > 0) {
    const currentDir = queue.shift()!;
    let dirents: fs.Dirent[];

    try {
      dirents = await fsp.readdir(currentDir, { withFileTypes: true });
    } catch (err) {
      if (isIgnorableFsError(err)) {
        continue;
      }
      continue;
    }

    for (const dirent of dirents) {
      if (visitedEntries >= MAX_VISITED_ENTRIES) {
        truncated = true;
        break;
      }
      visitedEntries += 1;

      const name = dirent.name;
      if (!options.showHidden && isHiddenEntry(name)) {
        continue;
      }

      const fullPath = path.join(currentDir, name);
      const isSymlink = dirent.isSymbolicLink();
      let isDir = dirent.isDirectory();
      let stat: fs.Stats | null = null;

      if (isSymlink) {
        try {
          stat = await fsp.stat(fullPath);
          isDir = stat.isDirectory();
        } catch {
          // Broken symlink or permission error — skip silently
          continue;
        }
      }

      if (isDir) {
        const dirKey = await getDirectoryKey(fullPath);
        if (dirKey && !visitedDirs.has(dirKey)) {
          visitedDirs.add(dirKey);
          queue.push(fullPath);
        }
      }

      if (options.foldersOnly && !isDir) {
        continue;
      }

      if (!matcher(name)) {
        continue;
      }

      if (matches.length >= maxResults) {
        truncated = true;
        break;
      }

      if (!stat) {
        try {
          stat = await fsp.stat(fullPath);
        } catch {
          stat = null;
        }
      }

      matches.push(toFsItem(name, fullPath, isDir, isSymlink, stat));
    }

    if (truncated) {
      break;
    }
  }

  return {
    ok: true,
    matches,
    truncated,
  };
}
