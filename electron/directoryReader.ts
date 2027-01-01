import type { Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { CloudStatus, FsItem } from '../shared/types';
import { callHelper, hasHelper } from './nativeHelper';

const STAT_CONCURRENCY = 64;

const ATTRIBUTE = {
  readOnly: 0x1,
  hidden: 0x2,
  directory: 0x10,
  offline: 0x1000,
  recallOnOpen: 0x4_0000,
  pinned: 0x8_0000,
  recallOnDataAccess: 0x40_0000,
};
const TAG_SYMLINK = 0xa000_000c;
const TAG_JUNCTION = 0xa000_0003;
const TAG_CLOUD = 0x9000_001a;

/** One row of the helper's `list`: name, attributes, size, modified, created, reparse tag. */
export type HelperRow = [string, number, number, number, number, number];

/** These names count as hidden everywhere, in addition to the Windows attribute. */
export function looksHidden(name: string): boolean {
  return name.startsWith('.') || name.startsWith('$');
}

/** Whether a file from OneDrive or a similar service is on this PC. */
function getCloudStatus(attributes: number, tag: number): CloudStatus | undefined {
  const onlineOnly = ATTRIBUTE.offline | ATTRIBUTE.recallOnOpen | ATTRIBUTE.recallOnDataAccess;
  // The services differ only in these four bits.
  const isCloud = ((tag & 0xffff_0fff) >>> 0) === TAG_CLOUD;
  if (attributes & onlineOnly) return 'online';
  if (attributes & ATTRIBUTE.pinned) return 'pinned';
  return isCloud ? 'local' : undefined;
}

function extensionOf(name: string): string | undefined {
  return path.extname(name).slice(1).toLowerCase() || undefined;
}

export function applyStat(item: FsItem, stat: Stats): void {
  item.modifiedMs = stat.mtimeMs;
  item.createdMs = stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.ctimeMs;
  if (item.kind === 'file') item.sizeBytes = stat.size;
  // Windows uses this attribute on folders for something else.
  if (item.kind === 'file' || process.platform !== 'win32') {
    item.isReadOnly = (stat.mode & 0o222) === 0;
  }
}

export function itemFromRow(dir: string, row: HelperRow): FsItem {
  const [name, attributes, size, modifiedMs, createdMs, tag] = row;
  const isFolder = (attributes & ATTRIBUTE.directory) !== 0;
  const item: FsItem = {
    name,
    path: path.join(dir, name),
    kind: isFolder ? 'folder' : 'file',
    isHidden: (attributes & ATTRIBUTE.hidden) !== 0 || looksHidden(name),
    isSymlink: tag === TAG_SYMLINK || tag === TAG_JUNCTION,
    modifiedMs,
    createdMs,
  };
  if (!isFolder) {
    item.extension = extensionOf(name);
    item.sizeBytes = size;
    item.isReadOnly = (attributes & ATTRIBUTE.readOnly) !== 0;
  }
  const cloudStatus = getCloudStatus(attributes, tag);
  if (cloudStatus) item.cloudStatus = cloudStatus;
  return item;
}

async function forEachParallel<T>(list: T[], work: (entry: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < list.length) await work(list[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(STAT_CONCURRENCY, list.length) }, worker));
}

/** Sets what a link points to. Returns false for a broken link. */
async function followLink(item: FsItem): Promise<boolean> {
  const stat = await fs.stat(item.path).catch(() => null);
  if (!stat) return false;
  item.kind = stat.isDirectory() ? 'folder' : 'file';
  item.extension = item.kind === 'file' ? extensionOf(item.name) : undefined;
  applyStat(item, stat);
  return true;
}

/**
 * Everything in a folder, unsorted, without broken links. On Windows sizes, dates and attributes
 * come with the names. Elsewhere they need a call per file, which `withDetails: false` saves.
 */
export async function readItems(dir: string, options = { withDetails: true }): Promise<FsItem[]> {
  const rows = hasHelper()
    ? // If this fails, Node tries again below and reports the error.
      await callHelper<HelperRow[]>('list', { path: dir }, { timeoutMs: 60_000 }).catch(() => null)
    : null;
  let items: FsItem[];
  if (rows) {
    items = rows.map((row) => itemFromRow(dir, row));
  } else {
    items = (await fs.readdir(dir, { withFileTypes: true })).map((entry) => ({
      name: entry.name,
      path: path.join(dir, entry.name),
      kind: entry.isDirectory() ? 'folder' : 'file',
      extension: entry.isDirectory() ? undefined : extensionOf(entry.name),
      isHidden: looksHidden(entry.name),
      isSymlink: entry.isSymbolicLink(),
    }));
  }
  const broken = new Set<FsItem>();
  await forEachParallel(
    items.filter((item) => item.isSymlink),
    async (item) => {
      if (!(await followLink(item))) broken.add(item);
    }
  );
  if (!rows && options.withDetails) {
    await forEachParallel(
      items.filter((item) => !item.isSymlink),
      addDetails
    );
  }
  return broken.size > 0 ? items.filter((item) => !broken.has(item)) : items;
}

/** Loads size and dates if they are missing. Unreadable entries stay without. */
export async function addDetails(item: FsItem): Promise<void> {
  if (item.modifiedMs !== undefined) return;
  const stat = await fs.stat(item.path).catch(() => null);
  if (stat) applyStat(item, stat);
}

/** True if reading the file would download it. */
export async function isOnlineOnly(targetPath: string): Promise<boolean> {
  if (!hasHelper()) return false;
  const found = await callHelper<Array<number | null>>('attributes', { paths: [targetPath] }).catch(
    () => null
  );
  return getCloudStatus(found?.[0] ?? 0, 0) === 'online';
}

export async function isHiddenPath(targetPath: string): Promise<boolean> {
  if (looksHidden(path.basename(targetPath))) return true;
  if (hasHelper()) {
    const found = await callHelper<Array<number | null>>('attributes', { paths: [targetPath] }).catch(
      () => null
    );
    return ((found?.[0] ?? 0) & ATTRIBUTE.hidden) !== 0;
  }
  return false;
}
