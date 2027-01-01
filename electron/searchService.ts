import fs from 'node:fs/promises';
import path from 'node:path';
import {
  THIS_PC_PATH,
  type FsItem,
  type SearchKind,
  type SearchQueryOptions,
  type SearchResult,
} from '../shared/types';
import { addDetails, applyStat, isHiddenPath, readItems } from './directoryReader';
import { searchWindowsIndex } from './windowsIndex';

const DEFAULT_MAX_RESULTS = 10_000;
/** Folders read at the same time. */
const CONCURRENCY = 8;
const REPORT_EVERY_MS = 200;

const words = (list: string): Set<string> => new Set(list.split(' '));
const EXTENSIONS: Record<Exclude<SearchKind, 'folder'>, Set<string>> = {
  document: words(
    'txt md rtf log csv tsv pdf doc docx docm odt xls xlsx xlsm ods ppt pptx pptm odp epub one msg eml'
  ),
  image: words('png jpg jpeg jfif gif webp svg bmp ico tif tiff heic heif avif raw cr2 nef arw dng psd'),
  video: words('mp4 m4v mkv mov avi wmv webm mpg mpeg flv ts m2ts 3gp'),
  audio: words('mp3 wav flac ogg opus m4a aac wma aiff mid midi'),
  archive: words('zip 7z rar tar gz tgz bz2 tbz xz txz zst cab iso'),
  code: words(
    'ts tsx js jsx mjs cjs json py rs go java kt cs c cc cpp cxx h hpp html htm css scss sass sql ps1 sh bat cmd xml yaml yml toml ini cfg php rb swift lua vue svelte'
  ),
};

export interface SearchContext {
  signal?: AbortSignal;
  /** New matches since the last call, and how many entries have been looked at. */
  onMatches?: (matches: FsItem[], scanned: number) => void;
  /** The folders that "This PC" stands for. */
  listRoots?: () => Promise<string[]>;
}

function compileSearchMatcher(rawQuery: string): (name: string) => boolean {
  const trimmed = rawQuery.trim();
  if (/[*?]/.test(trimmed)) {
    const pattern = trimmed
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*+/g, '.*')
      .replace(/\?/g, '.');
    const regex = new RegExp(`^${pattern}$`, 'i');
    return (name) => regex.test(name);
  }
  const needle = trimmed.toLowerCase();
  return (name) => name.toLowerCase().includes(needle);
}

function hasKind(item: FsItem, kind: SearchKind): boolean {
  if (kind === 'folder') return item.kind === 'folder';
  return item.kind === 'file' && EXTENSIONS[kind].has(item.extension ?? '');
}

/** Checks everything except the name. Loads size and date only when they matter. */
async function passesFilters(item: FsItem, options: SearchQueryOptions): Promise<boolean> {
  if (item.isHidden && !options.showHidden) return false;
  if (options.foldersOnly && item.kind !== 'folder') return false;
  if (options.kind && !hasKind(item, options.kind)) return false;
  await addDetails(item);
  const { modifiedAfter, minBytes, maxBytes } = options;
  if (modifiedAfter !== undefined && !((item.modifiedMs ?? 0) >= modifiedAfter)) return false;
  if (minBytes === undefined && maxBytes === undefined) return true;
  const size = item.sizeBytes ?? -1;
  return item.kind === 'file' && size >= (minBytes ?? 0) && size <= (maxBytes ?? Infinity);
}

const failure = (error: string): SearchResult => ({ ok: false, matches: [], truncated: false, error });

/**
 * Searches names below a folder, or on all drives for "This PC", without regard to case. `*` and
 * `?` are wildcards. Links to folders are found but not entered, so nothing is searched twice.
 */
export async function searchDirectory(
  options: SearchQueryOptions,
  ctx: SearchContext = {}
): Promise<SearchResult> {
  const { signal } = ctx;
  let roots: string[];
  if (options.rootPath === THIS_PC_PATH && ctx.listRoots) {
    roots = await ctx.listRoots();
  } else if (!options.rootPath || options.rootPath === THIS_PC_PATH) {
    return failure('Choose a folder to search in.');
  } else {
    roots = [path.resolve(options.rootPath)];
    try {
      if (!(await fs.stat(roots[0])).isDirectory()) {
        return failure('Search root path is not a directory.');
      }
    } catch (err) {
      return failure(`Cannot access search directory: ${err instanceof Error ? err.message : err}`);
    }
  }
  const query = options.query.trim();
  if (!query) return { ok: true, matches: [], truncated: false };

  const maxResults =
    options.maxResults && options.maxResults > 0 ? Math.floor(options.maxResults) : DEFAULT_MAX_RESULTS;
  const matchesName = compileSearchMatcher(query);
  const matches: FsItem[] = [];
  const found = new Set<string>();
  let scanned = 0;
  let reported = 0;
  let lastReport = Date.now();
  let truncated = false;
  const isOver = (): boolean => truncated || signal?.aborted === true;

  const report = (): void => {
    if (!ctx.onMatches || Date.now() - lastReport < REPORT_EVERY_MS) return;
    lastReport = Date.now();
    ctx.onMatches(matches.slice(reported), scanned);
    reported = matches.length;
  };
  const consider = async (item: FsItem): Promise<void> => {
    if (found.has(item.path) || !(await passesFilters(item, options))) return;
    if (isOver() || found.has(item.path)) return;
    if (matches.length >= maxResults) {
      truncated = true;
      return;
    }
    found.add(item.path);
    matches.push(item);
  };

  // First in, first out, so that results near the starting folder come first.
  const queue = [...roots];
  let next = 0;
  const walk = async (): Promise<void> => {
    while (!isOver() && next < queue.length) {
      const dir = queue[next];
      next += 1;
      if (next > 5000) queue.splice(0, next), (next = 0);
      const items = await readItems(dir, { withDetails: false }).catch((): FsItem[] => []);
      scanned += items.length;
      for (const item of items) {
        if (isOver()) return;
        if (item.isHidden && !options.showHidden) continue;
        if (item.kind === 'folder' && !item.isSymlink) queue.push(item.path);
        if (matchesName(item.name)) await consider(item);
      }
      report();
    }
  };
  const walkAll = async (): Promise<void> => {
    // Folders that are being read can still add to the queue, so start over until it stays empty.
    while (!isOver() && next < queue.length) await Promise.all(Array.from({ length: CONCURRENCY }, walk));
  };
  const askIndex = async (root: string): Promise<void> => {
    for (const candidate of await searchWindowsIndex(root, query, signal)) {
      if (isOver()) return;
      // The index may be out of date.
      const stat = await fs.stat(candidate).catch(() => null);
      const name = path.basename(candidate);
      if (!stat || !matchesName(name)) continue;
      const item: FsItem = {
        name,
        path: candidate,
        kind: stat.isDirectory() ? 'folder' : 'file',
        isHidden: await isHiddenPath(candidate),
      };
      if (item.kind === 'file') item.extension = path.extname(name).slice(1).toLowerCase() || undefined;
      applyStat(item, stat);
      await consider(item);
      report();
    }
  };

  // The index answers quickly. Walking the folders then adds what it doesn't cover.
  const indexStop = new AbortController();
  const walking = walkAll().finally(() => indexStop.abort());
  await Promise.all([walking, ...roots.map(askIndex)]);
  if (signal?.aborted) return { ok: true, matches: [], truncated: false };
  return { ok: true, matches, truncated };
}
