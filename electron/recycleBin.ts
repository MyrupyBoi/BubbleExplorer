import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ActionResult, RecycleBinListing, RecycledItem } from '../shared/types';
import { callHelper, hasHelper } from './nativeHelper';

/** 100-nanosecond steps between 1601 and 1970. */
const FILETIME_TO_UNIX = 116_444_736_000_000_000n;

/**
 * Reads the small file that Windows keeps next to each recycled item. Version 1 (up to Windows 8)
 * has a path of fixed length, version 2 starts it with the length.
 */
export function parseRecycleInfo(
  data: Buffer
): { originalPath: string; sizeBytes: number; deletedMs: number } | null {
  if (data.length < 28) return null;
  const version = data.readBigInt64LE(0);
  if (version !== 1n && version !== 2n) return null;
  const start = version === 2n ? 28 : 24;
  const length = version === 2n ? data.readInt32LE(24) * 2 : data.length - start;
  const text = data.subarray(start, start + Math.max(0, length)).toString('utf16le');
  const originalPath = text.split('\0')[0];
  if (!originalPath) return null;
  return {
    originalPath,
    sizeBytes: Number(data.readBigInt64LE(8)),
    deletedMs: Number((data.readBigInt64LE(16) - FILETIME_TO_UNIX) / 10_000n),
  };
}

async function readWindowsBin(binDir: string): Promise<RecycledItem[]> {
  const names = await fs.readdir(binDir).catch((): string[] => []);
  const items: RecycledItem[] = [];
  for (const name of names) {
    if (!name.startsWith('$I')) continue;
    const trashedPath = path.join(binDir, `$R${name.slice(2)}`);
    try {
      const info = parseRecycleInfo(await fs.readFile(path.join(binDir, name)));
      // The info file can outlive the item.
      const stat = info && (await fs.lstat(trashedPath));
      if (info && stat) items.push({ ...info, trashedPath, isDirectory: stat.isDirectory() });
    } catch {
      // Skip what can't be read.
    }
  }
  return items;
}

async function readXdgTrash(): Promise<RecycledItem[]> {
  const dataHome = process.env.XDG_DATA_HOME?.trim() || path.join(os.homedir(), '.local', 'share');
  const filesDir = path.join(dataHome, 'Trash', 'files');
  const infoDir = path.join(dataHome, 'Trash', 'info');
  const items: RecycledItem[] = [];
  for (const name of await fs.readdir(filesDir).catch((): string[] => [])) {
    try {
      const trashedPath = path.join(filesDir, name);
      const stat = await fs.lstat(trashedPath);
      const info = await fs.readFile(path.join(infoDir, `${name}.trashinfo`), 'utf8');
      const original = /^Path=(.*)$/m.exec(info);
      const deleted = /^DeletionDate=(.*)$/m.exec(info);
      if (!original) continue;
      items.push({
        originalPath: decodeURIComponent(original[1]),
        trashedPath,
        sizeBytes: stat.isDirectory() ? 0 : stat.size,
        deletedMs: deleted ? new Date(deleted[1]).getTime() : stat.ctimeMs,
        isDirectory: stat.isDirectory(),
      });
    } catch {
      // Skip what can't be read.
    }
  }
  return items;
}

/** What the current user deleted on every drive, latest first. */
export async function listRecycleBin(): Promise<RecycleBinListing> {
  try {
    return { ok: true, items: await readRecycleBin() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), items: [] };
  }
}

async function readRecycleBin(): Promise<RecycledItem[]> {
  let found: RecycledItem[];
  if (process.platform !== 'win32') {
    found = await readXdgTrash();
  } else {
    if (!hasHelper()) throw new Error('Could not read the Recycle Bin.');
    const sid = await callHelper<string>('userSid');
    const drives = await callHelper<Array<{ root: string; type: string; ready: boolean }>>('drives');
    const bins = drives
      .filter((drive) => drive.ready && drive.type !== 'network' && drive.type !== 'optical')
      .map((drive) => readWindowsBin(path.join(drive.root, '$Recycle.Bin', sid)));
    found = (await Promise.all(bins)).flat();
  }
  return found.sort((a, b) => b.deletedMs - a.deletedMs);
}

/** Empties the Recycle Bin of every drive. The app asks for confirmation first. */
export async function emptyRecycleBin(hwnd: number): Promise<ActionResult> {
  if (!hasHelper()) return { ok: false, error: 'This needs the Windows app.' };
  try {
    await callHelper('emptyTrash', { hwnd }, { timeoutMs: 0 });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
